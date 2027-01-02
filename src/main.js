import Anthropic from "@anthropic-ai/sdk";
import { initPlanner } from "./planner.js";
import { initKitchen } from "./kitchen.js";
import { initReceipts } from "./receipts.js";

const MODEL = "claude-opus-5-5";
const $ = (id) => document.getElementById(id);
const r0 = (n) => Math.round(Number(n) || 0);
const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const el = (tag, props = {}, kids = []) => { const n = Object.assign(document.createElement(tag), props); for (const k of kids) n.append(k); return n; };

// ---------- storage
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};
let apiKey = store.get("pc-key", "");
let profile = store.get("pc-profile", {});
let profile2 = store.get("pc-profile2", {}); // someone else they cook for
let goalOverride = store.get("pc-goalOverride", store.get("pc-goal", 2000) !== 2000 ? store.get("pc-goal", 0) : 0);
let meals = store.get("pc-meals", []);
let burned = store.get("pc-burn", {}); // { "YYYY-MM-DD": active kcal from a watch }
{ // keep storage small: drop meal thumbnails older than 60 days
  const cut = Date.now() - 60 * 864e5; let changed = false;
  meals.forEach((m) => { if (m.thumb && m.at < cut) { m.thumb = ""; changed = true; } });
  if (changed) store.set("pc-meals", meals);
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

let refDish = null; // a previous dish picked as the reference for this photo
let b64 = "", thumb = "", est = null, answers = {}, cur = new Date(), extras = [], pendingLabel = "";
const choice = { meal: "", eaten: "" };

// ---------- plan maths (Mifflin-St Jeor)
function plan(p = profile) {
  const age = +p.age, h = +p.height, w = +p.weight, act = +p.act;
  if (!(p.sex && age >= 14 && h >= 120 && w >= 30 && act)) return null;
  const bmr = 10 * w + 6.25 * h - 5 * age + (p.sex === "m" ? 5 : -161);
  const tdee = bmr * act;
  const goal = p.goal || "keep", pace = +p.pace || 0.5;
  const daily = goal === "keep" ? 0 : (pace * 7700) / 7;
  const floor = p.sex === "m" ? 1500 : 1200;
  let kcal = goal === "lose" ? tdee - daily : goal === "gain" ? tdee + daily : tdee;
  const clamped = goal === "lose" && kcal < floor;
  if (clamped) kcal = floor;
  kcal = Math.round(kcal / 10) * 10;
  const tw = +p.target || 0;
  const refW = goal === "lose" && tw && tw < w ? Math.max(tw, w * 0.85) : w;
  const protein = Math.round(refW * (goal === "keep" ? 1.4 : 1.8));
  const fat = Math.round((kcal * 0.28) / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  let weeks = 0;
  if (tw && goal !== "keep") {
    const realPace = clamped ? ((tdee - kcal) * 7) / 7700 : pace;
    const diff = goal === "lose" ? w - tw : tw - w;
    if (diff > 0 && realPace > 0) weeks = Math.ceil(diff / realPace);
  }
  return { bmr: Math.round(bmr), tdee: Math.round(tdee), daily: Math.round(daily), kcal, protein, fat, carbs, clamped, floor, weeks, goal, pace, w, tw };
}
// Daily target. With watch calories for that day, the profile's activity level is swapped for the
// real number: resting energy + 10% for digesting food + 80% of the watch's active calories
// (watches tend to overestimate), then the same deficit or surplus as the plan.
const ACTIVE_SHARE = 0.8;
function dayTarget(k = dayKey(new Date())) {
  const p = plan();
  if (goalOverride >= 1000) return { kcal: goalOverride, src: "own" };
  if (!p) return { kcal: 2000, src: "default" };
  const a = +burned[k];
  if (!(a >= 0 && burned[k] !== undefined && burned[k] !== "")) return { kcal: p.kcal, src: "plan" };
  const base = p.bmr * 1.1, adj = p.goal === "lose" ? -p.daily : p.goal === "gain" ? p.daily : 0;
  let kcal = Math.max(p.floor, base + a * ACTIVE_SHARE + adj);
  kcal = Math.round(kcal / 10) * 10;
  return { kcal, src: "watch", base: Math.round(base), active: Math.round(a * ACTIVE_SHARE), adj: Math.round(adj) };
}
const target = (k) => dayTarget(k).kcal;
const proteinTarget = () => { const p = plan(); return p ? p.protein : 0; };

// ---------- tabs
let refreshPlan = () => {};
function show(tab) {
  for (const t of ["add", "day", "plan", "profile"]) $("v-" + t).hidden = t !== tab;
  document.querySelectorAll(".tab").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === tab));
  if (tab === "day") renderDay();
  if (tab === "plan") refreshPlan();
  window.scrollTo(0, 0);
}
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
document.addEventListener("click", (e) => { const a = e.target.closest("[data-go]"); if (a) { e.preventDefault(); show(a.dataset.go); } });

function status(msg, err) { const s = $("status"); s.hidden = !msg; s.textContent = msg || ""; s.classList.toggle("err", !!err); }
function header() {
  const left = target() - dayTotals(dayKey(new Date())).k;
  $("hello").textContent = plan() || goalOverride ? (left >= 0 ? left + " kcal left today" : -left + " kcal over today") : "";
  $("setup").hidden = !!apiKey;
}

// ---------- meal chips
const hr = new Date().getHours();
choice.meal = hr < 11 ? "Breakfast" : hr < 15 ? "Lunch" : hr < 18 ? "Snack" : "Dinner";
document.querySelectorAll(".chips[data-group]").forEach((g) => {
  const sync = () => g.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", c.textContent === choice[g.dataset.group]));
  g.addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (!c) return; const k = g.dataset.group; choice[k] = choice[k] === c.textContent ? "" : c.textContent; sync(); });
  sync();
});

// ---------- photo
// Phone photos are 12 to 50 megapixels: decoding one at full size takes 50 to 200 MB of memory,
// which can make the phone kill the page. Decode straight to a small size, once, and free it.
async function decodeSmall(file, max) {
  let bmp = null;
  try {
    // decode a 1:1 tiny copy to learn the aspect ratio cheaply, then the real one at the right size
    const tiny = await createImageBitmap(file, { imageOrientation: "from-image", resizeWidth: 64, resizeQuality: "low" });
    const ratio = tiny.height / tiny.width; tiny.close();
    const w = ratio > 1 ? Math.round(max / ratio) : max, h = Math.round(w * ratio);
    bmp = await createImageBitmap(file, { imageOrientation: "from-image", resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
  } catch { bmp = null; }
  if (bmp) return { src: bmp, w: bmp.width, h: bmp.height, free: () => bmp.close() };
  const url = URL.createObjectURL(file), im = new Image(); im.src = url; await im.decode();
  return { src: im, w: im.naturalWidth, h: im.naturalHeight, free: () => { URL.revokeObjectURL(url); im.src = ""; } };
}
function toJpeg(img, max, q) {
  const k = Math.min(1, max / Math.max(img.w, img.h));
  const c = document.createElement("canvas"); c.width = Math.max(1, r0(img.w * k)); c.height = Math.max(1, r0(img.h * k));
  c.getContext("2d").drawImage(img.src, 0, 0, c.width, c.height);
  const out = c.toDataURL("image/jpeg", q);
  c.width = c.height = 0; // free the canvas memory now
  return out;
}
async function shrink(file, max, q) { const img = await decodeSmall(file, max); try { return toJpeg(img, max, q); } finally { img.free(); } }
async function onFile(e) {
  const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
  status("Preparing photo…");
  try {
    const img = await decodeSmall(f, 1280);
    try { const url = toJpeg(img, 1280, 0.85); b64 = url.split(",")[1]; $("photo").src = url; thumb = toJpeg(img, 160, 0.6); }
    finally { img.free(); }
    $("photo").hidden = false; $("empty").hidden = true;
    est = null; answers = {}; extras = []; renderExtras(); $("result").hidden = true; $("go").disabled = false; status("");
  } catch { status("That photo could not be read. Try a JPEG or PNG.", true); }
}
$("cam").addEventListener("change", onFile);
$("lib").addEventListener("change", onFile);
$("camBtn").addEventListener("click", () => $("cam").click());
$("libBtn").addEventListener("click", () => $("lib").click());

// ---------- Claude
// opts.onText streams the answer (long answers like the week plan): progress can be shown, and
// if nothing arrives for 2 minutes the request is stopped with a clear message instead of hanging.
async function ask(content, schema, opts = {}) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const params = {
    model: MODEL,
    max_tokens: opts.maxTokens || 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema } },
    system: "You are a warm, practical nutrition coach and a careful nutritionist. You never moralise about food. You don't give medical advice.",
    messages: [{ role: "user", content }],
  };
  let res;
  if (opts.onText) {
    const stream = client.beta.messages.stream(params);
    let timer, stalled = false;
    const poke = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; stream.abort(); }, 120000); };
    poke();
    stream.on("text", (_, snap) => { poke(); opts.onText(snap); });
    stream.on("thinking", poke);
    try { res = await stream.finalMessage(); }
    catch (e) { if (stalled) throw new Error("Claude stopped responding. Check your connection, keep the app open, and try again."); throw e; }
    finally { clearTimeout(timer); }
  } else res = await client.beta.messages.create(params);
  if (res.stop_reason === "refusal") throw new Error("Claude declined this request.");
  if (res.stop_reason === "max_tokens") throw new Error("The answer was cut off. Try again.");
  return JSON.parse(res.content.filter((b) => b.type === "text").map((b) => b.text).join(""));
}
function friendlyError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Your API key was not accepted. Check it in Profile.";
  if (err instanceof Anthropic.PermissionDeniedError) return "Your API key is not allowed to do this. Check your Anthropic account.";
  if (err instanceof Anthropic.RateLimitError) return "Too many requests just now. Wait a minute and try again.";
  if (err instanceof Anthropic.BadRequestError && /credit|billing/i.test(err.message)) return "Your Anthropic account is out of credit. Add credit at console.anthropic.com.";
  if (err instanceof Anthropic.APIConnectionError) return "Could not reach Claude. Check your internet connection.";
  if (err instanceof Anthropic.APIError) return "Claude returned an error: " + err.message;
  return (err && err.message) || "Something went wrong. Try again.";
}
function profileLine() {
  const p = plan();
  if (!p) return "The person has not set up a profile." + (goalOverride ? ` Their daily target is ${goalOverride} kcal.` : "");
  const g = p.goal === "lose" ? `lose weight at about ${p.pace} kg a week` : p.goal === "gain" ? `gain weight at about ${p.pace} kg a week` : "keep their weight stable";
  return `Profile: ${profile.sex === "m" ? "male" : "female"}, ${profile.age} years, ${profile.height} cm, ${profile.weight} kg${p.tw ? ", goal weight " + p.tw + " kg" : ""}. Goal: ${g}. Daily targets: ${target()} kcal, ${p.protein} g protein, ${p.carbs} g carbs, ${p.fat} g fat.`;
}

const MEAL_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["title", "items", "low_kcal", "high_kcal", "confidence", "notes", "questions", "photo_requests", "verdict", "score", "positives", "improvements", "swap", "advice", "label_facts", "matched_dish"],
  properties: {
    title: { type: "string" },
    items: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "portion", "kcal", "protein_g", "carbs_g", "fat_g", "facts"],
      properties: { name: { type: "string" }, portion: { type: "string" }, kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" }, facts: { type: "string" } } } },
    low_kcal: { type: "number" }, high_kcal: { type: "number" },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    notes: { type: "string" },
    questions: { type: "array", items: { type: "string" } },
    photo_requests: { type: "array", items: { type: "string" } },
    verdict: { type: "string", enum: ["great", "good", "okay", "could be better"] },
    score: { type: "integer" },
    positives: { type: "array", items: { type: "string" } },
    improvements: { type: "array", items: { type: "string" } },
    swap: { type: "string" },
    advice: { type: "string" },
    label_facts: { type: "string" },
    matched_dish: { type: "string" },
  },
};
// ---------- dish memory: everything learnt about earlier meals, so nothing is asked twice
function dishes() {
  const seen = new Map();
  for (const m of [...meals].sort((a, b) => b.at - a.at)) {
    const key = m.title.toLowerCase();
    if (!seen.has(key)) seen.set(key, { ...m, times: 1 }); else seen.get(key).times++;
  }
  return [...seen.values()];
}
function dishText(m) {
  const d = m.detail || {};
  const items = (d.items || m.items || []).map((i) => `${i.name}${i.portion ? " (" + i.portion + ")" : ""} ${r0(i.kcal)} kcal${i.facts ? " [" + i.facts + "]" : ""}`).join("; ");
  const qa = Object.entries(d.answers || {}).map(([q, a]) => `${q} ${a}`).join(" / ");
  return `"${m.title}" (${new Date(m.at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}, eaten ${m.times || 1}x): ${r0(m.kcal)} kcal, ${r0(m.protein_g)} g protein. Items: ${items}.` +
    (d.notes ? ` Their notes: ${d.notes}.` : "") + (qa ? ` Their answers: ${qa}.` : "") + (d.label ? ` Label facts: ${d.label}.` : "");
}
function ingredients() {
  const seen = new Map();
  for (const m of [...meals].sort((a, b) => b.at - a.at)) for (const i of (m.detail && m.detail.items) || []) {
    const key = i.name.toLowerCase();
    if (!seen.has(key)) seen.set(key, { ...i, from: m.title, at: m.at });
  }
  return [...seen.values()];
}
let picked = []; // [{ ing, qty }] ingredients confirmed as the same as before
const qtyTxt = (q) => (q % 1 ? String(q).replace(".5", "½").replace(/^0/, "") : String(q));
function renderPicked() {
  $("pickedList").replaceChildren(...picked.map((x, n) => {
    const minus = el("button", { className: "btn sec step", type: "button", textContent: "−" });
    const plus = el("button", { className: "btn sec step", type: "button", textContent: "+" });
    const del = el("button", { className: "x", type: "button", textContent: "×" });
    minus.setAttribute("aria-label", "Less " + x.ing.name); plus.setAttribute("aria-label", "More " + x.ing.name); del.setAttribute("aria-label", "Remove " + x.ing.name);
    minus.addEventListener("click", () => { x.qty = Math.max(0.5, x.qty - 0.5); renderPicked(); });
    plus.addEventListener("click", () => { x.qty = Math.min(20, x.qty + 0.5); renderPicked(); });
    del.addEventListener("click", () => { picked.splice(n, 1); renderPicked(); });
    return el("div", { className: "picked" }, [
      el("div", {}, [el("div", { className: "n", textContent: x.ing.name }), el("div", { className: "m", textContent: `${qtyTxt(x.qty)} × ${x.ing.portion || "portion"} · ${r0(x.ing.kcal * x.qty)} kcal` })]),
      el("div", { className: "stepper" }, [minus, el("span", { textContent: qtyTxt(x.qty) + "×" }), plus]), del]);
  }));
}
function renderIngList() {
  const q = $("ingSearch").value.trim().toLowerCase();
  const list = ingredients().filter((i) => !q || i.name.toLowerCase().includes(q) || (i.facts || "").toLowerCase().includes(q)).slice(0, 40);
  $("ingList").replaceChildren(...(list.length ? list.map((i) => {
    const b = el("button", { className: "ingrow", type: "button" }, [
      el("span", {}, [el("b", { textContent: i.name }), el("span", { className: "m", textContent: ` ${i.portion || ""} · ${r0(i.kcal)} kcal${i.facts ? " · " + i.facts : ""}` })]),
      el("span", { className: "m", textContent: "from " + i.from })]);
    b.addEventListener("click", () => { if (!picked.some((x) => x.ing.name === i.name)) picked.push({ ing: i, qty: 1 }); renderPicked(); $("ingSheet").hidden = true; });
    return b;
  }) : [el("p", { className: "explain", textContent: ingredients().length ? "Nothing matches." : "Ingredients appear here after you log a few meals." })]));
}
$("ingOpen").addEventListener("click", () => { $("ingSearch").value = ""; renderIngList(); $("ingSheet").hidden = false; });
$("ingSearch").addEventListener("input", renderIngList);
$("ingClose").addEventListener("click", () => { $("ingSheet").hidden = true; });

function memoryBlock() {
  const lib = dishes().slice(0, 30);
  let txt = "";
  if (refDish) txt += `The person says this is the same dish as an earlier one. Use its details as the starting point, adjust only for visible differences in the photo, and don't ask questions its details already answer:\n${dishText(refDish)}\n`;
  if (picked.length) txt += `The person confirms these ingredients are exactly the same as before. Include each as an item with these values scaled by the amount eaten this time, keep its facts, and don't ask about it:\n` +
    picked.map((x) => `- ${x.ing.name}: ${qtyTxt(x.qty)} x (${x.ing.portion || "1 portion"}: ${r0(x.ing.kcal)} kcal, ${r0(x.ing.p)} g protein, ${r0(x.ing.c)} g carbs, ${r0(x.ing.f)} g fat${x.ing.facts ? "; " + x.ing.facts : ""}) = ${r0(x.ing.kcal * x.qty)} kcal`).join("\n") + "\n";
  if (lib.length) txt += `Earlier dishes this person logged (use these when their notes mention a previous dish or a single ingredient from one, e.g. "same as yesterday", "my usual yogurt" or "same tortilla as before, but 2 of them"; reuse that dish's or ingredient's portions, values, notes, answers and label facts, scale to any new amount they give, and don't ask again):\n` + lib.map(dishText).join("\n");
  return txt;
}

function mealPrompt() {
  const extra = [];
  if (choice.meal) extra.push("Meal: " + choice.meal);
  if (choice.eaten) extra.push("Amount eaten: " + choice.eaten + " (scale every item accordingly)");
  if ($("notes").value.trim()) extra.push("Notes from the person: " + $("notes").value.trim());
  for (const [q, a] of Object.entries(answers)) if (a.trim()) extra.push("Q: " + q + " A: " + a.trim());
  const t = dayTotals(dayKey(new Date()));
  return `Estimate the calories of the meal in the first photo.
Identify each distinct food or drink. Judge portions from visual cues (a dinner plate is about 26 cm, cutlery, hands, packaging). Include likely hidden calories such as cooking oil, butter, dressings and sugar, and mention those assumptions in notes. Use standard nutrition database values.
${extra.length ? "Extra information from the person:\n" + extra.join("\n") : "No extra information was given."}
${extras.length ? "Extra photos after the meal photo, in order: " + extras.map((x, i) => i + 2 + ") " + x.label).join("; ") + ". Use any nutrition labels in them (per 100 g or per serving) in preference to estimates." : ""}
low_kcal and high_kcal are a realistic range for the whole meal. questions: up to 3 short questions whose answers would most change the estimate (empty if none).
photo_requests: when an item looks packaged or branded (yogurt pot, snack bar, drink, ready meal, cereal box) and a photo of its nutrition label or packaging would clearly raise confidence, ask for it, e.g. "Nutrition label on the yogurt pot". At most 2, empty if not useful, never one already provided.
Then judge the meal for this person's goal, like a good dietitian would: balance of protein, vegetables and fibre, quality of carbs and fats, portion size against their remaining budget for today, how filling it is, and added sugar, salt or ultra-processed food.
verdict: great, good, okay or could be better. score: 1 to 10 for how well it fits their goal (be honest; 5 to 6 is a normal everyday meal).
positives: 1 to 3 short points on what is good about it (under 12 words each). improvements: 0 to 3 short points on what would make it better (under 12 words each), empty if nothing matters.
swap: one concrete swap or addition with its effect, e.g. "Swap the white bread for rye: +4 g fibre, keeps you full longer". Empty if none is needed.
advice: two or three sentences of well-built, specific advice: how this meal fits the rest of their day (name actual foods and amounts for what to eat next), not generic tips. ${profileLine()} Today's target: ${target()} kcal${burned[dayKey(new Date())] !== undefined ? " (includes exercise from their watch)" : ""}. Already eaten today before this meal: ${t.k} kcal, ${t.p} g protein.
facts (per item): brand and label facts for that item when known from a label photo or an earlier dish, e.g. "Old El Paso wrap, 61 g: 180 kcal each". Empty if unknown.
label_facts: nutrition facts you read from label or packaging photos, with brand, pack size and per-portion values, e.g. "Arla skyr naturel 450 g tub: 63 kcal, 11 g protein per 100 g". Carry over label facts from a matched earlier dish. Empty if none.
matched_dish: the exact title of the earlier dish this matches, or empty.
${memoryBlock()}
If the photo shows no food, return no items and explain in notes.`;
}

async function estimate() {
  if (!b64) return;
  if (!apiKey) { show("profile"); $("apiKey").focus(); return; }
  $("go").disabled = true; $("redo").disabled = true; status("Looking at your plate…");
  try {
    const v = await ask([
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
      ...extras.map((x) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: x.b64 } })),
      { type: "text", text: mealPrompt() },
    ], MEAL_SCHEMA);
    est = v;
    est.items = (v.items || []).map((i) => ({ name: String(i.name || "Item"), portion: String(i.portion || ""), kcal: r0(i.kcal), p: r0(i.protein_g), c: r0(i.carbs_g), f: r0(i.fat_g), facts: String(i.facts || "") }));
    status(est.items.length ? "" : String(v.notes || "No food found in this photo."), !est.items.length);
    render();
    if (est.items.length) $("result").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) { status(friendlyError(err), true); }
  finally { $("go").disabled = !b64; $("redo").disabled = false; }
}
$("go").addEventListener("click", estimate);
$("redo").addEventListener("click", estimate);

const VCOL = { great: "#2f9e6a", good: "#5bb37f", okay: "#f2b84b", "could be better": "#e8664f" };
function verdictView(a) {
  if (!a || !a.verdict) return el("div");
  const v = String(a.verdict), sc = Math.max(1, Math.min(10, r0(a.score) || 5));
  const head = el("div", { className: "vhead" }, [
    el("span", { className: "vbadge", textContent: v.charAt(0).toUpperCase() + v.slice(1) }),
    el("span", { className: "vscore", textContent: sc + "/10" }),
  ]);
  head.firstChild.style.background = VCOL[v] || "#5bb37f";
  const meter = el("div", { className: "bar" }, [el("i")]); meter.firstChild.style.width = sc * 10 + "%"; meter.firstChild.style.background = VCOL[v] || "#5bb37f";
  const list = (arr, cls) => (Array.isArray(arr) && arr.length ? el("ul", { className: "vlist " + cls }, arr.slice(0, 3).map((x) => el("li", { textContent: String(x) }))) : null);
  const kids = [head, meter, list(a.positives, "pos"), list(a.improvements, "imp")];
  if (a.swap) kids.push(el("div", { className: "vswap" }, [el("b", { textContent: "Try this: " }), document.createTextNode(String(a.swap))]));
  if (a.advice) kids.push(el("p", { className: "vadv", textContent: String(a.advice) }));
  return el("div", { className: "verdict" }, kids.filter(Boolean));
}
const totals = (items) => items.reduce((a, i) => ({ k: a.k + i.kcal, p: a.p + i.p, c: a.c + i.c, f: a.f + i.f }), { k: 0, p: 0, c: 0, f: 0 });
function render() {
  if (!est || !est.items.length) { $("result").hidden = true; return; }
  $("result").hidden = false;
  const t = totals(est.items);
  $("kcal").textContent = t.k;
  const lo = r0(est.low_kcal), hi = r0(est.high_kcal);
  $("range").textContent = lo && hi && hi > lo ? `Likely between ${lo} and ${hi} kcal` : "";
  $("conf").textContent = (est.confidence || "medium") + " confidence";
  $("conf").className = "pill" + (est.confidence === "low" ? " low" : "");
  $("pro").textContent = t.p + " g"; $("carb").textContent = t.c + " g"; $("fat").textContent = t.f + " g";
  $("items").replaceChildren(...est.items.map((i, n) => {
    const inp = el("input", { type: "number", inputMode: "numeric", value: i.kcal });
    inp.setAttribute("aria-label", "Calories for " + i.name);
    inp.addEventListener("change", () => { i.kcal = Math.max(0, r0(inp.value)); $("kcal").textContent = totals(est.items).k; });
    const x = el("button", { className: "x", type: "button", textContent: "×" });
    x.setAttribute("aria-label", "Remove " + i.name);
    x.addEventListener("click", () => { est.items.splice(n, 1); render(); });
    return el("li", {}, [el("div", {}, [el("div", { className: "n", textContent: i.name }), el("div", { className: "p", textContent: i.portion })]), inp, x]);
  }));
  $("rnote").textContent = est.notes || "";
  $("verdict").replaceChildren(verdictView(est));
  const qs = Array.isArray(est.questions) ? est.questions.slice(0, 3).map(String) : [];
  $("qs").hidden = !qs.length;
  $("qlist").replaceChildren(...qs.flatMap((q, n) => {
    const inp = el("input", { type: "text", id: "q" + n, value: answers[q] || "" });
    inp.addEventListener("input", () => { answers[q] = inp.value; });
    return [el("label", { htmlFor: "q" + n, textContent: q }), inp];
  }));
  const have = new Set(extras.map((x) => x.label));
  const prs = Array.isArray(est.photo_requests) ? est.photo_requests.slice(0, 2).map(String).filter((r) => !have.has(r)) : [];
  $("ps").hidden = !prs.length;
  $("plist").replaceChildren(...prs.map((r) => {
    const b = el("button", { className: "btn soft", type: "button", textContent: "Take photo" });
    b.addEventListener("click", () => { pendingLabel = r; $("packFile").click(); });
    return el("div", { className: "preq" }, [el("span", { textContent: r }), b]);
  }));
}

function renderExtras() {
  $("extras").replaceChildren(...extras.map((x, n) => {
    const del = el("button", { type: "button", textContent: "×" });
    del.setAttribute("aria-label", "Remove photo: " + x.label);
    del.addEventListener("click", () => { extras.splice(n, 1); renderExtras(); render(); });
    return el("figure", {}, [el("img", { src: x.url, alt: x.label }), el("figcaption", { textContent: x.label }), del]);
  }));
}
$("addPack").addEventListener("click", () => { pendingLabel = "Packaging or nutrition label"; $("packFile").click(); });
$("packFile").addEventListener("change", async (e) => {
  const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
  if (extras.length >= 4) { status("You can add up to 4 extra photos.", true); return; }
  try {
    const url = await shrink(f, 1400, 0.85);
    extras.push({ label: pendingLabel || "Packaging or nutrition label", b64: url.split(",")[1], url });
    renderExtras(); render(); status("Photo added. Tap Re-estimate to use it.");
  } catch { status("That photo could not be read. Try again.", true); }
});

const saveMeals = () => store.set("pc-meals", meals);
$("save").addEventListener("click", () => {
  if (!est || !est.items.length) return;
  const t = totals(est.items), now = new Date();
  const entry = {
    id: now.getTime().toString(36) + Math.random().toString(36).slice(2, 6),
    title: String((refDish && refDish.title) || (est.matched_dish && dishes().some((x) => x.title === est.matched_dish) ? est.matched_dish : "") || est.title || est.items.map((i) => i.name).slice(0, 3).join(", ")).slice(0, 80),
    meal: choice.meal, kcal: t.k, protein_g: t.p, carbs_g: t.c, fat_g: t.f,
    items: est.items.map((i) => ({ name: i.name.slice(0, 60), kcal: i.kcal })), thumb, day: dayKey(now), at: now.getTime(),
    detail: { items: est.items.map((i) => ({ name: i.name.slice(0, 60), portion: i.portion.slice(0, 40), kcal: i.kcal, p: i.p, c: i.c, f: i.f, facts: String(i.facts || "").slice(0, 200) })), notes: $("notes").value.trim().slice(0, 300),
      answers: Object.fromEntries(Object.entries(answers).filter(([, a]) => a.trim()).map(([q, a]) => [q.slice(0, 120), a.trim().slice(0, 120)])),
      label: String(est.label_facts || "").slice(0, 400) || (refDish && refDish.detail ? refDish.detail.label || "" : "") },
    analysis: est.verdict ? { verdict: est.verdict, score: r0(est.score), positives: (est.positives || []).slice(0, 3).map(String), improvements: (est.improvements || []).slice(0, 3).map(String), swap: String(est.swap || ""), advice: String(est.advice || "") } : null,
  };
  if (!$("fromStockRow").hidden && $("fromStock").checked) kitchen.deductPortions(est.items);
  $("fromStock").checked = false;
  meals.push(entry);
  if (!saveMeals()) {
    const cut = Date.now() - 30 * 864e5; meals.forEach((m) => { if (m.at < cut) m.thumb = ""; });
    if (!saveMeals()) { entry.thumb = ""; if (!saveMeals()) { meals.pop(); status("Could not save: this phone's storage for the app is full.", true); return; } }
  }
  b64 = ""; est = null; answers = {}; extras = []; refDish = null; picked = []; renderPicked(); renderRef(); renderAgain(); renderExtras(); $("notes").value = "";
  $("photo").hidden = true; $("empty").hidden = false; $("result").hidden = true; $("go").disabled = true; status("");
  cur = new Date(); header(); show("day");
});

// ---------- eat again
function renderRef() {
  $("refPill").hidden = !refDish;
  if (refDish) $("refName").textContent = refDish.title;
  if (b64 || refDish) $("go").disabled = !b64;
}
$("refClear").addEventListener("click", () => { refDish = null; renderRef(); });
function renderAgain() {
  const list = dishes().slice(0, 12);
  $("againBox").hidden = !list.length;
  $("againList").replaceChildren(...list.map((m) => {
    const pic = m.thumb ? el("img", { src: m.thumb, alt: "" }) : el("div", { className: "ph" });
    const b = el("button", { className: "again", type: "button" }, [pic, el("span", { className: "an", textContent: m.title }), el("span", { className: "ak", textContent: r0(m.kcal) + " kcal" })]);
    b.addEventListener("click", () => openAgain(m));
    return b;
  }));
}
function openAgain(m) {
  $("agTitle").textContent = m.title;
  $("agInfo").textContent = `${r0(m.kcal)} kcal · ${r0(m.protein_g)} g protein · eaten ${m.times}x, last on ${new Date(m.at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" })}`;
  $("agSheet").hidden = false;
  let qty = 1;
  const upd = () => { $("agQty").textContent = qtyTxt(qty) + "×"; $("agLog").textContent = `Add to today: ${r0(m.kcal * qty)} kcal`; };
  $("agMinus").onclick = () => { qty = Math.max(0.5, qty - 0.5); upd(); };
  $("agPlus").onclick = () => { qty = Math.min(10, qty + 0.5); upd(); };
  upd();
  $("agLog").onclick = () => {
    const now = new Date(), h = now.getHours(), c = JSON.parse(JSON.stringify(m));
    const sc = (n) => r0(n * qty);
    if (qty !== 1) {
      Object.assign(c, { kcal: sc(c.kcal), protein_g: sc(c.protein_g), carbs_g: sc(c.carbs_g), fat_g: sc(c.fat_g) });
      c.items = (c.items || []).map((i) => ({ ...i, kcal: sc(i.kcal) }));
      if (c.detail) c.detail.items = (c.detail.items || []).map((i) => ({ ...i, kcal: sc(i.kcal), p: sc(i.p), c: sc(i.c), f: sc(i.f), portion: qtyTxt(qty) + " × " + (i.portion || "portion") }));
    }
    meals.push({ ...c, times: undefined, id: now.getTime().toString(36) + Math.random().toString(36).slice(2, 6), meal: h < 11 ? "Breakfast" : h < 15 ? "Lunch" : h < 18 ? "Snack" : "Dinner", day: dayKey(now), at: now.getTime() });
    saveMeals(); $("agSheet").hidden = true; cur = new Date(); header(); show("day");
  };
  $("agRef").onclick = () => { refDish = m; $("agSheet").hidden = true; renderRef(); if (!b64) $("cam").click(); };
}
$("agClose").addEventListener("click", () => { $("agSheet").hidden = true; });

// ---------- my day
function dayTotals(k) {
  return meals.filter((m) => m.day === k).reduce((a, m) => ({ k: a.k + r0(m.kcal), p: a.p + r0(m.protein_g), c: a.c + r0(m.carbs_g), f: a.f + r0(m.fat_g), n: a.n + 1 }), { k: 0, p: 0, c: 0, f: 0, n: 0 });
}
function dayLabel() {
  const t = dayKey(new Date()), k = dayKey(cur); const y = new Date(); y.setDate(y.getDate() - 1);
  return k === t ? "Today" : k === dayKey(y) ? "Yesterday" : cur.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}
function week() {
  const out = [];
  for (let i = 6; i >= 0; i--) { const d = new Date(cur); d.setDate(d.getDate() - i); out.push({ d, ...dayTotals(dayKey(d)) }); }
  return out;
}
function tips(t, goal, wk) { // goal is reassigned for the weekly comparison
  const list = [], p = plan(), pt = proteinTarget(), isToday = dayKey(cur) === dayKey(new Date()), h = new Date().getHours();
  if (!p && !goalOverride) list.push(["", "Set up your profile to get a calorie target made for you and your goal."]);
  if (t.n === 0) { if (isToday) list.push(["", "Log your first meal of the day to see how you're doing."]); return list; }
  const left = goal - t.k;
  if (left < -150) list.push(["warn", `You're ${-left} kcal over ${isToday ? "today" : "that day"}. One day doesn't change much: what counts is your weekly average.`]);
  else if (Math.abs(left) <= 150 && (!isToday || h >= 19)) list.push(["good", "Right on target. Nicely done."]);
  else if (isToday && left > 0 && h >= 16) list.push(["", `You have ${left} kcal left${left > 700 ? ": room for a proper dinner, don't skip it" : left > 300 ? ": enough for a light dinner or a snack" : ": a small snack fits if you're hungry"}.`]);
  if (pt) {
    const pr = t.p / pt;
    if ((!isToday || h >= 15) && pr < 0.6) list.push(["", `Protein is low (${t.p} of ${pt} g). Easy adds: Greek yogurt or skyr, eggs, cottage cheese, chicken, tuna, lentils or tofu.`]);
    else if (pr >= 0.9) list.push(["good", `Protein goal ${pr >= 1 ? "reached" : "almost reached"} (${t.p} of ${pt} g). That helps you stay full${p && p.goal === "lose" ? " and keep muscle while losing weight" : ""}.`]);
  }
  const logged = wk.filter((d) => d.n > 0);
  if (logged.length >= 3 && p && p.goal !== "keep") {
    const avg = Math.round(logged.reduce((a, d) => a + d.k, 0) / logged.length);
    goal = Math.round(logged.reduce((a, d) => a + target(dayKey(d.d)), 0) / logged.length);
    const burnAvg = Math.round(logged.reduce((a, d) => { const t2 = dayTarget(dayKey(d.d)); return a + (t2.src === "watch" ? t2.base + t2.active : p.tdee); }, 0) / logged.length);
    const perWeek = ((burnAvg - avg) * 7) / 7700;
    if (p.goal === "lose") {
      if (avg > goal + 150) list.push(["warn", `Your average is ${avg} kcal a day, ${avg - goal} above target. At this pace you'd lose about ${Math.max(0, perWeek).toFixed(2)} kg a week instead of ${p.pace}.`]);
      else list.push(["good", `Your average is ${avg} kcal a day, on track for about ${Math.max(0, perWeek).toFixed(2)} kg a week.`]);
    } else if (avg < goal - 150) list.push(["warn", `Your average is ${avg} kcal a day, ${goal - avg} below your target for gaining weight.`]);
  }
  if (logged.length > 0 && logged.length < 4) list.push(["", `You logged ${logged.length} of the last 7 days. The more days you log, the better your insights.`]);
  return list.slice(0, 4);
}
function renderDay() {
  $("dayLbl").textContent = dayLabel();
  $("next").disabled = dayKey(cur) >= dayKey(new Date());
  const k = dayKey(cur), t = dayTotals(k), dt = dayTarget(k), goal = dt.kcal, p = plan();
  renderBurn(k, dt);
  const C = 2 * Math.PI * 52, frac = Math.min(1, t.k / goal), over = t.k > goal;
  $("ringArc").setAttribute("stroke-dasharray", `${(C * frac).toFixed(1)} ${C.toFixed(1)}`);
  $("ringArc").setAttribute("stroke", over ? "#e8664f" : "#2f9e6a");
  $("ringNum").textContent = Math.abs(goal - t.k);
  $("ringLbl").textContent = over ? "kcal over" : "kcal left";
  const mt = p ? { p: p.protein, c: p.carbs, f: p.fat } : { p: 0, c: 0, f: 0 };
  const rows = [["Eaten", t.k, goal, "kcal", "#2f9e6a"], ["Protein", t.p, mt.p, "g", "#5aa9e6"], ["Carbs", t.c, mt.c, "g", "#f2b84b"], ["Fat", t.f, mt.f, "g", "#ffb38a"]];
  $("macroBars").replaceChildren(...rows.map(([n, v, tg, u, col]) => {
    const i = el("i"); i.style.width = (tg ? Math.min(100, (v / tg) * 100) : 0) + "%"; i.style.background = n === "Eaten" && v > tg * 1.1 ? "#e8664f" : col;
    return el("div", {}, [el("div", { className: "lab" }, [el("span", { textContent: n }), el("span", { textContent: tg ? `${v} / ${tg} ${u}` : `${v} ${u}` })]), el("div", { className: "bar" }, [i])]);
  }));
  const wk = week();
  $("tips").replaceChildren(...tips(t, goal, wk).slice(0, 1).map(([cls, txt]) => el("div", { className: "tip " + cls }, [el("div", { textContent: txt })])));
  const list = meals.filter((m) => m.day === k).sort((a, b) => a.at - b.at);
  $("logEmpty").hidden = !!list.length;
  $("log").replaceChildren(...list.map((m) => {
    const pic = m.thumb ? el("img", { src: m.thumb, alt: "" }) : el("div", { className: "ph" });
    const time = new Date(m.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const x = el("button", { className: "x", type: "button", textContent: "×" });
    x.setAttribute("aria-label", "Delete " + m.title);
    x.addEventListener("click", () => { if (!confirm("Delete " + m.title + "?")) return; meals = meals.filter((o) => o.id !== m.id); saveMeals(); renderDay(); header(); });
    const a = m.analysis;
    const dot = el("span", { className: "vdot" }); dot.style.background = a ? VCOL[a.verdict] || "#ccc" : "transparent";
    const ttl = el("button", { className: "mtitle", type: "button" }, [dot, document.createTextNode(m.title)]);
    const more = el("div", { className: "mmore", hidden: true }, [
      el("div", { className: "m", textContent: `${r0(m.protein_g)} g protein · ${r0(m.carbs_g)} g carbs · ${r0(m.fat_g)} g fat` }),
      a ? verdictView(a) : el("p", { className: "m", textContent: "No analysis saved for this meal." }),
    ]);
    ttl.setAttribute("aria-expanded", "false");
    ttl.addEventListener("click", () => { more.hidden = !more.hidden; ttl.setAttribute("aria-expanded", String(!more.hidden)); });
    return el("li", {}, [pic, el("div", {}, [ttl, el("div", { className: "m", textContent: (m.meal ? m.meal + " · " : "") + time + (a ? " · " + a.verdict + " " + a.score + "/10" : "") })]), el("span", { className: "k", textContent: r0(m.kcal) }), x, more]);
  }));
  const max = Math.max(goal * 1.25, ...wk.map((d) => d.k));
  const line = el("div", { className: "t" }); line.style.bottom = `calc((100% - 22px) * ${goal / max} + 22px)`;
  $("week").replaceChildren(line, ...wk.map((d) => {
    const b = el("div", { className: "b" + (d.n === 0 ? " none" : d.k > target(dayKey(d.d)) * 1.1 ? " over" : "") });
    b.style.height = `calc((100% - 22px) * ${d.n ? Math.max(0.02, d.k / max) : 0.02})`;
    b.title = d.n ? d.k + " kcal" : "Nothing logged";
    return el("div", { className: "col" }, [b, el("span", { className: "d", textContent: d.d.toLocaleDateString(undefined, { weekday: "narrow" }) })]);
  }));
  const logged = wk.filter((d) => d.n > 0);
  const avg = logged.length ? Math.round(logged.reduce((a, d) => a + d.k, 0) / logged.length) : 0;
  const onT = logged.filter((d) => { const g = target(dayKey(d.d)); return Math.abs(d.k - g) <= g * 0.1; }).length;
  const avgP = logged.length ? Math.round(logged.reduce((a, d) => a + d.p, 0) / logged.length) : 0;
  $("wstats").replaceChildren(
    el("div", {}, [el("b", { textContent: avg || "–" }), el("span", { textContent: "avg kcal a day" })]),
    el("div", {}, [el("b", { textContent: `${onT}/${logged.length}` }), el("span", { textContent: "days on target" })]),
    el("div", {}, [el("b", { textContent: avgP ? avgP + " g" : "–" }), el("span", { textContent: "avg protein" })]),
  );
}
function renderBurn(k, dt) {
  const inp = $("burnIn");
  if (document.activeElement !== inp) inp.value = burned[k] ?? "";
  const p = plan();
  let msg = "";
  if (goalOverride >= 1000) msg = "You set your own fixed target in Profile, so this number isn't used. Clear that field to let your target follow your activity.";
  else if (!p) msg = "Fill in your profile to let your target follow your activity.";
  else if (dt.src === "watch") msg = `Target ${dt.kcal} kcal: ${dt.base} for resting and digesting + ${dt.active} from activity (80% of your watch's number, since watches tend to overestimate)${dt.adj ? ` ${dt.adj < 0 ? "−" : "+"} ${Math.abs(dt.adj)} for your goal` : ""}${dt.kcal === p.floor && p.goal === "lose" ? ", held at the safe minimum" : ""}. Your activity level from Profile is not used for this day, so nothing is counted twice.`;
  else msg = `No watch number yet, so your target is the ${p.kcal} kcal from your profile. Enter Garmin's active calories, ideally in the evening, to make it exact.`;
  $("burnWhy").textContent = msg;
  $("burnShort").textContent = goalOverride >= 1000 || !p ? "Not used: see how it works." : dt.src === "watch" ? `Today's target: ${dt.kcal} kcal, adjusted for your activity.` : `Using your profile target of ${p.kcal} kcal.`;
  // day balance: what was eaten against an estimate of what was burned
  const bal = $("burnBal"), t = dayTotals(k);
  bal.hidden = !(p && dt.src === "watch" && t.n > 0 && (k !== dayKey(new Date()) || new Date().getHours() >= 20)); // a full-day burn only makes sense once the day is done
  if (!bal.hidden) {
    const out = dt.base + dt.active, diff = out - t.k;
    bal.className = "tip " + (p.goal === "gain" ? (diff < 0 ? "good" : "") : diff > 0 ? "good" : "warn");
    bal.replaceChildren(el("div", { textContent: `Eaten ${t.k} · burned ~${out} · ` + (diff >= 0 ? `deficit ${diff} kcal (~${Math.round(diff / 7.7)} g fat)` : `surplus ${-diff} kcal`) }));
  }
}
$("burnOk").addEventListener("click", () => { saveBurn(); $("burnIn").blur(); });
$("burnIn").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); saveBurn(); $("burnIn").blur(); } });
function saveBurn() {
  const k = dayKey(cur), v = $("burnIn").value.trim(), n = r0(v);
  if (v === "" ) delete burned[k]; else if (n >= 0 && n <= 6000) burned[k] = n; else return;
  store.set("pc-burn", burned); renderDay(); header();
  $("burnOk").textContent = "Saved"; setTimeout(() => { $("burnOk").textContent = "OK"; }, 1500);
}
$("prev").addEventListener("click", () => { cur.setDate(cur.getDate() - 1); $("aiOut").replaceChildren(); renderDay(); });
$("next").addEventListener("click", () => { cur.setDate(cur.getDate() + 1); $("aiOut").replaceChildren(); renderDay(); });

// ---------- advice from Claude
$("aiBtn").addEventListener("click", async () => {
  if (!apiKey) { show("profile"); $("apiKey").focus(); return; }
  const k = dayKey(cur), list = meals.filter((m) => m.day === k).sort((a, b) => a.at - b.at), wk = week();
  const hm = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  $("aiBtn").disabled = true; $("aiOut").replaceChildren(el("p", { className: "explain", textContent: "Thinking about your day…" }));
  try {
    const v = await ask([{ type: "text", text: `Give this person short, encouraging, practical advice about their eating.
${profileLine()}
Day reviewed: ${dayLabel()} (${k}), local time now ${hm(Date.now())}. Target that day: ${target(k)} kcal${burned[k] !== undefined ? ` (adjusted for ${burned[k]} active kcal from their watch)` : ""}.
Meals logged that day: ${list.length ? list.map((m) => `${m.meal || "Meal"} at ${hm(m.at)}: ${m.title}, ${r0(m.kcal)} kcal, ${r0(m.protein_g)} g protein, ${r0(m.carbs_g)} g carbs, ${r0(m.fat_g)} g fat`).join("; ") : "none"}.
Last 7 days (kcal): ${wk.map((d) => dayKey(d.d) + " " + (d.n ? d.k : "not logged")).join(", ")}.
Return a one-sentence summary and 2 to 4 tips. Each tip is one or two sentences, concrete (foods, portions, timing), kind, and tied to their goal. If it's still early in the day, suggest what the rest of the day could look like.` }],
      { type: "object", additionalProperties: false, required: ["summary", "tips"], properties: { summary: { type: "string" }, tips: { type: "array", items: { type: "string" } } } });
    $("aiOut").replaceChildren(el("p", { textContent: String(v.summary || "") }), el("ul", {}, (v.tips || []).slice(0, 4).map((s) => el("li", { textContent: String(s) }))));
  } catch (err) { $("aiOut").replaceChildren(el("div", { className: "tip warn" }, [el("div", { textContent: friendlyError(err) })])); }
  finally { $("aiBtn").disabled = false; }
});

// ---------- profile
const pfFields = { pfAge: "age", pfHeight: "height", pfWeight: "weight", pfTarget: "target" };
function syncProfileUI() {
  for (const [id, key] of Object.entries(pfFields)) $(id).value = profile[key] ?? "";
  document.querySelectorAll(".chips[data-pf]").forEach((g) => g.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(profile[g.dataset.pf]) === c.dataset.v)));
  $("paceBox").hidden = !profile.goal || profile.goal === "keep";
  $("apiKey").value = apiKey; $("goalOverride").value = goalOverride || "";
}
function renderPlan() {
  const p = plan();
  $("planEmpty").hidden = !!p; $("plan").hidden = !p;
  if (!p) return;
  $("tKcal").textContent = target(); $("tPro").textContent = p.protein + " g"; $("tCarb").textContent = p.carbs + " g"; $("tFat").textContent = p.fat + " g";
  let why = `Your body uses about ${p.tdee} kcal a day (${p.bmr} at rest, plus your activity). `;
  if (goalOverride >= 1000) why += `You set your own target of ${goalOverride} kcal. `;
  else if (p.goal === "lose") why += `Eating about ${p.tdee - p.kcal} kcal less than that leads to roughly ${p.clamped ? (((p.tdee - p.kcal) * 7) / 7700).toFixed(2) : p.pace} kg of weight loss a week. `;
  else if (p.goal === "gain") why += `Eating about ${p.kcal - p.tdee} kcal more leads to roughly ${p.pace} kg of gain a week. `;
  else why += "Eating about that much keeps your weight stable. ";
  if (p.weeks && !(goalOverride >= 1000)) { const d = new Date(); d.setDate(d.getDate() + p.weeks * 7); why += `At this pace you'd reach ${p.tw} kg in about ${p.weeks} weeks, around ${d.toLocaleDateString(undefined, { month: "long", year: "numeric" })}.`; }
  $("planWhy").textContent = why;
  const t = [];
  if (p.clamped) t.push(["warn", `Your target is held at ${p.floor} kcal, the usual safe minimum, so progress will be a bit slower than the pace you picked.`]);
  if (p.goal === "lose" && p.pace >= 0.75) t.push(["", "A fast pace is harder to keep up. If you feel tired or very hungry, switch to steady."]);
  if (p.tw && p.goal === "lose" && p.tw / ((profile.height / 100) ** 2) < 18.5) t.push(["warn", "Your goal weight is below the healthy BMI range for your height. Consider talking to a doctor or dietitian about a goal that's right for you."]);
  t.push(["good", `Aim for about ${Math.round(p.protein / 3)} g of protein at each main meal. It keeps you full${p.goal === "lose" ? " and protects muscle while you lose weight" : ""}.`]);
  $("planTips").replaceChildren(...t.map(([c, s]) => el("div", { className: "tip " + c }, [el("div", { textContent: s })])));
}
for (const [id, key] of Object.entries(pfFields)) $(id).addEventListener("input", () => { const v = parseFloat($(id).value); profile[key] = isFinite(v) ? v : ""; store.set("pc-profile", profile); renderPlan(); header(); });
document.querySelectorAll(".chips[data-pf]").forEach((g) => g.addEventListener("click", (e) => {
  const c = e.target.closest(".chip"); if (!c) return;
  profile[g.dataset.pf] = g.dataset.pf === "sex" || g.dataset.pf === "goal" ? c.dataset.v : +c.dataset.v;
  if (g.dataset.pf === "goal" && profile.goal !== "keep" && !profile.pace) profile.pace = 0.5;
  store.set("pc-profile", profile); syncProfileUI(); renderPlan(); header();
}));
// ---------- second person (for the week plan)
const p2Fields = { p2Age: "age", p2Height: "height", p2Weight: "weight", p2Own: "own" };
function partner() {
  const name = String(profile2.name || "").trim() || "Partner";
  const own = +profile2.own >= 1000 ? Math.round(+profile2.own) : 0;
  const p = plan({ ...profile2, pace: 0.5 });
  if (!p && !own) return null;
  const kcal = own || p.kcal;
  return { name, kcal, protein: p ? p.protein : Math.round(kcal * 0.075), sex: profile2.sex || "", line: `${name}: ${profile2.sex === "m" ? "male" : profile2.sex === "f" ? "female" : ""}${profile2.age ? ", " + profile2.age + " years" : ""}${profile2.weight ? ", " + profile2.weight + " kg" : ""}, goal ${profile2.goal === "lose" ? "lose weight" : profile2.goal === "gain" ? "gain weight" : "stay the same"}, ${kcal} kcal and ${p ? p.protein : "?"} g protein a day.` };
}
function syncP2() {
  $("p2Name").value = profile2.name || "";
  for (const [id, key] of Object.entries(p2Fields)) $(id).value = profile2[key] ?? "";
  document.querySelectorAll(".chips[data-p2]").forEach((g) => g.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(profile2[g.dataset.p2]) === c.dataset.v)));
  const q = partner();
  $("p2Out").textContent = q ? `${q.name}'s target: about ${q.kcal} kcal and ${q.protein} g protein a day.` : "Add sex, age, height, weight and activity to get their target.";
  planner && planner.partnerChanged && planner.partnerChanged();
}
$("p2Name").addEventListener("input", () => { profile2.name = $("p2Name").value.slice(0, 20); store.set("pc-profile2", profile2); syncP2(); });
for (const [id, key] of Object.entries(p2Fields)) $(id).addEventListener("input", () => { const v = parseFloat($(id).value); profile2[key] = isFinite(v) ? v : ""; store.set("pc-profile2", profile2); syncP2(); });
document.querySelectorAll(".chips[data-p2]").forEach((g) => g.addEventListener("click", (e) => {
  const c = e.target.closest(".chip"); if (!c) return;
  profile2[g.dataset.p2] = g.dataset.p2 === "act" ? +c.dataset.v : c.dataset.v;
  store.set("pc-profile2", profile2); syncP2();
}));

$("apiKey").addEventListener("change", () => { apiKey = $("apiKey").value.trim(); store.set("pc-key", apiKey); header(); });
$("goalOverride").addEventListener("change", () => { const v = r0($("goalOverride").value); goalOverride = v >= 1000 ? v : 0; store.set("pc-goalOverride", goalOverride); renderPlan(); header(); });

// ---------- backup and restore
function backupInfo() {
  const last = store.get("pc-lastBackup", 0);
  let kb = 0; try { kb = Math.round((localStorage.getItem("pc-meals") || "").length / 1024); } catch {}
  $("bkInfo").textContent = `${meals.length} meals saved on this phone, using ${kb < 1024 ? kb + " KB" : (kb / 1024).toFixed(1) + " MB"}. ` +
    (last ? "Last backup " + new Date(last).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) + "." : "Never backed up.");
}
async function backup() {
  const data = JSON.stringify({ app: "plate-check", version: 4, exported: new Date().toISOString(), profile, profile2, stock: kitchen.all(), receipts: receipts.all(), goalOverride, burned, recipes: planner.getSaved(), meals });
  const name = "plate-check-backup-" + dayKey(new Date()) + ".json";
  const file = new File([data], name, { type: "application/json" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: "Plate check backup" });
    else { const a = el("a", { href: URL.createObjectURL(file), download: name }); document.body.append(a); a.click(); a.remove(); }
    store.set("pc-lastBackup", Date.now()); backupInfo();
  } catch (e) {
    if (e && e.name === "AbortError") return;
    backupInfo(); $("bkInfo").textContent += " Could not save the backup: " + ((e && e.message) || "unknown error");
  }
}
$("backupBtn").addEventListener("click", backup);
$("restoreBtn").addEventListener("click", () => $("restoreFile").click());
$("restoreFile").addEventListener("change", async (e) => {
  const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.app !== "plate-check" || !Array.isArray(d.meals)) throw new Error("This is not a Plate check backup file.");
    const have = new Set(meals.map((m) => m.id));
    const clean = d.meals.filter((m) => m && typeof m.id === "string" && !have.has(m.id) && typeof m.day === "string").map((m) => ({
      id: m.id, title: String(m.title || "Meal").slice(0, 80), meal: String(m.meal || ""), kcal: r0(m.kcal),
      protein_g: r0(m.protein_g), carbs_g: r0(m.carbs_g), fat_g: r0(m.fat_g),
      items: Array.isArray(m.items) ? m.items.slice(0, 30).map((i) => ({ name: String(i.name || "").slice(0, 60), kcal: r0(i.kcal) })) : [],
      thumb: /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(m.thumb || "") ? m.thumb : "", day: m.day.slice(0, 10), at: Number(m.at) || Date.now(),
      analysis: m.analysis && typeof m.analysis === "object" ? { verdict: String(m.analysis.verdict || ""), score: r0(m.analysis.score), positives: (Array.isArray(m.analysis.positives) ? m.analysis.positives : []).slice(0, 3).map(String), improvements: (Array.isArray(m.analysis.improvements) ? m.analysis.improvements : []).slice(0, 3).map(String), swap: String(m.analysis.swap || ""), advice: String(m.analysis.advice || "") } : null,
      detail: m.detail && typeof m.detail === "object" ? { items: (Array.isArray(m.detail.items) ? m.detail.items : []).slice(0, 30).map((i) => ({ name: String(i.name || "").slice(0, 60), portion: String(i.portion || "").slice(0, 40), kcal: r0(i.kcal), p: r0(i.p), c: r0(i.c), f: r0(i.f), facts: String(i.facts || "").slice(0, 200) })), notes: String(m.detail.notes || "").slice(0, 300), answers: Object.fromEntries(Object.entries(m.detail.answers || {}).slice(0, 6).map(([q, x]) => [String(q).slice(0, 120), String(x).slice(0, 120)])), label: String(m.detail.label || "").slice(0, 400) } : undefined,
    }));
    meals = meals.concat(clean);
    if (!saveMeals()) { meals.forEach((m) => { m.thumb = ""; }); saveMeals(); }
    if (d.profile && typeof d.profile === "object") {
      const p = {};
      for (const k of ["sex", "goal"]) if (typeof d.profile[k] === "string") p[k] = d.profile[k].slice(0, 8);
      for (const k of ["age", "height", "weight", "target", "act", "pace"]) if (d.profile[k] !== "" && isFinite(+d.profile[k])) p[k] = +d.profile[k];
      profile = { ...p, ...Object.fromEntries(Object.entries(profile).filter(([, v]) => v !== "" && v != null)) };
      store.set("pc-profile", profile);
    }
    if (d.profile2 && typeof d.profile2 === "object" && !Object.keys(profile2).length) {
      const p = {};
      for (const k of ["sex", "goal", "name"]) if (typeof d.profile2[k] === "string") p[k] = d.profile2[k].slice(0, 20);
      for (const k of ["age", "height", "weight", "act", "own"]) if (d.profile2[k] !== "" && isFinite(+d.profile2[k])) p[k] = +d.profile2[k];
      profile2 = p; store.set("pc-profile2", profile2); syncP2();
    }
    if (Array.isArray(d.receipts)) receipts.merge(d.receipts.slice(0, 2000));
    if (Array.isArray(d.stock) && d.stock.length && !kitchen.all().length) kitchen.replace(d.stock.slice(0, 300));
    if (d.burned && typeof d.burned === "object") { for (const [k, v] of Object.entries(d.burned)) if (/^\d{4}-\d{2}-\d{2}$/.test(k) && isFinite(+v) && burned[k] === undefined) burned[k] = r0(v); store.set("pc-burn", burned); }
    if (Array.isArray(d.recipes) && d.recipes.length) {
      const names = new Set(planner.getSaved().map((x) => x.name));
      const ok = d.recipes.filter((x) => x && typeof x.name === "string" && x.recipe && Array.isArray(x.recipe.steps) && Array.isArray(x.recipe.ingredients) && x.recipe.nutrition_per_serving && !names.has(x.name));
      planner.setSaved(planner.getSaved().concat(ok));
    }
    const g = r0(d.goalOverride || (d.goal !== 2000 ? d.goal : 0));
    if (g >= 1000 && !goalOverride) { goalOverride = g; store.set("pc-goalOverride", goalOverride); }
    syncProfileUI(); renderPlan(); header(); backupInfo();
    $("bkInfo").textContent = "Restored " + clean.length + " meals" + (d.meals.length > clean.length ? " (" + (d.meals.length - clean.length) + " were already here)." : ".");
  } catch (err) { $("bkInfo").textContent = "Could not restore: " + (err.message || "the file could not be read."); }
});

// ---------- kitchen stock
const kitchen = initKitchen({ $, el, r0, ask, friendlyError, store, decodeSmall, toJpeg });
const stockRow = () => { $("fromStockRow").hidden = !kitchen.all().length; };
kitchen.onChange(stockRow); stockRow();
const receipts = initReceipts({ $, el, ask, friendlyError, store, decodeSmall, toJpeg, kitchen,
  AISLES: ["Produce", "Meat & fish", "Dairy & eggs", "Bakery", "Pantry", "Spices & sauces", "Frozen", "Other"] });

// ---------- planner
const planner = initPlanner({ kitchen, receipts,
  $, el, r0, ask, friendlyError, profileLine, store, show,
  remainingToday: () => target() - dayTotals(dayKey(new Date())).k,
  targetFor: (k) => target(k),
  baseTarget: () => { const p = plan(); return goalOverride >= 1000 ? goalOverride : p ? p.kcal : 2000; },
  partner,
  hasMeal: (id) => !!id && meals.some((m) => m.id === id),
  logServing(r, imageQuery) {
    const n = r.nutrition_per_serving, now = new Date();
    const hrs = now.getHours();
    const id = now.getTime().toString(36) + Math.random().toString(36).slice(2, 6);
    meals.push({ id, title: String(r.name).slice(0, 80), meal: hrs < 11 ? "Breakfast" : hrs < 15 ? "Lunch" : hrs < 18 ? "Snack" : "Dinner",
      kcal: r0(n.kcal), protein_g: r0(n.protein_g), carbs_g: r0(n.carbs_g), fat_g: r0(n.fat_g), items: [{ name: String(r.name).slice(0, 60), kcal: r0(n.kcal) }], thumb: "", day: dayKey(now), at: now.getTime(), analysis: null, source: "recipe" });
    saveMeals(); header();
    return id;
  },
});

// ---------- start
renderAgain(); renderRef();
refreshPlan = () => planner.refresh();
syncProfileUI(); syncP2(); renderPlan(); header(); backupInfo();
if (!plan() && !apiKey && !meals.length) show("profile");

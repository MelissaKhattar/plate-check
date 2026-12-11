import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-5";
const $ = (id) => document.getElementById(id);
const r0 = (n) => Math.round(Number(n) || 0);
const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());

// ---------- local storage helpers
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};
let apiKey = store.get("pc-key", "");
let goal = store.get("pc-goal", 2000);
let meals = store.get("pc-meals", []);
// keep storage small: drop meal thumbnails older than 60 days (the log entry itself stays)
{ const cut = Date.now() - 60 * 864e5; let changed = false;
  meals.forEach((m) => { if (m.thumb && m.at < cut) { m.thumb = ""; changed = true; } });
  if (changed) store.set("pc-meals", meals); }

let blob = null, b64 = "", thumb = "", est = null, answers = {}, cur = new Date();
let extras = []; // [{label, b64, url}] extra photos such as packaging or labels
let pendingLabel = "";
const choice = { meal: "", eaten: "" };

// ---------- chips
const h = new Date().getHours();
choice.meal = h < 11 ? "Breakfast" : h < 15 ? "Lunch" : h < 18 ? "Snack" : "Dinner";
document.querySelectorAll(".chips").forEach((g) => {
  const sync = () => g.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", c.textContent === choice[g.dataset.group]));
  g.addEventListener("click", (e) => {
    const c = e.target.closest(".chip"); if (!c) return;
    const k = g.dataset.group; choice[k] = choice[k] === c.textContent ? "" : c.textContent; sync();
  });
  sync();
});

function status(msg, err) { const s = $("status"); s.hidden = !msg; s.textContent = msg || ""; s.classList.toggle("err", !!err); }

// ---------- settings
function refreshSetup() { $("setup").hidden = !!apiKey; $("goalLbl").textContent = "Goal " + goal + " kcal"; }
function openSettings() { $("apiKey").value = apiKey; $("goal").value = goal; $("settings").showModal(); }
$("openSettings").addEventListener("click", openSettings);
$("setupBtn").addEventListener("click", openSettings);
$("settings").addEventListener("close", () => {
  if ($("settings").returnValue !== "ok") return;
  apiKey = $("apiKey").value.trim(); store.set("pc-key", apiKey);
  const g = r0($("goal").value); if (g >= 500) { goal = g; store.set("pc-goal", goal); }
  refreshSetup(); renderLog();
});

// ---------- photo
async function shrink(file, max, q) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
  let w, hh, src;
  if (bmp) { w = bmp.width; hh = bmp.height; src = bmp; }
  else { const im = new Image(); im.src = URL.createObjectURL(file); await im.decode(); w = im.naturalWidth; hh = im.naturalHeight; src = im; }
  const k = Math.min(1, max / Math.max(w, hh));
  const c = document.createElement("canvas"); c.width = r0(w * k); c.height = r0(hh * k);
  c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", q);
}
async function onFile(e) {
  const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
  status("Preparing photo…");
  try {
    const url = await shrink(f, 1280, 0.85);
    b64 = url.split(",")[1]; blob = true;
    $("photo").src = url; $("photo").hidden = false; $("empty").hidden = true;
    thumb = await shrink(f, 160, 0.6);
    est = null; answers = {}; extras = []; renderExtras(); $("result").hidden = true; $("go").disabled = false; status("");
  } catch { status("That photo could not be read. Try a JPEG or PNG.", true); }
}
$("cam").addEventListener("change", onFile);
$("lib").addEventListener("change", onFile);
$("camBtn").addEventListener("click", () => $("cam").click());
$("libBtn").addEventListener("click", () => $("lib").click());

// ---------- Claude call
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "items", "low_kcal", "high_kcal", "confidence", "notes", "questions", "photo_requests"],
  properties: {
    title: { type: "string" },
    items: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["name", "portion", "kcal", "protein_g", "carbs_g", "fat_g"],
        properties: {
          name: { type: "string" }, portion: { type: "string" },
          kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" },
        },
      },
    },
    low_kcal: { type: "number" },
    high_kcal: { type: "number" },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    notes: { type: "string" },
    questions: { type: "array", items: { type: "string" } },
    photo_requests: { type: "array", items: { type: "string" } },
  },
};

function prompt() {
  const extra = [];
  if (choice.meal) extra.push("Meal: " + choice.meal);
  if (choice.eaten) extra.push("Amount eaten: " + choice.eaten + " (scale every item accordingly)");
  if ($("notes").value.trim()) extra.push("Notes from the person: " + $("notes").value.trim());
  for (const [q, a] of Object.entries(answers)) if (a.trim()) extra.push("Q: " + q + " A: " + a.trim());
  return `Estimate the calories of the meal in this photo.
Identify each distinct food or drink. Judge portions from visual cues (a dinner plate is about 26 cm, cutlery, hands, packaging). Include likely hidden calories such as cooking oil, butter, dressings and sugar, and mention those assumptions in notes. Use standard nutrition database values.
${extra.length ? "Extra information from the person:\n" + extra.join("\n") : "No extra information was given."}
low_kcal and high_kcal are a realistic range for the whole meal. questions: up to 3 short questions whose answers would most change the estimate (empty if none).
photo_requests: when an item looks packaged or branded (a yogurt pot, a snack bar, a drink bottle, a ready meal, a cereal box) and a photo of its nutrition label or packaging would clearly raise confidence, ask for it, e.g. "Nutrition label on the yogurt pot". At most 2, empty if not useful, and never ask again for a photo already provided.
${extras.length ? "Extra photos provided after the meal photo, in order: " + extras.map((x, i) => (i + 2) + ") " + x.label).join("; ") + ". Use any nutrition labels in them (per-100 g or per-serving values) in preference to estimates." : ""} If the photo shows no food, return no items and explain in notes.`;
}

async function estimate() {
  if (!blob) return;
  if (!apiKey) { openSettings(); return; }
  $("go").disabled = true; $("redo").disabled = true; status("Looking at your plate…");
  try {
    const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: "You are a careful nutritionist who estimates meal calories from photos.",
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
          ...extras.map((x) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: x.b64 } })),
          { type: "text", text: prompt() },
        ],
      }],
    });
    if (res.stop_reason === "refusal") throw new Error("Claude declined to analyse this photo.");
    if (res.stop_reason === "max_tokens") throw new Error("The answer was cut off. Try again.");
    const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    const v = JSON.parse(text);
    est = v;
    est.items = (v.items || []).map((i) => ({ name: String(i.name || "Item"), portion: String(i.portion || ""), kcal: r0(i.kcal), p: r0(i.protein_g), c: r0(i.carbs_g), f: r0(i.fat_g) }));
    status(est.items.length ? "" : String(v.notes || "No food found in this photo."), !est.items.length);
    render();
  } catch (err) {
    let m = (err && err.message) || "Something went wrong. Try again.";
    if (err instanceof Anthropic.AuthenticationError) m = "Your API key was not accepted. Check it in Settings.";
    else if (err instanceof Anthropic.PermissionDeniedError) m = "Your API key is not allowed to do this. Check your Anthropic account.";
    else if (err instanceof Anthropic.RateLimitError) m = "Too many requests just now. Wait a minute and try again.";
    else if (err instanceof Anthropic.BadRequestError && /credit|billing/i.test(err.message)) m = "Your Anthropic account is out of credit. Add credit in the Anthropic console.";
    else if (err instanceof Anthropic.APIConnectionError) m = "Could not reach Claude. Check your internet connection.";
    else if (err instanceof Anthropic.APIError) m = "Claude returned an error: " + err.message;
    status(m, true);
  } finally { $("go").disabled = !blob; $("redo").disabled = false; }
}
$("go").addEventListener("click", estimate);
$("redo").addEventListener("click", estimate);

// ---------- result rendering (DOM only, no innerHTML with model text)
const el = (tag, props = {}, kids = []) => { const n = Object.assign(document.createElement(tag), props); for (const k of kids) n.append(k); return n; };
const totals = (items) => items.reduce((a, i) => ({ k: a.k + i.kcal, p: a.p + i.p, c: a.c + i.c, f: a.f + i.f }), { k: 0, p: 0, c: 0, f: 0 });
function render() {
  if (!est || !est.items.length) { $("result").hidden = true; return; }
  $("result").hidden = false;
  const t = totals(est.items);
  $("kcal").textContent = t.k;
  const lo = r0(est.low_kcal), hi = r0(est.high_kcal);
  $("range").textContent = (lo && hi && hi > lo ? `kcal · likely ${lo}–${hi}` : "kcal") + (est.confidence ? ` · ${est.confidence} confidence` : "");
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
  const qs = Array.isArray(est.questions) ? est.questions.slice(0, 3).map(String) : [];
  $("qs").hidden = !qs.length;
  const have = new Set(extras.map((x) => x.label));
  const prs = Array.isArray(est.photo_requests) ? est.photo_requests.slice(0, 2).map(String).filter((r) => !have.has(r)) : [];
  $("ps").hidden = !prs.length;
  $("plist").replaceChildren(...prs.map((r) => {
    const b = el("button", { className: "btn", type: "button", textContent: "Take photo" });
    b.addEventListener("click", () => { pendingLabel = r; $("packFile").click(); });
    return el("div", { className: "preq" }, [el("span", { textContent: r }), b]);
  }));
  $("qlist").replaceChildren(...qs.flatMap((q, n) => {
    const lab = el("label", { htmlFor: "q" + n, textContent: q }); lab.style.cssText = "color:inherit;opacity:.85";
    const inp = el("input", { type: "text", id: "q" + n, value: answers[q] || "" });
    inp.style.cssText = "background:#ffffff14;color:inherit;border-color:#ffffff33";
    inp.addEventListener("input", () => { answers[q] = inp.value; });
    return [lab, inp];
  }));
}

// ---------- extra photos (packaging, labels)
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
    const url = await shrink(f, 1400, 0.85); // labels need detail to be readable
    extras.push({ label: pendingLabel || "Packaging or nutrition label", b64: url.split(",")[1], url });
    renderExtras(); render();
    status("Photo added. Tap Re-estimate to use it.");
  } catch { status("That photo could not be read. Try again.", true); }
});

// ---------- daily log
function dayLabel() {
  const t = dayKey(new Date()), k = dayKey(cur); const y = new Date(); y.setDate(y.getDate() - 1);
  return k === t ? "Today" : k === dayKey(y) ? "Yesterday" : cur.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}
function renderLog() {
  $("dayLbl").textContent = dayLabel();
  $("next").disabled = dayKey(cur) >= dayKey(new Date());
  const list = meals.filter((m) => m.day === dayKey(cur)).sort((a, b) => a.at - b.at);
  const tot = list.reduce((a, m) => a + r0(m.kcal), 0);
  $("dayTot").textContent = `${tot} kcal eaten · ${Math.max(0, goal - tot)} left`;
  $("barI").style.width = Math.min(100, (tot / goal) * 100) + "%";
  $("bar").classList.toggle("over", tot > goal);
  $("log").replaceChildren(...list.map((m) => {
    const pic = m.thumb ? el("img", { src: m.thumb, alt: "" }) : el("div", { className: "ph" });
    const time = new Date(m.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const x = el("button", { className: "x", type: "button", textContent: "×" });
    x.setAttribute("aria-label", "Delete " + m.title);
    x.addEventListener("click", () => { meals = meals.filter((o) => o.id !== m.id); store.set("pc-meals", meals); renderLog(); });
    const t = el("div", { textContent: m.title }); t.style.fontWeight = "700";
    return el("li", {}, [pic, el("div", {}, [t, el("div", { className: "m", textContent: (m.meal ? m.meal + " · " : "") + time })]), el("span", { className: "k", textContent: r0(m.kcal) }), x]);
  }));
  $("logMsg").hidden = !!list.length;
  backupInfo();
}
$("prev").addEventListener("click", () => { cur.setDate(cur.getDate() - 1); renderLog(); });
$("next").addEventListener("click", () => { cur.setDate(cur.getDate() + 1); renderLog(); });

$("save").addEventListener("click", () => {
  if (!est || !est.items.length) return;
  const t = totals(est.items), now = new Date();
  const entry = {
    id: now.getTime().toString(36) + Math.random().toString(36).slice(2, 6),
    title: String(est.title || est.items.map((i) => i.name).slice(0, 3).join(", ")).slice(0, 80),
    meal: choice.meal, kcal: t.k, protein_g: t.p, carbs_g: t.c, fat_g: t.f,
    items: est.items.map((i) => ({ name: i.name.slice(0, 60), kcal: i.kcal })),
    thumb, day: dayKey(now), at: now.getTime(),
  };
  meals.push(entry);
  if (!store.set("pc-meals", meals)) {
    // storage full: drop photos older than 30 days and retry, then without this photo
    const cut = Date.now() - 30 * 864e5; meals.forEach((m) => { if (m.at < cut) m.thumb = ""; });
    if (!store.set("pc-meals", meals)) { entry.thumb = ""; if (!store.set("pc-meals", meals)) { meals.pop(); status("Could not save: this phone's storage for the app is full.", true); return; } }
  }
  status("Added to today.");
  cur = new Date();
  blob = null; b64 = ""; est = null; answers = {}; extras = []; renderExtras(); $("notes").value = "";
  $("photo").hidden = true; $("empty").hidden = false; $("result").hidden = true; $("go").disabled = true;
  renderLog();
});


// ---------- keep data safe: ask the browser not to evict, backup and restore
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

function backupInfo() {
  const last = store.get("pc-lastBackup", 0);
  let kb = 0; try { kb = Math.round((localStorage.getItem("pc-meals") || "").length / 1024); } catch {}
  $("bkInfo").textContent = meals.length + " meals saved on this phone, using " + (kb < 1024 ? kb + " KB" : (kb / 1024).toFixed(1) + " MB") + ". " +
    (last ? "Last backup " + new Date(last).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) + "." : "Never backed up.");
  $("bkNudge").hidden = !(meals.length >= 3 && Date.now() - last > 7 * 864e5);
}
async function backup() {
  const data = JSON.stringify({ app: "plate-check", version: 1, exported: new Date().toISOString(), goal, meals });
  const name = "plate-check-backup-" + dayKey(new Date()) + ".json";
  const file = new File([data], name, { type: "application/json" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "Plate check backup" });
    } else {
      const a = el("a", { href: URL.createObjectURL(file), download: name });
      document.body.append(a); a.click(); a.remove();
    }
    store.set("pc-lastBackup", Date.now());
  } catch (e) {
    if (e && e.name === "AbortError") return; // person closed the share sheet
    backupInfo(); $("bkInfo").textContent += " Could not save the backup: " + ((e && e.message) || "unknown error");
    return;
  }
  backupInfo();
}
$("backupBtn").addEventListener("click", backup);
$("nudgeBtn").addEventListener("click", backup);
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
    }));
    meals = meals.concat(clean);
    if (!store.set("pc-meals", meals)) { meals.forEach((m) => { m.thumb = ""; }); store.set("pc-meals", meals); }
    if (r0(d.goal) >= 500) { goal = r0(d.goal); store.set("pc-goal", goal); $("goal").value = goal; }
    refreshSetup(); renderLog();
    $("bkInfo").textContent = "Restored " + clean.length + " meals" + (d.meals.length > clean.length ? " (" + (d.meals.length - clean.length) + " were already here)." : ".");
  } catch (err) { $("bkInfo").textContent = "Could not restore: " + (err.message || "the file could not be read."); }
});

refreshSetup();
renderLog();

// Kitchen stock: what's in the fridge, freezer and cupboard. Filled from photos (Claude lists what it
// sees and asks about anything unclear) or by hand. Cooking takes ingredients off it, and the week's
// grocery list only shows what's missing. All the matching and maths runs on the phone.
export function initKitchen(d) {
  const { $, el, r0, ask, friendlyError, store, decodeSmall, toJpeg } = d;
  const WHERE = ["Fridge", "Freezer", "Cupboard"], SPOIL = ["use soon", "this week", "keeps"];
  let stock = store.get("pc-stock", []);
  let where = "Fridge", shots = [], found = null, qAnswers = {};
  const listeners = [];

  // ---------- names and units, so "Tomatoes 1 kg" and "tomato 300 g" match
  const norm = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()
    .split(" ").map((w) => (w.length > 3 ? w.replace(/(oes|ies|s)$/, (m) => (m === "ies" ? "y" : m === "oes" ? "o" : "")) : w)).join(" ");
  function unitOf(amount, unit) {
    let a = +amount || 0, u = String(unit || "").toLowerCase().trim();
    if (u === "kg") { a *= 1000; u = "g"; } else if (u === "l" || u === "litre" || u === "liter") { a *= 1000; u = "ml"; }
    else if (u === "cl") { a *= 10; u = "ml"; } else if (/^(pc|pcs|piece|pieces|x|item|items|whole)$/.test(u)) u = "";
    return [a, u];
  }
  const cleanItem = (i) => {
    const [amount, unit] = unitOf(i.amount, i.unit);
    return { id: i.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: String(i.name || "").toLowerCase().trim().slice(0, 50), amount: Math.max(0, Math.round(amount * 10) / 10), unit: unit.slice(0, 8),
      where: WHERE.includes(i.where) ? i.where : "Fridge", spoil: SPOIL.includes(i.spoil) ? i.spoil : "this week", at: +i.at || Date.now() };
  };
  stock = (Array.isArray(stock) ? stock : []).map(cleanItem).filter((i) => i.name);
  const save = () => { store.set("pc-stock", stock); render(); listeners.forEach((f) => f()); };

  // best stock match for an ingredient: same name, else one name contained in the other
  function find(name, unit) {
    const n = norm(name); if (!n) return null;
    const same = stock.filter((s) => s.unit === unit);
    return same.find((s) => norm(s.name) === n)
      || same.filter((s) => { const m = norm(s.name); return m.length >= 3 && (n.includes(m) || m.includes(n)); }).sort((a, b) => b.name.length - a.name.length)[0] || null;
  }
  function anyUnit(name) { for (const u of ["g", "ml", ""]) { const s = find(name, u); if (s) return s; } return stock.find((s) => norm(s.name) === norm(name)) || null; }
  function have(name, unit) { const [, u] = unitOf(0, unit); const s = find(name, u); return s ? s.amount : 0; }
  function add(items) {
    for (const raw of items) {
      const i = cleanItem(raw); if (!i.name) continue;
      const s = stock.find((x) => norm(x.name) === norm(i.name) && x.unit === i.unit && x.where === i.where);
      if (s) { s.amount = Math.round((s.amount + i.amount) * 10) / 10; s.spoil = i.spoil; s.at = Date.now(); } else stock.push(i);
    }
    save();
  }
  // take cooked ingredients off the stock; returns what was taken
  function deduct(ings, factor = 1) {
    const taken = [];
    for (const g of ings || []) {
      const [a, u] = unitOf((+g.amount || 0) * factor, g.unit); if (!a) continue;
      const s = find(g.name, u); if (!s) continue;
      s.amount = Math.round((s.amount - a) * 10) / 10; taken.push(s.name);
      if (s.amount <= 0) stock = stock.filter((x) => x !== s);
    }
    if (taken.length) save();
    return taken;
  }
  // a logged photo meal: portions look like "150 g", "2 slices", "1 cup"
  function deductPortions(items) {
    return deduct(items.map((i) => {
      const p = String(i.portion || "").toLowerCase();
      const m = p.match(/(\d+(?:[.,]\d+)?)\s*(kg|g|ml|l)\b/) || p.match(/^(\d+(?:[.,]\d+)?)\s*()/);
      return m ? { name: i.name, amount: parseFloat(m[1].replace(",", ".")), unit: m[2] } : null;
    }).filter(Boolean));
  }
  const qty = (a, u) => (u === "g" && a >= 1000 ? Math.round(a / 100) / 10 + " kg" : u === "ml" && a >= 1000 ? Math.round(a / 100) / 10 + " l" : (Math.round(a * 10) / 10) + (u ? " " + u : ""));
  function text() {
    if (!stock.length) return "";
    const order = (s) => SPOIL.indexOf(s.spoil);
    return "Already in their kitchen (use these first, the \u201cuse soon\u201d ones in the first days; only buy what's missing): " +
      [...stock].sort((a, b) => order(a) - order(b)).slice(0, 90).map((s) => `${s.name} ${qty(s.amount, s.unit)}${s.spoil === "use soon" ? " [use soon]" : ""}`).join("; ") + ".";
  }

  // ---------- photo scan
  document.querySelectorAll("#kiWhere .chip").forEach((c) => c.addEventListener("click", () => { where = c.textContent; syncWhere(); }));
  const syncWhere = () => document.querySelectorAll("#kiWhere .chip").forEach((c) => c.setAttribute("aria-pressed", String(c.textContent === where)));
  syncWhere();
  async function onShots(e) {
    const files = [...(e.target.files || [])]; e.target.value = "";
    for (const f of files.slice(0, 4 - shots.length)) {
      try { const img = await decodeSmall(f, 1280); try { shots.push({ url: toJpeg(img, 1280, 0.82), thumb: toJpeg(img, 160, 0.6) }); } finally { img.free(); } }
      catch { status("That photo could not be read. Try again.", true); }
    }
    renderShots();
  }
  function renderShots() {
    $("kiShots").replaceChildren(...shots.map((s, n) => {
      const del = el("button", { type: "button", textContent: "×" }); del.setAttribute("aria-label", "Remove photo");
      del.addEventListener("click", () => { shots.splice(n, 1); renderShots(); });
      return el("figure", {}, [el("img", { src: s.thumb, alt: "" }), del]);
    }));
    $("kiGo").disabled = !shots.length;
    $("kiCamBtn").disabled = $("kiLibBtn").disabled = shots.length >= 4;
  }
  $("kiCam").addEventListener("change", onShots); $("kiLib").addEventListener("change", onShots);
  $("kiCamBtn").addEventListener("click", () => $("kiCam").click()); $("kiLibBtn").addEventListener("click", () => $("kiLib").click());

  const SCAN = { type: "object", additionalProperties: false, required: ["items", "questions"], properties: {
    items: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "amount", "unit", "spoil", "sure"], properties: {
      name: { type: "string" }, amount: { type: "number" }, unit: { type: "string" }, spoil: { type: "string", enum: SPOIL }, sure: { type: "boolean" } } } },
    questions: { type: "array", items: { type: "object", additionalProperties: false, required: ["item", "question"], properties: { item: { type: "string" }, question: { type: "string" } } } } } };
  const RULES = `Names: plain generic shopping-list names, lower case ("milk", "greek yogurt", "red pepper", "chicken breast"); add the brand only if it matters for nutrition. One entry per kind of food.
Amounts: your best estimate of how much is left, in g or ml, or a count with unit "" for things like eggs, apples, wraps. Packaged items: use the pack size printed or typical for that pack.
spoil: "use soon" for fresh meat and fish, opened dairy, soft fruit, salad, herbs, cooked leftovers; "this week" for most other fresh food; "keeps" for dry, tinned, frozen and long-life food.
sure: false when you're guessing what something is or how much is left.
questions: at most 4 short questions about things you really can't tell from the photo (what's in a jar or box, how full something is, if it's opened), each naming the item it's about. No questions if everything is clear.`;
  async function scan() {
    $("kiGo").disabled = true; status("Looking at your " + where.toLowerCase() + "…");
    try {
      const v = await ask([...shots.map((s) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: s.url.split(",")[1] } })),
        { type: "text", text: `These photos show the person's ${where.toLowerCase()}. List every food and drink item you can see, so the app can keep track of their stock and plan meals that use it up. Ignore non-food things.\n${RULES}` }], SCAN);
      found = (v.items || []).map((i) => ({ ...cleanItem({ ...i, where }), sure: !!i.sure })); qAnswers = {};
      found.questions = (v.questions || []).slice(0, 4);
      status(""); renderFound();
    } catch (err) { status(friendlyError(err), true); }
    finally { $("kiGo").disabled = !shots.length; }
  }
  // answers are sent with the list as text, not the photos again, so it's cheap
  async function recheck() {
    const qa = found.questions.map((q, n) => [q, (qAnswers[n] || "").trim()]).filter(([, a]) => a);
    if (!qa.length) return;
    $("kiRecheck").disabled = true; status("Updating the list with your answers…");
    try {
      const v = await ask([{ type: "text", text: `You listed these items from photos of someone's ${where.toLowerCase()}:\n${JSON.stringify(found.map(({ name, amount, unit, spoil }) => ({ name, amount, unit, spoil })))}\nThey answered your questions:\n${qa.map(([q, a]) => `${q.item}: ${q.question} \u2192 ${a}`).join("\n")}\nReturn the corrected full list. Only ask a new question if an answer made something unclear.\n${RULES}` }], SCAN);
      found = (v.items || []).map((i) => ({ ...cleanItem({ ...i, where }), sure: true })); found.questions = (v.questions || []).slice(0, 2); qAnswers = {};
      status(""); renderFound();
    } catch (err) { status(friendlyError(err), true); }
    finally { $("kiRecheck").disabled = false; }
  }
  function renderFound() {
    $("kiReview").hidden = !found;
    if (!found) return;
    $("kiQs").replaceChildren(...found.questions.map((q, n) => {
      const inp = el("input", { type: "text", placeholder: "Your answer", value: qAnswers[n] || "" });
      inp.addEventListener("input", () => { qAnswers[n] = inp.value; $("kiRecheck").hidden = !Object.values(qAnswers).some((a) => a.trim()); });
      return el("div", { className: "q" }, [el("label", { textContent: q.question }), inp]);
    }));
    $("kiRecheck").hidden = true;
    $("kiFound").replaceChildren(...found.map((i, n) => row(i, () => { found.splice(n, 1); renderFound(); }, i.sure ? "" : "not sure")));
    $("kiAdd").textContent = `Add ${found.length} item${found.length === 1 ? "" : "s"} to my ${where.toLowerCase()}`;
  }
  // one editable line: name, amount, unit, remove
  function row(i, onDel, flag) {
    const name = el("input", { type: "text", value: i.name, className: "kname" }); name.setAttribute("aria-label", "Item");
    const amt = el("input", { type: "number", value: i.amount, inputMode: "decimal", step: "any", className: "kamt" }); amt.setAttribute("aria-label", "Amount");
    const unit = el("input", { type: "text", value: i.unit, placeholder: "pcs", className: "kunit" }); unit.setAttribute("aria-label", "Unit");
    name.addEventListener("change", () => { i.name = name.value.toLowerCase().trim().slice(0, 50); onEdit(i); });
    amt.addEventListener("change", () => { i.amount = Math.max(0, +amt.value || 0); onEdit(i); });
    unit.addEventListener("change", () => { const [a, u] = unitOf(i.amount, unit.value); i.amount = a; i.unit = u; onEdit(i); });
    const del = el("button", { className: "x", type: "button", textContent: "×" }); del.setAttribute("aria-label", "Remove " + i.name);
    del.addEventListener("click", onDel);
    const tag = flag || (i.spoil === "use soon" ? "use soon" : "");
    return el("div", { className: "krow" }, [el("div", { className: "kn" }, [name, tag ? el("span", { className: "ktag" + (flag ? " q" : ""), textContent: tag }) : ""]), amt, unit, del]);
  }
  function onEdit(i) { if (stock.includes(i)) { if (!i.name || i.amount <= 0) stock = stock.filter((x) => x !== i); save(); } }
  $("kiGo").addEventListener("click", scan);
  $("kiRecheck").addEventListener("click", recheck);
  $("kiAdd").addEventListener("click", () => {
    add(found.filter((i) => i.name && i.amount > 0));
    found = null; shots = []; renderShots(); renderFound(); status("Added to your stock.");
    setTimeout(() => status(""), 2500);
  });
  $("kiDiscard").addEventListener("click", () => { found = null; renderFound(); });

  // ---------- add by hand
  $("kiNewAdd").addEventListener("click", () => {
    const n = $("kiNewName").value.trim(); if (!n) { $("kiNewName").focus(); return; }
    add([{ name: n, amount: +$("kiNewAmt").value || 1, unit: $("kiNewUnit").value, where: $("kiNewWhere").value, spoil: $("kiNewWhere").value === "Fridge" ? "this week" : "keeps" }]);
    $("kiNewName").value = ""; $("kiNewAmt").value = ""; $("kiNewUnit").value = "";
  });
  $("kiClear").addEventListener("click", () => { if (stock.length && confirm("Empty your whole stock list?")) { stock = []; save(); } });

  function status(msg, err) { const s = $("kiStatus"); s.hidden = !msg; s.textContent = msg || ""; s.className = "status" + (err ? " err" : ""); }
  function render() {
    const soon = stock.filter((s) => s.spoil === "use soon").length;
    $("kiCount").textContent = stock.length ? `${stock.length} items${soon ? " · " + soon + " to use soon" : ""}` : "";
    $("kiEmpty").hidden = !!stock.length;
    $("kiList").replaceChildren(...WHERE.map((w) => {
      const l = stock.filter((s) => s.where === w).sort((a, b) => SPOIL.indexOf(a.spoil) - SPOIL.indexOf(b.spoil) || a.name.localeCompare(b.name));
      return l.length ? el("div", { className: "aisle" }, [el("div", { className: "aname", textContent: w }), ...l.map((i) => row(i, () => { stock = stock.filter((x) => x !== i); save(); }))]) : "";
    }).filter(Boolean));
  }
  render();

  return {
    all: () => stock, have, anyUnit, add, norm, deduct, deductPortions, text, qty, unitOf, onChange: (f) => listeners.push(f),
    replace(list) { stock = (list || []).map(cleanItem).filter((i) => i.name); save(); },
  };
}

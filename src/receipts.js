// Receipts: photos of supermarket and butcher receipts are read once by Claude into items with prices.
// They build a price history per product (per kg, litre or piece), flag price rises, feed the week's
// cost estimate with real prices and can put the food into the kitchen stock. Only text is kept, no photos.
export function initReceipts(d) {
  const { $, el, ask, friendlyError, store, decodeSmall, toJpeg, kitchen, AISLES } = d;
  const STORES = ["Nettorama", "Albert Heijn", "Butcher", "Other"];
  let receipts = store.get("pc-receipts", []);
  let shots = [], draft = null, openItem = "";
  const listeners = [];
  const norm = kitchen.norm;
  const day = (s) => new Date(s + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const eur = (n) => "€" + (+n).toFixed(2);

  // ---------- photos
  async function onShots(e) {
    const files = [...(e.target.files || [])]; e.target.value = "";
    for (const f of files.slice(0, 3 - shots.length)) {
      try { const img = await decodeSmall(f, 1800); try { shots.push({ url: toJpeg(img, 1800, 0.85), thumb: toJpeg(img, 160, 0.6) }); } finally { img.free(); } }
      catch { status("That photo could not be read. Try again.", true); }
    }
    renderShots();
  }
  function renderShots() {
    $("prShots").replaceChildren(...shots.map((s, n) => {
      const del = el("button", { type: "button", textContent: "×" }); del.setAttribute("aria-label", "Remove photo");
      del.addEventListener("click", () => { shots.splice(n, 1); renderShots(); });
      return el("figure", {}, [el("img", { src: s.thumb, alt: "" }), del]);
    }));
    $("prGo").disabled = !shots.length;
    $("prCamBtn").disabled = $("prLibBtn").disabled = shots.length >= 3;
  }
  $("prCam").addEventListener("change", onShots); $("prLib").addEventListener("change", onShots);
  $("prCamBtn").addEventListener("click", () => $("prCam").click()); $("prLibBtn").addEventListener("click", () => $("prLib").click());

  const RECEIPT = { type: "object", additionalProperties: false, required: ["store", "store_name", "date", "total_eur", "items"], properties: {
    store: { type: "string", enum: STORES }, store_name: { type: "string" }, date: { type: "string" }, total_eur: { type: "number" },
    items: { type: "array", items: { type: "object", additionalProperties: false,
      required: ["receipt_text", "name", "food", "amount", "unit", "price_eur", "unit_price_eur", "per", "aisle"],
      properties: { receipt_text: { type: "string" }, name: { type: "string" }, food: { type: "boolean" }, amount: { type: "number" }, unit: { type: "string" },
        price_eur: { type: "number" }, unit_price_eur: { type: "number" }, per: { type: "string", enum: ["kg", "l", "piece"] }, aisle: { type: "string", enum: AISLES } } } } } };
  async function read() {
    $("prGo").disabled = true; status("Reading your receipt…");
    try {
      const v = await ask([...shots.map((s) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: s.url.split(",")[1] } })),
        { type: "text", text: `These photos show one shop receipt (several photos are parts of the same long receipt; don't count lines twice). The person lives in Utrecht and shops at Nettorama, Albert Heijn and an Arab butcher. Read every bought line.
store: which shop (Butcher for a butcher's receipt). store_name: the name printed on it. date: YYYY-MM-DD, or "" if you can't read it. total_eur: the total paid.
Per line: receipt_text as printed; name: the plain generic product in English, lower case, the same words every time so prices can be compared over the year ("chicken breast", "greek yogurt", "red pepper", "whole milk"); add the brand only for branded products where it matters ("coca-cola"). food: false for non-food (bags, cleaning, toiletries, deposit).
amount and unit: how much was bought in total, in g, ml, or a count with unit "" (use the pack size on the line or the usual pack size for that product). price_eur: what was paid for the line after any discount on it. unit_price_eur: price per kg, per litre or per piece (per), calculated from price and amount. aisle: supermarket aisle.` }], RECEIPT, { maxTokens: 24000, onText: (t) => status(`Reading your receipt… ${(t.match(/"receipt_text"/g) || []).length} lines so far.`) });
      draft = { id: Date.now().toString(36), store: STORES.includes(v.store) ? v.store : "Other", store_name: String(v.store_name || "").slice(0, 40),
        date: /^\d{4}-\d{2}-\d{2}$/.test(v.date) ? v.date : new Date().toISOString().slice(0, 10), total: Math.round(+v.total_eur * 100) / 100 || 0,
        items: (v.items || []).map(cleanLine).filter((i) => i.name) };
      status(""); renderDraft();
    } catch (err) { status(friendlyError(err), true); }
    finally { $("prGo").disabled = !shots.length; }
  }
  const cleanLine = (i) => ({ text: String(i.receipt_text || "").slice(0, 40), name: String(i.name || "").toLowerCase().trim().slice(0, 50), food: i.food !== false,
    amount: +i.amount || 0, unit: ["g", "ml", ""].includes(i.unit) ? i.unit : "", price: Math.round(+i.price_eur * 100) / 100 || 0,
    up: Math.round(+i.unit_price_eur * 100) / 100 || 0, per: ["kg", "l", "piece"].includes(i.per) ? i.per : "piece", aisle: AISLES.includes(i.aisle) ? i.aisle : "Other" });

  function renderDraft() {
    $("prReview").hidden = !draft; if (!draft) return;
    const sum = draft.items.reduce((a, i) => a + i.price, 0);
    $("prRevTitle").textContent = `${draft.store_name || draft.store}, ${day(draft.date)}`;
    $("prRevInfo").textContent = `${draft.items.length} lines, ${eur(sum)}` + (draft.total && Math.abs(draft.total - sum) > 0.05 ? ` (receipt total ${eur(draft.total)}: check for a missed or doubled line)` : "") + ". Remove anything that's wrong.";
    const date = el("input", { type: "date", value: draft.date }); date.addEventListener("change", () => { if (date.value) draft.date = date.value; renderDraft(); });
    const st = el("select", {}, STORES.map((s) => el("option", { textContent: s, selected: s === draft.store })));
    st.addEventListener("change", () => { draft.store = st.value; });
    $("prRevMeta").replaceChildren(el("div", { className: "row", style: "margin-top:6px" }, [st, date]));
    $("prRevList").replaceChildren(...draft.items.map((i, n) => {
      const del = el("button", { className: "x", type: "button", textContent: "×" }); del.setAttribute("aria-label", "Remove " + i.name);
      del.addEventListener("click", () => { draft.items.splice(n, 1); renderDraft(); });
      return el("div", { className: "prline" }, [el("div", {}, [el("div", { textContent: i.name + (i.food ? "" : " (not food)") }), el("div", { className: "prsub", textContent: `${i.text} · ${kitchen.qty(i.amount, i.unit)} · ${eur(i.up)}/${i.per}` })]), el("b", { textContent: eur(i.price) }), del]);
    }));
  }
  $("prGo").addEventListener("click", read);
  $("prDiscard").addEventListener("click", () => { draft = null; renderDraft(); });
  $("prSave").addEventListener("click", () => {
    if (!draft || !draft.items.length) return;
    receipts.push(draft);
    if ($("prToStock").checked) {
      const fridge = ["Produce", "Meat & fish", "Dairy & eggs"];
      kitchen.add(draft.items.filter((i) => i.food && i.amount > 0).map((i) => ({ name: i.name, amount: i.amount, unit: i.unit,
        where: i.aisle === "Frozen" ? "Freezer" : fridge.includes(i.aisle) ? "Fridge" : "Cupboard",
        spoil: i.aisle === "Meat & fish" ? "use soon" : fridge.includes(i.aisle) || i.aisle === "Bakery" ? "this week" : "keeps" })));
    }
    save(); draft = null; shots = []; renderShots(); renderDraft();
    status("Receipt saved."); setTimeout(() => status(""), 2500);
  });

  // ---------- price history, one line per product and unit, oldest first
  function history() {
    const map = new Map();
    for (const r of receipts) for (const i of r.items) {
      if (!i.food || !(i.up > 0)) continue;
      const k = norm(i.name) + "|" + i.per;
      if (!map.has(k)) map.set(k, { name: i.name, per: i.per, pts: [] });
      map.get(k).pts.push({ date: r.date, store: r.store, up: i.up });
    }
    for (const h of map.values()) {
      h.pts.sort((a, b) => a.date.localeCompare(b.date));
      h.last = h.pts[h.pts.length - 1];
      // compare with the previous price at the same shop when there is one, else any shop
      const before = h.pts.slice(0, -1), prev = [...before].reverse().find((p) => p.store === h.last.store) || before[before.length - 1];
      h.prev = prev || null;
      h.change = prev ? (h.last.up - prev.up) / prev.up : 0;
      h.first = h.pts[0];
    }
    return [...map.values()];
  }
  // what a grocery line would cost from her own receipts; null if she hasn't bought it yet
  function priceFor(name, amount, unit) {
    const n = norm(name); if (!n) return null;
    const per = unit === "g" ? "kg" : unit === "ml" ? "l" : unit === "" ? "piece" : null; if (!per) return null;
    const h = history().filter((x) => x.per === per);
    const hit = h.find((x) => norm(x.name) === n) || h.filter((x) => { const m = norm(x.name); return m.length >= 3 && (n.includes(m) || m.includes(n)); }).sort((a, b) => b.name.length - a.name.length)[0];
    if (!hit) return null;
    const qty = per === "piece" ? amount : amount / 1000;
    const byStore = {};
    for (const p of hit.pts) byStore[p.store] = p.up; // latest per shop
    const ups = Object.values(byStore);
    return { lo: Math.round(Math.min(...ups) * qty * 100) / 100, hi: Math.round(Math.max(...ups) * qty * 100) / 100, name: hit.name, date: hit.last.date };
  }
  function knownText(names) {
    const h = history(); if (!h.length) return "";
    const rel = names ? h.filter((x) => names.some((n) => { const a = norm(n), b = norm(x.name); return a.includes(b) || b.includes(a); })) : h;
    return rel.slice(0, 60).map((x) => `${x.name} ${eur(x.last.up)}/${x.per} at ${x.last.store} (${x.last.date})`).join("; ");
  }

  // ---------- view
  $("prSearch").addEventListener("input", () => renderList());
  function renderList() {
    const q = norm($("prSearch").value);
    const h = history().filter((x) => !q || norm(x.name).includes(q)).sort((a, b) => b.last.date.localeCompare(a.last.date) || a.name.localeCompare(b.name));
    $("prCount").textContent = receipts.length ? `${receipts.length} receipt${receipts.length === 1 ? "" : "s"}` : "";
    $("prEmpty").hidden = !!receipts.length;
    $("prList").replaceChildren(...h.slice(0, 200).map((x) => {
      const ch = x.prev && Math.abs(x.change) >= 0.02 ? el("span", { className: "pchg " + (x.change > 0 ? "up" : "down"), textContent: (x.change > 0 ? "+" : "−") + Math.round(Math.abs(x.change) * 100) + "%" }) : "";
      const b = el("button", { className: "pritem", type: "button" }, [el("div", {}, [el("div", { textContent: x.name }), el("div", { className: "prsub", textContent: `${x.last.store} · ${day(x.last.date)}${x.pts.length > 1 ? " · bought " + x.pts.length + " times" : ""}` })]),
        el("div", { style: "text-align:right" }, [el("b", { textContent: `${eur(x.last.up)}/${x.per}` }), ch])]);
      b.addEventListener("click", () => { openItem = openItem === x.name ? "" : x.name; renderList(); });
      const hist = openItem === x.name ? el("div", { className: "prhist" }, [...x.pts].reverse().map((p) => el("div", { textContent: `${day(p.date)} · ${p.store} · ${eur(p.up)}/${x.per}` }))) : "";
      return el("div", {}, [b, hist]);
    }));
    // price rises since the last time, newest first
    const ups = history().filter((x) => x.prev && x.change >= 0.05).sort((a, b) => b.change - a.change).slice(0, 5);
    $("prAlerts").replaceChildren(...(ups.length ? [el("div", { className: "tip warn" }, [el("div", {}, [el("b", { textContent: "Price rises" }), ...ups.map((x) =>
      el("div", { textContent: `${x.name}: ${eur(x.prev.up)} → ${eur(x.last.up)}/${x.per} (+${Math.round(x.change * 100)}%) at ${x.last.store}` }))])])] : []));
    $("prReceipts").replaceChildren(...[...receipts].sort((a, b) => b.date.localeCompare(a.date)).map((r) => {
      const del = el("button", { className: "x", type: "button", textContent: "×" }); del.setAttribute("aria-label", "Delete receipt");
      del.addEventListener("click", () => { if (confirm("Delete this receipt and its prices?")) { receipts = receipts.filter((x) => x !== r); save(); } });
      return el("div", { className: "prline" }, [el("div", {}, [el("div", { textContent: r.store_name || r.store }), el("div", { className: "prsub", textContent: `${day(r.date)} · ${r.items.length} lines` })]), el("b", { textContent: eur(r.items.reduce((a, i) => a + i.price, 0)) }), del]);
    }));
  }
  function status(msg, err) { const s = $("prStatus"); s.hidden = !msg; s.textContent = msg || ""; s.className = "status" + (err ? " err" : ""); }
  function save() { store.set("pc-receipts", receipts); renderList(); listeners.forEach((f) => f()); }
  renderList();

  return { all: () => receipts, priceFor, knownText, onChange: (f) => listeners.push(f),
    merge(list) { const have = new Set(receipts.map((r) => r.id)); receipts = receipts.concat((list || []).filter((r) => r && r.id && !have.has(r.id) && Array.isArray(r.items)).map((r) => ({ ...r, items: r.items.map((i) => ({ ...cleanLine({}), ...i })) }))); save(); } };
}

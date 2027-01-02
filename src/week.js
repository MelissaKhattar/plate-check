// Weekly meal plan: 7 days of meals that fit the daily targets, with one combined grocery list.
export function initWeek(d) {
  const { $, el, r0, ask, friendlyError, profileLine, store, targetFor, logPlanned, openRecipe, picture, prefs, AISLES, baseTarget, partner, onWho, hasMeal, kitchen, receipts } = d;
  const pad = (n) => String(n).padStart(2, "0");
  const keyOf = (dt) => dt.getFullYear() + "-" + pad(dt.getMonth() + 1) + "-" + pad(dt.getDate());
  const fromKey = (k) => { const [y, m, dd] = k.split("-").map(Number); return new Date(y, m - 1, dd); };

  let week = store.get("pc-week", null);
  let sel = null; // null: jump to today
  const ws = { slots: new Set(["Breakfast", "Lunch", "Dinner"]), start: "Today", time: "30 min", leftovers: true, who: store.get("pc-wkwho", "Just me") };
  const both = () => ws.who === "Both of us" && !!partner();
  // the second person eats the same meals in a portion sized to their own target
  function household() {
    const q = both() ? partner() : null;
    if (!q) return { f: 0, text: `Cooking for ${prefs.servings()} ${prefs.servings() === 1 ? "person" : "people"}; ingredient amounts cover all of them, nutrition is per person.` };
    const f = Math.round((q.kcal / Math.max(1000, baseTarget())) * 20) / 20;
    return { f, q, text: `Two people eat the same meals. Person 1 is described in the profile above. Person 2 is ${q.line}
Their portion is ${f} times person 1's portion of every meal (scaled to their targets). kcal, protein, carbs and fat are for person 1's portion only. Ingredient amounts cover both portions together (${Math.round((1 + f) * 100) / 100} portions), plus leftovers where planned.` };
  }
  function whoSync() {
    const q = partner();
    $("wkWho2").textContent = q ? "Me + " + q.name : "Both of us";
    $("wkWhoInfo").textContent = ws.who !== "Both of us" ? "" : q ? `${q.name} gets their own portion for about ${q.kcal} kcal a day; the grocery list covers both of you.` : "Add their details under Profile, in \u201cSomeone you cook for\u201d, so their portions fit their own target.";
    onWho && onWho();
  }

  // ---------- setup chips
  document.querySelectorAll("#wkSetup .chips[data-wk]").forEach((g) => {
    const key = g.dataset.wk;
    const sync = () => g.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", key === "slots" ? ws.slots.has(c.textContent) : key === "leftovers" ? ws.leftovers : key === "who" ? ws.who === (c.id === "wkWho2" ? "Both of us" : "Just me") : ws[key] === c.textContent));
    g.addEventListener("click", (e) => {
      const c = e.target.closest(".chip"); if (!c) return;
      if (key === "who") { ws.who = c.dataset.v || (c.id === "wkWho2" ? "Both of us" : "Just me"); store.set("pc-wkwho", ws.who); }
      else if (key === "slots") { ws.slots.has(c.textContent) ? ws.slots.delete(c.textContent) : ws.slots.add(c.textContent); if (!ws.slots.size) ws.slots.add(c.textContent); }
      else if (key === "leftovers") ws.leftovers = !ws.leftovers;
      else ws[key] = c.textContent;
      sync(); if (key === "who") whoSync();
    });
    sync();
  });
  whoSync();

  const MEAL = {
    type: "object", additionalProperties: false,
    required: ["slot", "name", "description", "time_min", "kcal", "protein_g", "carbs_g", "fat_g", "image_query", "leftover", "ingredients"],
    properties: {
      slot: { type: "string", enum: ["Breakfast", "Lunch", "Dinner", "Snack"] },
      name: { type: "string" }, description: { type: "string" }, time_min: { type: "integer" },
      kcal: { type: "integer" }, protein_g: { type: "integer" }, carbs_g: { type: "integer" }, fat_g: { type: "integer" },
      image_query: { type: "string" }, leftover: { type: "boolean" },
      ingredients: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "amount", "unit", "aisle"],
        properties: { name: { type: "string" }, amount: { type: "number" }, unit: { type: "string" }, aisle: { type: "string", enum: AISLES } } } },
    },
  };
  const WEEK = { type: "object", additionalProperties: false, required: ["days", "tips"],
    properties: { days: { type: "array", items: { type: "object", additionalProperties: false, required: ["meals"], properties: { meals: { type: "array", items: MEAL } } } },
      tips: { type: "array", items: { type: "string" } } } };

  const RULES = `Ingredient rules: amounts are for the number of people they cook for, metric (g, ml) or pieces with unit "" for counted items, "tbsp"/"tsp" for small amounts. Use plain generic names, the same spelling every time ("chicken breast", "red onion", "Greek yogurt"), so a shopping list can add them up. Include oil and spices.
Nutrition (kcal, protein, carbs, fat) is per person for that meal.
image_query: the plain English name of the dish type as a Wikipedia article would be titled.`;

  function startDate() {
    const t = new Date(); t.setHours(0, 0, 0, 0);
    if (ws.start === "Next Monday") { const add = (8 - t.getDay()) % 7 || 7; t.setDate(t.getDate() + add); }
    return t;
  }
  async function makeWeek() {
    const st = startDate(), days = [...Array(7)].map((_, i) => { const x = new Date(st); x.setDate(x.getDate() + i); return x; });
    const hh = household();
    const total = 7 * ws.slots.size;
    $("wkGo").disabled = true; status("Planning your week… this takes a few minutes. Keep the app open.");
    try {
      const v = await ask([{ type: "text", text: `Plan 7 days of meals for this person, one day after the other, like a good meal-planning app.
${profileLine()}
Days: ${days.map((x) => x.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" }) + " (target " + targetFor(keyOf(x)) + " kcal)").join("; ")}.
Meals to plan each day, in this order: ${[...ws.slots].join(", ")}. Weeknight cooking time at most ${ws.time}; weekends can take longer.
${hh.text}
${prefs.text()}
Planned meals should cover about ${ws.slots.has("Snack") ? "95" : ws.slots.size >= 3 ? "85" : "60"}% of each day's target, leaving room for drinks and extras. Hit the protein target across the day.
Variety: no dinner twice in the week unless it's a leftover, mix proteins, lots of vegetables, simple realistic breakfasts that can repeat 2 or 3 times.
${ws.leftovers ? `Cook once, eat twice: for 2 or 3 dinners, plan the next day's lunch as leftovers of it. A leftover meal has the same name, leftover true and no ingredients; the original dinner's ingredients then cover both meals.` : "No leftovers: every meal has its own ingredients, leftover false."}
${RULES}
description: one short sentence. tips: 2 short practical tips for this week (prep ahead, what to batch cook).
Return exactly 7 days.` }], WEEK, {
        maxTokens: 32000,
        onText: (t) => { const n = (t.match(/"slot"/g) || []).length; status(n ? `Planning your week… ${Math.min(n, total)} of ${total} meals written. Keep the app open.` : "Planning your week… Claude is thinking. Keep the app open."); },
      });
      const out = (v.days || []).slice(0, 7).map((dd, i) => ({ date: keyOf(days[i]), meals: (dd.meals || []).map(clean) }));
      week = { created: Date.now(), days: out, tips: (v.tips || []).slice(0, 3).map(String), checked: [],
        partner: hh.q ? { name: hh.q.name, f: hh.f, kcal: hh.q.kcal } : null, servings: hh.q ? 0 : prefs.servings() };
      store.set("pc-week", week); sel = null; status(""); render();
    } catch (err) { status(friendlyError(err), true); }
    finally { $("wkGo").disabled = false; }
  }
  const clean = (m) => ({ slot: String(m.slot), name: String(m.name), description: String(m.description || ""), time_min: r0(m.time_min), kcal: r0(m.kcal), protein_g: r0(m.protein_g), carbs_g: r0(m.carbs_g), fat_g: r0(m.fat_g),
    image_query: String(m.image_query || m.name), leftover: !!m.leftover,
    ingredients: (m.ingredients || []).map((i) => ({ name: String(i.name).toLowerCase().trim(), amount: +i.amount || 0, unit: String(i.unit || "").trim(), aisle: AISLES.includes(i.aisle) ? i.aisle : "Other" })) });
  function status(msg, err) { const s = $("wkStatus"); s.hidden = !msg; s.textContent = msg || ""; s.className = "status" + (err ? " err" : ""); }

  const cookText = () => week.partner
    ? `Two people eat it: person 1 (profile above) and ${week.partner.name}, whose portion is ${week.partner.f} times person 1's. Nutrition is for person 1's portion; ingredient amounts cover both portions (${Math.round((1 + week.partner.f) * 100) / 100} portions).`
    : `Cooking for ${week.servings || prefs.servings()}; nutrition per person.`;
  // who eats this dish and how many meals it covers, for the serving guide in the recipe
  function shareFor(src) {
    const meals = 1 + week.days.reduce((a, x) => a + x.meals.filter((y) => y.leftover && y.name === src.name).length, 0);
    const P = week.partner;
    return { meals, kcal: src.kcal, protein: src.protein_g, partner: P ? { name: P.name, f: P.f } : null, others: P ? 0 : Math.max(0, (week.servings || 1) - 1) };
  }
  // Adjust the whole week from one request: Claude returns only the meals that change
  const ADJ = { type: "object", additionalProperties: false, required: ["changes", "summary"], properties: {
    summary: { type: "string" },
    changes: { type: "array", items: { type: "object", additionalProperties: false, required: ["day", "slot", "action", "meal"], properties: {
      day: { type: "integer" }, slot: { type: "string", enum: ["Breakfast", "Lunch", "Dinner", "Snack"] }, action: { type: "string", enum: ["replace", "remove"] }, meal: MEAL } } } } };
  async function adjustWeek(wish) {
    const plan = week.days.map((x, di) => `Day ${di} (${fromKey(x.date).toLocaleDateString("en-GB", { weekday: "long" })}, target ${targetFor(x.date)} kcal): ` +
      x.meals.map((m) => `${m.slot}: ${m.name}${m.leftover ? " (leftovers)" : ""}, ${m.kcal} kcal, ${m.protein_g} g protein${m.eatenId ? " [already eaten, don't change]" : ""}`).join("; ")).join("\n");
    $("wkAdjGo").disabled = true; status("Adjusting your week…");
    try {
      const v = await ask([{ type: "text", text: `This is their current week plan:\n${plan}\n
They want this changed: "${wish}"
Change only the meals this request affects and keep everything else. For each changed meal return day (the number), slot, action "replace" with the full new meal, or "remove" (then meal can repeat the old name with empty ingredients). Keep calories and protein close to the old meal unless they asked otherwise. Never change meals marked already eaten.
If you replace a dinner whose leftovers are eaten the next day, its ingredients must cover both, and also return that leftover meal with leftover true and no ingredients. A new leftover meal must have the same name as the dinner it comes from.
${profileLine()}
${cookText()} ${prefs.text()} At most ${ws.time} to cook on a weeknight.
${RULES}
summary: one sentence saying what you changed.` }], ADJ, { onText: (t) => { const n = (t.match(/"slot"/g) || []).length; status(n ? `Adjusting your week… ${n} meal${n === 1 ? "" : "s"} changed so far.` : "Adjusting your week…"); } });
      let n = 0;
      for (const c of v.changes || []) {
        const day = week.days[c.day]; if (!day) continue;
        const mi = day.meals.findIndex((m) => m.slot === c.slot && !m.eatenId);
        if (c.action === "remove") { if (mi >= 0) { removeMeal(c.day, mi); n++; } continue; }
        const nm = clean(c.meal); nm.slot = c.slot;
        const old = mi >= 0 ? day.meals[mi] : null;
        if (old && !old.leftover && !nm.leftover && old.name !== nm.name)
          week.days.forEach((x) => x.meals.forEach((y, j) => { if (y.leftover && y.name === old.name && !y.eatenId) x.meals[j] = { ...nm, slot: y.slot, leftover: true, ingredients: [] }; }));
        if (mi >= 0) day.meals[mi] = nm; else day.meals.push(nm);
        n++;
      }
      store.set("pc-week", week); render();
      status(n ? String(v.summary || `Changed ${n} meals.`) : "Claude didn't find anything to change. Try saying it differently.");
      if (n) $("wkAdj").value = "";
    } catch (err) { status(friendlyError(err), true); }
    finally { $("wkAdjGo").disabled = false; }
  }
  $("wkAdjGo").addEventListener("click", () => { const w = $("wkAdj").value.trim(); if (w && week) adjustWeek(w.slice(0, 400)); else $("wkAdj").focus(); });
  $("wkAdj").addEventListener("keydown", (e) => { if (e.key === "Enter") $("wkAdjGo").click(); });

  // Replace one meal: a fresh idea (Swap), or the same meal changed the way she asked.
  async function replaceMeal(di, mi, wish) {
    const day = week.days[di], old = day.meals[mi];
    const src = old.leftover ? week.days.flatMap((x) => x.meals).find((y) => y.name === old.name && !y.leftover) : null;
    const others = week.days.flatMap((x) => x.meals.map((m) => m.name)).filter((n) => n !== old.name);
    const feedsLeftover = !old.leftover && week.days.some((x) => x.meals.some((y) => y.leftover && y.name === old.name));
    status(wish ? `Changing ${old.name}…` : `Finding another ${old.slot.toLowerCase()}…`);
    try {
      const ask1 = wish
        ? `Change this planned ${old.slot.toLowerCase()} the way the person asks, keeping everything else about it that still fits.
Current meal: ${JSON.stringify({ name: old.name, description: old.description, ingredients: (src || old).ingredients })}
What they want changed: "${wish}"
If the change makes it a different dish, give it a new name.`
        : `Suggest one different ${old.slot.toLowerCase()} to replace "${old.name}" on ${fromKey(day.date).toLocaleDateString("en-GB", { weekday: "long" })}.
Don't repeat any of these: ${others.join(", ")}.`;
      const m = await ask([{ type: "text", text: `${ask1}
${profileLine()}
Aim for about ${old.kcal} kcal and at least ${old.protein_g} g protein for person 1's portion. ${cookText()} ${prefs.text()} At most ${ws.time} to cook on a weeknight.
${feedsLeftover ? "This meal is also eaten as leftovers the next day: the ingredients must cover both meals." : ""} leftover false.
${RULES}` }], MEAL);
      const n = clean(m); n.slot = old.slot; n.leftover = false;
      day.meals[mi] = n;
      if (feedsLeftover) week.days.forEach((x) => x.meals.forEach((y, j) => { if (y.leftover && y.name === old.name) x.meals[j] = { ...n, leftover: true, ingredients: [] }; }));
      store.set("pc-week", week); status(""); render();
    } catch (err) { status(friendlyError(err), true); }
  }
  function removeMeal(di, mi) {
    const old = week.days[di].meals[mi];
    week.days[di].meals.splice(mi, 1);
    if (!old.leftover) {
      // its leftovers now need cooking themselves: they keep half of the ingredients
      let first = true;
      week.days.forEach((x) => x.meals.forEach((y, j) => {
        if (y.leftover && y.name === old.name) {
          x.meals[j] = first ? { ...old, slot: y.slot, ingredients: old.ingredients.map((i) => ({ ...i, amount: i.amount / 2 })) } : y;
          first = false;
        }
      }));
    }
    store.set("pc-week", week); render();
  }

  // ---------- edit sheet
  let editing = null;
  const closeEdit = () => { $("edSheet").hidden = true; editing = null; };
  function openEdit(di, mi) {
    editing = [di, mi]; $("edTitle").textContent = week.days[di].meals[mi].name; $("edText").value = "";
    $("edSheet").hidden = false; setTimeout(() => $("edText").focus(), 50);
  }
  $("edClose").addEventListener("click", closeEdit);
  $("edSheet").addEventListener("click", (e) => { if (e.target === $("edSheet")) closeEdit(); });
  $("edGo").addEventListener("click", () => { const w = $("edText").value.trim(); if (!editing) return; if (!w) { $("edText").focus(); return; } const [di, mi] = editing; closeEdit(); replaceMeal(di, mi, w.slice(0, 300)); });
  $("edText").addEventListener("keydown", (e) => { if (e.key === "Enter") $("edGo").click(); });
  $("edDislike").addEventListener("click", () => { if (!editing) return; const [di, mi] = editing; prefs.dislike(week.days[di].meals[mi].name); closeEdit(); replaceMeal(di, mi, ""); });
  $("edRemove").addEventListener("click", () => { if (!editing) return; const [di, mi] = editing; closeEdit(); removeMeal(di, mi); });

  // ---------- shopping list: added up locally, so it always matches the plan
  const fmt = (n) => { if (!n) return ""; if (n >= 100) return String(Math.round(n / 5) * 5); if (n >= 10) return String(Math.round(n)); const r = Math.round(n * 4) / 4; const f = { 0.25: "¼", 0.5: "½", 0.75: "¾" }[r % 1]; return (Math.floor(r) || "") + (f || "") || String(r); };
  const qty = (i) => { if (i.unit === "g" && i.amount >= 1000) return [String(Math.round(i.amount / 100) / 10), "kg"]; if (i.unit === "ml" && i.amount >= 1000) return [String(Math.round(i.amount / 100) / 10), "l"]; return [fmt(i.amount), i.unit]; };
  const gline = (i) => [...qty(i), i.name].filter(Boolean).join(" ");
  // kitchen basics most people already have: listed apart, not counted as "to buy" and never priced
  const BASIC = /\b(salt|black pepper|white pepper|ground pepper|oil|cooking spray|sugar|flour|vinegar|stock cubes?|bouillon|baking (powder|soda)|water|cumin|paprika powder|smoked paprika|cinnamon|oregano|thyme|chil+i flakes|chil+i powder|curry powder|turmeric|garam masala|coriander powder|ground \w+|dried \w+|spices?|seasoning|garlic powder|onion powder|mixed herbs|soy sauce|ketchup|mustard|honey|tomato paste)\b/;
  const isBasic = (i) => BASIC.test(i.name) || (i.name === "pepper") || (/^(tbsp|tsp|pinch|dash)$/.test(i.unit) && /^(Pantry|Spices & sauces)$/.test(i.aisle));
  function groceries() {
    const map = new Map();
    for (const dd of week.days) for (const m of dd.meals) if (!m.cooked) for (const i of m.ingredients) {
      const k = i.name + "|" + i.unit;
      const cur = map.get(k) || { ...i, key: k, amount: 0, uses: new Set() };
      cur.amount += i.amount; cur.uses.add(m.name); map.set(k, cur);
    }
    // take off what's already in the kitchen
    for (const i of map.values()) {
      const [a, u] = kitchen.unitOf(i.amount, i.unit), h = kitchen.have(i.name, u);
      i.need = i.amount; i.note = "";
      if (h) { i.need = Math.max(0, a - h); if (i.need) { i.amount = i.need; i.unit = u; i.note = "you have " + kitchen.qty(h, u); } }
      else { const s = kitchen.anyUnit(i.name); if (s) { if (/^(tbsp|tsp|pinch|dash|clove|cloves)$/.test(i.unit)) i.need = 0; else i.note = "you have " + kitchen.qty(s.amount, s.unit); } }
      if (!i.need) i.haveTxt = (h ? kitchen.qty(h, u) : "some") + " at home";
    }
    const all = [...map.values()].sort((x, y) => x.name.localeCompare(y.name));
    const buy = AISLES.map((a) => [a, all.filter((i) => i.aisle === a && i.need && !isBasic(i))]).filter(([, l]) => l.length);
    buy.home = all.filter((i) => !i.need);
    buy.basics = all.filter((i) => i.need && isBasic(i));
    return buy;
  }

  // ---------- view
  function render() {
    $("wkSetup").hidden = !!week; $("wkView").hidden = !week;
    if (!week) return;
    const today = keyOf(new Date());
    if (sel === null || !week.days[sel]) sel = Math.max(0, week.days.findIndex((x) => x.date === today));
    $("wkTitle").textContent = "Week of " + fromKey(week.days[0].date).toLocaleDateString(undefined, { day: "numeric", month: "long" });
    $("wkDays").replaceChildren(...week.days.map((dd, i) => {
      const dt = fromKey(dd.date);
      const b = el("button", { className: "wday", type: "button" }, [el("span", { textContent: dt.toLocaleDateString(undefined, { weekday: "short" }) }), el("b", { textContent: dt.getDate() })]);
      b.setAttribute("aria-pressed", String(i === sel)); if (dd.date === today) b.classList.add("today");
      b.addEventListener("click", () => { sel = i; render(); });
      return b;
    }));
    const dd = week.days[sel], tgt = targetFor(dd.date), tot = dd.meals.reduce((a, m) => ({ k: a.k + m.kcal, p: a.p + m.protein_g }), { k: 0, p: 0 });
    $("wkDayHead").textContent = fromKey(dd.date).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
    const P = week.partner;
    $("wkDayTot").textContent = `You: ${tot.k} of ${tgt} kcal planned · ${tot.p} g protein` + (P ? ` · ${P.name}: ${Math.round(tot.k * P.f)} of ${P.kcal} kcal` : "");
    if (!dd.meals.length) { $("wkMeals").replaceChildren(el("p", { className: "explain", textContent: "Nothing planned for this day." })); }
    else $("wkMeals").replaceChildren(...dd.meals.map((m, mi) => {
      const open = el("button", { className: "wmain", type: "button" }, [picture(m.image_query, "wpic"), el("div", {}, [
        el("div", { className: "wslot", textContent: m.slot + (m.leftover ? " · leftovers" : "") }),
        el("div", { className: "dname", textContent: m.name }),
        el("div", { className: "dmeta", textContent: `${P ? "You " : ""}${m.kcal} kcal · ${m.protein_g} g protein${m.leftover ? "" : " · " + m.time_min + " min"}` }),
        ...(P ? [el("div", { className: "wp2", textContent: `${P.name} ${Math.round(m.kcal * P.f)} kcal · ${Math.round(m.protein_g * P.f)} g protein (${P.f}× your portion)` })] : [])])]);
      open.addEventListener("click", () => {
        const src = m.leftover ? week.days.flatMap((x) => x.meals).find((y) => y.name === m.name && !y.leftover) || m : m;
        openRecipe({ name: src.name, description: src.description, image_query: src.image_query, why: "", time_min: src.time_min, kcal: src.kcal, protein_g: src.protein_g, planned: src, share: shareFor(src),
          recipe: src.recipe || null, onRecipe: (r) => { src.recipe = r; store.set("pc-week", week); }, onSave: () => store.set("pc-week", week) });
      });
      const ch = el("button", { className: "btn sec", type: "button", textContent: "Change" });
      ch.addEventListener("click", () => openEdit(sel, mi));
      const sw = el("button", { className: "btn sec", type: "button", textContent: "Swap" });
      sw.addEventListener("click", () => replaceMeal(sel, mi, ""));
      // eaten state lives on the planned meal and points at the logged entry; delete that entry and the button comes back
      const eaten = hasMeal(m.eatenId);
      const ate = el("button", { className: "btn soft", type: "button", textContent: eaten ? "Eaten ✓" : "I ate this", disabled: eaten });
      ate.addEventListener("click", () => { if (hasMeal(m.eatenId)) return; m.eatenId = logPlanned(m);
        // cooking takes the whole dish (both portions, leftovers too) off the stock, once; eating leftovers takes nothing
        const cook = m.leftover ? null : m; if (cook && !cook.cooked && cook.ingredients.length) { kitchen.deduct(cook.ingredients); cook.cooked = true; }
        store.set("pc-week", week); render(); });
      return el("div", { className: "wmeal" }, [open, el("div", { className: "row", style: "margin-top:8px" }, [ch, sw, ate])]);
    }));
    $("wkTips").replaceChildren(...(week.tips || []).map((t) => el("div", { className: "tip good" }, [el("div", { textContent: t })])));
    // groceries
    const checked = new Set(week.checked || []);
    const groups = groceries();
    const left = groups.reduce((a, [, l]) => a + l.filter((i) => !checked.has(i.key)).length, 0);
    $("wkGroSum").textContent = `Grocery list for the week · ${left} to buy`;
    const ticked = groups.flatMap(([, l]) => l).filter((i) => checked.has(i.key));
    renderCost(groups);
    $("wkStock").hidden = !ticked.length;
    $("wkStock").textContent = `Put ${ticked.length} ticked item${ticked.length === 1 ? "" : "s"} in my kitchen`;
    const home = groups.home.length ? [el("div", { className: "aisle" }, [el("div", { className: "aname", textContent: "Already in your kitchen" }),
      ...groups.home.map((i) => el("div", { className: "gitem have" }, [el("span", { textContent: `${i.name} (${i.haveTxt})` })]))])] : [];
    if (groups.basics.length) home.unshift(el("div", { className: "aisle" }, [el("div", { className: "aname", textContent: "Basics you probably have (not priced)" }),
      el("div", { className: "gitem have" }, [el("span", { textContent: groups.basics.map((i) => i.name).join(", ") })])]));
    $("wkGro").replaceChildren(...groups.map(([a, l]) => el("div", { className: "aisle" }, [el("div", { className: "aname", textContent: a }), ...l.map((i, n) => {
      const id = "wg" + a.replace(/\W/g, "") + n, k = i.key;
      const cb = el("input", { type: "checkbox", id, checked: checked.has(k) });
      cb.addEventListener("change", () => { cb.checked ? checked.add(k) : checked.delete(k); week.checked = [...checked]; store.set("pc-week", week); render(); });
      return el("label", { className: "gitem", htmlFor: id, title: [...i.uses].join(", ") }, [cb, el("span", { textContent: gline(i) + (i.note ? " · " + i.note : "") }), priceOf(i) ? el("span", { className: "gprice", textContent: priceOf(i).lo === priceOf(i).hi ? "€" + priceOf(i).lo.toFixed(2) : "€" + priceOf(i).lo.toFixed(2) + "–" + priceOf(i).hi.toFixed(2) + "", title: priceOf(i).src === "receipt" ? "From your receipts" : "Estimate" }) : ""]);
    })])), ...home);
  }
  $("wkCopy").addEventListener("click", async () => {
    const checked = new Set(week.checked || []);
    const txt = $("wkTitle").textContent + "\n" + groceries().map(([a, l]) => a + ":\n" + l.filter((i) => !checked.has(i.key)).map((i) => "- " + gline(i)).join("\n")).join("\n");
    try { await navigator.clipboard.writeText(txt); $("wkCopy").textContent = "Copied ✓"; } catch { if (navigator.share) navigator.share({ text: txt }).catch(() => {}); }
    setTimeout(() => { $("wkCopy").textContent = "Copy list"; }, 1500);
  });
  // ---------- cost estimate: one small text-only Claude call for the items not priced yet; totals are added up here
  const PRICES = { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "object", additionalProperties: false,
    required: ["id", "pack", "nettorama_eur", "ah_eur"], properties: { id: { type: "integer" }, pack: { type: "string" }, nettorama_eur: { type: "number" }, ah_eur: { type: "number" } } } } } };
  function priceOf(i) {
    const r = receipts.priceFor(i.name, i.amount, kitchen.unitOf(i.amount, i.unit)[1]);
    if (r) return { ...r, src: "receipt" };
    const p = week && week.prices && week.prices[i.key];
    return p && p.amt && p.lo !== undefined && Math.abs(p.amt - i.amount) / Math.max(i.amount, 1) < 0.25 ? p : null;
  }
  function renderCost(groups) {
    const items = groups.flatMap(([, l]) => l), priced = items.filter(priceOf);
    $("wkCost").hidden = !priced.length;
    if (!priced.length) { $("wkPrice").textContent = "Estimate cost"; $("wkPrice").hidden = !items.length; return; }
    const lo = priced.reduce((a, i) => a + priceOf(i).lo, 0), hi = priced.reduce((a, i) => a + priceOf(i).hi, 0), missing = items.length - priced.length;
    const fromR = priced.filter((i) => priceOf(i).src === "receipt").length;
    $("wkCost").replaceChildren(el("b", { textContent: Math.round(lo) === Math.round(hi) ? "≈ €" + Math.round(lo) : `≈ €${Math.round(lo)} to €${Math.round(hi)}` }),
      document.createTextNode(` for ${priced.length} items: the low number if you buy at Nettorama, the high one at Albert Heijn, with meat at butcher prices${missing ? `. ${missing} not priced yet` : ""}. ` +
        (fromR ? `${fromR} of ${priced.length} prices come from your own receipts; ` : "") + (fromR === priced.length ? "no estimates." : `the ${fromR ? "rest are" : "prices are"} Claude's estimates of typical prices, not looked up in the shops today.`)));
    $("wkPrice").textContent = missing ? `Price ${missing} new item${missing === 1 ? "" : "s"}` : "Estimate cost";
    $("wkPrice").hidden = !missing;
  }
  $("wkPrice").addEventListener("click", async () => {
    const todo = groceries().flatMap(([, l]) => l).filter((i) => !priceOf(i));
    if (!todo.length) return;
    $("wkPrice").disabled = true; $("wkPrice").textContent = "Estimating…";
    try {
      const v = await ask([{ type: "text", text: `Estimate what these groceries cost in Utrecht, the Netherlands, in euros, at regular prices (no offers). The person shops at Nettorama (budget supermarket) and Albert Heijn, and buys meat at an Arab (halal) butcher.
For each item give two prices for the smallest usual pack or packs needed to get that amount (whole packs; loose produce by weight or piece): nettorama_eur at Nettorama, ah_eur at Albert Heijn. For fresh meat and poultry, use typical halal butcher prices for both. Name the pack.
${todo.map((i, n) => `${n}. ${gline(i)}`).join("\n")}
${receipts.knownText(todo.map((i) => i.name)) ? "What they actually paid recently (use this to judge their prices): " + receipts.knownText(todo.map((i) => i.name)) + "." : ""}
Return one entry per id.` }], PRICES);
      week.prices = week.prices || {};
      for (const x of v.items || []) { const i = todo[x.id]; if (i && +x.nettorama_eur >= 0 && +x.ah_eur >= 0) week.prices[i.key] = { lo: Math.round(Math.min(+x.nettorama_eur, +x.ah_eur) * 100) / 100, hi: Math.round(Math.max(+x.nettorama_eur, +x.ah_eur) * 100) / 100, pack: String(x.pack || "").slice(0, 40), amt: i.amount }; }
      store.set("pc-week", week);
    } catch (err) { status(friendlyError(err), true); }
    finally { $("wkPrice").disabled = false; render(); }
  });

  // after shopping: ticked items go into the stock once (they then drop off the list, so a second tap adds nothing)
  $("wkStock").addEventListener("click", () => {
    const checked = new Set(week.checked || []);
    const items = groceries().flatMap(([, l]) => l).filter((i) => checked.has(i.key));
    if (!items.length) return;
    const fridge = ["Produce", "Meat & fish", "Dairy & eggs"];
    kitchen.add(items.map((i) => ({ name: i.name, amount: i.amount, unit: i.unit, where: i.aisle === "Frozen" ? "Freezer" : fridge.includes(i.aisle) ? "Fridge" : "Cupboard",
      spoil: i.aisle === "Meat & fish" ? "use soon" : fridge.includes(i.aisle) || i.aisle === "Bakery" ? "this week" : "keeps" })));
    week.checked = [...checked].filter((k) => !items.some((i) => i.key === k));
    store.set("pc-week", week); render();
  });
  $("wkGo").addEventListener("click", makeWeek);
  $("wkNew").addEventListener("click", () => { if (confirm("Start a new week plan? The current one will be replaced.")) { week = null; store.set("pc-week", null); render(); } });
  kitchen.onChange(() => { if (week && !$("wkView").hidden) render(); });
  receipts.onChange(() => { if (week && !$("wkView").hidden) render(); });
  render();
  return { get: () => week, render, both, partnerChanged: whoSync };
}

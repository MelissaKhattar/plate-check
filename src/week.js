// Weekly meal plan: 7 days of meals that fit the daily targets, with one combined grocery list.
export function initWeek(d) {
  const { $, el, r0, ask, friendlyError, profileLine, store, targetFor, logPlanned, openRecipe, picture, prefs, AISLES } = d;
  const pad = (n) => String(n).padStart(2, "0");
  const keyOf = (dt) => dt.getFullYear() + "-" + pad(dt.getMonth() + 1) + "-" + pad(dt.getDate());
  const fromKey = (k) => { const [y, m, dd] = k.split("-").map(Number); return new Date(y, m - 1, dd); };

  let week = store.get("pc-week", null);
  let sel = 0;
  const ws = { slots: new Set(["Breakfast", "Lunch", "Dinner"]), start: "Today", time: "30 min", leftovers: true };

  // ---------- setup chips
  document.querySelectorAll("#wkSetup .chips[data-wk]").forEach((g) => {
    const key = g.dataset.wk;
    const sync = () => g.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", key === "slots" ? ws.slots.has(c.textContent) : key === "leftovers" ? ws.leftovers : ws[key] === c.textContent));
    g.addEventListener("click", (e) => {
      const c = e.target.closest(".chip"); if (!c) return;
      if (key === "slots") { ws.slots.has(c.textContent) ? ws.slots.delete(c.textContent) : ws.slots.add(c.textContent); if (!ws.slots.size) ws.slots.add(c.textContent); }
      else if (key === "leftovers") ws.leftovers = !ws.leftovers;
      else ws[key] = c.textContent;
      sync();
    });
    sync();
  });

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
    $("wkGo").disabled = true; status("Planning your week… this takes about a minute.");
    try {
      const v = await ask([{ type: "text", text: `Plan 7 days of meals for this person, one day after the other, like a good meal-planning app.
${profileLine()}
Days: ${days.map((x) => x.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" }) + " (target " + targetFor(keyOf(x)) + " kcal)").join("; ")}.
Meals to plan each day, in this order: ${[...ws.slots].join(", ")}. Weeknight cooking time at most ${ws.time}; weekends can take longer.
Cooking for ${prefs.servings()} ${prefs.servings() === 1 ? "person" : "people"}. ${prefs.text()}
Planned meals should cover about ${ws.slots.has("Snack") ? "95" : ws.slots.size >= 3 ? "85" : "60"}% of each day's target, leaving room for drinks and extras. Hit the protein target across the day.
Variety: no dinner twice in the week unless it's a leftover, mix proteins, lots of vegetables, simple realistic breakfasts that can repeat 2 or 3 times.
${ws.leftovers ? `Cook once, eat twice: for 2 or 3 dinners, plan the next day's lunch as leftovers of it. A leftover meal has the same name, leftover true and no ingredients; the original dinner's ingredients then cover both meals.` : "No leftovers: every meal has its own ingredients, leftover false."}
${RULES}
tips: 2 short practical tips for this week (prep ahead, what to batch cook).
Return exactly 7 days.` }], WEEK);
      const out = (v.days || []).slice(0, 7).map((dd, i) => ({ date: keyOf(days[i]), meals: (dd.meals || []).map(clean) }));
      week = { created: Date.now(), days: out, tips: (v.tips || []).slice(0, 3).map(String), checked: [] };
      store.set("pc-week", week); sel = 0; status(""); render();
    } catch (err) { status(friendlyError(err), true); }
    finally { $("wkGo").disabled = false; }
  }
  const clean = (m) => ({ slot: String(m.slot), name: String(m.name), description: String(m.description || ""), time_min: r0(m.time_min), kcal: r0(m.kcal), protein_g: r0(m.protein_g), carbs_g: r0(m.carbs_g), fat_g: r0(m.fat_g),
    image_query: String(m.image_query || m.name), leftover: !!m.leftover,
    ingredients: (m.ingredients || []).map((i) => ({ name: String(i.name).toLowerCase().trim(), amount: +i.amount || 0, unit: String(i.unit || "").trim(), aisle: AISLES.includes(i.aisle) ? i.aisle : "Other" })) });
  function status(msg, err) { const s = $("wkStatus"); s.hidden = !msg; s.textContent = msg || ""; s.className = "status" + (err ? " err" : ""); }

  async function swap(di, mi) {
    const day = week.days[di], old = day.meals[mi];
    const others = week.days.flatMap((x) => x.meals.map((m) => m.name)).filter((n) => n !== old.name);
    status(`Finding another ${old.slot.toLowerCase()}…`);
    try {
      const m = await ask([{ type: "text", text: `Suggest one different ${old.slot.toLowerCase()} to replace "${old.name}" on ${fromKey(day.date).toLocaleDateString("en-GB", { weekday: "long" })}.
${profileLine()}
Aim for about ${old.kcal} kcal and at least ${old.protein_g} g protein per person. Cooking for ${prefs.servings()}. ${prefs.text()} At most ${ws.time} to cook on a weeknight.
Don't repeat any of these: ${others.join(", ")}.
${old.leftover ? "" : "If the original was cooked for leftovers the next day, cover both meals in the ingredients."} leftover false.
${RULES}` }], MEAL);
      const n = clean(m); n.slot = old.slot; n.leftover = false;
      const wasCookedForLeftover = !old.leftover && week.days.some((x) => x.meals.some((y) => y.leftover && y.name === old.name));
      day.meals[mi] = n;
      if (old.leftover) {
        // the original still exists; this day now cooks its own meal
      } else if (wasCookedForLeftover) {
        week.days.forEach((x) => x.meals.forEach((y, j) => { if (y.leftover && y.name === old.name) x.meals[j] = { ...n, leftover: true, ingredients: [] }; }));
      }
      store.set("pc-week", week); status(""); render();
    } catch (err) { status(friendlyError(err), true); }
  }

  // ---------- shopping list: added up locally, so it always matches the plan
  const fmt = (n) => { if (!n) return ""; if (n >= 100) return String(Math.round(n / 5) * 5); if (n >= 10) return String(Math.round(n)); const r = Math.round(n * 4) / 4; const f = { 0.25: "¼", 0.5: "½", 0.75: "¾" }[r % 1]; return (Math.floor(r) || "") + (f || "") || String(r); };
  const qty = (i) => { if (i.unit === "g" && i.amount >= 1000) return [String(Math.round(i.amount / 100) / 10), "kg"]; if (i.unit === "ml" && i.amount >= 1000) return [String(Math.round(i.amount / 100) / 10), "l"]; return [fmt(i.amount), i.unit]; };
  const gline = (i) => [...qty(i), i.name].filter(Boolean).join(" ");
  function groceries() {
    const map = new Map();
    for (const dd of week.days) for (const m of dd.meals) for (const i of m.ingredients) {
      const k = i.name + "|" + i.unit;
      const cur = map.get(k) || { ...i, amount: 0, uses: new Set() };
      cur.amount += i.amount; cur.uses.add(m.name); map.set(k, cur);
    }
    return AISLES.map((a) => [a, [...map.values()].filter((i) => i.aisle === a).sort((x, y) => x.name.localeCompare(y.name))]).filter(([, l]) => l.length);
  }

  // ---------- view
  function render() {
    $("wkSetup").hidden = !!week; $("wkView").hidden = !week;
    if (!week) return;
    const today = keyOf(new Date());
    if (!sel && week.days.findIndex((x) => x.date === today) > 0) sel = week.days.findIndex((x) => x.date === today);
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
    $("wkDayTot").textContent = `${tot.k} of ${tgt} kcal planned · ${tot.p} g protein`;
    $("wkMeals").replaceChildren(...dd.meals.map((m, mi) => {
      const open = el("button", { className: "wmain", type: "button" }, [picture(m.image_query, "wpic"), el("div", {}, [
        el("div", { className: "wslot", textContent: m.slot + (m.leftover ? " · leftovers" : "") }),
        el("div", { className: "dname", textContent: m.name }),
        el("div", { className: "dmeta", textContent: `${m.kcal} kcal · ${m.protein_g} g protein${m.leftover ? "" : " · " + m.time_min + " min"}` })])]);
      open.addEventListener("click", () => {
        const src = m.leftover ? week.days.flatMap((x) => x.meals).find((y) => y.name === m.name && !y.leftover) || m : m;
        openRecipe({ name: src.name, description: src.description, image_query: src.image_query, why: "", time_min: src.time_min, kcal: src.kcal, protein_g: src.protein_g, planned: src });
      });
      const sw = el("button", { className: "btn sec", type: "button", textContent: "Swap" });
      sw.addEventListener("click", () => swap(sel, mi));
      const ate = el("button", { className: "btn soft", type: "button", textContent: "I ate this" });
      ate.addEventListener("click", () => { logPlanned(m); ate.textContent = "Added ✓"; ate.disabled = true; });
      return el("div", { className: "wmeal" }, [open, el("div", { className: "row", style: "margin-top:8px" }, [sw, ate])]);
    }));
    $("wkTips").replaceChildren(...(week.tips || []).map((t) => el("div", { className: "tip good" }, [el("div", { textContent: t })])));
    // groceries
    const checked = new Set(week.checked || []);
    const groups = groceries();
    const left = groups.reduce((a, [, l]) => a + l.filter((i) => !checked.has(i.name + "|" + i.unit)).length, 0);
    $("wkGroSum").textContent = `Grocery list for the week · ${left} to buy`;
    $("wkGro").replaceChildren(...groups.map(([a, l]) => el("div", { className: "aisle" }, [el("div", { className: "aname", textContent: a }), ...l.map((i, n) => {
      const id = "wg" + a.replace(/\W/g, "") + n, k = i.name + "|" + i.unit;
      const cb = el("input", { type: "checkbox", id, checked: checked.has(k) });
      cb.addEventListener("change", () => { cb.checked ? checked.add(k) : checked.delete(k); week.checked = [...checked]; store.set("pc-week", week); render(); });
      return el("label", { className: "gitem", htmlFor: id, title: [...i.uses].join(", ") }, [cb, el("span", { textContent: gline(i) })]);
    })])));
  }
  $("wkCopy").addEventListener("click", async () => {
    const checked = new Set(week.checked || []);
    const txt = $("wkTitle").textContent + "\n" + groceries().map(([a, l]) => a + ":\n" + l.filter((i) => !checked.has(i.name + "|" + i.unit)).map((i) => "- " + gline(i)).join("\n")).join("\n");
    try { await navigator.clipboard.writeText(txt); $("wkCopy").textContent = "Copied ✓"; } catch { if (navigator.share) navigator.share({ text: txt }).catch(() => {}); }
    setTimeout(() => { $("wkCopy").textContent = "Copy list"; }, 1500);
  });
  $("wkGo").addEventListener("click", makeWeek);
  $("wkNew").addEventListener("click", () => { if (confirm("Start a new week plan? The current one will be replaced.")) { week = null; store.set("pc-week", null); render(); } });
  render();
  return { get: () => week, render };
}

// Meal planner: pick what you feel like, get dish ideas, open a full recipe
// with nutrition, a grocery list and step-by-step cooking.
import { initWeek } from "./week.js";

export function initPlanner(d) {
  const { $, el, r0, ask, friendlyError, profileLine, remainingToday, store, logServing, show, targetFor, kitchen } = d;

  const sel = { meal: "", time: "", cuisine: "Any", diet: new Set(), fit: false };
  let servings = 2, ideas = [], current = null, curServings = 2, cookIdx = 0;
  let saved = store.get("pc-recipes", []);
  const imgCache = {};

  // ---------- choices
  try { const p0 = store.get("pc-planprefs", null); if (p0) { sel.cuisine = p0.cuisine || "Any"; sel.diet = new Set(p0.diet || []); servings = p0.servings || 2; } } catch {}
  const hr = new Date().getHours();
  sel.meal = hr < 10 ? "Breakfast" : hr < 14 ? "Lunch" : hr < 17 ? "Snack" : "Dinner";
  sel.time = "30 min";
  document.querySelectorAll("#v-plan .chips[data-pl]").forEach((g) => {
    const key = g.dataset.pl, multi = key === "diet";
    const sync = () => g.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", multi ? sel.diet.has(c.textContent) : key === "fit" ? sel.fit : sel[key] === c.textContent));
    g.addEventListener("click", (e) => {
      const c = e.target.closest(".chip"); if (!c) return;
      if (multi) { sel.diet.has(c.textContent) ? sel.diet.delete(c.textContent) : sel.diet.add(c.textContent); }
      else if (key === "fit") sel.fit = !sel.fit;
      else sel[key] = sel[key] === c.textContent && key !== "cuisine" ? "" : c.textContent;
      sync();
    });
    sync();
  });
  const servTxt = () => { $("plServ").textContent = servings + (servings === 1 ? " person" : " people"); };
  $("plMinus").addEventListener("click", () => { servings = Math.max(1, servings - 1); servTxt(); });
  $("plPlus").addEventListener("click", () => { servings = Math.min(8, servings + 1); servTxt(); });
  servTxt();

  // ---------- pictures: a photo of the dish type from Wikipedia, or a drawn plate
  async function photo(query) {
    if (!query) return "";
    if (imgCache[query] !== undefined) return imgCache[query];
    try {
      const u = "https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrlimit=4&prop=pageimages&piprop=thumbnail&pithumbsize=640&gsrsearch=" + encodeURIComponent(query);
      const j = await (await fetch(u)).json();
      const pages = Object.values((j.query && j.query.pages) || {}).sort((a, b) => a.index - b.index);
      const hit = pages.find((p) => p.thumbnail && /^https:\/\/upload\.wikimedia\.org\//.test(p.thumbnail.source) && !/\.svg/i.test(p.thumbnail.source));
      imgCache[query] = hit ? hit.thumbnail.source : "";
    } catch { imgCache[query] = ""; }
    return imgCache[query];
  }
  function picture(query, cls) {
    const box = el("div", { className: "pic " + (cls || "") });
    box.innerHTML = '<svg viewBox="0 0 100 70" aria-hidden="true"><rect width="100" height="70" fill="#e3f4ea"/><circle cx="50" cy="38" r="24" fill="#fff"/><circle cx="50" cy="38" r="16" fill="#f5f8f3"/><circle cx="45" cy="35" r="5" fill="#2f9e6a"/><circle cx="55" cy="41" r="6" fill="#ffb38a"/><circle cx="53" cy="31" r="3" fill="#f2b84b"/></svg>';
    photo(query).then((src) => { if (src) { const im = el("img", { src, alt: "", loading: "lazy" }); im.onerror = () => im.remove(); box.append(im); } });
    return box;
  }

  // ---------- ideas
  const IDEAS = {
    type: "object", additionalProperties: false, required: ["dishes"],
    properties: { dishes: { type: "array", items: { type: "object", additionalProperties: false,
      required: ["name", "description", "cuisine", "time_min", "difficulty", "kcal", "protein_g", "carbs_g", "fat_g", "image_query", "why"],
      properties: { name: { type: "string" }, description: { type: "string" }, cuisine: { type: "string" }, time_min: { type: "integer" },
        difficulty: { type: "string", enum: ["easy", "medium", "hard"] }, kcal: { type: "integer" }, protein_g: { type: "integer" }, carbs_g: { type: "integer" }, fat_g: { type: "integer" },
        image_query: { type: "string" }, why: { type: "string" } } } } },
  };
  // dishes and foods she said she doesn't like; every planner prompt avoids them
  let dislikes = store.get("pc-dislikes", []);
  function renderDislikes() {
    $("dislikeBox").hidden = !dislikes.length;
    $("dislikes").replaceChildren(...dislikes.map((n) => {
      const c = el("button", { className: "chip", type: "button", textContent: n + " ×" });
      c.addEventListener("click", () => { dislikes = dislikes.filter((x) => x !== n); store.set("pc-dislikes", dislikes); renderDislikes(); });
      return c;
    }));
  }
  renderDislikes();
  const prefs = {
    servings: () => servings,
    dislike: (n) => { n = String(n).trim().slice(0, 60); if (n && !dislikes.includes(n)) { dislikes = [n, ...dislikes].slice(0, 30); store.set("pc-dislikes", dislikes); renderDislikes(); } },
    text: () => [`Cuisine: ${sel.cuisine}.`, sel.diet.size ? "Must be: " + [...sel.diet].join(", ") + "." : "", $("plIngr").value.trim() ? "Ingredients to use or avoid: " + $("plIngr").value.trim() + "." : "",
      dislikes.length ? "They don't like these, so never suggest them or anything very close: " + dislikes.join("; ") + "." : "",
      kitchen.text()].filter(Boolean).join(" "),
  };
  try { const p = store.get("pc-planprefs", null); if (p) { sel.cuisine = p.cuisine || "Any"; sel.diet = new Set(p.diet || []); $("plIngr").value = p.ingr || ""; servings = p.servings || 2; } } catch {}
  const savePrefs = () => store.set("pc-planprefs", { cuisine: sel.cuisine, diet: [...sel.diet], ingr: $("plIngr").value, servings });
  document.getElementById("prefsCard").addEventListener("click", () => setTimeout(savePrefs));
  $("plIngr").addEventListener("change", savePrefs);
  function wish() {
    const w = [`Meal: ${sel.meal || "any"}`, `Time: ${sel.time ? "at most " + sel.time : "any"}`, prefs.text()];
    if (sel.fit) w.push(`Calories left today: ${remainingToday()} kcal, so one serving should fit within that`);
    return w.join("\n");
  }
  async function getIdeas(more) {
    $("plGo").disabled = true; $("plMore").disabled = true;
    $("plStatus").hidden = false; $("plStatus").className = "status"; $("plStatus").textContent = "Finding dishes for you…";
    try {
      const v = await ask([{ type: "text", text: `Suggest 4 different dishes for this person, the kind of well-tested home recipes found on popular recipe sites (BBC Good Food, Allrecipes, Jamie Oliver, Ottolenghi, Dutch Allerhande and similar), tasty and realistic for a weeknight.
${profileLine()}
What they want:
${wish()}
${more && ideas.length ? "Do not repeat these: " + ideas.map((x) => x.name).join(", ") + "." : ""}
For each dish: kcal and macros per serving, a one-sentence appetising description, and why: one short sentence on why it suits their goal.
image_query: the plain English name of the dish type as a Wikipedia article would be titled, e.g. "Shakshuka", "Chicken tikka masala", "Greek salad".` }], IDEAS);
      const list = (v.dishes || []).slice(0, 4).map((x) => ({ ...x, name: String(x.name), description: String(x.description || ""), why: String(x.why || ""), image_query: String(x.image_query || x.name) }));
      ideas = more ? ideas.concat(list) : list;
      $("plStatus").hidden = true;
      renderIdeas();
      if (!more) $("plIdeas").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) { $("plStatus").className = "status err"; $("plStatus").textContent = friendlyError(err); }
    finally { $("plGo").disabled = false; $("plMore").disabled = false; }
  }
  function card(x, onOpen) {
    const b = el("button", { className: "dish", type: "button" }, [
      picture(x.image_query),
      el("div", { className: "dbody" }, [
        el("div", { className: "dname", textContent: x.name }),
        el("div", { className: "dmeta", textContent: `${r0(x.time_min || (x.recipe && x.recipe.time_min))} min · ${r0(x.kcal || (x.recipe && x.recipe.nutrition_per_serving.kcal))} kcal · ${r0(x.protein_g || (x.recipe && x.recipe.nutrition_per_serving.protein_g))} g protein` }),
        x.why ? el("div", { className: "dwhy", textContent: x.why }) : "",
      ]),
    ]);
    b.addEventListener("click", onOpen);
    return b;
  }
  function renderIdeas() {
    $("plIdeas").hidden = !ideas.length;
    $("plGrid").replaceChildren(...ideas.map((x) => card(x, () => openRecipe(x))));
  }
  $("plGo").addEventListener("click", () => getIdeas(false));
  $("plMore").addEventListener("click", () => getIdeas(true));

  // ---------- full recipe
  const AISLES = ["Produce", "Meat & fish", "Dairy & eggs", "Bakery", "Pantry", "Spices & sauces", "Frozen", "Other"];
  const RECIPE = {
    type: "object", additionalProperties: false,
    required: ["name", "description", "servings", "time_min", "difficulty", "nutrition_per_serving", "ingredients", "steps", "tips"],
    properties: {
      name: { type: "string" }, description: { type: "string" }, servings: { type: "integer" }, time_min: { type: "integer" },
      difficulty: { type: "string", enum: ["easy", "medium", "hard"] },
      nutrition_per_serving: { type: "object", additionalProperties: false, required: ["kcal", "protein_g", "carbs_g", "fat_g", "fiber_g", "sugar_g", "sat_fat_g", "salt_g"],
        properties: { kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" }, fiber_g: { type: "number" }, sugar_g: { type: "number" }, sat_fat_g: { type: "number" }, salt_g: { type: "number" } } },
      ingredients: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "amount", "unit", "aisle", "note"],
        properties: { name: { type: "string" }, amount: { type: "number" }, unit: { type: "string" }, aisle: { type: "string", enum: AISLES }, note: { type: "string" } } } },
      steps: { type: "array", items: { type: "object", additionalProperties: false, required: ["title", "text", "minutes"],
        properties: { title: { type: "string" }, text: { type: "string" }, minutes: { type: "integer" } } } },
      tips: { type: "array", items: { type: "string" } },
    },
  };
  async function openRecipe(x) {
    current = { ...x }; curServings = servings;
    showRecipeView();
    if (x.recipe) { if (x.planned) curServings = x.recipe.servings || servings; renderRecipe(); return; }
    $("rcBody").replaceChildren(el("p", { className: "explain", textContent: "Writing the full recipe…" }));
    try {
      const r = await ask([{ type: "text", text: `Write the full recipe for "${x.name}" (${x.description}) for ${servings} servings, as a well-tested home recipe like those on popular recipe sites.
${profileLine()}
${x.planned ? `This is part of their weekly plan. Base the recipe on exactly these ingredients and amounts (they may include extra portions for leftovers; set servings to match): ${x.planned.ingredients.map((i) => [i.amount, i.unit, i.name].filter(Boolean).join(" ")).join(", ")}.` : "What they asked for:\n" + wish()}
Ingredients: metric amounts (g, ml) or pieces, unit "" for counted items, unit "tbsp"/"tsp" for small amounts; assign each a supermarket aisle; note for preparation like "finely chopped" (empty if none). Include oil, salt and pepper.
Steps: 4 to 8 clear steps, each with a 2 to 5 word title, one to three sentences, and active minutes (0 if none).
Nutrition per serving including fibre, sugar, saturated fat and salt, calculated from the ingredients.
tips: 1 to 3 short tips (make ahead, swaps, how to make it lighter or higher in protein).` }], RECIPE);
      current.recipe = r; x.recipe = r;
      if (x.planned) curServings = r.servings || servings;
      if (x.onRecipe) x.onRecipe(r); // the week plan keeps it, so reopening costs nothing
      renderRecipe();
    } catch (err) { $("rcBody").replaceChildren(el("div", { className: "status err", textContent: friendlyError(err) })); }
  }
  const fmt = (n) => { if (!n) return ""; if (n >= 100) return String(Math.round(n / 5) * 5); if (n >= 10) return String(Math.round(n)); const r = Math.round(n * 4) / 4; const f = { 0.25: "¼", 0.5: "½", 0.75: "¾" }[r % 1]; return (Math.floor(r) || "") + (f || "") || String(r); };
  function renderRecipe() {
    const r = current.recipe, n = r.nutrition_per_serving, k = curServings / Math.max(1, r.servings || 1);
    const isSaved = saved.some((s) => s.name === r.name);
    const saveBtn = el("button", { className: "btn sec", type: "button", textContent: isSaved ? "Saved ✓" : "Save recipe" });
    saveBtn.addEventListener("click", () => {
      if (saved.some((s) => s.name === r.name)) saved = saved.filter((s) => s.name !== r.name);
      else saved.unshift({ name: r.name, image_query: current.image_query, why: current.why || "", recipe: r });
      store.set("pc-recipes", saved.slice(0, 40)); renderSaved(); renderRecipe();
    });
    const minus = el("button", { className: "btn sec step", type: "button", textContent: "−" });
    const plus = el("button", { className: "btn sec step", type: "button", textContent: "+" });
    minus.addEventListener("click", () => { curServings = Math.max(1, curServings - 1); renderRecipe(); });
    plus.addEventListener("click", () => { curServings = Math.min(12, curServings + 1); renderRecipe(); });
    const nut = [["Calories", n.kcal, "kcal"], ["Protein", n.protein_g, "g"], ["Carbs", n.carbs_g, "g"], ["of which sugar", n.sugar_g, "g"], ["Fat", n.fat_g, "g"], ["of which saturated", n.sat_fat_g, "g"], ["Fibre", n.fiber_g, "g"], ["Salt", n.salt_g, "g"]];
    const groups = AISLES.map((a) => [a, r.ingredients.filter((i) => i.aisle === a)]).filter(([, l]) => l.length);
    const checked = store.get("pc-grocery-" + r.name, []);
    const line = (i) => [fmt(i.amount * k), i.unit, i.name].filter(Boolean).join(" ") + (i.note ? ", " + i.note : "");
    const copy = el("button", { className: "btn soft", type: "button", textContent: "Copy grocery list" });
    copy.addEventListener("click", async () => {
      const txt = r.name + " (" + curServings + " servings)\n" + groups.map(([a, l]) => a + ":\n" + l.map((i) => "- " + line(i)).join("\n")).join("\n");
      try { await navigator.clipboard.writeText(txt); copy.textContent = "Copied ✓"; }
      catch { if (navigator.share) navigator.share({ text: txt }).catch(() => {}); }
      setTimeout(() => { copy.textContent = "Copy grocery list"; }, 1500);
    });
    const logBtn = el("button", { className: "btn pri big", type: "button", textContent: "I ate this: add 1 serving to my day" });
    const P = current.planned;
    if (P && d.hasMeal(P.eatenId)) { logBtn.textContent = "Eaten ✓"; logBtn.disabled = true; }
    logBtn.addEventListener("click", () => {
      let taken = [];
      if (P) {
        // a meal from the week plan: same eaten state as its button in the plan, cooked once
        if (d.hasMeal(P.eatenId)) return;
        P.eatenId = logServing({ name: P.name, nutrition_per_serving: { kcal: P.kcal, protein_g: P.protein_g, carbs_g: P.carbs_g, fat_g: P.fat_g } }, current.image_query);
        if (!P.cooked && P.ingredients.length) { taken = kitchen.deduct(P.ingredients); P.cooked = true; }
        if (current.onSave) current.onSave();
      } else {
        logServing(r, current.image_query);
        taken = kitchen.deduct(r.ingredients, curServings / Math.max(1, r.servings || 1));
      }
      logBtn.textContent = "Added ✓" + (taken.length ? " · taken from your stock" : ""); logBtn.disabled = true;
    });
    const cook = el("button", { className: "btn pri big", type: "button", textContent: "Start cooking" });
    cook.addEventListener("click", () => { cookIdx = 0; renderCook(); $("cook").hidden = false; document.body.style.overflow = "hidden"; });

    $("rcBody").replaceChildren(
      picture(current.image_query, "hero"),
      ...serveGuide(r),
      el("h2", { className: "rtitle", textContent: r.name }),
      el("p", { className: "explain", style: "margin-top:0", textContent: r.description }),
      el("div", { className: "rpills" }, [el("span", { className: "pill", textContent: r.time_min + " min" }), el("span", { className: "pill", textContent: r.difficulty }), el("span", { className: "pill", textContent: r0(n.kcal) + " kcal per serving" })]),
      el("div", { className: "row" }, [saveBtn, el("a", { className: "btn sec", href: "https://www.google.com/search?q=" + encodeURIComponent(r.name + " recipe"), target: "_blank", rel: "noopener", textContent: "Find it online" })]),
      el("div", { className: "card" }, [el("h3", { textContent: "Nutrition per serving" }), el("div", { className: "nut" }, nut.map(([a, v, u]) => el("div", { className: a.startsWith("of which") ? "sub2" : "" }, [el("span", { textContent: a }), el("b", { textContent: (u === "g" && v < 10 ? Math.round(v * 10) / 10 : r0(v)) + " " + u })])))]),
      el("div", { className: "card" }, [
        el("div", { className: "servrow" }, [el("h3", { textContent: "Groceries", style: "margin:0" }), el("div", { className: "stepper" }, [minus, el("span", { textContent: curServings + " servings" }), plus])]),
        ...groups.map(([a, l]) => el("div", { className: "aisle" }, [el("div", { className: "aname", textContent: a }), ...l.map((i) => {
          const id = "g" + r.ingredients.indexOf(i), cb = el("input", { type: "checkbox", id, checked: checked.includes(i.name) });
          cb.addEventListener("change", () => { const c = new Set(store.get("pc-grocery-" + r.name, [])); cb.checked ? c.add(i.name) : c.delete(i.name); store.set("pc-grocery-" + r.name, [...c]); });
          return el("label", { className: "gitem", htmlFor: id }, [cb, el("span", { textContent: line(i) })]);
        })])),
        el("div", { className: "row" }, [copy]),
      ]),
      el("div", { className: "card" }, [el("h3", { textContent: "How to cook it" }), el("ol", { className: "steps" }, r.steps.map((s) => el("li", {}, [el("b", { textContent: s.title }), s.minutes ? el("span", { className: "smin", textContent: s.minutes + " min" }) : "", el("p", { textContent: s.text })])))]),
      r.tips && r.tips.length ? el("div", { className: "tip good" }, [el("div", {}, r.tips.slice(0, 3).map((t) => el("p", { style: "margin:2px 0", textContent: t })))]) : "",
      el("div", { className: "row" }, [cook]),
      el("div", { className: "row" }, [logBtn]),
    );
  }
  // How much of each part goes on each plate, worked out on the phone from the plan's portions,
  // so it also works for recipes that were saved before this existed.
  function serveGuide(r) {
    const S = current.share;
    if (!S || (!S.partner && !S.others && S.meals < 2)) return [];
    const f = S.partner ? S.partner.f : 0, others = S.others, perMeal = 1 + f + others, total = perMeal * S.meals;
    const k = curServings / Math.max(1, r.servings || 1);
    const cols = [["You", 1], ...(S.partner ? [[S.partner.name, f]] : []), ...(others ? [[others === 1 ? "Other person" : `Each of ${others} others`, 1]] : []), ...(S.meals > 1 ? [["Keep for leftovers", perMeal * (S.meals - 1)]] : [])];
    const minor = (i) => /^(tbsp|tsp|pinch|dash)$/i.test(i.unit) || /\b(oil|salt|black pepper|stock cube)\b/i.test(i.name);
    const parts = r.ingredients.filter((i) => !minor(i) && i.amount > 0);
    const amt = (i, w) => { const v = (i.amount * k * w) / total; return !i.unit && v < 0.2 ? "a little" : [fmt(v), i.unit].filter(Boolean).join(" "); };
    const grid = { style: `grid-template-columns:minmax(0,1.4fr) repeat(${cols.length},minmax(0,1fr))` };
    // cooked weight: what she weighed, or an estimate from the raw amounts (rice and pasta swell, meat and veg shrink)
    const swell = (n) => /\b(rice|pasta|spaghetti|penne|noodle|couscous|quinoa|bulgur|orzo|lentil|oats)\b/.test(n) ? 2.5 : /\b(chicken|beef|pork|turkey|lamb|mince|salmon|fish|cod|steak|sausage)\b/.test(n) ? 0.75 : 0.9;
    const est = Math.round(r.ingredients.reduce((a, i) => a + (/^(g|ml)$/.test(i.unit) ? i.amount * k * swell(i.name) : i.unit === "" ? i.amount * k * 80 : 0), 0) / 10) * 10;
    const P = current.planned;
    const weighed = P && +P.cookedWeight > 0 ? +P.cookedWeight : 0;
    const W = weighed || est;
    const input = el("input", { type: "number", inputMode: "numeric", placeholder: String(est), value: weighed || "", className: "kamt" });
    input.setAttribute("aria-label", "Weight of the finished dish in grams");
    input.addEventListener("change", () => { const v = Math.round(+input.value || 0); if (P) { P.cookedWeight = v > 0 ? v : 0; if (current.onSave) current.onSave(); } renderRecipe(); });
    const plates = cols.map(([n, w]) => el("div", { className: "plate" }, [el("b", { textContent: Math.round((W * w) / total / 5) * 5 + " g" }), el("span", { textContent: n })]));
    return [el("div", { className: "card" }, [
      el("h3", { textContent: "How to serve it" }),
      el("div", { className: "plates" }, plates),
      el("p", { className: "explain", style: "margin:6px 0 0", textContent: weighed ? `Cooked portions from your ${weighed} g dish.` : `Estimate: the dish should weigh about ${est} g cooked. Weigh it for exact portions.` +
        ` You get about ${S.kcal} kcal${S.partner ? `, ${S.partner.name} about ${Math.round(S.kcal * f)} kcal` : ""}.` }),
      el("div", { className: "servrow", style: "margin-top:10px" }, [el("span", { style: "color:var(--mut);font-size:14px", textContent: "Finished dish weighs" }), el("div", { className: "row", style: "margin:0;flex:none;align-items:center;gap:6px" }, [input, el("span", { textContent: "g" })])]),
      el("p", { className: "fine", style: "margin:6px 0 0", textContent: "Tip: weigh your empty pot or tray first, then take that off the total." }),
      el("details", { className: "how", style: "margin-top:8px" }, [el("summary", { textContent: "Raw amounts per plate" }),
        el("div", { className: "sgrid shead", ...grid }, [el("span", { textContent: "Part" }), ...cols.map(([n]) => el("b", { textContent: n }))]),
        ...parts.map((i) => el("div", { className: "sgrid", ...grid }, [el("span", { textContent: i.name }), ...cols.map(([, w]) => el("span", { textContent: amt(i, w) }))]))]),
    ])];
  }
  function showRecipeView() { $("plMain").hidden = true; $("plRecipe").hidden = false; window.scrollTo(0, 0); }
  $("rcBack").addEventListener("click", () => { $("plRecipe").hidden = true; $("plMain").hidden = false; });

  // ---------- cook mode: one step at a time
  function renderCook() {
    const r = current.recipe, s = r.steps[cookIdx];
    $("ckCount").textContent = `Step ${cookIdx + 1} of ${r.steps.length}`;
    $("ckTitle").textContent = s.title; $("ckText").textContent = s.text;
    $("ckMin").textContent = s.minutes ? s.minutes + " min" : "";
    $("ckBar").style.width = ((cookIdx + 1) / r.steps.length) * 100 + "%";
    $("ckPrev").disabled = cookIdx === 0;
    $("ckNext").textContent = cookIdx === r.steps.length - 1 ? "Done" : "Next";
  }
  const closeCook = () => { $("cook").hidden = true; document.body.style.overflow = ""; };
  $("ckPrev").addEventListener("click", () => { cookIdx = Math.max(0, cookIdx - 1); renderCook(); });
  $("ckNext").addEventListener("click", () => { if (cookIdx >= current.recipe.steps.length - 1) closeCook(); else { cookIdx++; renderCook(); } });
  $("ckClose").addEventListener("click", closeCook);

  // ---------- saved
  function renderSaved() {
    $("plSavedBox").hidden = !saved.length;
    $("plSaved").replaceChildren(...saved.map((s) => card({ ...s, time_min: s.recipe.time_min, kcal: s.recipe.nutrition_per_serving.kcal, protein_g: s.recipe.nutrition_per_serving.protein_g, why: "" }, () => openRecipe(s))));
  }
  renderSaved();

  // ---------- modes: weekly plan or a single dish
  const mode = (m) => {
    $("segWeek").setAttribute("aria-pressed", String(m === "week")); $("segFind").setAttribute("aria-pressed", String(m === "find"));
    $("segKitchen").setAttribute("aria-pressed", String(m === "kitchen")); $("segPrices").setAttribute("aria-pressed", String(m === "prices"));
    $("wkMode").hidden = m !== "week"; $("findMode").hidden = m !== "find"; $("kiMode").hidden = m !== "kitchen"; $("prMode").hidden = m !== "prices";
    $("prefsCard").hidden = m === "kitchen" || m === "prices";
    if (m === "week" || m === "find") $(m === "week" ? "wkPrefsSlot" : "findPrefsSlot").append($("prefsCard"));
    if (m === "week" && wk) wk.render();
    servRowSync();
    store.set("pc-planmode", m);
  };
  $("segWeek").addEventListener("click", () => mode("week"));
  $("segFind").addEventListener("click", () => mode("find"));
  $("segKitchen").addEventListener("click", () => mode("kitchen"));
  $("segPrices").addEventListener("click", () => mode("prices"));
  const AISLES_ALL = AISLES;
  // in the week plan with two people, portions come from both targets, so the people stepper is hidden
  let wk = null;
  function servRowSync() { $("servRow").hidden = !$("wkMode").hidden && !!(wk && wk.both()); }
  wk = initWeek({ $, el, r0, ask, friendlyError, profileLine, store, targetFor, picture, prefs, AISLES: AISLES_ALL,
    baseTarget: d.baseTarget, partner: d.partner, onWho: () => servRowSync(),
    openRecipe: (x) => openRecipe(x),
    hasMeal: d.hasMeal, kitchen, receipts: d.receipts,
    logPlanned: (m) => logServing({ name: m.name, nutrition_per_serving: { kcal: m.kcal, protein_g: m.protein_g, carbs_g: m.carbs_g, fat_g: m.fat_g } }, m.image_query),
  });
  mode(store.get("pc-planmode", "week"));

  servRowSync();
  return { refresh: () => { if (!$("wkMode").hidden) wk.render(); }, partnerChanged: () => wk.partnerChanged(), getSaved: () => saved, setSaved: (list) => { saved = list; store.set("pc-recipes", saved.slice(0, 40)); renderSaved(); } };
}

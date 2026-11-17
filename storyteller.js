"use strict";
// Storyteller companion: NPCs and a roller, map/image assets with a presentation mode, a journal,
// and one scenario file that holds everything.
const R = window.RULES;
const CATS = Object.keys(R.categories);
const DICE_N = R.dice.count, DICE_SIDES = R.dice.sides;
const BAND_COLORS = ["--warn", "--accent", "--good", "--profound"];
const CAT_COLOURS = { Physical: "--warn", Mental: "--teal", Emotional: "--accent", Spiritual: "--profound" };
const MODE_LABELS = { normal: "Normal", advantage: "Advantage", disadvantage: "Disadvantage" };
const MAX_IMAGE_BYTES = 1500000, MAX_IMAGE_SIDE = 1920;
const STORE_KEY = "unorthodox-storyteller";
const MAX_PLAYERS = 12;
const NPC_COLOR = "#e5484d", PLAYER_COLOR = "#3b82f6";
const PALETTE = [["Red", "#e5484d"], ["Orange", "#f97316"], ["Yellow", "#facc15"], ["Green", "#22c55e"], ["Teal", "#2dd4bf"],
  ["Blue", "#3b82f6"], ["Purple", "#a855f7"], ["Pink", "#ec4899"], ["White", "#f8fafc"], ["Black", "#111827"]];
const $ = (id) => document.getElementById(id);

// ---------- helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === false || v == null) continue;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) el.append(kid instanceof Node ? kid : document.createTextNode(kid ?? ""));
  return el;
}
const card = (title, ...kids) => h("div", { class: "card" }, title ? h("h3", {}, title) : "", ...kids);
const signed = (n) => (n >= 0 ? "+" : "") + n;
const randInt = (n) => 1 + Math.floor(Math.random() * n);
const toInt = (v) => Math.trunc(Number(v)) || 0;
const stressPenalty = (stress) => Math.floor(stress / R.stress.points_per_penalty) * R.stress.penalty;
// NPCs use a single stress bucket: -1 to rolls per 2 stress. Stress may exceed max (100% or more is death).
const NPC_MAX_STRESS = 20, NPC_STRESS_PER_PENALTY = 2;
const npcPenalty = (n) => Math.floor(n.stress / NPC_STRESS_PER_PENALTY);
const npcStatus = (n) => {
  const f = n.stress / n.maxStress;
  return f >= 1 ? "Dead" : f >= 0.75 ? "Critical stress" : f >= 0.5 ? "Serious stress" : f >= 0.25 ? "Moderate stress"
    : f >= 0.1 ? "Slightly stressed" : "Normal";
};
let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}
function outcomeFor(total) {
  const i = R.outcomes.findIndex((o) => total >= o.min && (o.max == null || total <= o.max));
  if (i < 0) throw new Error("No outcome band covers total " + total);
  return [R.outcomes[i], i];
}
const readFile = (file, as) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result); r.onerror = () => reject(r.error);
  as === "text" ? r.readAsText(file) : r.readAsDataURL(file);
});
// Large images are shrunk so a scenario file stays a manageable size.
async function imageToDataUrl(file) {
  const original = await readFile(file);
  if (file.size <= MAX_IMAGE_BYTES) return original;
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i); i.onerror = () => reject(new Error("not a readable image"));
    i.src = original;
  });
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.width, img.height));
  const canvas = h("canvas", { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

// ---------- scenario state ----------
const state = { name: "", npcs: [], players: [], assets: [], journal: [], initiativeOrder: [], selectedNpc: null, selectedAsset: null, nextId: 1 };
const newId = () => state.nextId++;
let warnedStorage = false, saveTimer;
function persist() {
  Present.refreshPlayerView();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(scenarioData())); }
    catch {
      if (!warnedStorage) { warnedStorage = true; toast("Too large to autosave in this browser - use Save scenario to keep your work."); }
    }
  }, 300);
}
function scenarioData() {
  return { format: "unorthodox-scenario", version: 1, name: state.name, npcs: state.npcs, players: state.players, assets: state.assets,
    journal: state.journal, initiativeOrder: orderedCharacters().map((c) => c.key), nextId: state.nextId, savedAt: new Date().toISOString() };
}
const validColor = (c, fallback) => (/^#[0-9a-f]{6}$/i.test(c) ? c : fallback);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
function normalizeFog(fog) {
  const areas = (Array.isArray(fog?.areas) ? fog.areas : [])
    .filter((a) => a && ["x", "y", "w", "h"].every((key) => Number.isFinite(a[key])) &&
      a.w > 0 && a.h > 0 && typeof a.reveal === "boolean")
    .map((a) => {
      const x = clamp01(a.x), y = clamp01(a.y);
      return { x, y, w: Math.max(0, clamp01(a.x + a.w) - x), h: Math.max(0, clamp01(a.y + a.h) - y), reveal: a.reveal };
    }).filter((a) => a.w > 0 && a.h > 0);
  return { enabled: fog?.enabled === true, areas };
}
function revealedAt(fog, x, y) {
  if (!fog.enabled) return true;
  let visible = false;
  for (const a of fog.areas) {
    if (x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h) visible = a.reveal;
  }
  return visible;
}
function drawFog(canvas, fog) {
  canvas.hidden = !fog.enabled;
  if (!fog.enabled) return;
  const ctx = canvas.getContext("2d"), size = canvas.width;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, size, size);
  for (const a of fog.areas) {
    const args = [a.x * size, a.y * size, a.w * size, a.h * size];
    if (a.reveal) ctx.clearRect(...args);
    else ctx.fillRect(...args);
  }
}
function applyScenario(data) {
  if (!data || typeof data !== "object") throw new Error("not a scenario file");
  state.name = String(data.name || "");
  state.npcs = (Array.isArray(data.npcs) ? data.npcs : []).filter((n) => n && Number.isFinite(n.id)).map((n) => ({
    id: n.id, name: String(n.name || "Unnamed"), notes: String(n.notes || ""),
    bases: Object.fromEntries(CATS.map((c) => [c, Math.max(0, toInt(n.bases?.[c]))])),
    goals: String(n.goals || ""), weaknesses: String(n.weaknesses || ""),
    maxStress: Math.max(1, toInt(n.maxStress) || NPC_MAX_STRESS),
    // Older scenarios kept a stress value per category; fold them into the single bucket.
    stress: Math.max(0, typeof n.stress === "object" && n.stress ? Object.values(n.stress).reduce((a, v) => a + toInt(v), 0) : toInt(n.stress)),
    color: validColor(n.color, NPC_COLOR), dead: !!n.dead,
    allMaps: n.allMaps !== false, mapIds: Array.isArray(n.mapIds) ? n.mapIds.filter(Number.isFinite) : [] }));
  state.players = (Array.isArray(data.players) ? data.players : []).slice(0, MAX_PLAYERS).map((p) => ({
    name: String(p?.name || ""), color: validColor(p?.color, PLAYER_COLOR), dead: !!p?.dead }));
  state.initiativeOrder = Array.isArray(data.initiativeOrder) ? data.initiativeOrder : [];
  orderedCharacters();
  state.assets = (Array.isArray(data.assets) ? data.assets : []).filter((a) => a && Number.isFinite(a.id) && typeof a.image === "string").map((a) => ({
    id: a.id, title: String(a.title || "Untitled"), text: String(a.text || ""), image: a.image, showText: !!a.showText,
    audio: typeof a.audio === "string" && a.audio.startsWith("data:audio/") ? a.audio : "", audioName: String(a.audioName || ""),
    fog: normalizeFog(a.fog),
    tokens: Object.fromEntries(Object.entries(a.tokens || {}).filter(([, p]) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
      .map(([k, p]) => [k, { x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) }])) }));
  state.journal = (Array.isArray(data.journal) ? data.journal : []).filter((e) => e && Number.isFinite(e.id)).map((e) => ({
    id: e.id, date: e.date || new Date().toISOString(), title: String(e.title || "Untitled"), text: String(e.text || "") }));
  const ids = [...state.npcs, ...state.assets, ...state.journal].map((x) => x.id);
  state.nextId = Math.max(Number(data.nextId) || 1, ...ids.map((i) => i + 1), 1);
  state.selectedNpc = state.npcs[0]?.id ?? null;
  state.selectedAsset = state.assets[0]?.id ?? null;
}
const npc = () => state.npcs.find((n) => n.id === state.selectedNpc) || null;
const asset = () => state.assets.find((a) => a.id === state.selectedAsset) || null;
const handle = (i) => "P" + (i + 1);
const textOn = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#111" : "#fff";
};
// Everything that can have a piece on a map: NPCs first, then the numbered players.
function characters() {
  const initials = (s) => (s.split(/\s+/).filter(Boolean).map((p) => p[0]).join("").slice(0, 2) || "?").toUpperCase();
  return [
    ...state.npcs.map((n) => ({ key: "n" + n.id, group: "NPCs", label: n.name || "Unnamed", short: initials(n.name || ""), obj: n, color: n.color })),
    ...state.players.map((p, i) => ({ key: "p" + i, group: "Players", label: handle(i) + (p.name ? " - " + p.name : ""), short: handle(i), obj: p, color: p.color })),
  ];
}
function orderedCharacters() {
  const cs = characters(), byKey = new Map(cs.map((c) => [c.key, c]));
  const ordered = [];
  for (const key of state.initiativeOrder) {
    if (byKey.has(key)) { ordered.push(byKey.get(key)); byKey.delete(key); }
  }
  ordered.push(...byKey.values());
  state.initiativeOrder = ordered.map((c) => c.key);
  return ordered;
}
const npcOnMap = (n, id) => n.allMaps || n.mapIds.includes(id);
const availableOnMap = (c, id) => c.group !== "NPCs" || npcOnMap(c.obj, id);

// ---------- NPCs and roller ----------
const Encounter = (() => {
  const w = { base: {} };
  const rs = { category: CATS[0], mode: "normal", mod: 0 };
  let rolling = false;

  function build(root) {
    w.list = h("div", { class: "jlist" });
    w.empty = h("div", { class: "muted" }, "No NPCs yet. Add one to begin.");
    w.name = h("input", { type: "text", placeholder: "NPC name", oninput: () => { const n = npc(); if (n) { n.name = w.name.value; renderList(); renderRoller(); persist(); } } });
    for (const c of CATS) {
      w.base[c] = h("input", { type: "number", min: 0, step: 1, "aria-label": c + " base", oninput: () => {
        const n = npc(); if (!n) return;
        n.bases[c] = Math.max(0, toInt(w.base[c].value)); renderRoller(); persist(); } });
    }
    const bump = (d) => { const n = npc(); if (n) { n.stress = Math.max(0, n.stress + d); refresh(); persist(); } };
    w.stress = h("input", { type: "number", min: 0, step: 1, "aria-label": "Stress", oninput: () => {
      const n = npc(); if (!n) return;
      n.stress = Math.max(0, toInt(w.stress.value)); renderList(); renderRoller(); renderStatus(); persist(); },
      onchange: () => { const n = npc(); if (n) w.stress.value = n.stress; } });
    w.maxStress = h("input", { type: "number", min: 1, step: 1, "aria-label": "Max stress", oninput: () => {
      const n = npc(); if (!n) return;
      n.maxStress = Math.max(1, toInt(w.maxStress.value)); renderList(); renderStatus(); persist(); },
      onchange: () => { const n = npc(); if (n) w.maxStress.value = n.maxStress; } });
    w.penalty = h("span", { class: "muted small" });
    w.status = h("div", { class: "muted small" });
    w.stressRow = h("div", { class: "row" },
      h("button", { class: "btn outline step", title: "Remove 1 stress", "aria-label": "Remove stress", onclick: () => bump(-1) }, "\u2212"),
      w.stress,
      h("button", { class: "btn outline step", title: "Add 1 stress", "aria-label": "Add stress", onclick: () => bump(1) }, "+"),
      w.penalty);
    w.goals = h("textarea", { rows: 3, placeholder: "Goals: what this NPC wants...", oninput: () => { const n = npc(); if (n) { n.goals = w.goals.value; persist(); } } });
    w.weaknesses = h("textarea", { rows: 3, placeholder: "Weaknesses: flaws, fears, vulnerabilities...", oninput: () => { const n = npc(); if (n) { n.weaknesses = w.weaknesses.value; persist(); } } });
    w.notes = h("textarea", { rows: 6, placeholder: "Notes: personality, secrets, tactics...", oninput: () => { const n = npc(); if (n) { n.notes = w.notes.value; persist(); } } });
    w.allMaps = h("input", { type: "checkbox", onchange: () => {
      const n = npc(); if (!n) return;
      n.allMaps = w.allMaps.checked; renderMaps(n); persist();
    } });
    w.maps = h("div");
    w.editor = card("Selected NPC", h("label", { class: "f" }, "Name", w.name),
      h("label", { class: "f" }, w.allMaps, "Available on all maps"), w.maps,
      h("div", { class: "f" }, "Base categories"),
      ...CATS.map((c) => h("div", { class: "row" }, h("b", { class: "cat", style: `color:var(${CAT_COLOURS[c]})` }, c), w.base[c])),
      h("label", { class: "f" }, "Max stress", w.maxStress),
      h("div", { class: "f" }, `Stress (every ${NPC_STRESS_PER_PENALTY} points is -1 to all rolls)`),
      w.stressRow, w.status,
      h("div", { class: "row" }, h("button", { class: "btn outline", onclick: () => {
        const n = npc(); if (!n) return;
        n.stress = 0;
        refresh(); persist(); } }, "Clear stress")),
      h("label", { class: "f" }, "Goals", w.goals),
      h("label", { class: "f" }, "Weaknesses", w.weaknesses),
      h("label", { class: "f" }, "Notes", w.notes),
      h("div", { class: "row" }, h("button", { class: "btn outline", onclick: duplicate }, "Duplicate"),
        h("button", { class: "btn outline", onclick: remove }, "Delete")));

    w.catRadio = h("div", { class: "row" });
    w.mod = h("input", { type: "number", step: 1, value: 0, "aria-label": "Roll modifier", oninput: () => { rs.mod = toInt(w.mod.value); renderRoller(); } });
    w.modeRadio = h("div", { class: "row" }, Object.entries(MODE_LABELS).map(([v, label]) =>
      h("label", {}, h("input", { type: "radio", name: "mode", value: v, checked: rs.mode === v, onchange: () => { rs.mode = v; renderRoller(); } }), label)));
    w.who = h("div", { style: "font-size:20px;font-weight:bold" });
    w.preview = h("div", { class: "preview" });
    w.dice = h("div", { class: "dice" }); w.total = h("div", { class: "total" }, "-");
    w.outcome = h("div", { class: "outcome" }, "Roll the dice to begin");
    w.breakdown = h("div", { class: "small", style: "text-align:left" });
    w.roll = h("button", { class: "btn roll", onclick: startRoll });
    w.history = h("div", { class: "history" });

    root.append(h("div", { class: "cols" },
      h("div", { class: "col" }, card("NPCs (click to select)", w.list, w.empty,
        h("div", { class: "row" }, h("button", { class: "btn", onclick: add }, "Add NPC"))), Players.el),
      h("div", { class: "col" }, w.editor),
      h("div", { class: "col" }, card("Setup your roll", w.who, w.catRadio,
        h("div", { class: "row" }, h("span", { class: "muted" }, "Modifier"), w.mod), w.modeRadio, w.preview),
        card("Result", h("div", { class: "center" }, w.dice, w.total, w.outcome), w.breakdown), w.roll,
        card("", h("div", { class: "row", style: "justify-content:space-between" }, h("b", {}, "History (newest first)"),
          h("button", { class: "btn outline", onclick: () => w.history.replaceChildren() }, "Clear")), w.history))));
    refresh();
  }

  function select(id) { state.selectedNpc = id; refresh(); }
  function add() {
    const n = { id: newId(), name: "New NPC",     notes: "", goals: "", weaknesses: "", bases: Object.fromEntries(CATS.map((c) => [c, 0])),
          stress: 0, maxStress: NPC_MAX_STRESS, color: NPC_COLOR, dead: false, allMaps: true, mapIds: [] };
    state.npcs.push(n); persist(); select(n.id);
    w.name.focus(); w.name.select();
  }
  function duplicate() {
    const n = npc(); if (!n) return;
    const copy = { ...n, id: newId(), name: n.name + " (copy)", bases: { ...n.bases }, mapIds: [...n.mapIds] };
    state.npcs.push(copy); persist(); select(copy.id);
  }
  function remove() {
    const n = npc();
    if (!n || !confirm(`Delete ${n.name}?`)) return;
    const i = state.npcs.indexOf(n);
    state.npcs.splice(i, 1);
    orderedCharacters();
    state.selectedNpc = (state.npcs[i] || state.npcs[i - 1])?.id ?? null;
    persist(); refresh();
  }
  function renderList() {
    w.list.replaceChildren(...state.npcs.map((n) => h("button", { class: "jentry" + (n.id === state.selectedNpc ? " sel" : ""), onclick: () => select(n.id) },
      h("b", {}, n.name || "Unnamed"),
      h("span", { class: "muted small" }, CATS.map((c) => `${c[0]} ${n.bases[c]}`).join("   ")),
      h("span", { class: "muted small" }, `Stress: ${n.stress}/${n.maxStress} - ${npcStatus(n)}`))));
    w.empty.hidden = state.npcs.length > 0;
  }
  function renderEditor() {
    const n = npc();
    w.editor.hidden = !n;
    if (!n) return;
    w.name.value = n.name; w.notes.value = n.notes; w.goals.value = n.goals; w.weaknesses.value = n.weaknesses;
    w.allMaps.checked = n.allMaps; renderMaps(n);
    for (const c of CATS) w.base[c].value = n.bases[c];
    if (document.activeElement !== w.stress) w.stress.value = n.stress;
    if (document.activeElement !== w.maxStress) w.maxStress.value = n.maxStress;
    renderStatus();
  }
  function renderMaps(n) {
    w.maps.hidden = n.allMaps;
    w.maps.replaceChildren(h("div", { class: "f" }, "Available on selected maps:"),
      ...(state.assets.length ? state.assets.map((a) =>
      h("label", { class: "f" }, h("input", { type: "checkbox", checked: n.mapIds.includes(a.id), onchange: (e) => {
        n.mapIds = e.target.checked ? [...n.mapIds, a.id] : n.mapIds.filter((id) => id !== a.id);
        persist();
      } }), a.title || "Untitled")) : [h("div", { class: "muted small" }, "Add maps or images to select them here.")]));
  }
  function renderStatus() {
    const n = npc(); if (!n) return;
    const p = npcPenalty(n);
    w.penalty.textContent = p ? `-${p} to rolls` : "";
    w.status.textContent = "Status: " + npcStatus(n);
  }
  function renderRoller() {
    const n = npc();
    w.who.textContent = n ? n.name || "Unnamed" : "Select or add an NPC";
    w.catRadio.replaceChildren(...CATS.map((c) => h("label", {}, h("input", { type: "radio", name: "cat", checked: rs.category === c,
      disabled: !n, onchange: () => { rs.category = c; renderRoller(); } }), n ? `${c} (${n.bases[c]}${n.stress ? `, stress ${n.stress}` : ""})` : c)));
    w.roll.disabled = !n || rolling;
    const label = diceLabel(rs.mode);
    w.roll.textContent = "ROLL " + label;
    if (!n) { w.preview.textContent = "Add an NPC to roll for them."; return; }
    const parts = parts_(n);
    const sum = Object.values(parts).reduce((a, b) => a + b, 0);
    w.preview.innerHTML = "";
    w.preview.append(h("b", {}, `${label} ${signed(sum)}`), h("br"), Object.entries(parts).map(([k, v]) => `${k} ${signed(v)}`).join("  "));
  }
  const parts_ = (n, cat = rs.category, mod = rs.mod) => {
    const p = { [cat]: n.bases[cat] };
    const penalty = npcPenalty(n);
    if (penalty) p["Stress penalty"] = -penalty;
    if (mod) p.Modifier = mod;
    return p;
  };
  function diceLabel(mode) {
    return mode === "normal" ? `${DICE_N}d${DICE_SIDES}` : `${DICE_N + 1}d${DICE_SIDES} keep ${mode === "advantage" ? "best" : "worst"} ${DICE_N}`;
  }
  function drawDice(dice, dropped = []) {
    w.dice.replaceChildren(...dice.map((d) => h("div", { class: "die" }, d)),
      ...dropped.map((d) => h("div", { class: "die dropped", title: "Dropped" }, d)));
  }
  function rollDice(mode = rs.mode) {
    const extra = mode === "normal" ? 0 : 1;
    const rolled = Array.from({ length: DICE_N + extra }, () => randInt(DICE_SIDES));
    let dice = rolled, dropped = [];
    if (extra) {
      const at = rolled.indexOf(mode === "advantage" ? Math.min(...rolled) : Math.max(...rolled));
      dice = rolled.filter((_, i) => i !== at);
      dropped = [rolled[at]];
    }
    return { dice, dropped };
  }
  async function startRoll() {
    const n = npc();
    if (rolling || !n) return;
    rolling = true; w.roll.disabled = true;
    try {
      const count = DICE_N + (rs.mode === "normal" ? 0 : 1);
      for (let i = 0; i < 8; i++) {
        drawDice(Array.from({ length: count }, () => randInt(DICE_SIDES)));
        await new Promise((r) => setTimeout(r, 100));
      }
      show(resolve(n, rs.category, rs.mode, rs.mod));
    } finally { rolling = false; renderRoller(); }
  }
  function resolve(n, cat, mode, mod) {
    const { dice, dropped } = rollDice(mode);
    const all = { dice: dice.reduce((a, b) => a + b, 0), ...parts_(n, cat, mod) };
    const triple = dice.length > 1 && dice.every((d) => d === dice[0]);
    const total = Object.values(all).reduce((a, b) => a + b, 0);
    const [outcome, idx] = outcomeFor(triple ? Math.max(total, 20) : total);
    return { dice, dropped, all, total, outcome, idx, triple, who: n.name, cat, mode };
  }
  // Used by the presentation bar: rolls instantly, records it in the history, and returns the result.
  function quickRoll(n, cat, mode, mod) {
    const r = resolve(n, cat, mode, mod);
    show(r);
    return r;
  }
  function show(r) {
    drawDice(r.dice, r.dropped);
    const colour = `var(${BAND_COLORS[Math.min(r.idx, BAND_COLORS.length - 1)]})`;
    w.total.textContent = r.total; w.total.style.color = colour;
    w.outcome.textContent = `${r.outcome.name} - ${r.outcome.frame}${r.triple ? " (three of a kind)" : ""}`; w.outcome.style.color = colour;
    const dieText = `${r.dice.join(" + ")}${r.dropped.length ? `, dropped ${r.dropped[0]}` : ""}`;
    w.breakdown.replaceChildren(...Object.entries(r.all).flatMap(([k, v]) => [
      k === "dice" ? h("span", {}, `${diceLabel(r.mode)} (${dieText}): `) : h("span", {}, `${k}: `), h("b", {}, k === "dice" ? v : signed(v)), h("br")]));
    const tag = r.mode !== "normal" ? ` [${r.mode}]` : "";
    w.history.prepend(h("div", { class: "entry" }, h("div", {}, `${r.who} - ${r.cat}${tag}: ${r.total} - ${r.outcome.name} (${r.outcome.frame})${r.triple ? " - three of a kind" : ""}`),
      h("div", { class: "muted small" }, Object.entries(r.all).map(([k, v]) => k === "dice" ? `Dice ${r.dice.join("+")} = ${v}` : `${k} ${signed(v)}`).join("  |  "))));
  }
  function refresh() { renderList(); renderEditor(); renderRoller(); }
  return { build, refresh, quickRoll };
})();

// ---------- players ----------
const Players = (() => {
  const count = h("input", { type: "number", min: 0, max: MAX_PLAYERS, step: 1, "aria-label": "Number of players",
    onchange: () => setCount(count.value) });
  const list = h("div");
  const el = card("Players", h("div", { class: "row" }, h("span", { class: "muted" }, "Number of players"), count),
    list, h("div", { class: "muted small" }, "Players get handles P1, P2... Names are optional."));
  function setCount(v) {
    const n = Math.min(MAX_PLAYERS, Math.max(0, toInt(v)));
    while (state.players.length < n) state.players.push({ name: "", color: PLAYER_COLOR, dead: false });
    state.players.length = n;
    orderedCharacters();
    persist(); refresh();
  }
  function refresh() {
    count.value = state.players.length;
    list.replaceChildren(...state.players.map((p, i) => h("div", { class: "row" }, h("b", { class: "cat" }, handle(i)),
      h("input", { type: "text", placeholder: "Name (optional)", value: p.name, "aria-label": handle(i) + " name",
        oninput: (e) => { p.name = e.target.value; persist(); } }))));
  }
  return { el, refresh };
})();

// ---------- maps & images ----------
const Assets = (() => {
  const w = {};
  function build(root) {
    w.list = h("div", { class: "alist" });
    w.empty = h("div", { class: "muted" }, "No images yet. Upload a map or picture.");
    w.upload = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: upload });
    w.audioUpload = h("input", { type: "file", accept: ".mp3,audio/mpeg", hidden: true, onchange: uploadAudio });
    w.title = h("input", { type: "text", placeholder: "Title", oninput: () => { const a = asset(); if (a) { a.title = w.title.value; renderList(); persist(); } } });
    w.text = h("textarea", { rows: 8, placeholder: "Notes for this map or image...", oninput: () => { const a = asset(); if (a) { a.text = w.text.value; persist(); } } });
    w.showText = h("input", { type: "checkbox", onchange: () => { const a = asset(); if (a) { a.showText = w.showText.checked; persist(); } } });
    w.audioName = h("span", { class: "muted small" });
    w.removeAudio = h("button", { class: "btn outline", onclick: removeAudio }, "Remove audio");
    w.img = h("img", { class: "aprev", alt: "" });
    w.editor = card("Selected map or image", w.img, h("label", { class: "f" }, "Title", w.title),
      h("label", { class: "f" }, "Text", w.text),
      h("label", { class: "f" }, w.showText, "Also show this text to players in presentation mode"),
      h("div", { class: "f" }, h("b", {}, "Map audio (optional)"),
        h("div", { class: "row" }, w.audioName,
          h("button", { class: "btn outline", onclick: () => w.audioUpload.click() }, "Add or replace MP3"), w.removeAudio),
        w.audioUpload,
        h("span", { class: "muted small" }, "Audio is included in the scenario file. Large files may exceed browser autosave storage.")),
      h("div", { class: "row" }, h("button", { class: "btn", onclick: () => Present.start(state.selectedAsset) }, "Present"),
        h("button", { class: "btn outline", onclick: () => move(-1) }, "Move up"),
        h("button", { class: "btn outline", onclick: () => move(1) }, "Move down"),
        h("button", { class: "btn outline", onclick: remove }, "Delete")));
    root.append(h("div", { class: "cols" },
      h("div", { class: "col" }, card("Maps & images", w.list, w.empty, w.upload, h("div", { class: "row" },
        h("button", { class: "btn", onclick: () => w.upload.click() }, "Upload images"),
        h("button", { class: "btn outline", onclick: () => Present.start(state.selectedAsset ?? state.assets[0]?.id) }, "Presentation mode")))),
      h("div", { class: "col wide" }, w.editor)));
    refresh();
  }
  async function upload() {
    const files = [...w.upload.files];
    w.upload.value = "";
    for (const f of files) {
      try {
        if (!f.type.startsWith("image/")) throw new Error("not an image");
        const a = { id: newId(), title: f.name.replace(/\.[^.]+$/, ""), text: "", image: await imageToDataUrl(f), showText: false,
          fog: normalizeFog(null), tokens: {} };
        state.assets.push(a); state.selectedAsset = a.id;
      } catch (e) { toast(`Could not add ${f.name}: ${e.message}`); }
    }
    persist(); refresh();
  }
  async function uploadAudio() {
    const file = w.audioUpload.files[0];
    w.audioUpload.value = "";
    if (!file) return;
    const a = asset();
    if (!a) return toast("Select a map or image first.");
    if (!/\.mp3$/i.test(file.name) || (file.type && !["audio/mpeg", "audio/mp3"].includes(file.type))) {
      return toast("Choose an MP3 audio file.");
    }
    try {
      a.audio = await readFile(file);
      a.audioName = file.name;
      persist(); refresh();
    } catch (e) { toast(`Could not add ${file.name}: ${e.message}`); }
  }
  function removeAudio() {
    const a = asset();
    if (!a?.audio) return;
    a.audio = ""; a.audioName = "";
    persist(); refresh();
  }
  function move(d) {
    const i = state.assets.findIndex((a) => a.id === state.selectedAsset), j = i + d;
    if (i < 0 || j < 0 || j >= state.assets.length) return;
    [state.assets[i], state.assets[j]] = [state.assets[j], state.assets[i]];
    persist(); refresh();
  }
  function remove() {
    const a = asset();
    if (!a || !confirm(`Delete "${a.title}"?`)) return;
    const i = state.assets.indexOf(a);
    state.assets.splice(i, 1);
    for (const n of state.npcs) n.mapIds = n.mapIds.filter((id) => id !== a.id);
    state.selectedAsset = (state.assets[i] || state.assets[i - 1])?.id ?? null;
    persist(); refresh();
  }
  function renderList() {
    w.list.replaceChildren(...state.assets.map((a, i) => h("button", { class: "jentry aitem" + (a.id === state.selectedAsset ? " sel" : ""),
      onclick: () => { state.selectedAsset = a.id; refresh(); } },
      h("img", { src: a.image, alt: "" }), h("b", {}, `${i + 1}. ${a.title || "Untitled"}`),
      a.audio ? h("span", { class: "muted small" }, "Audio") : "")));
    w.empty.hidden = state.assets.length > 0;
  }
  function refresh() {
    renderList();
    const a = asset();
    w.editor.hidden = !a;
    Present.refreshPlayerView();
    if (!a) return;
    w.img.src = a.image; w.title.value = a.title; w.text.value = a.text; w.showText.checked = a.showText;
    w.audioName.textContent = a.audioName || (a.audio ? "Attached MP3" : "No audio attached");
    w.removeAudio.hidden = !a.audio;
  }
  return { build, refresh };
})();

// ---------- separate player view ----------
const PlayerView = (() => {
  let view = null, viewDocument, image, tokenLayer, fogLayer, caption, message, audio, audioHint;
  let audioAssetId = null, audioSource = "";

  function open() {
    if (view && !view.closed) { view.focus(); return true; }
    view = window.open("", "_blank", "popup,width=1100,height=750");
    if (!view) { toast("Could not open player view. Allow pop-ups and try again."); return false; }
    view.opener = null;
    viewDocument = view.document;
    viewDocument.title = "Unorthodox - Player view";
    const body = viewDocument.body, openedView = view;
    body.hidden = true;
    const link = viewDocument.createElement("link");
    link.rel = "stylesheet"; link.href = document.querySelector('link[rel="stylesheet"]').href;
    link.onload = () => { body.hidden = false; };
    link.onerror = () => {
      body.textContent = "Could not load player-view styles. Close this window and try again.";
      body.hidden = false;
      if (view === openedView) { view = null; toast("Could not load player-view styles."); }
    };
    viewDocument.head.append(link);
    body.className = "player-view";
    const stage = viewDocument.createElement("div"); stage.className = "pstage";
    const wrap = viewDocument.createElement("div"); wrap.className = "pwrap";
    image = viewDocument.createElement("img"); image.alt = "Presented map or image";
    tokenLayer = viewDocument.createElement("div"); tokenLayer.className = "ptokens";
    fogLayer = viewDocument.createElement("canvas"); fogLayer.className = "pfog"; fogLayer.width = fogLayer.height = 1024;
    caption = viewDocument.createElement("div"); caption.className = "pcap";
    message = viewDocument.createElement("div"); message.textContent = "No map selected.";
    audio = viewDocument.createElement("audio"); audio.className = "paudio"; audio.controls = true; audio.hidden = true;
    audio.preload = "metadata";
    audioHint = viewDocument.createElement("div"); audioHint.className = "paudiohint"; audioHint.hidden = true;
    audio.addEventListener("play", () => { audioHint.hidden = true; });
    wrap.append(image, tokenLayer, fogLayer); stage.append(wrap, caption, message, audio, audioHint); body.append(stage);
    return true;
  }

  function update(data) {
    if (!view || view.closed) return;
    try {
      if (view.document !== viewDocument) {
        view = null;
        toast("Player view was navigated away. Open it again to continue.");
        return;
      }
    } catch (e) {
      if (e.name !== "SecurityError") throw e;
      view = null;
      toast("Player view was navigated away. Open it again to continue.");
      return;
    }
    image.hidden = !data; tokenLayer.hidden = !data; fogLayer.hidden = !data; message.hidden = !!data;
    caption.hidden = !data || !data.caption;
    caption.textContent = data ? data.caption : "";
    if (!data) {
      image.removeAttribute("src"); tokenLayer.replaceChildren();
      audio.pause(); audio.removeAttribute("src"); audio.load(); audio.hidden = true; audioHint.hidden = true;
      audioAssetId = null; audioSource = ""; viewDocument.body.classList.remove("has-audio");
      return;
    }
    drawFog(fogLayer, data.fog);
    if (image.getAttribute("src") !== data.image) image.src = data.image;
    const changedAudio = audioAssetId !== data.assetId || audioSource !== (data.audio || "");
    audio.hidden = !data.audio;
    viewDocument.body.classList.toggle("has-audio", !!data.audio);
    if (changedAudio) {
      audio.pause();
      audioHint.hidden = true;
      audioAssetId = data.assetId; audioSource = data.audio || "";
      if (audioSource) {
        audio.src = audioSource;
        audio.load();
        audio.play().catch(() => {
          if (audioAssetId === data.assetId && audioSource === data.audio && audio.paused) {
            audioHint.textContent = "Select Play to start map audio.";
            audioHint.hidden = false;
          }
        });
      } else {
        audio.removeAttribute("src"); audio.load();
      }
    }
    tokenLayer.replaceChildren(...data.tokens.map((t) => {
      const el = viewDocument.createElement("div");
      el.className = "ptoken" + (t.dead ? " dead" : "");
      el.style.left = t.x * 100 + "%"; el.style.top = t.y * 100 + "%";
      el.style.setProperty("--c", t.color); el.style.setProperty("--t", textOn(t.color));
      const dot = viewDocument.createElement("div"); dot.className = "pdot"; dot.textContent = t.dead ? "\u271D" : t.short;
      const label = viewDocument.createElement("div"); label.className = "plab"; label.textContent = t.label;
      el.append(dot, label); return el;
    }));
  }

  window.addEventListener("pagehide", () => { if (view && !view.closed) view.close(); });
  return { open, update, get isOpen() { return !!view && !view.closed; } };
})();

// ---------- presentation ----------
const Present = (() => {
  const box = $("present");
  let index = 0, sel = null, fogMode = null;
  const img = h("img", { alt: "", draggable: false });
  const tokens = h("div", { class: "ptokens" });
  const fogLayer = h("canvas", { class: "pfog", width: 1024, height: 1024 });
  const fogPreview = h("div", { class: "pfog-preview", hidden: true });
  const fogInput = h("div", { class: "pfog-input", hidden: true }, fogPreview);
  const wrap = h("div", { class: "pwrap" }, img, tokens, fogLayer, fogInput);
  const caption = h("div", { class: "pcap" });
  const stage = h("div", { class: "pstage" }, wrap, caption);
  const panel = h("div", { class: "ppanel" });
  const announcement = h("div", { class: "sr-only", "aria-live": "polite" });
  const bar = Bar();
  const reopen = h("button", { class: "btn outline preopen", title: "Show control panel (H)", onclick: () => setPanel(true) }, "Panel");
  box.append(stage, panel, bar.el, reopen, announcement);

  // Thin strip under the map: roll and stress controls for the selected NPC.
  function Bar() {
    const bs = { category: CATS[0], mode: "normal", barH: 96, open: true };
    const el = h("div", { class: "pbar" });
    const grip = h("div", { class: "pgrip", title: "Drag to resize" });
    const toggle = h("button", { class: "btn outline small", title: "Collapse or expand this strip", onclick: () => { bs.open = !bs.open; layout(); } });
    const who = h("b", { class: "pwho" });
    const cat = h("select", { "aria-label": "Roll category", onchange: () => { bs.category = cat.value; } });
    const mode = h("select", { "aria-label": "Roll mode", onchange: () => { bs.mode = mode.value; } },
      Object.entries(MODE_LABELS).map(([v, label]) => h("option", { value: v }, label)));
    const mod = h("input", { type: "number", step: 1, value: 0, "aria-label": "Roll modifier", title: "Modifier" });
    const rollBtn = h("button", { class: "btn small", onclick: doRoll }, "Roll");
    const res = h("span", { class: "pres" });
    const stressBox = h("div", { class: "pstress" });
    const body = h("div", { class: "pbody" }, who, cat, mode, h("span", { class: "muted small" }, "Mod"), mod, rollBtn, res, stressBox);
    el.append(grip, h("div", { class: "prowbar" }, h("div", { class: "pbarmain" }, body), toggle));
    const stat = h("span", { class: "pstat" });
    const sVal = h("b", { class: "pval" }), sPen = h("span", { class: "muted small" }), sLabel = h("b", { class: "pstatus" });
    const amt = h("input", { type: "number", min: 1, step: 1, value: 1, "aria-label": "Stress amount", title: "Points added or removed per click" });
    const step = () => Math.max(1, toInt(amt.value));
    stat.append(h("span", { class: "cat", title: "Stress" }, "Stress"),
      h("button", { class: "btn outline step", "aria-label": "Remove stress", title: "Remove stress (amount box)", onclick: () => bump(-step()) }, "\u2212"),
      sVal,
      h("button", { class: "btn outline step", "aria-label": "Add stress", title: "Add stress (amount box)", onclick: () => bump(step()) }, "+"),
      amt, sPen, sLabel);
    stressBox.append(stat);
    function bump(d) {
      const n = npc(); if (!n) return;
      n.stress = Math.max(0, n.stress + d);
      persist(); Encounter.refresh(); draw();
    }
    function doRoll() {
      const n = npc(); if (!n) return;
      const r = Encounter.quickRoll(n, bs.category, bs.mode, toInt(mod.value));
      const colour = `var(${BAND_COLORS[Math.min(r.idx, BAND_COLORS.length - 1)]})`;
      res.replaceChildren(...r.dice.map((d) => h("span", { class: "pdie" }, d)), ...r.dropped.map((d) => h("span", { class: "pdie dropped", title: "Dropped" }, d)),
        h("b", { class: "ptotal", style: `color:${colour}` }, "= " + r.total), h("span", { style: `color:${colour}` }, " " + r.outcome.name),
        h("span", { class: "muted small" }, ` (${r.outcome.frame})`));
    }
    function layout() {
      el.classList.toggle("collapsed", !bs.open);
      toggle.textContent = bs.open ? "\u25BE" : "\u25B4";
      box.style.setProperty("--bar-h", (bs.open ? bs.barH : 34) + "px");
    }
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault(); grip.setPointerCapture(e.pointerId);
      bs.open = true;
      const move = (ev) => { bs.barH = Math.round(Math.min(window.innerHeight * 0.5, Math.max(60, window.innerHeight - ev.clientY))); layout(); };
      const up = () => { grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); grip.removeEventListener("pointercancel", up); };
      grip.addEventListener("pointermove", move); grip.addEventListener("pointerup", up); grip.addEventListener("pointercancel", up);
    });
    function draw() {
      const selected = npc();
      const n = selected && npcOnMap(selected, current().id) ? selected : null;
      body.classList.toggle("none", !n);
      who.textContent = n ? n.name || "Unnamed" : "No NPC selected - click one in the list";
      for (const x of [cat, mode, mod, rollBtn]) x.hidden = !n;
      stressBox.hidden = !n;
      if (!n) return;
      cat.replaceChildren(...CATS.map((c) => h("option", { value: c }, `${c} ${n.bases[c]}`)));
      cat.value = bs.category; mode.value = bs.mode;
      sVal.textContent = `${n.stress}/${n.maxStress}`;
      const p = npcPenalty(n);
      sPen.textContent = p ? `-${p}` : "";
      sLabel.textContent = npcStatus(n);
    }
    layout();
    return { el, draw };
  }
  const drawBar = () => bar.draw();

  img.addEventListener("click", () => selectKey(null, false));
  document.addEventListener("keydown", (e) => {
    if (box.hidden) return;
    if (e.key === "Escape") stop();
    else if (e.target instanceof Element && (e.target.closest("input, select, textarea, [contenteditable=true]") ||
      (e.key === " " && e.target.closest("button")))) return;
    else if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); go(-1); }
    else if (e.key === "h" || e.key === "H") setPanel(box.classList.contains("nopanel"));
  });
  function setPanel(show) {
    box.classList.toggle("nopanel", !show);
    panel.hidden = !show; bar.el.hidden = !show; reopen.hidden = show;
  }
  const current = () => state.assets[index];
  const pointOnMap = (e) => {
    const r = wrap.getBoundingClientRect();
    return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) };
  };
  fogInput.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !fogMode) return;
    e.preventDefault(); e.stopPropagation();
    fogInput.setPointerCapture(e.pointerId);
    const start = pointOnMap(e), map = current(), mode = fogMode;
    const rectangle = (end) => ({ x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y), reveal: mode === "reveal" });
    const move = (ev) => {
      const r = rectangle(pointOnMap(ev));
      fogPreview.hidden = false;
      fogPreview.style.left = r.x * 100 + "%"; fogPreview.style.top = r.y * 100 + "%";
      fogPreview.style.width = r.w * 100 + "%"; fogPreview.style.height = r.h * 100 + "%";
    };
    const finish = (ev) => {
      fogInput.removeEventListener("pointermove", move); fogInput.removeEventListener("pointerup", finish);
      fogInput.removeEventListener("pointercancel", cancel);
      fogPreview.hidden = true;
      if (ev.type === "pointercancel" || current() !== map || fogMode !== mode || !map.fog.enabled) return;
      const r = rectangle(pointOnMap(ev));
      if (r.w < 0.002 || r.h < 0.002) return;
      map.fog.areas.push(r); drawFog(fogLayer, map.fog); persist();
    };
    const cancel = (ev) => finish(ev);
    fogInput.addEventListener("pointermove", move); fogInput.addEventListener("pointerup", finish);
    fogInput.addEventListener("pointercancel", cancel);
  });
  function refreshPlayerView() {
    if (!PlayerView.isOpen) return;
    const a = asset();
    if (!a) { PlayerView.update(null); return; }
    const byKey = new Map(characters().filter((c) => availableOnMap(c, a.id)).map((c) => [c.key, c]));
    const visibleTokens = Object.entries(a.tokens).filter(([key, pos]) => byKey.has(key) && revealedAt(a.fog, pos.x, pos.y)).map(([key, pos]) => {
      const c = byKey.get(key);
      return { x: pos.x, y: pos.y, color: c.color, dead: c.obj.dead, short: c.short, label: c.label };
    });
    PlayerView.update({ assetId: a.id, image: a.image, audio: a.audio, caption: a.showText ? [a.title, a.text].filter(Boolean).join("\n") : "",
      fog: a.fog, tokens: visibleTokens });
  }
  function openPlayerView() {
    if (!asset()) return toast("Upload an image first.");
    if (PlayerView.open()) refreshPlayerView();
  }
  function drawStage() {
    const a = current();
    fogMode = null; fogInput.hidden = true; fogPreview.hidden = true;
    if (sel && !orderedCharacters().some((c) => c.key === sel && availableOnMap(c, a.id))) sel = null;
    img.src = a.image;
    caption.textContent = a.showText ? [a.title, a.text].filter(Boolean).join("\n") : "";
    caption.hidden = !a.showText;
    state.selectedAsset = a.id;
    drawFog(fogLayer, a.fog); drawTokens(); drawPanel(); drawBar(); refreshPlayerView();
  }
  function drawTokens() {
    const byKey = new Map(characters().filter((c) => availableOnMap(c, current().id)).map((c) => [c.key, c]));
    tokens.replaceChildren(...Object.entries(current().tokens).filter(([k]) => byKey.has(k)).map(([k, pos]) => tokenEl(byKey.get(k), pos)));
  }
  function tokenEl(c, pos) {
    const dead = c.obj.dead;
    const el = h("div", { class: "ptoken" + (dead ? " dead" : "") + (c.key === sel ? " hl" : ""), title: c.label,
      style: `left:${pos.x * 100}%;top:${pos.y * 100}%;--c:${c.color};--t:${textOn(c.color)}` },
      h("div", { class: "pdot" }, dead ? "\u271D" : c.short), h("div", { class: "plab" }, c.label));
    el.dataset.key = c.key;
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault(); e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      selectKey(c.key, false);
      const move = (ev) => {
        const r = wrap.getBoundingClientRect();
        pos.x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
        pos.y = Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
        el.style.left = pos.x * 100 + "%"; el.style.top = pos.y * 100 + "%";
        refreshPlayerView();
      };
      const up = () => {
        el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
        persist();
      };
      el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
    });
    return el;
  }
  // Choosing a character highlights its piece; one not yet on this map is dropped near the middle.
  function selectKey(key, place) {
    sel = key;
    const a = current();
    if (place && key && !a.tokens[key]) {
      const n = Object.keys(a.tokens).length;
      a.tokens[key] = { x: 0.5 + ((n % 5) - 2) * 0.07, y: Math.min(0.9, 0.5 + Math.floor(n / 5) * 0.08) };
      persist(); drawTokens();
    }
    for (const t of tokens.children) t.classList.toggle("hl", t.dataset.key === key);
    // Selecting an NPC also makes it the target of the roll and stress controls.
    if (key?.[0] === "n") { state.selectedNpc = Number(key.slice(1)); Encounter.refresh(); }
    drawPanel(); drawBar();
  }
  function changeLook(c, color, dead) {
    if (color) c.obj.color = color;
    c.obj.dead = dead;
    persist(); drawTokens(); drawPanel();
  }
  function controls(c, onMap) {
    const swatches = PALETTE.map(([name, hex]) => h("button", { class: "pcol" + (!c.obj.dead && c.obj.color === hex ? " cur" : ""),
      style: `background:${hex}`, title: name, "aria-label": "Colour " + name, onclick: () => changeLook(c, hex, false) }));
    const cross = h("button", { class: "pcol pcross" + (c.obj.dead ? " cur" : ""), title: "Dead (cross)", "aria-label": "Dead cross",
      onclick: () => changeLook(c, null, true) }, "\u271D");
    return h("div", { class: "pctl" }, h("div", { class: "pcols" }, swatches, cross),
      onMap ? h("button", { class: "btn outline small", onclick: () => { delete current().tokens[c.key]; persist(); drawTokens(); drawPanel(); } }, "Remove from map") : "");
  }
  function moveCharacter(key, index, focusDirection) {
    const all = orderedCharacters(), cs = all.filter((c) => availableOnMap(c, current().id)), from = cs.findIndex((c) => c.key === key);
    if (from < 0 || index < 0 || index >= cs.length || from === index) return;
    cs.splice(index, 0, cs.splice(from, 1)[0]);
    let visibleIndex = 0;
    state.initiativeOrder = all.map((c) => availableOnMap(c, current().id) ? cs[visibleIndex++].key : c.key);
    persist(); drawPanel();
    announcement.textContent = `${cs[index].label} moved to position ${index + 1} of ${cs.length}.`;
    if (focusDirection) {
      const row = [...panel.querySelectorAll(".pitem")].find((item) => item.dataset.key === key);
      const button = row?.querySelector(`.pmove-${focusDirection}`);
      (button && !button.disabled ? button : row?.querySelector(".prow"))?.focus();
    }
  }
  function drawPanel() {
    const a = current(), cs = orderedCharacters().filter((c) => availableOnMap(c, a.id));
    let dragging = null;
    const rows = cs.map((c, i) => {
      const selected = c.key === sel;
      const handle = h("span", { class: "pdrag", draggable: true, title: "Drag to change initiative order", "aria-hidden": "true" }, "\u2630");
      const row = h("button", { class: "prow" + (selected ? " sel" : ""), onclick: () => selectKey(c.key, true) },
        h("span", { class: "psw" + (c.obj.dead ? " x" : ""), style: `--c:${c.color}` }, c.obj.dead ? "\u271D" : ""),
        h("span", { class: "plabel" }, c.label), h("span", { class: "ptype" }, c.group === "NPCs" ? "NPC" : "Player"),
        h("span", { class: "muted small" }, a.tokens[c.key] ? "on map" : ""));
      const move = (direction, label, symbol) => h("button", { class: `pmove pmove-${label}`, title: `Move ${c.label} ${label}`,
        "aria-label": `Move ${c.label} ${label}`, disabled: i + direction < 0 || i + direction >= cs.length,
        onclick: () => moveCharacter(c.key, i + direction, label) }, symbol);
      const item = h("div", { class: "pitem" }, h("div", { class: "pitemrow" }, handle, row,
        move(-1, "up", "\u25B2"), move(1, "down", "\u25BC")), selected ? controls(c, !!a.tokens[c.key]) : "");
      item.dataset.key = c.key;
      handle.addEventListener("dragstart", (e) => {
        dragging = c.key; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.key);
      });
      handle.addEventListener("dragend", () => {
        dragging = null;
        panel.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
      });
      item.addEventListener("dragover", (e) => {
        if (!dragging || dragging === c.key) return;
        e.preventDefault(); e.dataTransfer.dropEffect = "move";
        panel.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
        item.classList.add(e.clientY < item.getBoundingClientRect().top + item.offsetHeight / 2 ? "drop-before" : "drop-after");
      });
      item.addEventListener("dragleave", (e) => {
        if (!item.contains(e.relatedTarget)) item.classList.remove("drop-before", "drop-after");
      });
      item.addEventListener("drop", (e) => {
        if (!dragging || dragging === c.key) return;
        e.preventDefault();
        const from = cs.findIndex((entry) => entry.key === dragging);
        const after = e.clientY >= item.getBoundingClientRect().top + item.offsetHeight / 2;
        moveCharacter(dragging, i + (after ? 1 : 0) - (from < i ? 1 : 0));
        dragging = null;
      });
      return item;
    });
    panel.replaceChildren(
      h("div", { class: "row", style: "justify-content:space-between" }, h("b", {}, "Presentation"),
        h("div", { class: "row", style: "margin:0" },
          h("button", { class: "btn outline small", onclick: openPlayerView }, "Open player view"),
          h("button", { class: "btn outline small", title: "Hide this panel (H) so only the map shows", onclick: () => setPanel(false) }, "Hide"),
          h("button", { class: "btn outline small", title: "Exit presentation (Esc)", onclick: stop }, "Exit"))),
      h("div", { class: "row" }, h("button", { class: "btn outline small", onclick: () => go(-1) }, "\u25C0"),
        h("span", { class: "plabel small" }, `${index + 1} / ${state.assets.length}  ${a.title}`),
        h("button", { class: "btn outline small", onclick: () => go(1) }, "\u25B6")),
      h("h4", {}, "Map fog"),
      h("label", { class: "f" }, h("input", { type: "checkbox", checked: a.fog.enabled, onchange: (e) => {
        if (!e.target.checked && !confirm("Turn off fog and reveal the entire map to players?")) {
          e.target.checked = true; return;
        }
        a.fog.enabled = e.target.checked; fogMode = null; fogInput.hidden = true; fogPreview.hidden = true;
        drawFog(fogLayer, a.fog); persist(); drawPanel();
      } }), "Enable fog on this map"),
      ...(a.fog.enabled ? [
        h("div", { class: "row" },
          ...[["reveal", "Reveal area"], ["cover", "Cover area"]].map(([mode, label]) =>
            h("button", { class: "btn small" + (fogMode === mode ? "" : " outline"), onclick: () => {
              fogMode = fogMode === mode ? null : mode; fogInput.hidden = !fogMode; fogPreview.hidden = true; drawPanel();
            } }, label))),
      ] : []),
      h("h4", {}, "Initiative order"),
      ...(rows.length ? rows : [h("div", { class: "muted small" }, "No characters available on this map.")]));
  }
  function go(d) {
    const n = state.assets.length;
    if (!n) return;
    index = Math.min(n - 1, Math.max(0, index + d));
    drawStage();
  }
  function start(id) {
    if (!state.assets.length) return toast("Upload an image first.");
    index = Math.max(0, state.assets.findIndex((a) => a.id === id));
    setPanel(true); drawStage();
    box.hidden = false;
  }
  function stop() {
    box.hidden = true;
    Assets.refresh();
  }
  return { start, refreshPlayerView };
})();

// ---------- journal ----------
const Journal = (() => {
  let current = null; // entry being edited, or null for a new one
  const w = {};
  const stamp = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  function build(root) {
    w.title = h("input", { type: "text", placeholder: "Heading" });
    w.body = h("textarea", { rows: 16, placeholder: "Write your notes here..." });
    w.meta = h("div", { class: "muted small" });
    w.list = h("div", { class: "jlist" });
    w.del = h("button", { class: "btn outline", onclick: remove }, "Delete");
    root.append(h("div", { class: "cols jcols" },
      h("div", { class: "col wide" }, card(null,
        h("div", { class: "journal-header" }, h("h3", {}, "Journal entry"),
          h("div", { class: "row journal-actions" }, h("button", { class: "btn", onclick: save }, "Save entry"),
            h("button", { class: "btn outline", onclick: () => edit(null) }, "New entry"), w.del)),
        w.meta, w.title, w.body)),
      h("div", { class: "col" }, card("Entries (newest first)", w.list))));
    edit(null);
  }
  function edit(e) {
    current = e;
    w.title.value = e ? e.title : ""; w.body.value = e ? e.text : "";
    w.meta.textContent = e ? `Entry #${e.id} - ${stamp(e.date)}` : "New entry";
    w.del.hidden = !e;
    render();
  }
  function save() {
    const title = w.title.value.trim(), text = w.body.value.trim();
    if (!title && !text) return toast("Nothing to save");
    if (current) { current.title = title || "Untitled"; current.text = text; }
    else {
      current = { id: newId(), date: new Date().toISOString(), title: title || "Untitled", text };
      state.journal.push(current);
    }
    persist(); edit(null); toast("Entry saved");
  }
  function remove() {
    if (!current || !confirm(`Delete entry #${current.id}?`)) return;
    state.journal = state.journal.filter((e) => e !== current);
    persist(); edit(null);
  }
  function render() {
    const sorted = [...state.journal].sort((a, b) => b.id - a.id);
    w.list.replaceChildren(...(sorted.length ? sorted.map((e) => h("button", { class: "jentry" + (e === current ? " sel" : ""), onclick: () => edit(e) },
      h("b", {}, `#${e.id}  ${e.title}`), h("span", { class: "muted small" }, stamp(e.date)))) : [h("div", { class: "muted" }, "No entries yet.")]));
  }
  return { build, refresh: () => edit(null) };
})();

// ---------- scenario file ----------
function saveScenario() {
  const data = scenarioData();
  const name = (state.name || "scenario").replace(/[^\w\- ]+/g, "").trim() || "scenario";
  const a = h("a", { href: URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" })), download: name + ".scenario.json" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function loadScenario() {
  const input = h("input", { type: "file", accept: ".json", onchange: async () => {
    try {
      const data = JSON.parse((await readFile(input.files[0], "text")).replace(/^\uFEFF/, ""));
      if (data.format !== "unorthodox-scenario") throw new Error("not an Unorthodox scenario file");
      applyScenario(data);
      refreshAll(); persist();
      toast("Loaded " + (state.name || "scenario"));
    } catch (e) { toast("Could not load: " + e.message); }
  } });
  input.click();
}
function refreshAll() {
  $("s-name").value = state.name;
  Players.refresh(); Encounter.refresh(); Assets.refresh(); Journal.refresh();
}

// ---------- start up and tabs ----------
try {
  const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
  if (saved) applyScenario(saved);
} catch { /* ignore a damaged autosave */ }
Encounter.build($("page-encounter"));
Players.refresh();
Assets.build($("page-assets"));
Journal.build($("page-journal"));
$("s-name").value = state.name;
$("s-name").oninput = () => { state.name = $("s-name").value; persist(); };
$("s-save").onclick = saveScenario;
$("s-load").onclick = loadScenario;
const TABS = ["encounter", "assets", "journal"];
for (const t of TABS) {
  $("tab-" + t).onclick = () => {
    for (const o of TABS) { $("page-" + o).hidden = o !== t; $("tab-" + o).classList.toggle("active", o === t); }
    if (t === "encounter") Encounter.refresh();
  };
}

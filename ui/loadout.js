// Database › Loadouts: a ship loadout calculator. Pick a ship, swap its
// parts, and see what that does to damage, shields, power, cooling, quantum
// and flight. Slots, parts and stats: Star Citizen Wiki. Prices: UEX (through
// the Wiki). The numbers are estimates; the game has the final say.

const LO = {
  query: "", ship: null, data: {}, err: "", loading: false,
  parts: {}, partsLoading: {}, index: {},          // part lists by type, every part by uuid
  changes: {}, name: "", savedId: null, saved: null, dirty: false,
  compare: "", picker: null, pickQuery: "", vehicles: null,
  pics: {},                                        // ship name -> picture (null = none)
};
// A ship's picture from the Star Citizen Wiki (saved on this PC after the first time).
function loPic(name) {
  if (!name) return null;
  if (!(name in LO.pics)) {
    LO.pics[name] = undefined;
    pictureFor(call("ship_image", { name })).then((d) => { LO.pics[name] = d || null; loRedraw(); }).catch(() => { LO.pics[name] = null; });
  }
  return LO.pics[name] || null;
}
// Slot types the calculator lets you swap, and the groups they're shown in.
const LO_SWAP = ["WeaponGun", "WeaponMining", "Missile", "Shield", "PowerPlant", "Cooler", "QuantumDrive", "Radar"];
const LO_GROUPS = [
  ["weapons", "Weapons", ["WeaponGun", "WeaponMining"]],
  ["missiles", "Missiles", ["Missile"]],
  ["shields", "Shields", ["Shield"]],
  ["power", "Power", ["PowerPlant"]],
  ["cooling", "Cooling", ["Cooler"]],
  ["quantum", "Quantum", ["QuantumDrive"]],
  ["other", "Other", ["Radar"]],
];
const LO_CREDIT = "Ship pictures, slots and part stats: Star Citizen Wiki. Prices: UEX, through the Wiki.";
const loNum = (x) => (typeof x === "number" && isFinite(x) ? x : null);

// ---- Data -------------------------------------------------------------------
function loShip() { return LO.ship ? LO.data[LO.ship] : null; }
function loRedraw() { if (S.page === "loadouts") render(); }
async function loLoadShip(name, refresh) {
  LO.loading = true; LO.err = ""; loRedraw();
  try {
    const d = await call("loadout_ship", { name, refresh: !!refresh });
    LO.data[name] = d;
    loWalk(d.ports || []).forEach(({ port }) => { if (port.item?.uuid) LO.index[port.item.uuid] = LO.index[port.item.uuid] || port.item; });
  } catch (e) { LO.err = String(e); }
  LO.loading = false; loRedraw();
}
async function loLoadParts(type) {
  if (LO.parts[type] || LO.partsLoading[type]) return;
  LO.partsLoading[type] = true;
  try {
    const list = (await call("loadout_parts", { kind: type })) || [];
    LO.parts[type] = list;
    list.forEach((p) => { LO.index[p.uuid] = p; });
  } catch (e) { LO.parts[type] = []; toast(String(e), "error"); }
  LO.partsLoading[type] = false; loRedraw();
}
async function loLoadSaved() {
  if (LO.saved) return;
  LO.saved = [];
  try { LO.saved = (await call("loadouts_saved")) || []; } catch {}
  LO.saved.forEach((s) => Object.values(s.items || {}).forEach((p) => { if (p?.uuid) LO.index[p.uuid] = LO.index[p.uuid] || p; }));
  loRedraw();
}

// Every slot, depth first, with the slot it sits in.
function loWalk(ports, out = [], depth = 0, parent = null) {
  for (const p of ports || []) {
    out.push({ port: p, depth, parent });
    if (p.ports) loWalk(p.ports, out, depth + 1, p);
  }
  return out;
}
const loCanSwap = (p) => p.editable !== false && (p.compatible_types || []).some((c) => LO_SWAP.includes(c.type));
const loKind = (p) => p.item?.type || (p.compatible_types || [])[0]?.type || p.type;
// The part in a slot with these changes: your pick, else what the factory fits.
function loItemIn(port, changes) {
  const u = changes && changes[port.port_id];
  return (u && LO.index[u]) || port.item || null;
}
function loFits(port, part) {
  const okType = (port.compatible_types || []).some((c) => c.type === part.type && (!c.sub_types?.length || c.sub_types.includes(part.sub_type)));
  const s = port.sizes || {}, size = part.size ?? 0;
  return okType && (s.min == null || size >= s.min) && (s.max == null || size <= s.max);
}

// ---- The numbers ------------------------------------------------------------
function loStats(ship, changes) {
  const t = { burst: 0, sustained: 0, alpha: 0, types: {}, guns: 0, mining: 0, missiles: 0, missileDmg: 0,
    shieldHp: 0, shieldRegen: 0, shieldDelay: 0, shields: 0, powerGen: 0, powerUse: 0, coolGen: 0, coolUse: 0, qd: null, cost: 0, parts: [] };
  for (const { port } of loWalk(ship?.ports || [])) {
    const it = loItemIn(port, changes);
    if (!it) continue;
    const w = it.weapon || {};
    if (it.type === "WeaponGun") {
      const d = w.damage || {};
      const burst = loNum(d.burst) ?? loNum(d.dps) ?? ((loNum(w.damage_per_shot) || 0) * (loNum(w.rpm) || 0)) / 60;
      t.burst += burst; t.sustained += loNum(d.sustained) ?? burst; t.alpha += loNum(d.alpha_total) ?? loNum(w.damage_per_shot) ?? 0; t.guns++;
      for (const k of ["physical", "energy", "distortion", "thermal"]) if (loNum(d[k])) t.types[k] = (t.types[k] || 0) + d[k];
    }
    if (it.type === "WeaponMining") t.mining++;
    if (it.type === "Missile") { t.missiles++; t.missileDmg += loNum(it.missile?.damage_total) || 0; }
    if (it.type === "Shield") { t.shields++; t.shieldHp += loNum(it.shield?.max_health) || 0; t.shieldRegen += loNum(it.shield?.regen_rate) || 0; t.shieldDelay = Math.max(t.shieldDelay, loNum(it.shield?.regen_time) || 0); }
    if (it.type === "PowerPlant") t.powerGen += loNum(it.power_plant?.power_segment_generation) || 0;
    if (it.type === "Cooler") t.coolGen += loNum(it.cooler?.coolant_segment_generation) || 0;
    if (it.type === "QuantumDrive") t.qd = it;
    t.powerUse += loNum(it.use?.power) || 0;
    t.coolUse += loNum(it.use?.coolant) || 0;
  }
  const q = t.qd?.quantum || {};
  t.qdSpeed = loNum(q.standard_jump?.drive_speed);
  t.qdSpool = loNum(q.standard_jump?.spool_up_time);
  const cap = loNum(ship?.quantum?.quantum_fuel_capacity), need = loNum(q.quantum_fuel_requirement);
  t.qdRange = cap && need ? cap / need : loNum(ship?.quantum?.quantum_range) ? ship.quantum.quantum_range / 1e9 : null;
  t.hull = loNum(ship?.health);
  t.armor = loNum(ship?.armor?.health);
  // What the changed parts cost, at the cheapest shop UEX knows of.
  for (const [port, u] of Object.entries(changes || {})) {
    const p = LO.index[u];
    if (!p) continue;
    const best = (p.buy || [])[0];
    t.parts.push({ port, part: p, where: best ? best[0] : "", price: best ? best[1] : null });
    if (best) t.cost += best[1];
  }
  return t;
}
const loShort = (n) => (n == null ? "—" : Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : Math.abs(n) >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : fmt(n));
// The key number of a part, for the picker: what you'd compare first.
function loKey(p) {
  const w = p.weapon || {}, d = w.damage || {};
  switch (p.type) {
    case "WeaponGun": { const v = loNum(d.burst) ?? ((loNum(w.damage_per_shot) || 0) * (loNum(w.rpm) || 0)) / 60; return [v, `${fmt(v)} DPS`]; }
    case "Missile": return [loNum(p.missile?.damage_total) || 0, `${fmt(p.missile?.damage_total)} dmg`];
    case "Shield": return [loNum(p.shield?.max_health) || 0, `${fmt(p.shield?.max_health)} HP`];
    case "PowerPlant": return [loNum(p.power_plant?.power_segment_generation) || 0, `${fmt(p.power_plant?.power_segment_generation)} power`];
    case "Cooler": return [loNum(p.cooler?.coolant_segment_generation) || 0, `${fmt(p.cooler?.coolant_segment_generation)} cooling`];
    case "QuantumDrive": { const v = loNum(p.quantum?.standard_jump?.drive_speed) || 0; return [v, `${(v / 1e6).toFixed(1)} Mm/s`]; }
    default: return [0, ""];
  }
}

// ---- Sharing ----------------------------------------------------------------
function loCode() {
  const json = JSON.stringify({ s: LO.ship, n: LO.name || "", c: LO.changes });
  const b = btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return "BLO1." + b;
}
function loDecode(code) {
  const m = /BLO1\.([A-Za-z0-9_-]+)/.exec(String(code || "").trim());
  if (!m) throw new Error("That isn't a Bastion loadout code");
  const b = m[1].replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(b + "===".slice((b.length + 3) % 4)), (c) => c.charCodeAt(0));
  const v = JSON.parse(new TextDecoder().decode(bytes));
  if (!v || typeof v.s !== "string" || typeof v.c !== "object") throw new Error("That loadout code is damaged");
  return v;
}
async function loImport(code) {
  let v;
  try { v = loDecode(code); } catch (e) { toast(e.message, "error"); return false; }
  LO.ship = v.s; LO.changes = {}; LO.name = String(v.n || "").slice(0, 60); LO.savedId = null; LO.compare = ""; LO.picker = null;
  if (!LO.data[v.s]) await loLoadShip(v.s);
  for (const [port, u] of Object.entries(v.c || {})) {
    if (typeof u !== "string") continue;
    if (!LO.index[u]) { try { LO.index[u] = await call("loadout_part", { uuid: u }); } catch { continue; } }
    LO.changes[port] = u;
  }
  LO.dirty = true;
  toast(`Loadout for ${v.s} loaded`, "good");
  loRedraw();
  return true;
}

// ---- Page -------------------------------------------------------------------
function loadoutsPage() {
  loLoadSaved();
  if (!LO.vehicles) { LO.vehicles = []; uexCached("vehicles").then((v) => { LO.vehicles = (v || []).filter((x) => x.is_spaceship !== 0 && x.is_spaceship !== false); loRedraw(); }).catch(() => {}); }
  const sec = (title, no) => el("div", { class: "fab-sec" }, el("span", { class: "ell" }, "// ", el("span", {}, title)), el("span", { class: "faint" }, no));
  const q = LO.query.toLowerCase().trim();
  const owned = (v) => (S.fleet?.owned || []).some((o) => normName(o.name) === normName(v.name_full || v.name));
  const ships = (LO.vehicles || []).filter((v) => !q || (v.name + " " + (v.company_name || "")).toLowerCase().includes(q))
    .sort((a, b) => Number(owned(b)) - Number(owned(a)) || a.name.localeCompare(b.name)).slice(0, 400);
  const savedFor = (name) => (LO.saved || []).filter((s) => s.ship === name).length;
  const list = el("div", { class: "fab-list" }, ships.map((v) => el("button", { class: "fab-row" + (v.name === LO.ship ? " sel" : "") + (owned(v) ? "" : " dim2"), onclick: () => loPick(v.name) },
    // Pictures for your own ships and the one open (not all 300: each is a download).
    owned(v) || v.name === LO.ship ? (() => { const d = loPic(v.name); return el("span", { class: "lo-thumb" }, d ? el("img", { src: d, alt: "", draggable: "false" }) : null); })() : el("span", { class: "lo-thumb none" }),
    el("span", { class: "grow fab-name" }, el("b", { "data-no-tr": "" }, v.name.toUpperCase()),
      el("small", {}, el("span", { "data-no-tr": "" }, v.company_name || ""), owned(v) ? [" · ", el("span", {}, "in your hangar")] : null)),
    savedFor(v.name) ? el("span", { class: "lo-count", title: "Saved loadouts" }, String(savedFor(v.name))) : null)));
  return el("div", { class: "fab lo" },
    head("Loadouts", "Swap a ship's parts and see what it does to damage, shields, power, cooling and quantum"),
    el("div", { class: "fab-grid lo-grid" },
      el("section", { class: "fab-panel" }, sec("SHIPS", "01"),
        el("label", { class: "fab-search" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"),
          el("input", { placeholder: "Search ships", value: LO.query, "aria-label": "Search ships", oninput: (e) => { LO.query = e.target.value; const pos = e.target.selectionStart; render(); const i = document.querySelector(".lo .fab-search input"); i?.focus(); i?.setSelectionRange(pos, pos); } })),
        list,
        el("div", { class: "fab-foot" }, el("button", { class: "link", onclick: loImportDialog }, "Paste a loadout code"), " · ", el("span", {}, "Bright = in your hangar"))),
      el("section", { class: "fab-panel lo-mid" }, loMiddle()),
      el("section", { class: "fab-panel lo-right" }, loRight())),
    el("div", { class: "faint lo-credit" }, LO_CREDIT, " ", el("span", {}, "The numbers are estimates; the game has the final say.")));
}

function loPick(name) {
  if (LO.dirty && LO.ship !== name && !confirm("Leave this loadout without saving it?")) return;
  LO.ship = name; LO.changes = {}; LO.name = ""; LO.savedId = null; LO.dirty = false; LO.compare = ""; LO.picker = null;
  if (!LO.data[name]) loLoadShip(name); else render();
}

function loMiddle() {
  const sec = (title, no) => el("div", { class: "fab-sec" }, el("span", { class: "ell" }, "// ", el("span", {}, title)), el("span", { class: "faint" }, no));
  if (!LO.ship) return [sec("LOADOUT", "02"), el("div", { class: "lo-empty faint" }, "Pick a ship to see its parts.")];
  const ship = loShip();
  if (!ship) return [sec("LOADOUT", "02"), el("div", { class: "lo-empty faint" }, LO.loading ? "Loading the ship from the Star Citizen Wiki…" : LO.err || "")];
  if (LO.picker) return loPicker(ship);
  const saved = (LO.saved || []).filter((s) => s.ship === LO.ship);
  const pickSaved = (id) => {
    if (LO.dirty && !confirm("Leave this loadout without saving it?")) return;
    const s = saved.find((x) => x.id === id);
    LO.changes = s ? { ...(s.changes || {}) } : {}; LO.name = s ? s.name : ""; LO.savedId = s ? s.id : null; LO.dirty = false;
    Object.values(s?.items || {}).forEach((p) => { if (p?.uuid && !LO.index[p.uuid]) LO.index[p.uuid] = p; });
    render();
  };
  const pic = loPic(LO.ship);
  const title = el("div", { class: "lo-title" }, el("b", { "data-no-tr": "" }, ship.name || LO.ship), el("small", { class: "faint", "data-no-tr": "" }, ship.maker || ""));
  const top = el("div", { class: "lo-top" },
    pic ? el("div", { class: "lo-hero" }, el("img", { src: pic, alt: ship.name || LO.ship, draggable: "false" }), title) : title,
    el("div", { class: "lo-row" },
      el("select", { "aria-label": "Loadout", onchange: (e) => pickSaved(e.target.value) },
        el("option", { value: "", selected: !LO.savedId }, "Stock loadout"),
        saved.map((s) => el("option", { value: s.id, selected: s.id === LO.savedId, "data-no-tr": "" }, s.name))),
      el("input", { type: "text", class: "lo-name", maxlength: "60", placeholder: "Name this loadout", value: LO.name, "aria-label": "Loadout name", oninput: (e) => { LO.name = e.target.value; LO.dirty = true; } }),
      el("button", { class: "primary small", onclick: loSave }, LO.savedId ? "Save" : "Save as new"),
      el("button", { class: "small", onclick: loShare, title: "Copy a code friends can paste into Bastion" }, "Share"),
      LO.savedId ? el("button", { class: "small x", "aria-label": "Delete this loadout", title: "Delete this loadout", onclick: loDelete }, "✕") : null),
    Object.keys(LO.changes).length ? el("div", { class: "lo-row" }, el("span", { class: "faint" }, Object.keys(LO.changes).length === 1 ? "1 part changed" : `${Object.keys(LO.changes).length} parts changed`),
      el("button", { class: "link", onclick: () => { LO.changes = {}; LO.dirty = true; render(); } }, "Back to stock")) : null);
  const slots = loWalk(ship.ports || []).filter(({ port }) => LO_SWAP.includes(loKind(port)) && (port.item || loCanSwap(port)));
  const groups = LO_GROUPS.map(([id, label, types]) => {
    const rows = slots.filter(({ port }) => types.includes(loKind(port)));
    if (!rows.length) return null;
    return el("div", { class: "lo-group" }, el("div", { class: "lo-gh" }, el("span", {}, label), el("span", { class: "faint" }, String(rows.length))),
      rows.map(({ port, parent }) => loSlotRow(port, parent)));
  });
  return [sec("LOADOUT", "02"), top, el("div", { class: "lo-slots" }, groups,
    !slots.length ? el("div", { class: "lo-empty faint" }, "The Star Citizen Wiki doesn't list this ship's parts yet.") : null),
    el("div", { class: "fab-foot" }, el("button", { class: "link", onclick: () => loLoadShip(LO.ship, true) }, "Reload from the Wiki"))];
}

function loSlotRow(port, parent) {
  const it = loItemIn(port, LO.changes), changed = !!LO.changes[port.port_id], swap = loCanSwap(port);
  const s = port.sizes || {}, size = s.max != null ? (s.min != null && s.min !== s.max ? `S${s.min}–${s.max}` : `S${s.max}`) : it?.size != null ? `S${it.size}` : "";
  const where = parent && parent.name ? parent.name : port.name;
  return el("div", { class: "lo-slot" + (changed ? " changed" : "") },
    el("span", { class: "lo-size mono" }, size),
    el("span", { class: "lo-part" },
      el("b", { "data-no-tr": "" }, it ? it.name : "Empty"),
      el("small", { class: "faint" }, [it?.maker, it?.grade ? `Grade ${it.grade}` : "", it?.class].filter(Boolean).map((x, i) => [i ? " · " : "", el("span", {}, x)]),
        where ? [" · ", el("span", { "data-no-tr": "" }, where)] : null)),
    el("span", { class: "lo-key mono" }, it ? loKey(it)[1] : ""),
    swap ? el("button", { class: "small", onclick: () => { LO.picker = port.port_id; LO.pickQuery = ""; (port.compatible_types || []).forEach((c) => LO_SWAP.includes(c.type) && loLoadParts(c.type)); render(); } }, "Change") : el("span", { class: "faint lo-fixed", title: "The game doesn't let you change this one" }, "Fixed"));
}

function loPicker(ship) {
  const port = loWalk(ship.ports || []).map((x) => x.port).find((p) => p.port_id === LO.picker);
  if (!port) { LO.picker = null; return loMiddle(); }
  const types = (port.compatible_types || []).map((c) => c.type).filter((t) => LO_SWAP.includes(t));
  const loading = types.some((t) => LO.partsLoading[t] || !LO.parts[t]);
  const cur = loItemIn(port, LO.changes);
  const q = LO.pickQuery.toLowerCase().trim();
  const fits = types.flatMap((t) => LO.parts[t] || []).filter((p) => loFits(port, p) && (!q || `${p.name} ${p.maker || ""}`.toLowerCase().includes(q)));
  const seen = new Set();
  const list = fits.filter((p) => !seen.has(p.uuid) && seen.add(p.uuid)).sort((a, b) => loKey(b)[0] - loKey(a)[0]);
  const curKey = cur ? loKey(cur)[0] : 0;
  const choose = (p) => {
    if (port.item && p.uuid === port.item.uuid) delete LO.changes[port.port_id]; else LO.changes[port.port_id] = p.uuid;
    LO.dirty = true; LO.picker = null; uiSound?.("select"); render();
  };
  const row = (p) => {
    const [k, label] = loKey(p), d = k - curKey, best = (p.buy || [])[0];
    return el("button", { class: "lo-pick" + (cur && p.uuid === cur.uuid ? " on" : ""), onclick: () => choose(p) },
      el("span", { class: "lo-size mono" }, `S${p.size ?? "?"}`),
      el("span", { class: "lo-part" }, el("b", { "data-no-tr": "" }, p.name),
        el("small", { class: "faint" }, [p.maker, p.grade ? `Grade ${p.grade}` : "", p.class].filter(Boolean).map((x, i) => [i ? " · " : "", el("span", {}, x)]))),
      el("span", { class: "lo-key mono" }, label, cur && d ? el("small", { class: d > 0 ? "pos" : "neg" }, ` ${d > 0 ? "+" : "−"}${fmt(Math.abs(p.type === "QuantumDrive" ? d / 1e6 : d))}`) : null),
      el("span", { class: "lo-price mono" }, best ? `${loShort(best[1])} aUEC` : "—"));
  };
  return [
    el("div", { class: "fab-sec" }, el("span", { class: "ell" }, "// CHOOSE A PART"), el("button", { class: "link", onclick: () => { LO.picker = null; render(); } }, "← Back")),
    el("div", { class: "lo-top" },
      el("div", { class: "lo-pick-head" },
        LO.pics[LO.ship] ? el("span", { class: "lo-thumb big" }, el("img", { src: LO.pics[LO.ship], alt: "", draggable: "false" })) : null,
        el("div", { class: "lo-title" }, el("b", { "data-no-tr": "" }, port.name || "Slot"), el("small", { class: "faint" }, el("span", { "data-no-tr": "" }, ship.name || LO.ship), " · ", cur ? ["Now: ", el("span", { "data-no-tr": "" }, cur.name)] : "Empty"))),
      el("label", { class: "fab-search", style: "margin:8px 0 0" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"),
        el("input", { placeholder: "Search parts", value: LO.pickQuery, "aria-label": "Search parts", oninput: (e) => { LO.pickQuery = e.target.value; const pos = e.target.selectionStart; render(); const i = document.querySelector(".lo-mid .fab-search input"); i?.focus(); i?.setSelectionRange(pos, pos); } }))),
    el("div", { class: "lo-slots" },
      port.item ? el("button", { class: "link lo-stock", onclick: () => choose(port.item) }, "Put the stock part back") : null,
      loading ? el("div", { class: "lo-empty faint" }, "Loading parts from the Star Citizen Wiki…") : null,
      !loading && !list.length ? el("div", { class: "lo-empty faint" }, "No other parts fit this slot.") : null,
      list.map(row)),
    el("div", { class: "fab-foot" }, "Best first · prices are the cheapest shop UEX knows of"),
  ];
}

function loRight() {
  const sec = (title, no) => el("div", { class: "fab-sec" }, el("span", { class: "ell" }, "// ", el("span", {}, title)), el("span", { class: "faint" }, no));
  const ship = loShip();
  if (!ship) return [sec("NUMBERS", "03"), el("div", { class: "lo-empty faint" }, "The numbers show here.")];
  const A = loStats(ship, LO.changes);
  const saved = (LO.saved || []).filter((s) => s.ship === LO.ship && s.id !== LO.savedId);
  const B = LO.compare === "stock" ? loStats(ship, {}) : LO.compare ? loStats(ship, saved.find((s) => s.id === LO.compare)?.changes || {}) : null;
  const row = (label, a, b, unit = "", dp = 0, lowerBetter = false) => {
    const show = (v) => (v == null ? "—" : (dp ? v.toLocaleString("en-US", { maximumFractionDigits: dp }) : fmt(v)) + (unit ? " " + unit : ""));
    const d = B && a != null && b != null ? a - b : 0;
    const good = lowerBetter ? d < 0 : d > 0;
    return el("div", { class: "lo-stat" }, el("span", { class: "faint" }, label), el("b", { class: "mono" }, show(a)),
      B ? el("span", { class: "lo-delta mono " + (Math.abs(d) < 1e-9 ? "" : good ? "pos" : "neg") }, Math.abs(d) < 1e-9 ? "=" : `${d > 0 ? "+" : "−"}${dp ? Math.abs(d).toFixed(dp) : fmt(Math.abs(d))}`) : null);
  };
  const meter = (label, use, gen, col) => {
    const pct = gen ? Math.min(100, (use / gen) * 100) : 0, over = gen && use > gen;
    return el("div", { class: "lo-meter" },
      el("div", { class: "lo-stat" }, el("span", { class: "faint" }, label), el("b", { class: "mono" + (over ? " amb" : "") }, `${fmt(use)} / ${fmt(gen)}`)),
      el("div", { class: "lo-bar" }, el("i", { style: `width:${pct}%;background:${over ? "var(--amber)" : col}` })));
  };
  const types = Object.entries(A.types).filter(([, v]) => v > 0);
  return [
    sec("NUMBERS", "03"),
    el("div", { class: "lo-cmp" }, el("span", { class: "faint" }, "Compare with"),
      el("select", { "aria-label": "Compare with", onchange: (e) => { LO.compare = e.target.value; render(); } },
        el("option", { value: "", selected: !LO.compare }, "Nothing"),
        el("option", { value: "stock", selected: LO.compare === "stock" }, "Stock loadout"),
        saved.map((s) => el("option", { value: s.id, selected: LO.compare === s.id, "data-no-tr": "" }, s.name)))),
    el("div", { class: "lo-stats" },
      el("div", { class: "lo-sh" }, "Weapons"),
      row("Burst DPS", A.burst, B?.burst), row("Sustained DPS", A.sustained, B?.sustained), row("Alpha (one volley)", A.alpha, B?.alpha),
      types.length > 1 ? el("div", { class: "lo-types" }, types.map(([k, v]) => el("span", { class: "lo-chip" }, el("span", {}, k[0].toUpperCase() + k.slice(1)), " ", el("b", { class: "mono" }, fmt(v))))) : null,
      el("div", { class: "lo-sh" }, "Missiles"),
      row("Missiles", A.missiles, B?.missiles), row("Missile damage", A.missileDmg, B?.missileDmg),
      el("div", { class: "lo-sh" }, "Shields and hull"),
      row("Shield HP", A.shieldHp, B?.shieldHp), row("Shield regen /s", A.shieldRegen, B?.shieldRegen), row("Regen delay", A.shieldDelay, B?.shieldDelay, "s", 1, true),
      row("Hull HP", A.hull, B?.hull), A.armor ? row("Armor HP", A.armor, B?.armor) : null,
      el("div", { class: "lo-sh" }, "Power and cooling"),
      meter("Power use / made", A.powerUse, A.powerGen, "var(--blue)"),
      meter("Cooling use / made", A.coolUse, A.coolGen, "var(--green)"),
      el("div", { class: "faint lo-note" }, "Use is every part at full draw; in game you share power out yourself."),
      el("div", { class: "lo-sh" }, "Quantum and flight"),
      el("div", { class: "lo-stat" }, el("span", { class: "faint" }, "Quantum drive"), el("b", { "data-no-tr": "" }, A.qd?.name || "—")),
      row("Quantum speed", A.qdSpeed != null ? A.qdSpeed / 1e6 : null, B?.qdSpeed != null ? B.qdSpeed / 1e6 : null, "Mm/s", 1),
      row("Spool time", A.qdSpool, B?.qdSpool, "s", 1, true),
      row("Quantum range", A.qdRange, B?.qdRange, "Gm", 1),
      row("SCM speed", loNum(ship.speed?.scm), loNum(ship.speed?.scm), "m/s"),
      row("Top speed", loNum(ship.speed?.max), loNum(ship.speed?.max), "m/s"),
      ship.agility ? el("div", { class: "lo-stat" }, el("span", { class: "faint" }, "Pitch / yaw / roll"), el("b", { class: "mono" }, `${fmt(ship.agility.pitch)} / ${fmt(ship.agility.yaw)} / ${fmt(ship.agility.roll)} °/s`)) : null,
      A.parts.length ? [el("div", { class: "lo-sh" }, "Parts to buy"),
        A.parts.map((x) => el("div", { class: "lo-buy" }, el("span", { class: "lo-part" }, el("b", { "data-no-tr": "" }, x.part.name), el("small", { class: "faint", "data-no-tr": "" }, x.where || "No shop known")),
          el("b", { class: "mono" }, x.price != null ? `${fmt(x.price)} aUEC` : "—"))),
        el("div", { class: "lo-stat lo-total" }, el("span", {}, "Total"), el("b", { class: "mono" }, `${fmt(A.cost)} aUEC`))] : null),
  ];
}

async function loSave() {
  if (!LO.ship) return;
  const items = {};
  for (const u of Object.values(LO.changes)) if (LO.index[u]) items[u] = LO.index[u];
  try {
    const s = await call("loadout_save", { loadout: { id: LO.savedId || "", ship: LO.ship, name: LO.name || "", changes: LO.changes, items } });
    LO.saved = [s, ...(LO.saved || []).filter((x) => x.id !== s.id)];
    LO.savedId = s.id; LO.name = s.name; LO.dirty = false;
    toast("Loadout saved", "good"); uiSound?.("saved"); render();
  } catch (e) { toast(String(e), "error"); }
}
async function loDelete() {
  if (!LO.savedId || !confirm("Delete this loadout?")) return;
  try { await call("loadout_delete", { id: LO.savedId }); } catch (e) { toast(String(e), "error"); return; }
  LO.saved = (LO.saved || []).filter((x) => x.id !== LO.savedId);
  LO.savedId = null; LO.changes = {}; LO.name = ""; LO.dirty = false; render();
}
function loShare() {
  const code = loCode();
  navigator.clipboard?.writeText(code).then(() => toast("Loadout code copied. Friends paste it into Bastion's Loadouts page", "good")).catch(() => prompt("Copy this loadout code", code));
}
function loImportDialog() {
  const code = prompt("Paste a Bastion loadout code (starts with BLO1.)");
  if (code) loImport(code);
}

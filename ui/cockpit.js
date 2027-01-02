// ---------------------------------------------------------------------------
// Cockpit mode for the touch screen, and its editor in the main window.
//
// A layout is a 16 × 10 grid of tiles, placed anywhere:
//   • action keys send one game action per tap, through CIG's official
//     telemetry (TriggerGameAction). One tap, one request: Bastion never
//     repeats, chains or times them, and never presses keys on the PC;
//   • info tiles and MFD screens only show what Bastion already knows.
// There is a cockpit layout (any ship, or one per ship) and an on-foot one;
// with "switch with your seat" on, the touch screen changes between them when
// the game reports you sat down or got up. That only changes Bastion's screen.
//
// Everything is saved in Bastion's data folder (touch_layouts.json), so it
// comes back when Bastion starts. Loaded before app.js in touch.html and
// index.html; uses app.js helpers (el, S, call, api, render…) when drawing.
// ---------------------------------------------------------------------------
// The grid is always 10 squares high; how many wide follows the touch
// screen's shape, so squares stay square (16 on a 16:10 screen, 36 on a
// 2560×720 bar). Layouts remember how many columns they were made for.
let CK_COLS = 16;
const CK_ROWS = 10, CK_BASE_COLS = 16;
function ckColsFor(w, h) {
  const a = w > 0 && h > 0 ? w / h : 1.6;
  return Math.max(8, Math.min(40, Math.round(CK_ROWS * a)));
}
// The touch screen's size: as the touch window measured it, else the display
// picked in Settings, else 16:10.
function ckScreen(c) {
  if (c.screen && c.screen.w > 0 && c.screen.h > 0) return c.screen;
  const ms = (typeof S !== "undefined" && S.settings?.touch?.monitor_size) || (typeof TV !== "undefined" && TV.cfg?.monitor_size) || "";
  const m = /^(\d+)x(\d+)$/.exec(ms);
  return m ? { w: +m[1], h: +m[2] } : null;
}
// Move tiles laid out for one width onto another: each keeps its height and
// its place across the screen (by its middle); one that would
// overlap goes to the nearest free spot, smaller if it has to.
function ckScaleTiles(tiles, from, to) {
  if (from === to) return tiles;
  const was = CK_COLS;
  CK_COLS = to;
  const out = [];
  for (const t of tiles.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
    // A bit wider on a wider screen (and narrower on a narrower one), so the
    // layout still fills it without stretching anything.
    t.w = Math.max(1, Math.min(to, Math.round(t.w * Math.sqrt(to / from))));
    const want = Math.max(0, Math.min(to - t.w, Math.round(((t.x + t.w / 2) * to) / from - t.w / 2)));
    let at = null;
    for (let d = 0; d <= to && !at; d++) for (const x of [want - d, want + d]) if (!at && ckFits(out, null, x, t.y, t.w, t.h)) at = [x, t.y];
    for (let shrink = 0; !at && shrink < 3; shrink++) {
      if (shrink) { t.w = Math.max(1, t.w - 1); t.h = Math.max(1, t.h - 1); }
      at = ckFree(out, t.w, t.h);
    }
    if (!at) continue; // no room left at all (a much narrower screen)
    t.x = at[0]; t.y = at[1];
    out.push(t);
  }
  CK_COLS = was;
  return out;
}
const ckMake = (make) => ckScaleTiles(make(), CK_BASE_COLS, CK_COLS);
const CK_PAGES = [["ship", "SHIP"], ["qt", "QT"], ["fuel", "FUEL"], ["keys", "KEYS"], ["check", "CHECK"], ["jobs", "JOBS"], ["refine", "REFINE"], ["sess", "SESS"], ["where", "WHERE"], ["timers", "TIMERS"], ["scan", "SCAN"]];
// How big the words on an MFD screen are (the screen's own text; the keys around it stay).
const CK_TEXT = [[1, "Normal"], [1.25, "Large"], [1.5, "Larger"], [1.8, "Largest"], [2.2, "Huge"]];
// Short, wide touch bars (a Xeneon Edge is 2560×720) have small squares, so
// their Normal starts bigger: what Largest used to be.
function ckTextBase(c) {
  const sc = ckScreen(c);
  return sc && sc.w / sc.h >= 2.4 ? 1.65 : 1;
}
const ckSnapText = (v) => CK_TEXT.reduce((a, b) => (Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a))[0];
const CK_STYLES = [["phos", "Phosphor"], ["amber", "Amber CRT"], ["glass", "Glass"], ["vector", "Vector"], ["day", "Daylight"], ["night", "Night red"]];
const CK_TRANSITIONS = [["crt", "Power cycle"], ["slide", "Slide"], ["quick", "Quick fade"], ["off", "Off"]];
const CK_QT_ANIMS = [["streaks", "Star streaks"], ["route", "Route map"], ["minimal", "Minimal"]];
const CK_INFOS = ["now", "qt", "ship", "contract", "wallet", "session", "refinery", "vitals", "kills", "game", "clock", "helmet", "afk"];
const CK_HOLDS = [0, 1, 2, 3, 5, 10];
// Words for the actions a template key is meant for. They only order the
// game's list when you pick an action; nothing is picked for you.
const CK_HINTS = { GEAR: "landing gear", VTOL: "vtol", LIGHTS: "light", DOORS: "door", RAMP: "ramp", "FLIGHT READY": "flight ready power", "EXIT SEAT": "exit seat", MOBIGLAS: "mobiglas", WAVE: "wave", SALUTE: "salute", POINT: "point", FLASHLIGHT: "flashlight", "MINING MODE": "mining mode", "SCAN MODE": "scan", "FLIGHT MODE": "flight mode", COUPLED: "coupled decoupled" };

// ---- Saved file -------------------------------------------------------------
const CK = { data: null, loaded: false, saveT: 0, from: Math.random().toString(36).slice(2), actions: null, actionsErr: "", actionsAt: 0, n: 0 };

function ckId() { return Date.now().toString(36) + (CK.n++).toString(36) + Math.random().toString(36).slice(2, 5); }
function ckKey(label, sub, x, y, w, h) { return { id: ckId(), kind: "act", x, y, w, h, label, sub: sub || "", action: "", hold: 0, hint: CK_HINTS[label] || label.toLowerCase() }; }
function ckInfo(info, x, y, w, h) { return { id: ckId(), kind: "info", x, y, w, h, info }; }
function ckMfd(page, x, y, w, h, style) { return { id: ckId(), kind: "mfd", x, y, w, h, mfd: { page, pages: CK_PAGES.map((p) => p[0]), style: style || "phos", nav: "arrows" } }; }

const CK_TEMPLATES = {
  pilot: ["Pilot", () => [ckInfo("ship", 0, 0, 3, 2), ckInfo("qt", 3, 0, 4, 2), ckMfd("ship", 0, 2, 6, 6), ckMfd("qt", 6, 2, 6, 6),
    ckKey("GEAR", "TOGGLE", 13, 0, 3, 2), ckKey("VTOL", "TOGGLE", 13, 2, 3, 2), ckKey("COUPLED", "ASSIST", 13, 4, 3, 2),
    ckKey("LIGHTS", "", 0, 8, 2, 2), ckKey("DOORS", "", 2, 8, 2, 2), ckKey("RAMP", "", 4, 8, 2, 2), ckKey("FLIGHT READY", "HOLD", 10, 8, 3, 2), ckKey("EXIT SEAT", "", 13, 8, 3, 2)]],
  miner: ["Miner", () => [ckMfd("ship", 0, 0, 8, 7), ckKey("MINING MODE", "", 8, 0, 4, 2), ckKey("SCAN MODE", "", 12, 0, 4, 2), ckKey("FLIGHT MODE", "", 8, 2, 4, 2), ckInfo("refinery", 12, 2, 4, 3),
    ckKey("LIGHTS", "", 0, 8, 2, 2), ckKey("GEAR", "", 2, 8, 2, 2), ckKey("EXIT SEAT", "", 13, 8, 3, 2)]],
  hauler: ["Hauler", () => [ckMfd("qt", 0, 0, 6, 6), ckInfo("contract", 6, 0, 5, 2), ckKey("DOORS", "OPEN ALL", 11, 0, 3, 2), ckKey("RAMP", "", 14, 0, 2, 2),
    ckKey("GEAR", "", 6, 2, 2, 2), ckKey("VTOL", "", 8, 2, 2, 2), ckKey("LIGHTS", "", 10, 2, 2, 2), ckInfo("wallet", 6, 4, 5, 2), ckKey("FLIGHT READY", "HOLD", 10, 8, 3, 2), ckKey("EXIT SEAT", "", 13, 8, 3, 2)]],
  foot: ["On foot", () => [ckInfo("helmet", 0, 0, 3, 2), ckInfo("vitals", 3, 0, 4, 2), ckInfo("now", 10, 0, 6, 2), ckMfd("where", 5, 3, 6, 5),
    ckKey("MOBIGLAS", "OPEN", 0, 3, 4, 3), ckKey("WAVE", "EMOTE", 0, 8, 2, 2), ckKey("SALUTE", "EMOTE", 2, 8, 2, 2), ckKey("POINT", "EMOTE", 4, 8, 2, 2), ckKey("FLASHLIGHT", "TOGGLE", 13, 8, 3, 2)]],
};

// The whole file, with anything missing filled in.
function ckFile() {
  if (!CK.data || typeof CK.data !== "object") CK.data = {};
  const d = CK.data;
  d.v = 1;
  d.mode = "cockpit"; // (older versions also had dashboard tabs)
  const c = (d.cockpit = d.cockpit && typeof d.cockpit === "object" ? d.cockpit : {});
  if (c.auto === undefined) c.auto = true;
  // Reduce motion used to be one of the dashboard's options: bring it along.
  if (c.still === undefined) c.still = !!d.dash?.screens?.[d.dash.last]?.motion;
  if (!CK_TRANSITIONS.some((t) => t[0] === c.transition)) c.transition = "crt";
  if (!CK_QT_ANIMS.some((t) => t[0] === c.qtAnim)) c.qtAnim = "streaks";
  c.layouts = c.layouts && typeof c.layouts === "object" ? c.layouts : {};
  // Tidy at the width they were made for, then fit them to this screen.
  c.cols = Math.max(8, Math.min(40, Math.round(+c.cols || CK_BASE_COLS)));
  CK_COLS = c.cols;
  for (const L of Object.values(c.layouts)) { if (!Array.isArray(L.tiles)) L.tiles = []; L.tiles = L.tiles.filter(ckTileOk); }
  const scr = ckScreen(c), want = scr ? ckColsFor(scr.w, scr.h) : c.cols;
  if (want !== c.cols) {
    for (const L of Object.values(c.layouts)) L.tiles = ckScaleTiles(L.tiles, c.cols, want);
    c.cols = want;
    CK.refit = true; // saved by whoever loaded it
  }
  CK_COLS = c.cols;
  // Text sizes from before the bigger scale (1, 1.2, 1.4, 1.65): on a wide
  // bar the old Largest is the new Normal; elsewhere each moves up one notch.
  const base = ckTextBase(c);
  for (const L of Object.values(c.layouts)) for (const t of L.tiles) if (t.kind === "mfd") {
    if (t.mfd.tv !== 2) { t.mfd.text = base > 1 ? 1 : ckSnapText(t.mfd.text === 1 ? 1 : t.mfd.text + 0.1); t.mfd.tv = 2; CK.refit = true; }
    t.mfd.text = ckSnapText(t.mfd.text);
  }
  if (!c.layouts.ship) c.layouts.ship = { name: "Cockpit · any ship", tiles: ckMake(CK_TEMPLATES.pilot[1]) };
  if (!c.layouts.foot) c.layouts.foot = { name: "On foot", tiles: ckMake(CK_TEMPLATES.foot[1]) };
  if (!c.layouts[c.current]) c.current = "ship";
  return d;
}
function ckTileOk(t) {
  if (!t || typeof t !== "object" || !["act", "info", "mfd"].includes(t.kind)) return false;
  t.id = t.id || ckId();
  t.w = Math.max(1, Math.min(CK_COLS, Math.round(+t.w || 2))); t.h = Math.max(1, Math.min(CK_ROWS, Math.round(+t.h || 2)));
  t.x = Math.max(0, Math.min(CK_COLS - t.w, Math.round(+t.x || 0))); t.y = Math.max(0, Math.min(CK_ROWS - t.h, Math.round(+t.y || 0)));
  if (t.kind === "act") { t.label = String(t.label || "KEY").slice(0, 24); t.action = String(t.action || ""); t.hold = Math.max(0, Math.min(10, +t.hold || 0)); }
  if (t.kind === "info" && !CK_INFOS.includes(t.info)) t.info = "now";
  // Text size of a key or info tile (an MFD has its own, for its screen).
  if (t.kind !== "mfd") { t.text = ckSnapText(+t.text > 0 ? +t.text : 1); if (t.text === 1) delete t.text; }
  if (t.kind === "mfd") {
    const m = (t.mfd = t.mfd && typeof t.mfd === "object" ? t.mfd : {});
    m.pages = Array.isArray(m.pages) ? m.pages.filter((p) => CK_PAGES.some((x) => x[0] === p)) : CK_PAGES.map((p) => p[0]);
    if (!m.pages.length) m.pages = CK_PAGES.map((p) => p[0]);
    // Every page in the order you put them, including the ones that are off.
    m.order = Array.isArray(m.order) ? [...new Set(m.order)].filter((p) => CK_PAGES.some((x) => x[0] === p)) : [];
    for (const [p] of CK_PAGES) if (!m.order.includes(p)) m.order.push(p);
    // The SCAN page (RS scanning) came later: add it once to MFDs made before it.
    if (!m.scanAdded) { if (!m.pages.includes("scan")) m.pages.push("scan"); m.scanAdded = true; }
    m.pages = m.order.filter((p) => m.pages.includes(p));
    if (!m.pages.includes(m.page)) m.page = m.pages[0];
    if (!CK_STYLES.some((s) => s[0] === m.style)) m.style = "phos";
    if (!["arrows", "bezel"].includes(m.nav)) m.nav = "arrows";
    m.text = +m.text > 0 ? +m.text : 1;
  }
  return true;
}

// The touch window tells the layouts how big its screen is (so the editor in
// Bastion matches it), and fits them to it. Only full-screen sizes count.
function ckMeasure() {
  if (typeof TOUCH === "undefined" || !TOUCH || !CK.loaded) return;
  const w = innerWidth, h = innerHeight;
  if (w < 300 || h < 200 || (screen.width && Math.abs(w - screen.width) > 40)) return;
  const c = ckFile().cockpit, old = c.screen;
  if (old && Math.abs(old.w / old.h - w / h) < 0.02) return;
  c.screen = { w, h };
  ckFile();
  CK.refit = false;
  ckSave();
}

// Pieces joined with " · ", each translated on its own.
const tmJoinSafe = (...parts) => parts.filter(Boolean).flatMap((p, i) => (i ? [" · ", el("span", {}, p)] : [el("span", {}, p)]));

// Load once per window.
function ckLoad() {
  if (CK.loading) return CK.loading;
  CK.loading = call("touch_layouts").then((v) => {
    CK.data = v && typeof v === "object" ? v : {};
    ckFile();
    CK.loaded = true;
    ckMeasure();
    if (CK.refit) { CK.refit = false; ckSave(); }
    render();
  }).catch(() => { CK.data = CK.data || {}; ckFile(); CK.loaded = true; render(); });
  api.listen?.("touch-layouts", (e) => {
    if (e?.payload?.from === CK.from) return;
    call("touch_layouts").then((v) => { if (v && typeof v === "object") { CK.data = v; ckFile(); CKV.dirty = true; render(); } }).catch(() => {});
  });
  return CK.loading;
}

// Every change saves by itself, a moment later.
function ckSave(now) {
  clearTimeout(CK.saveT);
  const go = () => call("save_touch_layouts", { layouts: CK.data }).then(() => api.emit?.("touch-layouts", { from: CK.from })).catch((e) => toast("Couldn't save the touch screen layout: " + e, "error"));
  if (now) go(); else CK.saveT = setTimeout(go, 400);
}

// The game's own list of actions a device may trigger (it leaves combat out).
function ckActions(force) {
  if (CK.actionsBusy) return CK.actionsBusy;
  if (CK.actions && !force && Date.now() - CK.actionsAt < 5 * 60e3) return Promise.resolve(CK.actions);
  CK.actionsBusy = call("game_actions").then((v) => { CK.actions = (v?.actions || []).slice().sort((a, b) => (a.category || "").localeCompare(b.category || "") || a.name.localeCompare(b.name)); CK.actionsErr = ""; CK.actionsAt = Date.now(); return CK.actions; })
    .catch((e) => { CK.actionsErr = String(e); return CK.actions || []; })
    .finally(() => { CK.actionsBusy = null; render(); });
  return CK.actionsBusy;
}
// "v_toggle_landing_system" → "TOGGLE LANDING SYSTEM"
function ckActionLabel(name) {
  return String(name || "").replace(/^(v|pc|ui|player|spaceship)_/i, "").replace(/[_.]+/g, " ").trim().toUpperCase().slice(0, 24) || "KEY";
}
function ckActionInfo(name) { return (CK.actions || []).find((a) => a.name === name) || null; }
// The game's list, with the actions that match a key's words first.
function ckActionsFor(t, q) {
  const words = String(q || t?.hint || "").toLowerCase().split(/\s+/).filter(Boolean);
  const score = (a) => { const n = (a.name + " " + (a.category || "")).toLowerCase().replace(/_/g, " "); return words.reduce((s, w) => s + (n.includes(w) ? 1 : 0), 0); };
  const list = (CK.actions || []).map((a) => [a, score(a)]);
  return (q ? list.filter((x) => x[1] > 0) : list).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
}

// ---- Placing tiles ----------------------------------------------------------
function ckFits(tiles, id, x, y, w, h) {
  if (x < 0 || y < 0 || x + w > CK_COLS || y + h > CK_ROWS) return false;
  return !tiles.some((o) => o.id !== id && x < o.x + o.w && o.x < x + w && y < o.y + o.h && o.y < y + h);
}
function ckPlace(tiles, t, x, y, w, h) {
  w = w || t.w; h = h || t.h;
  if (!ckFits(tiles, t.id, x, y, w, h)) return false;
  Object.assign(t, { x, y, w, h });
  return true;
}
function ckFree(tiles, w, h) {
  for (let y = 0; y <= CK_ROWS - h; y++) for (let x = 0; x <= CK_COLS - w; x++) if (ckFits(tiles, null, x, y, w, h)) return [x, y];
  return null;
}
function ckAdd(L, t) {
  const at = ckFree(L.tiles, t.w, t.h) || ckFree(L.tiles, 2, 2) || ckFree(L.tiles, 1, 1);
  if (!at) return null;
  if (!ckFits(L.tiles, null, at[0], at[1], t.w, t.h)) { t.w = t.w > 2 ? 2 : 1; t.h = t.h > 2 ? 2 : 1; }
  t.x = at[0]; t.y = at[1];
  L.tiles.push(t);
  return t;
}
// Pack the tiles neatly: biggest first, left to right, top to bottom.
function ckTidy(L) {
  const out = [];
  [...L.tiles].sort((a, b) => b.w * b.h - a.w * a.h).forEach((t) => { const at = ckFree(out, t.w, t.h); if (at) { t.x = at[0]; t.y = at[1]; } out.push(t); });
  L.tiles = out;
}
const ckClone = (o) => JSON.parse(JSON.stringify(o));

// ---- What tiles show ---------------------------------------------------------
function ckSnap() { return S.state?.snapshot || {}; }
function ckSeated() { return ckSnap().locomotion === "Seated"; }
function ckLayoutName(key, L) {
  if (key === "foot") return "On foot";
  if (key === "ship") return "Cockpit · any ship";
  return L?.name || key.replace(/^ship:/, "");
}
function ckInfoName(id) { return id === "helmet" ? "Helmet" : id === "afk" ? "AFK" : (typeof TV_PANELS !== "undefined" && TV_PANELS[id] ? TV_PANELS[id][0] : id); }
function ckInfoData(id) {
  if (id === "helmet") {
    const h = S.helmet || S.state?.helmet;
    const at = h?.at;
    return { lab: "HELMET", big: at === "head" ? "On" : at === "hip" ? "On your hip" : at === "off" ? "None on" : "Not known yet", tone: at === "head" ? "good" : at ? "warn" : "", sub: "From Game.log" };
  }
  if (id === "afk") {
    // The AFK warning's own count (Settings › AFK & helmet): minutes since your
    // last key or mouse input while Star Citizen was in front.
    const a = S.afk || S.state?.afk_now, on = S.state?.afk?.on;
    if (!on) return { lab: "AFK", big: "Off", sub: "Turn on the AFK warning in Bastion's Settings" };
    if (!a || a.state === "off") return { lab: "AFK", big: "Waiting", sub: "Counts while Star Citizen runs" };
    const m = a.minutes || 0, away = a.front === false;
    if (a.state === "last") return { lab: "AFK", big: `AFK? ${m} min`, tone: "bad", sub: "Last warning: the AFK kick is close" };
    if (a.state === "warn") return { lab: "AFK", big: `AFK? ${m} min`, tone: "warn", sub: away ? "Alt-tabbed: go back to the game" : "Touch a key or the mouse" };
    return { lab: "AFK", big: "Active", tone: "good", sub: away ? (m ? `Alt-tabbed, ${m} min` : "Alt-tabbed") : m ? `${m} min since input` : "Input just now" };
  }
  try { return (typeof TV_PANELS !== "undefined" && TV_PANELS[id] ? TV_PANELS[id][1]() : null) || { lab: id.toUpperCase(), big: "—" }; } catch { return { lab: id.toUpperCase(), big: "—" }; }
}

// Quantum travel: % done from the distance at the start of the jump.
const CKQ = { start: null, dest: null };
function ckQt() {
  const s = ckSnap(), q = s.ship?.quantum || {};
  const traveling = q.state === "Traveling" || (q.eta_s > 0 && q.left_m > 0);
  if (traveling) {
    if (CKQ.start == null || CKQ.dest !== q.destination || q.left_m > CKQ.start) { CKQ.start = q.left_m || null; CKQ.dest = q.destination; }
  } else { CKQ.start = null; }
  const pct = traveling && CKQ.start ? Math.max(0, Math.min(100, Math.round((1 - (q.left_m || 0) / CKQ.start) * 100))) : null;
  return { traveling, pct, eta: q.eta_s, left: q.left_m, dest: q.destination || s.qt_destination || "", state: q.state || "", spool: q.spool, fuel: pct01(s.ship?.quantum_fuel) };
}

// MFD pages. Each returns { el, paint }: paint updates it in place, so the
// QT animations keep running while the numbers change.
function ckRows(rows) {
  return rows.filter(Boolean).map(([l, v, tone, bar, col]) => [
    el("div", { class: "ckm-r" + (tone ? " " + tone : "") }, el("span", {}, l), el("span", {}, v ?? "—")),
    bar != null ? el("div", { class: "ckm-bar" }, el("i", { style: `width:${Math.max(0, Math.min(100, bar))}%;${col ? "background:" + col : ""}` })) : null,
  ]);
}
const ckLvl = (v) => (v == null ? "" : v >= 70 ? "" : v >= 40 ? "amb" : "red");
function ckPageStatic(head, tag, body) {
  const h1 = el("span"), h2 = el("span"), box = el("div", { class: "ckm-body" });
  const root = el("div", { class: "ckm-page" }, el("div", { class: "ckm-hd" }, h1, h2), box);
  return { el: root, paint: () => { const [a, b] = head(); h1.textContent = a; h2.textContent = b || tag || ""; setKids(box, body()); } };
}
function ckMfdPage(t) {
  const m = t.mfd, s = () => ckSnap();
  switch (m.page) {
    case "ship": return ckPageStatic(() => ["SHIP · " + (s().vehicle ? smT("ship", s().vehicle) : "NOT IN A SHIP").toUpperCase(), s().ship?.mode || ""], "", () => {
      const sh = s().ship || {};
      if (!s().ship) return el("div", { class: "ckm-note" }, s().vehicle ? "Shields and hull need the game's telemetry" : "Sit in a ship to see it here");
      const faces = (sh.faces || []).map((f) => pct01(f));
      return [
        faces.length ? el("div", { class: "ckm-faces" }, faces.map((f) => el("b", { class: ckLvl(f) }, f ?? "—"))) : el("div", { class: "ckm-big" }, sh.shields != null ? pct01(sh.shields) + "%" : "—"),
        el("div", { class: "ckm-sub" }, faces.length ? "SHIELD FACES %" : "SHIELDS"),
        ckRows([["HULL", pct01(sh.hull) != null ? pct01(sh.hull) + "%" : null, ckLvl(pct01(sh.hull)), pct01(sh.hull)], ["H₂ FUEL", pct01(sh.hydrogen) != null ? pct01(sh.hydrogen) + "%" : null, ckLvl(pct01(sh.hydrogen)), pct01(sh.hydrogen), "var(--m-warn)"],
          ["QT FUEL", pct01(sh.quantum_fuel) != null ? pct01(sh.quantum_fuel) + "%" : null, ckLvl(pct01(sh.quantum_fuel)), pct01(sh.quantum_fuel), "var(--m-acc)"]]),
        el("div", { class: "ckm-ft" }, el("span", {}, sh.landed ? "LANDED" : "SPEED"), el("b", {}, sh.speed != null ? fmt(sh.speed) + " m/s" : "—")),
      ];
    });
    case "qt": return ckQtPage(t);
    case "fuel": return ckPageStatic(() => ["FUEL", ""], "", () => {
      const sh = s().ship || {};
      const dial = (label, v) => { const p = v ?? 0; return el("div", { class: "ckm-dial" }, ckSvg(`<path d="M15 75 A55 55 0 0 1 125 75" fill="none" stroke="var(--m-track)" stroke-width="10"/><path d="M15 75 A55 55 0 0 1 125 75" fill="none" stroke="${p >= 40 ? "var(--m-good)" : p >= 20 ? "var(--m-warn)" : "var(--m-bad)"}" stroke-width="10" pathLength="100" stroke-dasharray="${p} 100"/>`, "0 0 140 85"), el("b", {}, v != null ? v + "%" : "—"), el("span", {}, label)); };
      return s().ship ? [el("div", { class: "ckm-dials" }, dial("H₂", pct01(sh.hydrogen)), dial("QUANTUM", pct01(sh.quantum_fuel))), el("div", { class: "ckm-sub" }, "LOW BELOW 20%")]
        : el("div", { class: "ckm-note" }, "Fuel shows while you're in a ship (needs the game's telemetry)");
    });
    case "keys": return ckPageStatic(() => ["KEYS · " + (ckSeated() ? "IN A SEAT" : "ON FOOT"), "YOURS"], "", () => {
      if (typeof kbRows !== "function") return null;
      if (!S.kb?.data && !S.kb?.loading && S.kb) { S.kb.loading = true; call("keybinds").then((d) => { S.kb.data = d; }).catch(() => {}).finally(() => { S.kb.loading = false; render(); }); }
      if (!S.kb?.data) return el("div", { class: "ckm-note" }, "Reading your keybindings…");
      const mode = ckSeated() ? "Flight" : "On foot";
      const keyTxt = (k) => (Array.isArray(k) ? k.map((x) => (Array.isArray(x) ? x.join("+") : x)).join(" / ") : String(k || ""));
      const rows = kbRows().filter((r) => r.mode === mode && !r.unbound && r.keys && keyTxt(r.keys)).sort((a, b) => (a.top || 99) - (b.top || 99)).slice(0, 9);
      return rows.length ? rows.map((r) => el("div", { class: "ckm-r" }, el("span", { class: "ckm-kc" }, keyTxt(r.keys).toUpperCase().slice(0, 14)), el("span", { class: "ckm-kl" }, r.label.toUpperCase())))
        : el("div", { class: "ckm-note" }, "No keys found for this mode");
    });
    case "check": return ckPageStatic(() => { const c = ckChecks(t); return ["PRE-FLIGHT", `${c.filter((x) => x.on).length} / ${c.length}`]; }, "", () => {
      const c = ckChecks(t), left = c.filter((x) => !x.on).length;
      return [c.map((x) => el("button", { class: "ckm-ck", onclick: x.src === "YOU" ? (e) => { e.stopPropagation(); t._checks = t._checks || {}; t._checks[x.id] = !x.on; CKV.repaint(); } : null },
        el("span", { class: "ckm-box" + (x.on ? " on" : "") }, "✓"), x.label, el("small", {}, x.src))),
        el("div", { class: "ckm-ft" }, el("span", { class: left ? "amb" : "" }, left ? `${left} LEFT TO CHECK` : "READY TO FLY"))];
    });
    case "jobs": return ckPageStatic(() => ["CONTRACT", ""], "", () => {
      const c = s().contract;
      if (!c) return el("div", { class: "ckm-note" }, "No contract tracked. Track one in the game's contract manager");
      return [el("div", { class: "ckm-title" }, c.title), c.giver ? el("div", { class: "ckm-sub" }, c.giver.toUpperCase()) : null,
        ckRows([c.objective ? [c.objective.toUpperCase().slice(0, 40), c.total ? `${c.done || 0}/${c.total}` : ""] : null,
          c.total ? ["PROGRESS", Math.round(((c.done || 0) / c.total) * 100) + "%", "", ((c.done || 0) / c.total) * 100] : null,
          c.ends_at ? ["ENDS IN", tvClock((c.ends_at - Date.now()) / 1000), (c.ends_at - Date.now()) < 3600e3 ? "amb" : ""] : null])];
    });
    case "refine": return ckPageStatic(() => { const r = ckRefine(); return ["REFINERY", r.ready ? `${r.ready} READY` : ""]; }, "", () => {
      const r = ckRefine();
      if (!r.jobs.length) return el("div", { class: "ckm-note" }, "No refinery jobs. Track them in Refinery");
      return ckRows(r.jobs.slice(0, 4).map((j) => [`${(j.terminal || "JOB").toUpperCase().slice(0, 18)}`, j.left > 0 ? fmtDur(j.left / 60) : "READY", j.left > 0 ? "" : "", j.pct, j.left > 0 ? "var(--m-acc)" : null]));
    });
    case "sess": return ckPageStatic(() => { const x = tvSession(); return [x.live ? "THIS SESSION" : "LAST SESSION", x.mins != null ? fmtDur(x.mins) : ""]; }, "", () => {
      const x = tvSession(), net = S.state?.session_net;
      return [el("div", { class: "ckm-big" }, net != null ? signed(net) : "—"), el("div", { class: "ckm-sub" }, "aUEC · ONLY ON YOUR SCREEN"),
        ckRows([["KILLS", String(x.kills)], ["DEATHS", String(x.deaths), x.deaths ? "amb" : ""], ["PLAYING FOR", x.mins != null ? fmtDur(x.mins) : null]])];
    });
    case "where": return ckPageStatic(() => ["LOCATION", smT("location", (ckSnap().location || [])[0]?.toUpperCase() || "")], "", () => {
      const sn = s(), loc = sn.location || [];
      const h = (S.helmet || S.state?.helmet)?.at;
      return [el("div", { class: "ckm-title", ...(loc.length ? smA("location") : {}) }, loc.length ? loc[loc.length - 1].toUpperCase() : "NOT KNOWN YET"), loc.length > 1 ? el("div", { class: "ckm-sub", ...smA("location") }, loc.slice(1, -1).join(" › ").toUpperCase()) : null,
        ckRows([["ARMISTICE ZONE", sn.armistice === true ? "YES" : sn.armistice === false ? "NO" : null, sn.armistice === false ? "amb" : ""], sn.jurisdiction ? ["JURISDICTION", smT("location", sn.jurisdiction).toUpperCase()] : null,
          sn.crime_stat ? ["CRIMESTAT", String(sn.crime_stat), "red"] : null, ["HELMET", h === "head" ? "ON" : h === "hip" ? "ON HIP" : h === "off" ? "NONE" : null, h && h !== "head" ? "amb" : ""]]),
        el("div", { class: "ckm-ft" }, el("span", {}, "ONLY ON YOUR SCREEN"))];
    });
    case "timers": return ckPageStatic(() => ["TIMERS", new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })], "", () => {
      const r = ckRefine(), q = ckQt(), c = s().contract;
      const next = r.jobs.find((j) => j.left > 0);
      // Your own timers first (Pilot › Timers & Calculator), then the game's.
      const mine = (typeof tmSorted === "function" ? tmSorted() : []).slice(0, 4).map((t) => [t.name.toUpperCase(), tmDone(t) ? "DONE" : (tmPaused(t) ? "⏸ " : "") + tmClock(tmLeft(t)), tmDone(t) ? "amb" : ""]);
      const rows = [...mine, next ? ["REFINERY", tvClock(next.left)] : null, c?.ends_at ? ["CONTRACT ENDS", tvClock((c.ends_at - Date.now()) / 1000), (c.ends_at - Date.now()) < 3600e3 ? "amb" : ""] : null,
        q.traveling && q.eta ? ["QT ARRIVAL", tvClock(q.eta), "cy"] : null];
      return rows.some(Boolean) ? ckRows(rows) : el("div", { class: "ckm-note" }, "No timers running");
    });
    case "scan": return ckPageStatic(() => { const sn = s(); return ["SCAN", sn.doing === "Scanning" ? `${sn.ship?.mode || ""} · SCANNING`.replace(/^ · /, "") : ""]; }, "", () => {
      const ev = typeof RS !== "undefined" ? RS.last : null;
      if (!ev) return el("div", { class: "ckm-note" }, "RS scan results show here. Set up the scan window in Bastion: Settings › Mining");
      if (ev.show && ev.show.touch === false) return el("div", { class: "ckm-note" }, "Turn on Show the result on the touch screen in Bastion: Settings › Mining");
      const b = ev.result?.best, n = (v) => Number(v || 0).toLocaleString("en-US");
      CK.scans = CK.scans || [];
      if (CK.scans[0] !== ev) CK.scans = [ev, ...CK.scans.filter((x) => x !== ev)].slice(0, 5);
      return [el("div", { class: "ckm-sub" }, "SIGNATURE"), el("div", { class: "ckm-big" }, n(ev.value)),
        el("div", { class: "ckm-sub" }, "MATCH"), el("div", { class: "ckm-title" }, b ? `${b.short.toUpperCase()} ×${b.rocks}${b.exact ? "" : "?"}` : "NO MATCH"),
        b ? el("div", { class: "ckm-sub" }, `${n(b.each)} EACH · ${b.exact ? "EXACT" : "OFF BY " + n(Math.abs(b.off))}`) : null,
        CK.scans.length > 1 ? ckRows(CK.scans.slice(1, 4).map((x) => [n(x.value), x.result?.best ? `${x.result.best.short.toUpperCase()} ×${x.result.best.rocks}` : "—"])) : null];
    });
  }
  return ckPageStatic(() => ["", ""], "", () => null);
}
function ckChecks(t) {
  const sh = ckSnap().ship || {}, h = (S.helmet || S.state?.helmet)?.at, c = t._checks || {};
  return [{ id: "helmet", label: "HELMET ON", src: "GAME", on: h === "head" }, { id: "fuel", label: "FUEL OVER 50%", src: "GAME", on: (sh.hydrogen ?? 0) > 0.5 },
    ...[["doors", "DOORS CLOSED"], ["ramp", "RAMP UP"], ["cargo", "CARGO SECURED"], ["route", "ROUTE SET"], ["crew", "CREW ABOARD"]].map(([id, label]) => ({ id, label, src: "YOU", on: !!c[id] }))];
}
function ckRefine() {
  const now = Date.now() / 1000;
  const jobs = (S.refJobs || []).map((j) => { const end = j.started_at + j.minutes * 60; return { ...j, left: end - now, pct: Math.max(0, Math.min(100, ((now - j.started_at) / (j.minutes * 60)) * 100)) }; })
    .filter((j) => j.left > -3600).sort((a, b) => a.left - b.left);
  return { jobs, ready: jobs.filter((j) => j.left <= 0).length };
}
function ckSvg(inner, vb) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  n.setAttribute("viewBox", vb); n.setAttribute("aria-hidden", "true"); n.innerHTML = inner;
  return n;
}

// The QT page: three animations to choose from; they run only while the game
// reports quantum travel, and not at all with reduce motion on.
function ckQtPage(t) {
  const anim = ckFile().cockpit.qtAnim, still = ckStill();
  const hd2 = el("span"), big = el("div", { class: "ckm-big ckm-qtbig" }), sub = el("div", { class: "ckm-sub" }), ft1 = el("span"), ft2 = el("b"), pctBig = el("b"), stage = el("div", { class: "ckq-stage" });
  const fill = el("i"), bar = el("div", { class: "ckq-mbar" }, fill);
  let shipEl = null, routeLine = null, routeArc = null;
  if (anim === "streaks") {
    if (!still) for (let i = 0; i < 12; i++) { const r = (k) => { const x = Math.sin((i + 1) * 99.13 + k) * 43758.5453; return x - Math.floor(x); }; stage.append(el("i", { class: "ckq-streak", style: `top:${6 + r(1) * 70}%;width:${30 + r(2) * 90}px;animation-duration:${(0.7 + r(3) * 0.7).toFixed(2)}s;animation-delay:-${(r(4) * 1.2).toFixed(2)}s;opacity:${(0.4 + r(5) * 0.6).toFixed(2)}` })); }
    const svg = ckSvg('<line x1="12" y1="84" x2="388" y2="84" stroke="var(--m-track)" stroke-width="2" stroke-dasharray="6 6" class="ckq-flow"/><line class="ckq-done" x1="12" y1="84" x2="12" y2="84" stroke="var(--m-acc)" stroke-width="3"/>', "0 0 400 100");
    svg.setAttribute("preserveAspectRatio", "none"); svg.classList.add("ckq-svg");
    routeLine = svg.querySelector(".ckq-done");
    stage.append(svg);
    stage.classList.add("streaks");
  } else if (anim === "route") {
    const svg = ckSvg('<circle cx="50" cy="160" r="26" fill="var(--m-track)" stroke="var(--m-dim)" stroke-width="1.5"/><ellipse cx="50" cy="160" rx="44" ry="12" fill="none" stroke="var(--m-track)"/><circle cx="350" cy="60" r="34" fill="var(--m-track)" stroke="var(--m-dim)" stroke-width="1.5"/><circle cx="350" cy="60" r="10" fill="none" stroke="var(--m-good)" stroke-width="2" class="ckq-pulse"/><circle cx="350" cy="60" r="5" fill="var(--m-good)"/><path d="M50 160 Q200 40 350 60" fill="none" stroke="var(--m-track)" stroke-width="2" stroke-dasharray="6 4" class="ckq-flow"/><path class="ckq-arc" d="M50 160 Q200 40 350 60" fill="none" stroke="var(--m-acc)" stroke-width="3" pathLength="100" stroke-dasharray="0 100"/><g class="ckq-ship"><path d="M-9 -6 L10 0 L-9 6 L-5 0 Z" fill="var(--m-fg)"/></g>', "0 0 400 220");
    svg.classList.add("ckq-svg");
    routeArc = svg.querySelector(".ckq-arc"); shipEl = svg.querySelector(".ckq-ship");
    stage.append(svg, el("div", { class: "ckq-pct" }, pctBig, el("span", {}, "DONE")));
    stage.classList.add("route");
  } else {
    stage.append(bar);
    stage.classList.add("minimal");
  }
  const idle = el("div", { class: "ckm-note" });
  const root = el("div", { class: "ckm-page ckq ckq-" + anim + (still ? " still" : "") }, el("div", { class: "ckm-hd" }, el("span", {}, "QUANTUM"), hd2), big, sub, stage, idle, el("div", { class: "ckm-ft" }, ft1, ft2));
  return {
    el: root,
    paint: () => {
      const q = ckQt();
      root.classList.toggle("moving", q.traveling);
      hd2.textContent = q.traveling ? "TRAVELING" : (q.state || "IDLE").toUpperCase();
      big.textContent = q.traveling && q.eta != null ? tvClock(q.eta) : q.state === "Aligning" || q.spool ? (q.spool != null ? Math.round(q.spool * 100) + "%" : "—") : "—";
      sub.textContent = q.dest ? (q.traveling ? "TO " : "ROUTE · ") + smT("quantum", q.dest).toUpperCase() : q.traveling ? "" : "NO ROUTE SET";
      idle.textContent = q.traveling ? "" : ckSnap().ship ? "Set a route and jump: the animation plays while you travel" : "Shows while you're in a ship (needs the game's telemetry)";
      stage.style.display = q.traveling ? "" : "none";
      ft1.textContent = q.left != null && q.traveling ? tvDist(q.left) + " LEFT" : q.fuel != null ? "QT FUEL" : "";
      ft2.textContent = q.traveling ? (q.pct != null ? q.pct + "%" : "") : q.fuel != null ? q.fuel + "%" : "";
      const p = (q.pct ?? 0) / 100;
      if (routeLine) routeLine.setAttribute("x2", String(12 + 376 * p));
      if (routeArc) routeArc.setAttribute("stroke-dasharray", `${q.pct ?? 0} 100`);
      if (shipEl) {
        const x = (1 - p) * (1 - p) * 50 + 2 * (1 - p) * p * 200 + p * p * 350, y = (1 - p) * (1 - p) * 160 + 2 * (1 - p) * p * 40 + p * p * 60;
        const dx = 2 * (1 - p) * 150 + 2 * p * 150, dy = 2 * (1 - p) * -120 + 2 * p * 20;
        shipEl.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(Math.atan2(dy, dx) * 180 / Math.PI).toFixed(1)})`);
      }
      pctBig.textContent = q.pct != null ? q.pct + "%" : "";
      fill.style.width = (q.pct ?? 0) + "%";
    },
  };
}
function ckStill() {
  try { if (matchMedia("(prefers-reduced-motion: reduce)").matches) return true; } catch {}
  return !!CK.data?.cockpit?.still;
}

// ---- Tiles --------------------------------------------------------------------
// Each tile is built once and painted in place; a tile is rebuilt only when
// what it is changes (its kind, size, page, style…).
function ckTileSig(t, extra) {
  return JSON.stringify([t.kind, t.w, t.h, t.label, t.sub, t.action, t.hold, t.info, t.text, t.mfd && [t.mfd.page, t.mfd.style, t.mfd.nav, t.mfd.pages, t.mfd.text], t.kind === "mfd" && t.mfd.page === "qt" ? [ckFile().cockpit.qtAnim, ckStill()] : null, extra]);
}
function ckBuildTile(t, opts) {
  const o = opts || {};
  if (t.kind === "act") {
    const info = ckActionInfo(t.action);
    const sub = el("small", {}, t.action ? (t.hold ? `HOLD ${t.hold}s` : t.sub || "") : "TAP TO SET UP");
    const n = el("button", { class: "ckt ckt-act" + (t.action ? "" : " unset") + (t.label === "EXIT SEAT" ? " warn" : ""), "aria-label": t.label + (t.action ? "" : ", not set up yet") },
      el("span", { class: "ckt-l" }, t.label), sub, info?.holdable && t.hold ? el("em", { class: "ckt-hold" }, "HOLD") : null);
    if (!o.edit) n.addEventListener("click", () => ckPress(t, n, sub));
    return { el: n, paint: () => {} };
  }
  if (t.kind === "info") {
    const lab = el("div", { class: "ckt-lab" }), big = el("div", { class: "ckt-big" }), sub = el("div", { class: "ckt-sub" }), bar = el("div", { class: "ckt-bar" }, el("i"));
    const n = el("div", { class: "ckt ckt-info" }, lab, big, sub, bar);
    return { el: n, paint: () => {
      const d = ckInfoData(t.info) || {};
      lab.textContent = d.lab || ""; big.textContent = d.big || ""; big.className = "ckt-big" + (d.tone ? " " + d.tone : "") + (String(d.big || "").length > 14 ? " long" : "");
      sub.textContent = d.sub || ""; sub.style.display = t.h >= 2 && d.sub ? "" : "none";
      const b = (d.bars || [])[0];
      bar.style.display = b && t.h >= 2 ? "" : "none";
      if (b) bar.firstChild.style.width = b[1] + "%";
    } };
  }
  // MFD screen with its own page keys, or arrows in the corners.
  const m = t.mfd, page = ckMfdPage(t);
  const pages = m.pages.map((id) => CK_PAGES.find((p) => p[0] === id)).filter(Boolean);
  const idx = Math.max(0, m.pages.indexOf(m.page));
  const goPage = (id) => (e) => { e.stopPropagation(); if (o.onPage) return o.onPage(id); if (o.edit) return; m.page = id; ckSave(); CKV.repaint(true); };
  const step = (d) => goPage(m.pages[(idx + d + m.pages.length) % m.pages.length]);
  const scr = el("div", { class: "ckm-scr", style: `--m-ts:${m.text || 1}` }, page.el);
  let body;
  if (m.nav === "thumb") body = [scr]; // a picture of the page, in the editors
  else if (m.nav === "bezel") {
    const half = Math.ceil(pages.length / 2);
    const key = (p) => el("button", { class: "ckm-k" + (p[0] === m.page ? " on" : ""), onclick: goPage(p[0]) }, p[1]);
    body = [el("div", { class: "ckm-keys" }, pages.slice(0, half).map(key)), scr, el("div", { class: "ckm-keys" }, pages.slice(half).map(key))];
  } else {
    const prev = pages[(idx - 1 + pages.length) % pages.length], next = pages[(idx + 1) % pages.length];
    body = [scr, el("div", { class: "ckm-foot" }, el("b", {}, `${pages[idx]?.[1] || ""} · ${idx + 1}/${pages.length}`), el("span", { class: "ckm-dots" }, pages.map((p, i) => el("i", { class: i === idx ? "on" : "" })))),
      el("button", { class: "ckm-cn l", "aria-label": "Previous page", onclick: step(-1) }, el("b", {}, "◀"), prev?.[1] || ""),
      el("button", { class: "ckm-cn r", "aria-label": "Next page", onclick: step(1) }, el("b", {}, "▶"), next?.[1] || "")];
  }
  const n = el("div", { class: `ckt ckt-mfd ckm-s-${m.style} ckm-nav-${m.nav}` }, body);
  return { el: n, paint: page.paint };
}

// One tap: one game action. The answer shows on the key for a moment.
const CK_STATUS = { ok: ["SENT ✓", "sent"], map_inactive: ["NOT NOW", "no"], filtered: ["BLOCKED", "no"], rate_limited: ["WAIT", "no"], unknown_action: ["UNKNOWN", "bad"], hold_not_allowed: ["NO HOLD", "bad"], failed: ["FAILED", "bad"], unspecified: ["NO ANSWER", "bad"] };
function ckPress(t, n, sub) {
  if (CKV.phase && CKV.phase !== "idle") return;
  if (!t.action) { CKV.picker = t.id; CKV.dirty = true; render(); return; }
  if (n._busy) return;
  n._busy = true;
  const show = (txt, cls) => {
    const was = t.hold ? `HOLD ${t.hold}s` : t.sub || "";
    n.classList.remove("sent", "no", "bad"); n.classList.add(cls); sub.textContent = txt;
    clearTimeout(n._t); n._t = setTimeout(() => { n.classList.remove("sent", "no", "bad"); sub.textContent = was; }, 1400);
  };
  call("trigger_game_action", { name: t.action, holdMs: t.hold ? Math.round(t.hold * 1000) : null })
    .then((r) => { const [txt, cls] = CK_STATUS[r?.status] || ["NO ANSWER", "bad"]; show(txt, cls); })
    .catch((e) => { show(/telemetry|reach|passphrase/i.test(String(e)) ? "NO GAME LINK" : "FAILED", "bad"); CKV.err = String(e); clearTimeout(CKV.errT); CKV.errT = setTimeout(() => { CKV.err = ""; ckPaintBar(); }, 5000); ckPaintBar(); })
    .finally(() => { n._busy = false; });
}

// ---- The touch screen in cockpit mode ------------------------------------------
const CKV = { root: null, grid: null, bar: null, tiles: new Map(), dirty: true, phase: "idle", seated: null, edit: false, sel: null, add: null, focus: null, settings: false, picker: null, undo: [], undoKey: "", editSig: "", paints: [], err: "", drag: null, size: "",
  repaint(rebuild) { if (rebuild) this.dirty = true; render(); } };

function ckCurrentKey() {
  const c = ckFile().cockpit;
  return c.layouts[c.current] ? c.current : "ship";
}
function ckLayout(key) { const c = ckFile().cockpit; return c.layouts[key || ckCurrentKey()]; }

// Follow the seat: sitting down shows the cockpit (this ship's own layout if
// there is one), getting up shows the on-foot layout. Only when it changes,
// so picking a layout by hand sticks until the next time you sit or stand.
function ckFollowSeat() {
  const c = ckFile().cockpit, sn = ckSnap();
  const seated = sn.locomotion ? sn.locomotion === "Seated" : null;
  if (seated === null || seated === CKV.seated) return;
  const first = CKV.seated === null;
  CKV.seated = seated;
  if (!c.auto || CKV.edit) return;
  const shipKey = sn.vehicle && c.layouts["ship:" + sn.vehicle] ? "ship:" + sn.vehicle : "ship";
  const want = seated ? shipKey : "foot";
  if (want === c.current) return;
  if (first) { c.current = want; CKV.dirty = true; return; }
  ckSwitch(want, seated);
}
function ckSwitch(key, toShip) {
  const c = ckFile().cockpit;
  const style = ckStill() ? "off" : c.transition;
  const T = { crt: [450, 1050, 1100], slide: [500, 750, 900], quick: [180, 0, 250], off: [0, 0, 0] }[style] || [0, 0, 0];
  CKV.title = toShip == null ? null : { foot: !toShip, kicker: toShip ? "ENTERING SEAT" : "LEAVING SEAT", head: toShip ? "PILOT SEAT" : "ON FOOT", sub: (toShip ? smT("ship", ckSnap().vehicle || "") : smT("location", (ckSnap().location || []).slice(-1)[0] || "")) || "" };
  if (style === "off" || !CKV.root) { c.current = key; ckSave(); CKV.dirty = true; render(); return; }
  clearTimeout(CKV.phaseT);
  CKV.style = style;
  ckPhase("out");
  CKV.phaseT = setTimeout(() => {
    c.current = key; ckSave(); CKV.dirty = true;
    ckPhase(T[1] && CKV.title ? "title" : "in"); render();
    CKV.phaseT = setTimeout(() => { ckPhase("in"); CKV.dirty = true; render();
      CKV.phaseT = setTimeout(() => { ckPhase("idle"); }, T[2]);
    }, T[1] && CKV.title ? T[1] : 0);
  }, T[0]);
}
function ckPhase(p) {
  CKV.phase = p;
  if (!CKV.root) return;
  CKV.root.className = `ck ckx-${CKV.style || "off"} ckp-${p}` + (CKV.edit ? " editing" : "");
  const card = CKV.root.querySelector(".ck-title");
  if (p === "title" && CKV.title) {
    const tt = CKV.title;
    setKids(card, ckSvg(tt.foot ? '<circle cx="27" cy="27" r="24" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="4 5"/><path d="M27 14 a3 3 0 1 0 0.1 0 M27 20 L27 31 M27 31 L21 40 M27 31 L33 40 M20 25 L34 25" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>'
      : '<circle cx="27" cy="27" r="24" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="4 5"/><path d="M27 13 L36 38 L27 32 L18 38 Z" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>', "0 0 54 54"),
      el("div", { class: "k" }, tt.kicker), el("div", { class: "h" }, tt.head), el("div", { class: "s" }, String(tt.sub).toUpperCase()), el("div", { class: "bar" }, el("i")));
    card.classList.toggle("foot", !!tt.foot);
  }
}

function ckPaintBar() {
  if (!CKV.bar) return;
  const c = ckFile().cockpit, sn = ckSnap(), key = ckCurrentKey();
  const seat = sn.locomotion === "Seated" ? "IN A SEAT" + (sn.vehicle ? " · " + smT("ship", sn.vehicle).toUpperCase() : "") : sn.locomotion ? sn.locomotion.toUpperCase() : "SEAT NOT KNOWN";
  const keys = ["ship", ...Object.keys(c.layouts).filter((k) => k.startsWith("ship:")), "foot"];
  setKids(CKV.bar,
    el("span", { class: "ck-seat" + (sn.locomotion === "Seated" ? " on" : "") }, "● " + seat),
    CKV.err ? el("span", { class: "ck-err" }, CKV.err) : null,
    el("span", { class: "tv-spacer" }),
    keys.map((k) => el("button", { class: "ck-chip" + (k === key ? " on" : ""), onclick: () => { if (k !== key) ckSwitch(k, null); } }, ckLayoutName(k, c.layouts[k]))),
    el("button", { class: "ck-chip", onclick: () => ckvEdit(true) }, "✎ Edit"));
}

function ckView() {
  const c = ckFile().cockpit;
  if (!CKV.root) {
    CKV.bar = el("div", { class: "ck-bar" });
    CKV.grid = el("div", { class: "ck-grid" });
    CKV.root = el("div", { class: "ck ckp-idle" }, CKV.bar, el("div", { class: "ck-stage" }, CKV.grid, el("div", { class: "ck-sweep" }), el("div", { class: "ck-title" })), el("div", { class: "ck-drawer-slot" }));
    addEventListener("resize", () => { CKV.dirty = true; });
  }
  ckFollowSeat();
  if (!CKV.edit) ckPaintBar();
  const size = `${innerWidth}x${innerHeight}`;
  if (size !== CKV.size) { CKV.size = size; CKV.dirty = true; ckMeasure(); }
  CKV.bar.classList.toggle("tools", CKV.edit);
  CKV.grid.style.setProperty("--ck-cols", CK_COLS);
  CKV.grid.style.setProperty("--m-base", ckTextBase(c));
  CKV.root.className = `ck ckx-${CKV.style || "off"} ckp-${CKV.phase}` + (CKV.edit ? " editing" : "") + (ckStill() ? " still" : "");
  if (CKV.edit || CKV.picker) { ckEditView(); return CKV.root; }
  setKids(CKV.root.querySelector(".ck-drawer-slot"));
  CKV.editSig = "";
  const L = ckLayout();
  if (CKV.dirty || CKV.gridKey !== ckCurrentKey()) { CKV.tiles.forEach((v) => v.el.remove()); CKV.tiles.clear(); CKV.dirty = false; CKV.gridKey = ckCurrentKey(); CKV.grid.replaceChildren(); }
  const seen = new Set();
  L.tiles.forEach((t, i) => {
    seen.add(t.id);
    const sig = ckTileSig(t);
    let v = CKV.tiles.get(t.id);
    if (!v || v.sig !== sig) {
      const b = ckBuildTile(t);
      if (v) v.el.replaceWith(b.el); else CKV.grid.append(b.el);
      v = { ...b, sig };
      CKV.tiles.set(t.id, v);
    }
    v.el.style.cssText = `grid-column:${t.x + 1}/span ${t.w};grid-row:${t.y + 1}/span ${t.h};--t-ts:${t.text || 1};--d:${CKV.style === "crt" ? (t.y * 16 + t.x) * 5 : i * 45}ms`;
    try { v.paint(); } catch {}
  });
  for (const [id, v] of CKV.tiles) if (!seen.has(id)) { v.el.remove(); CKV.tiles.delete(id); }
  return CKV.root;
}

// ---- Shared by both editors ------------------------------------------------------
const ckArea = (t) => `grid-column:${t.x + 1}/span ${t.w};grid-row:${t.y + 1}/span ${t.h}`;
const ckPageName = (id) => (CK_PAGES.find((p) => p[0] === id) || ["", ""])[1];
const ckMinSize = (t) => (t.kind === "mfd" ? [4, 3] : t.kind === "info" ? [2, 1] : [1, 1]);
const ckMfds = (L) => L.tiles.filter((o) => o.kind === "mfd").sort((a, b) => a.y - b.y || a.x - b.x);
const ckMfdName = (L, t) => (ckMfds(L).length > 1 ? `MFD ${ckMfds(L).indexOf(t) + 1}` : "MFD");
const ckTileName = (L, t) => (t.kind === "act" ? t.label : t.kind === "info" ? ckInfoName(t.info) : ckMfdName(L, t));
// The pages an MFD cycles through, in its own order. The last one stays on.
function ckPageFlip(m, id) {
  const on = m.pages.includes(id);
  if (on && m.pages.length < 2) return false;
  m.pages = m.order.filter((p) => (p === id ? !on : m.pages.includes(p)));
  if (!m.pages.includes(m.page)) m.page = m.pages[0];
  return true;
}
function ckPageMove(m, id, d) {
  const at = m.pages.indexOf(id), other = m.pages[at + d];
  if (at < 0 || !other) return;
  const o = m.order.filter((p) => p !== id);
  o.splice(o.indexOf(other) + (d > 0 ? 1 : 0), 0, id);
  m.order = o;
  m.pages = o.filter((p) => m.pages.includes(p));
}
function ckPageShow(m, id) { if (!m.pages.includes(id)) ckPageFlip(m, id); m.page = id; }
function ckLookAll(L, t) { for (const o of ckMfds(L)) Object.assign(o.mfd, { style: t.mfd.style, text: t.mfd.text, nav: t.mfd.nav }); }
const ckTextOf = (t) => (t.kind === "mfd" ? t.mfd.text : t.text) || 1;
function ckSetText(t, v) { if (t.kind === "mfd") t.mfd.text = v; else if (v === 1) delete t.text; else t.text = v; }
const ckTextAt = (t) => Math.max(0, CK_TEXT.findIndex((x) => x[0] === ckTextOf(t)));

// A new tile on the square you tapped: the biggest size that fits around it.
function ckPutAt(L, tile, x, y) {
  const wide = CK_COLS >= 24;
  const sizes = tile.kind === "mfd" ? [...(wide ? [[9, 6], [7, 5]] : []), [6, 5], [5, 4], [4, 4], [4, 3]] : tile.kind === "info" ? [...(wide ? [[5, 2]] : []), [4, 2], [3, 2], [2, 2], [2, 1]] : [...(wide ? [[3, 2]] : []), [2, 2], [2, 1], [1, 1]];
  for (const [w, h] of sizes) for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
    if (!ckFits(L.tiles, null, x - dx, y - dy, w, h)) continue;
    Object.assign(tile, { x: x - dx, y: y - dy, w, h });
    L.tiles.push(tile);
    return tile;
  }
  return null;
}

// Drag a tile (mode "move"), or one of its corners ("nw", "ne", "sw", "se"),
// with the mouse or a finger. The tile itself moves while you drag; the page
// is drawn again once you let go.
function ckDragStart(e, t, L, o) {
  if (e.button) return;
  e.preventDefault(); e.stopPropagation();
  const r = o.grid.getBoundingClientRect(), cw = r.width / CK_COLS, chh = r.height / CK_ROWS, mode = o.mode || "move";
  const was = { x: t.x, y: t.y, w: t.w, h: t.h }, cx = e.clientX, cy = e.clientY, before = ckClone(L.tiles);
  const [mw, mh] = ckMinSize(t);
  let moved = false;
  const spot = (dx, dy) => {
    let { x, y, w, h } = was;
    if (mode === "move") return [Math.max(0, Math.min(CK_COLS - w, x + dx)), Math.max(0, Math.min(CK_ROWS - h, y + dy)), w, h];
    if (mode.includes("e")) w = Math.max(mw, Math.min(CK_COLS - x, w + dx));
    if (mode.includes("s")) h = Math.max(mh, Math.min(CK_ROWS - y, h + dy));
    if (mode.includes("w")) { const nx = Math.max(0, Math.min(x + w - mw, x + dx)); w += x - nx; x = nx; }
    if (mode.includes("n")) { const ny = Math.max(0, Math.min(y + h - mh, y + dy)); h += y - ny; y = ny; }
    return [x, y, w, h];
  };
  const move = (ev) => {
    if (!moved && Math.hypot(ev.clientX - cx, ev.clientY - cy) < 8) return;
    moved = true;
    o.view.drag = true;
    const dx = Math.round((ev.clientX - cx) / cw), dy = Math.round((ev.clientY - cy) / chh);
    // Blocked both ways at once: slide along the free one.
    for (const s of [spot(dx, dy), spot(dx, t.y - was.y), spot(t.x - was.x, dy)]) if (ckPlace(L.tiles, t, ...s)) break;
    for (const n of o.nodes) { n.style.gridColumn = `${t.x + 1}/span ${t.w}`; n.style.gridRow = `${t.y + 1}/span ${t.h}`; }
  };
  const up = () => {
    removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
    o.view.drag = null;
    if (moved && ["x", "y", "w", "h"].some((k) => t[k] !== was[k])) o.done(before);
    o.view.sel = t.id;
    o.view.add = null;
    o.view.pick = null;
    render();
    o.after?.();
  };
  addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
}

// The layout's tiles, ready to edit: drag to move, corners to resize, empty
// squares to add. `view` is CKV (touch screen) or CKE (main window).
function ckEditTiles(L, grid, view, done, onCell, after) {
  const paints = [], out = [];
  if (onCell) {
    const busy = new Set();
    L.tiles.forEach((t) => { for (let x = t.x; x < t.x + t.w; x++) for (let y = t.y; y < t.y + t.h; y++) busy.add(x + "," + y); });
    for (let y = 0; y < CK_ROWS; y++) for (let x = 0; x < CK_COLS; x++) if (!busy.has(x + "," + y))
      out.push(el("div", { class: "ck-cell" + (view.add && view.add.x === x && view.add.y === y ? " on" : ""), style: `grid-column:${x + 1};grid-row:${y + 1}`, onclick: () => onCell(x, y) }));
  }
  for (const t of L.tiles) {
    const b = ckBuildTile(t, { edit: true }), n = b.el, sel = t.id === view.sel, nodes = [n];
    paints.push(b.paint);
    n.style.cssText = `${ckArea(t)};--t-ts:${t.text || 1}`;
    out.push(n);
    if (!onCell) continue; // just picking an action, not editing
    n.classList.add("ed");
    if (sel) {
      n.classList.add("sel");
      const grips = el("div", { class: "ck-grips", style: ckArea(t) }, ["nw", "ne", "sw", "se"].map((m) => {
        const g = el("span", { class: "ck-grip " + m, "aria-hidden": "true" });
        g.addEventListener("pointerdown", (e) => ckDragStart(e, t, L, { grid, view, nodes, mode: m, done, after }));
        return g;
      }));
      nodes.push(grips);
      out.push(grips);
    }
    n.addEventListener("pointerdown", (e) => ckDragStart(e, t, L, { grid, view, nodes, done, after }));
  }
  return { nodes: out, paints };
}

// A small live picture of one MFD page, in that MFD's look.
function ckThumb(t, page) {
  const b = ckBuildTile({ ...t, mfd: { ...t.mfd, page, nav: "thumb", text: 1 } }, { edit: true });
  return { el: el("span", { class: "ck-th", "aria-hidden": "true" }, b.el), paint: b.paint };
}
const ckLookBtn = (id, name, on, pick, words) => el("button", { class: `ck-look ckm-s-${id}` + (on ? " on" : ""), "aria-label": name, "aria-pressed": String(on), title: name, onclick: pick }, words);
const ckAfter = (paints) => { for (const p of paints) { try { p(); } catch {} } };

// ---- Editing on the touch screen itself -----------------------------------------
// Nothing covers the layout: the tapped tile's tools are in the top bar. An
// MFD's pages and look have a view of their own (ckFocusView). Nothing is sent
// to the game while editing.
function ckvChange(fn) {
  const L = ckLayout();
  ckvPush(ckClone(L.tiles));
  fn(L); ckSave(); render();
}
function ckvPush(tiles) {
  if (CKV.undoKey !== ckCurrentKey()) { CKV.undo = []; CKV.undoKey = ckCurrentKey(); }
  CKV.undo.push(tiles);
  if (CKV.undo.length > 40) CKV.undo.shift();
}
function ckvUndo() {
  const prev = CKV.undoKey === ckCurrentKey() && CKV.undo.pop();
  if (prev) { ckLayout().tiles = prev; ckSave(); render(); }
}
function ckvEdit(on) {
  Object.assign(CKV, { edit: on, sel: null, add: null, focus: null, settings: false, picker: null, undo: [], undoKey: ckCurrentKey(), dirty: true, editSig: "" });
  if (on) ckActions(); else if (CK.saveT) ckSave(true);
  render();
}

function ckEditView() {
  const L = ckLayout();
  if (CKV.drag) return;
  const sig = JSON.stringify([ckCurrentKey(), ckFile().cockpit, CKV.sel, CKV.add, CKV.focus, CKV.settings, CKV.picker, CKV.edit, CKV.undo.length, CKV.size, (CK.actions || []).length, CK.actionsErr, !!CK.actionsBusy, ckSnap().vehicle || ""]);
  // Same as last time: only the readings on the tiles change.
  if (sig === CKV.editSig && !CKV.dirty) { ckAfter(CKV.paints); return; }
  CKV.editSig = sig;
  CKV.tiles.forEach((v) => v.el.remove()); CKV.tiles.clear();
  CKV.dirty = false; CKV.gridKey = null;
  const slot = CKV.root.querySelector(".ck-drawer-slot"), top = slot.querySelector(".ckf-body, .tvd-body")?.scrollTop || 0;
  const t = L.tiles.find((o) => o.id === CKV.sel) || null;
  CKV.paints = [];
  if (CKV.focus && !(t && t.kind === "mfd")) CKV.focus = null;
  if (CKV.edit) ckEditBar(L, t);
  const e = ckEditTiles(L, CKV.grid, CKV, (before) => { ckvPush(before); ckSave(); }, CKV.edit ? (x, y) => { CKV.sel = null; CKV.add = CKV.add && CKV.add.x === x && CKV.add.y === y ? null : { x, y }; render(); } : null);
  CKV.grid.replaceChildren(...e.nodes, ...(CKV.edit && CKV.add ? [ckAddMenu()] : []));
  CKV.paints.push(...e.paints);
  setKids(slot, CKV.picker ? ckPicker(L) : CKV.focus ? ckFocusView(L, t) : CKV.settings ? ckDrawer(L) : null);
  const sc = slot.querySelector(".ckf-body, .tvd-body");
  if (sc) sc.scrollTop = top;
  ckAfter(CKV.paints);
}

// What to add on the square you tapped.
function ckAddMenu() {
  const { x, y } = CKV.add, right = x > CK_COLS / 2, low = y >= CK_ROWS / 2;
  const put = (make, then) => () => {
    const tile = make();
    if (!ckFits(ckLayout().tiles, null, x, y, 1, 1)) { CKV.add = null; render(); return; }
    let ok = null;
    ckvChange((L) => { ok = ckPutAt(L, tile, x, y); CKV.add = null; if (ok) CKV.sel = tile.id; });
    if (!ok) { CKV.undo.pop(); toast("No room for that here. Pick a bigger gap"); } else if (then) { then(tile); render(); }
  };
  return el("div", { class: "ck-add", style: `${right ? "right" : "left"}:${right ? ((CK_COLS - x) / CK_COLS) * 100 : ((x + 1) / CK_COLS) * 100}%;${low ? "bottom" : "top"}:${low ? ((CK_ROWS - y - 1) / CK_ROWS) * 100 : (y / CK_ROWS) * 100}%` },
    el("button", { class: "ckb", onclick: put(() => ckMfd("ship", 0, 0, 5, 4)) }, "+ MFD screen"),
    el("button", { class: "ckb", onclick: put(() => ckInfo("now", 0, 0, 3, 2)) }, "+ Info tile"),
    el("button", { class: "ckb", onclick: put(() => ckKey("NEW KEY", "", 0, 0, 2, 2), (n) => { CKV.picker = n.id; ckActions(); }) }, "+ Action key"),
    el("button", { class: "ckb ghost", onclick: () => { CKV.add = null; render(); } }, "Cancel"));
}

// The top bar while editing.
function ckEditBar(L, t) {
  const c = ckFile().cockpit, sn = ckSnap();
  const b = (label, pick, o) => el("button", { class: "ckb" + (o?.on ? " on" : ""), "aria-label": o?.name || null, "aria-pressed": o?.on != null ? String(!!o.on) : null, disabled: !!o?.off, onclick: pick }, label);
  const set = (fn) => () => ckvChange(() => fn(t));
  const undo = b("Undo", ckvUndo, { off: !(CKV.undoKey === ckCurrentKey() && CKV.undo.length) }), done = b("Done", () => ckvEdit(false), { on: true });
  done.removeAttribute("aria-pressed");
  let kids;
  if (!t) {
    const keys = ["ship", ...Object.keys(c.layouts).filter((k) => k.startsWith("ship:")), "foot"], key = ckCurrentKey();
    kids = [el("div", { class: "ckb-name" }, el("small", {}, "EDITING"), el("b", {}, ckLayoutName(key, L))),
      el("span", { class: "ckb-hint" }, "Tap a tile to change it, drag it to move it, or tap an empty square to add one there"), el("span", { class: "tv-spacer" }),
      el("div", { class: "ckb-g" }, keys.length > 1 ? keys.map((k) => b(ckLayoutName(k, c.layouts[k]), () => { if (k !== key) { CKV.add = null; CKV.undo = []; c.current = k; ckSave(); render(); } }, { on: k === key })) : null,
        sn.vehicle && !c.layouts["ship:" + sn.vehicle] ? b("+ " + sn.vehicle, () => { const k = "ship:" + sn.vehicle; c.layouts[k] = { name: sn.vehicle, tiles: ckClone(ckLayout("ship").tiles).map((x) => ({ ...x, id: ckId() })) }; c.current = k; CKV.undo = []; ckSave(); render(); }) : null),
      el("div", { class: "ckb-g" }, b("Tidy up", () => ckvChange(ckTidy)), b("Settings", () => { CKV.settings = !CKV.settings; CKV.add = null; render(); }, { on: CKV.settings }), undo, done)];
  } else {
    const at = ckTextAt(t), a = t.kind === "act" ? ckActionInfo(t.action) : null, hold = CK_HOLDS.indexOf(t.hold || 0);
    const step = (d) => () => ckvChange(() => { const m = t.mfd, i = m.pages.indexOf(m.page); m.page = m.pages[(i + d + m.pages.length) % m.pages.length]; });
    kids = [el("div", { class: "ckb-name" }, el("small", {}, t.kind === "act" ? "ACTION KEY" : t.kind === "info" ? "INFO TILE" : "MFD SCREEN"), el("b", {}, ckTileName(L, t))),
      t.kind === "mfd" ? [
        el("div", { class: "ckb-g" }, b("◀", step(-1), { name: "Previous page", off: t.mfd.pages.length < 2 }),
          el("button", { class: "ckb wide", onclick: () => { CKV.focus = t.id; render(); } }, el("span", {}, "Pages"), " ", el("span", { class: "dim" }, el("span", {}, ckPageName(t.mfd.page)), ` · ${t.mfd.pages.length}/${CK_PAGES.length}`)),
          b("▶", step(1), { name: "Next page", off: t.mfd.pages.length < 2 })),
        el("div", { class: "ckb-g" }, CK_STYLES.map(([v, n]) => ckLookBtn(v, n, t.mfd.style === v, set((x) => { x.mfd.style = v; }), "Aa"))),
      ] : t.kind === "info" ? el("div", { class: "ckb-g" }, b("◀", set((x) => { x.info = CK_INFOS[(CK_INFOS.indexOf(x.info) + CK_INFOS.length - 1) % CK_INFOS.length]; }), { name: "Show the one before" }), el("span", { class: "ckb-val wide" }, ckInfoName(t.info)), b("▶", set((x) => { x.info = CK_INFOS[(CK_INFOS.indexOf(x.info) + 1) % CK_INFOS.length]; }), { name: "Show the next one" }))
        : [el("div", { class: "ckb-g" }, el("button", { class: "ckb wide", onclick: () => { CKV.picker = t.id; ckActions(); render(); } }, t.action ? "Change action" : "Pick an action", t.action ? [" ", el("span", { class: "dim", "data-no-tr": "" }, ckActionLabel(t.action))] : null)),
          a?.holdable ? el("div", { class: "ckb-g" }, b("−", set((x) => { x.hold = CK_HOLDS[Math.max(0, hold - 1)]; }), { name: "Hold shorter", off: hold <= 0 }), el("span", { class: "ckb-val" }, t.hold ? `Hold ${t.hold} s` : "Tap"), b("+", set((x) => { x.hold = CK_HOLDS[Math.min(CK_HOLDS.length - 1, hold + 1)]; }), { name: "Hold longer", off: hold >= CK_HOLDS.length - 1 })) : null],
      el("div", { class: "ckb-g" }, b("A−", set((x) => ckSetText(x, CK_TEXT[at - 1][0])), { name: "Smaller text", off: at <= 0 }), el("span", { class: "ckb-val" }, CK_TEXT[at][1]), b("A+", set((x) => ckSetText(x, CK_TEXT[at + 1][0])), { name: "Bigger text", off: at >= CK_TEXT.length - 1 })),
      t.kind === "mfd" ? el("div", { class: "ckb-g" }, b("Corner arrows", set((x) => { x.mfd.nav = "arrows"; }), { on: t.mfd.nav === "arrows" }), b("Page buttons", set((x) => { x.mfd.nav = "bezel"; }), { on: t.mfd.nav === "bezel" })) : null,
      el("span", { class: "tv-spacer" }),
      el("div", { class: "ckb-g" }, b("Copy", () => { let n = null; ckvChange((l) => { n = ckAdd(l, { ...ckClone(t), id: ckId() }); if (n) CKV.sel = n.id; }); if (!n) { CKV.undo.pop(); toast("No room for a copy"); } }),
        b("Remove", () => ckvChange((l) => { l.tiles = l.tiles.filter((o) => o !== t); CKV.sel = null; })), undo, done)];
  }
  setKids(CKV.bar, kids);
}

// One MFD up close: the screen, its pages as live pictures, and its look.
function ckFocusView(L, t) {
  const m = t.mfd, all = ckMfds(L), at = m.pages.indexOf(m.page), b = (label, pick, o) => el("button", { class: "ckb" + (o?.on ? " on" : "") + (o?.cls ? " " + o.cls : ""), "aria-label": o?.name || null, "aria-pressed": o?.on != null ? String(!!o.on) : null, disabled: !!o?.off, onclick: pick }, label);
  const set = (fn) => () => ckvChange(() => fn(t));
  // The preview is the real screen, scaled up (or down) to the space there is.
  const gw = innerWidth - 12, gh = innerHeight - 56, tw = (gw / CK_COLS) * t.w, th = (gh / CK_ROWS) * t.h, narrow = innerWidth < 1700;
  const k = Math.min(((narrow ? innerWidth * 0.4 : Math.min(innerWidth * 0.34, 900)) - 40) / tw, (innerHeight - (narrow ? 420 : 190)) / th);
  const big = ckBuildTile(t, { edit: true, onPage: (id) => ckvChange(() => { m.page = id; }) });
  big.el.style.cssText = `width:${Math.round(tw * k)}px;height:${Math.round(th * k)}px;font-size:${(Math.max(8, Math.min(0.0215 * gh, 0.0125 * gw, 22)) * k).toFixed(2)}px`;
  CKV.paints.push(big.paint);
  const thumbs = m.order.map((id) => {
    const on = m.pages.includes(id), p = ckThumb(t, id);
    CKV.paints.push(p.paint);
    return el("div", { class: "ckf-p" + (on ? "" : " off") + (id === m.page ? " on" : "") },
      el("button", { class: "ckf-t", "aria-label": `Show ${ckPageName(id)}`, "aria-pressed": String(id === m.page), onclick: () => ckvChange(() => ckPageShow(m, id)) }, p.el),
      el("div", { class: "ckf-n" }, el("b", {}, on ? `${m.pages.indexOf(id) + 1}. ` : null, el("span", {}, ckPageName(id))),
        switchEl(on, `${ckPageName(id)} page`, () => { if (on && m.pages.length < 2) { toast("An MFD needs at least one page"); CKV.dirty = true; render(); } else ckvChange(() => ckPageFlip(m, id)); })));
  });
  const same = all.every((o) => o.mfd.style === m.style && (o.mfd.text || 1) === (m.text || 1) && o.mfd.nav === m.nav);
  return el("section", { class: "ck-focus", "aria-label": "MFD pages and look" },
    el("div", { class: "ckf-top" }, el("b", { class: "ckf-h" }, "Edit MFD"),
      el("div", { class: "ckb-g" }, all.length > 1 ? all.map((o) => b(`${ckMfdName(L, o)} · ${ckPageName(o.mfd.page)}`, () => { CKV.sel = CKV.focus = o.id; render(); }, { on: o === t })) : null),
      el("span", { class: "tv-spacer" }), b("Undo", ckvUndo, { off: !(CKV.undoKey === ckCurrentKey() && CKV.undo.length) }), el("button", { class: "ckb on", onclick: () => { CKV.focus = null; render(); } }, "Back to layout")),
    el("div", { class: "ckf-body" },
      el("div", { class: "ckf-live" }, el("div", { class: "ckf-scr", style: `--m-base:${ckTextBase(ckFile().cockpit)}` }, big.el),
        el("div", { class: "ckb-g fill" }, b("◀ Previous page", set((x) => { x.mfd.page = m.pages[(at + m.pages.length - 1) % m.pages.length]; }), { off: m.pages.length < 2 }), b("Next page ▶", set((x) => { x.mfd.page = m.pages[(at + 1) % m.pages.length]; }), { off: m.pages.length < 2 }))),
      el("div", { class: "ckf-pages" },
        el("div", { class: "ckf-row" }, el("b", { class: "ckf-h" }, "Pages"), el("span", { class: "ckb-hint" }, el("span", {}, "On"), `: ${m.pages.length}/${CK_PAGES.length}. `, el("span", {}, "Tap one to show it; the switch takes it out of the cycle")), el("span", { class: "tv-spacer" }),
          el("div", { class: "ckb-g" }, b("◀ Earlier", set((x) => ckPageMove(x.mfd, m.page, -1)), { off: at <= 0 }), b("Later ▶", set((x) => ckPageMove(x.mfd, m.page, 1)), { off: at >= m.pages.length - 1 }))),
        el("div", { class: "ckf-grid" }, thumbs)),
      el("div", { class: "ckf-look" }, el("b", { class: "ckf-h" }, "Look"),
        el("div", { class: "ckf-looks" }, CK_STYLES.map(([v, n]) => ckLookBtn(v, n, m.style === v, set((x) => { x.mfd.style = v; }), [el("b", {}, "0:40"), el("span", {}, n)]))),
        el("div", { class: "ckf-row" }, el("b", { class: "ckf-h" }, "Text size"), el("span", { class: "ckb-hint" }, CK_TEXT[ckTextAt(t)][1])),
        el("div", { class: "ckb-g fill" }, CK_TEXT.map(([v, n], i) => b(el("span", { style: `font-size:${(0.8 + i * 0.22).toFixed(2)}em` }, "A"), set((x) => ckSetText(x, v)), { on: ckTextOf(t) === v, name: n }))),
        el("b", { class: "ckf-h" }, "Change pages with"),
        el("div", { class: "ckb-g fill" }, b("Corner arrows", set((x) => { x.mfd.nav = "arrows"; }), { on: m.nav === "arrows" }), b("Page buttons", set((x) => { x.mfd.nav = "bezel"; }), { on: m.nav === "bezel" })),
        all.length > 1 ? b(same ? "✓ Every MFD has this look" : "Use this look on every MFD", () => ckvChange((l) => ckLookAll(l, t)), { off: same, cls: "last" }) : null)));
}

// Settings for the whole touch screen (Edit › Settings).
function ckDrawer(L) {
  const c = ckFile().cockpit;
  const opt = (name, on, pick) => el("button", { class: "tvb tvo" + (on ? " on" : ""), onclick: () => { pick(); ckSave(); render(); } }, name);
  const row = (label, hint, opts, cols) => el("div", { class: "tvd-row" }, el("div", { class: "tvd-k" }, el("b", {}, label), hint ? el("span", {}, hint) : null),
    el("div", { class: "tvd-opts", style: `grid-template-columns:repeat(${cols || opts.length},minmax(0,1fr))` }, opts));
  return el("aside", { class: "tv-drawer ck-drawer" },
    el("div", { class: "tvd-top" }, el("b", {}, "Settings"), el("button", { class: "tvb", onclick: () => { CKV.settings = false; render(); } }, "Close")),
    el("div", { class: "tvd-body" },
      row("Switch with your seat", "The cockpit layout when you sit down, on foot when you get up. Only Bastion's screen changes", [opt("Off", !c.auto, () => { c.auto = false; }), opt("On", c.auto, () => { c.auto = true; })]),
      row("Seat transition", "What plays when it switches", CK_TRANSITIONS.map(([v, n]) => opt(n, c.transition === v, () => { c.transition = v; })), 2),
      row("Quantum travel animation", "On MFDs showing the QT page", CK_QT_ANIMS.map(([v, n]) => opt(n, c.qtAnim === v, () => { c.qtAnim = v; })), 3),
      row("Reduce motion", "No sliding, sweeps or pulsing", [opt("Off", !c.still, () => { c.still = false; }), opt("On", !!c.still, () => { c.still = true; })]),
      row("Start from a template", `Replaces ${ckLayoutName(ckCurrentKey(), L)}`, Object.entries(CK_TEMPLATES).map(([, [n, make]]) => opt(n, false, () => { ckvPush(ckClone(L.tiles)); L.tiles = ckMake(make); CKV.sel = null; })), 2),
      ckCurrentKey().startsWith("ship:") ? row("This ship's layout", "", [opt(`Delete ${L.name}`, false, () => { delete c.layouts[ckCurrentKey()]; c.current = "ship"; CKV.sel = null; CKV.undo = []; })], 1) : null,
      row("Bigger changes", "The full editor on your PC: mouse, keyboard and labels", [el("button", { class: "tvb tvo", onclick: () => { api.invoke("show_main").catch(() => {}); api.emit?.("touch-go", "touchedit"); } }, "Open full editor on PC")], 1),
      row("This screen", "Open it again from the title bar or its hotkey", [el("button", { class: "tvb tvo", onclick: () => api.invoke("set_touch", { on: false }).catch(() => {}) }, "Close touch screen")], 1)));
}

// Choosing a key's action, from the game's own list.
function ckPicker(L) {
  const t = L.tiles.find((o) => o.id === CKV.picker);
  if (!t) { CKV.picker = null; return null; }
  if (!CK.actions && !CK.actionsBusy && !CK.actionsErr) ckActions();
  const list = ckActionsFor(t).slice(0, 60);
  const close = () => { CKV.picker = null; CKV.dirty = true; render(); };
  return el("aside", { class: "tv-drawer ck-drawer ck-picker" },
    el("div", { class: "tvd-top" }, el("b", {}, "Action for " + t.label), el("button", { class: "tvb", onclick: close }, "Close")),
    el("div", { class: "tvd-body" },
      el("div", { class: "ck-note" }, "The game's own list of actions for devices like this. Combat isn't on it. One tap sends one action, through Game Telemetry Actions (turn that on in the game's options)."),
      CK.actionsBusy && !CK.actions ? el("div", { class: "ck-note" }, "Asking the game…") : null,
      CK.actionsErr && !list.length ? el("div", { class: "ck-note bad" }, CK.actionsErr, " ", el("button", { class: "tvb", onclick: () => ckActions(true) }, "Try again")) : null,
      el("div", { class: "tvd-opts", style: "grid-template-columns:repeat(2,minmax(0,1fr))" }, list.map((a) => el("button", { class: "tvb tvo" + (a.name === t.action ? " on" : ""), onclick: () => {
        if (CKV.edit) ckvPush(ckClone(L.tiles));
        t.action = a.name; if (t.label === "NEW KEY" || !t.label) t.label = ckActionLabel(a.name); if (!a.holdable) t.hold = 0; ckSave(); close();
      } }, ckActionLabel(a.name), el("small", { class: "ck-cat" }, (a.category || "") + (a.holdable ? " · can hold" : "")))))));
}

// ---- The editor in the main window -----------------------------------------------
// Your layout at the top, full width; under it, whatever you picked.
const CKE = { key: null, sel: null, undo: [], libQ: "", pick: null, drag: null, node: null, sig: "", paints: [] };
function ckeLayout() {
  const c = ckFile().cockpit;
  if (!CKE.key || !c.layouts[CKE.key]) CKE.key = c.current && c.layouts[c.current] ? c.current : "ship";
  return c.layouts[CKE.key];
}
function ckePush(tiles) { CKE.undo.push(tiles); if (CKE.undo.length > 40) CKE.undo.shift(); }
function ckeChange(fn) {
  const L = ckeLayout();
  ckePush(ckClone(L.tiles));
  fn(L); ckSave(); render();
}
function ckeUndo() { const L = ckeLayout(), prev = CKE.undo.pop(); if (prev) { L.tiles = prev; ckSave(); render(); } }
const ckeFocus = () => setTimeout(() => document.querySelector(".cke-grid")?.focus({ preventScroll: true }), 30);

function ckEditorPage() {
  if (!CK.loaded) { ckLoad(); return el("div", { class: "card empty" }, "Loading your touch screen layouts…"); }
  if (!CK.actions && !CK.actionsBusy && !CK.actionsErr) ckActions();
  const c = ckFile().cockpit, L = ckeLayout();
  const sig = JSON.stringify([CKE.key, c, CKE.sel, CKE.pick, CKE.libQ, CKE.undo.length, (CK.actions || []).length, CK.actionsErr, !!CK.actionsBusy]);
  // Mid-drag, or nothing changed but the readings: keep the page as it is, so
  // typing, scrolling and dragging aren't interrupted.
  if (CKE.node && (CKE.drag || sig === CKE.sig)) {
    const f = document.activeElement, list = CKE.node.querySelector(".cke-acts"), top = list?.scrollTop || 0;
    if (!CKE.drag) ckAfter(CKE.paints);
    setTimeout(() => { if (list) list.scrollTop = top; if (f && f !== document.activeElement && CKE.node?.contains(f)) f.focus({ preventScroll: true }); }, 0);
    return CKE.node;
  }
  CKE.sig = sig;
  CKE.paints = [];
  const t = L.tiles.find((o) => o.id === CKE.sel) || null;
  const keys = ["ship", ...Object.keys(c.layouts).filter((k) => k.startsWith("ship:")).sort(), "foot"];
  const show = (k) => { CKE.key = k; CKE.sel = null; CKE.pick = null; CKE.undo = []; render(); };

  // Which layout
  const copyFrom = el("select", { "aria-label": "Copy another layout here", onchange: (e) => { const from = c.layouts[e.target.value]; if (from) ckeChange((l) => { l.tiles = ckClone(from.tiles).map((x) => ({ ...x, id: ckId() })); CKE.sel = null; }); } },
    el("option", { value: "" }, "Copy from…"), keys.filter((k) => k !== CKE.key).map((k) => el("option", { value: k }, ckLayoutName(k, c.layouts[k]))));
  const toolbar = el("div", { class: "cke-bar" },
    keys.map((k) => el("button", { class: "cke-tab" + (k === CKE.key ? " on" : ""), "aria-pressed": String(k === CKE.key), onclick: () => { if (k !== CKE.key) show(k); } }, ckLayoutName(k, c.layouts[k]))),
    el("button", { class: "ghost", onclick: () => {
      const sn = ckSnap(), name = (prompt("Which ship? Its layout shows when you sit in it.", sn.vehicle && !c.layouts["ship:" + sn.vehicle] ? sn.vehicle : "") || "").trim();
      if (!name) return;
      const k = "ship:" + name;
      if (!c.layouts[k]) c.layouts[k] = { name, tiles: ckClone(c.layouts.ship.tiles).map((x) => ({ ...x, id: ckId() })) };
      ckSave(); show(k);
    } }, "+ Ship layout"),
    el("span", { class: "grow" }), copyFrom,
    el("button", { onclick: () => ckeChange(ckTidy) }, "Tidy up"),
    CKE.key.startsWith("ship:") ? el("button", { class: "ghost", onclick: () => { if (!confirm(`Delete the layout for ${L.name}?`)) return; delete c.layouts[CKE.key]; ckSave(); show("ship"); } }, "Delete layout") : null,
    el("button", { onclick: ckeUndo, disabled: !CKE.undo.length }, "↶ Undo"));

  // The layout
  const scr = ckScreen(c), ratio = scr ? scr.w / scr.h : 1.6;
  const grid = el("div", { class: "cke-grid", style: `--ck-cols:${CK_COLS};--m-base:${ckTextBase(c)};aspect-ratio:${ratio}`, tabindex: "0", "aria-label": "Layout grid. Arrow keys move the selected tile, Shift and arrows resize it, Delete removes it" });
  const ed = ckEditTiles(L, grid, CKE, (before) => { ckePush(before); ckSave(); }, () => { if (CKE.sel || CKE.pick) { CKE.sel = null; CKE.pick = null; render(); } }, ckeFocus);
  grid.append(...ed.nodes);
  CKE.paints.push(...ed.paints);
  grid.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); ckeUndo(); ckeFocus(); return; }
    if (!t) return;
    const dx = { ArrowLeft: -1, ArrowRight: 1 }[e.key] || 0, dy = { ArrowUp: -1, ArrowDown: 1 }[e.key] || 0, [mw, mh] = ckMinSize(t);
    if (dx || dy) { e.preventDefault(); ckeChange((l) => (e.shiftKey ? ckPlace(l.tiles, t, t.x, t.y, Math.max(mw, t.w + dx), Math.max(mh, t.h + dy)) : ckPlace(l.tiles, t, t.x + dx, t.y + dy))); ckeFocus(); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); ckeChange((l) => { l.tiles = l.tiles.filter((o) => o !== t); CKE.sel = null; }); ckeFocus(); }
  });
  const stage = el("div", { class: "cke-stage" },
    el("div", { class: "cke-frame", style: `max-width:calc(54vh * ${ratio.toFixed(3)} + 20px)` }, grid),
    el("div", { class: "cke-keys faint" }, scr ? tmJoinSafe("Shaped like your touch screen", `${scr.w}×${scr.h}`) : "Shaped like a 16:10 screen until the touch screen has been opened once", " · ", el("span", {}, "Drag a tile to move it, or a corner to resize it"), " · ",
      el("kbd", {}, "←↑→↓"), " nudge · ", el("kbd", {}, "Shift"), "+arrows resize · ", el("kbd", {}, "Del"), " remove · ", el("kbd", {}, "Ctrl Z"), " undo"));

  // Add
  const add = (tile) => { let n = null; ckeChange((l) => { n = ckAdd(l, tile); if (n) { CKE.sel = n.id; CKE.pick = null; } }); if (!n) { CKE.undo.pop(); toast("No room left on this layout", "error"); } };
  const addBtn = (kind, name, what, go) => el("button", { class: "cke-add" + (CKE.pick === kind ? " on" : ""), onclick: go || (() => { CKE.pick = CKE.pick === kind ? null : kind; CKE.sel = null; render(); }) }, el("b", {}, name), el("span", {}, what));
  const addCol = el("div", { class: "cke-addcol" }, el("div", { class: "label" }, "Add"),
    addBtn("mfd", "MFD screen", "Pages of game info", () => add(ckMfd("ship", 0, 0, 5, 4))), addBtn("info", "Info tile", "One reading"), addBtn("act", "Action key", "One game action"), addBtn("tpl", "Start from a template", "Replaces this layout"));

  let mid, side = null;
  if (CKE.pick === "info") mid = ckePanel("Add an info tile", "Pick what it shows", el("div", { class: "cke-opts" }, CK_INFOS.map((id) => el("button", { onclick: () => add(ckInfo(id, 0, 0, 3, 2)) }, ckInfoName(id)))));
  else if (CKE.pick === "tpl") mid = ckePanel("Start from a template", "It replaces this layout. Undo brings the old one back", el("div", { class: "cke-opts" }, Object.entries(CK_TEMPLATES).map(([, [n, make]]) => el("button", { onclick: () => ckeChange((l) => { l.tiles = ckMake(make); CKE.sel = null; CKE.pick = null; }) }, n))));
  else if (CKE.pick === "act") mid = ckePanel("Add an action key", "Actions come from the game itself", ckeActions((a) => add(a ? { ...ckKey(ckActionLabel(a.name), a.holdable ? "HOLD" : "", 0, 0, 2, 2), action: a.name } : ckKey("NEW KEY", "", 0, 0, 2, 2)), null, true));
  else if (!t) mid = ckePanel("Nothing selected", "", el("div", { class: "faint" }, "Click a screen, tile or key above to change it, or add one from the left."));
  else { mid = t.kind === "mfd" ? ckePages(L, t) : ckeTile(t); side = ckeLook(L, t, add); }

  const seg2 = (opts, cur, pick) => el("div", { class: "cke-seg" }, opts.map(([v, n]) => el("button", { class: "small" + (cur === v ? " on" : ""), onclick: () => { pick(v); ckSave(); render(); } }, n)));
  const sw = (name, hint, on, set) => el("div", { class: "cke-sw" }, el("span", {}, name), switchEl(!!on, hint, (v) => { set(v); ckSave(); }));
  const screen = el("div", { class: "card cke-screen" }, el("div", { class: "label" }, "Touch screen"),
    sw("Switch with your seat", "Switch layouts when you sit down or get up", c.auto, (v) => { c.auto = v; }), sw("Reduce motion", "Reduce motion", c.still, (v) => { c.still = v; }),
    el("div", { class: "cke-f" }, "Seat transition", seg2(CK_TRANSITIONS, c.transition, (v) => { c.transition = v; })),
    el("div", { class: "cke-f" }, "Quantum travel animation", seg2(CK_QT_ANIMS, c.qtAnim, (v) => { c.qtAnim = v; })),
    el("p", { class: "cke-rule" }, "Changes show on the touch screen as you make them and save by themselves. ", "Action keys send one game action per tap through CIG's official Game Telemetry Actions (turn them on in the game's options). Bastion never repeats, chains or times them, and never presses keys on your PC. Info tiles and MFDs only show information."));

  const leave = () => { ckSave(true); go(S.prevPage && S.prevPage !== "touchedit" ? S.prevPage : "dashboard"); };
  const top = CKE.node?.querySelector(".cke-acts")?.scrollTop || 0;
  CKE.node = el("div", { class: "cke" },
    head("Touch screen layouts", "Changes show live on the touch screen", el("button", { class: "primary", onclick: leave }, "Done")),
    toolbar, stage, el("div", { class: "cke-main" + (side ? "" : " two") }, addCol, mid, side), screen);
  ckAfter(CKE.paints);
  if (top) setTimeout(() => { const a = CKE.node?.querySelector(".cke-acts"); if (a) a.scrollTop = top; }, 0);
  return CKE.node;
}
const ckePanel = (title, sub, ...kids) => el("div", { class: "card cke-panel" }, el("div", { class: "cke-ph" }, el("b", {}, title), sub ? el("span", { class: "faint" }, sub) : null), ...kids);

// The game's own actions, with a search.
function ckeActions(pick, t, empty) {
  const q = el("input", { class: "cke-q", placeholder: "Find an action", value: CKE.libQ, "aria-label": "Find an action" });
  q.addEventListener("input", () => { CKE.libQ = q.value; const p = q.selectionStart; render(); setTimeout(() => { const s = document.querySelector(".cke-q"); if (s) { s.focus({ preventScroll: true }); s.setSelectionRange(p, p); } }, 30); });
  const list = CKE.libQ.trim() ? ckActionsFor(null, CKE.libQ) : t ? ckActionsFor(t) : CK.actions || [];
  return [q,
    CK.actionsBusy && !CK.actions ? el("div", { class: "faint" }, "Asking the game…") : null,
    CK.actionsErr && !(CK.actions || []).length ? el("div", { class: "cke-err" }, CK.actionsErr, el("button", { class: "small", onclick: () => ckActions(true) }, "Try again")) : null,
    el("div", { class: "cke-acts" }, empty ? el("button", { onclick: () => pick(null) }, el("b", {}, "Empty key"), el("small", {}, "Pick later")) : null,
      list.slice(0, 120).map((a) => el("button", { title: a.name, class: t && a.name === t.action ? "on" : "", "data-no-tr": "", onclick: () => pick(a) }, el("b", {}, ckActionLabel(a.name)), el("small", {}, (a.category || "") + (a.holdable ? " · can hold" : "")))))];
}

// An MFD's pages, as live pictures.
function ckePages(L, t) {
  const m = t.mfd, at = m.pages.indexOf(m.page);
  return el("div", { class: "card cke-panel" },
    el("div", { class: "cke-ph" }, el("b", {}, `${ckMfdName(L, t)} · pages`), el("span", { class: "faint" }, el("span", {}, "On"), `: ${m.pages.length}/${CK_PAGES.length}. `, el("span", {}, "Click one to show it")), el("span", { class: "grow" }),
      el("button", { class: "small", disabled: at <= 0, onclick: () => ckeChange(() => ckPageMove(m, m.page, -1)) }, "◀ Earlier"), el("button", { class: "small", disabled: at >= m.pages.length - 1, onclick: () => ckeChange(() => ckPageMove(m, m.page, 1)) }, "Later ▶"),
      el("button", { class: "small", disabled: m.pages.length === CK_PAGES.length, onclick: () => ckeChange(() => { m.pages = m.order.slice(); }) }, "All on")),
    el("div", { class: "cke-thumbs" }, m.order.map((id) => {
      const on = m.pages.includes(id), p = ckThumb(t, id);
      CKE.paints.push(p.paint);
      return el("div", { class: "ckf-p" + (on ? "" : " off") + (id === m.page ? " on" : "") },
        el("button", { class: "ckf-t", "aria-label": `Show ${ckPageName(id)}`, "aria-pressed": String(id === m.page), onclick: () => ckeChange(() => ckPageShow(m, id)) }, p.el),
        el("label", { class: "ckf-n" }, el("input", { type: "checkbox", checked: on, disabled: on && m.pages.length < 2, onchange: () => ckeChange(() => ckPageFlip(m, id)) }), el("b", {}, ckPageName(id))));
    })));
}

// A key or an info tile.
function ckeTile(t) {
  if (t.kind === "info") return ckePanel("Info tile", "Only shows game info", el("div", { class: "cke-opts" }, CK_INFOS.map((id) => el("button", { class: id === t.info ? "on" : "", "aria-pressed": String(id === t.info), onclick: () => ckeChange(() => { t.info = id; }) }, ckInfoName(id)))));
  const a = ckActionInfo(t.action);
  return ckePanel("Action key", "Sends one game action per tap",
    el("div", { class: "cke-two" },
      el("label", { class: "cke-f" }, "Label on the key", el("input", { value: t.label, maxlength: 24, onchange: (e) => ckeChange(() => { t.label = (e.target.value || "KEY").toUpperCase().slice(0, 24); }) })),
      a?.holdable ? el("label", { class: "cke-f" }, t.hold ? `Hold for ${t.hold} s` : "Tap, or hold up to 10 s", el("input", { type: "range", min: 0, max: 10, step: 1, value: t.hold || 0, onchange: (e) => ckeChange(() => { t.hold = +e.target.value; }) })) : null),
    el("div", { class: "cke-f" }, el("span", {}, "Action", ": ", el("b", { "data-no-tr": t.action ? "" : null }, t.action ? ckActionLabel(t.action) : "Not set up yet"), t.action && CK.actions && !a ? [" ", el("span", {}, "(not in the game's list right now)")] : null)),
    ckeActions((x) => ckeChange(() => { t.action = x.name; if (!x.holdable) t.hold = 0; if (t.label === "NEW KEY") t.label = ckActionLabel(x.name); }), t));
}

// How the selected tile looks, and its size.
function ckeLook(L, t, add) {
  const m = t.mfd, at = ckTextAt(t), all = ckMfds(L);
  const size = (label, v, set) => el("label", { class: "cke-num" }, label, el("input", { type: "number", min: 1, max: label === "Width" ? CK_COLS : CK_ROWS, value: v, onchange: (e) => set(Math.max(1, Math.round(+e.target.value) || 1)) }));
  const fit = (w, h) => { let ok = false; ckeChange((l) => { const [mw, mh] = ckMinSize(t); w = Math.max(mw, Math.min(CK_COLS, w)); h = Math.max(mh, Math.min(CK_ROWS, h)); ok = ckPlace(l.tiles, t, Math.min(t.x, CK_COLS - w), Math.min(t.y, CK_ROWS - h), w, h); }); if (!ok) { CKE.undo.pop(); CKE.sig = ""; render(); toast("No room for that size", "error"); } };
  const text = el("input", { type: "range", min: 0, max: CK_TEXT.length - 1, step: 1, value: at, "aria-label": "Text size", "aria-valuetext": CK_TEXT[at][1], onchange: (e) => ckeChange(() => ckSetText(t, CK_TEXT[+e.target.value][0])) });
  const same = m && all.every((o) => o.mfd.style === m.style && (o.mfd.text || 1) === (m.text || 1) && o.mfd.nav === m.nav);
  return el("div", { class: "card cke-panel" }, el("div", { class: "cke-ph" }, el("b", {}, m ? `${ckMfdName(L, t)} · look` : "Look")),
    m ? el("div", { class: "ckf-looks" }, CK_STYLES.map(([v, n]) => ckLookBtn(v, n, m.style === v, () => ckeChange(() => { m.style = v; }), n))) : null,
    el("div", { class: "cke-f" }, el("span", {}, "Text size", ": ", el("b", {}, CK_TEXT[at][1])), text),
    m ? el("div", { class: "cke-opts two" }, [["arrows", "Corner arrows"], ["bezel", "Page buttons"]].map(([v, n]) => el("button", { class: m.nav === v ? "on" : "", "aria-pressed": String(m.nav === v), onclick: () => ckeChange(() => { m.nav = v; }) }, n))) : null,
    m && all.length > 1 ? el("button", { disabled: same, onclick: () => ckeChange((l) => ckLookAll(l, t)) }, same ? "✓ Every MFD has this look" : "Use this look on every MFD") : null,
    el("div", { class: "cke-two" }, size("Width", t.w, (w) => fit(w, t.h)), size("Height", t.h, (h) => fit(t.w, h))),
    el("div", { class: "cke-opts two" }, el("button", { onclick: () => add({ ...ckClone(t), id: ckId() }) }, "Copy"), el("button", { onclick: () => ckeChange((l) => { l.tiles = l.tiles.filter((o) => o !== t); CKE.sel = null; }) }, "Remove")));
}

// Open the editor (title-bar menu, Settings, the touch screen).
function openTouchEditor() {
  document.querySelector(".touch-pop")?.remove();
  ckLoad();
  go("touchedit");
}

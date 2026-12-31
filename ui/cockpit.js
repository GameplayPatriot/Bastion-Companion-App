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
  if (d.mode !== "cockpit") d.mode = "dashboard";
  const c = (d.cockpit = d.cockpit && typeof d.cockpit === "object" ? d.cockpit : {});
  if (c.auto === undefined) c.auto = true;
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
    // The SCAN page (RS scanning) came later: add it once to MFDs made before it.
    if (!m.scanAdded) { if (!m.pages.includes("scan")) m.pages.push("scan"); m.scanAdded = true; }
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

// Load once per window; the touch screen's dashboard layout moves in from the
// window's own storage the first time.
function ckLoad() {
  if (CK.loading) return CK.loading;
  CK.loading = call("touch_layouts").then((v) => {
    CK.data = v && typeof v === "object" ? v : {};
    if (!CK.data.dash) {
      try { const old = JSON.parse(localStorage.getItem("bastion.touch") || "null"); if (old && typeof old === "object") { CK.data.dash = old; ckSave(true); } } catch {}
    }
    ckFile();
    CK.loaded = true;
    ckMeasure();
    if (CK.refit) { CK.refit = false; ckSave(); }
    if (typeof TV !== "undefined" && CK.data.dash) TV.store = null; // touch.js picks it up from here now
    render();
  }).catch(() => { CK.data = CK.data || {}; ckFile(); CK.loaded = true; render(); });
  api.listen?.("touch-layouts", (e) => {
    if (e?.payload?.from === CK.from) return;
    call("touch_layouts").then((v) => { if (v && typeof v === "object") { CK.data = v; ckFile(); if (typeof TV !== "undefined") TV.store = null; CKV.dirty = true; render(); } }).catch(() => {});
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
function ckSizesFor(t) { return t.kind === "mfd" ? [[4, 4], [5, 4], [6, 5], [6, 6], [8, 6]] : [[1, 1], [2, 2], [3, 2], [4, 2], [4, 3]]; }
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
      const rows = kbRows().filter((r) => r.mode === mode && !r.unbound && r.keys && keyTxt(r.keys)).slice(0, 9);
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
      const rows = [next ? ["REFINERY", tvClock(next.left)] : null, c?.ends_at ? ["CONTRACT ENDS", tvClock((c.ends_at - Date.now()) / 1000), (c.ends_at - Date.now()) < 3600e3 ? "amb" : ""] : null,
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
  try { return typeof tvLayout === "function" && TOUCH && !!tvLayout().motion; } catch { return false; }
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
  const goPage = (id) => (e) => { e.stopPropagation(); if (o.edit) return; m.page = id; ckSave(); CKV.repaint(true); };
  const step = (d) => goPage(m.pages[(idx + d + m.pages.length) % m.pages.length]);
  const scr = el("div", { class: "ckm-scr", style: `--m-ts:${m.text || 1}` }, page.el);
  let body;
  if (m.nav === "bezel") {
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
const CKV = { root: null, grid: null, bar: null, tiles: new Map(), dirty: true, phase: "idle", seated: null, edit: false, sel: null, drawer: "tile", picker: null, pickQ: "", err: "", drag: null, size: "",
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
  const shipHere = sn.vehicle && !c.layouts["ship:" + sn.vehicle];
  setKids(CKV.bar,
    el("span", { class: "ck-seat" + (sn.locomotion === "Seated" ? " on" : "") }, "● " + seat),
    CKV.err ? el("span", { class: "ck-err" }, CKV.err) : null,
    el("span", { class: "tv-spacer" }),
    keys.map((k) => el("button", { class: "ck-chip" + (k === key ? " on" : ""), onclick: () => { if (k !== key) ckSwitch(k, null); } }, ckLayoutName(k, c.layouts[k]))),
    CKV.edit && shipHere ? el("button", { class: "ck-chip", onclick: () => { const k = "ship:" + sn.vehicle; c.layouts[k] = { name: sn.vehicle, tiles: ckClone(ckLayout("ship").tiles).map((t) => ({ ...t, id: ckId() })) }; c.current = k; ckSave(); CKV.dirty = true; render(); } }, "+ " + sn.vehicle) : null,
    el("button", { class: "ck-chip" + (CKV.edit ? " on" : ""), onclick: () => { CKV.edit = !CKV.edit; CKV.sel = null; CKV.drawer = "tile"; CKV.picker = null; CKV.dirty = true; if (CKV.edit) ckActions(); render(); } }, CKV.edit ? "✓ Done" : "✎ Edit"),
    el("button", { class: "ck-chip", title: "Back to the dashboard tabs", onclick: () => { ckFile().mode = "dashboard"; ckSave(); CKV.edit = false; render(); } }, "▦ Dashboard"));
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
  ckPaintBar();
  const size = `${innerWidth}x${innerHeight}`;
  if (size !== CKV.size) { CKV.size = size; CKV.dirty = true; ckMeasure(); }
  CKV.grid.style.setProperty("--ck-cols", CK_COLS);
  CKV.grid.style.setProperty("--m-base", ckTextBase(c));
  CKV.root.className = `ck ckx-${CKV.style || "off"} ckp-${CKV.phase}` + (CKV.edit ? " editing" : "") + (ckStill() ? " still" : "");
  if (CKV.edit || CKV.picker) { ckEditView(); return CKV.root; }
  setKids(CKV.root.querySelector(".ck-drawer-slot"));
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

// ---- Editing on the touch screen itself -----------------------------------------
// Drag a tile, or tap it and tap an empty square. The drawer changes the
// selected tile. Nothing is sent to the game while editing.
function ckEditView() {
  const c = ckFile().cockpit, L = ckLayout();
  CKV.tiles.forEach((v) => v.el.remove()); CKV.tiles.clear(); CKV.dirty = true;
  const cells = [];
  if (CKV.edit) for (let y = 0; y < CK_ROWS; y++) for (let x = 0; x < CK_COLS; x++) cells.push(el("div", { class: "ck-cell", style: `grid-column:${x + 1};grid-row:${y + 1}`, onclick: () => {
    const t = L.tiles.find((o) => o.id === CKV.sel);
    if (t && ckPlace(L.tiles, t, Math.min(x, CK_COLS - t.w), Math.min(y, CK_ROWS - t.h))) { ckSave(); render(); }
  } }));
  const tiles = L.tiles.map((t) => {
    const b = ckBuildTile(t, { edit: true });
    try { b.paint(); } catch {}
    const n = b.el;
    n.style.cssText = `grid-column:${t.x + 1}/span ${t.w};grid-row:${t.y + 1}/span ${t.h};--t-ts:${t.text || 1}`;
    if (CKV.edit) {
      n.classList.add("ed");
      if (t.id === CKV.sel) n.classList.add("sel");
      n.addEventListener("pointerdown", (e) => ckDragStart(e, t, L, CKV.grid, () => { CKV.sel = t.id; CKV.drawer = "tile"; render(); }));
    }
    return n;
  });
  CKV.grid.replaceChildren(...cells, ...tiles);
  setKids(CKV.root.querySelector(".ck-drawer-slot"), CKV.picker ? ckPicker(L) : CKV.edit ? ckDrawer(L) : null);
}

// Drag a tile around a grid with the mouse or a finger (shared with the PC editor).
function ckDragStart(e, t, L, grid, onTap) {
  if (e.button && e.button !== 0) return;
  e.preventDefault();
  const r = grid.getBoundingClientRect(), cw = r.width / CK_COLS, chh = r.height / CK_ROWS;
  const gx = (e.clientX - r.left) / cw - t.x, gy = (e.clientY - r.top) / chh - t.y;
  const start = { x: t.x, y: t.y, cx: e.clientX, cy: e.clientY }, before = ckClone(L.tiles);
  let moved = false;
  const move = (ev) => {
    if (!moved && Math.hypot(ev.clientX - start.cx, ev.clientY - start.cy) < 8) return;
    moved = true;
    const rr = grid.getBoundingClientRect();
    const x = Math.round((ev.clientX - rr.left) / (rr.width / CK_COLS) - gx), y = Math.round((ev.clientY - rr.top) / (rr.height / CK_ROWS) - gy);
    if ((x !== t.x || y !== t.y) && ckPlace(L.tiles, t, x, y)) render();
  };
  const up = () => {
    removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
    if (!moved) return onTap && onTap();
    if (t.x !== start.x || t.y !== start.y) { if (typeof CKE !== "undefined") CKE.undo.push(before); ckSave(); }
    render();
  };
  addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
}

function ckDrawer(L) {
  const c = ckFile().cockpit, t = L.tiles.find((o) => o.id === CKV.sel);
  const opt = (name, on, pick) => el("button", { class: "tvb tvo" + (on ? " on" : ""), onclick: () => { pick(); ckSave(); render(); } }, name);
  const row = (label, hint, opts, cols) => el("div", { class: "tvd-row" }, el("div", { class: "tvd-k" }, el("b", {}, label), hint ? el("span", {}, hint) : null),
    el("div", { class: "tvd-opts", style: `grid-template-columns:repeat(${cols || opts.length},minmax(0,1fr))` }, opts));
  let body;
  if (CKV.drawer === "settings") {
    body = [
      row("Switch with your seat", "The cockpit layout when you sit down, on foot when you get up. Only Bastion's screen changes", [opt("Off", !c.auto, () => { c.auto = false; }), opt("On", c.auto, () => { c.auto = true; })]),
      row("Seat transition", "What plays when it switches", CK_TRANSITIONS.map(([v, n]) => opt(n, c.transition === v, () => { c.transition = v; })), 2),
      row("Quantum travel animation", "On MFDs showing the QT page", CK_QT_ANIMS.map(([v, n]) => opt(n, c.qtAnim === v, () => { c.qtAnim = v; CKV.dirty = true; })), 3),
      row("Start from a template", `Replaces ${ckLayoutName(ckCurrentKey(), L)}`, Object.entries(CK_TEMPLATES).map(([k, [n, make]]) => opt(n, false, () => { L.tiles = ckMake(make); CKV.sel = null; })), 2),
      ckCurrentKey().startsWith("ship:") ? row("This ship's layout", "", [opt(`Delete ${L.name}`, false, () => { delete c.layouts[ckCurrentKey()]; c.current = "ship"; CKV.sel = null; })], 1) : null,
      row("Bigger changes", "The full editor on your PC: mouse, keyboard and labels", [el("button", { class: "tvb tvo", onclick: () => { api.invoke("show_main").catch(() => {}); api.emit?.("touch-go", "touchedit"); } }, "Open full editor on PC")], 1),
    ];
  } else if (t) {
    const a = t.kind === "act" ? ckActionInfo(t.action) : null;
    body = [
      el("div", { class: "tvd-head" }, el("span", {}, t.kind === "act" ? "ACTION KEY" : t.kind === "info" ? "INFO TILE" : "MFD SCREEN"),
        el("b", {}, t.kind === "act" ? t.label : t.kind === "info" ? ckInfoName(t.info) : "MFD"), el("button", { class: "tvb", onclick: () => { CKV.sel = null; render(); } }, "Done")),
      row("Size", "Squares wide × high", ckSizesFor(t).map(([w, h]) => opt(`${w} × ${h}`, t.w === w && t.h === h, () => { if (!ckPlace(L.tiles, t, Math.min(t.x, CK_COLS - w), Math.min(t.y, CK_ROWS - h), w, h)) toast("No room for that size here"); })), 5),
      t.kind === "act" ? [
        row("Action", t.action ? ckActionLabel(t.action) + (a?.category ? " · " + a.category : "") : "Not set up yet", [opt(t.action ? "Change action" : "Pick an action", false, () => { CKV.picker = t.id; CKV.pickQ = ""; ckActions(); })], 1),
        a?.holdable ? row("Hold for", "The game keeps it pressed this long, up to 10 s", CK_HOLDS.map((s) => opt(s ? s + " s" : "Tap", (t.hold || 0) === s, () => { t.hold = s; })), 6) : null,
      ] : null,
      t.kind === "info" ? row("Shows", "", CK_INFOS.map((id) => opt(ckInfoName(id), t.info === id, () => { t.info = id; })), 4) : null,
      t.kind !== "mfd" ? row("Text size", "", CK_TEXT.map(([v, n]) => opt(n, (t.text || 1) === v, () => { t.text = v; CKV.dirty = true; })), 5) : null,
      t.kind === "mfd" ? [
        row("Look", "", CK_STYLES.map(([v, n]) => opt(n, t.mfd.style === v, () => { t.mfd.style = v; })), 3),
        row("Text size", "The words on the screen", CK_TEXT.map(([v, n]) => opt(n, (t.mfd.text || 1) === v, () => { t.mfd.text = v; })), 4),
        row("Change pages with", "", [opt("Corner arrows", t.mfd.nav === "arrows", () => { t.mfd.nav = "arrows"; }), opt("Buttons top and bottom", t.mfd.nav === "bezel", () => { t.mfd.nav = "bezel"; })]),
        row("Page", "", CK_PAGES.filter((p) => t.mfd.pages.includes(p[0])).map(([v, n]) => opt(n, t.mfd.page === v, () => { t.mfd.page = v; })), 5),
      ] : null,
      row("Remove", "", [opt("Remove this tile", false, () => { L.tiles = L.tiles.filter((o) => o !== t); CKV.sel = null; })], 1),
    ];
  } else {
    body = [
      row("Add", "Tap a tile to change it, drag it to move it", [
        opt("+ Action key", false, () => { const n = ckAdd(L, ckKey("NEW KEY", "", 0, 0, 2, 2)); if (n) { CKV.sel = n.id; } else toast("No room left"); }),
        opt("+ Info tile", false, () => { const n = ckAdd(L, ckInfo("now", 0, 0, 3, 2)); if (n) CKV.sel = n.id; }),
        opt("+ MFD screen", false, () => { const n = ckAdd(L, ckMfd("ship", 0, 0, 5, 4)); if (n) CKV.sel = n.id; })]),
      row("Tidy up", "Pack the tiles neatly", [opt("Tidy up", false, () => ckTidy(L))], 1),
    ];
  }
  // The drawer moves to the other side when the tile you picked is under it.
  return el("aside", { class: "tv-drawer ck-drawer" + (t && t.x + t.w / 2 >= CK_COLS / 2 ? " left" : "") },
    el("div", { class: "tvd-top" }, el("b", {}, "Edit " + ckLayoutName(ckCurrentKey(), L)), el("button", { class: "tvb", onclick: () => { CKV.edit = false; CKV.sel = null; CKV.dirty = true; render(); } }, "Close")),
    el("div", { class: "tvd-tabs" }, [["tile", "Tiles"], ["settings", "Settings"]].map(([v, n]) => el("button", { class: "tvd-tab" + (CKV.drawer === v ? " on" : ""), onclick: () => { CKV.drawer = v; render(); } }, n))),
    el("div", { class: "tvd-body" }, body));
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
        t.action = a.name; if (t.label === "NEW KEY" || !t.label) t.label = ckActionLabel(a.name); if (!a.holdable) t.hold = 0; ckSave(); close();
      } }, ckActionLabel(a.name), el("small", { class: "ck-cat" }, (a.category || "") + (a.holdable ? " · can hold" : "")))))));
}

// First time on the touch screen: say what's new, once.
function ckIntro() {
  const d = ckFile();
  if (!CK.loaded || d.cockpit.introDone) return null;
  const done = () => { d.cockpit.introDone = true; ckSave(); render(); };
  return el("div", { class: "ck-intro", role: "dialog", "aria-label": "New: cockpit mode" },
    el("b", {}, "Want to build your own cockpit?"),
    el("span", {}, "Place action keys, info tiles and MFD screens anywhere. Keys send one game action per tap, and the screen can switch when you sit down or get up."),
    el("div", { class: "row" },
      el("button", { class: "tvb tvo on", onclick: () => { d.mode = "cockpit"; d.cockpit.introDone = true; CKV.edit = true; CKV.drawer = "tile"; ckSave(); ckActions(); render(); } }, "Open editor"),
      el("button", { class: "tvb tvo", onclick: done }, "Not now")));
}

// ---- The editor in the main window -----------------------------------------------
const CKE = { key: null, sel: null, undo: [], q: "", libQ: "" };
function ckeLayout() {
  const c = ckFile().cockpit;
  if (!CKE.key || !c.layouts[CKE.key]) CKE.key = c.current && c.layouts[c.current] ? c.current : "ship";
  return c.layouts[CKE.key];
}
function ckeChange(fn) {
  const L = ckeLayout();
  CKE.undo.push(ckClone(L.tiles)); if (CKE.undo.length > 40) CKE.undo.shift();
  fn(L); ckSave(); render();
}
function ckeUndo() { const L = ckeLayout(), prev = CKE.undo.pop(); if (prev) { L.tiles = prev; ckSave(); render(); } }

function ckEditorPage() {
  if (!CK.loaded) { ckLoad(); return el("div", { class: "card empty" }, "Loading your touch screen layouts…"); }
  if (!CK.actions && !CK.actionsBusy && !CK.actionsErr) ckActions();
  const d = ckFile(), c = d.cockpit, L = ckeLayout(), t = L.tiles.find((o) => o.id === CKE.sel) || null;
  const keys = ["ship", ...Object.keys(c.layouts).filter((k) => k.startsWith("ship:")).sort(), "foot"];
  const sn = ckSnap();
  const shipName = sn.vehicle && !c.layouts["ship:" + sn.vehicle] ? sn.vehicle : "";

  // Toolbar
  const layoutSel = el("select", { "aria-label": "Layout", onchange: (e) => { CKE.key = e.target.value; CKE.sel = null; CKE.undo = []; render(); } },
    keys.map((k) => el("option", { value: k, selected: k === CKE.key || null }, ckLayoutName(k, c.layouts[k]))));
  const addShip = el("button", { onclick: () => {
    const name = (prompt("Which ship? Its layout shows when you sit in it.", shipName || "") || "").trim();
    if (!name) return;
    const k = "ship:" + name;
    if (!c.layouts[k]) c.layouts[k] = { name, tiles: ckClone(c.layouts.ship.tiles).map((x) => ({ ...x, id: ckId() })) };
    CKE.key = k; CKE.sel = null; CKE.undo = []; ckSave(); render();
  } }, "+ Ship layout");
  const copyFrom = el("select", { "aria-label": "Copy another layout here", onchange: (e) => { const from = c.layouts[e.target.value]; if (from) ckeChange((L) => { L.tiles = ckClone(from.tiles).map((x) => ({ ...x, id: ckId() })); }); } },
    el("option", { value: "" }, "Copy from…"), keys.filter((k) => k !== CKE.key).map((k) => el("option", { value: k }, ckLayoutName(k, c.layouts[k]))));
  const toolbar = el("div", { class: "cke-bar" }, layoutSel, addShip, copyFrom,
    el("span", { class: "cke-sep" }),
    el("span", { class: "faint" }, "Start from:"), Object.entries(CK_TEMPLATES).map(([k, [n, make]]) => el("button", { onclick: () => ckeChange((L) => { L.tiles = ckMake(make); CKE.sel = null; }) }, n)),
    el("span", { class: "grow" }),
    el("button", { onclick: ckeUndo, disabled: !CKE.undo.length || null }, "↶ Undo"),
    el("button", { onclick: () => ckeChange(ckTidy) }, "Tidy up"),
    CKE.key.startsWith("ship:") ? el("button", { class: "ghost", onclick: () => { if (!confirm(`Delete the layout for ${L.name}?`)) return; delete c.layouts[CKE.key]; CKE.key = "ship"; CKE.sel = null; ckSave(); render(); } }, "Delete layout") : null);

  // Library
  const add = (tile) => ckeChange((L) => { const n = ckAdd(L, tile); if (n) CKE.sel = n.id; else toast("No room left on this layout", "error"); });
  const libSearch = el("input", { placeholder: "Find an action", value: CKE.libQ, "aria-label": "Find an action" });
  libSearch.addEventListener("input", () => { CKE.libQ = libSearch.value; const p = libSearch.selectionStart; render(); setTimeout(() => { const s = document.querySelector(".cke-lib input"); if (s) { s.focus(); s.setSelectionRange(p, p); } }, 30); });
  const acts = CKE.libQ.trim() ? ckActionsFor(null, CKE.libQ) : CK.actions || [];
  const groups = new Map();
  acts.forEach((a) => { const g = a.category || "Other"; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(a); });
  const lib = el("div", { class: "cke-lib card" },
    el("div", { class: "label" }, "Add a tile · click"),
    el("div", { class: "cke-g" }, "Screens"),
    el("button", { class: "cke-li", onclick: () => add(ckMfd("ship", 0, 0, 5, 4)) }, el("i", { class: "mfd" }), "MFD screen", el("small", {}, "5×4")),
    el("div", { class: "cke-g" }, "Info tiles"),
    CK_INFOS.map((id) => el("button", { class: "cke-li", onclick: () => add(ckInfo(id, 0, 0, 3, 2)) }, el("i", { class: "info" }), ckInfoName(id), el("small", {}, "3×2"))),
    el("div", { class: "cke-g" }, "Action keys · from the game"),
    libSearch,
    CK.actionsBusy && !CK.actions ? el("div", { class: "faint" }, "Asking the game…") : null,
    CK.actionsErr && !(CK.actions || []).length ? el("div", { class: "cke-err" }, CK.actionsErr, el("button", { class: "small", onclick: () => ckActions(true) }, "Try again")) : null,
    el("button", { class: "cke-li", onclick: () => add(ckKey("NEW KEY", "", 0, 0, 2, 2)) }, el("i", { class: "act" }), "Empty key", el("small", {}, "pick later")),
    [...groups.entries()].map(([g, list]) => [el("div", { class: "cke-g2" }, g), list.slice(0, 80).map((a) => el("button", { class: "cke-li", title: a.name, onclick: () => add({ ...ckKey(ckActionLabel(a.name), a.holdable ? "HOLD" : "", 0, 0, 2, 2), action: a.name }) }, el("i", { class: "act" }), ckActionLabel(a.name), el("small", {}, a.holdable ? "hold" : "")))]));

  // The grid
  const scr = ckScreen(c);
  const grid = el("div", { class: "cke-grid", style: `--ck-cols:${CK_COLS};--m-base:${ckTextBase(c)};aspect-ratio:${scr ? `${scr.w} / ${scr.h}` : "16 / 10"}`, tabindex: "0", "aria-label": "Layout grid. Arrow keys move the selected tile, Shift and arrows resize it, Delete removes it" });
  const cells = [];
  for (let y = 0; y < CK_ROWS; y++) for (let x = 0; x < CK_COLS; x++) cells.push(el("div", { class: "ck-cell", style: `grid-column:${x + 1};grid-row:${y + 1}`, onclick: () => { if (t) ckeChange((L) => ckPlace(L.tiles, t, Math.min(x, CK_COLS - t.w), Math.min(y, CK_ROWS - t.h))); } }));
  const tiles = L.tiles.map((tile) => {
    const b = ckBuildTile(tile, { edit: true });
    try { b.paint(); } catch {}
    b.el.style.cssText = `grid-column:${tile.x + 1}/span ${tile.w};grid-row:${tile.y + 1}/span ${tile.h};--t-ts:${tile.text || 1}`;
    b.el.classList.add("ed");
    if (tile.id === CKE.sel) b.el.classList.add("sel");
    b.el.addEventListener("pointerdown", (e) => { CKE.sel = tile.id; ckDragStart(e, tile, L, grid, () => { render(); setTimeout(() => document.querySelector(".cke-grid")?.focus(), 20); }); });
    return b.el;
  });
  grid.append(...cells, ...tiles);
  grid.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); ckeUndo(); return; }
    if (!t) return;
    const dx = { ArrowLeft: -1, ArrowRight: 1 }[e.key] || 0, dy = { ArrowUp: -1, ArrowDown: 1 }[e.key] || 0;
    if (dx || dy) { e.preventDefault(); ckeChange((L) => (e.shiftKey ? ckPlace(L.tiles, t, t.x, t.y, Math.max(1, t.w + dx), Math.max(1, t.h + dy)) : ckPlace(L.tiles, t, t.x + dx, t.y + dy))); setTimeout(() => document.querySelector(".cke-grid")?.focus(), 20); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); ckeChange((L) => { L.tiles = L.tiles.filter((o) => o !== t); CKE.sel = null; }); }
  });
  const stage = el("div", { class: "cke-stage" },
    el("div", { class: "cke-frame" }, grid),
    el("div", { class: "cke-keys faint" }, scr ? tmJoinSafe("Shaped like your touch screen", `${scr.w}×${scr.h}`, `${CK_COLS} squares wide`) : "Shaped like a 16:10 screen until the touch screen has been opened once"),
    el("div", { class: "cke-keys faint" }, "Drag to move · click a tile then a square · ", el("kbd", {}, "←↑→↓"), " nudge · ", el("kbd", {}, "Shift"), "+arrows resize · ", el("kbd", {}, "Del"), " remove · ", el("kbd", {}, "Ctrl Z"), " undo"));

  // Selected tile
  const num = (label, v, set) => el("label", { class: "cke-num" }, label, el("input", { type: "number", min: 1, max: 16, value: v, onchange: (e) => set(Math.max(1, +e.target.value || 1)) }));
  let props;
  if (!t) props = el("div", { class: "faint" }, "Click a tile to change it, or add one from the list.");
  else {
    const a = t.kind === "act" ? ckActionInfo(t.action) : null;
    const actSel = t.kind === "act" ? el("select", { "aria-label": "Action", onchange: (e) => ckeChange(() => { t.action = e.target.value; const i = ckActionInfo(t.action); if (!i?.holdable) t.hold = 0; if (t.label === "NEW KEY" && t.action) t.label = ckActionLabel(t.action); }) },
      el("option", { value: "" }, "Not set up yet"),
      t.action && !ckActionInfo(t.action) ? el("option", { value: t.action, selected: true }, ckActionLabel(t.action) + " (not in the game's list right now)") : null,
      ckActionsFor(t).map((x) => el("option", { value: x.name, selected: x.name === t.action || null }, `${ckActionLabel(x.name)}${x.category ? " · " + x.category : ""}`))) : null;
    props = [
      el("div", { class: "cke-kind" }, t.kind === "act" ? "Action key · sends one game action per tap" : t.kind === "info" ? "Info tile · only shows game info" : "MFD screen · pages of game info"),
      t.kind === "act" ? [
        el("label", { class: "cke-f" }, "Label on the key", el("input", { value: t.label, maxlength: 24, onchange: (e) => ckeChange(() => { t.label = (e.target.value || "KEY").toUpperCase().slice(0, 24); }) })),
        el("label", { class: "cke-f" }, "Action", actSel),
        a?.holdable ? el("label", { class: "cke-f" }, `Hold for ${t.hold ? t.hold + " s" : ": tap"}`, el("input", { type: "range", min: 0, max: 10, step: 1, value: t.hold || 0, onchange: (e) => ckeChange(() => { t.hold = +e.target.value; }) })) : null,
      ] : null,
      t.kind === "info" ? el("label", { class: "cke-f" }, "Shows", el("select", { onchange: (e) => ckeChange(() => { t.info = e.target.value; }) }, CK_INFOS.map((id) => el("option", { value: id, selected: id === t.info || null }, ckInfoName(id))))) : null,
      t.kind !== "mfd" ? el("label", { class: "cke-f" }, "Text size", el("select", { onchange: (e) => ckeChange(() => { t.text = +e.target.value; }) }, CK_TEXT.map(([v, n]) => el("option", { value: String(v), selected: v === (t.text || 1) || null }, n)))) : null,
      t.kind === "mfd" ? [
        el("label", { class: "cke-f" }, "Look", el("select", { onchange: (e) => ckeChange(() => { t.mfd.style = e.target.value; }) }, CK_STYLES.map(([v, n]) => el("option", { value: v, selected: v === t.mfd.style || null }, n)))),
        el("label", { class: "cke-f" }, "Text size", el("select", { onchange: (e) => ckeChange(() => { t.mfd.text = +e.target.value; }) }, CK_TEXT.map(([v, n]) => el("option", { value: String(v), selected: v === (t.mfd.text || 1) || null }, n)))),
        el("label", { class: "cke-f" }, "Change pages with", el("select", { onchange: (e) => ckeChange(() => { t.mfd.nav = e.target.value; }) }, [["arrows", "Corner arrows"], ["bezel", "Buttons top and bottom"]].map(([v, n]) => el("option", { value: v, selected: v === t.mfd.nav || null }, n)))),
        el("div", { class: "cke-f" }, "Pages it cycles through", el("div", { class: "cke-pages" }, CK_PAGES.map(([v, n]) => el("button", { class: "small" + (t.mfd.pages.includes(v) ? " on" : ""), onclick: () => ckeChange(() => {
          const on = t.mfd.pages.includes(v);
          if (on && t.mfd.pages.length > 1) t.mfd.pages = t.mfd.pages.filter((p) => p !== v); else if (!on) t.mfd.pages = CK_PAGES.map((p) => p[0]).filter((p) => p === v || t.mfd.pages.includes(p));
          if (!t.mfd.pages.includes(t.mfd.page)) t.mfd.page = t.mfd.pages[0];
        }) }, n)))),
        el("label", { class: "cke-f" }, "First page", el("select", { onchange: (e) => ckeChange(() => { t.mfd.page = e.target.value; }) }, t.mfd.pages.map((v) => el("option", { value: v, selected: v === t.mfd.page || null }, CK_PAGES.find((p) => p[0] === v)[1])))),
      ] : null,
      el("div", { class: "row", style: "gap:8px" }, num("Width", t.w, (w) => ckeChange((L) => { if (!ckPlace(L.tiles, t, Math.min(t.x, CK_COLS - w), t.y, w, t.h)) toast("No room for that size", "error"); })),
        num("Height", t.h, (h) => ckeChange((L) => { if (!ckPlace(L.tiles, t, t.x, Math.min(t.y, CK_ROWS - h), t.w, h)) toast("No room for that size", "error"); }))),
      el("div", { class: "row", style: "gap:8px" },
        el("button", { class: "grow", onclick: () => ckeChange((L) => { L.tiles = L.tiles.filter((o) => o !== t); CKE.sel = null; }) }, "Remove"),
        el("button", { class: "grow", onclick: () => ckeChange((L) => { const n = ckAdd(L, { ...ckClone(t), id: ckId() }); if (n) CKE.sel = n.id; else toast("No room for a copy", "error"); }) }, "Duplicate")),
    ];
  }
  const seg2 = (opts, cur, pick) => el("div", { class: "cke-seg" }, opts.map(([v, n]) => el("button", { class: "small" + (cur === v ? " on" : ""), onclick: () => { pick(v); ckSave(); render(); } }, n)));
  const side = el("div", { class: "cke-side" },
    el("div", { class: "card" }, el("div", { class: "label" }, "Selected tile"), el("div", { class: "cke-sel" }, t ? (t.kind === "act" ? t.label : t.kind === "info" ? ckInfoName(t.info) : "MFD · " + CK_PAGES.find((p) => p[0] === t.mfd.page)[1]) : "Nothing selected"), props),
    el("div", { class: "card" }, el("div", { class: "label" }, "Touch screen"),
      el("div", { class: "cke-f" }, "Shows", seg2([["dashboard", "Dashboard tabs"], ["cockpit", "Cockpit"]], d.mode, (v) => { d.mode = v; })),
      el("div", { class: "row", style: "justify-content:space-between" }, el("span", {}, "Switch with your seat"), switchEl(!!c.auto, "Switch layouts when you sit down or get up", (v) => { c.auto = v; ckSave(); })),
      el("div", { class: "cke-f" }, "Seat transition", seg2(CK_TRANSITIONS, c.transition, (v) => { c.transition = v; })),
      el("div", { class: "cke-f" }, "Quantum travel animation", seg2(CK_QT_ANIMS, c.qtAnim, (v) => { c.qtAnim = v; })),
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));line-height:1.45" }, "Changes show on the touch screen as you make them and save by themselves. Next time Bastion starts, your layouts, MFD looks and pages come back as you left them.")),
    el("div", { class: "card cke-rule" }, "Action keys send one game action per tap through CIG's official Game Telemetry Actions (turn them on in the game's options). Bastion never repeats, chains or times them, and never presses keys on your PC. Info tiles and MFDs only show information."));

  return el("div", { class: "cke" },
    head("Touch screen layouts", "Build your cockpit with the mouse · changes show live on the touch screen",
      el("button", { onclick: () => go(S.prevPage && S.prevPage !== "touchedit" ? S.prevPage : "dashboard") }, "← Back"),
      el("button", { class: "primary", onclick: () => { ckSave(true); go(S.prevPage && S.prevPage !== "touchedit" ? S.prevPage : "dashboard"); } }, "Done")),
    toolbar,
    el("div", { class: "cke-main" }, lib, stage, side));
}

// Open the editor (title-bar menu, Settings, the touch screen).
function openTouchEditor() {
  document.querySelector(".touch-pop")?.remove();
  ckLoad();
  go("touchedit");
}

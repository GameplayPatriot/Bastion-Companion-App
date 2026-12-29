// ---------------------------------------------------------------------------
// Touch screen (touch.html): a full-screen dashboard for a second display such
// as a touch strip, tablet or touch monitor. It fits any screen: panels fill a
// grid sized from the window and the chosen touch size, in the player's order,
// and anything that doesn't fit moves to another page of the same tab.
// Everything here only shows what Bastion already knows. Nothing is sent to
// the game, and the window never takes focus from it.
// Loaded before app.js; uses its helpers (el, S, fmt, call, render…) when drawing.
// ---------------------------------------------------------------------------
const TV_KEY = "bastion.touch";
const TV_SIZES = { Standard: 1, Large: 1.25, "Extra large": 1.5 };
const TV_TEXT = { Same: 1, Larger: 1.15, Largest: 1.3 };
const TV_PAGE_PRESETS = ["Combat", "Salvage", "Exploring", "Hauling", "Social"];
// What each activity the game reports switches to (if that tab exists).
const TV_ACTIVITY = { Mining: "Mining", Salvage: "Salvage", Combat: "Combat", Turret: "Combat", Missiles: "Combat", Flight: "Flying", Quantum: "Flying", Refuel: "Flying", Scanning: "Exploring" };

function tvDefault() {
  return {
    pages: [
      { name: "Flying", panels: [["now", "wide", "all"], ["qt", "small", "all"], ["ship", "tall", "all"], ["contract", "small", "all"], ["wallet", "small", "all"], ["kills", "small", "all"]] },
      { name: "Mining", panels: [["ship", "small", "all"], ["refinery", "wide", "all"], ["wallet", "small", "all"], ["session", "small", "all"], ["vitals", "small", "all"]] },
      { name: "Trading", panels: [["route", "wide", "all"], ["wallet", "small", "all"], ["tx", "small", "all"], ["contract", "small", "all"], ["apps", "wide", "all"]] },
    ],
    touch: "Standard", text: "Same", hand: "Right", nav: "Auto", density: "Comfortable", corners: "Rounded", outlines: true,
    theme: "app", hc: false, cb: false, motion: false, bold: false, lock: false, autoPage: false,
  };
}

// Layouts are kept per screen size, so a touch strip and a tablet each keep their own.
const TV = { store: null, key: "", u: { page: 0, sub: 0, edit: false, sel: null, drawer: null, unlockAt: 0 }, wired: false, wasLive: null, doing: null, cfg: null };
function tvStore() {
  if (!TV.store) {
    // Saved in Bastion's data folder (cockpit.js loads it); the window's own
    // storage is only used until that has loaded, and as a spare copy.
    if (typeof CK !== "undefined" && CK.loaded && CK.data?.dash && typeof CK.data.dash === "object") TV.store = CK.data.dash;
    else try { TV.store = JSON.parse(localStorage.getItem(TV_KEY) || "null"); } catch { TV.store = null; }
    if (!TV.store || typeof TV.store !== "object") TV.store = { screens: {}, last: "" };
    TV.store.screens = TV.store.screens || {};
  }
  return TV.store;
}
function tvLayout() {
  const st = tvStore(), key = `${innerWidth}x${innerHeight}`;
  if (!st.screens[key]) st.screens[key] = JSON.parse(JSON.stringify(st.screens[st.last] || tvDefault()));
  const L = st.screens[key];
  for (const [k, v] of Object.entries(tvDefault())) if (L[k] === undefined) L[k] = v;
  if (!Array.isArray(L.pages) || !L.pages.length) L.pages = tvDefault().pages;
  TV.key = key;
  return L;
}
function tvSave() {
  const st = tvStore();
  st.last = TV.key;
  try { localStorage.setItem(TV_KEY, JSON.stringify(st)); } catch {}
  if (typeof CK !== "undefined" && CK.loaded) { CK.data.dash = st; ckSave(); }
  render();
}

// ---- What each panel shows -------------------------------------------------
const pct01 = (v) => (v == null || isNaN(v) ? null : Math.max(0, Math.min(100, Math.round(v * 100))));
function tvDist(m) {
  if (m == null) return "";
  return m >= 1e9 ? `${(m / 1e9).toFixed(1)} Gm` : m >= 1e6 ? `${(m / 1e6).toFixed(1)} Mm` : m >= 1e3 ? `${Math.round(m / 1e3)} km` : `${Math.round(m)} m`;
}
function tvClock(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
function tvSession() {
  const se = S.state?.session || {}, live = !!se.live;
  const started = se.started_at ? new Date(se.started_at).getTime() : null;
  const endAt = live ? Date.now() : se.last_at ? new Date(se.last_at).getTime() : started;
  const mins = started ? Math.max(0, (endAt - started) / 60e3) : null;
  const since = se.started_at || new Date().toISOString();
  const sk = (S.kills || []).filter((k) => k.at >= since);
  return { live, mins, kills: sk.filter((k) => k.kind === "kill" || k.kind === "ship_kill").length, deaths: sk.filter((k) => isDeath(k)).length, last: sk.slice().sort((a, b) => (a.at < b.at ? 1 : -1))[0] };
}

const TV_PANELS = {
  now: ["Location", () => {
    const s = S.state?.snapshot || {}, loc = s.location || [];
    return { lab: "NOW", bigSm: loc.length ? "location" : "", subSm: "location", big: loc.length ? loc[loc.length - 1] : "Location not known yet", sub: loc.length > 1 ? loc.slice(0, -1).slice(-2).join(" › ") : s.jurisdiction || "",
      chips: [s.armistice === true ? ["Armistice", "good"] : null, s.armistice === false ? ["Weapons free", "bad"] : null, s.jurisdiction && loc.length > 1 ? [s.jurisdiction, "", "location"] : null].filter(Boolean) };
  }],
  qt: ["Quantum", () => {
    const s = S.state?.snapshot || {}, q = s.ship?.quantum || {};
    const dest = q.destination || s.qt_destination || "";
    const fuel = pct01(s.ship?.quantum_fuel);
    const busy = q.eta_s != null && q.eta_s > 0;
    return { lab: "QUANTUM", subSm: dest ? "quantum" : "", big: busy ? tvClock(q.eta_s) : q.state || (dest ? "Route set" : "Idle"), num: busy,
      sub: [dest ? (busy ? "to " : "") + dest : "", tvDist(q.left_m)].filter(Boolean).join(" · ") || (s.ship ? "" : "Needs the game's telemetry"),
      bars: fuel != null ? [["QT fuel", fuel, "qt"]] : [] };
  }],
  ship: ["Ship", () => {
    const s = S.state?.snapshot || {}, sh = s.ship || {};
    const bars = [["Shields", pct01(sh.shields), "shield"], ["Hull", pct01(sh.hull), "good"], ["Hydrogen", pct01(sh.hydrogen), "warn"]].filter((b) => b[1] != null);
    return { lab: "SHIP", bigSm: s.vehicle ? "ship" : "", big: s.vehicle || s.locomotion || "On foot", sub: s.ship ? (sh.landed ? "Landed" : sh.speed != null ? `${fmt(sh.speed)} m/s` : "") : (s.vehicle ? "Shields and hull need the game's telemetry" : ""),
      bars, chips: [sh.mode ? [sh.mode, "acc"] : null, sh.landed ? ["Landed", ""] : null].filter(Boolean) };
  }],
  contract: ["Contract", () => {
    const c = S.state?.snapshot?.contract;
    if (!c) return { lab: "CONTRACT", big: "No contract tracked", sub: "Track one in the game's contract manager" };
    const p = c.total ? Math.round(((c.done || 0) / c.total) * 100) : null;
    return { lab: c.total ? `CONTRACT · ${Math.min(c.total, (c.done || 0) + 1)} OF ${c.total}` : "CONTRACT", big: c.title || "Contract", sub: c.objective || "", subSm: "places", bars: p != null ? [["Progress", p, "warn"]] : [] };
  }],
  wallet: ["Wallet", () => {
    const s = S.state?.snapshot || {}, net = S.state?.session_net;
    return { lab: "WALLET", bigSm: "money", subSm: "money", big: s.uec_balance != null ? fmt(s.uec_balance) : "—", num: true, sub: net != null ? `${signed(net)} this session` : "aUEC", subTone: net > 0 ? "good" : net < 0 ? "bad" : "" };
  }],
  kills: ["Kill feed", () => {
    const x = tvSession();
    const who = (k) => (k.kind === "kill" || k.kind === "ship_kill" ? (k.victim_npc ? "NPC" : k.victim) : `Killed by ${k.killer_npc ? "an NPC" : k.killer}`);
    return { lab: "KILL FEED", big: `${x.kills} kill${x.kills === 1 ? "" : "s"} · ${x.deaths} death${x.deaths === 1 ? "" : "s"}`, sub: x.last ? "Last: " + who(x.last) : "Nothing this session" };
  }],
  session: ["This session", () => {
    const x = tvSession(), net = S.state?.session_net;
    const hr = x.mins > 5 && net != null ? Math.round(net / (x.mins / 60)) : null;
    return { lab: x.live ? "THIS SESSION" : "LAST SESSION", subSm: hr != null ? "money" : "", big: x.mins != null ? fmtDur(x.mins) : "—", num: true, sub: hr != null ? `${signed(hr)} aUEC an hour` : x.live ? "In game" : "Not in game" };
  }],
  tx: ["Last transaction", () => {
    const t = (S.txs || [])[S.txs?.length - 1];
    return t ? { lab: "LAST TRANSACTION", bigSm: "money", subSm: t.note ? "" : "location", big: signed(t.delta), num: true, tone: t.delta > 0 ? "good" : t.delta < 0 ? "bad" : "", sub: t.note || t.location || "" }
      : { lab: "LAST TRANSACTION", big: "None yet", sub: "" };
  }],
  refinery: ["Refinery jobs", () => {
    const now = Date.now() / 1000, jobs = (S.refJobs || []).filter((j) => j.started_at + j.minutes * 60 > now - 3600);
    const running = jobs.filter((j) => j.started_at + j.minutes * 60 > now).sort((a, b) => a.started_at + a.minutes * 60 - (b.started_at + b.minutes * 60));
    const ready = jobs.length - running.length;
    const left = (j) => (j.started_at + j.minutes * 60 - now) / 60;
    return { lab: "REFINERY JOBS", big: running.length ? `${running.length} running` : ready ? `${ready} ready` : "No jobs", sub: running[0] ? `Next ready in ${fmtDur(left(running[0]))} at ${running[0].terminal || "the refinery"}` : ready ? "Pick them up at the refinery" : "Track jobs in Refinery",
      bars: running.slice(0, 3).map((j, i) => [`Job ${i + 1}`, Math.max(0, Math.min(100, Math.round(((now - j.started_at) / (j.minutes * 60)) * 100))), "good"]) };
  }],
  route: ["Route planner", () => {
    const open = (typeof RT !== "undefined" ? RT.missions : []).filter((m) => !RT.done?.[m.id]);
    const m = open[0], leg = m?.legs?.find((l) => l.to) || null;
    return m ? { lab: `ROUTE · ${open.length} MISSION${open.length === 1 ? "" : "S"}`, big: leg ? `To ${leg.to}` : m.name || "Mission", sub: [m.name, leg?.cargo ? `${leg.scu || ""} SCU ${leg.cargo}`.trim() : ""].filter(Boolean).join(" · ") }
      : { lab: "ROUTE", big: "No route planned", sub: "Plan one in Route planner", tap: "routes" };
  }],
  vitals: ["Vitals", () => {
    const v = S.state?.snapshot?.vitals || {};
    const p = (o) => (o && o.max ? Math.round((o.current / o.max) * 100) : null);
    const bars = [["Health", p(v.health), "good"], ["Oxygen", p(v.oxygen), "shield"], ["Hunger", p(v.hunger), "warn"], ["Thirst", p(v.thirst), "warn"]].filter((b) => b[1] != null);
    return { lab: "VITALS", big: bars.length ? `Health ${bars[0][1]}%` : "No readings", sub: bars.length ? "" : "Needs the game's telemetry", bars: bars.slice(1) };
  }],
  game: ["Game", () => {
    const g = S.state?.snapshot?.game || {}, d = g.debug || {};
    return { lab: "GAME", big: g.state || (tvSession().live ? "In game" : "Not running"), sub: [d.fps != null ? `${Math.round(d.fps)} fps` : "", d.ping != null ? `${Math.round(d.ping)} ms ping` : "", d.shard || ""].filter(Boolean).join(" · ") };
  }],
  clock: ["Clock", () => {
    const se = S.state?.session || {};
    return { lab: "CLOCK", big: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), num: true, sub: se.started_at && se.live ? `Session started ${new Date(se.started_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "" };
  }],
  timers: ["Timers", () => {
    const list = typeof tmSorted === "function" ? tmSorted() : [];
    const run = list.filter((t) => !tmDone(t) && !tmPaused(t));
    return { lab: "TIMERS", big: run[0] ? tmClock(tmLeft(run[0])) : list.some((t) => tmDone(t)) ? "Done" : "No timers", num: !!run[0], sub: run[0] ? run[0].name : "Tap a time to start one",
      node: (editing) => tvTimers(list, editing) };
  }],
  calc: ["Calculator", () => ({ lab: "CALCULATOR", node: (editing) => tvCalc(editing) })],
  apps: ["Quick apps", () => ({ lab: "OPEN IN BASTION", big: "", sub: "", apps: [["Commodities", "market"], ["Refinery", "refinery"], ["Route planner", "routes"], ["Cargo grids", "cargo"], ["Kill feed", "kills"], ["Hangar", "hangar"]] })],
};

// Timers panel: the next few timers (tap to pause or resume, ✕ to remove) and quick starts.
function tvTimers(list, editing) {
  const stop = (fn) => (e) => { e.stopPropagation(); if (!editing) fn(); };
  return el("div", { class: "tvp-timers" },
    list.slice(0, 3).map((t) => {
      const done = tmDone(t), paused = tmPaused(t);
      return el("div", { class: "tvp-tm" + (done ? " done" : paused ? " paused" : "") },
        el("button", { class: "tvp-tm-main", onclick: stop(() => tmAct(t.id, done ? "restart" : paused ? "resume" : "pause")), "aria-label": done ? `Restart ${t.name}` : paused ? `Resume ${t.name}` : `Pause ${t.name}` },
          el("span", { class: "tvp-tm-name", "data-no-tr": "" }, t.name), el("b", { class: "num" }, done ? "Done" : (paused ? "⏸ " : "") + tmClock(tmLeft(t)))),
        el("button", { class: "tvb x", "aria-label": `Remove ${t.name}`, onclick: stop(() => tmAct(t.id, "remove")) }, "✕"));
    }),
    el("div", { class: "tvp-tm-quick" }, [[5, "+5m"], [10, "+10m"], [15, "+15m"], [30, "+30m"], [60, "+1h"]].map(([m, l]) =>
      el("button", { class: "tvb", onclick: stop(() => tmAdd(`${m < 60 ? m + " min" : "1 h"}`, m * 60)) }, l))));
}

// Calculator panel: the same calculator as the main window, keys only.
const TVC = { expr: "", last: null };
function tvCalc(editing) {
  const r = calcTry(TVC.expr);
  const shown = TVC.expr ? (r.v != null ? calcFmt(r.v) : r.err || TVC.expr) : TVC.last != null ? calcFmt(TVC.last) : "0";
  const press = (k) => (e) => {
    e.stopPropagation();
    if (editing) return;
    const res = calcKey(TVC.expr, k);
    if (res.done != null) { calcRemember(res.from, res.done); TVC.last = res.done; }
    TVC.expr = res.expr;
    render();
  };
  return el("div", { class: "tvp-calc" },
    el("div", { class: "tvp-calc-expr num" }, TVC.expr || " "),
    el("div", { class: "tvp-calc-out num" + (r.err ? " err" : "") }, shown),
    el("div", { class: "tvp-calc-keys" }, CALC_KEYS.map(([label, k]) =>
      el("button", { class: "tvb" + (k === "eq" ? " eq" : /[÷×−+%]/.test(label) ? " op" : ""), "aria-label": { clear: "Clear", back: "Delete", eq: "Equals" }[k] || label, onclick: press(k || label) }, label))));
}

// Open a page of the main window (Quick apps).
function tvGo(page) {
  api.invoke("show_main").catch(() => {});
  api.emit?.("touch-go", page);
}

// ---- Drawing ----------------------------------------------------------------
function tvWire() {
  if (TV.wired) return;
  TV.wired = true;
  let t = 0;
  addEventListener("resize", () => { clearTimeout(t); t = setTimeout(render, 120); });
  // Clocks and countdowns tick while nothing else changes.
  setInterval(() => { if (!TV.u.drawer && !TV.u.edit && !(typeof CKV !== "undefined" && (CKV.edit || CKV.picker))) render(); }, 1000);
  call("get_settings").then((s) => { TV.cfg = s.touch || {}; }).catch(() => {});
  if (typeof tmWire === "function") tmWire(() => render());
  if (typeof ckLoad === "function") ckLoad();
  setInterval(() => call("get_settings").then((s) => { TV.cfg = s.touch || {}; }).catch(() => {}), 60e3);
}

// Things that follow the game: switching tab by activity, closing with the game.
function tvFollowGame(L) {
  const live = !!S.state?.session?.live;
  if (TV.wasLive === true && !live && TV.cfg?.close_with_game) api.invoke("set_touch", { on: false }).catch(() => {});
  TV.wasLive = live;
  const doing = S.state?.snapshot?.doing || null;
  if (doing !== TV.doing) {
    TV.doing = doing;
    const want = doing && L.autoPage ? TV_ACTIVITY[doing] : null;
    const i = want ? L.pages.findIndex((p) => p.name === want) : -1;
    if (i >= 0) { TV.u.page = i; TV.u.sub = 0; }
  }
}

function touchView() {
  tvWire();
  // Cockpit mode: free layouts with action keys and MFD screens (cockpit.js).
  if (typeof CK !== "undefined" && CK.loaded && ckFile().mode === "cockpit") {
    const appTheme0 = S.state?.theme || localStorage.getItem("bastion.theme") || "default";
    document.documentElement.dataset.theme = appTheme0;
    return ckView();
  }
  const L = tvLayout(), U = TV.u;
  tvFollowGame(L);
  // Theme: the app's, unless this screen has its own.
  const appTheme = S.state?.theme || localStorage.getItem("bastion.theme") || "default";
  document.documentElement.dataset.theme = L.theme === "app" ? appTheme : L.theme;

  if (U.page >= L.pages.length) U.page = 0;
  const page = L.pages[U.page];
  const list = page.panels.filter((p) => TV_PANELS[p[0]]);
  const editing = U.edit && !L.lock;
  if (!editing) U.sel = null;

  const W = innerWidth, H = innerHeight;
  const em = 16 * (TV_SIZES[L.touch] || 1), tm = TV_TEXT[L.text] || 1, pem = em * tm;
  const rail = L.nav === "Side" || (L.nav === "Auto" && W / H >= 2.2);
  const navW = rail ? 7 * em : 0, navH = rail ? 0 : 4.75 * em;
  const comp = L.density === "Compact", pad = (comp ? 0.45 : 0.75) * em, gap = (comp ? 0.4 : 0.75) * em;
  const aw = W - navW - pad * 2, ah = H - navH - pad * 2;
  const cols = Math.max(1, Math.floor((aw + gap) / (16 * pem + gap)));
  const rows = Math.max(1, Math.floor((ah + gap) / ((comp ? 9.5 : 10.5) * pem + gap)));
  const slots = cols * rows;
  const cost = (sz) => ((sz === "wide" && cols > 1) || (sz === "tall" && rows > 1) ? 2 : 1);
  const chunks = [];
  let cur = [], used = 0;
  list.forEach((p) => { const c = cost(p[1]); if (used + c > slots && cur.length) { chunks.push(cur); cur = []; used = 0; } cur.push(p); used += c; });
  if (cur.length || !chunks.length) chunks.push(cur);
  if (U.sub >= chunks.length) U.sub = chunks.length - 1;
  const shown = chunks[U.sub], subs = chunks.length;
  const usedHere = shown.reduce((a, p) => a + cost(p[1]), 0);
  const addTile = editing && U.sub === subs - 1 && usedHere < slots;
  const rowsUsed = editing ? rows : Math.max(1, Math.min(rows, Math.ceil(usedHere / cols)));

  const move = (i, d) => { const j = i + d; if (j < 0 || j >= page.panels.length) return; [page.panels[i], page.panels[j]] = [page.panels[j], page.panels[i]]; U.sel = j; tvSave(); };
  const panels = shown.map((p) => {
    const idx = page.panels.indexOf(p), [id, size, detail] = p, d = TV_PANELS[id][1]() || {};
    const sel = editing && U.sel === idx;
    const more = (detail || "all") === "all", subOn = detail !== "number";
    const span = (size === "wide" && cols > 1 ? "grid-column:span 2;" : "") + (size === "tall" && rows > 1 ? "grid-row:span 2;" : "");
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    return el("div", { class: "tvp" + (sel ? " sel" : editing ? " ed" : ""), style: span,
      onclick: editing ? () => { U.sel = idx; U.drawer = "Panels"; render(); } : d.tap ? () => tvGo(d.tap) : null },
      el("div", { class: "tvp-lab" }, d.lab),
      d.big ? el("div", { class: "tvp-big" + (d.num ? " num" : "") + (d.tone ? " " + d.tone : ""), ...(d.bigSm ? smA(d.bigSm) : {}) }, d.big) : null,
      subOn && d.sub ? el("div", { class: "tvp-sub " + (d.subTone || ""), ...(d.subSm ? smA(d.subSm) : {}) }, d.sub) : null,
      more ? (d.bars || []).map(([l, v, c]) => el("div", { class: "tvp-bar" }, el("span", {}, l), el("span", { class: "tr" }, el("i", { style: `width:${v}%;background:var(--tv-${c})` })), el("b", {}, v + "%"))) : null,
      more && d.chips?.length ? el("div", { class: "tvp-chips" }, d.chips.map(([t, tone, sm]) => el("span", { class: "tvp-chip " + (tone || ""), ...(sm ? smA(sm) : {}) }, (L.cb && tone ? "✓ " : "") + t))) : null,
      d.node ? d.node(editing) : null,
      d.apps ? el("div", { class: "tvp-apps" }, d.apps.map(([t, pg]) => el("button", { class: "tvb", onclick: editing ? null : stop(() => tvGo(pg)) }, t))) : null,
      sel ? el("div", { class: "tvp-tools" },
        el("button", { class: "tvb", "aria-label": "Move earlier", onclick: stop(() => move(idx, -1)) }, "‹"),
        el("button", { class: "tvb", "aria-label": "Change size", onclick: stop(() => { p[1] = { small: "wide", wide: "tall", tall: "small" }[size] || "small"; tvSave(); }) }, { small: "▭", wide: "▯", tall: "▢" }[size] || "▭"),
        el("button", { class: "tvb", "aria-label": "Move later", onclick: stop(() => move(idx, 1)) }, "›"),
        el("button", { class: "tvb x", "aria-label": "Remove", onclick: stop(() => { page.panels.splice(idx, 1); U.sel = null; tvSave(); }) }, "✕")) : null,
      editing && !sel ? el("span", { class: "tvp-grip", "aria-hidden": "true" }, "⠿") : null);
  });

  const main = el("div", { class: "tv-main", style: `padding:${pad}px;gap:${gap}px;grid-template-columns:repeat(${cols},minmax(0,1fr));grid-template-rows:repeat(${rowsUsed},minmax(0,1fr))` },
    panels,
    addTile ? el("button", { class: "tv-add", onclick: () => { U.sel = null; U.drawer = "Panels"; render(); } }, "+ Add panel") : null,
    !list.length && !editing ? el("div", { class: "tv-empty" }, "No panels on this tab yet. Tap ✎ to add some.") : null);

  const lockArmed = Date.now() - U.unlockAt < 3000;
  const editBtn = L.lock
    ? el("button", { class: "tv-tab tv-edit", onclick: () => { if (lockArmed) { L.lock = false; U.unlockAt = 0; tvSave(); } else { U.unlockAt = Date.now(); render(); setTimeout(render, 3100); } } }, lockArmed ? "Tap again" : "🔒")
    : el("button", { class: "tv-tab tv-edit" + (editing ? " on" : ""), onclick: () => { U.edit = !U.edit; U.sel = null; U.drawer = U.edit ? U.drawer : null; render(); } }, editing ? "✓ Done" : "✎ Edit");
  const nav = el("nav", { class: "tv-nav " + (rail ? "rail" : "bar") },
    L.pages.map((pg, i) => el("button", { class: "tv-tab" + (i === U.page ? " on" : ""), onclick: () => { U.page = i; U.sub = 0; U.sel = null; render(); } }, el("i"), pg.name)),
    el("span", { class: "tv-spacer" }),
    el("div", { class: "tv-pager" + (subs > 1 ? "" : " off") },
      el("button", { class: "tvb", "aria-label": "Previous", onclick: () => { U.sub = (U.sub + subs - 1) % subs; render(); } }, "‹"),
      el("span", { class: "tv-dots" }, Array.from({ length: subs }, (_, i) => el("i", { class: i === U.sub ? "on" : "" }))),
      el("button", { class: "tvb", "aria-label": "Next", onclick: () => { U.sub = (U.sub + 1) % subs; render(); } }, "›")),
    editing ? el("button", { class: "tv-tab tv-edit" + (U.drawer ? " on" : ""), onclick: () => { U.drawer = U.drawer ? null : "Look"; U.sel = null; render(); } }, "⚙ Options") : null,
    !editing && typeof CK !== "undefined" && CK.loaded ? el("button", { class: "tv-tab tv-edit", title: "Your own cockpit: action keys and MFD screens", onclick: () => { ckFile().mode = "cockpit"; ckSave(); render(); } }, "◫ Cockpit") : null,
    editBtn);

  const flags = ["tv", rail ? "is-rail" : "is-bar", L.hand === "Left" ? "left" : "", L.hc ? "hc" : "", L.cb ? "cb" : "", L.corners === "Square" ? "square" : "",
    L.outlines ? "" : "nolines", L.bold ? "bold" : "", L.motion ? "still" : "", editing ? "editing" : ""].filter(Boolean).join(" ");
  return el("div", { class: flags, style: `font-size:${em}px;--tm:${tm}` }, main, nav, editing && U.drawer ? tvDrawer(L, page) : null, !editing && typeof ckIntro === "function" ? ckIntro() : null);
}

// ---- Customising (on the touch screen itself; no typing needed) -------------
function tvDrawer(L, page) {
  const U = TV.u;
  const opt = (name, on, pick, extra) => el("button", { class: "tvb tvo" + (on ? " on" : ""), onclick: () => { pick(); tvSave(); } }, extra || null, name);
  const row = (label, hint, opts, cols) => el("div", { class: "tvd-row" },
    el("div", { class: "tvd-k" }, el("b", {}, label), hint ? el("span", {}, hint) : null),
    el("div", { class: "tvd-opts", style: `grid-template-columns:repeat(${cols || opts.length},minmax(0,1fr))` }, opts));
  const seg = (label, hint, key, names) => row(label, hint, names.map((n) => opt(n, L[key] === n, () => { L[key] = n; U.sub = 0; })));
  const yes = (label, hint, key) => row(label, hint, [opt("Off", !L[key], () => { L[key] = false; }), opt("On", !!L[key], () => { L[key] = true; })]);

  const sel = U.sel != null ? page.panels[U.sel] : null;
  let body = [];
  if (U.drawer === "Panels" && sel) {
    const [id, size, detail] = sel;
    body = [
      el("div", { class: "tvd-head" }, el("span", {}, "EDITING PANEL"), el("b", {}, TV_PANELS[id][0]), el("button", { class: "tvb", onclick: () => { U.sel = null; render(); } }, "Done")),
      row("Size", "Wide takes two columns, Tall two rows", [["small", "Normal"], ["wide", "Wide"], ["tall", "Tall"]].map(([v, n]) => opt(n, size === v, () => { sel[1] = v; }))),
      row("Detail", "How much the panel shows", [["number", "Number only"], ["line", "Number + line"], ["all", "Everything"]].map(([v, n]) => opt(n, (detail || "all") === v, () => { sel[2] = v; }))),
      row("Position", `${U.sel + 1} of ${page.panels.length} on ${page.name}`, [
        opt("First", false, () => { page.panels.splice(U.sel, 1); page.panels.unshift(sel); U.sel = 0; }),
        opt("‹ Earlier", false, () => { if (U.sel > 0) { [page.panels[U.sel - 1], page.panels[U.sel]] = [sel, page.panels[U.sel - 1]]; U.sel--; } }),
        opt("Later ›", false, () => { if (U.sel < page.panels.length - 1) { [page.panels[U.sel + 1], page.panels[U.sel]] = [sel, page.panels[U.sel + 1]]; U.sel++; } })]),
      L.pages.length > 1 ? row("Also show on", "Copy it to another tab", L.pages.filter((p) => p !== page).map((p) => {
        const has = p.panels.some((x) => x[0] === id);
        return opt((has ? "✓ " : "+ ") + p.name, has, () => { p.panels = has ? p.panels.filter((x) => x[0] !== id) : [...p.panels, [id, id === "calc" ? "tall" : "small", "all"]]; });
      }), 2) : null,
      row("Remove", "", [opt("Remove from this tab", false, () => { page.panels.splice(U.sel, 1); U.sel = null; })], 1),
    ];
  } else if (U.drawer === "Panels") {
    body = [
      row(`Panels on ${page.name}`, "Tap to add or remove. Tap a panel on the screen to change it.", Object.entries(TV_PANELS).map(([id, [name]]) => {
        const on = page.panels.some((x) => x[0] === id);
        return opt((on ? "✓ " : "+ ") + name, on, () => { page.panels = on ? page.panels.filter((x) => x[0] !== id) : [...page.panels, [id, id === "calc" ? "tall" : "small", "all"]]; });
      }), 2),
      row("Start over", "", [opt(`Reset ${page.name}`, false, () => { const d = tvDefault().pages.find((p) => p.name === page.name); page.panels = d ? d.panels : []; })], 1),
    ];
  } else if (U.drawer === "Look") {
    const own = L.theme !== "app";
    const current = own ? L.theme : S.state?.theme || "default";
    body = [
      row("Theme", own ? "This screen has its own theme" : "Same as the rest of Bastion", [opt("Match the app", !own, () => { L.theme = "app"; }), opt("Own theme", own, () => { L.theme = S.state?.theme || "default"; })]),
      row(own ? "Theme for this screen" : "App theme", own ? "" : "Changing it here changes the whole app", THEMES.map((th) => opt(th.name, th.id === current, () => {
        if (own) L.theme = th.id;
        else { applyTheme(th.id); call("set_theme", { theme: th.id }).catch(() => {}); if (S.state) S.state.theme = th.id; }
      }, el("span", { class: "tvd-sw" }, th.sw.map((c) => el("i", { style: `background:${c}` }))))), 2),
      seg("Corners", "", "corners", ["Rounded", "Square"]),
      yes("Panel outlines", "", "outlines"),
    ];
  } else if (U.drawer === "Layout") {
    body = [
      seg("Touch size", "Buttons 48, 60 or 72 px", "touch", ["Standard", "Large", "Extra large"]),
      seg("Tabs", "Auto puts them at the side on short, wide screens", "nav", ["Auto", "Bottom", "Side"]),
      seg("Controls on", "Tabs and arrows by your stronger hand", "hand", ["Left", "Right"]),
      seg("Spacing", "", "density", ["Comfortable", "Compact"]),
      yes("Lock layout", "Stops stray taps from editing. Tap the lock twice to unlock", "lock"),
      row("This screen", `${innerWidth} × ${innerHeight}. Bastion keeps a layout for each screen size. Pick the display in Bastion's Settings › Window & touch screen`, [
        el("button", { class: "tvb tvo", onclick: () => api.invoke("set_touch", { on: false }).catch(() => {}) }, "Close touch screen")], 1),
    ];
  } else if (U.drawer === "Pages") {
    const names = L.pages.map((p) => p.name);
    body = [
      row("Tabs", "Each tab is its own set of panels. Tap one to edit it", L.pages.map((p, i) => opt(p.name, i === U.page, () => { U.page = i; U.sub = 0; U.sel = null; })), Math.min(3, L.pages.length)),
      row("Add a tab", "", ["Flying", "Mining", "Trading", ...TV_PAGE_PRESETS].filter((n) => !names.includes(n)).map((n) => opt("+ " + n, false, () => { L.pages.push({ name: n, panels: [["now", "wide", "all"], ["ship", "small", "all"], ["wallet", "small", "all"]] }); U.page = L.pages.length - 1; U.sub = 0; }))
        .concat([opt("+ Blank tab", false, () => { let n = 1; while (names.includes("Tab " + n)) n++; L.pages.push({ name: "Tab " + n, panels: [] }); U.page = L.pages.length - 1; U.sub = 0; })]), 2),
      L.pages.length > 1 ? row(`Move ${page.name}`, "", [
        opt("‹ Earlier", false, () => { const i = U.page; if (i > 0) { [L.pages[i - 1], L.pages[i]] = [L.pages[i], L.pages[i - 1]]; U.page--; } }),
        opt("Later ›", false, () => { const i = U.page; if (i < L.pages.length - 1) { [L.pages[i + 1], L.pages[i]] = [L.pages[i], L.pages[i + 1]]; U.page++; } }),
        opt(`Delete ${page.name}`, false, () => { L.pages.splice(U.page, 1); U.page = 0; U.sub = 0; U.sel = null; })]) : null,
      yes("Switch tab by activity", "When the game reports what you're doing (newer telemetry): mining opens Mining, combat opens Combat", "autoPage"),
    ];
  } else {
    body = [
      yes("High contrast", "White outlines on black, bolder text", "hc"),
      seg("Text size", "On top of the touch size", "text", ["Same", "Larger", "Largest"]),
      yes("Bold text", "", "bold"),
      yes("Colour-blind friendly", "Blue and orange in place of green and red, plus ✓ marks", "cb"),
      yes("Reduce motion", "No sliding or pulsing", "motion"),
    ];
  }
  return el("aside", { class: "tv-drawer" },
    el("div", { class: "tvd-top" }, el("b", {}, "Customise"), el("button", { class: "tvb", onclick: () => { U.drawer = null; U.sel = null; render(); } }, "Close")),
    el("div", { class: "tvd-tabs" }, ["Panels", "Look", "Layout", "Pages", "Access"].map((n) => el("button", { class: "tvd-tab" + (U.drawer === n ? " on" : ""), onclick: () => { U.drawer = n; if (n !== "Panels") U.sel = null; render(); } }, n === "Pages" ? "Tabs" : n))),
    el("div", { class: "tvd-body" }, body));
}

// Dashboard styles: Classic (the default), Cockpit HUD and Make your own.
// Loaded before app.js; everything here runs only once app.js has started.
// Saved in this window's storage, like the navigation style.

const DASH_STYLES = [
  { id: "classic", name: "Classic", tag: "Default", desc: "The Dashboard you know: location, wallet and ship on the left, combat, session, transactions, kill feed and gear on the right." },
  { id: "hud", name: "Cockpit HUD", tag: "MFD look", desc: "Matches the touch screen MFDs: shield ring or vitals ring in the middle, quantum bar on top, activity ticker below. Switches between flight and on-foot mode." },
  { id: "widgets", name: "Make your own", tag: "Widgets", desc: "Drag, resize and add widgets. Keep a few layouts, like Flying, Mining or Trading, and switch between them." },
];
function dashStyle() {
  const v = store.get("bastion.dashStyle", "classic");
  return DASH_STYLES.some((d) => d.id === v) ? v : "classic";
}
function setDashStyle(id) { store.set("bastion.dashStyle", id); DW.edit = false; render(); }

// The small "Style" switcher in the Dashboard's header.
function dashStylePick() {
  const cur = dashStyle();
  return el("label", { class: "dash-style-pick" }, el("span", { class: "faint" }, "Style"),
    el("select", { "aria-label": "Dashboard style", onchange: (e) => setDashStyle(e.target.value) },
      DASH_STYLES.map((d) => el("option", { value: d.id, selected: d.id === cur }, d.name))));
}

// ---------------------------------------------------------------------------
// Cockpit HUD
// ---------------------------------------------------------------------------
const HUD_COLOURS = [
  { id: "phosphor", name: "Phosphor" },
  { id: "amber", name: "Amber" },
  { id: "vector", name: "Vector" },
];
const HUDP = () => ({ seat: true, colour: "phosphor", mode: "flight", ...store.get("bastion.hud", {}) });
function setHud(k, v) { store.set("bastion.hud", { ...HUDP(), [k]: v }); render(); }
// Last mode drawn (for the power-cycle flicker) and where quantum travel started.
const HUDS = { mode: null, qt: null };

const SVGNS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs, ...kids) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) n.setAttribute(k, v);
  for (const c of kids.flat()) if (c != null) n.append(c instanceof Node ? c : String(c));
  return n;
}
// A ring of N arcs (shield faces or vitals) round the middle of a 520×460 box.
// parts: [{ v: 0..1 or null, label, warn }]
function hudRing(parts, aria, centre) {
  const cx = 260, cy = 230, r = 150, n = parts.length, gap = n > 1 ? 14 : 0;
  const pt = (deg) => [cx + r * Math.cos((deg - 90) * Math.PI / 180), cy + r * Math.sin((deg - 90) * Math.PI / 180)];
  const svg = svgEl("svg", { viewBox: "0 0 520 460", class: "hud-ring", role: "img", "aria-label": aria });
  parts.forEach((p, i) => {
    const span = 360 / n, a0 = -span / 2 + i * span + gap / 2, a1 = a0 + span - gap;
    const [x0, y0] = pt(a0), [x1, y1] = pt(a1), big = a1 - a0 > 180 ? 1 : 0;
    const d = n === 1 ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r}` : `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${big} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
    const v = p.v == null ? 0 : Math.max(0, Math.min(1, p.v));
    svg.append(svgEl("path", { d, class: "hud-track", fill: "none", "stroke-width": 16 }));
    if (p.v != null) svg.append(svgEl("path", { d, fill: "none", "stroke-width": 16, pathLength: 100, "stroke-dasharray": `${(v * 100).toFixed(1)} 100`, class: p.warn ? "hud-arc warn" : "hud-arc" }));
    // Labels beside the ring sit outside it, reading away from it, so longer ones never cross an arc.
    const mid = (a0 + a1) / 2, sx = Math.sin(mid * Math.PI / 180), side = sx > 0.5 ? "start" : sx < -0.5 ? "end" : "middle";
    const R = side === "middle" ? r + 40 : r + 22;
    const lx = cx + R * Math.cos((mid - 90) * Math.PI / 180), ly = cy + R * Math.sin((mid - 90) * Math.PI / 180) + 7;
    svg.append(svgEl("text", { x: lx.toFixed(0), y: ly.toFixed(0), "text-anchor": side, class: "hud-rt" + (p.warn ? " warn" : "") }, p.label));
  });
  svg.append(svgEl("circle", { cx, cy, r: 118, fill: "none", class: "hud-dots" }));
  if (centre) centre(svg, cx, cy);
  return svg;
}

const hudPct = (r) => (r == null ? "—" : Math.round(r * 100) + "%");
// sm: streamer mode kind that hides the value (see streamer.js).
const smHid = (kind) => !!window.SM?.hides(kind);
const smAttr = (kind, label) => (kind && window.SM ? window.SM.attrs(kind, label) : {});
const hudRow = (k, v, c = "", sm) => el("div", { class: "hud-r" }, el("span", {}, k), el("span", { class: c, ...(v == null || v === "" ? {} : smAttr(sm)) }, v == null || v === "" ? "—" : v));
const hudCard = (label, ...kids) => el("section", { class: "hud-card" }, el("div", { class: "hud-l" }, label), ...kids);
const hudBar = (label, r, value, c = "") => el("div", { class: "grow" }, hudRow(label, value, c),
  el("div", { class: "hud-bar" }, el("i", { class: c, style: `width:${Math.round(Math.max(0, Math.min(1, r || 0)) * 100)}%` })));
const upper = (x) => (x == null ? x : String(x).toUpperCase());

// The newest things that happened, for the ticker under the HUD.
function hudTicker() {
  const ev = [];
  for (const t of S.txs.slice(-6)) ev.push({ at: t.at, text: `${t.note || (t.location || "").split("›").pop().trim() || "Balance"} ${signed(t.delta)}`, cls: "", sm: "money" });
  for (const k of S.kills.slice().sort(byNewest).slice(0, 6)) {
    const text = k.kind === "kill" ? `Kill · ${k.victim_npc ? "NPC" : k.victim || ""}` : isDeath(k) ? (k.killer && k.killer !== "Unknown" ? `${k.killer_npc ? "NPC" : k.killer} killed you` : "You died")
      : isBackspace(k) ? "Backspace" : k.kind === "ship_lost" ? `${k.weapon || "Your ship"} lost` : k.kind === "revived" ? `${k.victim} revived` : `${k.killer || ""} ${(k.zone || "destroyed").toLowerCase()} ${k.victim || ""}`;
    ev.push({ at: k.at, text, cls: isDeath(k) || k.kind === "ship_lost" ? "bad" : "" });
  }
  ev.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return el("div", { class: "hud-tick", "aria-label": "Latest events" },
    ev.length ? ev.slice(0, 8).map((e) => el("span", { class: e.cls }, el("b", {}, hhmm(e.at)), " ", el("span", smAttr(e.sm), upper(e.text)))) : el("span", { class: "dim" }, "EVENTS SHOW UP HERE AS YOU PLAY"));
}

function hudWallet(s, net) {
  if (telePaused()) return hudCard("WALLET · aUEC", el("div", { class: "hud-dim" }, "TELEMETRY PAUSED"));
  return hudCard("WALLET · aUEC", el("div", { class: "hud-b", ...smAttr("money") }, fmt(s.uec_balance)),
    smHid("money") ? null : el("div", { class: "hud-m " + (net == null ? "dim" : net >= 0 ? "" : "bad") }, net == null ? "THIS SESSION: —" : `${signed(net)} THIS SESSION`));
}
function hudCombat(k, d) {
  return hudCard("COMBAT · 24H", el("div", { class: "hud-trio" },
    el("div", {}, el("div", { class: "hud-l" }, "KILLS"), el("div", { class: "hud-b" }, String(k))),
    el("div", {}, el("div", { class: "hud-l" }, "DEATHS"), el("div", { class: "hud-b bad" }, String(d))),
    el("div", {}, el("div", { class: "hud-l" }, "K/D"), el("div", { class: "hud-b" }, d ? (k / d).toFixed(2) : k ? "∞" : "—"))));
}

function dashHud() {
  const p = dashParts();
  const s = p.s, pref = HUDP(), sh = s.ship || {};
  const seatedNow = s.locomotion ? s.locomotion === "Seated" : null;
  const mode = pref.seat && seatedNow != null ? (seatedNow ? "flight" : "foot") : pref.mode;
  const flick = HUDS.mode && HUDS.mode !== mode && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  HUDS.mode = mode;
  const loc = s.location || [], place = loc[loc.length - 1];
  const cs = s.crime_stat;
  const helmet = (S.helmet || S.state?.helmet)?.at;
  const helmetTxt = { head: "ON", hip: "ON HIP", off: "NONE" }[helmet];
  const c = s.contract;
  const leftMin = c?.ends_at ? (c.ends_at - Date.now()) / 60e3 : null;

  const modeBar = el("div", { class: "hud-modebar" },
    el("span", { class: "hud-mode " + mode }, mode === "flight" ? "FLIGHT MODE" : "ON-FOOT MODE"),
    el("span", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, pref.seat ? (seatedNow == null ? "Switches by itself when you sit down or get up (needs telemetry)." : "Switches by itself when you sit down or get up.") : "Pick the mode yourself, or turn on Switch with your seat in Settings."),
    el("span", { class: "grow" }),
    pref.seat && seatedNow != null ? null : el("div", { class: "seg-toggle", role: "group", "aria-label": "HUD mode" },
      el("button", { class: mode === "flight" ? "on" : "", "aria-pressed": String(mode === "flight"), onclick: () => setHud("mode", "flight") }, "Flight"),
      el("button", { class: mode === "foot" ? "on" : "", "aria-pressed": String(mode === "foot"), onclick: () => setHud("mode", "foot") }, "On foot")),
    p.welcome.lastChild);

  let top, left, mid, right;
  if (mode === "flight") {
    const q = sh.quantum, live = q && ["Aligning", "Spooling", "Traveling", "Cooldown"].includes(q.state);
    if (live && q.state === "Traveling" && q.left_m > 0) {
      if (!HUDS.qt || HUDS.qt.dest !== q.destination || q.left_m > HUDS.qt.from) HUDS.qt = { dest: q.destination, from: q.left_m };
    } else if (!live) HUDS.qt = null;
    const prog = !live ? 0 : q.state === "Aligning" ? q.calibration || 0 : q.state === "Spooling" ? q.spool || 0 : q.state === "Traveling" && HUDS.qt ? 1 - q.left_m / HUDS.qt.from : 1;
    const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}`;
    top = el("div", { class: "hud-top qt" + (live ? "" : " idle") },
      el("span", { class: "hud-l qt" }, live ? `QUANTUM · ${upper(q.state)}` : s.qt_destination ? "QUANTUM · SET" : "QUANTUM · IDLE"),
      live && q.eta_s > 0 ? el("span", { class: "hud-b qt" }, mmss(q.eta_s)) : null,
      q?.destination || s.qt_destination ? el("span", { class: "hud-m qt", ...smAttr("quantum") }, "TO " + upper(q?.destination || s.qt_destination)) : el("span", { class: "hud-m qt" }, "NO ROUTE SET"),
      live && q.left_m > 0 ? el("span", { class: "hud-m qt" }, (q.left_m / 1e9).toFixed(1) + " Gm") : null,
      el("div", { class: "hud-bar qt grow" }, el("i", { style: `width:${Math.round(Math.max(0, Math.min(1, prog)) * 100)}%` })),
      live ? el("span", { class: "hud-m qt" }, Math.round(prog * 100) + "%") : null);
    left = [
      hudCard("LOCATION", el("div", { class: "hud-b sm", ...(place ? smAttr("location") : {}) }, place ? upper(place) : "WAITING…"), loc.length > 1 && !smHid("location") ? el("div", { class: "hud-m dim" }, upper(loc.slice(0, -1).join(" › "))) : null,
        hudRow("ARMISTICE", s.armistice == null ? null : s.armistice ? "YES" : "NO", s.armistice === false ? "warn" : ""),
        hudRow("CRIMESTAT", cs == null ? null : cs ? String(cs) : "CLEAN", cs ? "warn" : ""),
        helmetTxt ? hudRow("HELMET", helmetTxt, helmet === "head" ? "" : "warn") : null),
      c ? hudCard(c.total > 1 ? `CONTRACT · ${Math.min((c.done || 0) + 1, c.total)} OF ${c.total}` : "CONTRACT", el("div", { class: "hud-t" }, upper(c.title)),
        c.objective ? el("div", { class: "hud-m dim", ...smAttr("places") }, upper(c.objective)) : null,
        c.total > 1 ? el("div", { class: "hud-bar" }, el("i", { style: `width:${Math.round(((c.done || 0) / c.total) * 100)}%` })) : null,
        leftMin != null ? hudRow("ENDS IN", leftMin > 0 ? upper(fmtMins(leftMin)) : "TIME'S UP", "warn") : null) : null,
      hudCard("POWER & SYSTEMS", hudRow("MODE", upper(sh.mode)), hudRow("QT DRIVE", sh.spooled == null ? null : sh.spooled ? "SPOOLED" : "SPOOLING"),
        hudRow("STATUS", sh.landed == null ? null : sh.landed ? "LANDED" : "FLYING"), hudRow("SPEED", sh.speed == null ? null : `${Math.round(sh.speed)} M/S`, "cy")),
    ];
    const faces = Array.isArray(sh.faces) && sh.faces.length ? sh.faces : sh.shields != null ? [sh.shields] : [null];
    mid = el("section", { class: "hud-card hud-mid" },
      el("div", { class: "hud-l row", style: "justify-content:space-between" }, el("span", {}, s.vehicle ? [el("span", smAttr("ship"), upper(s.vehicle)), " · SHIELDS"] : "NO SHIP · SHIELDS"), el("span", { class: "hud-c" }, upper(sh.mode) || "")),
      hudRing(faces.map((f) => ({ v: f, label: f == null ? "—" : String(Math.round(f * 100)), warn: f != null && f < 0.35 })),
        `Shields ${faces.map((f) => (f == null ? "unknown" : Math.round(f * 100))).join(", ")}; hull ${hudPct(sh.hull)}`,
        (svg, cx, cy) => {
          svg.append(svgEl("path", { d: `M ${cx} ${cy - 80} L ${cx + 32} ${cy + 32} L ${cx} ${cy + 14} L ${cx - 32} ${cy + 32} Z`, fill: "none", class: "hud-ship", "stroke-width": 3 }));
          svg.append(svgEl("text", { x: cx, y: cy + 80, "text-anchor": "middle", class: "hud-rl" }, "HULL"));
          svg.append(svgEl("text", { x: cx, y: cy + 110, "text-anchor": "middle", class: "hud-rb" + (sh.hull != null && sh.hull < 0.25 ? " warn" : "") }, hudPct(sh.hull)));
        }),
      el("div", { class: "row hud-bars" }, hudBar("H₂", sh.hydrogen, hudPct(sh.hydrogen), "warn"), hudBar("QT FUEL", sh.quantum_fuel, hudPct(sh.quantum_fuel), "qt"),
        hudBar("SPEED", sh.speed == null ? 0 : sh.speed / 1200, sh.speed == null ? "—" : String(Math.round(sh.speed)), "cy")));
    right = [hudWallet(s, p.net),
      hudCard("SESSION", hudRow("PLAYED", upper(p.dur(p.hours))), hudRow("EARNED / HR", p.perHour == null ? null : (p.perHour >= 0 ? "+" : "−") + upper(p.short(Math.abs(p.perHour))), "", "money"), hudRow("PLACES", p.se.places ? String(p.se.places.length) : null)),
      hudCombat(p.k, p.d)];
  } else {
    const gear = S.state.gear || [], by = Object.fromEntries(gear.map((g) => [g.slot, g]));
    const nm = (slot) => by[slot]?.items?.[0]?.name;
    const set = typeof armorSet === "function" ? armorSet(by) : null;
    const v = s.vitals || {}, env = s.environment || {};
    const pc = (o) => (o && o.max ? o.current / o.max : null);
    top = el("div", { class: "hud-top foot" },
      el("span", { class: "hud-l" }, "ON FOOT"), el("span", { class: "hud-b sm", ...(place ? smAttr("location") : {}) }, place ? upper(place) : "WAITING…"),
      loc.length > 1 && !smHid("location") ? el("span", { class: "hud-m dim" }, upper(loc.slice(0, -1).join(" › "))) : null, el("span", { class: "grow" }),
      s.armistice != null ? el("span", { class: "hud-chip" + (s.armistice ? "" : " warn") }, s.armistice ? "ARMISTICE" : "WEAPONS FREE") : null,
      helmetTxt ? el("span", { class: "hud-chip" + (helmet === "head" ? "" : " warn") }, "HELMET " + helmetTxt) : null);
    left = [
      hudCard("GEAR", el("div", { class: "hud-t" }, nm("Core") ? upper(nm("Core")) : "NO GEAR READ YET"), set ? el("div", { class: "hud-m dim" }, upper(set.text)) : null,
        ["Helmet", "Core", "Arms", "Legs", "Backpack"].map((k) => hudRow(upper(k), nm(k) ? upper(nm(k)) + (k === "Helmet" && helmet === "hip" ? " · ON HIP" : "") : k === "Helmet" && helmet === "hip" ? "ON HIP" : "NONE", nm(k) && !(k === "Helmet" && helmet === "hip") ? "" : "warn"))),
      hudCard("AMMO & KIT", ["Weapon", "Magazines", "Utility"].flatMap((k) => (by[k]?.items || []).slice(0, 3).map((it) => hudRow(upper(it.name), it.count ? String(it.count) : upper(k))))
        .concat(gear.length ? [] : [el("div", { class: "hud-m dim" }, "SHOWS UP WHEN YOUR CHARACTER LOADS IN")])),
      hudCard("STATUS", hudRow("CRIMESTAT", cs == null ? null : cs ? String(cs) : "CLEAN", cs ? "warn" : ""), hudRow("JURISDICTION", upper(s.jurisdiction), "", "location"),
        hudRow("AIR", env.breathableAtmosphere == null ? null : env.breathableAtmosphere ? "BREATHABLE" : "NOT BREATHABLE", env.breathableAtmosphere === false ? "warn" : ""),
        hudRow("OUTSIDE", typeof env.externalTemperature === "number" ? `${Math.round(env.externalTemperature)} °C` : null)),
    ];
    const parts = [["HEALTH", pc(v.health)], ["O₂", pc(v.oxygen)], ["THIRST", pc(v.thirst)], ["HUNGER", pc(v.hunger)]];
    const core = by.Core?.items?.find((i) => i.image) || by.Undersuit?.items?.find((i) => i.image);
    const ring = hudRing(parts.map(([l, x]) => ({ v: x, label: `${l} ${x == null ? "—" : Math.round(x * 100)}`, warn: x != null && x < 0.5 })),
      parts.map(([l, x]) => `${l} ${x == null ? "unknown" : Math.round(x * 100)}`).join(", "));
    const pic = core ? picEl(core.image, core.name, "hud-pic", bodyOutline()) : el("div", { class: "hud-pic" }, bodyOutline());
    mid = el("section", { class: "hud-card hud-mid" },
      el("div", { class: "hud-l row", style: "justify-content:space-between" }, el("span", {}, s.player_name || S.state.handle ? [el("span", smAttr("handle"), upper(s.player_name || S.state.handle)), " · VITALS"] : "PILOT · VITALS"),
        typeof v.bodyTemperature?.current === "number" ? el("span", { class: "hud-c" }, `BODY ${v.bodyTemperature.current.toFixed(1)} °C`) : null),
      el("div", { class: "hud-ringbox" }, ring, pic),
      core ? el("div", { class: "hud-m", style: "text-align:center" }, upper(core.name)) : null,
      el("div", { class: "row hud-bars" }, hudBar("HEART", typeof v.heartRate === "number" ? v.heartRate / 180 : 0, typeof v.heartRate === "number" ? `${Math.round(v.heartRate)} BPM` : "—", "cy"),
        hudBar("HEALTH", pc(v.health), hudPct(pc(v.health))), hudBar("O₂", pc(v.oxygen), hudPct(pc(v.oxygen)), "cy")));
    right = [hudWallet(s, p.net),
      hudCard("YOUR SHIP", el("div", { class: "hud-t", ...(s.vehicle ? smAttr("ship") : {}) }, s.vehicle ? upper(s.vehicle) : "NONE RIGHT NOW"), sh.hull != null ? hudRow("HULL", hudPct(sh.hull)) : null),
      hudCombat(p.k, p.d)];
  }
  const stage = el("div", { class: "hud-stage" + (flick ? " hud-flick" : "") }, top,
    el("div", { class: "hud-grid" }, el("div", { class: "hud-col" }, left), mid, el("div", { class: "hud-col" }, right)));
  return el("div", {}, ...p.banners, el("div", { class: "hud-dash hud-" + (HUD_COLOURS.some((h) => h.id === pref.colour) ? pref.colour : "phosphor") + " hud-" + mode },
    modeBar, stage, hudTicker()));
}

// ---------------------------------------------------------------------------
// Make your own
// ---------------------------------------------------------------------------
// Each widget: its name, a default size (columns of 6, rows of 118 px) and
// what goes in it (taken from the Classic parts, so both always agree).
const WIDGETS = {
  now: { name: "Where you are", size: [2, 2], make: (p) => p.where },
  contract: { name: "Contract", size: [2, 2], make: (p) => p.contract || wEmpty("Contract", "No contract tracked.") },
  wallet: { name: "Wallet", size: [2, 2], make: (p) => p.wallet },
  ship: { name: "Ship", size: [2, 2], make: (p) => p.ship },
  crime: { name: "CrimeStat", size: [1, 1], make: (p) => p.crime || wEmpty("CrimeStat", "Shows up with telemetry.") },
  vitals: { name: "Vitals", size: [2, 2], make: (p) => p.vitals || wEmpty("Vitals", "Shows up with telemetry.") },
  quick: { name: "Quick links", size: [6, 1], make: (p) => p.quick },
  combat: { name: "Combat · 24h", size: [3, 2], make: (p) => p.combat },
  session: { name: "This session", size: [3, 2], make: (p) => p.session },
  txs: { name: "Transactions", size: [3, 3], make: (p) => p.txs },
  feed: { name: "Kill feed", size: [3, 3], make: (p) => p.feed },
  gear: { name: "Equipped gear", size: [6, 4], make: (p) => p.gear() },
  quantum: { name: "Quantum", size: [1, 1], make: (p) => wQuantum(p.s) },
  refinery: { name: "Refinery", size: [1, 1], make: () => wRefinery() },
  clock: { name: "Clock", size: [1, 1], make: () => wClock() },
  party: { name: "Your party", size: [2, 2], make: () => partySec(true) },
};
const wEmpty = (h, t) => el("div", { class: "now-sec" }, el("div", { class: "now-h" }, h), el("div", { class: "faint" }, t));
function wQuantum(s) {
  const q = s.ship?.quantum, live = q && ["Aligning", "Spooling", "Traveling", "Cooldown"].includes(q.state);
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}`;
  return el("div", { class: "now-sec" }, el("div", { class: "now-h" }, "Quantum"),
    live ? el("div", { class: "mono", style: "color:#c58bf2;font-size:calc(26px * var(--ts, 1));font-weight:700" }, q.eta_s > 0 ? mmss(q.eta_s) : q.state) : el("div", { class: "faint" }, s.qt_destination ? "Route set" : "Not in quantum"),
    q?.destination || s.qt_destination ? el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, "To ", el("span", smAttr("quantum"), q?.destination || s.qt_destination)) : null);
}
function wRefinery() {
  const now = Date.now() / 1000;
  const jobs = (S.refJobs || []).map((j) => ({ j, left: j.started_at + j.minutes * 60 - now })).sort((a, b) => a.left - b.left);
  const ready = jobs.filter((x) => x.left <= 0).length, next = jobs.find((x) => x.left > 0);
  return el("div", { class: "now-sec dw-link", title: "Open the Refinery page", onclick: () => { if (!DW.edit) go("refinery"); } }, el("div", { class: "now-h" }, "Refinery"),
    jobs.length ? el("div", { class: "big", style: "font-size:calc(20px * var(--ts, 1))" }, `${jobs.length} running`) : el("div", { class: "faint" }, "No jobs tracked."),
    ready ? el("div", { class: "pos", style: "font-size:calc(12.5px * var(--ts, 1))" }, `${ready} ready`) : next ? el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, `Next in ${fmtDur(next.left / 60)}`) : null);
}
function wClock() {
  const d = new Date(), loc = window.BastionI18n?.lang || [];
  return el("div", { class: "now-sec" }, el("div", { class: "now-h" }, "Clock"),
    el("div", { class: "mono", style: "font-size:calc(26px * var(--ts, 1));font-weight:700" }, d.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" })),
    el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))", "data-no-tr": "" }, d.toLocaleDateString(loc, { weekday: "long", day: "numeric", month: "short" })));
}

// Starts from the Classic layout.
const DW_DEFAULT = () => [["now", 2, 2], ["ship", 2, 2], ["wallet", 2, 2], ["contract", 2, 2], ["vitals", 2, 2], ["crime", 1, 1], ["quantum", 1, 1], ["refinery", 1, 1], ["clock", 1, 1], ["quick", 6, 1],
  ["combat", 3, 2], ["session", 3, 2], ["txs", 3, 3], ["feed", 3, 3], ["gear", 6, 4]].map(([w, c, r]) => ({ w, c, r }));
const DW = { edit: false, drag: null };
function dwLoad() {
  let d = store.get("bastion.dashLayouts", null);
  if (!d || !Array.isArray(d.list) || !d.list.length) d = { cur: "l1", list: [{ id: "l1", name: "Flying", items: DW_DEFAULT() }] };
  for (const l of d.list) l.items = (l.items || []).filter((i) => WIDGETS[i.w]).map((i) => ({ w: i.w, c: Math.max(1, Math.min(6, i.c | 0 || 1)), r: Math.max(1, Math.min(6, i.r | 0 || 1)) }));
  if (!d.list.some((l) => l.id === d.cur)) d.cur = d.list[0].id;
  return d;
}
const dwSave = (d) => store.set("bastion.dashLayouts", d);
const dwCur = (d) => d.list.find((l) => l.id === d.cur);
function dwChange(fn) { const d = dwLoad(); fn(d, dwCur(d)); dwSave(d); render(); }

// Asks for a name in a small dialog of our own (prompt() is off in the app).
function dwName(title, value, done) {
  const back = el("div", { class: "welcome-back", role: "dialog", "aria-modal": "true", "aria-label": title });
  const input = el("input", { value: value || "", maxlength: "30", "aria-label": "Layout name", style: "width:100%" });
  const close = () => back.remove();
  const ok = () => { const v = input.value.trim(); if (!v) return input.focus(); close(); done(v); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); if (e.key === "Escape") close(); });
  back.append(el("div", { class: "welcome", style: "width:min(380px, 100%);gap:12px" },
    el("h2", { style: "margin:0" }, title), input,
    el("div", { class: "row", style: "justify-content:flex-end;gap:8px;margin-top:14px" }, el("button", { onclick: close }, "Cancel"), el("button", { class: "primary", onclick: ok }, "Save"))));
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  document.body.append(back);
  setTimeout(() => { input.focus(); input.select(); }, 0);
}

function dashWidgets() {
  const p = dashParts(), d = dwLoad(), lay = dwCur(d), edit = DW.edit;
  const layoutSel = el("select", { "aria-label": "Layout", onchange: (e) => dwChange((dd) => { dd.cur = e.target.value; }) },
    d.list.map((l) => el("option", { value: l.id, selected: l.id === d.cur }, l.name)));
  const head = edit
    ? el("div", { class: "dw-editbar" }, el("b", {}, "Editing your dashboard"),
        el("span", { class: "faint" }, "Drag ⠿ to move · drag the corner to resize · arrow keys work on both"), el("span", { class: "grow" }),
        el("label", { class: "row", style: "gap:6px" }, el("span", { class: "faint" }, "Layout"), layoutSel),
        el("button", { class: "small", onclick: () => dwName("New layout", "", (name) => dwChange((dd) => { const id = "l" + Date.now(); dd.list.push({ id, name, items: DW_DEFAULT() }); dd.cur = id; })) }, "＋ New"),
        el("button", { class: "small", onclick: () => dwName("Rename layout", lay.name, (name) => dwChange((dd, l) => { l.name = name; })) }, "Rename"),
        d.list.length > 1 ? el("button", { class: "small", onclick: () => { if (confirm(`Delete the layout "${lay.name}"?`)) dwChange((dd) => { dd.list = dd.list.filter((l) => l.id !== dd.cur); dd.cur = dd.list[0].id; }); } }, "Delete") : null,
        el("button", { class: "small", onclick: () => { if (confirm("Put this layout back to the default?")) dwChange((dd, l) => { l.items = DW_DEFAULT(); }); } }, "Reset to default"),
        el("button", { class: "small primary", onclick: () => { DW.edit = false; render(); } }, "Done"))
    : el("div", { class: "row", style: "justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap" }, p.welcome.firstChild,
        el("div", { class: "row", style: "gap:10px" }, d.list.length > 1 ? el("label", { class: "dash-style-pick" }, el("span", { class: "faint" }, "Layout"), layoutSel) : null,
          el("button", { class: "small", onclick: () => { DW.edit = true; render(); } }, "✎ Edit"), p.welcome.lastChild.lastChild));

  const grid = el("div", { class: "dw-grid" + (edit ? " editing" : "") });
  lay.items.forEach((it, i) => {
    const W = WIDGETS[it.w];
    const box = el("section", { class: "dw", "data-i": String(i), style: `grid-column:span ${it.c};grid-row:span ${it.r}`, "aria-label": W.name });
    if (edit) {
      const move = el("button", { class: "dw-grip", title: "Drag to move (or use the arrow keys)", "aria-label": `Move ${W.name}. Arrow keys move it` }, "⠿");
      move.addEventListener("pointerdown", (e) => dwDragStart(e, i, grid));
      move.addEventListener("keydown", (e) => {
        const to = { ArrowLeft: i - 1, ArrowUp: i - 1, ArrowRight: i + 1, ArrowDown: i + 1 }[e.key];
        if (to == null || to < 0 || to >= lay.items.length) return;
        e.preventDefault(); dwChange((dd, l) => { const [x] = l.items.splice(i, 1); l.items.splice(to, 0, x); });
        setTimeout(() => document.querySelector(`.dw[data-i="${to}"] .dw-grip`)?.focus(), 40);
      });
      const size = el("button", { class: "dw-size", title: "Drag to resize (or use the arrow keys)", "aria-label": `Resize ${W.name}: ${it.c} wide, ${it.r} tall. Arrow keys change it` });
      size.addEventListener("pointerdown", (e) => dwResizeStart(e, i, box, grid));
      size.addEventListener("keydown", (e) => {
        const dc = { ArrowLeft: -1, ArrowRight: 1 }[e.key] || 0, dr = { ArrowUp: -1, ArrowDown: 1 }[e.key] || 0;
        if (!dc && !dr) return;
        e.preventDefault(); dwChange((dd, l) => { l.items[i].c = Math.max(1, Math.min(6, l.items[i].c + dc)); l.items[i].r = Math.max(1, Math.min(6, l.items[i].r + dr)); });
        setTimeout(() => document.querySelector(`.dw[data-i="${i}"] .dw-size`)?.focus(), 40);
      });
      box.append(el("div", { class: "dw-bar" }, move,
        el("button", { class: "dw-x", title: "Take it off", "aria-label": `Remove ${W.name}`, onclick: () => dwChange((dd, l) => { l.items.splice(i, 1); }) }, "✕")), size);
    }
    let body;
    try { body = W.make(p); } catch (e) { body = wEmpty(W.name, "Couldn't draw this widget."); }
    box.append(el("div", { class: "dw-body" }, body));
    grid.append(box);
  });
  if (!lay.items.length) grid.append(el("div", { class: "dw-empty" }, edit ? "Add widgets from the list." : "This layout is empty.", edit ? null : el("button", { class: "small", style: "margin-left:8px", onclick: () => { DW.edit = true; render(); } }, "✎ Edit")));

  const have = new Set(lay.items.map((i) => i.w));
  const picker = edit ? el("aside", { class: "card dw-pick" }, el("div", { class: "now-h" }, "Add a widget"),
    Object.entries(WIDGETS).filter(([id]) => !have.has(id)).map(([id, W]) => el("button", { class: "dw-add", onclick: () => dwChange((dd, l) => { l.items.push({ w: id, c: W.size[0], r: W.size[1] }); }) },
      el("span", {}, W.name), el("span", { class: "dw-plus" }, "+ Add"))),
    have.size === Object.keys(WIDGETS).length ? el("div", { class: "faint" }, "Every widget is on this layout.") : null,
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:10px" }, "Save different layouts, like Flying, Mining or Trading, and switch between them.")) : null;

  return el("div", {}, ...p.banners, head, el("div", { class: "dw-wrap" + (edit ? " editing" : "") }, grid, picker));
}

// Drag a widget by its handle; it goes where you let go.
function dwDragStart(e, i, grid) {
  if (e.button !== 0) return;
  e.preventDefault();
  SLIDING = true; // no redraws mid-drag (see app.js)
  const src = grid.querySelector(`.dw[data-i="${i}"]`);
  src.classList.add("dragging");
  let to = i;
  const move = (ev) => {
    const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.(".dw");
    grid.querySelectorAll(".dw.drop").forEach((x) => x.classList.remove("drop"));
    if (hit && hit !== src && grid.contains(hit)) { hit.classList.add("drop"); to = +hit.dataset.i; } else to = i;
  };
  const up = () => {
    removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
    src.classList.remove("dragging");
    if (to !== i) dwChange((dd, l) => { const [x] = l.items.splice(i, 1); l.items.splice(to, 0, x); });
    else render();
  };
  addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
}
// Drag the corner: the size snaps to the grid's columns and rows.
function dwResizeStart(e, i, box, grid) {
  if (e.button !== 0) return;
  e.preventDefault();
  SLIDING = true;
  const cs = getComputedStyle(grid), gap = parseFloat(cs.columnGap) || 12;
  const colW = (grid.clientWidth - gap * 5) / 6, rowH = parseFloat(cs.gridAutoRows) || 118;
  const r0 = box.getBoundingClientRect();
  let c = 1, r = 1;
  const move = (ev) => {
    c = Math.max(1, Math.min(6, Math.round((ev.clientX - r0.left + gap) / (colW + gap))));
    r = Math.max(1, Math.min(6, Math.round((ev.clientY - r0.top + gap) / (rowH + gap))));
    box.style.gridColumn = `span ${c}`; box.style.gridRow = `span ${r}`;
  };
  const up = () => {
    removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
    dwChange((dd, l) => { if (l.items[i]) { l.items[i].c = c; l.items[i].r = r; } });
  };
  move(e);
  addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
}

// ---------------------------------------------------------------------------
// Settings › Appearance › Dashboard style
// ---------------------------------------------------------------------------
function dashStyleGroup() {
  const cur = dashStyle(), pref = HUDP();
  const thumb = (id) => el("span", { class: "ds-thumb ds-" + id, "aria-hidden": "true" }, Array.from({ length: id === "classic" ? 6 : id === "hud" ? 9 : 9 }, () => el("i")));
  const extra = cur === "hud"
    ? [srow("Switch with your seat", switchEl(pref.seat, "Switch with your seat", (v) => setHud("seat", v)), "Flight mode in a seat, on-foot mode when you get up, with a quick flicker. Follows Reduce motion"),
       srow("Colour", el("div", { class: "seg-toggle", role: "group", "aria-label": "HUD colour" },
         HUD_COLOURS.map((h) => el("button", { class: h.id === pref.colour ? "on" : "", "aria-pressed": String(h.id === pref.colour), onclick: () => setHud("colour", h.id) }, h.name))), "Phosphor is green in flight and cyan on foot")]
    : cur === "widgets"
      ? [srow("Your widgets", el("div", { class: "row", style: "gap:8px" },
          el("button", { class: "primary", onclick: () => { DW.edit = true; go("dashboard"); } }, "Edit my dashboard"),
          el("button", { onclick: () => { if (confirm("Put this layout back to the default?")) dwChange((dd, l) => { l.items = DW_DEFAULT(); }); } }, "Reset to default")),
          "Starts from the Classic layout. Keep several layouts, like Flying, Mining or Trading")]
      : [];
  return sgroup("Dashboard style", [
    el("div", { class: "set-pad" }, el("div", { class: "ds-pick", role: "radiogroup", "aria-label": "Dashboard style" },
      DASH_STYLES.map((d) => el("button", { class: "ds-opt" + (d.id === cur ? " on" : ""), role: "radio", "aria-checked": String(d.id === cur), onclick: () => setDashStyle(d.id) },
        thumb(d.id), el("span", { class: "row", style: "gap:8px" }, el("b", {}, d.name), el("span", { class: "nav-def" }, d.tag)), el("small", {}, d.desc))))),
    ...extra,
  ], "What Pilot › Dashboard looks like. Switches straight away, and there's a Style switcher on the Dashboard too");
}

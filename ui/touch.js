// ---------------------------------------------------------------------------
// Touch screen (touch.html): a full-screen cockpit for a second display such
// as a touch strip, tablet or touch monitor. The layouts, action keys and MFD
// screens are in cockpit.js; this file has what its info tiles show and the
// window's own upkeep. The window never takes focus from the game.
// Loaded before app.js; uses its helpers (el, S, fmt, call, render…) when drawing.
// ---------------------------------------------------------------------------
const TV = { wired: false, wasLive: null, cfg: null };

// ---- What each info tile shows -------------------------------------------------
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
  refinery: ["Refinery jobs", () => {
    const now = Date.now() / 1000, jobs = (S.refJobs || []).filter((j) => j.started_at + j.minutes * 60 > now - 3600);
    const running = jobs.filter((j) => j.started_at + j.minutes * 60 > now).sort((a, b) => a.started_at + a.minutes * 60 - (b.started_at + b.minutes * 60));
    const ready = jobs.length - running.length;
    const left = (j) => (j.started_at + j.minutes * 60 - now) / 60;
    return { lab: "REFINERY JOBS", big: running.length ? `${running.length} running` : ready ? `${ready} ready` : "No jobs", sub: running[0] ? `Next ready in ${fmtDur(left(running[0]))} at ${running[0].terminal || "the refinery"}` : ready ? "Pick them up at the refinery" : "Track jobs in Refinery",
      bars: running.slice(0, 3).map((j, i) => [`Job ${i + 1}`, Math.max(0, Math.min(100, Math.round(((now - j.started_at) / (j.minutes * 60)) * 100))), "good"]) };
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
};

// ---- The window -------------------------------------------------------------
function tvWire() {
  if (TV.wired) return;
  TV.wired = true;
  let t = 0;
  addEventListener("resize", () => { clearTimeout(t); t = setTimeout(render, 120); });
  // Clocks and countdowns tick while nothing else changes.
  setInterval(() => { if (!(typeof CKV !== "undefined" && (CKV.edit || CKV.picker))) render(); }, 1000);
  const cfg = () => call("get_settings").then((s) => { TV.cfg = s.touch || {}; }).catch(() => {});
  cfg();
  setInterval(cfg, 60e3);
  if (typeof tmWire === "function") tmWire(() => render());
  ckLoad();
}

// "Close when the game closes" (Settings › Window & touch screen).
function tvFollowGame() {
  const live = !!S.state?.session?.live;
  if (TV.wasLive === true && !live && TV.cfg?.close_with_game) api.invoke("set_touch", { on: false }).catch(() => {});
  TV.wasLive = live;
}

function touchView() {
  tvWire();
  document.documentElement.dataset.theme = S.state?.theme || localStorage.getItem("bastion.theme") || "default";
  tvFollowGame();
  return CK.loaded ? ckView() : el("div", { class: "ck" });
}

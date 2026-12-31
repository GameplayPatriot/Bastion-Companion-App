"use strict";
// ---------------------------------------------------------------------------
// Ring dock: a slim bar of ring icons on the edge of a display, over the game.
// Each ring is a small gauge (quantum, contract, refinery, fuel) with its
// number underneath; clicking one opens that section beside the bar. Rings
// with nothing to show fold away. Loaded before app.js, which calls dockView().
// Only reads what Bastion already knows; it never sends anything to the game.
// ---------------------------------------------------------------------------
const DK = {
  open: null,        // which section is open
  auto: false,       // opened by itself (folds back after a while)
  autoTimer: 0,
  hover: false,
  set: null,         // dock settings
  root: null,
  q: "", chip: "all", results: [], seq: 0, typing: false,
  inv: null, kb: null,
  qt: { start: null, dest: null, was: false },
  seenAlerts: new Set(),
  lastSize: "",
};

const DK_ICONS = {
  qt: '<path d="M5 19c3-1 5-3 6-6M14 4c3 0 6 3 6 6-3 0-4 2-6 4l-4-4c2-2 4-3 4-6zM9 15l-3 3"/>',
  job: '<path d="M8 3h8v3H8zM6 5H5v16h14V5h-1M9 11h6M9 15h4"/>',
  ref: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3"/>',
  fuel: '<path d="M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h14M15 9h2a2 2 0 0 1 2 2v6a1.5 1.5 0 0 0 3 0V8l-3-3"/>',
  media: '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  scan: '<path d="M12 12l6-6M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5"/><circle cx="12" cy="12" r="1.2"/>',
  tmr: '<path d="M12 6a7 7 0 1 1 0 14a7 7 0 1 1 0-14M12 10v3.5l2.2 1.6M10 2.5h4M18.5 6.5l1.5-1.5"/>',
  frd: '<path d="M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 1 0 0 7zM2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18.5 14.8c1.7.8 2.7 2.5 3 5.2"/>',
  calc: '<path d="M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 6.5h8v3H8zM8.5 13h.01M12 13h.01M15.5 13h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01"/>',
  cnt: '<path d="M5 5v14M9 5v14M13 5v14M17 5v14M3 15.5l17-7"/>',
  find: '<path d="M11 4a7 7 0 1 1 0 14a7 7 0 1 1 0-14M20 20l-4-4"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0"/>',
  gear: '<path d="M12 9a3 3 0 1 1 0 6a3 3 0 1 1 0-6M19 12l2-1-1-3-2 .3-1.5-1.5L17 5l-3-1-1 2h-2l-1-2-3 1 .5 2L6 8.5 4 8 3 11l2 1-2 1 1 3 2-.3 1.5 1.5L7 19l3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .3 1-3z"/>',
};
const DK_NAMES = { media: "Now playing", scan: "RS scan", qt: "Quantum", job: "Contract", ref: "Refinery", fuel: "Fuel", tmr: "Timers", calc: "Calculator", cnt: "Counters", frd: "Friends", find: "Search Bastion", bell: "Alerts", gear: "Dock settings" };
const DK_COLORS = { media: "#3ccf8e", scan: "#5fc8ff", qt: "#c58bf2", job: "#7fb0ff", ref: "#3ccf8e", fuel: "#f0b341", tmr: "#ff9f5a", calc: "#9fb4d9", cnt: "#6fd3c0", frd: "#e48ad6", find: "var(--dk-ink)", bell: "var(--dk-mut)", gear: "var(--dk-mut)" };

function dkIcon(k, size = 17) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [a, v] of Object.entries({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) s.setAttribute(a, v);
  s.innerHTML = DK_ICONS[k];
  return s;
}

// What each ring shows right now. null = nothing to show.
function dkSnap() { return S.state?.snapshot || {}; }
const dkPct01 = (v) => (v == null || isNaN(v) ? null : Math.round(Math.max(0, Math.min(1, v)) * 100));
function dkQt() {
  const s = dkSnap(), q = s.ship?.quantum || {};
  const traveling = q.state === "Traveling" || (q.eta_s > 0 && q.left_m > 0);
  if (traveling) {
    if (DK.qt.start == null || DK.qt.dest !== q.destination || q.left_m > DK.qt.start) { DK.qt.start = q.left_m || null; DK.qt.dest = q.destination; }
  } else DK.qt.start = null;
  const pct = traveling && DK.qt.start ? Math.max(0, Math.min(100, Math.round((1 - (q.left_m || 0) / DK.qt.start) * 100))) : 0;
  const dest = q.destination || s.qt_destination || "";
  const busy = traveling || /spool|calibrat/i.test(q.state || "");
  // Entering quantum, the game's state can blink between frames (spooling,
  // traveling, a frame with nothing). Keep the ring for 3 seconds after it last
  // had something to show, so the bar doesn't jump.
  const now = Date.now(), on = busy || !!s.qt_destination;
  if (on) DK.qt.seenAt = now;
  return { traveling, busy, pct, eta: q.eta_s, left: q.left_m, dest, state: q.state || "", fuel: dkPct01(s.ship?.quantum_fuel), show: on || now - (DK.qt.seenAt || 0) < 3000 };
}
function dkJobs() {
  const now = Date.now() / 1000;
  return (S.refJobs || []).map((j) => { const end = j.started_at + j.minutes * 60; return { ...j, left: end - now, pct: Math.max(0, Math.min(100, ((now - j.started_at) / (j.minutes * 60)) * 100)) }; })
    .filter((j) => j.left > -3600 * 6).sort((a, b) => a.left - b.left);
}
const dkClock = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };
const dkDist = (m) => (m == null ? "" : m >= 1e9 ? (m / 1e9).toFixed(1) + " Gm" : m >= 1e6 ? (m / 1e6).toFixed(1) + " Mm" : m >= 1e3 ? Math.round(m / 1e3) + " km" : Math.round(m) + " m");

function dkAlerts() {
  const s = dkSnap(), out = [];
  for (const j of dkJobs()) if (j.left <= 0) out.push({ id: "ref:" + j.id, tone: "good", title: "Refinery job ready", sub: [j.terminal, j.summary].filter(Boolean).join(" · ") });
  const seated = s.locomotion === "Seated" && s.ship;
  if (seated && dkPct01(s.ship.hydrogen) != null && dkPct01(s.ship.hydrogen) < 20) out.push({ id: "h2", tone: "warn", title: `Hydrogen at ${dkPct01(s.ship.hydrogen)}%`, sub: "Refuel at the next stop" });
  if (seated && dkPct01(s.ship.quantum_fuel) != null && dkPct01(s.ship.quantum_fuel) < 20) out.push({ id: "qf", tone: "warn", title: `Quantum fuel at ${dkPct01(s.ship.quantum_fuel)}%`, sub: "May not reach far destinations" });
  if (s.contract?.ends_at) { const min = (s.contract.ends_at - Date.now()) / 60e3; if (min > 0 && min < 15) out.push({ id: "cend:" + s.contract.id, tone: "warn", title: `Contract ends in ${Math.ceil(min)} min`, sub: s.contract.title || "" }); }
  if (typeof TM !== "undefined") for (const t of TM.list || []) if (tmDone(t) && Date.now() - t.ends_at < 10 * 60e3) out.push({ id: "tmr:" + t.id + ":" + t.ends_at, tone: "good", title: `Timer done: ${t.name}`, sub: "" });
  if (s.crime_stat > 0) out.push({ id: "cs" + s.crime_stat, tone: "bad", title: `CrimeStat ${s.crime_stat}`, sub: "Security will look for you" });
  const h = S.helmet || S.state?.helmet;
  if (h && (h.at === "hip" || h.at === "off") && s.armistice === true && h.remind) out.push({ id: "helmet", tone: "warn", title: h.at === "hip" ? "Helmet on your hip" : "No helmet", sub: h.remind });
  return out;
}

// Media ring: what Spotify or YouTube Music (or any player, by setting) is
// playing, from Windows' media controls via the app ("dock-media" events).
function dkMediaPos() {
  const m = DK.media;
  if (!m) return { pos: 0, len: 0 };
  const pos = (m.pos_s || 0) + (m.playing ? (Date.now() - DK.mediaAt) / 1000 : 0);
  return { pos: m.len_s ? Math.min(pos, m.len_s) : pos, len: m.len_s || 0 };
}
const dkMin = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
async function dkMedia(action) {
  try {
    await api.invoke("media_control", { action });
    if (action === "play_pause" && DK.media) { const p = dkMediaPos(); DK.media = { ...DK.media, playing: !DK.media.playing, pos_s: p.pos }; DK.mediaAt = Date.now(); dkPaint(true); }
  } catch (e) { console.warn(e); }
}
// The cover in the ring and in the player are kept and reused while the song is
// the same: the bar redraws every second, and a new picture would flash (and
// restart the ring's slow spin).
function dkRingCover() {
  const m = DK.media;
  if (!DK.ringCover || DK.ringCover.dataset.src !== m.cover) {
    DK.ringCover = el("span", { class: "dk-ri dk-ri-cover" }, el("img", { src: m.cover, alt: "" }));
    DK.ringCover.dataset.src = m.cover;
  }
  DK.ringCover.classList.toggle("spin", !!m.playing);
  return DK.ringCover;
}
function dkPanelCover() {
  const m = DK.media;
  if (!DK.panelCover || DK.panelCover.dataset.src !== m.cover) {
    DK.panelCover = el("img", { class: "dk-cover", src: m.cover, alt: "" });
    DK.panelCover.dataset.src = m.cover;
  }
  return DK.panelCover;
}
function dkMediaBody() {
  const m = DK.media;
  if (!m) return dkNone("Nothing is playing.");
  const { pos, len } = dkMediaPos();
  const btn = (label, action, svg, big) => el("button", { class: "dk-mbtn" + (big ? " big" : ""), "aria-label": label, onclick: () => dkMedia(action) }, svg);
  const ico = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("width", "18"); s.setAttribute("height", "18"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("fill", "currentColor"); s.setAttribute("aria-hidden", "true"); s.innerHTML = d; return s; };
  return [
    dkSec(el("div", { class: "dk-media" },
      m.cover ? dkPanelCover() : el("span", { class: "dk-cover none" }, dkIcon("media", 26)),
      el("div", { class: "dk-media-t" }, el("b", {}, m.title), m.artist ? el("span", {}, m.artist) : null, m.album ? el("small", {}, m.album) : null))),
    len ? dkSec(dkBar(len ? (pos / len) * 100 : 0, "#3ccf8e"), el("div", { class: "dk-r mono", style: "font-size:calc(10.5px * var(--ts, 1))" }, el("span", {}, dkMin(pos)), el("span", {}, dkMin(len)))) : null,
    dkSec(el("div", { class: "dk-mctl" },
      btn("Previous track", "previous", ico('<path d="M6 5h2v14H6zM20 5v14L9 12z"/>')),
      btn(m.playing ? "Pause" : "Play", "play_pause", ico(m.playing ? '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>' : '<path d="M7 4v16l13-8z"/>'), true),
      btn("Next track", "next", ico('<path d="M16 5h2v14h-2zM4 5v14l11-7z"/>')))),
  ];
}

// RS scanning: the Scan ring shows while you scan (in NAV or SCM) and while a
// result is fresh. Results come from the scan window or from typing one here.
function dkScanning() {
  const s = dkSnap();
  return s.doing === "Scanning" && (s.ship?.mode === "NAV" || s.ship?.mode === "SCM");
}
function dkScanFresh() {
  const hold = RS.last?.show?.hold_s ?? 10;
  return !!RS.last && RS.last.show?.dock !== false && (hold === 0 || Date.now() - RS.lastAt < Math.max(hold, 10) * 1000);
}
function dkScanBody() {
  const ev = RS.last, res = ev?.result;
  const input = el("input", { class: "dk-q mono", type: "text", inputmode: "numeric", placeholder: "Type a signature…", "aria-label": "Type a signature from the HUD", autocomplete: "off" });
  input.addEventListener("mousedown", () => { if (!DK.typing) dkTyping(true); });
  input.addEventListener("focus", () => { if (!DK.typing) dkTyping(true); });
  input.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") { e.preventDefault(); dkTyping(false); input.blur(); }
    if (e.key === "Enter") {
      e.preventDefault();
      const v = parseInt(input.value.replace(/[^0-9]/g, ""), 10);
      if (v) { await call("rs_typed", { value: v }).catch(() => {}); input.value = ""; dkTyping(false); input.blur(); }
    }
  });
  DK.scans = DK.scans || [];
  return [
    dkSec(dkLab(ev ? (window.SM?.hides("rs") ? "RS SCAN" : `RS ${rsFmt(ev.value)}${ev.source === "typed" ? " · TYPED" : ""}`) : dkScanning() ? "SCANNING" : "RS SCAN", "cy"),
      ev ? el("div", smA("rs", "Scan hidden"), rsResultView(res, true)) : el("div", { class: "dk-none" }, RS.unreadable ? "Can't read the scan window. Set it up again in Bastion: Settings › Mining." : "Ping and look at a signature: the result shows here.")),
    res && res.others?.length && !window.SM?.hides("rs") ? dkSec(dkLab("OTHER CLOSE ONES"), res.others.slice(0, 2).map((m) => dkRow(rsName(m), `${rsFmt(m.total)}`, "mono"))) : null,
    DK.scans.length > 1 && !window.SM?.hides("rs") ? dkSec(dkLab("LAST SCANS"), DK.scans.slice(1, 4).map((x) => dkRow(rsFmt(x.value), x.result?.best ? rsName(x.result.best) : "No match", "mono"))) : null,
    dkSec(el("div", { class: "dk-qbox" }, dkIcon("scan", 14), input, el("span", { class: "dk-kbd" }, "Enter"))),
  ];
}

function dkRings() {
  const s = dkSnap(), qt = dkQt(), c = s.contract, jobs = dkJobs(), alerts = dkAlerts();
  const ready = jobs.filter((j) => j.left <= 0).length, seated = s.locomotion === "Seated" && s.ship;
  const h2 = seated ? dkPct01(s.ship.hydrogen) : null;
  const sc = dkScanFresh(), scb = RS.last?.result?.best;
  return [
    { k: "scan", show: dkScanning() || sc, pct: sc ? 100 : 0, hint: sc ? (scb ? `${scb.short.slice(0, 6).toUpperCase()}×${scb.rocks}` : "?") : "SCAN", label: sc && scb ? `RS scan, ${rsName(scb)}` : "RS scan" },
    { k: "qt", show: qt.show, pct: qt.pct, hint: qt.traveling && qt.eta != null ? dkClock(qt.eta) : qt.busy ? "SPOOL" : "SET", label: qt.traveling ? `Quantum, arriving in ${dkClock(qt.eta || 0)}` : "Quantum" },
    { k: "job", show: !!(c && (c.total || c.title)), pct: c?.total ? Math.round(((c.done || 0) / c.total) * 100) : 0, hint: c?.total ? `${c.done || 0}/${c.total}` : "", label: c?.total ? `Contract, step ${c.done || 0} of ${c.total}` : "Contract" },
    { k: "ref", show: jobs.length > 0, pct: ready ? 100 : Math.round(jobs[0]?.pct || 0), hint: ready ? "READY" : jobs[0] ? fmtDur(jobs[0].left / 60) : "", label: ready ? `Refinery, ${ready} ready` : "Refinery" },
    { k: "fuel", show: h2 != null, pct: h2 || 0, hint: h2 != null ? `H₂ ${h2}` : "", label: h2 != null ? `Fuel, hydrogen ${h2}%` : "Fuel" },
    (() => { const m = DK.media, p = dkMediaPos(); return { k: "media", show: !!m, pct: m && p.len ? Math.round((p.pos / p.len) * 100) : 0, hint: m ? (m.playing ? dkMin(p.pos) : "PAUSED") : "", label: m ? `${m.player || "Music"}: ${m.title}${m.artist ? " by " + m.artist : ""}. ${m.playing ? "Playing" : "Paused"}` : "Now playing" }; })(),
    (() => {
      if (DK.set?.timers === false || typeof tmSorted !== "function") return { k: "tmr", show: false };
      const list = tmSorted(), next = list.find((t) => !tmDone(t) && !tmPaused(t)), done = list.filter((t) => tmDone(t)).length;
      return { k: "tmr", show: true, pct: next ? Math.round(100 - (tmLeft(next) / next.total_s) * 100) : 0, hint: next ? tmClock(tmLeft(next)) : done ? "DONE" : "",
        badge: done || "", label: next ? `Timers, ${next.name} in ${tmClock(tmLeft(next))}` : "Timers" };
    })(),
    { k: "calc", show: DK.set?.calc !== false, pct: 0, hint: "", label: "Calculator" },
    (() => {
      if (DK.set?.counters === false || typeof CNT === "undefined") return { k: "cnt", show: false };
      const c = dkCounterNow();
      return { k: "cnt", show: true, pct: c?.goal ? Math.round(Math.min(1, c.count / c.goal) * 100) : 0, hint: c ? ctShown(c) : "",
        label: c ? `Counters, ${c.name}: ${ctShown(c)}` : "Counters" };
    })(),
    (() => {
      if (DK.set?.friends === false) return { k: "frd", show: false };
      const f = DK.friends?.data, all = f?.friends || [], on = all.filter((m) => m.online).length, asks = (f?.incoming || []).length + (DK.friends?.data ? partyOpen().incoming.length : 0);
      return { k: "frd", show: true, pct: all.length ? Math.round((on / all.length) * 100) : 0, hint: f ? `${on} ON` : "", badge: asks || "",
        label: f ? `Friends, ${on} of ${all.length} online${asks ? `, ${asks} request${asks === 1 ? "" : "s"}` : ""}` : "Friends" };
    })(),
    { k: "find", show: true, pct: 0, hint: "", label: "Search Bastion" },
    { sep: true },
    { k: "bell", show: true, pct: 0, hint: "", badge: alerts.length || "", label: alerts.length ? `Alerts, ${alerts.length}` : "Alerts" },
    { k: "gear", show: true, pct: 0, hint: "", label: "Dock settings" },
  ];
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------
const dkRow = (a, b, cls = "") => el("div", { class: "dk-r" }, el("span", {}, a), el("span", { class: cls }, b));
const dkBar = (pct, col) => el("div", { class: "dk-bar" }, el("i", { style: `width:${Math.max(0, Math.min(100, pct || 0))}%;background:${col}` }));
const dkSec = (...k) => el("div", { class: "dk-sec" }, ...k);
const dkLab = (t, cls = "") => el("div", { class: "dk-lab " + cls }, t);
const dkNone = (t) => dkSec(el("div", { class: "dk-none" }, t));

function dkPanelBody(k) {
  const s = dkSnap();
  if (k === "qt") {
    const q = dkQt();
    if (!q.show) return dkNone("No quantum route right now.");
    return [
      dkSec(dkLab(q.traveling ? "ARRIVING IN" : q.busy ? q.state.toUpperCase() : "ROUTE SET", "qt"),
        el("div", { class: "dk-big-row" }, el("span", { class: "dk-big qt" }, q.traveling ? dkClock(q.eta || 0) : "—"), q.traveling ? el("span", { class: "dk-chip q" }, q.pct + "%") : null),
        el("div", { class: "dk-sub" }, q.dest ? ["to ", el("span", smA("quantum"), q.dest)] : null, q.dest && q.left ? " · " : "", q.left ? dkDist(q.left) + " left" : ""),
        q.traveling ? dkBar(q.pct, "#c58bf2") : null),
      dkSec(dkLab("WHEN YOU ARRIVE"),
        s.contract?.objective ? smMark(dkRow("Contract", s.contract.objective), "places", "span:last-child") : null,
        dkJobs().some((j) => j.left <= 0) ? dkRow("Refinery", `${dkJobs().filter((j) => j.left <= 0).length} ready`, "good") : null,
        (() => { const h = S.helmet || S.state?.helmet; return h && h.at ? dkRow("Helmet", { head: "On", hip: "On your hip", off: "Not on" }[h.at] || h.at, h.at === "head" ? "good" : "amb") : null; })(),
        q.fuel != null ? dkRow("Quantum fuel", q.fuel + "%", q.fuel < 20 ? "amb" : "") : null),
    ];
  }
  if (k === "job") {
    const c = s.contract;
    if (!c) return dkNone("No contract being tracked.");
    const min = c.ends_at ? (c.ends_at - Date.now()) / 60e3 : null;
    return [
      dkSec(dkLab("NOW"), el("div", { class: "dk-title", ...(c.objective ? smA("places") : {}) }, c.objective || c.title || "Contract"), el("div", { class: "dk-sub" }, [c.giver, c.title].filter(Boolean).join(" · ")),
        c.total ? el("div", { class: "dk-steps" }, Array.from({ length: c.total }, (_, i) => el("i", { class: i < (c.done || 0) ? "on" : "" }))) : null),
      dkSec(c.total ? dkRow("Steps", `${c.done || 0} of ${c.total}`) : null, min != null && min > 0 ? dkRow("Ends in", fmtDur(min), min < 15 ? "amb" : "") : null),
    ];
  }
  if (k === "ref") {
    const jobs = dkJobs();
    if (!jobs.length) return dkNone("No refinery jobs. Track one in Refinery timers.");
    return dkSec(dkLab("REFINERY JOBS"), jobs.slice(0, 5).map((j) => el("div", { class: "dk-job" },
      dkRow(j.terminal ? el("span", {}, el("span", smA("places", "Station hidden"), j.terminal), j.summary ? " · " + j.summary : "") : j.summary || "Job", j.left <= 0 ? "Ready" : fmtDur(j.left / 60), j.left <= 0 ? "good" : "mono"),
      dkBar(j.pct, j.left <= 0 ? "#3ccf8e" : "#5fc8ff"))));
  }
  if (k === "fuel") {
    const sh = s.ship || {};
    const h2 = dkPct01(sh.hydrogen), qf = dkPct01(sh.quantum_fuel);
    if (h2 == null && qf == null) return dkNone("Sit in a ship's seat to see its fuel.");
    return dkSec(s.vehicle ? smMark(dkLab(s.vehicle.toUpperCase()), "ship") : dkLab("YOUR SHIP"),
      h2 != null ? [dkRow("Hydrogen", h2 + "%", h2 < 20 ? "amb" : ""), dkBar(h2, "#f0b341")] : null,
      qf != null ? [dkRow("Quantum fuel", qf + "%", qf < 20 ? "amb" : ""), dkBar(qf, "#c58bf2")] : null,
      sh.shields != null ? [dkRow("Shields", dkPct01(sh.shields) + "%"), dkBar(dkPct01(sh.shields), "#5fa8ff")] : null,
      sh.hull != null ? [dkRow("Hull", dkPct01(sh.hull) + "%", dkPct01(sh.hull) < 40 ? "amb" : ""), dkBar(dkPct01(sh.hull), "#8ea0bf")] : null);
  }
  if (k === "bell") {
    const a = dkAlerts();
    if (!a.length) return dkNone("Nothing needs you right now.");
    return dkSec(el("div", { class: "dk-alerts" }, a.map((x) => el("div", { class: "dk-alert " + x.tone }, el("b", {}, x.title), x.sub ? el("span", {}, x.sub) : null))));
  }
  if (k === "tmr") return dkTimersBody();
  if (k === "calc") return dkCalcBody();
  if (k === "cnt") return dkCountersBody();
  if (k === "frd") return dkFriendsBody();
  if (k === "scan") return dkScanBody();
  if (k === "media") return dkMediaBody();
  if (k === "gear") return dkGearBody();
  if (k === "find") return dkSearchBody();
  return null;
}

// Friends: who's in game, who has Bastion open, and who's offline (names
// only, never where they are). Tap one to open them in Bastion.
async function dkFriendsLoad() {
  if (DK.set?.friends === false) return;
  try { DK.friends = { data: await sc("friends_list"), at: Date.now() }; }
  catch (e) { DK.friends = { err: String(e), at: Date.now() }; }
  if (DK.friends.data) await dkPartyLoad();
  dkPaint(DK.open === "frd");
}
// Party requests: every 20 seconds (they last 10 minutes). A new one opens
// the Friends ring by itself (when "Open by itself" is on).
async function dkPartyLoad() {
  if (DK.set?.friends === false || !DK.friends?.data) return;
  const before = new Set(partyOpen().incoming.map((r) => r.id)), first = !PARTY.primed;
  await partyLoad(false);
  const fresh = partyOpen().incoming.filter((r) => !before.has(r.id));
  if (fresh.length && !first && DK.started) dkAutoOpen("frd");
  dkPaint(DK.open === "frd");
}
function dkFriendsBody() {
  const F = DK.friends;
  const open = (target) => api.invoke("dock_open_in_main", { target }).catch(() => {});
  if (!F) return dkNone("Loading…");
  if (!F.data) return [dkNone("Sign in to Social Tools in Bastion to see your friends here."),
    el("div", { class: "dk-sec" }, el("button", { class: "dk-link", onclick: () => open({ kind: "friends" }) }, "Open Friends in Bastion"))];
  const all = F.data.friends || [], asks = F.data.incoming || [];
  const st = (m) => (m.online === "game" ? "game" : m.online === "app" ? "app" : "off");
  const COL = { game: "#3ccf8e", app: "#5fa8ff", off: "var(--dk-mut)" };
  const act = (fn) => async () => { await fn(); dkPaint(true); };
  // A friend's party state: ask (if they're online), asked (tap to take it back), their answer.
  const party = (m) => {
    const r = partySent(m.id);
    if (r?.answer === "yes") return el("span", { class: "dk-chip good", title: `Invite ${m.name} in game` }, "Up for it");
    if (r?.answer === "no") return el("span", { class: "dk-chip" }, "Not now");
    if (r) return el("button", { class: "dk-chip q", title: "Take the request back", onclick: act(() => partyCancel(r)) }, "Asked ✕");
    return st(m) === "off" ? null : el("button", { class: "dk-chip", title: `Ask ${m.name} to party up`, onclick: act(() => partyAsk(m)) }, "Party?");
  };
  const row = (m) => el("div", { class: "dk-frd-row" },
    el("button", { class: "dk-hit dk-frd", onclick: () => open({ kind: "member", id: m.id }) },
      el("span", { class: "dk-hit-l" }, el("b", {}, el("i", { class: "dk-frd-dot", style: `background:${COL[st(m)]}` }), el("span", { "data-no-tr": "", ...smA("friend", "Friend") }, m.name))),
      el("span", { class: "dk-hit-r" }, st(m) === "off" && m.seen_at ? ago(m.seen_at) : "")),
    party(m));
  // Open requests to answer; the last chat line shows under each (reply in Bastion).
  const partyIn = partyOpen().incoming.filter((r) => r.open !== false);
  const lastLine = (r) => { const m = (r.chat || []).slice(-1)[0]; return m ? el("div", { class: "dk-sub" }, el("span", {}, m.mine ? "You: " : ""), el("span", { "data-no-tr": "", ...(m.mine ? {} : smA("friend", "Message hidden")) }, m.text)) : null; };
  const asked = partyIn.length ? dkSec(dkLab("PARTY REQUESTS", "cy"), partyIn.map((r) => el("div", { class: "dk-party" },
    el("div", { class: "dk-r" }, el("b", { "data-no-tr": "", ...smA("friend", "Friend") }, r.from?.name || "A friend"), el("span", { class: "mono" }, ago(r.at))),
    r.note ? el("div", { class: "dk-sub", "data-no-tr": "", ...smA("friend", "Message hidden") }, r.note) : el("div", { class: "dk-sub" }, "wants to party up"),
    lastLine(r),
    el("div", { class: "dk-chips" }, el("button", { class: "dk-chip q", onclick: act(() => partyAnswer(r, true)) }, "I'm in"), el("button", { class: "dk-chip", onclick: act(() => partyAnswer(r, false)) }, "Not now")))),
    el("div", { class: "dk-sub" }, "Saying yes tells them; they invite you in game.")) : null;
  const group = (title, list, max) => list.length ? dkSec(el("div", { class: "dk-lab" }, el("span", {}, title), " · ", el("span", {}, String(list.length))), list.slice(0, max).map(row),
    list.length > max ? el("div", { class: "dk-sub" }, `+${list.length - max} more in Bastion`) : null) : null;
  const inGame = all.filter((m) => st(m) === "game"), app = all.filter((m) => st(m) === "app");
  const off = all.filter((m) => st(m) === "off").sort((a, b) => String(b.seen_at || "").localeCompare(String(a.seen_at || "")));
  return [
    asked,
    asks.length ? dkSec(el("button", { class: "dk-link", onclick: () => open({ kind: "friends" }) }, el("span", {}, asks.length === 1 ? "1 friend request" : `${asks.length} friend requests`), " · ", el("span", {}, "answer in Bastion"))) : null,
    all.length ? null : dkNone("No friends yet. Add someone by their RSI handle in Bastion."),
    group("IN GAME", inGame, 8), group("BASTION OPEN", app, 6), group("OFFLINE", off, 4),
    el("div", { class: "dk-sec" }, el("button", { class: "dk-link", onclick: () => open({ kind: "friends" }) }, "Open Friends in Bastion")),
  ];
}

// Timers: your countdowns (tap to pause or resume), quick starts, and your own.
function dkTimersBody() {
  const list = tmSorted();
  const rows = list.slice(0, 5).map((t) => {
    const done = tmDone(t), paused = tmPaused(t), left = tmLeft(t);
    return el("div", { class: "dk-job dk-tm" + (done ? " done" : "") },
      el("div", { class: "dk-r" },
        el("button", { class: "dk-tm-name", title: done ? "Restart" : paused ? "Resume" : "Pause", onclick: () => tmAct(t.id, done ? "restart" : paused ? "resume" : "pause").then(() => dkPaint(true)) },
          el("span", { "data-no-tr": "" }, t.name)),
        el("span", { class: done ? "good" : "mono" }, done ? "Done" : (paused ? "⏸ " : "") + tmClock(left)),
        el("button", { class: "dk-x", "aria-label": `Remove ${t.name}`, onclick: () => tmAct(t.id, "remove").then(() => dkPaint(true)) }, "✕")),
      dkBar(done ? 100 : 100 - (left / t.total_s) * 100, done ? "#3ccf8e" : paused ? "#8ea0bf" : "#ff9f5a"));
  });
  const name = el("input", { class: "dk-q dk-tm-in", type: "text", maxlength: "40", placeholder: "Name", value: DK.tmName || "", "aria-label": "Timer name" });
  const len = el("input", { class: "dk-q dk-tm-in", type: "text", placeholder: "25 or 1h30", value: DK.tmLen || "", "aria-label": "How long" });
  const start = async () => {
    const secs = tmParse(len.value);
    if (!secs) { len.focus(); len.classList.add("bad"); return; }
    if (await tmAdd(name.value, secs)) { DK.tmName = ""; DK.tmLen = ""; dkTyping(false); name.blur(); len.blur(); dkPaint(true); }
  };
  for (const inp of [name, len]) {
    inp.addEventListener("mousedown", () => { if (!DK.typing) dkTyping(true); });
    inp.addEventListener("focus", () => { if (!DK.typing) dkTyping(true); });
    inp.addEventListener("input", () => { DK.tmName = name.value; DK.tmLen = len.value; len.classList.remove("bad"); });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); dkTyping(false); inp.blur(); }
      if (e.key === "Enter") { e.preventDefault(); if (inp === name) len.focus(); else start(); }
    });
  }
  return [
    list.length ? dkSec(rows, list.length > 5 ? el("div", { class: "dk-sub" }, `+${list.length - 5} more in Bastion`) : null) : dkNone("No timers yet."),
    dkSec(dkLab("QUICK"), el("div", { class: "dk-chips" }, [[5, "5 min"], [10, "10 min"], [15, "15 min"], [30, "30 min"], [60, "1 h"]].map(([m, l]) =>
      el("button", { class: "dk-chip", onclick: () => tmAdd(l, m * 60).then(() => dkPaint(true)) }, l)))),
    dkSec(dkLab("YOUR OWN"), el("div", { class: "dk-tm-add" }, name, len, el("button", { class: "dk-chip q", onclick: start }, "Start"))),
    el("div", { class: "dk-sec dk-foot" }, "Enter starts it · Esc gives the game its keys back"),
  ];
}

// The counter the ring shows: the one tapped last (else the newest).
function dkCounterNow() {
  const l = CNT.list || [];
  if (!l.length) return null;
  const last = (c) => (c.taps || []).slice(-1)[0] || 0;
  return l.slice().sort((a, b) => last(b) - last(a))[0];
}
// Counters: + and − for each (the ring shows the one tapped last), and a new one.
function dkCountersBody() {
  const list = CNT.list || [];
  const top = dkCounterNow();
  const ordered = top ? [top, ...list.filter((c) => c !== top)] : list;
  const rows = ordered.slice(0, 5).map((c) => {
    const met = c.goal && c.count >= c.goal;
    return el("div", { class: "dk-job dk-ct" + (met ? " done" : "") },
      el("div", { class: "dk-r" },
        el("span", { class: "dk-ct-name", "data-no-tr": "" }, c.name),
        el("button", { class: "dk-ck dk-ct-b", "aria-label": `One less ${c.name}`, disabled: c.count <= 0 ? "" : null, onclick: () => ctAct(c.id, "minus").then(() => dkPaint(true)) }, "−"),
        el("span", { class: (met ? "good " : "") + "mono dk-ct-n", "data-no-tr": "" }, ctShown(c)),
        el("button", { class: "dk-ck eq dk-ct-b", "aria-label": `One more ${c.name}`, onclick: () => ctAct(c.id, "plus").then(() => dkPaint(true)) }, "+")),
      c.goal ? dkBar(Math.min(100, (c.count / c.goal) * 100), met ? "#3ccf8e" : "#6fd3c0") : null,
      el("div", { class: "dk-sub" }, tmJoin(...ctInfo(c))));
  });
  const name = el("input", { class: "dk-q dk-tm-in", type: "text", maxlength: "40", placeholder: "Name", value: DK.ctName || "", "aria-label": "Counter name" });
  const goal = el("input", { class: "dk-q dk-tm-in", type: "text", inputmode: "numeric", placeholder: "Goal", value: DK.ctGoal || "", "aria-label": "Goal (leave empty for none)" });
  const add = async () => {
    if (await ctAdd(name.value, ctGoal(goal.value))) { DK.ctName = ""; DK.ctGoal = ""; dkTyping(false); name.blur(); goal.blur(); dkPaint(true); }
  };
  for (const inp of [name, goal]) {
    inp.addEventListener("mousedown", () => { if (!DK.typing) dkTyping(true); });
    inp.addEventListener("focus", () => { if (!DK.typing) dkTyping(true); });
    inp.addEventListener("input", () => { DK.ctName = name.value; DK.ctGoal = goal.value; });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); dkTyping(false); inp.blur(); }
      if (e.key === "Enter") { e.preventDefault(); if (inp === name) goal.focus(); else add(); }
    });
  }
  return [
    list.length ? dkSec(rows, list.length > 5 ? el("div", { class: "dk-sub" }, `+${list.length - 5} more in Bastion`) : null) : dkNone("No counters yet. Add one for a mission you keep running."),
    dkSec(dkLab("NEW COUNTER"), el("div", { class: "dk-tm-add" }, name, goal, el("button", { class: "dk-chip q", onclick: add }, "Add"))),
    el("div", { class: "dk-sec dk-foot" }, "Reset or remove in Bastion · Esc gives the game its keys back"),
  ];
}

// Calculator: the same one as Bastion's (1.2M, 850k, %). Click the box to type.
function dkCalcBody() {
  DK.calc = DK.calc || { expr: "" };
  const C = DK.calc;
  const input = el("input", { class: "dk-q dk-calc-in", type: "text", value: C.expr, placeholder: "1.2M ÷ 4", "aria-label": "Sum", autocomplete: "off", spellcheck: "false" });
  const out = el("div", { class: "dk-big dk-calc-out" });
  const sub = el("div", { class: "dk-sub dk-calc-sub" });
  const show = () => {
    const r = calcTry(C.expr);
    out.textContent = r.v != null ? calcFmt(r.v) : C.expr.trim() ? (r.err || "…") : C.last != null ? calcFmt(C.last) : "0";
    out.classList.toggle("bad", !!r.err);
    sub.textContent = r.v != null ? calcShort(r.v) : "";
  };
  const press = (k) => {
    const r = calcKey(C.expr, k);
    if (r.done != null) { calcRemember(r.from, r.done); C.last = r.done; }
    C.expr = r.expr; input.value = C.expr; show();
  };
  input.addEventListener("mousedown", () => { if (!DK.typing) dkTyping(true); });
  input.addEventListener("focus", () => { if (!DK.typing) dkTyping(true); });
  input.addEventListener("input", () => { C.expr = input.value; show(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); dkTyping(false); input.blur(); }
    if (e.key === "Enter") { e.preventDefault(); press("eq"); }
  });
  show();
  return [
    dkSec(input, out, sub),
    dkSec(el("div", { class: "dk-calc-keys" }, CALC_KEYS.map(([label, k]) =>
      el("button", { class: "dk-ck" + (k === "eq" ? " eq" : /[÷×−+%]/.test(label) ? " op" : ""), "aria-label": { clear: "Clear", back: "Delete", eq: "Equals" }[k] || label, onclick: () => press(k || label) }, label)))),
    el("div", { class: "dk-sec dk-foot" }, "Click the box to type · Esc gives the game its keys back"),
  ];
}

// Quick settings, right in the dock. Everything else is in Bastion's Settings.
function dkGearBody() {
  const d = DK.set || {};
  const put = async (patch) => {
    try {
      const s = await call("get_settings");
      s.dock = { ...(s.dock || {}), ...patch };
      await call("save_settings", { settings: s });
      DK.set = s.dock;
      dkApplyLook();
      dkPaint(true);
    } catch (e) { console.warn(e); }
  };
  const pick = (label, key, opts) => el("div", { class: "dk-r" }, el("span", {}, label),
    el("div", { class: "dk-seg", role: "group", "aria-label": label }, opts.map(([v, l]) => el("button", { class: d[key] === v ? "on" : "", "aria-pressed": String(d[key] === v), onclick: () => put({ [key]: v }) }, l))));
  const tog = (label, key) => el("div", { class: "dk-r" }, el("span", {}, label),
    el("button", { class: "dk-tog" + (d[key] ? " on" : ""), role: "switch", "aria-checked": String(!!d[key]), "aria-label": label, onclick: () => put({ [key]: !d[key] }) }, d[key] ? "On" : "Off"));
  const horiz = d.edge === "top" || d.edge === "bottom";
  return [
    dkSec(pick("Edge", "edge", [["left", "Left"], ["right", "Right"], ["top", "Top"], ["bottom", "Bottom"]]),
      pick("Along it", "align", horiz ? [["start", "Left"], ["center", "Middle"], ["end", "Right"]] : [["start", "Top"], ["center", "Middle"], ["end", "Bottom"]])),
    dkSec(pick("Media ring", "media", [["off", "Off"], ["music", "Music apps"], ["any", "Any player"]])),
    dkSec(el("div", { class: "dk-r" }, el("span", {}, "Timers ring"), el("button", { class: "dk-tog" + (d.timers !== false ? " on" : ""), role: "switch", "aria-checked": String(d.timers !== false), "aria-label": "Timers ring", onclick: () => put({ timers: d.timers === false }) }, d.timers !== false ? "On" : "Off")),
      el("div", { class: "dk-r" }, el("span", {}, "Calculator ring"), el("button", { class: "dk-tog" + (d.calc !== false ? " on" : ""), role: "switch", "aria-checked": String(d.calc !== false), "aria-label": "Calculator ring", onclick: () => put({ calc: d.calc === false }) }, d.calc !== false ? "On" : "Off")),
      el("div", { class: "dk-r" }, el("span", {}, "Counters ring"), el("button", { class: "dk-tog" + (d.counters !== false ? " on" : ""), role: "switch", "aria-checked": String(d.counters !== false), "aria-label": "Counters ring", onclick: () => put({ counters: d.counters === false }) }, d.counters !== false ? "On" : "Off")),
      el("div", { class: "dk-r" }, el("span", {}, "Friends ring"), el("button", { class: "dk-tog" + (d.friends !== false ? " on" : ""), role: "switch", "aria-checked": String(d.friends !== false), "aria-label": "Friends ring", onclick: () => put({ friends: d.friends === false }).then(dkFriendsLoad) }, d.friends !== false ? "On" : "Off"))),
    dkSec(tog("See-through bar", "see_through"), tog("Numbers under rings", "hints"), tog("Keep empty rings", "keep_empty"), tog("Open by itself", "auto_open")),
    dkSec(el("div", { class: "dk-r" }, el("span", {}, "Solid"),
      el("input", { type: "range", min: "30", max: "100", step: "5", value: String(d.opacity ?? 90), "aria-label": "How solid", class: "dk-range",
        onchange: (e) => put({ opacity: Number(e.target.value) }) })),
      el("button", { class: "dk-link", onclick: () => api.invoke("dock_open_in_main", { target: { kind: "settings" } }).catch(() => {}) }, "More in Bastion's Settings")),
  ];
}

// ---------------------------------------------------------------------------
// Search: the same as Bastion's search (Ctrl K), plus what you own and your keys.
// ---------------------------------------------------------------------------
const DK_CHIPS = [["all", "All"], ["items", "Items"], ["ships", "Ships"], ["prices", "Prices"], ["yours", "Yours"], ["keys", "Keys"]];
function dkSearchBody() {
  const input = el("input", { class: "dk-q", type: "text", placeholder: "Items, ships, prices, keys…", value: DK.q, "aria-label": "Search Bastion", autocomplete: "off", spellcheck: "false" });
  // The dock can't take keys until asked (so the game keeps them); clicking
  // the box asks, and Esc or picking a result hands them back.
  input.addEventListener("mousedown", () => { if (!DK.typing) dkTyping(true); });
  input.addEventListener("focus", () => { if (!DK.typing) dkTyping(true); });
  input.addEventListener("input", () => { DK.q = input.value; dkRunSearch(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); dkTyping(false); input.blur(); }
    if (e.key === "Enter") { const first = DK.results.find((r) => DK.chip === "all" || r.chip === DK.chip); if (first) dkPick(first); }
  });
  const chips = el("div", { class: "dk-chips", role: "group", "aria-label": "Show" }, DK_CHIPS.map(([v, l]) => el("button", { class: "dk-chip" + (DK.chip === v ? " q" : ""), "aria-pressed": String(DK.chip === v), onclick: (e) => {
    DK.chip = v;
    for (const b of chips.children) { const me = b === e.currentTarget; b.classList.toggle("q", me); b.setAttribute("aria-pressed", String(me)); }
    dkDrawResults();
    dkReportSize();
  } }, l)));
  const box = el("div", { class: "dk-results", "aria-live": "polite" });
  DK.resultsBox = box;
  dkDrawResults();
  return [dkSec(el("div", { class: "dk-qbox" }, dkIcon("find", 14), input, el("span", { class: "dk-kbd" }, "Esc")), chips), box,
    el("div", { class: "dk-sec dk-foot" }, "Enter opens it in Bastion · Esc gives the game its keys back")];
}
async function dkTyping(on) {
  DK.typing = on;
  await api.invoke("dock_typing", { on }).catch(() => {});
}
function dkRunSearch() {
  clearTimeout(DK.searchTimer);
  DK.searchTimer = setTimeout(dkSearch, 140);
}
async function dkSearch() {
  const q = DK.q.trim(), ql = q.toLowerCase(), seq = ++DK.seq;
  if (!q) { DK.results = []; return dkDrawResults(); }
  const words = ql.split(/\s+/).filter(Boolean), has = (t) => words.every((w) => String(t || "").toLowerCase().includes(w));
  if (!DK.inv) DK.inv = await call("get_inventory").catch(() => null);
  if (!DK.kb) DK.kb = await call("keybinds").catch(() => null);
  const [commodities, vehicles, items] = await Promise.all([
    uexCached("commodities").catch(() => []), uexCached("vehicles").catch(() => []), call("search_items", { query: q, limit: 6 }).catch(() => []),
  ]);
  if (seq !== DK.seq) return;
  const out = [];
  for (const c of (commodities || []).filter((c) => has(`${c.name} ${c.code || ""}`)).slice(0, 4)) {
    const sell = Number(c.price_sell) || 0;
    out.push({ chip: "prices", group: "Prices", label: c.name, hint: sell ? fmt(sell) + " /SCU" : "Where to buy and sell", target: { kind: "commodity", id: c.id, name: c.name } });
  }
  for (const v of (vehicles || []).filter((v) => has(v.name_full || v.name)).slice(0, 4)) out.push({ chip: "ships", group: "Ships", label: v.name_full || v.name, hint: v.company_name || "", target: { kind: "ship", name: v.name_full || v.name } });
  for (const it of items || []) out.push({ chip: "items", group: "Items", label: it.name, hint: it.manufacturer || "", target: { kind: "item", item: it } });
  const mine = [];
  (DK.inv?.inventories || []).forEach((i) => (i.items || []).forEach((it) => { if (has(it.name)) mine.push({ name: it.name, count: it.count, where: i.title }); }));
  (S.state?.gear || []).forEach((g) => (g.items || []).forEach((it) => { if (has(it.name)) mine.push({ name: it.name, count: it.count, where: "Wearing" }); }));
  for (const m of mine.slice(0, 5)) out.push({ chip: "yours", group: "Yours", label: m.name, hint: `${m.where} · × ${m.count}`, target: { kind: "inventory" } });
  const binds = [...(DK.kb?.layouts?.[0]?.binds || []).filter((b) => !b.unbound), ...(DK.kb?.defaults?.binds || [])];
  const seen = new Set();
  for (const b of binds) {
    if (!has(b.label) || seen.has(b.mode + b.label)) continue;
    seen.add(b.mode + b.label);
    out.push({ chip: "keys", group: "Keys", label: b.label, hint: (b.keys || []).join(" + ") + (b.how ? ` · ${b.how}` : ""), sub: b.mode, target: { kind: "keys", q } });
    if (seen.size >= 5) break;
  }
  DK.results = out;
  dkDrawResults();
}
function dkDrawResults() {
  const box = DK.resultsBox;
  if (!box) return;
  const list = DK.results.filter((r) => DK.chip === "all" || r.chip === DK.chip);
  if (!DK.q.trim()) return setKids(box, el("div", { class: "dk-sec dk-none" }, "Type to search items, ships, prices, what you own and your keys."));
  if (!list.length) return setKids(box, el("div", { class: "dk-sec dk-none" }, "Nothing found. Try a shorter word."));
  const out = [];
  let g = null;
  for (const r of list.slice(0, 12)) {
    if (r.group !== g) { g = r.group; out.push(el("div", { class: "dk-lab dk-glab" }, g.toUpperCase())); }
    out.push(el("button", { class: "dk-hit", onclick: () => dkPick(r) }, el("span", { class: "dk-hit-l" }, el("b", {}, r.label), r.sub ? el("small", {}, r.sub) : null), el("span", { class: "dk-hit-r" }, r.hint)));
  }
  setKids(box, out);
  dkReportSize();
}
function dkPick(r) {
  dkTyping(false);
  api.invoke("dock_open_in_main", { target: r.target }).catch(() => {});
}

// Main window side: open what was picked in the dock.
function dockOpenInMain(t) {
  if (!t) return;
  if (t.kind === "commodity") openCommodity({ id: t.id, name: t.name });
  else if (t.kind === "ship") openShipInDatabase(t.name);
  else if (t.kind === "item") openCatalogItem(t.item);
  else if (t.kind === "keys") { S.kb.q = t.q || ""; go("keybinds"); }
  else if (t.kind === "inventory") go("inventory");
  else if (t.kind === "settings") goSettings("window");
  else if (t.kind === "friends") go("friends");
  else if (t.kind === "member" && t.id) openMember(t.id);
}

// ---------------------------------------------------------------------------
// Drawing. One root, painted in place, so rings don't flicker on each update.
// ---------------------------------------------------------------------------
function dkApplyLook() {
  const d = DK.set || {}, r = document.documentElement;
  r.dataset.dkEdge = d.edge || "right";
  r.dataset.dkAlign = d.align || "center";
  r.style.setProperty("--dk-a", String((d.opacity ?? 90) / 100));
  document.body.classList.toggle("dk-see", !!d.see_through);
  document.body.classList.toggle("dk-nohints", d.hints === false);
}

function dkToggle(k) {
  clearTimeout(DK.autoTimer);
  DK.auto = false;
  if (["find", "tmr", "calc", "cnt"].includes(DK.open) && k !== DK.open && DK.typing) dkTyping(false);
  DK.open = DK.open === k ? null : k;
  if (DK.open === "frd" && Date.now() - (DK.friends?.at || 0) > 20000) dkFriendsLoad();
  dkPaint(true);
}

function dkAutoOpen(k) {
  if (!DK.set?.auto_open || DK.hover || (DK.open && !DK.auto)) return;
  DK.open = k;
  DK.auto = true;
  clearTimeout(DK.autoTimer);
  DK.autoTimer = setTimeout(() => { if (DK.auto && !DK.hover) { DK.open = null; DK.auto = false; dkPaint(true); } }, 10000);
}

function dkRingButton(r, keepEmpty) {
  const C = 2 * Math.PI * 19, on = DK.open === r.k, empty = !r.show;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "46"); svg.setAttribute("height", "46"); svg.setAttribute("viewBox", "0 0 46 46"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("class", "dk-rg");
  svg.innerHTML = `<circle class="dk-bgc" cx="23" cy="23" r="19" stroke-width="3"/>` +
    (r.pct > 0 && !empty ? `<circle cx="23" cy="23" r="19" fill="none" stroke="${DK_COLORS[r.k]}" stroke-width="3" stroke-dasharray="${(C * r.pct / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 23 23)" stroke-linecap="round"/>` : "");
  const ic = r.k === "media" && DK.media?.cover ? dkRingCover()
    : el("span", { class: "dk-ri", style: `color:${DK_COLORS[r.k]}` }, dkIcon(r.k));
  return el("button", { class: "dk-rb" + (on ? " on" : "") + (empty && keepEmpty ? " empty" : ""), "aria-label": r.label, "aria-expanded": String(on), title: DK_NAMES[r.k], onclick: () => dkToggle(r.k) },
    svg, ic, r.hint && !empty ? el("small", {}, r.hint) : null, r.badge ? el("span", { class: "dk-badge" }, String(r.badge)) : null);
}

let dkSig = "";
function dkPaint(force) {
  if (!DK.root) return;
  const rings = dkRings(), keep = !!DK.set?.keep_empty;
  // Quantum and new alerts open by themselves.
  const qt = dkQt();
  // Open by itself once per jump: a blink out of "traveling" and back (within
  // 5 seconds) is still the same jump.
  if (qt.traveling) {
    if (!DK.qt.was && Date.now() - (DK.qt.travelAt || 0) > 5000) dkAutoOpen("qt");
    DK.qt.travelAt = Date.now();
  }
  DK.qt.was = qt.traveling;
  if (RS.lastAt && RS.lastAt !== DK.scanSeen) {
    DK.scanSeen = RS.lastAt;
    DK.scans = [RS.last, ...(DK.scans || [])].slice(0, 6);
    if (RS.last?.show?.dock !== false && DK.started) { dkAutoOpen("scan"); if (DK.open === "scan") force = true; }
  }
  const alerts = dkAlerts(), fresh = alerts.filter((a) => !DK.seenAlerts.has(a.id));
  alerts.forEach((a) => DK.seenAlerts.add(a.id));
  if (fresh.length && DK.started) dkAutoOpen("bell");
  // A section whose ring folded away closes too.
  if (DK.open && !keep && rings.some((r) => r.k === DK.open && !r.show)) DK.open = null;
  const visible = rings.filter((r) => r.sep || r.show || keep);
  const sig = JSON.stringify([visible.map((r) => [r.k, r.pct, r.hint, r.badge, r.show]), DK.open]);
  const typing = ["find", "tmr", "calc", "cnt"].includes(DK.open) && document.activeElement?.closest?.(".dk-panel") && (DK.open !== "cnt" || document.activeElement.tagName === "INPUT");
  if (!force && sig === dkSig && DK.open !== "qt" && DK.open !== "ref" && DK.open !== "job" && DK.open !== "tmr") return;
  if (DK.open === "scan" && !force && sig === dkSig) return;
  dkSig = sig;
  const bar = el("div", { class: "dk-bar-wrap", role: "toolbar", "aria-label": "Bastion ring dock", "aria-orientation": DK.set?.edge === "top" || DK.set?.edge === "bottom" ? "horizontal" : "vertical" },
    visible.map((r) => (r.sep ? el("div", { class: "dk-sep" }) : dkRingButton(r, keep))));
  let panel = null;
  if (DK.open) {
    const cur = DK.root.querySelector(".dk-panel");
    // Search and settings don't follow the game: keep them as they are
    // (and the search box with what's typed in it).
    if (cur && DK.panelFor === DK.open && (typing || DK.open === "find" || DK.open === "calc" || (DK.open === "scan" && !force) || (DK.open === "gear" && !force))) {
      panel = cur;
    } else {
      const head = el("div", { class: "dk-ph" }, dkIcon(DK.open, 14), el("span", {}, (DK.open === "media" && DK.media?.player ? `NOW PLAYING · ${DK.media.player}` : DK_NAMES[DK.open]).toUpperCase()), el("button", { class: "dk-x", "aria-label": "Close", onclick: () => dkToggle(DK.open) }, "✕"));
      if (cur && DK.panelFor === DK.open) {
        // Same section, new numbers (a quantum countdown ticks every second):
        // refill it in place. A new panel would replay its slide-in each time,
        // which flickered while quantum was open.
        panel = cur;
        setKids(cur, head, dkPanelBody(DK.open));
      } else {
        DK.panelFor = DK.open;
        panel = el("section", { class: "dk-panel", "aria-label": DK_NAMES[DK.open] }, head, dkPanelBody(DK.open));
      }
    }
  }
  // Swap only what changed: moving a focused search box would drop the focus.
  const oldBar = DK.root.querySelector(".dk-bar-wrap"), oldPanel = DK.root.querySelector(".dk-panel");
  if (oldBar) oldBar.replaceWith(bar); else DK.root.prepend(bar);
  if (oldPanel !== panel) { if (oldPanel) oldPanel.remove(); if (panel) DK.root.append(panel); }
  dkReportSize();
}

// Tell the window how big to be, and where the bar sits in it.
// (A timer, not requestAnimationFrame: a hidden window draws no frames, and
// the dock is still hidden when it first needs to say its size.)
function dkReportSize() {
  setTimeout(() => {
    const root = DK.root, bar = root?.querySelector(".dk-bar-wrap");
    if (!root || !bar) return;
    const horiz = DK.set?.edge === "top" || DK.set?.edge === "bottom";
    const size = { w: Math.ceil(root.scrollWidth), h: Math.ceil(root.scrollHeight), bar: Math.ceil(horiz ? bar.offsetWidth : bar.offsetHeight), off: Math.floor(horiz ? bar.offsetLeft : bar.offsetTop) };
    const key = JSON.stringify(size) + (DK.set?.edge || "") + (DK.set?.align || "");
    if (key === DK.lastSize) return;
    DK.lastSize = key;
    api.invoke("dock_layout", { size }).catch(() => {});
  }, 0);
}

function dockView() {
  if (!DK.root) {
    DK.root = el("div", { class: "dk-root" });
    DK.root.addEventListener("mouseenter", () => { DK.hover = true; });
    DK.root.addEventListener("mouseleave", () => { DK.hover = false; if (DK.auto) { clearTimeout(DK.autoTimer); DK.autoTimer = setTimeout(() => { if (DK.auto && !DK.hover) { DK.open = null; DK.auto = false; dkPaint(true); } }, 4000); } });
  }
  dkPaint(false);
  return DK.root;
}

// Start-up (called by app.js in the dock window).
async function dockStart() {
  DK.set = (await call("get_settings").catch(() => ({}))).dock || {};
  dkApplyLook();
  S.refJobs = (await call("refinery_jobs").catch(() => [])) || [];
  dkAlerts().forEach((a) => DK.seenAlerts.add(a.id)); // what's already there doesn't pop open
  DK.qt.was = dkQt().traveling;
  setInterval(async () => { S.refJobs = (await call("refinery_jobs").catch(() => S.refJobs)) || []; dkPaint(false); }, 30000);
  setInterval(() => dkPaint(false), 1000); // countdowns
  // Friends: about once a minute, the same as Bastion's own check.
  dkFriendsLoad();
  setInterval(dkFriendsLoad, 60000);
  setInterval(dkPartyLoad, 20000);
  tmWire(() => dkPaint(false));
  ctWire(() => dkPaint(true));
  await api.listen("dock-settings", async () => {
    DK.set = (await call("get_settings").catch(() => ({}))).dock || DK.set;
    dkApplyLook();
    DK.lastSize = "";
    dkPaint(true);
  });
  await api.listen("dock-media", (e) => {
    const m = e.payload || null;
    DK.media = m && m.title ? m : null;
    DK.mediaAt = Date.now();
    dkPaint(false);
  });
  addEventListener("blur", () => { if (DK.typing) dkTyping(false); });
  DK.started = true;
}

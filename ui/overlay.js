"use strict";
// The in-game overlay. Bastion's own see-through window on top of the game:
// it shows pop-ups for things Bastion already knows (from Game.log and the
// game's telemetry) and a small session bar. It never touches the game.

const T = window.__TAURI__;
const api = T ? { invoke: T.core.invoke, listen: T.event.listen } : window.MockBackend;
const call = (cmd, args) => api.invoke(cmd, args || {});
const PREVIEW = !T;

function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "style") n.setAttribute("style", v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : String(c));
  return n;
}
// Fixed line drawings (no outside text goes into these).
const ICONS = {
  scan: '<path d="M12 12l6-6M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5"/><circle cx="12" cy="12" r="1.2"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.8"/>',
  gear: '<circle cx="7" cy="18" r="2.5"/><circle cx="17" cy="18" r="2.5"/><path d="M7 15.5V9l5-4 5 4v6.5"/><path d="M3 9h18"/>',
  hull: '<path d="M4 15l2-6h12l2 6"/><path d="M3 15h18l-2 4H5z"/><path d="M12 9V5"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5a3 3 0 0 1 0 6M18 14c2 .8 3 3 3 6"/>',
  blueprint: '<path d="M4 4h12l4 4v12H4z"/><path d="M16 4v4h4M8 12h8M8 16h5"/>',
  star: '<path d="M12 3.2l2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8-5.3 2.8 1-6L3.3 9.6l6-.9z"/>',
  armor: '<path d="M12 3c4 0 7 3 7 7v4h-4v-3H9v3H5v-4c0-4 3-7 7-7z"/><path d="M8 18h8"/><path d="M9 14v4M15 14v4"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M14.5 9.2c-.6-.8-1.5-1.2-2.6-1.2-1.6 0-2.6.8-2.6 1.9 0 2.6 5.6 1.4 5.6 4.2 0 1.1-1.1 1.9-2.8 1.9-1.2 0-2.2-.5-2.8-1.3M12 6.5V8M12 16v1.5"/>',
  flask: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 001.8 3h10.4a2 2 0 001.8-3l-5-9V3"/><path d="M7.5 15h9"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  shield: '<path d="M12 3l7 3v5.5c0 4.4-3 7.6-7 9.5-4-1.9-7-5.1-7-9.5V6z"/><path d="M9 12l2 2 4-4"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0113 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  quantum: '<circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="10" ry="4"/><ellipse cx="12" cy="12" rx="4" ry="10"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
};
function icon(key, size) {
  const s = document.createElement("span");
  s.style.display = "inline-flex";
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[key] || ICONS.blueprint}</svg>`;
  return s;
}
const SHIELD_MARK = () => {
  const s = document.createElement("span");
  s.style.display = "inline-flex";
  s.innerHTML = '<svg viewBox="0 0 100 100" width="11" height="11" aria-hidden="true"><path d="M50 6 88 22v28c0 24-17 38-38 44C29 88 12 74 12 50V22Z" fill="none" stroke="#d23545" stroke-width="10" stroke-linejoin="round"/></svg>';
  return s;
};
const COLORS = { green: "var(--green)", red: "var(--red)", blue: "var(--blue)", amber: "var(--amber)" };
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const short = (n) => (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1) + "M" : Math.abs(n) >= 1e4 ? (n / 1e3).toFixed(1) + "k" : fmt(n));
const normName = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

let O = null; // overlay settings
let state = null;

// Where the session bar goes: your choice, or a bottom corner away from the pop-ups.
function barPlace() {
  const at = O.bar_at || "auto";
  if (at !== "auto") return at;
  return O.corner === "bottom-left" ? "bottom-right" : "bottom-left";
}

function applySettings() {
  const s = { small: 0.85, medium: 1, large: 1.2 }[O.size] || 1;
  document.documentElement.style.setProperty("--s", String(s));
  document.body.style.opacity = String((O.opacity || 90) / 100);
  // When the bar shares a spot with the pop-ups, the pop-ups move past it.
  const bar = O.session_bar ? barPlace() : "";
  document.getElementById("stack").className = "ov-stack " + O.corner + (bar === O.corner ? " past-bar" : "");
  document.getElementById("banner").className = "ov-banner-slot " + O.banner_at + (bar === O.banner_at + "-center" ? " past-bar" : "");
  drawBar();
}

// ---- Pop-ups ----
// kind: which setting it follows (blueprint, wanted, set_done, money, …).
// p: { icon, color, title, sub, tags, kicker, pic }
// What the overlay shows (or skips) goes in Bastion's log, for bug reports.
// The overlay breaking: noted in Recent problems (Settings › Help) with a code.
const probNote = (text) => { if (!PREVIEW) api.invoke("ui_problem", { source: "crash", place: "overlay", text: String(text).slice(0, 400) }).catch(() => {}); };
addEventListener("error", (e) => { if (e.message) probNote(`${e.message} (${String(e.filename || "").split("/").pop()}:${e.lineno || 0})`); });
addEventListener("unhandledrejection", (e) => probNote(e.reason && e.reason.message ? e.reason.message : String(e.reason)));
const note = (text) => { if (!PREVIEW) call("overlay_note", { text: String(text).slice(0, 200) }).catch(() => {}); };
// While a game menu is open (newer telemetry), pop-ups wait and show after.
let held = [];
// The newest snapshot decides: an alert that comes with the menu opening waits too.
let nowSnap = null;
const menuOpen = () => { const sn = nowSnap || prevSnap; return !!(O && O.wait_in_menus !== false && sn && sn.game && sn.game.menu_open); };
// Streamer mode: a pop-up's sm_title, sm_sub, sm_pill and sm_pillSub say which
// kind of thing that line shows; hidden kinds become a word ("Place hidden").
function smScrub(p) {
  const SM = window.SM;
  if (!SM || !SM.on) return p;
  const out = { ...p };
  for (const f of ["title", "sub", "pill", "pillSub"]) { const k = p["sm_" + f]; if (k && out[f] && SM.hides(k)) out[f] = SM.text(k, out[f]); }
  return out;
}
const SM_on = (kind) => !!(window.SM && window.SM.hides(kind));
const smA = (kind, label) => (window.SM ? window.SM.attrs(kind, label) : {});

function popup(kind, p, forceStyle) {
  if (!O) return note(`not ready, skipped ${kind}: ${p.title}`);
  p = smScrub(p);
  if (menuOpen() && !forceStyle) { held.push([kind, p]); held = held.slice(-4); return note(`menu open, holding ${kind}: ${p.title}`); }
  let style = forceStyle || (O.events || {})[kind] || "default";
  if (style === "off") return note(`${kind} is off, skipped: ${p.title}`);
  note(`${kind}: ${p.title}${document.hidden ? " (overlay hidden)" : ""}`);
  if (style === "default") style = O.style || "card";
  const c = COLORS[p.color] || COLORS.green;
  const ms = (O.seconds || 6) * 1000;
  const ico = (size) => {
    const box = el("span", { class: "ov-ico" }, icon(p.icon, size));
    if (p.pic) p.pic.then((src) => { if (src) { box.replaceChildren(el("img", { src, alt: "" })); } }).catch(() => {});
    return box;
  };
  let node, slot;
  if (style === "banner") {
    slot = document.getElementById("banner");
    node = el("div", { class: "ov-banner ov-in", role: "status", style: `--c:${c}` }, ico(28),
      el("div", { class: "ov-body" }, el("div", { class: "ov-kicker" }, p.kicker || "Bastion"), el("div", { class: "ov-big" }, p.title), p.sub ? el("div", { class: "ov-sub" }, p.sub) : null),
      SHIELD_MARK(), el("span", { class: "ov-timer", style: `animation-duration:${ms}ms` }));
  } else if (style === "compact") {
    slot = document.getElementById("stack");
    node = el("div", { class: "ov-pill ov-in", role: "status", style: `--c:${c}` }, el("span", { class: "ov-pi" }, icon(p.icon, 16)), el("b", {}, p.pill || p.title), p.pillSub ? el("span", {}, "· " + p.pillSub) : null);
  } else {
    slot = document.getElementById("stack");
    node = el("div", { class: "ov-card ov-in", role: "status", style: `--c:${c}` }, ico(20),
      el("div", { class: "ov-body" },
        el("div", { class: "ov-brand" }, SHIELD_MARK(), el("span", {}, "BASTION"), el("span", { class: "grow" }), el("span", {}, "now")),
        el("div", { class: "ov-title" }, p.title), p.sub ? el("div", { class: "ov-sub" }, p.sub) : null,
        (p.tags || []).length ? el("div", { class: "ov-tags" }, p.tags.map((t) => el("span", { class: "ov-tag" + (t.good ? " good" : "") }, t.star ? icon("star", 11) : null, t.text))) : null),
      el("span", { class: "ov-timer", style: `animation-duration:${ms}ms` }));
  }
  slot.prepend(node);
  // Up to three at once; older ones fade a little.
  const kids = [...slot.children].filter((k) => !k.classList.contains("ov-out") && k.id !== "qt-live");
  kids.forEach((k, i) => k.classList.toggle("ov-old", i > 0));
  kids.slice(3).forEach((k) => k.remove());
  setTimeout(() => { node.classList.add("ov-out"); setTimeout(() => node.remove(), 380); }, ms);
}

// ---- Blueprint pictures (from the Wiki, the same ones the library shows) ----
let bpList = null, bpListAt = 0;
async function blueprintByName(name) {
  if (!bpList || Date.now() - bpListAt > 10 * 60e3) {
    const d = await call("blueprints").catch(() => null);
    bpList = (d && d.items) || [];
    bpListAt = Date.now();
  }
  const n = normName(name);
  return bpList.find((b) => normName(b.name) === n) || bpList.find((b) => normName(b.name).startsWith(n)) || null;
}
async function pictureOf(b) {
  if (!b || !b.output_uuid) return null;
  const url = await call("item_image", { uuid: b.output_uuid }).catch(() => "");
  if (!url) return null;
  const small = url.includes("/thumb/") ? url.replace(/\/\d+px-([^/?]+)(\?|$)/, "/160px-$1$2") : url;
  const f = (await call("picture_file", { url: small }).catch(() => null)) || (small !== url ? await call("picture_file", { url }).catch(() => null) : null);
  if (!f) return null;
  return f.startsWith("data:") || !T ? f : T.core.convertFileSrc(f, "piimg");
}

function onBlueprint(ev) {
  const [setName, have, of] = ev.set || [];
  const b = blueprintByName(ev.name);
  const pic = b.then(pictureOf);
  if (setName && have === of && O.events.set_done !== "off") {
    return popup("set_done", { icon: "armor", color: "green", kicker: "Set complete", title: setName, sub: `${ev.name} received · all ${of} pieces owned`,
      pill: `Set complete: ${setName}`, pillSub: `all ${of}`, tags: [{ text: "Set complete", good: true }], pic });
  }
  const sub = setName ? `${setName} set: ${have} of ${of}` : "";
  b.then((x) => {
    const line = [x && x.type, x && x.grade ? "Grade " + x.grade : "", sub].filter(Boolean).join(" · ");
    if (ev.wanted) popup("wanted", { icon: "star", color: "amber", kicker: "On your wanted list", title: ev.name, sub: line, pill: `Blueprint: ${ev.name}`, pillSub: "was wanted",
      tags: [{ text: "Was on your wanted list", star: true }], pic });
    else popup("blueprint", { icon: "blueprint", color: "green", kicker: "Blueprint received", title: `Blueprint received: ${ev.name}`, sub: line, pill: `Blueprint: ${ev.name}`, pillSub: setName ? `${have}/${of}` : "", pic });
  });
}

// ---- Social Tools alerts (sent by the main window) ----
const SOCIAL_LOOK = {
  reminder: ["calendar", "blue", "Starting soon"],
  event_moved: ["calendar", "amber", "Calendar"],
  trade_msg: ["chat", "blue", "Trade Board"],
  friend_req: ["people", "green", "Friend request"],
  join_req: ["people", "amber", "Join request"],
  friend_online: ["people", "green", "Friend online"],
  party_req: ["people", "blue", "Party request"],
  party_yes: ["people", "green", "Party up"],
  afk: ["clock", "amber", "AFK warning"],
  afk_last: ["clock", "red", "Last AFK warning"],
  helmet: ["shield", "amber", "Helmet reminder"],
};
// What a social pop-up says while streamer mode hides pop-up details.
const SOCIAL_PLAIN = {
  reminder: ["An event is starting soon", "Open Bastion to see which"], event_moved: ["An event changed", "Open Bastion to see which"],
  trade_msg: ["New message", "Open Bastion to see who"], friend_req: ["New friend request", "Open Bastion to see who"],
  join_req: ["New join request", "Open Bastion to see who"], friend_online: ["A friend came online", ""],
  party_req: ["A friend wants to party up", "Answer in Bastion or the ring dock"], party_yes: ["A friend is up for a party", "Invite them in game"],
};
function onSocial(ev) {
  const [ic, color, kicker] = SOCIAL_LOOK[ev.alert] || ["people", "blue", "Bastion"];
  if (SM_on("toasts") && SOCIAL_PLAIN[ev.alert]) { const [title, sub] = SOCIAL_PLAIN[ev.alert]; ev = { ...ev, title, sub, pill: title, pill_sub: "" }; }
  // AFK warnings come as a banner, and show even while a game menu is open.
  popup(ev.alert, { icon: ic, color, kicker, title: ev.title, sub: ev.sub || "", pill: ev.pill || ev.title, pillSub: ev.pill_sub || "" }, ev.alert.startsWith("afk") ? "banner" : undefined);
}

// ---- Things to watch ----
const seenTx = new Set();
let prevSnap = null;
let jobsSeen = null;
let hoursShown = null;

function onCore(ev) {
  switch (ev.kind) {
    case "overlay_changed": loadSettings(); break;
    case "overlay_test": test(ev.style); break;
    case "overlay_social": onSocial(ev); break;
    case "blueprint_received": onBlueprint(ev); break;
    case "rs_scan": {
      // RS scanning: what the signature in the scan window (or typed in) is.
      if (ev.show && ev.show.overlay === false) break;
      const b = ev.result && ev.result.best, n = (v) => Number(v || 0).toLocaleString("en-US");
      const name = b ? `${b.short} ×${b.rocks}${b.exact ? "" : "?"}` : `No match for ${n(ev.value)}`;
      popup("rs_scan", { icon: "scan", color: b ? (b.exact ? "green" : "amber") : "amber", kicker: SM_on("rs") ? "RS scan" : `RS scan · ${n(ev.value)}`, title: name, sm_title: "rs", sm_sub: "rs", sm_pill: "rs", sm_pillSub: "rs",
        sub: b ? `${b.rocks} ${b.kind === "salvage" ? "piece" : "rock"}${b.rocks === 1 ? "" : "s"} · ${n(b.each)} each · ${b.exact ? "Exact" : "Off by " + n(Math.abs(b.off))}` : "Check the number, or it may be a material Bastion doesn't know yet",
        pill: name, pillSub: `RS ${n(ev.value)}` });
      break;
    }
    case "rs_unreadable":
      popup("rs_scan", { icon: "scan", color: "amber", kicker: "RS scanning", title: "Can't read the scan window", sub: "Set it up again in Bastion: Settings › Mining › Pick the area…", pill: "Can't read the scan window", pillSub: "Settings › Mining" });
      break;
    case "transaction": {
      if (seenTx.has(ev.id)) break;
      seenTx.add(ev.id);
      if (Math.abs(ev.delta) < (O.money_min || 0)) { note(`money under the minimum, skipped: ${ev.delta}`); break; }
      const sign = ev.delta >= 0 ? "+" : "−";
      popup("money", { icon: "coin", color: ev.delta >= 0 ? "green" : "red", kicker: ev.delta >= 0 ? "aUEC in" : "aUEC out", title: `${sign}${fmt(Math.abs(ev.delta))} aUEC`,
        sub: [ev.note, ev.location].filter(Boolean).join(" · "), pill: `${sign}${fmt(Math.abs(ev.delta))} aUEC`, pillSub: ev.location || "",
        sm_title: "money", sm_pill: "money", sm_sub: ev.location ? "location" : "", sm_pillSub: "location" });
      refreshState();
      break;
    }
    case "kill": {
      ev = { ...ev, kind: ev.record_kind || "kill" };
      const nice = (k) => /SecurityNetwork/i.test(k) ? "Security network" : /^AIModule_Unmanned/i.test(k) ? "Automated defences" : k;
      if (ev.kind === "ship_lost" || ev.kind === "ship_kill") {
        const lost = ev.kind === "ship_lost", state = (ev.zone || "Destroyed").toLowerCase();
        const by = ev.killer && ev.killer !== "Unknown" && ev.killer !== ev.victim ? nice(ev.killer_npc ? "an NPC" : ev.killer) : "";
        popup("kills", lost
          ? { icon: "target", color: "red", kicker: "Ship lost", title: `${ev.weapon || "Your ship"} ${state}`, sub: [by && "By " + by, ev.damage_type].filter(Boolean).join(" · "), pill: `${ev.weapon || "Ship"} ${state}`, pillSub: by || ev.damage_type }
          : { icon: "target", color: "green", kicker: "Ship kill", title: `You ${state} a ${ev.victim}`, sub: ev.damage_type, pill: `${ev.victim} ${state}`, pillSub: ev.damage_type });
        break;
      }
      if (ev.kind === "revived") {
        popup("kills", { icon: "shield", color: "blue", kicker: "Revived", title: "Back on your feet", sub: "Downed, then revived", pill: "Revived", pillSub: "" });
        break;
      }
      if (ev.kind === "backspace" || ev.kind === "suicide") {
        popup("kills", { icon: "target", color: "amber", kicker: "Backspace", title: "You backspaced", sub: "Respawned", pill: "Backspace", pillSub: "respawned" });
        break;
      }
      if (ev.kind !== "kill" && ev.kind !== "death") break;
      const kill = ev.kind === "kill";
      const who = kill ? (ev.victim_npc ? "an NPC" : ev.victim) : ev.killer_npc ? "an NPC" : nice(ev.killer);
      // Since 4.4 the game doesn't say who killed you: then it's just "You died".
      const known = who && who !== "Unknown";
      popup("kills", { icon: "target", color: kill ? "green" : "red", kicker: kill ? "Kill" : "Death", title: kill ? `You killed ${who}` : known ? "You were killed" : "You died",
        sub: [kill ? "" : known ? "By " + who : "", ev.weapon, ev.damage_type, ev.zone].filter((x) => x && x !== "On foot").join(" · "), pill: kill ? `Killed ${who}` : known ? "You were killed" : "You died", pillSub: kill ? ev.weapon : known ? who : ev.damage_type });
      break;
    }
    case "telemetry": {
      const { kind, ...snap } = ev;
      const where = (snap.location || []).slice(-1)[0] || "";
      const wasMenu = menuOpen();
      nowSnap = snap;
      qtTrack(snap);
      if (prevSnap) {
        if (prevSnap.armistice != null && snap.armistice != null && prevSnap.armistice !== snap.armistice)
          popup("armistice", { icon: "shield", color: snap.armistice ? "green" : "amber", kicker: "Armistice", title: snap.armistice ? "Entered Armistice" : "Left Armistice", sub: where, pill: snap.armistice ? "Armistice" : "Left Armistice", pillSub: where, sm_sub: "location", sm_pillSub: "location" });
        if (prevSnap.qt_destination && !snap.qt_destination && qtLongEnough())
          popup("quantum", { icon: "quantum", color: "blue", kicker: "Quantum", title: "Quantum jump arrived", sub: prevSnap.qt_destination, pill: "Arrived", pillSub: prevSnap.qt_destination, sm_sub: "quantum", sm_pillSub: "quantum" });
        newerAlerts(prevSnap, snap);
      }
      prevSnap = snap;
      if (wasMenu && !menuOpen() && held.length) { const h = held; held = []; h.forEach(([k, p]) => popup(k, p)); }
      drawQuantum(snap); drawPerf(snap);
      if (state) { state.snapshot = snap; drawBar(); }
      break;
    }
    case "resync": loadSettings(); refreshState(); break;
    case "update_ready":
      popup("update", { icon: "download", color: "blue", kicker: "Bastion update", title: `Bastion ${ev.version} is ready`,
        sub: "It installs when you close Bastion. Nothing changes mid-game.", pill: `Bastion ${ev.version} ready`, pillSub: "installs when you close Bastion" });
      break;
  }
}

// ---- Newer telemetry (PTU, Dec 2026+): alerts from what changed ----
function newerAlerts(a, b) {
  // CrimeStat went up or down.
  if (a.crime_stat != null && b.crime_stat != null && a.crime_stat !== b.crime_stat) {
    const up = b.crime_stat > a.crime_stat;
    popup("crimestat", { icon: "shield", color: up ? "amber" : "green", kicker: "CrimeStat", title: b.crime_stat ? `CrimeStat is now ${b.crime_stat}` : "CrimeStat cleared",
      sub: up ? "Security may come looking for you" : "", pill: b.crime_stat ? `CrimeStat ${b.crime_stat}` : "CrimeStat cleared" });
  }
  const ca = a.contract, cb = b.contract;
  // A contract you just took.
  // Game.log and telemetry each report the same contract with their own ID,
  // so a name announced in the last two minutes counts as the same one.
  const nameKey = "name:" + (cb?.title || "").trim().toLowerCase();
  const recent = (k) => announcedAt.has(k) && Date.now() - announcedAt.get(k) < 120e3;
  if (cb && cb.accepted_at && (!ca || ca.id !== cb.id) && !announced.has(cb.id) && !recent(nameKey) && Date.now() - new Date(cb.accepted_at).getTime() < 120e3) {
    announced.add(cb.id);
    announcedAt.set(nameKey, Date.now());
    const n = cb.total || (cb.objectives || []).length;
    popup("contract_new", { icon: "check", color: "blue", kicker: "Contract accepted", title: cb.title,
      sub: cb.objective ? (n > 1 ? `${n} objectives · ` : "") + cb.objective : "", pill: "Contract accepted", pillSub: cb.title, sm_sub: "places" });
  }
  // An objective of the tracked contract got done.
  if (ca && cb && ca.id === cb.id && cb.done > ca.done) {
    popup("objective", { icon: "check", color: "green", kicker: "Contract", title: cb.total && cb.done >= cb.total ? "All objectives done" : `Objective ${cb.done} of ${cb.total} done`,
      sub: cb.objective ? "Next: " + cb.objective : cb.title, pill: `Objective ${cb.done}/${cb.total}`, pillSub: cb.title, sm_sub: cb.objective ? "places" : "" });
  }
  gearCheck(b);
  const sa = a.ship, sb = b.ship;
  if (sa && sb) {
    // A shield face dropped to nothing.
    // Only damage counts: not shields powering down for NAV mode, a mode
    // switch, boarding or swapping ships, or every face going at once.
    const fa = sa.faces || [], fb = sb.faces || [];
    const down = fb.filter((v, i) => v <= 0.02 && (fa[i] ?? 1) > 0.02).length;
    const sameShip = (a.vehicle || "") === (b.vehicle || "") && fa.length === fb.length;
    const steady = sa.mode === sb.mode && sb.mode !== "NAV" && sa.spooled !== false && sb.spooled !== false;
    const allAtOnce = fb.length > 1 && fb.every((v) => v <= 0.02);
    if (down && fb.length && sameShip && steady && !allAtOnce) {
      const up = fb.filter((v) => v > 0.02).length;
      popup("shield_face", { icon: "shield", color: "red", kicker: "Shields", title: "A shield face is down", sub: `${up} of ${fb.length} faces still up`, pill: "Shield face down", pillSub: `${up}/${fb.length} up` });
    }
    // Hull fell below a quarter.
    if (sa.hull != null && sb.hull != null && sa.hull >= 0.25 && sb.hull < 0.25)
      popup("hull_low", { icon: "hull", color: "red", kicker: "Hull", title: `Hull ${Math.round(sb.hull * 100)}%`, sub: "Get clear, or get ready to bail", pill: `Hull ${Math.round(sb.hull * 100)}%` });
    // NAV / SCM / Stealth.
    if (sa.mode && sb.mode && sa.mode !== sb.mode)
      popup("master_mode", { icon: "target", color: "blue", kicker: "Ship mode", title: `${sb.mode} mode`, sub: sb.mode === "NAV" ? "Shields and weapons are off for speed" : "", pill: `${sb.mode} mode` });
  }
}

// Landing gear still down after take-off: once you've been flying with the
// gear out, above GEAR_SPEED m/s, for GEAR_SECONDS. Once per take-off: it
// resets when the gear goes up, you land, or you leave the ship.
const GEAR_SPEED = 30, GEAR_SECONDS = 10;
let gearSince = 0, gearTold = false;
function gearCheck(snap) {
  const s = snap && snap.ship;
  const out = s && s.gear === "Deployed" && s.landed === false;
  if (!out) { gearSince = 0; if (!s || s.landed || s.gear === "Retracted" || s.gear === "Retracting") gearTold = false; return; }
  const q = s.quantum && s.quantum.state;
  if ((s.speed || 0) < GEAR_SPEED || q === "Aligning" || q === "Traveling") { gearSince = 0; return; }
  if (!gearSince) gearSince = Date.now();
  if (!gearTold && Date.now() - gearSince >= GEAR_SECONDS * 1000) {
    gearTold = true;
    popup("gear_down", { icon: "gear", color: "amber", kicker: "Landing gear", title: "Landing gear is still down",
      sub: "Raise it now that you're flying", pill: "Gear still down" });
  }
}

// Contracts already announced, so one never pops up twice.
const announced = new Set();
const announcedAt = new Map();

// "Quantum jump arrived" only after a real trip: short hops (under
// QT_MIN_SECONDS of travel) arrive almost as soon as they start, so no pop-up.
const QT_MIN_SECONDS = 10;
let qtTrip = null; // { since: ms when travel was first seen, eta: longest ETA seen }
function qtTrack(snap) {
  const q = snap && snap.ship && snap.ship.quantum;
  if (!snap || !snap.qt_destination) return;
  if (q && q.state === "Traveling") {
    if (!qtTrip) qtTrip = { since: Date.now(), eta: 0 };
    if (q.eta_s > qtTrip.eta) qtTrip.eta = q.eta_s;
  }
}
function qtLongEnough() {
  const t = qtTrip; qtTrip = null;
  return !!t && ((Date.now() - t.since) / 1000 >= QT_MIN_SECONDS || t.eta >= QT_MIN_SECONDS);
}

// Countdown at the top during a quantum jump.
let qtFrom = null;
function drawQuantum(snap) {
  const box = document.getElementById("qt");
  const q = snap && snap.ship && snap.ship.quantum;
  const live = q && ["Aligning", "Spooling", "Traveling"].includes(q.state);
  const style = !O ? "off" : O.quantum_style || (O.quantum_countdown === false ? "off" : "top");
  const old = document.getElementById("qt-live");
  const clear = () => { box.hidden = true; if (old) old.remove(); };
  if (!O || !O.on || style === "off" || !live || menuOpen()) { clear(); if (!live) qtFrom = null; return; }
  if (q.state === "Traveling" && q.left_m > 0 && (!qtFrom || q.left_m > qtFrom)) qtFrom = q.left_m;
  const eta = q.eta_s > 0 ? `${Math.floor(q.eta_s / 60)}:${String(Math.round(q.eta_s % 60)).padStart(2, "0")}` : "";
  const pct = Math.max(0, Math.min(100, q.state === "Traveling" ? (qtFrom ? 100 * (1 - q.left_m / qtFrom) : 0) : 100 * (q.state === "Aligning" ? (q.calibration || 0) : (q.spool || 0))));
  const m = q.left_m || 0;
  const dist = m >= 1e9 ? (m / 1e9).toFixed(1) + " Gm" : m >= 1e6 ? (m / 1e6).toFixed(1) + " Mm" : m > 0 ? Math.round(m / 1000).toLocaleString() + " km" : "";
  const word = q.state === "Aligning" ? "Aligning · calibrating" : q.state === "Spooling" ? "Spooling" : "Quantum travel";
  const where = [q.destination ? "To " + (window.SM ? window.SM.text("quantum", q.destination) : q.destination) : "", dist ? dist + " left" : ""].filter(Boolean).join(" · ");
  const track = () => el("div", { class: "ov-qtrack" }, el("div", { style: `width:${pct}%` }));
  if (style === "top") {
    if (old) old.remove();
    box.hidden = false;
    box.className = "ov-qt" + (O.banner_at === "top" && document.getElementById("banner").children.length ? " past-banner" : "");
    box.replaceChildren(
      el("div", { class: "row" }, el("span", { class: "k" }, word.toUpperCase()), el("span", { class: "eta" }, eta)),
      el("div", { class: "to" }, where),
      el("div", { class: "track" }, el("div", { class: "fill", style: `width:${pct}%` })));
    return;
  }
  // Card, compact or banner: stays up for the whole jump, updated in place.
  box.hidden = true;
  const c = "#c58bf2";
  let node;
  if (style === "banner") {
    node = el("div", { class: "ov-banner ov-qlive", id: "qt-live", "data-style": style, role: "status", style: `--c:${c}` },
      el("span", { class: "ov-ico" }, icon("quantum", 28)),
      el("div", { class: "ov-body" }, el("div", { class: "ov-kicker" }, word), el("div", { class: "ov-big" }, eta || (q.destination || "Quantum")), where ? el("div", { class: "ov-sub" }, where) : null, track()),
      SHIELD_MARK());
  } else if (style === "compact") {
    node = el("div", { class: "ov-pill ov-qlive", id: "qt-live", "data-style": style, role: "status", style: `--c:${c}` },
      el("span", { class: "ov-pi" }, icon("quantum", 16)), el("b", {}, eta || word), dist ? el("span", {}, "· " + dist) : null);
  } else {
    node = el("div", { class: "ov-card ov-qlive", id: "qt-live", "data-style": style, role: "status", style: `--c:${c}` },
      el("span", { class: "ov-ico" }, icon("quantum", 20)),
      el("div", { class: "ov-body" },
        el("div", { class: "ov-brand" }, SHIELD_MARK(), el("span", {}, "BASTION"), el("span", { class: "grow" }), el("span", {}, word)),
        el("div", { class: "ov-title" }, eta ? eta + (q.destination ? " to " + q.destination : "") : (q.destination || "Quantum")),
        dist ? el("div", { class: "ov-sub" }, dist + " left") : null, track()));
  }
  const slot = document.getElementById(style === "banner" ? "banner" : "stack");
  if (old && old.parentNode === slot && old.dataset.style === style) old.replaceWith(node);
  else { if (old) old.remove(); slot.prepend(node); }
}

// Small FPS / ping / server strip (needs "Game Telemetry Debug Info: Yes").
function drawPerf(snap) {
  const box = document.getElementById("perf");
  const d = snap && snap.game && snap.game.debug;
  if (!O || !O.on || !O.perf_strip || !d || !d.fps) { box.hidden = true; return; }
  box.hidden = false;
  box.replaceChildren(
    el("span", { class: d.fps < 30 ? "bad" : "" }, `${Math.round(d.fps)} FPS`),
    d.ping_ms ? el("span", { class: d.ping_ms > 150 ? "bad" : "" }, `${Math.round(d.ping_ms)} ms`) : null,
    d.server_fps ? el("span", { class: d.server_fps < 15 ? "bad" : "" }, `SRV ${Math.round(d.server_fps)}`) : null);
}

async function checkJobs() {
  const jobs = (await call("refinery_jobs").catch(() => [])) || [];
  const now = Date.now() / 1000;
  const ready = (j) => (j.started_at || 0) + (j.minutes || 0) * 60 <= now;
  if (!jobsSeen) { jobsSeen = new Set(jobs.filter(ready).map((j) => j.id)); return; }
  for (const j of jobs) {
    if (!ready(j) || jobsSeen.has(j.id)) continue;
    jobsSeen.add(j.id);
    const where = j.terminal || j.station || j.location || "";
    const mats = (j.materials || []).map((m) => String(m.name || "").replace(/\s*\((raw|ore)\)/i, "")).filter(Boolean);
    const what = [j.out_scu ? `${j.out_scu} SCU` : "", mats.length > 2 ? `${mats.slice(0, 2).join(", ")} +${mats.length - 2}` : mats.join(", ") || j.material || ""].filter(Boolean).join(" ");
    popup("refinery", { icon: "flask", color: "blue", kicker: "Refinery", title: "Refinery job ready", sub: SM_on("places") ? what : [what, where].filter(Boolean).join(" · "), pill: "Refinery ready", pillSub: where, sm_pillSub: "places" });
  }
}

function sessionMinutes() {
  const s = state && state.session;
  if (!s || !s.live || !s.started_at) return null;
  return Math.max(0, (Date.now() - new Date(s.started_at).getTime()) / 60000);
}
function checkHour() {
  const m = sessionMinutes();
  if (m == null) return;
  const h = Math.floor(m / 60);
  if (hoursShown == null) { hoursShown = h; return; }
  if (h > hoursShown) {
    hoursShown = h;
    popup("hourly", { icon: "clock", color: "blue", kicker: "Play time", title: `${h} hour${h === 1 ? "" : "s"} played`, sub: "This session", pill: `${h}h played`, pillSub: "this session" });
  }
}

// ---- Session bar ----
let sampleUntil = 0;
function drawBar() {
  const bar = document.getElementById("bar");
  if (O && O.session_bar && Date.now() < sampleUntil && !(state && state.session && state.session.live)) {
    bar.hidden = false;
    bar.className = "ov-bar " + barPlace();
    bar.replaceChildren(SHIELD_MARK(), el("span", { class: "it" }, el("span", { class: "dot" }), "Session bar"), el("span", { class: "it muted" }, "shows here"));
    return;
  }
  if (!O || !O.session_bar || !state) { bar.hidden = true; return; }
  const clock = barClock();
  const m = sessionMinutes();
  const snap = state.snapshot || {};
  const where = (snap.location || []).slice(-1)[0] || "";
  const net = typeof state.session_net === "number" ? state.session_net : null;
  // Each piece only when there's something to show (never "null"), and no
  // bar at all until there's more than a bare clock: in the menus, loading in…
  const items = [
    m != null ? el("span", { class: "it" }, el("span", { class: "dot" }), m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.floor(m % 60)).padStart(2, "0")}m` : `${Math.floor(m)}m`) : null,
    net != null && net !== 0 ? el("span", { class: "it money" + (net < 0 ? " neg" : "") }, el("span", smA("money"), `${net >= 0 ? "+" : "−"}${short(Math.abs(net))} aUEC`)) : null,
    where ? el("span", { class: "it muted" }, icon("pin", 14), el("span", smA("location"), where)) : null,
    snap.armistice ? el("span", { class: "it safe" }, icon("shield", 14), "Armistice") : null,
    barTimer(),
  ].filter(Boolean);
  const something = (net != null && net !== 0) || where || snap.armistice || barTimer();
  if (!something && !(clock && O.clock_keep !== false)) { bar.hidden = true; return; }
  if (clock) {
    const sep = items.length ? el("span", { class: "sep", "aria-hidden": "true" }) : null;
    if (O.clock_pos === "last") items.push(sep, clock); else items.unshift(clock, sep);
  }
  bar.hidden = false;
  bar.className = "ov-bar " + barPlace();
  bar.replaceChildren(SHIELD_MARK(), ...items.filter(Boolean));
}
// The next of your timers on the session bar (Pilot › Timers & Calculator).
function barTimer() {
  if (typeof tmSorted !== "function" || !TM.list) return null;
  const t = tmSorted().find((x) => !tmDone(x) && !tmPaused(x));
  return t ? el("span", { class: "it timer", title: "Your timer" }, icon("clock", 14), el("span", { "data-no-tr": "" }, t.name), el("b", {}, tmClock(tmLeft(t)))) : null;
}
// Timers: say when one finishes; keep the bar's countdown moving.
function timerTick() {
  for (const t of tmNewlyDone()) popup("timer", { icon: "clock", color: "amber", kicker: "Timer", title: t.name, sub: "Time's up", pill: "Timer done", pillSub: t.name });
  if (O && O.session_bar && TM.list && TM.list.some((x) => !tmDone(x) && !tmPaused(x))) drawBar();
}

// The PC's own time on the session bar (Settings › In-game overlay › Session bar).
function barClock() {
  if (!O || !O.clock) return null;
  const d = new Date();
  const f = O.clock_format === "12" ? { hour12: true } : O.clock_format === "24" ? { hour12: false } : {};
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", ...f });
  const utc = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
  return el("span", { class: "it clock", title: "Your PC's time" }, time, O.clock_utc ? el("small", {}, utc) : null);
}
// Redraw at the start of each minute while the clock is on.
(function clockTick() {
  setTimeout(() => { if (O && O.clock && O.session_bar) drawBar(); clockTick(); }, 60000 - (Date.now() % 60000) + 50);
})();
async function refreshState() {
  state = (await call("get_state").catch(() => state)) || state;
  if (state && state.snapshot && !prevSnap) prevSnap = state.snapshot;
  drawBar();
}

// ---- Samples, from Settings ----
function test(style) {
  if (style === "positions") {
    // Where things go: two sample cards in the cards' corner, and the session bar.
    const ms = 5000;
    sampleUntil = Date.now() + ms;
    drawBar();
    setTimeout(drawBar, ms + 50);
    popup("sample", { icon: "pin", color: "blue", kicker: "Sample", title: "Cards show here", sub: "Kills, blueprints, money, updates…", pill: "Pills show here", pillSub: "sample" }, O.style === "compact" ? "compact" : "card");
    setTimeout(() => popup("sample", { icon: "pin", color: "blue", kicker: "Sample", title: "Second card", sub: "Newer cards go on top", pill: "Second pill", pillSub: "sample" }, O.style === "compact" ? "compact" : "card"), 250);
    return;
  }
  const pic = PREVIEW ? null : blueprintByName("P4-AR Rifle").then(pictureOf);
  if (style === "banner") popup("set_done", { icon: "armor", color: "green", kicker: "Set complete", title: "Morozov-SH", sub: "Morozov-SH Arms received · all 4 pieces owned", pic }, "banner");
  else popup("wanted", { icon: "star", color: "amber", kicker: "On your wanted list", title: "Blueprint received: Spectre", sub: "Personal Weapon · Grade A", pill: "Blueprint: Spectre", pillSub: "was wanted",
    tags: [{ text: "Was on your wanted list", star: true }], pic }, style || "card");
}

async function loadSettings() {
  const s = await call("get_settings").catch(() => null);
  O = (s && s.overlay) || O || { style: "card", corner: "top-right", banner_at: "top", seconds: 6, size: "medium", opacity: 90, session_bar: true, money_min: 1000, events: {} };
  if (PREVIEW) {
    const q = new URLSearchParams(location.search);
    for (const k of ["style", "corner", "banner_at", "size", "bar_at"]) if (q.get(k)) O[k] = q.get(k);
  }
  applySettings();
}

// "Streamer mode · only you": game capture doesn't record the overlay, so viewers don't see it.
function smChip(st) {
  let c = document.getElementById("sm-chip");
  const show = st && st.on && st.settings && st.settings.dot !== false;
  if (!show) { if (c) c.remove(); return; }
  if (!c) { c = el("div", { id: "sm-chip", class: "sm-chip", style: "position:fixed;right:14px;bottom:14px;z-index:50" }, el("span", { class: "sm-dot" }), "STREAMER MODE · ONLY YOU"); document.body.append(c); }
}

(async function start() {
  if (PREVIEW) document.body.classList.add("preview");
  if (window.SM) window.SM.onChange((st) => { smChip(st); drawBar(); if (nowSnap) drawQuantum(nowSnap); });
  await loadSettings();
  await refreshState();
  await api.listen("core", (e) => onCore(e.payload));
  checkJobs();
  setInterval(checkJobs, 30000);
  tmWire(() => drawBar());
  setInterval(timerTick, 1000);
  setInterval(() => { checkHour(); drawBar(); }, 20000);
  setInterval(refreshState, 60000);
  checkHour();
  // Heartbeat: Bastion reloads this page if it stops answering while shown.
  const ping = () => call("overlay_ping").catch(() => {});
  ping();
  setInterval(ping, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { ping(); loadSettings(); refreshState(); } });
  if (PREVIEW) {
    // A few samples so the page can be looked at in a normal browser.
    onCore({ kind: "blueprint_received", name: "Spectre", wanted: true, set: null });
    setTimeout(() => onCore({ kind: "transaction", id: "t1", delta: 42500, note: "Sold 12 SCU Laranite", location: "Area18 TDD" }), 150);
    setTimeout(() => popup("refinery", { icon: "flask", color: "blue", title: "Refinery job ready", sub: "38 SCU · ARC-L1", pill: "Refinery ready", pillSub: "ARC-L1" }, "card"), 300);
    setTimeout(() => onCore({ kind: "blueprint_received", name: "Morozov-SH Arms", wanted: false, set: ["Morozov-SH", 4, 4] }), 450);
  }
})();

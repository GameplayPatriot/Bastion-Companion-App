"use strict";

// ---------------------------------------------------------------------------
// Backend bridge: Tauri when running as the app, demo data in a plain browser
// ---------------------------------------------------------------------------
const T = window.__TAURI__;
const api = T
  ? { invoke: T.core.invoke, listen: T.event.listen, emit: T.event.emit }
  : window.MockBackend;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "value") n.value = v;
    else if (k === "checked") n.checked = !!v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c instanceof Node ? c : String(c));
  }
  return n;
}
const $ = (s) => document.querySelector(s);
// replaceChildren() turns null into the text "null"; drop empty slots first.
const setKids = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
const nf = new Intl.NumberFormat("en-US");
const fmt = (n) => (n === null || n === undefined || isNaN(n) ? "—" : nf.format(Math.round(n)));
const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + fmt(Math.abs(n));
const cls = (n) => (n > 0 ? "pos" : n < 0 ? "neg" : "");
const hhmm = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};
const when = (iso) => {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? hhmm(iso) : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + hhmm(iso);
};
const ago = (iso) => {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  return Math.floor(s / 86400) + "d ago";
};

// Settings › Help › Recent problems: the last 30, with codes, and a way to report them.
function problemsSection() {
  const box = el("div", { class: "prob-list" }, el("div", { class: "faint" }, "Loading…"));
  const draw = (list) => {
    PROB.count = list.length;
    if (!list.length) { setKids(box, el("div", { class: "faint", style: "padding:10px 0" }, "No problems since Bastion started.")); return; }
    setKids(box, list.map((p) => el("div", { class: "prob" },
      el("span", { class: "prob-code mono", "data-no-tr": "" }, p.code),
      el("span", { class: "prob-main" },
        el("b", { "data-no-tr": "" }, p.text),
        el("small", { class: "faint" }, el("span", {}, p.at), " · ", el("span", {}, { ui: "Error message", command: "Request failed", crash: "Page error" }[p.source] || p.source),
          p.place ? [" · ", el("span", { "data-no-tr": "" }, p.place)] : null, p.count > 1 ? [" · ", el("span", {}, `${p.count} times`)] : null)))));
  };
  call("problems_list").then((l) => draw(l || [])).catch(() => draw([]));
  return sgroup("Recent problems", [
    box,
    el("div", { class: "row", style: "gap:8px;margin-top:10px;flex-wrap:wrap" },
      el("button", { class: "primary", onclick: () => api.invoke("open_report_window").catch(() => openBugReport({ inPage: true })) }, "Send a bug report"),
      el("button", { onclick: async () => { const l = (await call("problems_list").catch(() => [])) || []; navigator.clipboard?.writeText(l.map((p) => `${p.code} ${p.at} [${p.source}] ${p.place}: ${p.text}`).join("\n")).then(() => toast("Problems copied", "good")).catch(() => {}); } }, "Copy the list"),
      el("button", { class: "ghost", onclick: async () => { await call("problems_clear").catch(() => {}); draw([]); } }, "Clear"))],
    "Every error Bastion showed you or ran into since it started, newest first. The code at the end of an error message is the one here. A bug report includes this list, with names and tokens taken out.");
}

// ---- Recent problems: every error shown, every failed request, the page breaking ----
// Each gets a short code (E7F3A) on the message and in the log (Settings › Help › Recent problems).
const PROB = { recent: new Map() };
// Requests that fail as a matter of course (polling, "not saved yet"): not problems.
const PROB_QUIET = new Set(["picture_saved", "overlay_ping", "streamer_status", "dock_typing", "touch_ping", "ui_problem", "problems_list"]);
function probPlace() {
  try {
    if (typeof TOUCH !== "undefined" && TOUCH) return "touch screen";
    if (typeof DOCK !== "undefined" && DOCK) return "ring dock";
    if (typeof REPORT !== "undefined" && REPORT) return "bug report";
    return S?.page === "settings" && S.ui?.setCat ? `settings › ${S.ui.setCat}` : S?.page || "";
  } catch { return ""; }
}
// Note a problem; resolves to its code ("" if it couldn't be noted).
function probRecord(source, text) {
  const t = String(text || "").slice(0, 400);
  if (!t) return Promise.resolve("");
  const key = source + "|" + t;
  const was = PROB.recent.get(key);
  if (was && Date.now() - was.at < 10000) return was.code;
  const code = Promise.resolve(api.invoke("ui_problem", { source, place: probPlace(), text: t })).catch(() => "");
  PROB.recent.set(key, { at: Date.now(), code });
  PROB.recent.set("any|" + String(text), { at: Date.now(), code });
  if (PROB.recent.size > 200) PROB.recent.clear();
  return code;
}
// The page breaking (a script error, or a failed request nothing caught).
addEventListener("error", (e) => {
  if (!e.message) return;
  const file = String(e.filename || "").split("/").pop().split("?")[0];
  probRecord("crash", `${e.message}${file ? ` (${file}:${e.lineno || 0})` : ""}`);
});
addEventListener("unhandledrejection", (e) => {
  const r = e.reason, text = r && r.message ? r.message : String(r);
  const seen = PROB.recent.get("any|" + text);
  if (seen && Date.now() - seen.at < 15000) return; // a failed request already noted by call()
  probRecord("crash", (r && r.stack ? String(r.stack).split("\n").slice(0, 2).join(" ") : text));
});

function toast(msg, kind = "", code) {
  if (typeof TOUCH !== "undefined" && (TOUCH || DOCK)) return; // the touch screen and ring dock stay clean
  const t = el("div", { class: "toast " + kind }, msg);
  $("#toast").append(t);
  // An error message carries its problem code, so it can be pointed at.
  if (kind === "error") {
    Promise.resolve(code ?? probRecord("ui", String(msg))).then((c) => { if (c) t.append(el("span", { class: "toast-code", "data-no-tr": "", title: "Problem code: Settings › Help › Recent problems" }, " · " + c)); });
  }
  if (typeof uiSound === "function") {
    const m = String(msg);
    uiSound(kind === "error" ? "error" : /\bcopied\b/i.test(m) ? "copy" : /\b(report|post|message) sent\b|\bsent\b/i.test(m) ? "sent"
      : /\b(removed|deleted|cleared)\b/i.test(m) ? "delete" : /\b(saved|added)\b/i.test(m) ? "saved" : "");
  }
  setTimeout(() => t.remove(), kind === "error" ? 7000 : 4000);
}

async function call(cmd, args) {
  try {
    return await api.invoke(cmd, args);
  } catch (e) {
    // Which request failed and why (never what was sent: that can hold names or tokens).
    const code = PROB_QUIET.has(cmd) ? "" : probRecord("command", `${cmd}: ${e && e.message ? e.message : String(e)}`);
    PROB.recent.set("any|" + String(e), { at: Date.now(), code });
    toast(String(e), "error", code);
    throw e;
  }
}

const store = {
  get: (k, d) => {
    try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
  },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ---------------------------------------------------------------------------
// App state
// ---------------------------------------------------------------------------
const S = {
  page: "dashboard",
  state: { snapshot: {}, statuses: {} },
  kills: [],
  txs: [],
  fleet: { owned: [], seen: [] },
  launchedAt: new Date().toISOString(),
  ui: {
    txRange: "session",
    killFilter: "all",
    marketTab: "commodities",
    shipsTab: "fleet",
    channel: "general",
    tradeFilter: "all",
  },
  uex: {},
};

const me = () => S.state.handle || "You";
// The touch screen window (touch.html, drawn by touch.js).
const TOUCH = document.body.classList.contains("touch");
const DOCK = document.body.classList.contains("dock");
// Either of the small side windows (not the main window).
// The bug report window (report.html): only the report form, nothing else.
const REPORT = document.body.classList.contains("report");
const SIDE = TOUCH || REPORT || DOCK;

// Re-render the current page, but never while someone is typing in it.
let pendingRender = false;
function refresh(pages) {
  if (pages && !SIDE && !pages.includes(S.page)) return;
  if (document.querySelector(".tabfx-pick:hover")) { pendingRender = true; return; }
  const a = document.activeElement;
  if (a && $("#main").contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) {
    pendingRender = true;
    return;
  }
  render();
}
document.addEventListener("focusout", () => {
  setTimeout(() => {
    if (pendingRender && !$("#main").contains(document.activeElement)) {
      pendingRender = false;
      render();
    }
  }, 50);
});

let refreshTimer = null;
function throttledRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; refresh(["dashboard", "crew"]); }, 700);
}

// Coalesce bursts of updates into one redraw.
let renderQueued = false;
// While a slider is held, redraws wait until it's let go: a redraw mid-drag
// replaces the slider and the drag stops (live game events redraw often).
let SLIDING = false;
const slideHeld = new Set();
function holdWhileSliding(fn) {
  if (!SLIDING) return false;
  slideHeld.add(fn);
  return true;
}
addEventListener("pointerdown", (e) => { if (e.target.matches?.("input[type=range]")) SLIDING = true; }, true);
for (const ev of ["pointerup", "pointercancel", "blur"]) {
  addEventListener(ev, () => {
    if (!SLIDING) return;
    SLIDING = false;
    const fns = [...slideHeld];
    slideHeld.clear();
    setTimeout(() => fns.forEach((f) => f()), 0);
  }, true);
}

function render() {
  if (renderQueued) return;
  renderQueued = true;
  // setTimeout rather than requestAnimationFrame: frames are paused in hidden windows.
  setTimeout(() => { renderQueued = false; renderNow(); }, 16);
}

function renderNow() {
  if (REPORT) return; // the report form draws itself
  kofiSync();
  if (holdWhileSliding(renderNow)) return;
  const fn = TOUCH ? touchView : DOCK ? dockView : PAGES[S.page] || PAGES.dashboard;
  const scroll = $("#main").scrollTop;
  const out = [SIDE ? null : accountBar(), TOUCH || DOCK ? null : smBanner(), fn()].filter(Boolean);
  // The touch screen's cockpit keeps one page and updates it in place, so its
  // animations keep running: putting the same page back would restart them.
  if (!(out.length === 1 && $("#main").childNodes.length === 1 && $("#main").firstChild === out[0])) $("#main").replaceChildren(...out);
  $("#main").scrollTop = scroll;
  renderCorner();
  updateRail();
}

// Pages by section (top tabs). Settings sits on its own, in the top bar.
const NAV_LINKS = () => document.querySelectorAll(".pagenav a[data-page], .topbar [data-page], .rail [data-page]");
const SECTION_OF = {};
const SECTION_PAGES = { pilot: [], lookup: [], industry: [], org: [], all: [], cal: [] };
const lastInSection = {};
function readNav() {
  document.querySelectorAll(".pagenav a[data-page]").forEach((a) => {
    SECTION_OF[a.dataset.page] = a.dataset.section;
    if (!SECTION_PAGES[a.dataset.section].includes(a.dataset.page)) SECTION_PAGES[a.dataset.section].push(a.dataset.page);
  });
  SECTION_OF.ships = "pilot"; // old name for Hangar
  SECTION_OF.profile = "org"; // your profile, opened from your picture
  SECTION_OF.staff = "org"; // the admin dashboard, from the corner menu
  SECTION_OF.member = "org"; // a member's profile, from Crew
  SECTION_OF.ops = "cal"; // old name for Calendar
}
const isSocial = (sec) => sec === "org" || sec === "all" || sec === "cal";
// Social Tools is open to everyone. (Admin mode only adds the developer's own tools.)
const socialOpen = () => true;
function applyGate() {
  const open = socialOpen();
  document.documentElement.dataset.social = open ? "open" : "locked";
  document.querySelectorAll('#sections [data-section="org"], #sections [data-section="all"], #sections [data-section="cal"]').forEach((b) => {
    b.setAttribute("aria-disabled", String(!open)); b.title = open ? "" : "Social Tools is coming soon (switch to Beta updates to try it)";
  });
  if (!open && isSocial(SECTION_OF[S.page])) go("dashboard");
}
const SIDE_INFO = {
  pilot: ["Pilot", () => "From your own game"],
  lookup: ["Database", () => "Look things up"],
  industry: ["Industrial", () => "Mining, refining and selling"],
  org: ["My org", () => (typeof socMainOrg === "function" && socMainOrg()?.name) || S.state?.org_name || "Your org"],
  all: ["Everyone", () => "Everyone on Bastion"],
  cal: ["Calendar", () => "Star Citizen and org events"],
};
function sideAction(sec) {
  if (sec === "lookup") return ["Search the database", () => openPalette()];
  if ((sec === "org" || sec === "cal") && typeof ORGS !== "undefined" && (ORGS.data?.orgs || []).some((o) => o.active && o.role === "admin"))
    return ["+ New org event", () => { const o = ORGS.data.orgs.find((x) => x.active && x.role === "admin"); go("calendar"); CAL.edit = calBlank(o.sid); render(); }];
  if (sec === "all") return ["+ New trade post", () => { go("trade"); TR.form = { kind: "wts", item: "", category: "Commodity", qty: 1, unit: "SCU", price: "", location: "", note: "", org_sid: "" }; TR.sel = null; render(); }];
  return null;
}
function showSection(sec) {
  if (!sec || !$("#sections")) return;
  S.section = sec;
  const info = SIDE_INFO[sec];
  if (info && $("#side-title")) { $("#side-title").textContent = info[0]; $("#side-sub").textContent = info[1](); }
  const act = sideAction(sec), ab = $("#side-action");
  if (ab) { ab.hidden = !act; if (act) { ab.textContent = act[0]; ab.onclick = act[1]; } }
  document.querySelectorAll("#sections [data-section]").forEach((b) => {
    b.classList.toggle("on", b.dataset.section === sec);
    b.setAttribute("aria-pressed", String(b.dataset.section === sec));
  });
  document.querySelectorAll(".pagenav a[data-page]").forEach((a) => { a.hidden = a.dataset.section !== sec; });
}

// One app for everyone. "public" is what everyone sees (Social Tools coming
// soon, no admin tools); "admin" only when the game says the org admin is
// logged in and admin mode is on. The tag by the logo switches it (admin only).
const isPublic = () => document.documentElement.dataset.edition === "public";
const canAdmin = () => !!S.state?.admin_allowed;
// Keep the top bar on one line: hide the least useful things first until it fits.
function fitTopbar() {
  const bar = document.querySelector(".topbar");
  if (!bar) return;
  const b = document.body;
  b.classList.remove("tb1", "tb2", "tb3");
  for (const c of ["tb1", "tb2", "tb3"]) {
    if (bar.scrollWidth <= bar.clientWidth + 1) break;
    b.classList.add(c);
  }
}
if (typeof ResizeObserver !== "undefined") {
  const ro = new ResizeObserver(() => fitTopbar());
  document.addEventListener("DOMContentLoaded", () => { const bar = document.querySelector(".topbar"); if (bar) ro.observe(bar); });
  if (document.readyState !== "loading") { const bar = document.querySelector(".topbar"); if (bar) ro.observe(bar); }
}
if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitTopbar);

function applyEdition(ed) {
  const e = ed === "admin" ? "admin" : "public";
  document.documentElement.dataset.edition = e;
  try { localStorage.setItem("bastion.edition", e); } catch {}
  const pub = e !== "admin";
  const tag = document.getElementById("admin-tag");
  if (tag) {
    tag.hidden = !canAdmin();
    tag.textContent = pub ? "Public view" : "Admin";
    tag.classList.toggle("off", pub);
    tag.title = pub ? "Public view: what everyone else sees. Click for admin mode" : "Admin mode. Click to see the public view";
  }
  if (!canAdmin()) S.update = null;
  applyGate();
  fitTopbar();
}
async function setAdminMode(on) {
  try { await call("set_admin_mode", { on }); } catch (e) { return toast(String(e), "error"); }
  await reloadAll();
  render();
  toast(on ? "Admin mode" : "Public view: this is what everyone else sees");
}
function adminSection() {
  if (!canAdmin()) return null;
  const on = !isPublic();
  return sgroup("Admin mode", [
    srow("Mode", el("div", { class: "seg", role: "group", "aria-label": "Mode" },
      el("button", { class: on ? "on" : "", "aria-pressed": String(on), onclick: () => !on && setAdminMode(true) }, "Admin"),
      el("button", { class: on ? "" : "on", "aria-pressed": String(!on), onclick: () => on && setAdminMode(false) }, "Public view")),
      `The game says you're ${S.state?.handle || "the org admin"}, so you can switch to the public view everyone else gets. Nobody else sees this`),
    srow("Ask when Bastion starts", switchEl(S.state?.admin_ask !== false, "Ask which to use when Bastion starts",
      async (v) => { try { await call("set_admin_ask", { on: v }); S.state.admin_ask = v; } catch (err) { toast(String(err), "error"); } })),
  ]);
}
const soonToast = () => toast("Social Tools isn't available right now.");

function go(page) {
  if (page === "database" || page === "dbships" || page === "shop") { if (S.db) S.db.tile = page === "dbships" ? "ships" : page === "shop" ? (S.db.tile && S.db.tile !== "ships" ? S.db.tile : "weapons") : S.db.tile; page = "lookup"; } // old names
  if (!socialOpen() && isSocial(SECTION_OF[page])) { soonToast(); if (!S.page || isSocial(SECTION_OF[S.page])) page = "dashboard"; else return; }
  if (S.page !== page) { if (S.page) uiSound("tab"); S.prevPage = S.page; }
  S.page = page;
  const sec = SECTION_OF[page];
  if (sec) { lastInSection[sec] = page; showSection(sec); }
  if (page === "kills") markKillsSeen();
  NAV_LINKS().forEach((a) => {
    const on = a.dataset.page === page || (page === "ships" && a.dataset.page === "hangar");
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  $("#main").scrollTop = 0;
  render();
  updateStatusBar();
  if (navOn()) renderNavX();
}

// ---------------------------------------------------------------------------
// Status bar (bottom of the window)
// ---------------------------------------------------------------------------
// Game version: what you typed in Settings, else what Game.log says.
function gameVersionChip() {
  const following = S.state?.channel || "LIVE";
  // The typed version is LIVE's; other installs show what their Game.log says.
  const typed = following === "LIVE" ? String(S.state?.game_version_set || "").trim() : "";
  const g = S.state?.game || {};
  let ver = typed || g.patch || g.version || "";
  const m = ver.match(/\b(LIVE|PTU|EPTU|TECH-PREVIEW|HOTFIX)\b/i);
  if (m) ver = ver.replace(m[0], "").trim();
  const auto = (S.state?.channel_mode || "auto") === "auto";
  const tip = `Following ${following}${auto ? " (the one you're playing)" : " (chosen in Settings)"}${ver ? `\nVersion ${ver}${typed ? " (typed in Settings)" : ""}` : ""}\nClick to choose`;
  return el("button", { class: "sb-ver", title: tip, "aria-haspopup": "menu", onclick: (e) => channelMenu(e.currentTarget) },
    ver ? el("span", {}, ver.replace(/^v(?=\d)/i, "")) : null,
    el("span", { class: "sb-chan " + following.toLowerCase() }, following),
    auto ? null : el("span", { class: "sb-pin", "aria-label": "chosen in Settings" }, "•"));
}
// Which install to follow: the one being played, or a chosen one.
async function setChannelMode(mode) {
  try { await call("set_channel_mode", { mode }); } catch (e) { return toast(String(e), "error"); }
  S.state = await call("get_state");
  updateStatus(); render();
}
function channelMenu(anchor) {
  document.querySelector(".chan-menu")?.remove();
  const mode = S.state?.channel_mode || "auto", cur = S.state?.channel || "LIVE";
  const installs = S.state?.installs || [];
  const item = (m, label, sub) => el("button", { class: "chan-item" + (m === mode ? " on" : ""), role: "menuitemradio", "aria-checked": String(m === mode),
    onclick: () => { menu.remove(); setChannelMode(m); } }, el("b", {}, label), sub ? el("small", {}, sub) : null);
  const menu = el("div", { class: "chan-menu", role: "menu", "aria-label": "Star Citizen version to follow" },
    el("div", { class: "chan-h" }, "Follow"),
    item("auto", "The one I'm playing", `Now: ${cur}`),
    installs.map((i) => item(i.channel, i.channel, i.playing ? "Playing now" : "Installed")),
    installs.length ? null : el("div", { class: "chan-empty" }, "No other installs found. Check the game folder in Settings."));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, r.left) + "px";
  menu.style.bottom = (window.innerHeight - r.top + 6) + "px";
  setTimeout(() => {
    const close = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener("pointerdown", close); } };
    document.addEventListener("pointerdown", close);
    menu.querySelector(".chan-item.on, .chan-item")?.focus();
  }, 0);
  menu.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { menu.remove(); anchor.focus(); } });
}

// ---- The rail and page list: live status card, badges and hints ----
let KILLS_SEEN = (() => { try { return localStorage.getItem("bastion.killsSeen") || ""; } catch { return ""; } })();
if (!KILLS_SEEN) { KILLS_SEEN = new Date().toISOString(); try { localStorage.setItem("bastion.killsSeen", KILLS_SEEN); } catch {} }
function markKillsSeen() { KILLS_SEEN = new Date().toISOString(); try { localStorage.setItem("bastion.killsSeen", KILLS_SEEN); } catch {} }
// ---------------------------------------------------------------------------
// Bastion-wide switches (set by staff in the admin dashboard). telemetry_off:
// Bastion stops using the game's telemetry; what needs it greys out, what has
// a Game.log fallback uses it. The last answer is kept for offline starts.
// ---------------------------------------------------------------------------
const FLAGS = (() => { try { return JSON.parse(localStorage.getItem("bastion.flags") || "{}") || {}; } catch { return {}; } })();
const telePaused = () => !!FLAGS.telemetry_off?.on;
const PAUSE_LINE = "Paused: comes back when Star Citizen turns telemetry back on.";
const pausedNote = (extra) => el("div", { class: "paused-line" }, PAUSE_LINE, extra ? " " + extra : "");
function flagsApply(first) {
  call("set_telemetry_paused", { on: telePaused() }).catch(() => {});
  if (telePaused() && !localStorage.getItem("bastion.flagsSeen")) {
    try { localStorage.setItem("bastion.flagsSeen", "1"); } catch {}
    setTimeout(() => flagsNotice(), first ? 2500 : 0);
  }
  if (!telePaused()) { try { localStorage.removeItem("bastion.flagsSeen"); } catch {} }
}
async function flagsCheck() {
  try {
    const f = await sc("app_flags_get");
    if (!f || typeof f !== "object") return;
    const was = telePaused();
    Object.keys(FLAGS).forEach((k) => delete FLAGS[k]); Object.assign(FLAGS, f);
    try { localStorage.setItem("bastion.flags", JSON.stringify(FLAGS)); } catch {}
    if (was !== telePaused()) { flagsApply(false); render(); updateStatusBar(); }
  } catch {}
}
function flagsNotice() {
  document.querySelector(".flags-dlg")?.remove();
  const back = el("div", { class: "welcome-back flags-dlg", role: "dialog", "aria-modal": "true", "aria-labelledby": "flags-t" });
  const close = () => back.remove();
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  back.append(el("div", { class: "welcome", style: "max-width:460px" },
    el("h2", { id: "flags-t", style: "margin:0 0 8px" }, "Telemetry is paused"),
    el("p", { style: "margin:0 0 8px;line-height:1.5" }, "Star Citizen isn't sharing telemetry right now, so Bastion has paused what needs it: your balance, current ship, vitals and quantum. They come back on their own when telemetry does."),
    el("p", { class: "faint", style: "margin:0 0 12px;line-height:1.5" }, "Everything else keeps working from Game.log. Shop purchases still show on Transactions, finished missions come in for you to add the amount, and \"+ Add entry\" covers the rest."),
    FLAGS.telemetry_off?.note ? el("div", { class: "cal-moved info", style: "margin-bottom:12px" }, "From the Bastion team: " + FLAGS.telemetry_off.note) : null,
    el("button", { class: "primary", onclick: close }, "Got it")));
  document.body.append(back);
}

// ---- Newer telemetry on the Dashboard (PTU, Dec 2026+). Each part only shows
// when the game sends it, so Live looks the same as before.
const pctTxt = (r) => (r == null ? "—" : Math.round(r * 100) + "%");
function nbar(label, r, color, warnBelow) {
  if (r == null) return null;
  const low = warnBelow != null && r < warnBelow;
  return el("div", { class: "vbar" },
    el("div", { class: "row", style: "justify-content:space-between" }, el("span", { class: "faint" }, label), el("span", { class: "mono" + (low ? " neg" : "") }, pctTxt(r))),
    el("div", { class: "ses-track" }, el("i", { style: `width:${Math.max(0, Math.min(100, r * 100))}%;background:${low ? "var(--red)" : color}` })));
}
function shipLive(sh) {
  const q = sh.quantum, qLive = q && ["Aligning", "Spooling", "Traveling", "Cooldown"].includes(q.state);
  const faces = (sh.faces || []);
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, "0")}`;
  return el("div", { class: "ship-new" },
    sh.mode ? el("div", { class: "row", style: "gap:6px;justify-content:flex-start;margin:6px 0 2px" },
      ["NAV", "SCM", "Stealth"].map((m) => el("span", { class: "mode-pill" + (m === sh.mode ? " on " + m.toLowerCase() : "") }, m)),
      sh.spooled === false && sh.mode !== "SCM" ? el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "spooling…") : null) : null,
    nbar("Shields", sh.shields, "var(--blue)"),
    faces.length ? el("div", { class: "faces", title: "Each shield face" }, faces.map((f, i) => el("span", { class: "face" + (f <= 0.02 ? " down" : f < 0.35 ? " low" : ""), title: `Face ${i + 1}: ${pctTxt(f)}` }, el("i", { style: `height:${Math.round(f * 100)}%` })))) : null,
    nbar("Hull", sh.hull, "var(--green)", 0.25),
    qLive ? el("div", { class: "qt-mini" },
      el("div", { class: "row", style: "justify-content:space-between" }, el("b", {}, q.state === "Traveling" ? "In quantum" : q.state), el("span", { class: "mono" }, q.eta_s > 0 ? mmss(q.eta_s) : "")),
      el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, [q.destination ? "To " + q.destination : "", q.left_m > 0 ? (q.left_m / 1e9).toFixed(1) + " Gm left" : ""].filter(Boolean).join(" · ")),
      el("div", { class: "ses-track" }, el("i", { style: `width:${Math.round(100 * (q.state === "Aligning" ? q.calibration || 0 : q.state === "Spooling" ? q.spool || 0 : 1))}%;background:#c58bf2` }))) : null,
    sh.hydrogen != null || sh.quantum_fuel != null ? el("div", { class: "row", style: "gap:10px;align-items:flex-start" },
      el("div", { class: "grow" }, nbar("Hydrogen", sh.hydrogen, "var(--blue)", 0.15)), el("div", { class: "grow" }, nbar("Quantum fuel", sh.quantum_fuel, "#c58bf2", 0.15))) : null,
    sh.speed != null || sh.landed != null ? el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, [sh.landed ? "Landed" : sh.speed != null ? `${Math.round(sh.speed)} m/s` : ""].filter(Boolean).join(" · ")) : null);
}
function crimeSec(s) {
  if (s.crime_stat == null && !s.doing) return null;
  const cs = s.crime_stat;
  return el("div", { class: "now-sec" },
    cs != null ? el("div", {}, el("div", { class: "now-h" }, "CrimeStat"),
      el("div", { class: "row", style: "gap:10px;justify-content:flex-start" },
        el("b", { class: cs ? (cs > 2 ? "neg" : "warn") : "pos", style: "font-size:calc(20px * var(--ts, 1))" }, cs ? String(cs) : "Clean"),
        el("span", { class: "cs-pips" }, [1, 2, 3, 4, 5].map((i) => el("i", { class: i <= cs ? (cs > 2 ? "hi" : "on") : "" }))))) : null,
    s.doing ? el("div", { style: cs != null ? "margin-top:10px" : "" }, el("div", { class: "now-h" }, "Doing"), el("span", { class: "badge" }, s.doing)) : null);
}
function contractSec(c, onPage) {
  if (!c) return null;
  const left = c.ends_at ? (c.ends_at - Date.now()) / 60e3 : null;
  const list = Array.isArray(c.objectives) && c.objectives.length > 1 ? c.objectives : null;
  // Objectives become Route Planner legs: "Collect X From A" + "Deliver X To B",
  // or hauling's "Deliver 0/24 SCU of X to B". A place that's only a system isn't a stop.
  const stop = (p) => (p = (p || "").trim(), / system$/i.test(p) ? "" : p);
  const texts = (c.objectives || [{ text: c.objective || "" }]).map((o) => o.text || "");
  const from = {};
  texts.forEach((t) => { const m = /^(?:collect|pick ?up|retrieve)\s+(?:[\d.,]+\s*(?:\/\s*[\d.,]+\s*)?scu\s+of\s+)?(.+?)\s+from\s+(.+)$/i.exec(t); if (m) from[m[1].trim().toLowerCase()] = stop(m[2]); });
  const legs = texts.map((t) => /^deliver\s+(?:[\d.,]+\s*\/\s*([\d.,]+)\s*scu\s+of\s+)?(.+?)\s+to\s+(.+)$/i.exec(t)).filter(Boolean)
    .map((m) => ({ from: from[m[2].trim().toLowerCase()] || "", to: stop(m[3]), cargo: m[2].trim(), scu: (m[1] || "").replace(/,/g, "") }));
  const toRoute = () => {
    RT.form = { id: null, name: c.title, reward: "", mins: left != null && left > 0 ? Math.floor(left) : "", legs: legs.length ? legs : [{ from: "", to: "", cargo: "", scu: "" }] };
    RT.formErr = ""; go("routes");
  };
  return el("div", { class: "now-sec" },
    onPage ? null : el("div", { class: "now-h" }, c.source === "gamelog" ? "Contract" : "Tracked contract", c.others ? el("span", { class: "faint", style: "text-transform:none;letter-spacing:0;margin-left:6px" }, `+${c.others} more`) : null),
    el("div", { class: "row", style: "gap:6px;align-items:flex-start" },
      el("b", { class: "grow", style: "display:block;line-height:1.3" }, c.title),
      el("button", { class: "icon-x", title: "Hide this contract (only in Bastion)", "aria-label": "Hide contract " + c.title,
        onclick: async () => { try { await call("hide_contract", { id: String(c.id || ""), title: c.title || "" }); toast("Contract hidden. Take it again to bring it back.", "good"); if (S.page === "contracts") loadContracts(); } catch (e) { toast(String(e), "bad"); } } }, "✕")),
    c.giver ? el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, "From " + c.giver) : null,
    list ? el("div", { class: "obj-list" }, list.map((o) => el("div", { class: o.done ? "done" : "" }, el("span", { class: "obj-tick", "aria-hidden": "true" }, o.done ? "✓" : ""), el("span", smA("places"), o.text)))) :
    c.objective ? el("div", { class: "obj-box" }, el("span", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));letter-spacing:.08em" }, c.total > 1 ? `OBJECTIVE ${Math.min(c.done + 1, c.total)} OF ${c.total}` : "NOW"), el("div", smA("places"), c.objective)) : null,
    c.total > 1 ? el("div", { class: "obj-dots" }, Array.from({ length: c.total }, (_, i) => el("i", { class: i < c.done ? "done" : i === c.done ? "now" : "" }))) : null,
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start;margin-top:6px;flex-wrap:wrap" },
      left != null ? el("span", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, left > 0 ? "Ends in " + fmtMins(left) : "Time's up") : null,
      el("button", { class: "small", onclick: toRoute, title: legs.length ? "Starts a Route Planner mission with these deliveries" : "Starts a Route Planner mission with this title and timer" }, "Add to Route Planner")),
    c.source === "gamelog" && !onPage ? el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1));margin-top:4px" }, "From Game.log: contracts taken this game session.") : null);
}

function updateRail() {
  const box = $("#side-status");
  if (!box || !S.state) return;
  const s = S.state.snapshot || {}, se = S.state.session || {}, live = !!se.live;
  const started = se.started_at ? new Date(se.started_at).getTime() : null;
  const endAt = live ? Date.now() : se.last_at ? new Date(se.last_at).getTime() : started;
  const mins = started ? Math.max(0, (endAt - started) / 60e3) : null;
  const sinceIso = se.started_at || new Date().toISOString();
  const sk = (S.kills || []).filter((k) => k.at >= sinceIso);
  const kills = sk.filter((k) => k.kind === "kill").length, deaths = sk.filter((k) => isDeath(k)).length;
  const net = S.state.session_net;
  const place = s.location?.length ? s.location[s.location.length - 1] : null;
  const netEl = (cls2) => telePaused() ? el("div", { class: "ss-v faint " + cls2, title: PAUSE_LINE }, "Paused") : el("div", { class: "ss-v " + cls2 + (net == null ? "" : net >= 0 ? " pos" : " neg"), ...smA("money") }, net == null ? "—" : signed(net));
  setKids(box,
    el("div", { class: "ss-top" }, el("span", { class: "ss-dot" + (live ? " on" : "") }), el("b", { class: "grow" }, live ? "In game" : "Not in game"),
      mins != null ? el("span", { class: "mono faint", style: "font-size:calc(11px * var(--ts, 1))" }, (live ? "" : "last ") + fmtDur(mins)) : null),
    live ? el("div", { class: "ss-ship" + (telePaused() ? " faint" : ""), ...(s.vehicle && !telePaused() ? smA("ship") : {}) }, telePaused() ? "Ship: paused" : s.vehicle || s.locomotion || "On foot") : null,
    live ? el("div", { class: "ss-where" }, place ? el("span", smA("location"), place) : "Location not known yet", s.armistice === true ? " · Armistice" : s.armistice === false ? " · Weapons free" : null) : el("div", { class: "ss-where" }, se.started_at ? "Last session's totals" : "Start Star Citizen to see your session here"),
    el("div", { class: "ss-nums" }, el("div", {}, el("div", { class: "ss-k" }, "SESSION"), netEl("")), el("div", {}, el("div", { class: "ss-k" }, "KILLS"), el("div", { class: "ss-v" }, `${kills} / ${deaths}`))));
  const mini = $("#rail-mini");
  if (mini) { setKids(mini, el("span", { class: "ss-dot" + (live ? " on" : "") }), netEl(""), el("span", { class: "ss-v faint", style: "font-size:calc(10px * var(--ts, 1))" }, `${kills} / ${deaths}`)); mini.title = live ? `In game · ${s.vehicle ? smT("ship", s.vehicle) : s.locomotion || "On foot"}${place ? " · " + smT("location", place) : ""}` : "Not in game"; }
  // Badges: new kills since you last opened the Kill Feed, unread trade chats.
  const newKills = (S.kills || []).filter((k) => k.kind === "kill" && k.at > KILLS_SEEN).length;
  const unread = typeof TR !== "undefined" && socialOpen() ? (TR.chats || []).filter((c) => c.unread).length : 0;
  const badges = { kills: S.page === "kills" ? 0 : newKills, trade: unread };
  document.querySelectorAll(".pn-badge").forEach((b) => { const n = badges[b.dataset.badge] || 0; b.hidden = !n; b.textContent = n > 99 ? "99+" : String(n); });
  const dots = { pilot: !!badges.kills, all: !!badges.trade, cal: !!hintsToday() };
  document.querySelectorAll("#sections [data-section]").forEach((b) => { const d = b.querySelector(".rail-dot"); if (d) d.hidden = !dots[b.dataset.section] || S.section === b.dataset.section; });
  const calBtn = $("#cal-btn");
  if (calBtn) { const onCal = S.page === "calendar"; calBtn.classList.toggle("active", onCal); calBtn.setAttribute("aria-current", onCal ? "page" : "false"); const d = calBtn.querySelector(".cal-dot"); if (d) d.hidden = !dots.cal || onCal; }
  // Hints: ships in your hangar, today's events.
  const hints = {};
  function hintsToday() { if (typeof CAL === "undefined" || !CAL.list) return ""; const today = dayKey(new Date()); const ev = CAL.list.find((e) => e.status !== "cancelled" && !e.all_day && (() => { const [a, b] = eventDays(e); return today >= a && today <= b; })()); return ev ? (new Date(ev.starts_at).getHours() >= 17 ? "tonight" : "today") : ""; }
  const ships = (S.state.hangar || S.hangar || []).length; if (ships) hints.hangar = `${ships} ship${ships === 1 ? "" : "s"}`;
  try { const n = RT.missions.filter((m) => m.on && !rtDelivered(m)).length; if (n) hints.routes = `${n} mission${n === 1 ? "" : "s"}`; } catch {}
  try { const run = (TM.list || []).filter((t) => !tmDone(t) && !tmPaused(t)); if (run.length) hints.tools = `${run.length} running`; } catch {}
  if (typeof CAL !== "undefined" && CAL.list) {
    const today = dayKey(new Date());
    const todays = CAL.list.filter((e) => e.status !== "cancelled" && (() => { const [a, b] = eventDays(e); return today >= a && today <= b; })() && !e.all_day);
    if (todays.length) hints.calendar = new Date(todays[0].starts_at).getHours() >= 17 ? "tonight" : "today";
  }
  document.querySelectorAll(".pn-hint").forEach((h) => { h.textContent = hints[h.dataset.hint] || ""; });
  if (navOn()) renderNavX();
}
// Folding the page list (remembered); narrow windows fold it by themselves.
const NAV_FOLD = { pref: (() => { try { return localStorage.getItem("bastion.navFolded"); } catch { return null; } })() };
function applyFold() {
  const folded = NAV_FOLD.pref === "1" || (NAV_FOLD.pref == null && window.innerWidth < 1100);
  document.body.classList.toggle("nav-folded", folded);
}
function setFold(on) { NAV_FOLD.pref = on ? "1" : "0"; try { localStorage.setItem("bastion.navFolded", NAV_FOLD.pref); } catch {} applyFold(); }
window.addEventListener("resize", () => { if (!REPORT && NAV_FOLD.pref == null) applyFold(); });

// ---------------------------------------------------------------------------
// Navigation styles (Settings › Navigation). "bottom" is the default: the
// sections sit along the bottom and a section's pages pop up above its tab.
// "classic" is the icon rail and page list; "sidebar" folds each section open
// in one column; "menu" shows every page from one button; "wheel" has no bars,
// just a corner button (or Alt+Q) that opens a wheel of sections and pages.
// The pages and sections themselves come from the page list in index.html.
// ---------------------------------------------------------------------------
const NAV_STYLES = [
  { id: "bottom", name: "Bottom tabs", sub: "Sections along the bottom; a section's pages pop up above its tab" },
  { id: "classic", name: "Side rail", sub: "The icon rail and a column of pages, as before" },
  { id: "sidebar", name: "Folding sidebar", sub: "One sidebar; each section folds open in place" },
  { id: "menu", name: "One big menu", sub: "A Menu button shows every page at once" },
  { id: "wheel", name: "Quick wheel", sub: "No bars: a corner button (or Alt+Q) opens a wheel of sections and pages" },
];
const NAVX = {
  style: (() => { try { return localStorage.getItem("bastion.nav") || "bottom"; } catch { return "bottom"; } })(),
  grid: (() => { try { return localStorage.getItem("bastion.navGrid") === "1"; } catch { return false; } })(),
  pop: "", menu: false, wheel: false, wsec: "", fold: {}, built: false,
};
const NAV_SECS = [["pilot", "Pilot"], ["lookup", "Database"], ["industry", "Industrial"], ["org", "My org"], ["all", "Everyone"]]; // Calendar is a button in the title bar
const NAV_SUB = { dashboard: "Live status", transactions: "aUEC in and out", kills: "Deaths and kills", inventory: "Stored items", hangar: "Your ships", contracts: "Accepted and done", session: "This session", routes: "Plan runs", tools: "Countdowns, sums",
  market: "Prices", lookup: "Ships, parts, gear", dbships: "Specs", shop: "Where to buy", refinery: "Compare methods", codex: "Materials", reftimers: "Your orders", blueprints: "Crafting", cargo: "Layouts", loadouts: "Ship builds", keybinds: "Controls", wikelo: "Banu contracts",
  home: "Org news", crew: "Members", fleet: "Org ships", stats: "Org numbers", socialsettings: "What you share", trade: "Buy and sell", orgdir: "Directory", friends: "Your friends", calendar: "Events" };
const NAV_ICON = {
  loadouts: "M12 3l8 4v5c0 5-3.5 8-8 9c-4.5-1-8-4-8-9V7zM8 12h8M12 8v8",
  tools: "M12 4a8 8 0 1 1 0 16a8 8 0 1 1 0-16M12 8v4l2.5 2.5M10 2h4",
  dashboard: "M4 16a8 8 0 0 1 16 0M12 16l4-5M3 20h18", transactions: "M4 8h13l-3-3M20 16H7l3 3",
  kills: "M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 1 0 8a4 4 0 1 1 0-8", inventory: "M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8",
  hangar: "M3 10l9-6 9 6v10H3zM7 20v-6h10v6M7 17h10", contracts: "M8 3h8v3H8zM6 5H5v16h14V5h-1M9 11h6M9 15h4",
  session: "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18M12 7v5l3 2", routes: "M5 20a2 2 0 1 0 0-4a2 2 0 1 0 0 4M19 8a2 2 0 1 0 0-4a2 2 0 1 0 0 4M7 18h6a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h6",
  market: "M4 20V11M10 20V4M16 20v-7M3 20h18", lookup: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM17 14a3 3 0 1 0 .01 0M19.2 19.2L21 21", dbships: "M12 2c3 3 4 7 3 12H9C8 9 9 5 12 2zM9 14l-3 3v3l3-2M15 14l3 3v3l-3-2M12 8a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3",
  shop: "M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2", refinery: "M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M7.5 15h9",
  blueprints: "M6 3h9l4 4v14H6zM15 3v4h4M9 12h6M9 16h6", cargo: "M4 4h16v16H4zM4 12h16M12 4v16",
  keybinds: "M3 7h18v10H3zM6.5 10.5h1M10 10.5h1M13.5 10.5h1M17 10.5h.5M7 14h10", wikelo: "M4 9l2-5h12l2 5M4 9h16v11H4zM9 20v-6h6v6M4 9c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 2 3s2-1.3 2-3c0 1.7 1.3 3 3 3s3-1.3 3-3", home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  crew: "M9 11a3 3 0 1 0 0-6a3 3 0 1 0 0 6M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 5.5a2.5 2.5 0 1 1 0 5M17 14c2.2.4 4 2.4 4 5",
  fleet: "M3 10l4-6 4 6zM13 10l4-6 4 6zM8 20l4-6 4 6z", stats: "M11 4a8 8 0 1 0 8 9h-8zM14 2a8 8 0 0 1 8 8h-8z",
  socialsettings: "M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6zM9 12l2 2 4-4", trade: "M7 3L3 7l4 4M3 7h14M17 13l4 4-4 4M21 17H7",
  orgdir: "M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6zM12 8v8M8 12h8", friends: "M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z",
  calendar: "M4 5h16v15H4zM4 10h16M8 3v4M16 3v4",
  codex: "M12 3l7 6-7 12-7-12zM5 9h14M12 3v18", reftimers: "M12 4a8 8 0 1 1 0 16a8 8 0 1 1 0-16M12 8v4l3 2M9 2h6",
};
const NAV_COG = "M17.29 4.62 L19.68 2.84 L21.16 4.32 L19.38 6.71 A7.6 7.6 0 0 1 20.43 9.27 L23.38 9.70 L23.38 11.79 L20.43 12.22 A7.6 7.6 0 0 1 19.38 14.79 L21.16 17.17 L19.68 18.66 L17.29 16.88 A7.6 7.6 0 0 1 14.73 17.94 L14.30 20.89 L12.21 20.89 L11.78 17.94 A7.6 7.6 0 0 1 9.22 16.88 L6.83 18.66 L5.35 17.17 L7.13 14.79 A7.6 7.6 0 0 1 6.07 12.22 L3.12 11.79 L3.12 9.70 L6.07 9.27 A7.6 7.6 0 0 1 7.13 6.71 L5.35 4.32 L6.83 2.84 L9.22 4.62 A7.6 7.6 0 0 1 11.78 3.56 L12.21 .61 L14.30 .61 L14.73 3.56 A7.6 7.6 0 0 1 17.29 4.62Z";
const navLabel = (p) => p === "settings" ? "Settings" : p === "touchedit" ? "Touch screen layouts" : (document.querySelector(`.pagenav a[data-page="${p}"] .pn-label`)?.textContent || p);
function navSvg(d, size = 18, extra) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("width", size); s.setAttribute("height", size); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.8"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d); s.append(p);
  if (extra) { const c = document.createElementNS("http://www.w3.org/2000/svg", "circle"); c.setAttribute("cx", "12"); c.setAttribute("cy", "12"); c.setAttribute("r", "3"); s.append(c); }
  return s;
}
const navCog = (size = 18) => { const s = navSvg(NAV_COG, size, true); s.setAttribute("viewBox", "0 0 26 22"); return s; };
// A section's icon: the same drawing as on the rail.
function navSecIcon(sec, size = 22) {
  const src = document.querySelector(`#sections [data-section="${sec}"] svg`);
  const s = src ? src.cloneNode(true) : navSvg("M12 4a8 8 0 1 1 0 16a8 8 0 1 1 0-16", size);
  s.setAttribute("width", size); s.setAttribute("height", size);
  return s;
}
const navDot = (sec) => { const d = document.querySelector(`#sections [data-section="${sec}"] .rail-dot`); return !!d && !d.hidden; };
const navBadge = (p) => { const b = document.querySelector(`.pn-badge[data-badge="${p}"]`); return b && !b.hidden ? b.textContent : ""; };
const navOn = () => !SIDE && NAVX.style !== "classic";

function applyNav(style, grid) {
  NAVX.style = NAV_STYLES.some((x) => x.id === style) ? style : "bottom";
  if (grid != null) NAVX.grid = !!grid;
  NAVX.pop = ""; NAVX.menu = false; NAVX.wheel = false;
  try { localStorage.setItem("bastion.nav", NAVX.style); localStorage.setItem("bastion.navGrid", NAVX.grid ? "1" : "0"); } catch {}
  if (SIDE) return;
  document.body.dataset.nav = NAVX.style;
  navPlaceCorner();
  renderNavX();
  requestAnimationFrame(fitTopbar);
}
async function setNav(style, grid) {
  applyNav(style, grid);
  if (S.state) S.state.nav = { style: NAVX.style, grid: NAVX.grid };
  try { await call("set_nav", { style: NAVX.style, grid: NAVX.grid }); } catch (e) { toast(String(e), "error"); }
}
// The picture-and-menu corner lives on the rail; with the rail hidden it moves to the top bar.
const NAV_CORNER = { home: null, next: null };
function navPlaceCorner() {
  const box = document.getElementById("me-corner"), bar = document.querySelector(".topbar"), ctl = document.getElementById("winctl");
  if (!box || !bar) return;
  if (!NAV_CORNER.home) { NAV_CORNER.home = box.parentNode; NAV_CORNER.next = box.nextSibling; }
  if (navOn()) { if (box.parentNode !== bar) bar.insertBefore(box, ctl); }
  else if (box.parentNode !== NAV_CORNER.home) NAV_CORNER.home.insertBefore(box, NAV_CORNER.next);
}
function navGo(p) { NAVX.pop = ""; NAVX.menu = false; NAVX.wheel = false; NAVX.wsec = ""; go(p); }
function navCloseAll() { if (NAVX.pop || NAVX.menu || NAVX.wheel) { NAVX.pop = ""; NAVX.menu = false; NAVX.wheel = false; NAVX.wsec = ""; renderNavX(); } }

function ensureNavX() {
  if (NAVX.built || SIDE) return;
  const bar = document.querySelector(".topbar"), shell = document.querySelector(".shell"), content = document.querySelector(".content");
  if (!bar || !shell || !content) return;
  NAVX.built = true;
  const brand = el("div", { class: "nx-brand", id: "nx-brand", "data-tauri-drag-region": "" },
    el("button", { class: "nx-menu-btn", id: "nx-menu-btn", "aria-haspopup": "dialog", onclick: (e) => { e.stopPropagation(); NAVX.menu = !NAVX.menu; renderNavX(); } }),
    el("span", { class: "nx-logo", "aria-hidden": "true" }), el("b", { class: "nx-word" }, "BASTION"), el("span", { class: "nx-crumb", id: "nx-crumb" }));
  brand.querySelector(".nx-logo").innerHTML = '<svg viewBox="0 0 100 100" width="24" height="24"><path d="M50 6 88 22v28c0 24-17 38-38 44C29 88 12 74 12 50V22Z" fill="none" stroke="var(--accent-main)" stroke-width="9" stroke-linejoin="round"/></svg>';
  bar.insertBefore(brand, bar.firstChild);
  const bug = el("button", { type: "button", class: "icon-btn nx-bug", id: "nx-bug", title: "Report a bug", "aria-label": "Report a bug", onclick: () => openBugReport() });
  bug.innerHTML = $("#rail-bug")?.innerHTML || "Bug";
  bar.insertBefore(bug, document.getElementById("touch-btn"));
  shell.insertBefore(el("aside", { class: "nx-side", id: "nx-side", "aria-label": "Pages" }), content);
  content.append(el("nav", { class: "nx-bottom", id: "nx-bottom", "aria-label": "Sections" }));
  document.body.append(el("div", { class: "nx-menu card", id: "nx-menu", role: "dialog", "aria-label": "All pages" }),
    el("button", { class: "nx-wheel-btn", id: "nx-wheel-btn", title: "Quick wheel (Alt+Q)", "aria-label": "Open the quick wheel (Alt+Q)", onclick: () => { NAVX.wheel = true; NAVX.wsec = ""; renderNavX(); } }),
    el("div", { class: "nx-wheel", id: "nx-wheel", role: "dialog", "aria-label": "Quick wheel" }));
  $("#nx-wheel-btn").append(navSvg("M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18M12 3v4.5M21 12h-4.5M12 21v-4.5M3 12h4.5", 28, true));
  // Clicks elsewhere close a pop-up or the menu; Escape closes them and the wheel.
  document.addEventListener("click", (e) => {
    if (!NAVX.pop && !NAVX.menu) return;
    if (e.target.closest("#nx-bottom, #nx-menu, #nx-menu-btn")) return;
    NAVX.pop = ""; NAVX.menu = false; renderNavX();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (NAVX.pop || NAVX.menu || NAVX.wheel)) { e.preventDefault(); navCloseAll(); }
    else if (e.altKey && !e.ctrlKey && (e.key === "q" || e.key === "Q") && NAVX.style === "wheel" && !SIDE) { e.preventDefault(); NAVX.wheel = !NAVX.wheel; NAVX.wsec = ""; renderNavX(); }
  });
}

function navPageItem(p, sec, opts = {}) {
  const on = S.page === p, badge = navBadge(p);
  return el("button", { class: "nx-item" + (on ? " on" : ""), "aria-current": on ? "page" : null, onclick: () => navGo(p) },
    el("span", { class: "nx-ic nx-c-" + sec }, NAV_ICON[p] ? navSvg(NAV_ICON[p], opts.size || 17) : null),
    el("span", { class: "nx-txt" }, el("span", {}, navLabel(p)), opts.sub === false ? null : el("small", {}, NAV_SUB[p] || "")),
    badge ? el("span", { class: "pn-badge" }, badge) : null);
}
function renderNavX() {
  if (SIDE) return;
  ensureNavX();
  if (!NAVX.built) return;
  const style = NAVX.style, cur = SECTION_OF[S.page];
  const crumb = S.page === "settings" ? "Settings" : cur && NAV_SECS.some(([k]) => k === cur) ? `${(NAV_SECS.find(([k]) => k === cur) || [, ""])[1]} › ${navLabel(S.page)}` : navLabel(S.page || "dashboard");
  setKids($("#nx-crumb"), crumb);
  const mb = $("#nx-menu-btn");
  setKids(mb, navSvg("M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z", 16), el("span", {}, "Menu"));
  mb.setAttribute("aria-expanded", String(NAVX.menu)); mb.classList.toggle("on", NAVX.menu);
  const pages = (sec) => (SECTION_PAGES[sec] || []);
  // Bottom tabs
  // Rebuilt only when something on it changes: a page redraws often, and
  // replacing the tab under the pointer restarts its hover animation.
  const bsig = style === "bottom" ? JSON.stringify([cur, S.page === "settings", NAVX.pop, NAVX.grid,
    NAV_SECS.map(([k]) => [navDot(k), pages(k).map((p) => p.id || p.page || p.label || p).join(",")])]) : "";
  if (style === "bottom" && bsig === NAVX.bsig && $("#nx-bottom").childElementCount) {
    // nothing changed on the bar
  } else if (style === "bottom") {
    NAVX.bsig = bsig;
    setKids($("#nx-bottom"), ...NAV_SECS.map(([k, n]) => {
      const open = NAVX.pop === k, here = cur === k;
      return el("div", { class: "nx-tabwrap" },
        open ? el("div", { class: "nx-pop card" + (NAVX.grid ? " grid" : ""), role: "dialog", "aria-label": `${n} pages` },
          el("div", { class: "nx-pop-h" }, el("b", {}, n), el("span", { class: "faint" }, `${pages(k).length} page${pages(k).length === 1 ? "" : "s"}`)),
          el("div", { class: "nx-pop-list" }, pages(k).map((p) => navPageItem(p, k)))) : null,
        ...tabFxBits(`▸ ${pages(k).length} PAGE${pages(k).length === 1 ? "" : "S"}`),
        el("button", { class: "nx-tab" + (open ? " open" : "") + (here ? " here" : ""), "aria-expanded": String(open), "aria-haspopup": "dialog",
          onclick: (e) => { e.stopPropagation(); NAVX.pop = open ? "" : k; renderNavX(); } },
          el("span", { class: "nx-fx-ring", "aria-hidden": "true" }), navSecIcon(k, 21), el("span", {}, n), navDot(k) && !here ? el("i", { class: "nx-dot", "aria-label": "Something new" }) : null));
    }), el("span", { class: "nx-sep", "aria-hidden": "true" }),
      el("div", { class: "nx-tabwrap nx-tabwrap-set" }, ...tabFxBits("▸ OPEN"),
        el("button", { class: "nx-tab nx-tab-set" + (S.page === "settings" ? " here" : ""), onclick: () => navGo("settings") },
          el("span", { class: "nx-fx-ring", "aria-hidden": "true" }), navCog(20), el("span", {}, "Settings"))));
  } else { NAVX.bsig = ""; setKids($("#nx-bottom")); }
  // Folding sidebar
  if (style === "sidebar") {
    if (cur && NAVX.fold[cur] === undefined) NAVX.fold[cur] = true;
    const brand = el("div", { class: "nx-side-brand", "data-tauri-drag-region": "" }, el("span", { class: "nx-logo" }), el("b", {}, "BASTION"));
    brand.firstChild.innerHTML = $("#nx-brand .nx-logo").innerHTML;
    setKids($("#nx-side"), brand,
      ...NAV_SECS.map(([k, n]) => {
        const open = !!NAVX.fold[k];
        return el("div", { class: "nx-grp" },
          el("button", { class: "nx-grp-h", "aria-expanded": String(open), onclick: () => { NAVX.fold[k] = !open; renderNavX(); } },
            navSecIcon(k, 18), el("span", { class: "grow" }, n), navDot(k) && !open ? el("i", { class: "nx-dot" }) : null, el("span", { class: "faint" }, open ? "▾" : "▸")),
          open ? el("div", { class: "nx-grp-list" }, pages(k).map((p) => navPageItem(p, k, { sub: false, size: 15 }))) : null);
      }),
      el("div", { class: "grow" }),
      el("button", { class: "nx-item" + (S.page === "settings" ? " on" : ""), onclick: () => navGo("settings") }, el("span", { class: "nx-ic" }, navCog(17)), el("span", { class: "nx-txt" }, el("span", {}, "Settings"))),
      el("button", { class: "nx-item", onclick: () => openBugReport() }, el("span", { class: "nx-ic" }, navSvg("M8 2l1.5 2M16 2l-1.5 2M9 7h6a3 3 0 0 1 3 3v4a6 6 0 0 1-12 0v-4a3 3 0 0 1 3-3zM12 11v9", 17)), el("span", { class: "nx-txt" }, el("span", {}, "Report a bug"))),
      kofiShown() ? el("button", { class: "nx-item kofi-open", "aria-haspopup": "dialog", onclick: (e) => { e.stopPropagation(); kofiOpen(e.currentTarget); } }, el("span", { class: "nx-ic kofi-ic" }, navSvg(KOFI_CUP, 17)), el("span", { class: "nx-txt" }, el("span", {}, "Support Bastion"))) : null);
  } else setKids($("#nx-side"));
  // One big menu
  const menu = $("#nx-menu");
  menu.hidden = !(style === "menu" && NAVX.menu);
  if (!menu.hidden) {
    setKids(menu, el("div", { class: "nx-menu-grid" }, ...NAV_SECS.map(([k, n]) => el("div", { class: "nx-menu-col" },
      el("div", { class: "nx-menu-h nx-c-" + k }, n), pages(k).map((p) => navPageItem(p, k)))),
      el("div", { class: "nx-menu-col" }, el("div", { class: "nx-menu-h" }, "Bastion"),
        el("button", { class: "nx-item", onclick: () => navGo("settings") }, el("span", { class: "nx-ic" }, navCog(17)), el("span", { class: "nx-txt" }, el("span", {}, "Settings"), el("small", {}, "App settings"))))));
  }
  // Quick wheel
  const wheel = $("#nx-wheel");
  wheel.hidden = !(style === "wheel" && NAVX.wheel);
  if (!wheel.hidden) {
    const sec = NAV_SECS.find(([k]) => k === NAVX.wsec);
    const items = sec ? pages(sec[0]).map((p) => ({ label: navLabel(p), on: S.page === p, go: () => navGo(p), icon: NAV_ICON[p] ? navSvg(NAV_ICON[p], 16) : null }))
      : NAV_SECS.map(([k, n]) => ({ label: n, on: cur === k, go: () => { NAVX.wsec = k; renderNavX(); }, icon: navSecIcon(k, 18), dot: navDot(k) }))
        .concat([{ label: "Settings", on: S.page === "settings", go: () => navGo("settings"), icon: navCog(18) }]);
    const R = Math.min(200, Math.max(150, Math.min(window.innerWidth, window.innerHeight) / 3.2));
    setKids(wheel, el("div", { class: "nx-wheel-hint" }, sec ? `Pick a page in ${sec[1]}, or the middle to go back` : "Pick a section, then a page. Esc closes"),
      el("div", { class: "nx-ring", style: `--r:${R}px` },
        el("button", { class: "nx-hub", onclick: () => { if (sec) { NAVX.wsec = ""; } else { NAVX.wheel = false; } renderNavX(); } }, sec ? `‹ ${sec[1]}` : "Close"),
        ...items.map((it, i) => { const a = -Math.PI / 2 + i * 2 * Math.PI / items.length;
          return el("button", { class: "nx-seg" + (it.on ? " on" : ""), style: `transform:translate(calc(${(Math.cos(a) * R).toFixed(1)}px - 50%), calc(${(Math.sin(a) * R).toFixed(1)}px - 50%))`, onclick: it.go },
            it.icon, el("span", {}, it.label), it.dot ? el("i", { class: "nx-dot" }) : null); })));
    wheel.onclick = (e) => { if (e.target === wheel) { NAVX.wheel = false; renderNavX(); } };
  }
}

function updateStatusBar() {
  updateRail();
  if (!$("#statusbar")) return;
  setKids($("#sb-game"), gameVersionChip());
  const s = S.state?.snapshot || {};
  setKids($("#sb-ship"), telePaused() ? "Telemetry paused" : s.vehicle ? el("span", smA("ship"), s.vehicle) : s.locomotion || "On foot");
  setKids($("#sb-zone"),
    s.armistice === true ? el("span", { class: "pos" }, "Armistice") : s.armistice === false ? el("span", { class: "neg" }, "Weapons free") : null,
    s.location?.length ? [s.armistice != null ? " · " : "", el("span", smA("location"), s.location[s.location.length - 1])] : null);
  const now = Date.now() / 1000;
  const jobs = (S.refJobs || []).map((j) => ({ j, left: j.started_at + j.minutes * 60 - now })).sort((a, b) => a.left - b.left);
  const ready = jobs.filter((x) => x.left <= 0).length, next = jobs.find((x) => x.left > 0);
  if ($("#sb-afk")) setKids($("#sb-afk"), afkChip());
  setKids($("#sb-refinery"), jobs.length
    ? el("a", { onclick: () => go("refinery"), title: "Open the Refinery page" },
        ready ? el("span", { class: "pos" }, `Refinery: ${ready} ready`) : null,
        next ? el("span", { class: "warn" }, `${ready ? " · " : "Refinery: "}${fmtDur(next.left / 60)} left`) : null)
    : null);
  const acc = S.state?.snapshot?.account;
  const who = acc?.alts?.length ? acc.showing : S.state?.handle;
  setKids($("#sb-pilot"), acc?.alts?.length
    ? el("button", { class: "sb-acc" + (acc.recording ? "" : " warn"), title: "Switch RSI account", "aria-haspopup": "menu", onclick: (e) => openAccountMenu(e.currentTarget) },
        acc.recording ? null : el("span", { class: "sb-dot warn", "aria-hidden": "true" }), who ? el("span", smA("handle"), who) : null, [S.state?.org_name].filter(Boolean).map((o) => (who ? " · " : "") + o), " ▾")
    : [who ? el("span", smA("handle"), who) : null, S.state?.org_name ? (who ? " · " : "") + S.state.org_name : null]);
}
// The AFK warning's chip in the status bar (only while it's on and the game runs).
function afkChip() {
  const a = S.afk;
  if (!a || a.state === "off") return null;
  const away = !a.front;
  const [cls, text] = a.state === "last" ? ["neg", `${away ? "Alt-tabbed" : "AFK?"} · ${a.minutes} min`]
    : a.state === "warn" ? ["warn", `${away ? "Alt-tabbed" : "AFK?"} · ${a.minutes} min`]
    : ["pos", away ? "Active · alt-tabbed" : "Active"];
  return el("a", { class: "sb-afk " + cls, title: `AFK warning: ${a.minutes} min since your last key or mouse input. Settings › AFK warning`, onclick: () => goSettings("afk") },
    el("span", { class: "sb-dot " + cls, "aria-hidden": "true" }), text);
}

// ---------------------------------------------------------------------------
// Ctrl K search: pages, commodities, refining, ships and items in one place
// ---------------------------------------------------------------------------
const PAL = { open: false, items: [], sel: 0, seq: 0, timer: null };
const PAGE_WORDS = { loadouts: "loadout build fitting erkul dps components weapons shields power plant cooler quantum drive", tools: "timer timers countdown reminder calculator calc math sum split crew share scu cscu auec per hour", kills: "kill feed deaths combat", transactions: "money wallet auec", hangar: "ships fleet", contracts: "contracts missions objectives hauling bounty delivery accepted completed failed", session: "session performance fps frame time gpu vram ping packet loss server shard activity mining", routes: "route planner hauling haul contracts missions delivery cargo stops pickup drop off", inventory: "items stash",
  market: "market commodity prices trade buy sell", lookup: "lookup ships ship parts components weapons armor clothing gear misc items shop buy stats specs editions teach's executive wikelo database wiki", dbships: "ship lookup stats specs database", shop: "items armor weapons clothing gear buy shop database", keybinds: "keys keybinds controls bindings joystick hotas hosas stick keyboard", wikelo: "wikelo banu emporium favors favor contracts trade special ships rewards goals dasi selo kinga", refinery: "refine ore yield calculator", codex: "mining codex minerals ores gems mine quantanium laranite agricium hadanite rock rs radar signature scan scanning calculator scan log", reftimers: "refinery timer timers orders jobs ready collect", blueprints: "crafting craft fabricator dismantle recipes", cargo: "scu grid boxes containers hauling", settings: "navigation menu bottom tabs sidebar wheel rail layout touch screen touchscreen xeneon edge tablet second display options setup theme colours colors look terminal teal industrial mfd holo glass watchtower violet purple crimson ratjack grey gray red bomb squad bombsquad teal deep space black oled synthwave neon start-up startup splash loading screen ptu live eptu version channel", home: "org home social", crew: "members location social org", trade: "board buy sell listings wts wtb chat pickup social", calendar: "calendar events ops operations free fly patch ptu schedule rsvp social", fleet: "org fleet ships social", stats: "org stats leaderboard social", orgdir: "orgs org directory recruiting social", friends: "friends social", socialsettings: "discord social settings roles", profile: "profile account picture avatar rsi verify handle two-step 2fa authenticator authy sign in sign out" };

function openPalette(text = "") {
  const back = $("#palette");
  if (!back) return;
  PAL.open = true;
  PAL.returnFocus = document.activeElement;
  back.hidden = false;
  uiSound("search");
  const q = $("#pal-q");
  q.value = text;
  q.focus();
  q.select();
  runPalette(text);
}
function closePalette() {
  if (!PAL.open) return;
  PAL.open = false;
  $("#palette").hidden = true;
  PAL.returnFocus?.focus?.();
}

function drawPalette() {
  const box = $("#pal-results");
  if (!PAL.items.length) return setKids(box, el("div", { class: "pal-empty" }, PAL.searching ? "Searching…" : "Nothing found. Try a shorter word."));
  let group = null, i = 0;
  const out = [];
  for (const it of PAL.items) {
    if (it.group !== group) { group = it.group; out.push(el("div", { class: "pal-group" }, group)); }
    const n = i++;
    out.push(el("div", {
      class: "pal-item" + (n === PAL.sel ? " on" : ""), role: "option", "aria-selected": String(n === PAL.sel), id: "pal-" + n,
      onmousemove: () => { if (PAL.sel !== n) { PAL.sel = n; markPalette(); } },
      onclick: () => pickPalette(n),
    }, el("span", { class: "grow" }, it.label), it.hint ? el("span", { class: "hint" }, it.hint) : null));
  }
  setKids(box, out);
  markPalette();
}
function markPalette() {
  document.querySelectorAll("#pal-results .pal-item").forEach((x, n) => { x.classList.toggle("on", n === PAL.sel); x.setAttribute("aria-selected", String(n === PAL.sel)); });
  $("#pal-" + PAL.sel)?.scrollIntoView({ block: "nearest" });
  $("#pal-q")?.setAttribute("aria-activedescendant", "pal-" + PAL.sel);
}
function pickPalette(n) {
  const it = PAL.items[n];
  if (!it) return;
  closePalette();
  uiSound("result");
  it.run();
}

function runPalette(text) {
  clearTimeout(PAL.timer);
  PAL.timer = setTimeout(() => searchPalette(text.trim()), text ? 110 : 0);
}

async function searchPalette(q) {
  const seq = ++PAL.seq;
  const ql = q.toLowerCase();
  const words = ql.split(/\s+/).filter(Boolean);
  const has = (txt) => words.every((w) => txt.toLowerCase().includes(w));
  // Pages (instant)
  const pageItems = [...document.querySelectorAll(".pagenav a[data-page]"), { dataset: { page: "settings", section: "" }, textContent: "Settings" }]
    .filter((a) => !(!socialOpen() && isSocial(a.dataset.section)))
    .filter((a) => !q || has(a.textContent + " " + (PAGE_WORDS[a.dataset.page] || "")))
    .slice(0, q ? 4 : 12)
    .map((a) => ({ group: "Go to", label: a.textContent.trim(), hint: { pilot: "Pilot", lookup: "Database", industry: "Industrial", org: "Social Tools" }[a.dataset.section] || "",
      run: () => go(a.dataset.page) }));
  PAL.items = pageItems;
  PAL.sel = 0;
  PAL.searching = !!q;
  drawPalette();
  if (!q) return;

  const [commodities, vehicles, items] = await Promise.all([
    uexCached("commodities").catch(() => []),
    uexCached("vehicles").catch(() => []),
    call("search_items", { query: q, limit: 8 }).catch(() => []),
  ]);
  if (seq !== PAL.seq || !PAL.open) return;
  const rank = (name) => (name.toLowerCase().startsWith(ql) ? 0 : name.toLowerCase().includes(ql) ? 1 : 2);
  const byRank = (a, b) => rank(a.name) - rank(b.name) || a.name.length - b.name.length;
  const comms = (commodities || []).filter((c) => has(`${c.name} ${c.code || ""}`)).sort(byRank).slice(0, 5);
  const refinable = (c) => c.is_refinable === 1 || c.is_refinable === true || /\((raw|ore)\)/i.test(c.name);
  const out = [...pageItems];
  for (const c of comms) out.push({ group: "Commodities", label: c.name, hint: "Where to buy and sell", run: () => openCommodity(c) });
  for (const c of comms.filter(refinable).slice(0, 3)) out.push({ group: "Refinery", label: "Refine " + c.name, hint: "Compare methods and refineries", run: () => openRefine(c) });
  const ships = (vehicles || []).map((v) => ({ v, name: v.name_full || v.name })).filter((x) => has(x.name)).sort(byRank).slice(0, 5);
  for (const x of ships) out.push({ group: "Ships", label: x.name, hint: x.v.company_name || "", run: () => openShipInDatabase(x.name) });
  for (const it of items || []) out.push({ group: "Items", label: it.name, hint: it.manufacturer || "", run: () => openCatalogItem(it) });
  PAL.items = out;
  PAL.searching = false;
  PAL.sel = Math.min(PAL.sel, Math.max(0, out.length - 1));
  drawPalette();
}

function openCommodity(c) {
  S.marketPick = c.id;
  go("market");
}
function openRefine(c) {
  S.ref.rows = [{ id_commodity: c.id, scu: 0 }];
  go("refinery");
  setTimeout(() => document.querySelector(".ref-rows .ref-line input")?.focus(), 400);
}
function openCatalogItem(it) {
  const id = "u:" + it.uuid;
  if (!S.db.tabs.some((t) => t.id === id)) {
    S.db.tabs.push({ id, kind: "item", item: { name: it.name, company_name: it.manufacturer, uuid: it.uuid }, name: it.name, cat: it.kind ? it.kind.replace(/([a-z])([A-Z])/g, "$1 $2") : "" });
  }
  S.db.tile = lkTileOf(it.kind || it.name);
  S.db.active = id;
  go("lookup");
}

// Themed tooltips: any element with a title shows this instead of the plain
// Windows tooltip. The title moves to data-tip so Windows doesn't show its own.
function wireTooltips() {
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.setAttribute("role", "tooltip");
  document.body.appendChild(tip);
  let target = null, timer = null;
  const hide = () => { clearTimeout(timer); target = null; tip.classList.remove("show"); };
  const place = (t) => {
    const r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, m = 8;
    let x = r.left + r.width / 2 - w / 2, y = r.bottom + m;
    if (y + h > innerHeight - 4) y = r.top - h - m; // no room below: show above
    x = Math.max(6, Math.min(x, innerWidth - w - 6));
    tip.style.left = x + "px";
    tip.style.top = Math.max(6, y) + "px";
  };
  document.addEventListener("mouseover", (e) => {
    const t = e.target.closest?.("[title], [data-tip]");
    if (t === target) return;
    hide();
    if (!t) return;
    const title = t.getAttribute("title");
    if (title != null) {
      // Keep it readable by screen readers once the title is gone.
      if (title && !t.hasAttribute("aria-label") && !t.textContent.trim()) t.setAttribute("aria-label", title);
      t.dataset.tip = title;
      t.removeAttribute("title");
    }
    if (!t.dataset.tip) return;
    target = t;
    timer = setTimeout(() => {
      if (target !== t || !t.isConnected) return;
      tip.textContent = t.dataset.tip;
      tip.style.left = "0px"; tip.style.top = "0px"; // measure at full width first
      place(t);
      tip.classList.add("show");
    }, 450);
  });
  document.addEventListener("mouseout", (e) => { if (target && !target.contains(e.relatedTarget)) hide(); });
  for (const ev of ["mousedown", "keydown", "wheel"]) document.addEventListener(ev, hide, true);
  addEventListener("blur", hide);
}

// Window buttons in the top bar (the window has no Windows title bar).
async function wireWindowButtons() {
  if (!$("#winctl")) return;
  const W = T?.window?.getCurrentWindow?.();
  if (!W) { document.body.classList.add("no-winctl"); return; } // browser preview
  const sync = async () => {
    const maxed = await W.isMaximized().catch(() => false);
    document.body.classList.toggle("maxed", maxed);
    const b = $("#wc-max");
    b.title = maxed ? "Restore" : "Maximise";
    b.setAttribute("aria-label", b.title);
  };
  $("#wc-min").addEventListener("click", () => W.minimize());
  $("#wc-max").addEventListener("click", () => W.toggleMaximize().then(sync));
  $("#wc-close").addEventListener("click", () => W.close()); // your "X button" setting still applies
  W.onResized(() => sync()).catch(() => {});
  sync();
}

function wirePalette() {
  if (!$("#palette")) return;
  $("#search-btn").addEventListener("click", () => openPalette());
  $("#palette").addEventListener("mousedown", (e) => { if (e.target === e.currentTarget) closePalette(); });
  const q = $("#pal-q");
  q.addEventListener("input", () => runPalette(q.value));
  q.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!PAL.items.length) return;
      PAL.sel = (PAL.sel + (e.key === "ArrowDown" ? 1 : -1) + PAL.items.length) % PAL.items.length;
      markPalette();
    } else if (e.key === "Enter") {
      e.preventDefault();
      pickPalette(PAL.sel);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closePalette();
    } else if (e.key === "Tab") {
      e.preventDefault(); // keep focus in the search box
    }
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      PAL.open ? closePalette() : openPalette();
    }
  });
}

function head(title, sub, ...actions) {
  return el("div", { class: "page-head" },
    el("div", {}, el("h1", {}, title), sub ? el("div", { class: "sub" }, sub) : null),
    actions.length ? el("div", { class: "row" }, actions) : null);
}

function seg(options, current, onPick) {
  return el("div", { class: "seg" },
    options.map(([v, label]) => el("button", { class: v === current ? "on" : "", onclick: () => onPick(v) }, label)));
}

function updateStatus() {
  if (S.state && (S.state.edition !== document.documentElement.dataset.edition || !!document.getElementById("admin-tag")?.hidden === canAdmin())) applyEdition(S.state.edition);
  if (!$("#st-telemetry")) {
    if ($("#org-name")) $("#org-name").textContent = S.state.org_name || "Patriot Industries";
    return;
  }
  for (const src of ["telemetry", "gamelog"]) {
    const st = S.state.statuses?.[src];
    const line = $("#st-" + src);
    line.querySelector(".dot").className = "dot " + (st?.state || "");
    line.title = st?.detail || "Starting…";
  }
  $("#org-name").textContent = S.state.org_name || "Patriot Industries";
  updateStatusBar();
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------
const byNewest = (a, b) => String(b.at).localeCompare(String(a.at));
const isBackspace = (k) => k.kind === "backspace" || k.kind === "suicide";
const isDeath = (k) => k.kind === "death";
const kdIncludesBackspace = () => store.get("pi.kdBackspace", false);

const isShip = (k) => k.kind === "ship_lost" || k.kind === "ship_kill";
// Killers that are the game's own systems, not a person.
const killerName = (k) => /SecurityNetwork/i.test(k.killer) ? "Security network" : /^AIModule_Unmanned/i.test(k.killer) ? "Automated defences" : k.killer_npc ? "NPC" : k.killer;

function killItem(k) {
  const who = (name, npc) => el("b", { class: npc ? "npc" : "", ...(!npc && smIsMe(name) ? smA("handle") : {}) }, npc ? "NPC" : name);
  const bs = isBackspace(k);
  if (k.kind === "revived" || isShip(k)) {
    const lost = k.kind === "ship_lost";
    const line = k.kind === "revived"
      ? el("div", {}, who(k.victim, false), el("span", { class: "faint" }, " was downed, then revived"))
      : lost
        ? el("div", {}, el("b", {}, k.weapon || "Your ship"), el("span", { class: "faint" }, ` ${(k.zone || "destroyed").toLowerCase()}`),
            k.killer && k.killer !== "Unknown" ? el("span", { class: "faint" }, " by ") : null,
            k.killer && k.killer !== "Unknown" ? el("b", { class: k.killer_npc ? "npc" : "" }, k.killer === k.victim ? "you" : killerName(k)) : null)
        : el("div", {}, el("b", {}, k.killer), el("span", { class: "faint" }, ` ${(k.zone || "destroyed").toLowerCase()} `), el("b", {}, "a " + (k.victim || "ship")));
    return el("div", { class: "feed-item " + k.kind },
      el("div", { class: "time" }, when(k.at)),
      el("div", { class: "who" }, line, el("div", { class: "detail" }, k.kind === "revived" ? "" : k.damage_type || "")),
      el("span", { class: "badge " + (k.kind === "revived" ? "blue" : lost ? "red" : "green") }, k.kind === "revived" ? "Revived" : lost ? "Ship lost" : "Ship kill"));
  }
  const label = k.kind === "kill" ? "Kill" : isDeath(k) ? "Death" : bs ? "Backspace" : "";
  const badgeCls = k.kind === "kill" ? "green" : bs ? "amber" : "red";
  const detail = [k.weapon, k.damage_type, k.zone].filter(Boolean).join(" · ") ||
    (k.source === "telemetry" ? (k.guessed ? "Guessed from your health. The game doesn't say how you died" : "From telemetry") : "");
  const canToggle = k.source === "telemetry" && (isDeath(k) || bs);
  return el("div", { class: "feed-item " + (bs ? "backspace" : k.kind) },
    el("div", { class: "time" }, when(k.at)),
    el("div", { class: "who" },
      bs ? el("div", {}, who(k.victim, false), el("span", { class: "faint" }, " backspaced"))
         : isDeath(k) && (k.killer === "Unknown" || !k.killer)
           ? el("div", {}, who(k.victim, false), el("span", { class: "faint" }, " died"))
           : el("div", {}, k.killer_npc || /^AIModule/i.test(k.killer) ? el("b", { class: "npc" }, killerName(k)) : who(k.killer, false), el("span", { class: "arrow" }, "▸"), who(k.victim, k.victim_npc)),
      el("div", { class: "detail", ...(/›/.test(k.zone || "") ? smA("location") : {}) }, detail)),
    el("div", { class: "row", style: "gap:6px;flex-wrap:nowrap" },
      canToggle ? el("button", { class: "small ghost", title: "Correct this", onclick: async () => {
        const r = await call("set_kill_kind", { id: k.id, kind: bs ? "death" : "backspace" });
        Object.assign(k, r); render();
      } }, bs ? "Was a death" : "Was a backspace") : null,
      label ? el("span", { class: "badge " + badgeCls }, label + (k.guessed ? "?" : "")) : el("span")));
}

// What kind of transaction it was, as a small tag (see Transaction::kind).
const TX_KINDS = {
  shop: ["Shop", "pos", "From the shop's line in Game.log"],
  services: ["Ship services", "blue", "Repair, refuel or rearm. The game doesn't say which, so Bastion worked it out from where you were landed"],
  refinery: ["Refinery", "amber", "A refinery order. The game doesn't log these: Bastion names it when you track the job on the Refinery page"],
  claim: ["Claim", "purple", "An insurance claim at a ship terminal"],
  contract: ["Contract", "amber", "Taking a contract that costs money, like salvage rights"],
  mission: ["Mission", "pos", "The reward for a contract you completed (from the Contract Complete notice)"],
  manual: ["Added by you", "dashed", "You added this one; it doesn't change the balance Bastion tracks"],
};
function txTag(t, editable) {
  const k = TX_KINDS[t.kind];
  if (!editable || t.kind === "manual") return k ? el("span", { class: "tx-tag " + k[1], title: k[2] }, k[0]) : null;
  // Pick another kind if Bastion's guess was wrong.
  return el("select", { class: "tx-tag tx-kind " + (k ? k[1] : "none"), title: (k ? k[2] + ". " : "") + "Wrong? Pick what it was", "aria-label": "What it was",
    onchange: async (e) => {
      try { const n = await call("set_transaction_kind", { id: t.id, kind: e.target.value }); Object.assign(t, n); render(); }
      catch (x) { toast(String(x), "error"); e.target.value = t.kind || ""; }
    } },
    [["", "Tag…"], ["mission", "Mission"], ["shop", "Shop"], ["services", "Ship services"], ["refinery", "Refinery"], ["claim", "Claim"], ["contract", "Contract"]].map(([v, l]) => el("option", { value: v, selected: (t.kind || "") === v }, l)));
}
function txAmountAsk(t) {
  const v = prompt(`How much did "${t.note.replace(/^Mission: /, "")}" pay? (aUEC)`, t.delta ? String(t.delta) : "");
  if (v == null) return;
  const n = Math.round(Number(String(v).replace(/[^0-9.-]/g, "")));
  if (!Number.isFinite(n)) return toast("Type a number", "error");
  call("set_transaction_amount", { id: t.id, delta: n }).then((x) => { Object.assign(t, x || { delta: n }); render(); }).catch((x) => toast(String(x), "error"));
}
function txRow(t, editable) {
  const manual = t.kind === "manual", logged = t.source === "gamelog", noBal = manual || logged;
  const needs = logged && t.kind === "mission" && !t.delta;
  return el("tr", { class: manual || logged ? "tx-manual" : "" },
    el("td", { class: "muted", style: "white-space:nowrap" }, when(t.at)),
    el("td", { class: "num " + cls(t.delta) }, needs && editable ? el("button", { class: "small", onclick: () => txAmountAsk(t) }, "Add amount")
      : logged && editable && t.kind === "mission" ? el("button", { class: "tx-amt " + cls(t.delta), title: "Change the amount", onclick: () => txAmountAsk(t) }, signed(t.delta)) : signed(t.delta)),
    el("td", { class: "num" + (noBal ? " faint" : "") }, noBal ? (logged ? el("span", { class: "tx-tag dashed", title: "From a Game.log line while telemetry was paused. There's no balance to go with it" }, "Game.log") : "—") : fmt(t.balance)),
    el("td", {}, t.location || el("span", { class: "faint" }, "Unknown")),
    editable ? el("td", { class: "muted" }, t.vehicle || "") : null,
    editable
      ? el("td", { style: "width:30%" }, el("div", { class: "row", style: "gap:8px;flex-wrap:nowrap" }, txTag(t, true), el("input", {
          class: "inline", value: t.note, placeholder: "Add a note…", "aria-label": "Note",
          onchange: async (e) => { await call("annotate_transaction", { id: t.id, note: e.target.value }); t.note = e.target.value; },
        }), manual || logged ? el("button", { class: "small ghost", title: "Remove this entry", "aria-label": "Remove this entry", onclick: async () => {
          try { await call("remove_transaction", { id: t.id }); S.txs = S.txs.filter((x) => x.id !== t.id); render(); } catch (x) { toast(String(x), "error"); }
        } }, "✕") : null))
      : el("td", { class: "muted" }, el("div", { class: "row", style: "gap:8px;flex-wrap:nowrap" }, txTag(t), t.note)));
}

// Several ship services in a row at one place (refuel, rearm, repair…) read
// as one visit: one row that opens up to show each charge.
function txRows(list, editable, group = true) {
  if (!group) return list.slice().reverse().map((t) => txRow(t, editable));
  const out = [];
  const rev = list.slice().reverse();
  for (let i = 0; i < rev.length; ) {
    const t = rev[i];
    let j = i + 1;
    if (t.kind === "services") {
      while (j < rev.length && rev[j].kind === "services" && rev[j].location === t.location && Math.abs(new Date(rev[j - 1].at) - new Date(rev[j].at)) < 3 * 60e3) j++;
    }
    const run = rev.slice(i, j);
    if (run.length < 2) { out.push(txRow(t, editable)); i = j; continue; }
    const key = run[run.length - 1].id, open = !!(S.ui.txOpen ||= {})[key];
    const total = run.reduce((a, x) => a + x.delta, 0);
    const where = (t.location || "").split(" › ").pop();
    out.push(el("tr", { class: "tx-group" + (open ? " open" : "") },
      el("td", { class: "muted", style: "white-space:nowrap" }, when(t.at)),
      el("td", { class: "num " + cls(total) }, signed(total)),
      el("td", { class: "num" }, fmt(t.balance)),
      el("td", {}, t.location || ""),
      editable ? el("td", { class: "muted" }, t.vehicle || "") : null,
      el("td", {}, el("button", { class: "tx-open", "aria-expanded": String(open), onclick: () => { S.ui.txOpen[key] = !open; render(); } },
        el("span", { class: "tx-tag blue" }, "Ship services"), `${run.length} charges${where ? " at " + where : ""}`, el("span", { class: "chev" }, open ? "▾" : "▸")))));
    if (open) run.forEach((x) => out.push(Object.assign(txRow(x, editable), { className: "tx-sub" })));
    i = j;
  }
  return out;
}

// Add a transaction Bastion missed.
function txAddForm(done) {
  const f = { sign: -1, amount: "", note: "", where: (S.state?.snapshot?.location || []).slice(-1)[0] || "", when: "" };
  const pad = (n) => String(n).padStart(2, "0");
  const d = new Date();
  f.when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const box = el("div", { class: "card tx-add" });
  const draw = () => setKids(box,
    el("h2", {}, "Add entry"),
    el("div", { class: "sub", style: "margin:-4px 0 12px" }, "For a transaction Bastion missed. It's tagged “Added by you” and doesn't change the balance Bastion tracks."),
    el("div", { class: "tx-add-grid" },
      el("div", {}, el("div", { class: "lbl" }, "Money"), seg([["-1", "Out"], ["1", "In"]], String(f.sign), (v) => { f.sign = Number(v); draw(); })),
      el("label", {}, el("div", { class: "lbl" }, "Amount (aUEC)"), el("input", { type: "number", min: "1", step: "1", value: f.amount, oninput: (e) => { f.amount = e.target.value; } })),
      el("label", { class: "wide" }, el("div", { class: "lbl" }, "What for"), el("input", { value: f.note, placeholder: "e.g. Paid an escort", oninput: (e) => { f.note = e.target.value; } })),
      el("label", {}, el("div", { class: "lbl" }, "Where"), el("input", { value: f.where, oninput: (e) => { f.where = e.target.value; } })),
      el("label", {}, el("div", { class: "lbl" }, "When"), el("input", { type: "datetime-local", value: f.when, oninput: (e) => { f.when = e.target.value; } }))),
    el("div", { class: "row", style: "justify-content:flex-end;gap:8px;margin-top:12px" },
      el("button", { class: "ghost", onclick: () => done(null) }, "Cancel"),
      el("button", { class: "primary", onclick: async () => {
        const amt = Math.round(Math.abs(Number(f.amount)));
        if (!amt) return toast("Enter an amount", "error");
        const at = f.when ? new Date(f.when).toISOString() : null;
        try { done(await call("add_transaction", { delta: f.sign * amt, note: f.note, location: f.where, at })); }
        catch (x) { toast(String(x), "error"); }
      } }, "Add")));
  draw();
  return box;
}

const locParts = (r) => {
  const parts = [r.space_station_name || r.city_name || r.outpost_name, r.moon_name || r.planet_name || r.orbit_name, r.star_system_name]
    .filter((x, i, a) => x && a.indexOf(x) === i && x !== r.terminal_name);
  return el("div", {}, el("div", {}, r.terminal_name || "Unknown terminal"), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, parts.join(" · ")));
};

async function uexCached(resource, params) {
  const key = resource + JSON.stringify(params || {});
  if (!S.uex[key]) S.uex[key] = call("uex", { resource, params: params || null }).catch((e) => { delete S.uex[key]; throw e; });
  return S.uex[key];
}

// The same, but a failure is no toast or problem (a lookup that may find nothing).
async function uexQuiet(resource, params) {
  const key = "q:" + resource + JSON.stringify(params || {});
  if (!S.uex[key]) S.uex[key] = Promise.resolve(api.invoke("uex", { resource, params: params || null })).catch(() => null);
  return S.uex[key];
}

function loading(node) {
  setKids(node, el("div", { class: "empty" }, "Loading…"));
}

// ---------------------------------------------------------------------------
// Pages
// Minutes as "3h 05m" (long: "312h 05m"; under an hour: "45m").
function fmtMins(m, compact) {
  m = Math.max(0, Math.round(m || 0));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), r = m % 60;
  if (compact && h >= 100) return `${h.toLocaleString()}h`;
  return `${h.toLocaleString()}h ${String(r).padStart(2, "0")}m`;
}

// Play time: total and recent sessions, from the game's saved logs and what
// Bastion has seen. LIVE by default, with the other installs one click away.
async function openPlayTime(channel = "LIVE") {
  document.querySelector(".pt-back")?.remove();
  const back = el("div", { class: "welcome-back pt-back", role: "dialog", "aria-modal": "true", "aria-labelledby": "pt-title" });
  const close = () => { back.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  const card = el("div", { class: "welcome pt" });
  back.append(card);
  document.body.append(back);
  let busy = false, editing = false;
  // "Before your saved logs": the player's own rough estimate, added to the total.
  const estimateBox = (p) => {
    const oldest = p.since ? new Date(p.since).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : "";
    if (!editing) return el("div", { class: "pt-est" },
      el("div", { class: "grow" },
        el("b", {}, "Played before your oldest saved log?"),
        el("div", { class: "sub", style: "margin:0;font-size:calc(12px * var(--ts, 1))" }, p.estimate_minutes
          ? `You added about ${fmtMins(p.estimate_minutes, true)}${p.playing_since ? ` (playing since ${p.playing_since})` : ""}. It's added to your total, not to the stats below.`
          : "The game's logs only go back so far. Add a rough estimate and it's added to your total.")),
      el("button", { class: "small", onclick: () => { editing = true; draw(p); } }, p.estimate_minutes ? "Change" : "Add an estimate"));
    const hours = el("input", { type: "number", min: "0", max: "100000", step: "1", inputmode: "numeric", value: p.estimate_minutes ? String(Math.round(p.estimate_minutes / 60)) : "", placeholder: "e.g. 1200", "aria-label": "Hours played before your saved logs" });
    const since = el("input", { type: "text", maxlength: "20", value: p.playing_since || "", placeholder: "e.g. 2017", "aria-label": "Playing since (optional)" });
    const save = async (mins, sinceTxt) => {
      try { await call("set_play_estimate", { channel, minutes: mins, since: sinceTxt }); } catch (e) { return toast(String(e), "error"); }
      editing = false;
      S.state = await call("get_state").catch(() => S.state);
      refresh(["dashboard"]);
      load();
    };
    setTimeout(() => hours.focus(), 0);
    return el("form", { class: "pt-est editing", onsubmit: (e) => {
        e.preventDefault();
        const h = Number(hours.value);
        if (!Number.isFinite(h) || h < 0 || h > 100000) return toast("Enter a number of hours from 0 to 100,000.", "error");
        save(Math.round(h * 60), since.value);
      } },
      el("div", { class: "grow", style: "display:grid;gap:8px" },
        el("b", {}, oldest ? `Time played before ${oldest}` : "Time played before your oldest saved log"),
        el("div", { class: "row", style: "gap:10px;flex-wrap:wrap" },
          el("label", { class: "field", style: "width:150px" }, "Hours (rough is fine)", hours),
          el("label", { class: "field", style: "width:150px" }, "Playing since (optional)", since)),
        el("div", { class: "sub", style: "margin:0;font-size:calc(12px * var(--ts, 1))" }, oldest ? `Your saved logs start on ${oldest}. Only count time before that, or it'll be counted twice.` : "Only count time before your oldest saved log, or it'll be counted twice.")),
      el("div", { class: "row", style: "gap:6px;align-self:end" },
        p.estimate_minutes ? el("button", { type: "button", class: "small ghost", onclick: () => save(0, "") }, "Remove") : null,
        el("button", { type: "button", class: "small ghost", onclick: () => { editing = false; draw(p); } }, "Cancel"),
        el("button", { type: "submit", class: "small primary" }, "Save")));
  };
  const draw = (p) => {
    const chans = p?.channels || ["LIVE"];
    const sinceTxt = p?.since ? new Date(p.since).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : "";
    const ptStat = (label, value, sub) => el("div", { class: "pt-stat" }, el("span", { class: "label" }, label), el("b", {}, value), sub ? el("small", {}, sub) : null);
    setKids(card,
      el("div", { class: "row", style: "justify-content:space-between;align-items:center" },
        el("h1", { id: "pt-title", style: "margin:0" }, "Play time"),
        el("div", { class: "row", style: "gap:8px" },
          chans.length > 1 ? el("div", { class: "seg", role: "group", "aria-label": "Install" }, chans.map((c) =>
            el("button", { class: c === channel ? "on" : "", "aria-pressed": String(c === channel), onclick: () => { channel = c; editing = false; load(); } }, c))) : null,
          el("button", { class: "ghost small", "aria-label": "Close", onclick: close }, "✕"))),
      !p ? el("div", { class: "empty" }, "Adding it up…") :
      !p.sessions && !p.estimate_minutes ? [el("div", { class: "empty" }, `No ${channel} sessions found yet. They're counted from the game's logs, so play once with Bastion open, or check the game folder in Settings.`), estimateBox(p)] : [
        el("div", { class: "pt-hero" },
          el("div", { class: "pt-total" }, (p.estimate_minutes ? "~" : "") + fmtMins(p.total_minutes)),
          el("div", { class: "sub", style: "margin:0" }, p.estimate_minutes
            ? `${fmtMins(p.counted_minutes)} counted from ${p.sessions.toLocaleString()} session${p.sessions === 1 ? "" : "s"}${sinceTxt ? ` since ${sinceTxt}` : ""} + about ${fmtMins(p.estimate_minutes, true)} before that (your estimate)${p.playing_since ? `, playing since ${p.playing_since}` : ""}`
            : `${channel} · ${p.sessions.toLocaleString()} session${p.sessions === 1 ? "" : "s"}${sinceTxt ? ` since ${sinceTxt}` : ""}`)),
        estimateBox(p),
        el("div", { class: "pt-stats" },
          ptStat("Last 7 days", fmtMins(p.week_minutes)),
          ptStat("Last 30 days", fmtMins(p.month_minutes)),
          ptStat("Average session", fmtMins(p.average_minutes)),
          ptStat("Longest", p.longest ? fmtMins(p.longest.minutes) : "—", p.longest ? new Date(p.longest.start).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "")),
        el("div", { class: "label", style: "margin-top:4px" }, "Recent sessions"),
        el("div", { class: "pt-list" }, (p.recent || []).slice(0, 30).map((s) => {
          const isLive = p.live_start && s.start.slice(0, 19) === p.live_start.slice(0, 19);
          const d = new Date(s.start);
          return el("div", { class: "pt-row" },
            el("span", {}, d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })),
            el("span", { class: "mono faint" }, `${hhmm(s.start)} – ${isLive ? "now" : hhmm(s.end)}`),
            el("span", { class: "mono" }, fmtMins(s.minutes)),
            isLive ? el("span", { class: "badge green" }, "Now") : el("span"));
        }))],
      el("div", { class: "pt-foot" },
        el("div", { class: "sub", style: "margin:0;font-size:calc(12px * var(--ts, 1))" }, "Counted from Star Citizen's saved game logs on this PC (the logbackups folder) plus every session Bastion sees. Time from before your oldest saved log, or played on another PC, isn't included. Idle time with the game open counts."),
        el("button", { class: "small", disabled: busy, onclick: async () => { busy = true; draw(p); try { p = await call("rescan_play_time", { channel }); } catch (e) { toast(String(e), "error"); } busy = false; draw(p); } }, busy ? "Reading…" : "Read the game logs again")));
  };
  const load = async () => { draw(null); try { draw(await call("play_time", { channel })); } catch (e) { toast(String(e), "error"); draw({ channels: [channel] }); } };
  await load();
  setTimeout(() => card.querySelector("button")?.focus(), 0);
}

// ---------------------------------------------------------------------------
const PAGES = {};
// The touch screen layout editor (cockpit.js): opened from the touch screen menu, Settings or the touch screen itself.
if (typeof ckEditorPage === "function") PAGES.touchedit = ckEditorPage;

// Opening the Dashboard also looks for a new version (at most every 5 minutes).
// The answer arrives as a "release" event, which shows the update banner.
function dashboardUpdateCheck() {
  const st = S.release?.status;
  if (!T || ["off", "checking", "downloading", "ready"].includes(st)) return;
  if (Date.now() - (S.dashCheckedAt || 0) < 5 * 60e3) return;
  S.dashCheckedAt = Date.now();
  call("release_check").catch(() => {});
}

// The Dashboard's pieces, built fresh each time. Classic lays them out as it
// always has; Make your own puts each one in a widget.
function dashParts() {
  const s = S.state.snapshot || {};
  const tel = S.state.statuses?.telemetry;
  const net = S.state.session_net;
  const se = S.state.session || {};
  const now = Date.now(), dayAgo = now - 86400e3;
  const recentKills = S.kills.filter((k) => new Date(k.at) > dayAgo);
  const k = recentKills.filter((x) => x.kind === "kill").length;
  const d = recentKills.filter((x) => isDeath(x) || (kdIncludesBackspace() && isBackspace(x))).length;
  const bsCount = recentKills.filter(isBackspace).length;
  // The session runs from Game.log's first line to its last; while the game
  // is running it counts up to now, after that it's the last session.
  const started = se.started_at ? new Date(se.started_at).getTime() : null;
  const live = !!se.live;
  const lastAt = se.last_at ? new Date(se.last_at).getTime() : null;
  const hours = started ? ((live ? now : lastAt || started) - started) / 3600e3 : null;

  const banner = telePaused()
    ? el("div", { class: "banner" }, "Telemetry is paused while Star Citizen has it off. Location, armistice, kills, inventory and blueprints keep working from Game.log.",
        FLAGS.telemetry_off?.note ? el("span", { class: "faint" }, " " + FLAGS.telemetry_off.note) : null)
    : !S.state.schema_ready
    ? el("div", { class: "banner warn" }, "Telemetry isn't set up yet, so location and aUEC won't show.",
        el("button", { class: "small", onclick: () => goSettings("setup") }, "Set it up"))
    : tel && tel.state !== "connected"
      ? el("div", { class: "banner" + (/passphrase/i.test(tel.detail || "") ? " warn" : "") }, tel.detail,
          /passphrase/i.test(tel.detail || "") ? el("button", { class: "small", style: "margin-left:8px", onclick: () => goSettings("setup") }, "Add passphrase") : null)
      : null;

  // ---- Now column ----
  const loc = s.location || [];
  const place = loc.length ? loc[loc.length - 1] : null;
  const where = el("div", { class: "now-sec" },
    el("div", { class: "now-h" }, "Now", (S.state?.channel || "LIVE") !== "LIVE" ? el("span", { class: "sb-chan " + S.state.channel.toLowerCase(), style: "margin-left:8px;vertical-align:1px" }, S.state.channel) : null),
    place ? el("div", { class: "now-place", ...smA("location") }, place) : el("div", { class: "now-place faint" }, "Waiting for a location…"),
    loc.length > 1 && !smH("location") ? el("div", { class: "faint" }, loc.slice(0, -1).join(" › ")) : null,
    el("div", { class: "badges" },
      s.armistice === true ? el("span", { class: "badge green" }, "Armistice") : null,
      s.armistice === false ? el("span", { class: "badge red" }, "Weapons free") : null,
      s.qt_destination ? el("span", { class: "badge blue", ...smA("quantum") }, "QT → " + s.qt_destination) : null,
      s.jurisdiction ? el("span", { class: "badge", ...smA("location") }, s.jurisdiction) : null),
    s.location_source === "gamelog"
      ? el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));margin-top:8px" }, `From Game.log${s.location_at ? ", " + hhmm(s.location_at) : ""}. Updates when you arrive somewhere or open your inventory.`)
      : null);

  // Balance through the session, from your transactions.
  const spark = (() => {
    if (!started || s.uec_balance == null || net == null) return null;
    const pts = [[started, s.uec_balance - net], ...S.txs.filter((t) => new Date(t.at).getTime() >= started && t.balance != null && t.kind !== "manual" && t.source !== "gamelog").map((t) => [new Date(t.at).getTime(), t.balance]), [now, s.uec_balance]];
    if (pts.length < 3) return null;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const line = pts.map(([x, y]) => `${(((x - x0) / Math.max(1, x1 - x0)) * 300).toFixed(1)},${(56 - ((y - y0) / Math.max(1, y1 - y0)) * 50).toFixed(1)}`).join(" ");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 -2 300 62"); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("class", "now-spark");
    svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Your balance over this session");
    const pl = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    pl.setAttribute("points", line); pl.setAttribute("fill", "none"); pl.setAttribute("stroke", net >= 0 ? "var(--green)" : "var(--red)"); pl.setAttribute("stroke-width", "2.5"); pl.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(pl);
    return svg;
  })();
  const wallet = telePaused() ? el("div", { class: "now-sec paused" }, el("div", { class: "now-h" }, "Wallet"), pausedNote(),
    el("button", { class: "small", style: "margin-top:8px", onclick: () => go("transactions") }, "Logged on Transactions")) : el("div", { class: "now-sec" },
    el("div", { class: "now-h" }, "Wallet"),
    el("div", { class: "big", ...smA("money") }, fmt(s.uec_balance), el("span", { class: "unit" }, "aUEC")),
    smH("money") ? null : el("div", { class: "sub " + cls(net) }, net == null ? "This session: —" : `${signed(net)} this session`),
    smH("money") ? null : spark);

  const ship = telePaused() ? el("div", { class: "now-sec paused" }, el("div", { class: "now-h" }, "Ship"), pausedNote()) : el("div", { class: "now-sec" },
    el("div", { class: "now-h" }, "Ship"),
    el("div", { class: "now-ship", ...(s.vehicle ? smA("ship") : {}) }, s.vehicle || el("span", { class: "faint" }, s.locomotion || "On foot")),
    s.vehicle && !smH("ship") ? el("div", { class: "faint", id: "dash-ship-sub" }, s.vehicle_manufacturer || "") : null,
    !telePaused() && s.vehicle && s.ship ? shipLive(s.ship) : null);

  const pct = (o) => (o && o.max ? Math.round((o.current / o.max) * 100) : null);
  const v = s.vitals, env = s.environment;
  const bar = (label, p, color) => p == null ? null : el("div", { class: "vbar" },
    el("div", { class: "row", style: "justify-content:space-between" }, el("span", { class: "faint" }, label), el("span", { class: "mono" + (p < 25 ? " neg" : "") }, p + "%")),
    el("div", { class: "ses-track" }, el("i", { style: `width:${Math.max(0, Math.min(100, p))}%;background:${p < 25 ? "var(--red)" : color}` })));
  const num = (x, dd = 0) => (typeof x === "number" ? x.toFixed(dd) : null);
  const extras = [num(v?.bodyTemperature?.current, 1) && `Body ${num(v.bodyTemperature.current, 1)} °C`, num(v?.heartRate) && `Heart ${num(v.heartRate)} bpm`,
    env?.breathableAtmosphere === true ? "Air: breathable" : env?.breathableAtmosphere === false ? "Air: not breathable" : null,
    num(env?.externalTemperature) && `Outside ${num(env.externalTemperature)} °C`].filter(Boolean);
  const vitals = v || env ? el("div", { class: "now-sec" },
    el("div", { class: "now-h" }, "Vitals"),
    bar("Health", pct(v?.health), "var(--green)"), bar("Oxygen", pct(v?.oxygen), "var(--blue)"),
    bar("Hunger", pct(v?.hunger), "var(--amber)"), bar("Thirst", pct(v?.thirst), "var(--blue)"),
    extras.length ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));display:flex;flex-wrap:wrap;gap:4px 12px" }, extras.map((x) => el("span", {}, x))) : null) : null;

  // ---- Quick actions ----
  // Fixed icon drawings (our own strings, never data).
  const ic = (svg) => { const n = el("span", { class: "qa-ic", "aria-hidden": "true" }); n.innerHTML = svg; return n; };
  const action = (icon, title, hint, onclick) => el("button", { class: "qa", onclick },
    ic(icon), el("span", { class: "qa-t" }, el("b", {}, title), el("small", { class: "faint" }, hint)));
  const I = {
    swap: '<svg width="20" height="20" viewBox="0 0 24 24"><path d="M4 7h13l-3-3M20 17H7l3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    drop: '<svg width="20" height="20" viewBox="0 0 24 24"><path d="M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    grid: '<svg width="20" height="20" viewBox="0 0 24 24"><path d="M4 4h16v16H4zM4 12h16M12 4v16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    doc: '<svg width="20" height="20" viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM9 12h7M9 16h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  };
  const bps = se.blueprints || [];
  const cargoHint = el("small", { class: "faint" }, s.vehicle ? "Your " + s.vehicle : "Every ship's cargo");
  const quick = el("div", { class: "qa-row" },
    action(I.swap, "Commodities", "Where to buy and sell", () => go("market")),
    action(I.drop, "Refinery", "Price an ore load", () => go("refinery")),
    el("button", { class: "qa", onclick: () => { if (dashShip) CG.ship = dashShip.name; go("cargo"); } },
      ic(I.grid), el("span", { class: "qa-t" }, el("b", {}, "Cargo Grids"), cargoHint)),
    action(I.doc, "Blueprints", bps.length ? `${bps.length} new: ${bps[bps.length - 1]}` : "Your library", () => go("blueprints")));
  // Your ship in UEX's list, for its SCU and the Cargo Grids link.
  let dashShip = null;
  if (s.vehicle) uexCached("vehicles").then((vs) => {
    const n = normName(s.vehicle);
    dashShip = (vs || []).find((x) => normName(x.name_full || x.name) === n || normName(x.name) === n) || (vs || []).find((x) => n.endsWith(normName(x.name))) || null;
    if (!dashShip) return;
    const scu = Number(dashShip.scu) || 0;
    if (scu) { cargoHint.textContent = `Your ship: ${fmt(scu)} SCU`; const sub = document.getElementById("dash-ship-sub"); if (sub) sub.textContent = [s.vehicle_manufacturer, `${fmt(scu)} SCU`].filter(Boolean).join(" · "); }
  }).catch(() => {});

  // ---- Combat: 12 two-hour bars over the last day ----
  const buckets = Array.from({ length: 12 }, () => [0, 0]);
  for (const x of recentKills) {
    const i = Math.min(11, Math.floor((new Date(x.at).getTime() - dayAgo) / 7200e3));
    if (i < 0) continue;
    if (x.kind === "kill") buckets[i][0]++; else if (isDeath(x) || (kdIncludesBackspace() && isBackspace(x))) buckets[i][1]++;
  }
  const top = Math.max(1, ...buckets.flat());
  const chart = el("div", { class: "kd-chart", role: "img", "aria-label": `Kills and deaths in two-hour blocks over the last 24 hours: ${k} kills, ${d} deaths` },
    buckets.map(([kk, dd]) => el("div", { class: "kd-col" },
      el("i", { class: "kd-k", style: `height:${(kk / top) * 100}%` }), el("i", { class: "kd-d", style: `height:${(dd / top) * 100}%` }))));
  const stat = (label, value, c = "") => el("div", { class: "stat" }, el("span", { class: "label" }, label), el("span", { class: "value " + c }, value));
  const dur = (h) => h == null ? "—" : h < 1 ? `${Math.max(1, Math.round(h * 60))}m` : `${Math.floor(h)}h ${Math.round((h % 1) * 60)}m`;
  const perHour = hours && hours >= 0.25 && net != null ? net / hours : null;
  const short = (n) => Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1) + "M" : Math.abs(n) >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n));

  const combat = el("div", { class: "card" },
    el("h2", {}, "Combat · last 24h"),
    el("div", { class: "row", style: "gap:26px;align-items:flex-end" }, stat("Kills", k, "pos"), stat("Deaths", d, "neg"), stat("K/D", d ? (k / d).toFixed(2) : k ? "∞" : "—"), chart),
    bsCount ? el("div", { class: "sub", style: "margin-top:6px;font-size:calc(12px * var(--ts, 1))" }, `${bsCount} backspace${bsCount === 1 ? "" : "s"}${kdIncludesBackspace() ? " (counted as deaths)" : " (not counted)"}`) : null);
  const session = el("div", { class: "card" },
    el("div", { class: "row", style: "justify-content:space-between;align-items:baseline" },
      el("h2", {}, started && !live ? "Last session" : "This session"),
      live ? el("span", { class: "badge green", title: "Star Citizen is running" }, "Playing now") : null),
    el("div", { class: "row", style: "gap:26px;flex-wrap:wrap" },
      stat("Played", dur(hours)), stat("Places", se.places ? se.places.length : "—"),
      telePaused() ? stat("Earned / hr", "Paused", "faint") : smMark(stat("Earned / hr", perHour == null ? "—" : (perHour >= 0 ? "+" : "−") + short(Math.abs(perHour)), perHour == null ? "" : cls(perHour)), "money", ".value"),
      el("button", { class: "stat stat-btn", title: "Your total play time", onclick: () => openPlayTime() },
        el("span", { class: "label" }, "All time"), el("span", { class: "value", title: S.state.play_estimated ? "Includes your estimate of time before the saved game logs" : "" }, S.state.play_total_minutes ? (S.state.play_estimated ? "~" : "") + fmtMins(S.state.play_total_minutes, true) : "—"))),
    started ? el("div", { class: "sub", style: "margin-top:6px;font-size:calc(12px * var(--ts, 1))" },
      live ? `Since ${when(se.started_at)}` : `${when(se.started_at)} to ${when(se.last_at || se.started_at)}`,
      se.places && se.places.length ? el("span", { title: se.places.join(", "), ...smA("location", "Places hidden") }, " · " + se.places.slice(-3).join(" · ")) : null)
      : el("div", { class: "sub", style: "margin-top:6px;font-size:calc(12px * var(--ts, 1))" }, "Starts when Star Citizen does."));
  const txs = el("div", { class: "card flush" },
    el("h2", {}, "Recent transactions"),
    S.txs.length
      ? el("div", { class: "dash-tx" }, S.txs.slice(-8).reverse().map((t) => {
          const placeName = (t.location || "").split("›").pop().trim();
          return el("div", { class: "dash-tx-row", title: [t.location, t.note].filter(Boolean).join(" · ") },
            el("span", { class: "mono faint" }, when(t.at)),
            el("span", { class: "ell" }, t.note ? (txNamesPlace(t) ? el("span", smA("location", "Place hidden"), t.note) : t.note) : placeName ? el("span", smA("location"), placeName) : el("span", { class: "faint" }, "Unknown place"),
              t.note && placeName && !smH("location") ? el("small", { class: "faint" }, " · " + placeName) : null),
            el("span", { class: "mono " + cls(t.delta), ...smA("money") }, signed(t.delta)));
        }), el("button", { class: "small ghost", style: "margin:8px 18px 14px", onclick: () => go("transactions") }, "All transactions →"))
      : el("div", { class: "empty" }, "Balance changes will show up here."));
  const feed = el("div", { class: "card flush" },
    el("h2", {}, "Kill feed"),
    S.kills.length
      ? el("div", { class: "feed" }, S.kills.slice().sort(byNewest).slice(0, 8).map(killItem))
      : el("div", { class: "empty" }, "No kills or deaths yet."));
  const contract = telePaused() && s.contract?.source !== "gamelog" ? null : contractSec(s.contract);
  const vit = telePaused() ? el("div", { class: "now-sec paused" }, el("div", { class: "now-h" }, "Vitals"), pausedNote()) : vitals;
  const welcome = el("div", { class: "row", style: "justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap" },
    el("h1", { style: "margin:0" }, s.player_name || S.state.handle ? ["Welcome back, ", el("span", smA("handle"), s.player_name || S.state.handle)] : "Dashboard"),
    el("div", { class: "row", style: "gap:12px" }, S.state.org_name ? el("span", { class: "faint" }, S.state.org_name) : null, dashStylePick()));
  const party = partySec();
  return { s, se, k, d, hours, live, net, perHour, short, dur, banners: [releaseBanner() || updateBanner(), banner, checkinNote()],
    where, contract, wallet, ship, crime: telePaused() ? null : crimeSec(s), vitals: vit, quick, combat, session, txs, feed, welcome, party,
    gear: () => gearCard(S.state.gear) };
}

// Your in-game party, from Game.log ("New Member Joined" / "Member Left"):
// who's in it this session. Friends and org-mates show their Bastion status
// too. Only people who joined or left while the game was logging show up.
function partySec(always = false) {
  const list = S.state?.party || [];
  if (!list.length && !always) return null;
  const known = [...(LIVE.friends?.friends || []), ...(LIVE.crew || [])];
  const st = (n) => { const m = known.find((x) => String(x.name || "").toLowerCase() === n.toLowerCase()); return m ? statusOf(m) : null; };
  return el("div", { class: "now-sec party-sec" },
    el("div", { class: "now-h" }, el("span", {}, "Your party"), list.length ? [" · ", el("span", {}, String(list.length + 1))] : null),
    list.length ? el("div", { class: "party-list" }, list.map((m) => {
      const s = st(m.name);
      return el("div", { class: "party-m" }, el("i", { class: "soc-dot", style: `background:${s ? STATUS_TXT[s][1] : "var(--faint)"}` }),
        el("b", { "data-no-tr": "", ...smA("friend", "Party member") }, m.name),
        el("small", { class: "faint" }, s && s !== "off" ? STATUS_TXT[s][0] : "joined " + when(m.since)));
    })) : el("div", { class: "faint" }, "Not in a party. Party members show here as they join."));
}

PAGES.dashboard = () => {
  dashboardUpdateCheck();
  const style = dashStyle();
  if (style === "hud") return dashHud();
  if (style === "widgets") return dashWidgets();
  const p = dashParts();
  return el("div", {},
    ...p.banners,
    el("div", { class: "dash" },
      el("aside", { class: "dash-now" }, p.where, p.contract, p.wallet, p.ship, p.party, p.crime, p.vitals),
      el("div", { class: "dash-main" },
        p.welcome,
        p.quick,
        el("div", { class: "grid", style: "grid-template-columns:1fr 1fr" }, p.combat, p.session, p.txs, p.feed),
        p.gear())));
};

// Rename an item where it's shown: an input in place of its name. The new name
// is kept on this PC for that item everywhere (gear, inventory, the HUD), and
// export/import under Settings › Names & data shares it.
function renameItemInline(nameEl, item, after) {
  if (!item?.class || nameEl.querySelector("input")) return;
  const old = [...nameEl.childNodes];
  const input = el("input", { class: "inline", value: item.source === "guess" ? "" : item.name, placeholder: item.name, "aria-label": `New name for ${item.name}`, style: "width:100%" });
  const hint = el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));margin-top:3px" }, "Enter to save · Esc to cancel",
    item.source === "renamed" ? [" · ", el("a", { class: "link", onmousedown: (e) => { e.preventDefault(); save(null); } }, "reset to default")] : null);
  let done = false;
  const back = () => { if (done) return; done = true; nameEl.replaceChildren(...old); };
  async function save(name) {
    if (done) return;
    done = true;
    try { await call("rename_item", { class: item.class, name }); } catch (e) { toast(String(e), "error"); nameEl.replaceChildren(...old); return; }
    // Same item elsewhere on screen: same name.
    const fresh = name || null;
    const each = (x) => { if (x && x.class === item.class) { if (fresh) { x.name = fresh; x.source = "renamed"; } } };
    for (const p of S.inv?.inventories || []) (p.items || []).forEach(each);
    for (const g of S.state?.gear || []) (g.items || []).forEach(each);
    each(item);
    if (!fresh) { toast("Back to its default name. It shows after the next refresh.", "good"); reloadAll?.().catch?.(() => {}); }
    after?.();
  }
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") save(input.value.trim() || null); if (e.key === "Escape") back(); });
  input.addEventListener("blur", () => setTimeout(back, 150));
  input.addEventListener("click", (e) => e.stopPropagation());
  nameEl.replaceChildren(input, hint);
  setTimeout(() => input.focus(), 0);
}

const SLOT_ICON = { Helmet: "⛑", Headwear: "◓", Eyewear: "◉", Core: "▣", Arms: "◫", Legs: "▥", Backpack: "▤", Undersuit: "◍", Weapon: "⌖", Utility: "✚", Magazines: "▮" };

// Wiki pictures, fetched through the app (downloaded once, then from disk).
const PICS = new Map();
// Returns an address for <img src>: the saved file on disk (piimg://) in the
// app, or a data: address in the browser demo. null if there's no picture.
function picture(url) {
  if (!url) return Promise.resolve(null);
  let p = PICS.get(url);
  if (!p) {
    p = call("picture_file", { url }).catch(() => null).then((f) => {
      if (!f) { setTimeout(() => PICS.delete(url), 30000); return null; }
      return f.startsWith("data:") ? f : T.core.convertFileSrc(f, "piimg");
    });
    PICS.set(url, p);
  }
  return p;
}
// The wiki serves smaller copies of its pictures: ".../640px-Name.webp" -> ".../160px-Name.webp".
function smallPic(url, px) {
  if (!url || !url.includes("/thumb/")) return url;
  const [path, q] = url.split("?");
  const small = path.replace(/\/\d+px-([^/]+)$/, `/${px}px-$1`);
  return small === path ? url : small + (q ? "?" + q : "");
}
// A picture only if it's already saved on this PC (never downloads).
function savedPicture(url) {
  return call("picture_saved", { url }).catch(() => null).then((f) => (f ? (f.startsWith("data:") ? f : T.core.convertFileSrc(f, "piimg")) : null));
}
// Small copy first; the full picture if the small one isn't available. A copy
// already saved (small or full) shows straight away: only with neither saved
// does it download, so saved pictures never wait on the internet.
function thumbPicture(url, px) {
  const s = smallPic(url, px);
  if (s === url) return picture(url);
  const key = "thumb:" + s;
  let p = PICS.get(key);
  if (!p) {
    p = savedPicture(s).then((d) => d || savedPicture(url)).then((d) => d || picture(s).then((x) => x || picture(url)));
    p.then((d) => { if (!d) setTimeout(() => PICS.delete(key), 30000); });
    PICS.set(key, p);
  }
  return p;
}
// An <img> that fills in when the picture arrives; `fallback` shows meanwhile / if none.
function picEl(url, alt, cls, fallback) {
  const box = el("div", { class: "pic " + (cls || "") }, fallback || null);
  picture(url).then((d) => {
    if (d) setKids(box, el("img", { src: d, alt: alt || "", draggable: "false" }));
  });
  return box;
}

const BODY_SVG = `<svg viewBox="0 0 200 400" role="img" aria-label="No picture for this piece">
<path fill="rgba(76,141,246,.12)" stroke="#4c8df6" stroke-width="2.5" stroke-linejoin="round" d="M100 8C88 8 82 18 82 30C82 40 84 48 88 54C90 58 92 60 92 64L92 68C84 72 70 74 60 78C52 81 48 88 47 98C45 112 43 132 41 150C39 166 35 180 32 196C30 206 28 214 26 222C22 230 20 240 21 250C22 256 28 258 32 255C36 252 38 246 38 240L40 244C42 246 44 244 43 240C42 234 40 230 39 226C41 214 43 200 45 188C48 172 52 156 56 140C58 128 60 118 62 110C64 124 66 140 70 158C72 168 71 180 70 188C68 198 68 208 68 220C68 248 72 270 74 292C74 304 72 314 74 326C76 344 80 360 82 372C82 380 78 386 76 390C76 394 82 395 90 394L96 393C97 388 95 380 94 372C94 356 92 340 92 326C92 312 94 302 94 292C96 270 98 240 100 214C102 240 104 270 106 292C106 302 108 312 108 326C108 340 106 356 106 372C105 380 103 388 104 393L110 394C118 395 124 394 124 390C122 386 118 380 118 372C120 360 124 344 126 326C128 314 126 304 126 292C128 270 132 248 132 220C132 208 132 198 130 188C129 180 128 168 130 158C134 140 136 124 138 110C140 118 142 128 144 140C148 156 152 172 155 188C157 200 159 214 161 226C160 230 158 234 157 240C156 244 158 246 160 244L162 240C162 246 164 252 168 255C172 258 178 256 179 250C180 240 178 230 174 222C172 214 170 206 168 196C165 180 161 166 159 150C157 132 155 112 153 98C152 88 148 81 140 78C130 74 116 72 108 68L108 64C108 60 110 58 112 54C116 48 118 40 118 30C118 18 112 8 100 8Z"/></svg>`;
function bodyOutline() {
  const d = el("div", { class: "gear-body" });
  d.innerHTML = BODY_SVG; // fixed markup above, no outside text
  return d;
}

const GEAR_LEFT = ["Helmet", "Core", "Arms", "Legs"];
const GEAR_RIGHT = ["Headwear", "Eyewear", "Backpack", "Undersuit"];
const GEAR_BOTTOM = ["Weapon", "Utility", "Magazines"];

// "Full Morozov Gideon set" when helmet, core, arms and legs match.
function armorSet(bySlot) {
  const names = ["Helmet", "Core", "Arms", "Legs"].map((k) => bySlot[k]?.items[0]?.name).filter(Boolean);
  if (!names.length) return null;
  const words = names.map((n) => n.trim().split(/\s+/));
  const last = words[0][words[0].length - 1];
  const brand = words[0][0].split("-")[0];
  const same = words.every((w) => w[w.length - 1] === last && w[0].split("-")[0] === brand);
  if (names.length === 4 && same) return { good: true, text: `Full ${brand} ${last} set` };
  return { good: false, text: `${names.length} of 4 armor pieces` };
}

// Where your helmet is (from Game.log), next to Equipped gear.
function helmetBadge() {
  const h = S.helmet || S.state?.helmet;
  if (!h || !["head", "hip", "off"].includes(h.at)) return null;
  const [txt, cls] = { head: ["Helmet on", "green"], hip: ["Helmet on your hip", "amber"], off: ["No helmet", "amber"] }[h.at];
  return el("span", { class: "badge " + cls, title: h.name || "" }, txt);
}

function gearCard(gear) {
  gear = gear || [];
  if (!gear.length) {
    return el("div", { class: "card span3" },
      el("h2", {}, "Equipped gear"),
      el("div", { class: "gear-photo-wrap", style: "max-width:220px;margin:0 auto" }, bodyOutline()),
      el("div", { class: "sub", style: "margin:8px 0 0;text-align:center" }, "Shows up when your character loads in, after a respawn, or when you change gear."));
  }
  const bySlot = Object.fromEntries(gear.map((g) => [g.slot, g]));
  const withPic = (slot) => bySlot[slot]?.items.find((i) => i.image);
  // Which piece's picture is in the middle: your pick, else core, else any.
  let pick = S.ui.gearPick && bySlot[S.ui.gearPick] ? S.ui.gearPick : null;
  // Default: core armor's picture, else the undersuit's, else the body outline.
  if (!pick) pick = withPic("Core") ? "Core" : withPic("Undersuit") ? "Undersuit" : null;

  const photo = el("div", { class: "gear-photo-wrap" });
  const caption = el("div", { class: "gear-caption" });
  const tiles = {};
  const showPhoto = (slot) => {
    const it = slot ? bySlot[slot]?.items.find((i) => i.image) || bySlot[slot]?.items[0] : null;
    setKids(photo, it?.image ? picEl(it.image, it.name, "gear-photo", bodyOutline()) : bodyOutline());
    setKids(caption, it ? `${slot} · ${it.name}` : "No picture for your core or undersuit yet");
    Object.entries(tiles).forEach(([k, t]) => t.classList.toggle("on", k === slot));
  };
  const select = (slot) => { S.ui.gearPick = slot; showPhoto(slot); };

  const tile = (slot, side) => {
    const g = bySlot[slot];
    const t = el("div", {
      class: "gear-tile" + (side === "left" ? " right-text" : "") + (g ? "" : " empty"),
      onclick: () => { if (g) select(slot); },
      title: g ? "Click to show its picture" : "",
    },
      el("div", { class: "label" }, slot),
      g ? g.items.map(gearItem) : el("div", { class: "faint" }, "None"));
    tiles[slot] = t;
    return t;
  };

  const set = armorSet(bySlot);
  const anyPic = gear.some((g) => g.items.some((i) => i.image));
  const card = el("div", { class: "card span3" },
    el("div", { class: "row", style: "margin-bottom:12px" },
      el("h2", { class: "grow", style: "margin:0" }, "Equipped gear"),
      helmetBadge(),
      set ? el("span", { class: "badge " + (set.good ? "green" : "") }, set.text) : null,
      el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Click a piece to see it · double-click a name to rename it")),
    el("div", { class: "gear-doll" },
      el("div", { class: "gear-col" }, GEAR_LEFT.map((k) => tile(k, "left"))),
      el("div", { class: "gear-center" }, photo, caption),
      el("div", { class: "gear-col" }, GEAR_RIGHT.map((k) => tile(k, "right")))),
    GEAR_BOTTOM.some((k) => bySlot[k])
      ? el("div", { class: "gear-bottom" }, GEAR_BOTTOM.filter((k) => bySlot[k]).map((k) => tile(k, "bottom")))
      : null,
    anyPic ? el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1));text-align:right;margin-top:8px" }, "Pictures: Star Citizen Wiki (api.star-citizen.wiki)") : null);
  showPhoto(pick);
  return card;
}

function gearItem(item) {
  const hint = { renamed: "Your name", "built-in": "Name from the app's list", wiki: "Name from the Star Citizen Wiki", guess: "Best guess from the game's internal name" }[item.source] || "";
  const wrap = el("div", { class: "gear-item-row" });
  const show = () => setKids(wrap, 
    el("div", {
      class: "gear-item editable" + (item.source === "guess" ? " guess" : ""),
      title: `${hint}${item.manufacturer ? " · " + item.manufacturer : ""}\nGame name: ${item.class}\nDouble-click to rename`,
      ondblclick: (e) => { e.stopPropagation(); edit(); },
    }, (item.count > 1 ? `${item.count} × ` : "") + item.name),
    item.manufacturer ? el("div", { class: "gear-maker" }, item.manufacturer) : null);
  const edit = () => {
    const input = el("input", { class: "inline", value: item.source === "guess" ? "" : item.name, placeholder: item.name });
    const save = async (name) => {
      await call("rename_item", { class: item.class, name });
      if (name) { item.name = name; item.source = "renamed"; }
      show();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") save(input.value.trim() || null);
      if (e.key === "Escape") show();
    });
    input.addEventListener("blur", () => setTimeout(show, 150));
    setKids(wrap, input,
      el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));margin-top:3px" },
        "Enter to save · Esc to cancel",
        item.source === "renamed" ? [" · ", el("a", { class: "link", onmousedown: (e) => { e.preventDefault(); save(null); } }, "reset to default")] : null));
    setTimeout(() => input.focus(), 0);
  };
  show();
  return wrap;
}

function vitalsCard(s) {
  const v = s.vitals, env = s.environment;
  if (!v && !env) return null;
  const pct = (o) => (o && o.max ? Math.round((o.current / o.max) * 100) : null);
  const tone = (p) => (p == null ? "" : p < 25 ? "neg" : p < 50 ? "warn" : "pos");
  const item = (label, value, cls = "") => value == null || value === "" ? null :
    el("div", { class: "stat" }, el("span", { class: "label" }, label), el("span", { class: "value " + cls, style: "font-size:calc(20px * var(--ts, 1))" }, value));
  const num = (x, d = 0) => (typeof x === "number" ? x.toFixed(d) : null);
  const health = pct(v?.health), oxy = pct(v?.oxygen), hunger = pct(v?.hunger), thirst = pct(v?.thirst);
  return el("div", { class: "card span3" },
    el("h2", {}, "Vitals & environment"),
    el("div", { class: "row", style: "gap:34px" },
      item("Health", health != null ? health + "%" : null, tone(health)),
      item("Oxygen", oxy != null ? oxy + "%" : null, tone(oxy)),
      item("Hunger", hunger != null ? hunger + "%" : null, tone(hunger)),
      item("Thirst", thirst != null ? thirst + "%" : null, tone(thirst)),
      item("Heart rate", num(v?.heartRate) && num(v.heartRate) + " bpm"),
      item("Body temp", num(v?.bodyTemperature?.current, 1) && num(v.bodyTemperature.current, 1) + " °C"),
      item("Outside", num(env?.externalTemperature, 0) && num(env.externalTemperature, 0) + " °C"),
      item("Air", env?.breathableAtmosphere === true ? "Breathable" : env?.breathableAtmosphere === false ? "Not breathable" : null,
        env?.breathableAtmosphere === false ? "neg" : ""),
      item("Gravity", num(v?.gravity, 2) && num(v.gravity, 2) + " g")));
}

// ---------------------------------------------------------------------------
// Installs (LIVE, PTU, …): history pages show LIVE by default, with a switch
// to look up another install's history (read from its own files).
// ---------------------------------------------------------------------------
const histView = () => S.ui.histView || "LIVE";
function histData(kind) {
  const v = histView();
  if (v === (S.state?.channel || "LIVE")) return kind === "txs" ? S.txs : S.kills;
  const c = (S.histCache ||= {}), key = kind + ":" + v;
  if (!c[key]) {
    c[key] = [];
    call(kind === "txs" ? "get_transactions" : "get_kills", { channel: v }).then((d) => { c[key] = d || []; render(); }).catch(() => {});
  }
  return c[key];
}
function histSwitch() {
  const chans = S.state?.history_channels || ["LIVE"];
  if (chans.length < 2) return null;
  return seg(chans.map((c) => [c, c]), histView(), (v) => { S.ui.histView = v; render(); });
}
function histNote() {
  const v = histView(), cur = S.state?.channel || "LIVE";
  if (v === cur) return cur === "LIVE" ? null : el("div", { class: "banner" }, el("span", { class: "tag" }, cur), `You're playing ${cur}. This is ${cur}'s own history; your LIVE history is kept separately.`);
  return el("div", { class: "banner" }, el("span", { class: "tag" }, v), `Looking up your ${v} history. ${cur === "LIVE" ? "You're playing LIVE." : `You're playing ${cur}.`}`);
}

// A small line icon: paths and circles ([cx, cy, r]) on a 24×24 grid.
function lineIcon(paths, circles = [], size = 16) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  for (const d of paths) { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); svg.append(p); }
  for (const [cx, cy, r] of circles) { const c = document.createElementNS(NS, "circle"); c.setAttribute("cx", cx); c.setAttribute("cy", cy); c.setAttribute("r", r); svg.append(c); }
  return svg;
}
const pinIcon = () => lineIcon(["M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"], [[12, 10, 2.5]], 14);

// The Customize button (sliders icon), the same on every page that has one.
function customizeButton(open, toggle) {
  const svg = lineIcon(["M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"], [[16, 6, 2], [10, 12, 2], [18, 18, 2]]);
  return el("button", { class: "customize-btn" + (open ? " on" : ""), "aria-expanded": String(!!open), onclick: toggle }, svg, "Customize");
}

// Transactions page options, kept between starts (Customize).
const TX_OPTS_KEY = "bastion.txView";
const txOpts = () => Object.assign({ start: "timeline", total: true, chart: true, side: true, group: true, hideSmall: false }, store.get(TX_OPTS_KEY, {}));
const setTxOpt = (k, v) => { store.set(TX_OPTS_KEY, { ...txOpts(), [k]: v }); render(); };
const SMALL_TX = 500;

// Category cards. Money in that the game doesn't explain (mission payouts,
// trades, transfers) stays "Money in" until it's tagged.
const TX_CATS = [
  ["all", "All", ""],
  ["mission", "Missions", "pos"],
  ["in", "Other money in", "pos"],
  ["claim", "Claims", "purple"],
  ["contract", "Contracts", "amber"],
  ["services", "Ship services", "blue"],
  ["refinery", "Refinery", "amber"],
  ["shop", "Shops", "pos"],
  ["other", "Other spending", "dashed"],
  ["manual", "Added by you", "dashed"],
];
const txCat = (t) => t.kind && t.kind !== "" ? t.kind : t.delta > 0 ? "in" : "other";

// Balance across the shown range, from the balance after each transaction.
function txChart(list, nowBal) {
  const pts = list.filter((t) => t.kind !== "manual" && t.source !== "gamelog" && t.balance != null).map((t) => [new Date(t.at).getTime(), t.balance, txCat(t)]).sort((a, b) => a[0] - b[0]);
  if (nowBal != null && pts.length && Date.now() > pts[pts.length - 1][0]) pts.push([Date.now(), nowBal, null]);
  if (pts.length < 2) return el("div", { class: "faint", style: "padding:24px 0;text-align:center" }, "Not enough transactions in this range to draw your balance.");
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const X = (x) => (((x - x0) / Math.max(1, x1 - x0)) * 1000).toFixed(1);
  const Y = (y) => (140 - ((y - y0) / Math.max(1, y1 - y0)) * 120).toFixed(1);
  const NS = "http://www.w3.org/2000/svg", mk = (n, at) => { const e = document.createElementNS(NS, n); for (const k in at) e.setAttribute(k, at[k]); return e; };
  const svg = mk("svg", { viewBox: "0 0 1000 150", preserveAspectRatio: "none", class: "tx-chart", role: "img", "aria-label": `Your balance, from ${fmt(pts[0][1])} to ${fmt(pts[pts.length - 1][1])} aUEC` });
  for (const y of [20, 80, 140]) svg.append(mk("line", { x1: 0, x2: 1000, y1: y, y2: y, stroke: "var(--line-soft)", "stroke-width": 1, "vector-effect": "non-scaling-stroke" }));
  svg.append(mk("polyline", { points: pts.map((p) => X(p[0]) + "," + Y(p[1])).join(" "), fill: "none", stroke: "var(--accent)", "stroke-width": 2.5, "vector-effect": "non-scaling-stroke", "stroke-linejoin": "round" }));
  const dot = { in: "var(--green)", mission: "var(--green)", claim: "#d4b0ff" };
  // Dots only where they help: payouts and claims. Circles stretch with the
  // chart, so draw them in a second, unstretched layer.
  const wrap = el("div", { class: "tx-chart-wrap" }, svg);
  for (const p of pts) if (dot[p[2]]) wrap.append(el("i", { class: "tx-dot", style: `left:${X(p[0]) / 10}%;top:${(Y(p[1]) / 150) * 100}%;background:${dot[p[2]]}` }));
  const d = (x) => new Date(x).toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + hhmm(new Date(x).toISOString());
  return el("div", {}, wrap,
    el("div", { class: "row mono faint", style: "justify-content:space-between;font-size:calc(11.5px * var(--ts, 1));margin-top:4px" }, el("span", {}, d(x0)), el("span", {}, d(x1))),
    el("div", { class: "row", style: "gap:16px;font-size:calc(12.5px * var(--ts, 1));margin-top:8px", "aria-hidden": "true" },
      pts.some((p) => p[2] === "in" || p[2] === "mission") ? el("span", { class: "row", style: "gap:6px" }, el("i", { class: "tx-key", style: "background:var(--green)" }), "Money in") : null,
      pts.some((p) => p[2] === "claim") ? el("span", { class: "row", style: "gap:6px" }, el("i", { class: "tx-key", style: "background:#d4b0ff" }), "Insurance claim") : null));
}

// Timeline: transactions grouped into visits (same place, no more than 30
// minutes between charges), newest first.
function txVisits(list) {
  const visits = [];
  for (const t of list) {
    const v = visits[visits.length - 1], place = t.location || "";
    if (v && v.place === place && new Date(t.at) - new Date(v.items[v.items.length - 1].at) < 30 * 60e3) v.items.push(t);
    else visits.push({ place, items: [t] });
  }
  return visits.reverse();
}
function txTimeline(list, editable, o) {
  const visits = txVisits(list);
  if (!visits.length) return null;
  const open = (S.ui.txVisitOpen ||= {});
  return el("div", { class: "tx-timeline" }, visits.map((v, i) => {
    const first = v.items[0], last = v.items[v.items.length - 1], key = first.id;
    const isOpen = open[key] ?? (i === 0 && v.items.length > 1);
    const total = v.items.reduce((a, t) => a + t.delta, 0);
    const ships = [...new Set(v.items.map((t) => t.vehicle).filter(Boolean))].join(", ");
    const span = v.items.length === 1 ? "1 transaction" : `${hhmm(first.at)} – ${hhmm(last.at)} · ${v.items.length} transactions`;
    const byCat = {};
    for (const t of v.items) { const c = txCat(t); (byCat[c] ||= { n: 0, sum: 0 }); byCat[c].n++; byCat[c].sum += t.delta; }
    const chips = TX_CATS.filter(([k]) => byCat[k]).map(([k, label, c]) => el("span", { class: "tx-tag " + c }, `${byCat[k].n > 1 ? byCat[k].n + " " : ""}${label} ${signed(byCat[k].sum)}`));
    const place = (v.place || "").split(" › ").pop() || "Unknown place";
    return el("div", { class: "tx-visit" + (i === 0 ? " now" : "") },
      el("div", { class: "tx-visit-time mono" }, when(last.at)),
      el("div", { class: "tx-visit-rail", "aria-hidden": "true" }, el("i", {})),
      el("div", { class: "tx-visit-card" },
        el("button", { class: "tx-visit-head", "aria-expanded": String(!!isOpen), onclick: () => { open[key] = !isOpen; render(); } },
          el("div", {}, el("b", {}, place), el("span", { class: "faint" }, ` · ${span}${ships ? " · " + ships : ""}`)),
          el("span", { class: "mono " + cls(total), style: "font-weight:700" }, signed(total))),
        el("div", { class: "row", style: "gap:6px;margin-top:8px" }, chips),
        isOpen ? el("div", { class: "table-wrap", style: "max-height:none;margin-top:10px" },
          el("table", {}, el("tbody", {}, txRows(v.items, editable, o.group)))) : null));
  }));
}

PAGES.transactions = () => {
  if (window.SM?.hides("money")) return smPageHidden("Transactions", "Your aUEC and transactions are hidden while streamer mode is on.");
  const r = S.ui.txRange;
  const o = txOpts();
  const view = (S.ui.txView ||= o.start);
  const TXS = histData("txs"), mine = histView() === (S.state?.channel || "LIVE");
  // "This session" is the game session (started when you launched Star Citizen),
  // so closing and reopening Bastion doesn't hide what you earned in it.
  const sessionStart = S.state?.session?.started_at || S.launchedAt;
  const since = r === "session" ? new Date(sessionStart) : r === "day" ? new Date(Date.now() - 86400e3) : r === "week" ? new Date(Date.now() - 7 * 86400e3) : new Date(0);
  const kindF = S.ui.txKind || "all";
  const inRange = TXS.filter((t) => new Date(t.at) >= since).filter((t) => !o.hideSmall || Math.abs(t.delta) >= SMALL_TX);
  const list = inRange.filter((t) => view !== "categories" || kindF === "all" || txCat(t) === kindF);
  const income = list.filter((t) => t.delta > 0).reduce((a, t) => a + t.delta, 0);
  const spend = list.filter((t) => t.delta < 0).reduce((a, t) => a + t.delta, 0);
  const sumSince = (ms) => TXS.filter((t) => (t.kind !== "manual" || telePaused()) && Date.now() - new Date(t.at) < ms).reduce((a, t) => a + t.delta, 0);
  const bal = mine ? S.state?.snapshot?.uec_balance : [...TXS].reverse().find((t) => t.balance != null && t.kind !== "manual" && t.source !== "gamelog")?.balance;
  const rangeName = { session: "THIS SESSION", day: "LAST 24H", week: "LAST 7 DAYS", all: "ALL TIME" }[r] || "SHOWN";

  const exportCsv = () => {
    const rows = [["time", "change", "balance", "location", "ship", "kind", "note"], ...list.map((t) => [t.at, t.delta, t.kind === "manual" ? "" : t.balance, t.location, t.vehicle || "", (TX_KINDS[t.kind] || [""])[0], t.note])];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: "transactions.csv" });
    a.click();
  };
  const check = (k, label) => el("label", { class: "row", style: "gap:8px" }, el("input", { type: "checkbox", checked: !!o[k], onchange: (e) => setTxOpt(k, e.target.checked) }), label);
  const radio = (v, label) => el("label", { class: "row", style: "gap:8px" }, el("input", { type: "radio", name: "tx-start", checked: o.start === v, onchange: () => { S.ui.txView = v; setTxOpt("start", v); } }), label);

  const empty = el("div", { class: "empty" }, TXS.length
    ? [`No transactions ${r === "session" ? "this game session" : "in this range"}. ${TXS.length} older one${TXS.length === 1 ? " is" : "s are"} saved. `,
       r !== "all" ? el("button", { class: "small", onclick: () => { S.ui.txRange = "all"; render(); } }, "Show all") : null]
    : "No transactions yet. The game doesn't report what you bought, so add notes to keep track.");

  // ---- Categories view ----
  const categories = () => {
    const counts = {};
    for (const t of inRange) { const c = txCat(t); (counts[c] ||= { n: 0, sum: 0 }); counts[c].n++; counts[c].sum += t.delta; }
    const net = inRange.reduce((a, t) => a + t.delta, 0);
    const cards = TX_CATS.filter(([k]) => k === "all" || counts[k]).map(([k, label, c]) => {
      const n = k === "all" ? inRange.length : counts[k].n, sum = k === "all" ? net : counts[k].sum;
      return el("button", { class: "tx-cat" + (kindF === k ? " on" : ""), "aria-pressed": String(kindF === k), onclick: () => { S.ui.txKind = k; render(); } },
        el("span", { class: "row", style: "justify-content:space-between;width:100%;flex-wrap:nowrap;gap:8px" }, el("span", { class: "tx-tag " + c }, label), el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `${n} item${n === 1 ? "" : "s"}`)),
        el("span", { class: "mono tx-cat-sum " + (k === "all" ? "" : cls(sum)) }, (k === "all" ? "Net " : "") + signed(sum)));
    });
    return el("div", {},
      el("div", { class: "tx-cats" }, cards),
      o.chart ? el("div", { class: "card tx-chart-card" + (telePaused() ? " paused" : ""), style: "margin-bottom:16px" }, el("div", { class: "label", style: "margin-bottom:6px" }, "Balance · " + rangeName.toLowerCase()), telePaused() ? pausedNote() : txChart(list, mine && kindF === "all" ? bal : null)) : null,
      el("div", { class: "card flush" }, list.length
        ? el("div", { class: "table-wrap", style: "max-height:none" },
            el("table", {},
              el("thead", {}, el("tr", {}, el("th", {}, "Time"), el("th", { class: "num" }, "Change"), el("th", { class: "num" }, "Balance"), el("th", {}, "Location"), mine ? el("th", {}, "Ship") : null, el("th", {}, "Note"))),
              el("tbody", {}, txRows(list, mine, o.group)),
              el("tfoot", {}, el("tr", { class: "tx-foot" }, el("td", {}, "Total shown"), el("td", { class: "num " + cls(income + spend) }, signed(income + spend)), el("td", { colspan: mine ? 4 : 3, class: "faint" }, `${list.length} transaction${list.length === 1 ? "" : "s"}`)))))
        : kindF !== "all" ? el("div", { class: "empty" }, "None of this kind in this range.") : empty));
  };

  // ---- Timeline view ----
  const timeline = () => {
    const started = new Date(sessionStart).getTime(), mins = Math.max(1, (Date.now() - started) / 60e3);
    const sess = TXS.filter((t) => new Date(t.at).getTime() >= started && t.kind !== "manual");
    const sIn = sess.filter((t) => t.delta > 0).reduce((a, t) => a + t.delta, 0), sOut = sess.filter((t) => t.delta < 0).reduce((a, t) => a + t.delta, 0);
    const side = o.side ? el("aside", { class: "tx-side" },
      el("div", { class: "card" },
        el("div", { class: "label", style: "margin-bottom:10px" }, "This game session"),
        el("div", { class: "tx-kv" }, el("span", {}, "Played"), el("span", { class: "mono" }, fmtMins(Math.round(mins)))),
        el("div", { class: "tx-kv" }, el("span", {}, "Money in"), el("span", { class: "mono pos" }, "+" + fmt(sIn))),
        el("div", { class: "tx-kv" }, el("span", {}, "Spent"), el("span", { class: "mono neg" }, "−" + fmt(-sOut))),
        el("div", { class: "tx-kv", style: "border-top:1px solid var(--line);padding-top:10px;margin-top:4px;font-weight:600" }, el("span", {}, "Per hour"), el("span", { class: "mono " + cls(sIn + sOut) }, signed(((sIn + sOut) / mins) * 60)))),
      el("div", { class: "card" },
        el("div", { class: "label", style: "margin-bottom:10px" }, "Spent on (" + rangeName.toLowerCase() + ")"),
        TX_CATS.filter(([k]) => k !== "all" && k !== "in").map(([k, label, c]) => {
          const sum = list.filter((t) => txCat(t) === k && t.delta < 0).reduce((a, t) => a + t.delta, 0);
          return sum ? el("div", { class: "tx-kv" }, el("span", { class: "tx-tag " + c }, label), el("span", { class: "mono" }, signed(sum))) : null;
        }))) : null;
    return el("div", { class: "tx-tl-wrap" }, el("div", { class: "tx-tl-main" }, list.length ? txTimeline(list, mine, o) : el("div", { class: "card flush" }, empty)), side);
  };

  return el("div", {},
    histNote(),
    head("Transactions", "Every change in your aUEC balance, with where you were",
      histSwitch(),
      seg([["timeline", "Timeline"], ["categories", "Categories"]], view, (v) => { S.ui.txView = v; render(); }),
      seg([["session", "This session"], ["day", "24h"], ["week", "7 days"], ["all", "All"]], r, (v) => { S.ui.txRange = v; render(); }),
      customizeButton(S.ui.txCustom, () => { S.ui.txCustom = !S.ui.txCustom; render(); }),
      el("button", { onclick: exportCsv, disabled: !list.length }, "Export CSV"),
      mine ? el("button", { class: "ghost", onclick: async () => { if (confirm(`Delete all ${S.state?.channel || "LIVE"} transaction history?`)) { await call("clear_transactions"); S.txs = []; render(); } } }, "Clear") : null,
      mine ? el("button", { class: "primary", onclick: () => { S.ui.txAdding = true; render(); } }, "+ Add entry") : null),
    S.ui.txCustom ? el("div", { class: "card tx-custom" },
      el("div", {}, el("div", { class: "label" }, "Open on"), radio("timeline", "Timeline"), radio("categories", "Categories")),
      el("div", {}, el("div", { class: "label" }, "Show"), check("total", "Current total"), check("chart", "Balance chart (Categories)"), check("side", "Session panel (Timeline)")),
      el("div", {}, el("div", { class: "label" }, "Rows"), check("group", "Group ship-service charges at one stop"), check("hideSmall", `Hide charges under ${fmt(SMALL_TX)} aUEC`))) : null,
    telePaused() && mine ? el("div", { class: "banner warn" }, "Telemetry is paused, so Bastion can't see your balance. Shop purchases and sales come from Game.log, finished missions come in for you to add the amount, and \"+ Add entry\" covers anything else.") : null,
    mine && S.ui.txAdding ? txAddForm((t) => { S.ui.txAdding = false; if (t) { if (!S.txs.some((x) => x.id === t.id)) S.txs = [...S.txs, t].sort((a, b) => (a.at < b.at ? -1 : 1)); toast("Added", "good"); } render(); }) : null,
    o.total ? el("div", { class: "card tx-total" },
      telePaused() && mine ? el("div", { class: "paused" }, el("div", { class: "label" }, "Current total"), pausedNote()) : el("div", {}, el("div", { class: "label" }, "Current total"), el("div", { class: "tx-total-big mono" }, fmt(bal), el("span", { class: "unit" }, "aUEC"))),
      el("div", { class: "tx-total-side" },
        el("div", {}, el("div", { class: "label" }, "Last 24h"), el("div", { class: "mono " + cls(sumSince(86400e3)) }, signed(sumSince(86400e3)))),
        el("div", {}, el("div", { class: "label" }, "Last 7 days"), el("div", { class: "mono " + cls(sumSince(7 * 86400e3)) }, signed(sumSince(7 * 86400e3)))),
        el("div", {}, el("div", { class: "label" }, view === "categories" && kindF !== "all" ? "Shown" : rangeName.toLowerCase() + (telePaused() ? " (logged)" : "")), el("div", { class: "mono " + cls(income + spend) }, signed(income + spend))))) : null,
    view === "categories" ? categories() : timeline());
};

// Kill Feed options, kept between starts (Customize).
const KF_OPTS_KEY = "bastion.killView";
const kfOpts = () => Object.assign({ start: "feed", stats: true, side: true, detail: true, guessed: true, other: false, note: true }, store.get(KF_OPTS_KEY, {}));
const setKfOpt = (k, v) => { store.set(KF_OPTS_KEY, { ...kfOpts(), [k]: v }); render(); };
const KF_KIND = {
  kill: ["Kill", "pos"], death: ["Death", "neg"], backspace: ["Backspace", "amber"], suicide: ["Backspace", "amber"],
  revived: ["Revived", "blue"], ship_kill: ["Ship kill", "blue"], ship_lost: ["Ship lost", "neg"], other: ["Other", "dashed"],
};
const kfTag = (k) => { const m = KF_KIND[k.kind] || KF_KIND.other; return el("span", { class: "tx-tag " + m[1] }, m[0] + (k.guessed ? "?" : "")); };
// How a death happened, for the "How you died" panel.
const kfCause = (k) => isBackspace(k) ? "Backspaces" : k.kind === "ship_lost" ? "Ship destroyed"
  : !k.killer || k.killer === "Unknown" ? "Unknown" : /SecurityNetwork|^AIModule/i.test(k.killer) || k.killer_npc ? "NPCs and defences" : "Players";
// The other player in an entry, if there is one (never you, never an NPC).
const kfPlayer = (k) => {
  const meName = (S.state?.handle || "").toLowerCase();
  const n = isDeath(k) || k.kind === "ship_lost" ? (k.killer_npc ? null : k.killer) : k.kind === "kill" ? (k.victim_npc ? null : k.victim) : null;
  return n && n !== "Unknown" && k.killer !== k.victim && !/SecurityNetwork|^AIModule/i.test(n) && n.toLowerCase() !== meName ? n : null;
};

// Fights: events no more than 3 minutes apart, newest first.
function kfFights(list) {
  const out = [];
  for (const k of list.slice().sort((a, b) => (a.at < b.at ? -1 : 1))) {
    const f = out[out.length - 1];
    if (f && new Date(k.at) - new Date(f.items[f.items.length - 1].at) <= 3 * 60e3) f.items.push(k);
    else out.push({ items: [k] });
  }
  return out.reverse().map((f) => {
    const lost = f.items.some((k) => isDeath(k) || k.kind === "ship_lost");
    const won = f.items.some((k) => k.kind === "kill" || k.kind === "ship_kill");
    return { ...f, outcome: lost ? ["Lost", "neg"] : won ? ["Won", "pos"] : ["Survived", "blue"] };
  });
}

function kfDetail(k, all, mine) {
  if (!k) return el("div", { class: "card kf-detail" }, el("div", { class: "empty", style: "padding:30px 0" }, "Pick an entry to see everything Bastion knows about it."));
  const facts = [
    ["Weapon", k.weapon], ["Damage", k.damage_type], [k.kind === "ship_lost" || k.kind === "ship_kill" ? "What happened" : "Where", k.zone],
    ["Killer", k.kind === "death" || k.kind === "ship_lost" ? (k.killer && k.killer !== "Unknown" ? killerName(k) : "Not in the log") : null],
    ["Victim", k.kind === "kill" || k.kind === "ship_kill" ? (k.victim_npc ? "NPC" : k.victim) : null],
    ["Found by", k.source === "telemetry" ? (k.guessed ? "Telemetry (a guess from your health)" : "Telemetry") : "Game.log"],
  ].filter(([, v]) => v);
  const canToggle = mine && k.source === "telemetry" && (isDeath(k) || isBackspace(k));
  const p = kfPlayer(k);
  const vs = p ? { theyKilled: all.filter((x) => isDeath(x) && x.killer === p).length, youKilled: all.filter((x) => x.kind === "kill" && x.victim === p).length,
    last: all.filter((x) => x.killer === p || x.victim === p).sort(byNewest)[0] } : null;
  const head = el("div", { class: "kf-detail-h" }, isBackspace(k) ? "You backspaced" : k.kind === "revived" ? `${k.victim} was downed, then revived`
    : k.kind === "ship_lost" ? `${k.weapon || "Your ship"} was ${(k.zone || "destroyed").toLowerCase()}` : k.kind === "ship_kill" ? `${k.killer} ${(k.zone || "destroyed").toLowerCase()} a ${k.victim || "ship"}`
    : isDeath(k) ? (kfPlayer(k) || (k.killer && k.killer !== "Unknown") ? `${killerName(k)} killed you` : "You died") : k.kind === "kill" ? `You killed ${k.victim_npc ? "an NPC" : k.victim}` : `${k.killer} ▸ ${k.victim}`);
  return el("div", { class: "card kf-detail" },
    el("div", { class: "row", style: "justify-content:space-between;align-items:flex-start" },
      el("div", {}, kfTag(k), head, el("div", { class: "faint" }, new Date(k.at).toLocaleString())),
      canToggle ? el("button", { class: "small", onclick: async () => { const r = await call("set_kill_kind", { id: k.id, kind: isBackspace(k) ? "death" : "backspace" }); Object.assign(k, r); render(); } }, isBackspace(k) ? "Was a death" : "Was a backspace") : null),
    el("div", { class: "kf-facts" }, facts.map(([a, b]) => el("div", {}, el("div", { class: "label" }, a), el("div", {}, b)))),
    vs ? el("div", { class: "kf-vs" }, el("div", { class: "label" }, "You and " + p),
      el("div", { class: "row", style: "gap:28px" },
        el("div", {}, el("div", { class: "mono pos big2" }, vs.youKilled), el("div", { class: "faint" }, "you killed them")),
        el("div", {}, el("div", { class: "mono neg big2" }, vs.theyKilled), el("div", { class: "faint" }, "they killed you")),
        vs.last ? el("div", {}, el("div", { class: "mono big2" }, when(vs.last.at)), el("div", { class: "faint" }, "last met")) : null)) : null);
}

PAGES.kills = () => {
  const o = kfOpts();
  const view = (S.ui.kfView ||= o.start);
  const f = S.ui.killFilter;
  const KILLS = histData("kills"), mine = histView() === (S.state?.channel || "LIVE");
  const shown = KILLS.filter((k) => (o.guessed || !k.guessed) && (o.other || k.kind !== "other"));
  const list = shown.filter((k) =>
    f === "kills" ? k.kind === "kill" || k.kind === "ship_kill" :
    f === "deaths" ? isDeath(k) || isBackspace(k) || k.kind === "revived" :
    f === "ships" ? isShip(k) :
    f === "players" ? !!kfPlayer(k) :
    true).sort(byNewest);
  const kills = KILLS.filter((k) => k.kind === "kill"), deaths = KILLS.filter(isDeath), backspaces = KILLS.filter(isBackspace);
  const shipKills = KILLS.filter((k) => k.kind === "ship_kill").length, lost = KILLS.filter((k) => k.kind === "ship_lost").length, revived = KILLS.filter((k) => k.kind === "revived").length;
  const withBs = kdIncludesBackspace(), denom = deaths.length + (withBs ? backspaces.length : 0);
  const sel = S.ui.kfSel && list.find((k) => k.id === S.ui.kfSel);
  const pick = (k) => { S.ui.kfSel = S.ui.kfSel === k.id ? null : k.id; render(); };
  const check = (k, label) => el("label", { class: "row", style: "gap:8px" }, el("input", { type: "checkbox", checked: !!o[k], onchange: (e) => setKfOpt(k, e.target.checked) }), label);
  const radio = (v, label) => el("label", { class: "row", style: "gap:8px" }, el("input", { type: "radio", name: "kf-start", checked: o.start === v, onchange: () => { S.ui.kfView = v; setKfOpt("start", v); } }), label);
  const row = (k) => { const it = killItem(k); if (o.detail) { it.classList.add("kf-pick"); if (sel === k) it.classList.add("on"); it.tabIndex = 0; it.setAttribute("role", "button"); it.setAttribute("aria-pressed", String(sel === k)); it.onclick = (e) => { if (!e.target.closest("button")) pick(k); }; it.onkeydown = (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === it) { e.preventDefault(); pick(k); } }; } return it; };

  // ---- Side panel ----
  const causes = {};
  for (const k of KILLS) if (isDeath(k) || isBackspace(k) || k.kind === "ship_lost") causes[kfCause(k)] = (causes[kfCause(k)] || 0) + 1;
  const players = {};
  for (const k of KILLS) {
    const p = kfPlayer(k);
    if (!p) continue;
    const r = (players[p] ||= { you: 0, them: 0, last: k.at });
    if (isDeath(k)) r.them++; if (k.kind === "kill") r.you++; if (k.at > r.last) r.last = k.at;
  }
  const weapons = {};
  for (const k of KILLS) if ((isDeath(k) || k.kind === "ship_lost") && k.weapon && k.kind !== "ship_lost") weapons[k.weapon] = (weapons[k.weapon] || 0) + 1;
  const topW = Object.entries(weapons).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const side = o.side ? el("aside", { class: "tx-side" },
    el("div", { class: "card" }, el("div", { class: "label", style: "margin-bottom:8px" }, "How you died"),
      Object.keys(causes).length ? ["Players", "NPCs and defences", "Ship destroyed", "Unknown", "Backspaces"].filter((c) => causes[c]).map((c) => el("div", { class: "tx-kv" + (c === "Backspaces" ? " warn" : "") }, el("span", {}, c), el("span", { class: "mono" }, causes[c])))
        : el("div", { class: "faint" }, "No deaths yet.")),
    Object.keys(players).length ? el("div", { class: "card" }, el("div", { class: "label", style: "margin-bottom:8px" }, "Players you've met"),
      Object.entries(players).sort((a, b) => (a[1].last < b[1].last ? 1 : -1)).slice(0, 6).map(([n, r]) => el("div", { class: "tx-kv" },
        el("div", {}, el("div", { style: "font-weight:600" }, n), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Last met " + when(r.last))),
        el("span", { class: "mono" }, el("span", { class: "pos" }, r.you), " – ", el("span", { class: "neg" }, r.them)))),
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:6px" }, "Your kills – their kills on you")) : null,
    topW.length ? el("div", { class: "card" }, el("div", { class: "label", style: "margin-bottom:8px" }, "Weapons that killed you"),
      topW.map(([w, n]) => el("div", {}, el("div", { class: "tx-kv" }, el("span", {}, w), el("span", { class: "mono" }, n)),
        el("div", { class: "kf-bar" }, el("i", { style: `width:${(n / topW[0][1]) * 100}%` }))))) : null) : null;

  // ---- Feed / Fights ----
  const empty = el("div", { class: "card flush" }, el("div", { class: "empty" }, KILLS.length ? "Nothing matches this filter." : "Nothing here yet."));
  const feed = () => list.length ? el("div", { class: "card flush" }, el("div", { class: "feed" }, list.map(row))) : empty;
  const fights = () => {
    if (!list.length) return empty;
    const open = (S.ui.kfOpen ||= {});
    return el("div", {}, kfFights(list).map((g, i) => {
      const a = g.items[0], z = g.items[g.items.length - 1], key = a.id, isOpen = open[key] ?? i === 0;
      const mins = Math.round((new Date(z.at) - new Date(a.at)) / 60e3);
      const count = (fn) => g.items.filter(fn).length;
      const score = [[count((k) => k.kind === "kill"), "kill", "kills"], [count((k) => k.kind === "ship_kill"), "ship destroyed", "ships destroyed"], [count(isDeath), "death", "deaths"], [count((k) => k.kind === "ship_lost"), "ship lost", "ships lost"], [count(isBackspace), "backspace", "backspaces"], [count((k) => k.kind === "revived"), "revive", "revives"]]
        .filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(" · ");
      return el("div", { class: "card kf-fight" + (i === 0 ? " now" : "") },
        el("button", { class: "tx-visit-head", "aria-expanded": String(!!isOpen), onclick: () => { open[key] = !isOpen; render(); } },
          el("div", { class: "row", style: "gap:10px" }, el("span", { class: "tx-tag " + g.outcome[1] }, g.outcome[0]), el("b", {}, when(a.at)), el("span", { class: "faint" }, g.items.length === 1 ? "one event" : mins < 1 ? "under a minute" : `${mins} min`)),
          el("span", { class: "mono", style: "font-size:calc(13px * var(--ts, 1))" }, score)),
        el("div", { class: "kf-track", "aria-hidden": "true" }, g.items.map((k, j) => el("i", { class: (KF_KIND[k.kind] || KF_KIND.other)[1], style: `left:${g.items.length === 1 ? 50 : (j / (g.items.length - 1)) * 100}%` }))),
        isOpen ? el("div", { class: "feed", style: "margin:8px -16px -12px" }, g.items.slice().sort(byNewest).map(row)) : null);
    }));
  };
  const main = view === "fights" ? fights() : feed();

  return el("div", {},
    histNote(),
    head("Kill Feed", "Deaths, backspaces, revives and ships",
      histSwitch(),
      seg([["feed", "Feed"], ["fights", "Fights"]], view, (v) => { S.ui.kfView = v; render(); }),
      seg([["all", "All"], ["deaths", "My deaths"], ["ships", "Ships"], ["kills", "My kills"], ["players", "Players"]], f, (v) => { S.ui.killFilter = v; render(); }),
      customizeButton(S.ui.kfCustom, () => { S.ui.kfCustom = !S.ui.kfCustom; render(); }),
      mine ? el("button", { class: "ghost", title: "Find deaths, revives and ship losses in the logs the game saved from earlier sessions", onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true; b.textContent = "Scanning…";
        try { const r = await call("scan_death_logs"); toast(r.added ? `Found ${r.added} new in ${r.logs} logs.` : `Nothing new in ${r.logs} logs.`, "good"); }
        catch (x) { toast(String(x), "error"); }
        finally { b.disabled = false; b.textContent = "Scan old logs"; }
      } }, "Scan old logs") : null,
      mine ? el("button", { class: "ghost", onclick: async () => { if (confirm(`Delete ${S.state?.channel || "LIVE"} kill history?`)) { await call("clear_kills"); S.kills = []; render(); } } }, "Clear") : null),
    S.ui.kfCustom ? el("div", { class: "card tx-custom" },
      el("div", {}, el("div", { class: "label" }, "Open on"), radio("feed", "Feed"), radio("fights", "Fights")),
      el("div", {}, el("div", { class: "label" }, "Show"), check("stats", "Stats"), check("side", "Side panel"), check("detail", "Details when you click an entry"), check("note", "Note about what the game logs")),
      el("div", {}, el("div", { class: "label" }, "Entries"), check("guessed", "Guessed deaths and backspaces (from telemetry)"), check("other", "Other people's deaths the log mentions"),
        el("label", { class: "row", style: "gap:8px" }, el("input", { type: "checkbox", checked: withBs, onchange: (e) => { store.set("pi.kdBackspace", e.target.checked); render(); } }), "Count backspaces as deaths"))) : null,
    o.stats ? el("div", { class: "kf-stats" },
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Deaths"), el("span", { class: "value neg" }, deaths.length), el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `${revived} revive${revived === 1 ? "" : "s"}`)),
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Backspaces"), el("span", { class: "value warn" }, backspaces.length), el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, withBs ? "counted as deaths" : "not counted as deaths")),
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Ships destroyed"), el("span", { class: "value pos" }, shipKills)),
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Ships lost"), el("span", { class: "value neg" }, lost)),
      kills.length ? el("div", { class: "card stat" }, el("span", { class: "label" }, "K/D"), el("span", { class: "value" }, denom ? (kills.length / denom).toFixed(2) : "∞"), el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `${kills.length} kills`)) : null) : null,
    o.note ? el("div", { class: "banner" },
      "Since patch 4.4 the game doesn't log who killed whom, so kills of people and NPCs can't be counted, and on-foot deaths have no killer. Bastion still finds your deaths, ships you lose and destroy (with who did it), and revives. Deaths seen only by telemetry are guesses (marked ?): open one to fix it. You can hide this note in Customize.") : null,
    el("div", { class: "tx-tl-wrap" },
      el("div", { class: "tx-tl-main" }, main),
      o.detail || side ? el("div", { class: "tx-side kf-right" }, o.detail ? kfDetail(sel, KILLS, mine) : null, side) : null));
};

PAGES.inventory = () => {
  const wrap = el("div", { class: "inv-page" }, S.inv ? inventoryView(S.inv) : head("Inventory", "Loading…"));
  call("get_inventory").then((inv) => { S.inv = inv; if (wrap.isConnected) wrap.replaceWith(inventoryView(inv)); else setKids(wrap, inventoryView(inv)); });
  return wrap;
};

// ---------------------------------------------------------------------------
// Inventory: places down the left (All items, on you, storage, lost on
// death), one table of items on the right for whatever is picked.
// ---------------------------------------------------------------------------
const INV_TYPES = [["weapons", "Weapons"], ["armor", "Armor"], ["tools", "Tools & medical"], ["ammo", "Ammo"], ["consumables", "Consumables"], ["other", "Other"]];
const INV_TYPE_NAME = Object.fromEntries(INV_TYPES);
const INV_ICON = {
  weapons: '<path d="M3 7h16l2 2v2H9l-1.5 7H4l1.3-7H3z"/>',
  armor: '<path d="M12 3C7.5 3 5 6.5 5 11v4l3.5 2v-4h7v4l3.5-2v-4c0-4.5-2.5-8-7-8z"/>',
  tools: '<path d="M20 6.5a4.5 4.5 0 01-6 4.2l-7.3 7.3a2 2 0 01-2.8-2.8l7.3-7.3A4.5 4.5 0 0117.5 2l-2.8 2.8.5 2.5 2.5.5z"/>',
  ammo: '<path d="M5 9c0-2.5.8-4.5 2-6 1.2 1.5 2 3.5 2 6v11H5zM10 9c0-2.5.8-4.5 2-6 1.2 1.5 2 3.5 2 6v11h-4zM15 9c0-2.5.8-4.5 2-6 1.2 1.5 2 3.5 2 6v11h-4z"/>',
  consumables: '<rect x="8" y="3" width="8" height="18" rx="3"/><path d="M8 10h8"/>',
  other: '<circle cx="12" cy="12" r="8"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/>',
  all: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0113 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  bag: '<path d="M6 8h12l-1 12H7z"/><path d="M9 8V6a3 3 0 016 0v2"/>',
  body: '<circle cx="12" cy="5" r="2.5"/><path d="M8 21l1-8-3-1 1-4h10l1 4-3 1 1 8"/>',
  lost: '<path d="M12 3a8 8 0 00-8 8c0 2.6 1.3 4.6 3 5.8V20h10v-3.2c1.7-1.2 3-3.2 3-5.8a8 8 0 00-8-8z"/><circle cx="9" cy="11.5" r="1.4"/><circle cx="15" cy="11.5" r="1.4"/>',
  sort: '<path d="M8 5v14M5 16l3 3 3-3M16 19V5M13 8l3-3 3 3"/>',
};
const invSvg = (path, size = 17, sw = 1.8) => {
  const s = el("span", { class: "inv-ic", "aria-hidden": "true" });
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  return s;
};
const invIcon = (k, size = 17) => invSvg(INV_ICON[k] || INV_ICON.other, size);
function invThumb(it) {
  const fb = el("span", { class: "inv-thumb-fb" }, invIcon(it.type || "other", 16));
  return it.image ? picEl(it.image, it.name, "inv-thumb", fb) : el("div", { class: "pic inv-thumb" }, fb);
}

// Everything you have, by item, across the places Bastion knows.
function invPlaces(inv) {
  const places = inv.inventories.map((i) => ({ ...i }));
  // What you're wearing, from the gear card: searchable, but read-only.
  const worn = (S.state?.gear || []).flatMap((g) => g.items.map((x) => ({ class: x.class, name: x.name, manufacturer: x.manufacturer, source: x.source, count: x.count || 1, type: g.slot === "Weapon" ? "weapons" : g.slot === "Magazines" ? "ammo" : g.slot === "Utility" ? "tools" : "armor", image: x.image, last: null, worn: true })));
  if (worn.length) places.push({ key: "wearing", kind: "wearing", title: "Wearing", subtitle: "Equipped right now", items: worn, tracked: worn.reduce((a, x) => a + x.count, 0), game_count: null });
  return places;
}

function inventoryView(inv) {
  const places = invPlaces(inv);
  const byKey = Object.fromEntries(places.map((p) => [p.key, p]));
  if (S.ui.invPlace && !byKey[S.ui.invPlace]) S.ui.invPlace = null;
  const pick = S.ui.invPlace ? byKey[S.ui.invPlace] : null;
  const q = (S.ui.invSearch || "").trim().toLowerCase();
  const type = S.ui.invType || "";
  const sort = S.ui.invSort || { by: "name", dir: 1 };
  const short = (p) => (p.kind === "lost" ? "Lost on death" : p.title);
  const redraw = (keepFocus) => {
    const pos = keepFocus ? document.activeElement?.selectionStart : null;
    $("#main").replaceChildren(inventoryView(S.inv));
    if (keepFocus) { const s2 = $(".inv-search input"); s2?.focus(); if (pos != null) s2?.setSelectionRange(pos, pos); }
  };

  // ---- sidebar ----
  const total = places.filter((p) => p.kind !== "lost").reduce((a, p) => a + p.tracked, 0);
  const cover = (p) => {
    if (p.kind !== "location") return null;
    if (p.game_count == null) return el("span", { class: "inv-cover none" }, `${p.tracked} seen · total not known yet`);
    const pct = Math.min(100, Math.round((p.tracked * 100) / Math.max(1, p.game_count)));
    return el("span", { class: "inv-cover", title: `The game says ${p.game_count} items are here. Bastion has seen ${p.tracked} of them.` },
      el("i", {}, el("b", { style: `width:${pct}%`, class: pct >= 100 ? "full" : "" })), el("small", {}, `${Math.min(p.tracked, p.game_count)}/${p.game_count}`));
  };
  const placeLink = (p, icon, count) => el("button", { class: "inv-place" + ((p ? p.key : null) === (pick ? pick.key : null) ? " on" : "") + (p?.kind === "lost" ? " lost" : ""),
    "aria-current": String((p ? p.key : null) === (pick ? pick.key : null)),
    onclick: () => { S.ui.invPlace = p ? p.key : null; redraw(); } },
    invIcon(icon),
    el("span", { class: "grow" },
      el("b", {}, p ? (p.kind === "lost" ? "Died " + when(p.updated_at) : (p.home ? "★ " : "") + short(p)) : "All items"),
      el("small", {}, p ? (p.kind === "lost" ? p.subtitle || "Where isn't known" : p.subtitle) : "Everywhere Bastion has seen"),
      p ? cover(p) : null),
    count != null ? el("span", { class: "inv-n" }, count) : null);
  const group = (title, list, icon, cls) => list.length ? [el("h3", { class: "inv-side-h" + (cls ? " " + cls : "") }, title), ...list.map((p) => placeLink(p, icon, p.kind === "location" ? null : p.tracked))] : [];
  const onYou = places.filter((p) => p.kind === "wearing" || p.kind === "container");
  const storage = places.filter((p) => p.kind === "location").sort((a, b) => (b.home - a.home) || a.title.localeCompare(b.title));
  const lost = places.filter((p) => p.kind === "lost").sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const side = el("aside", { class: "inv-side", "aria-label": "Places" },
    placeLink(null, "all", total),
    ...group("On you", onYou, "bag"),
    ...group("Storage", storage, "pin"),
    ...group("Lost on death", lost, "lost", "red"),
    !storage.length && !onYou.length ? el("div", { class: "inv-side-empty" }, "Store, move or equip something in-game and its place shows up here.") : null);

  // ---- rows: one per item (All items) or per item in the picked place ----
  let rows;
  if (pick) {
    rows = pick.items.map((it) => {
      const also = places.filter((p) => p !== pick && p.kind !== "lost").flatMap((p) => p.items.filter((x) => (it.class ? x.class === it.class : x.name === it.name)).map((x) => ({ place: p, count: x.count })));
      return { it, count: it.count, also, last: it.last };
    });
  } else {
    const m = new Map();
    places.filter((p) => p.kind !== "lost").forEach((p) => p.items.forEach((it) => {
      const k = it.class || "name:" + it.name;
      const r = m.get(k) || { it, where: [], count: 0, last: null };
      r.where.push({ place: p, count: it.count });
      r.count += it.count;
      if (it.last && (!r.last || it.last > r.last)) r.last = it.last;
      m.set(k, r);
    }));
    rows = [...m.values()];
  }
  const matchQ = (r) => !q || (r.it.name + " " + (r.it.manufacturer || "") + " " + (r.it.class || "") + " " + (INV_TYPE_NAME[r.it.type] || "")).toLowerCase().includes(q);
  const searched = rows.filter(matchQ);
  const counts = {};
  searched.forEach((r) => { counts[r.it.type || "other"] = (counts[r.it.type || "other"] || 0) + 1; });
  const list = searched.filter((r) => !type || (r.it.type || "other") === type);
  const cmp = { name: (a, b) => a.it.name.localeCompare(b.it.name), type: (a, b) => (INV_TYPE_NAME[a.it.type] || "").localeCompare(INV_TYPE_NAME[b.it.type] || "") || a.it.name.localeCompare(b.it.name),
    count: (a, b) => a.count - b.count, last: (a, b) => String(a.last || "").localeCompare(String(b.last || "")) };
  list.sort((a, b) => sort.dir * cmp[sort.by](a, b));

  const chip = (p, n) => el("button", { class: "inv-chip" + (p.home ? " home" : p.kind === "container" || p.kind === "wearing" ? " you" : ""), title: p.subtitle || "",
    onclick: () => { S.ui.invPlace = p.key; redraw(); } }, (p.home ? "★ " : "") + short(p) + " ×" + n);
  const th = (label, by, cls) => el("th", { class: cls || "", scope: "col", "aria-sort": sort.by === by ? (sort.dir > 0 ? "ascending" : "descending") : "none" },
    by ? el("button", { class: "inv-sort" + (sort.by === by ? " on" : ""), onclick: () => { S.ui.invSort = { by, dir: sort.by === by ? -sort.dir : by === "last" || by === "count" ? -1 : 1 }; redraw(); } },
      label, sort.by === by ? (sort.dir > 0 ? " ↑" : " ↓") : "") : label);
  const canEdit = pick && (pick.kind === "location" || pick.kind === "container" || pick.kind === "lost");
  const minus = (r) => canEdit && !r.it.worn ? el("button", { class: "small ghost x", title: "Remove one", "aria-label": "Remove one " + r.it.name, onclick: async () => {
    if (r.it.manual) await call("inventory_manual", { key: pick.key, name: r.it.name, delta: -1 });
    else await call("inventory_remove", { key: pick.key, class: r.it.class });
    go("inventory");
  } }, "−") : null;
  const itemCell = (it) => el("td", {}, el("div", { class: "inv-item" }, invThumb(it),
    el("div", { class: "grow", style: "min-width:0" },
      el("div", { class: "inv-name" + (it.source === "guess" ? " guess-name" : ""), ...(it.class ? { title: `Game name: ${it.class}\nDouble-click to rename`, ondblclick: (e) => renameItemInline(e.currentTarget, it, () => redraw()) } : {}) }, it.name,
        it.bought ? el("span", { class: "badge blue tiny", title: "Added from a purchase here. It may have gone straight into your hands; moving or equipping it confirms it." }, "bought here") : null),
      el("div", { class: "faint inv-maker" }, it.manual ? "Added by you" : it.manufacturer || ""))));
  const table = list.length ? el("div", { class: "card flush inv-table" }, el("table", {},
    el("thead", {}, el("tr", {}, th("Item", "name"), th("Type", "type"),
      ...(pick ? [th("Here", "count", "num"), th("Also at")] : [th("Where"), th("Total", "count", "num")]),
      th("Last moved", "last"), el("th", { "aria-label": "Actions" }))),
    el("tbody", {}, list.map((r) => el("tr", {},
      itemCell(r.it),
      el("td", { class: "muted" }, INV_TYPE_NAME[r.it.type] || "Other"),
      ...(pick
        ? [el("td", { class: "num inv-count" }, "×" + r.count), el("td", {}, r.also.length ? el("div", { class: "inv-chips" }, r.also.map((a) => chip(a.place, a.count))) : el("span", { class: "faint" }, "—"))]
        : [el("td", {}, el("div", { class: "inv-chips" }, r.where.map((w) => chip(w.place, w.count)))), el("td", { class: "num inv-count" }, r.count)]),
      el("td", { class: "faint nowrap" }, r.last ? when(r.last) : r.it.worn ? "Wearing" : ""),
      el("td", { class: "num" }, minus(r)))))))
    : el("div", { class: "card empty" }, q || type ? "Nothing matches." + (q ? " It may be somewhere Bastion hasn't seen you put it yet." : "")
      : pick ? (pick.kind === "location" ? "Nothing tracked here yet. Things show up when you store, move, buy or equip them here, or add them by hand." : "Nothing in here.")
      : "No items yet. Store, move or equip something in-game and it shows up here. The game only logs moves, so things already in storage appear once you've touched them, or add them by hand.");

  // ---- header for the picked place ----
  const patch = inv.pending_version ? el("div", { class: "banner warn" },
    el("div", { class: "grow" }, el("b", {}, `New game version ${inv.pending_version}. `),
      `Your stashes were recorded on ${inv.game_version || "an older version"}. Big patches sometimes wipe inventories. Did yours reset?`),
    el("button", { class: "small", onclick: async () => { await call("resolve_patch", { clear: false }); go("inventory"); } }, "Keep my stashes"),
    el("button", { class: "small primary", onclick: async () => { if (confirm("Clear every stash and the history?")) { await call("resolve_patch", { clear: true }); go("inventory"); } } }, "It was wiped: clear")) : null;

  let title, sub, actions = [], banner = null, adder = null;
  if (!pick) {
    title = "All items";
    const n = places.filter((p) => p.kind !== "lost" && p.items.length).length;
    sub = `Everything Bastion has seen you own · ${total} item${total === 1 ? "" : "s"} in ${n} place${n === 1 ? "" : "s"}${inv.game_version ? " · game " + inv.game_version : ""}`;
  } else {
    title = short(pick);
    sub = pick.kind === "lost" ? [pick.subtitle, when(pick.updated_at)].filter(Boolean).join(" · ") : pick.subtitle;
    if (pick.kind === "location") {
      actions.push(el("button", { class: "small" + (pick.home ? " primary" : ""), title: pick.home ? "Your home location" : "Set as your home location",
        onclick: async () => { await call("set_home", { key: pick.home ? null : pick.key }); go("inventory"); } }, pick.home ? "★ Home" : "☆ Set as home"));
      const untracked = pick.game_count != null && pick.game_count > pick.tracked ? pick.game_count - pick.tracked : 0;
      if (pick.game_count != null) banner = el("div", { class: "inv-banner" },
        el("div", { class: "grow" }, el("b", {}, `${Math.min(pick.tracked, pick.game_count)} of the ${pick.game_count} items here are known. `),
          el("span", { class: "muted" }, untracked ? `The other ${untracked} show up once you move them, or add them by hand.` : "Everything here has been seen.")),
        cover(pick));
      const name = el("input", { placeholder: "Item name", list: "inv-suggest", class: "grow", "aria-label": "Item name" });
      const qty = el("input", { type: "number", min: "1", value: "1", style: "width:70px", "aria-label": "How many" });
      const add = async () => {
        if (!name.value.trim()) return;
        await call("inventory_manual", { key: pick.key, name: name.value.trim(), delta: +qty.value || 1 });
        go("inventory");
      };
      name.addEventListener("keydown", (e) => e.key === "Enter" && add());
      adder = el("details", { class: "inv-add", open: S.ui.invAddOpen || null, ontoggle: (e) => { S.ui.invAddOpen = e.currentTarget.open; } },
        el("summary", {}, "+ Add by hand"),
        el("div", { class: "row", style: "flex-wrap:nowrap;margin-top:8px" }, name, qty, el("button", { class: "small primary", onclick: add }, "Add")));
    }
    if (pick.kind === "container" || pick.kind === "location") {
      actions.push(el("button", { class: "small ghost", title: pick.kind === "container" ? "Take this container off the list, with what Bastion tracked in it" : "Take this storage off the list, with what Bastion tracked in it",
        onclick: async () => {
          if (!confirm(`Delete ${short(pick)} and the ${pick.tracked} item${pick.tracked === 1 ? "" : "s"} Bastion tracked in it? If it's one of yours it comes back the next time you move something into it.`)) return;
          try { await call("inventory_delete", { key: pick.key }); toast("Deleted", "good"); } catch (e) { toast(String(e), "error"); }
          S.ui.invPlace = null; go("inventory");
        } }, "Delete"));
    }
    if (pick.kind === "lost") {
      actions.push(el("button", { class: "small", title: "You got your stuff back, or gave up on it", onclick: async () => { await call("dismiss_lost", { key: pick.key }); S.ui.invPlace = null; go("inventory"); } }, "Got it back / Gone"));
      banner = el("div", { class: "inv-banner lost" }, "These were in your backpack and armor when you died. Recover them from your body, then click Got it back / Gone.");
    }
    if (pick.kind === "wearing") banner = el("div", { class: "inv-banner" }, "What you have equipped, from the game's log. Change it in-game; it updates here.");
  }
  const suggestions = el("datalist", { id: "inv-suggest" }, [...new Set(places.flatMap((p) => p.items.map((it) => it.name)))].map((n) => el("option", { value: n })));

  const search = el("input", { placeholder: 'Search, e.g. "P8" or "medical"', value: S.ui.invSearch || "", "aria-label": "Search items" });
  search.addEventListener("input", () => { S.ui.invSearch = search.value; redraw(true); });
  const typeChips = el("div", { class: "inv-types", role: "group", "aria-label": "Type" },
    el("button", { class: "inv-type" + (!type ? " on" : ""), "aria-pressed": String(!type), onclick: () => { S.ui.invType = ""; redraw(); } }, `All types ${searched.length}`),
    INV_TYPES.filter(([k]) => counts[k] || type === k).map(([k, label]) =>
      el("button", { class: "inv-type" + (type === k ? " on" : ""), "aria-pressed": String(type === k), onclick: () => { S.ui.invType = type === k ? "" : k; redraw(); } }, invIcon(k, 14), el("span", {}, label), " " + (counts[k] || 0))));

  const historyCard = !pick && inv.history.length ? el("details", { class: "card flush inv-history" },
    el("summary", {}, el("h2", { style: "display:inline" }, "Recent moves")),
    el("table", {}, el("tbody", {}, inv.history.slice(0, 40).map((h) => el("tr", {},
      el("td", { class: "muted nowrap" }, when(h.at)),
      el("td", {}, el("span", { class: "badge " + ({ stored: "blue", moved: "", equipped: "green", added: "blue", removed: "red", bought: "blue", sold: "amber", lost: "red" }[h.kind] || "") }, h.kind)),
      el("td", {}, el("b", {}, h.name), h.count > 1 && h.kind !== "lost" ? ` × ${h.count}` : ""),
      el("td", { class: "muted" }, [h.from, h.to].filter(Boolean).join(" → "))))))) : null;

  const main = el("div", { class: "inv-main" },
    patch,
    el("div", { class: "inv-head" },
      el("div", { class: "grow" }, el("h1", {}, title), sub ? el("div", { class: "muted" }, sub) : null),
      ...actions),
    banner, adder, suggestions,
    el("div", { class: "inv-tools" }, el("label", { class: "inv-search" }, invSvg('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>', 15, 2), search), typeChips),
    table,
    historyCard);
  return el("div", { class: "inv-host" }, el("div", { class: "inv-wrap" }, side, main));
}

let marketShowing = 0;
PAGES.market = () => {
  if (S.ui.marketView === "estimate") return el("div", {}, marketHead(), cargoEstimate());
  const tab = "commodities"; // items live on the Database page
  const listBox = el("div", { class: "pick-list" });
  const detail = el("div", {}, el("div", { class: "card empty" }, "Pick a " + (tab === "commodities" ? "commodity" : "item") + " to see where to buy and sell it."));
  const search = el("input", { placeholder: "Search…", class: "grow" });
  const catSelect = el("select", { class: "grow" });
  let all = [];

  const drawList = () => {
    const q = search.value.trim().toLowerCase();
    const shown = all.filter((x) => (x.name || "").toLowerCase().includes(q) || (x.code || "").toLowerCase().includes(q)).slice(0, 300);
    setKids(listBox, ...(shown.length ? shown.map((x) => el("div", {
      class: "pick", onclick: (e) => { listBox.querySelectorAll(".pick").forEach((p) => p.classList.remove("on")); e.currentTarget.classList.add("on"); showPrices(x); },
    }, el("span", {}, x.name), el("span", { class: "faint" }, x.code || x.company_name || ""))) : [el("div", { class: "empty" }, "No matches")]));
  };
  search.addEventListener("input", drawList);

  const priceTable = (title, rows, priceKey, qtyKey, qtyLabel, asc) => {
    rows = rows.filter((r) => r[priceKey] > 0).sort((a, b) => asc ? a[priceKey] - b[priceKey] : b[priceKey] - a[priceKey]);
    return el("div", { class: "card flush" },
      el("h2", {}, title),
      rows.length
        ? el("div", { class: "table-wrap" }, el("table", {},
            el("thead", {}, el("tr", {}, el("th", {}, "Location"), el("th", { class: "num" }, "Price"), qtyKey ? el("th", { class: "num" }, qtyLabel) : null, el("th", { class: "num" }, "Updated"))),
            el("tbody", {}, rows.map((r) => el("tr", {},
              el("td", {}, locParts(r)),
              el("td", { class: "num" }, fmt(r[priceKey])),
              qtyKey ? el("td", { class: "num" }, r[qtyKey] ? fmt(r[qtyKey]) + " SCU" : "—") : null,
              el("td", { class: "num faint" }, r.date_modified ? ago(r.date_modified * 1000) : ""))))))
        : el("div", { class: "empty" }, "No reported prices."));
  };

  const showPrices = async (x) => {
    loading(detail);
    try {
      const mine = ++marketShowing;
      const [res, img] = await Promise.all([
        tab === "commodities"
          ? uexCached("commodities_prices", { id_commodity: String(x.id) })
          : uexCached("items_prices", { id_item: String(x.id) }),
        tab === "items" && x.uuid ? within(8000, pictureFor(call("item_image", { uuid: x.uuid }))) : null,
      ]);
      if (mine !== marketShowing || !detail.isConnected) return;
      const rows = Array.isArray(res) ? res : [];
      setKids(detail, el("div", { class: "grid" },
        el("div", { class: "card row", style: "align-items:center;gap:16px;flex-wrap:nowrap" },
          img ? el("div", { class: "item-pic" }, el("img", { src: img, alt: x.name, draggable: "false" })) : null,
          el("div", { class: "grow" },
            el("div", { style: "font-size:calc(20px * var(--ts, 1));font-weight:600" }, x.name),
            el("div", { class: "sub" }, tab === "commodities" ? "Prices per SCU · data from UEX Corp" : "Prices per unit · data from UEX Corp"),
            img ? el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));margin-top:4px" }, "Picture: Star Citizen Wiki") : null)),
        tab === "commodities"
          ? priceTable("Where to buy (cheapest first)", rows, "price_buy", "scu_buy", "Stock", true)
          : priceTable("Where to buy (cheapest first)", rows, "price_buy", null, null, true),
        tab === "commodities"
          ? priceTable("Where to sell (best first)", rows, "price_sell", "scu_sell", "Demand", false)
          : priceTable("Where to sell (best first)", rows, "price_sell", null, null, false)));
    } catch (e) {
      setKids(detail, el("div", { class: "card empty" }, String(e)));
    }
  };

  const loadCommodities = async () => {
    loading(listBox);
    try {
      all = (await uexCached("commodities")) || [];
      const mp = S.marketPick, pick = mp == null ? null : typeof mp === "string"
        ? all.find((x) => matKey(x.name) === matKey(mp) && !/raw|ore/i.test(x.name)) || all.find((x) => matKey(x.name) === matKey(mp))
        : all.find((x) => x.id === mp);
      S.marketPick = null;
      if (pick) { search.value = pick.name; drawList(); listBox.querySelector(".pick")?.classList.add("on"); showPrices(pick); }
      else drawList();
    }
    catch (e) { setKids(listBox, el("div", { class: "empty" }, String(e))); }
  };
  const loadItems = async () => {
    try {
      const cats = ((await uexCached("categories")) || []).filter((c) => c.type === "item");
      setKids(catSelect, el("option", { value: "" }, "Choose a category…"),
        ...cats.sort((a, b) => (a.section + a.name).localeCompare(b.section + b.name)).map((c) => el("option", { value: c.id }, `${c.section} › ${c.name}`)));
    } catch (e) { setKids(listBox, el("div", { class: "empty" }, String(e))); }
  };
  catSelect.addEventListener("change", async () => {
    if (!catSelect.value) return;
    loading(listBox);
    try { all = (await uexCached("items", { id_category: catSelect.value })) || []; drawList(); }
    catch (e) { setKids(listBox, el("div", { class: "empty" }, String(e))); }
  });

  if (tab === "commodities") loadCommodities(); else { loadItems(); setKids(listBox, el("div", { class: "empty" }, "Choose a category above.")); }

  return el("div", {},
    marketHead(),
    el("div", { class: "grid", style: "grid-template-columns: 320px 1fr; align-items:start" },
      el("div", { class: "card flush" },
        el("div", { class: "row", style: "padding:12px" }, tab === "items" ? catSelect : null),
        el("div", { class: "row", style: "padding:0 12px 12px" }, search),
        listBox),
      detail));
};

function marketHead() {
  const v = S.ui.marketView || "prices";
  return head("Commodities", v === "estimate" ? "What your cargo would sell for, and where" : "Where to buy and sell each commodity, from UEX Corp community data",
    seg([["prices", "Prices"], ["estimate", "Sale estimate"]], v, (x) => { S.ui.marketView = x; render(); }),
    el("button", { onclick: () => { S.db.tile = "weapons"; S.db.active = "browse"; go("lookup"); } }, "Items, weapons & armor → Lookup"));
}

// ---------------------------------------------------------------------------
// Commodities › Sale estimate: what's in your hold, and what it sells for.
// Best place for each commodity, and the best single stop for all of it.
// Prices are UEX community reports per SCU; "demand" is how much a terminal
// was reported to take, so big loads may not all sell at one place.
// ---------------------------------------------------------------------------
function cargoEstimate() {
  if (!S.ui.est) S.ui.est = { lines: [{ name: "", scu: "" }], system: "" };
  const E = S.ui.est;
  const wrap = el("div", { class: "est" });
  const results = el("div", { class: "est-results" });
  let commodities = [];
  const dl = el("datalist", { id: "est-commodities" });

  const valid = () => E.lines.map((l) => ({ ...l, c: commodities.find((c) => c.name.toLowerCase() === l.name.trim().toLowerCase()), n: Math.max(0, Math.floor(+l.scu || 0)) }))
    .filter((l) => l.c && l.n > 0);
  let seq = 0;
  const compute = async () => {
    const lines = valid();
    if (!lines.length) {
      setKids(results, el("div", { class: "card empty" }, commodities.length ? "Add what's in your hold: a commodity and how many SCU." : "Loading commodities…"));
      return;
    }
    const mine = ++seq;
    loading(results);
    let prices;
    try {
      prices = await Promise.all(lines.map((l) => uexCached("commodities_prices", { id_commodity: String(l.c.id) }).then((r) => (Array.isArray(r) ? r : []))));
    } catch (e) { if (mine === seq) setKids(results, el("div", { class: "card empty" }, String(e))); return; }
    if (mine !== seq || !results.isConnected) return;
    const sys = E.system;
    const systems = [...new Set(prices.flat().map((r) => r.star_system_name).filter(Boolean))].sort();
    const sells = prices.map((rows) => rows.filter((r) => r.price_sell > 0 && (!sys || r.star_system_name === sys)));
    const termKey = (r) => String(r.id_terminal ?? r.terminal_name);

    // Best place for each line.
    const each = lines.map((l, i) => {
      const best = sells[i].slice().sort((a, b) => b.price_sell - a.price_sell)[0];
      return { l, best, total: best ? best.price_sell * l.n : 0 };
    });
    const eachTotal = each.reduce((a, x) => a + x.total, 0);

    // Best single stop: terminals ranked by what they'd pay for everything they take.
    const stops = new Map();
    sells.forEach((rows, i) => rows.forEach((r) => {
      const k = termKey(r);
      const s = stops.get(k) || { r, lines: [], total: 0 };
      s.lines.push({ l: lines[i], price: r.price_sell, demand: r.scu_sell || 0 });
      s.total += r.price_sell * lines[i].n;
      stops.set(k, s);
    }));
    const ranked = [...stops.values()].sort((a, b) => b.lines.length - a.lines.length || b.total - a.total).slice(0, 8);
    const top = ranked[0];
    const totalScu = lines.reduce((a, l) => a + l.n, 0);

    const demandNote = (n, demand) => demand && n > demand
      ? el("div", { class: "est-warn" }, `Reported demand is about ${fmt(demand)} SCU; the rest may not sell here`) : null;

    setKids(results,
      el("div", { class: "est-sum" },
        el("div", { class: "card stat" }, el("span", { class: "label" }, "Your cargo"), el("span", { class: "value" }, fmt(totalScu) + " SCU"),
          el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `${lines.length} commodit${lines.length === 1 ? "y" : "ies"}`)),
        el("div", { class: "card stat" }, el("span", { class: "label" }, "Best place for each"), el("span", { class: "value pos" }, fmt(eachTotal) + " aUEC"),
          el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, ((n) => n === 1 ? "1 stop" : n + " stops")(new Set(each.filter((x) => x.best).map((x) => termKey(x.best))).size))),
        el("div", { class: "card stat" }, el("span", { class: "label" }, "Best single stop"),
          el("span", { class: "value" + (top ? " pos" : "") }, top ? fmt(top.total) + " aUEC" : "—"),
          el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, top ? (top.lines.length < lines.length ? `Takes ${top.lines.length} of ${lines.length}` : top.r.terminal_name) : "No terminal buys this"))),
      el("div", { class: "card flush" },
        el("h2", {}, "Best place for each"),
        el("div", { class: "table-wrap" }, el("table", {},
          el("thead", {}, el("tr", {}, el("th", {}, "Commodity"), el("th", { class: "num" }, "SCU"), el("th", {}, "Sell at"), el("th", { class: "num" }, "Per SCU"), el("th", { class: "num" }, "Total"))),
          el("tbody", {}, each.map((x) => el("tr", {},
            el("td", {}, el("b", {}, x.l.c.name)),
            el("td", { class: "num" }, fmt(x.l.n)),
            el("td", {}, x.best ? [locParts(x.best), demandNote(x.l.n, x.best.scu_sell)] : el("span", { class: "faint" }, sys ? "No reported buyer in " + sys : "No reported buyer")),
            el("td", { class: "num" }, x.best ? fmt(x.best.price_sell) : "—"),
            el("td", { class: "num pos" }, x.best ? fmt(x.total) : "—"))))))),
      el("div", { class: "card flush" },
        el("h2", {}, "Best single stop"),
        ranked.length ? el("div", { class: "table-wrap" }, el("table", {},
          el("thead", {}, el("tr", {}, el("th", {}, "Terminal"), el("th", {}, "Buys"), el("th", { class: "num" }, "Total"))),
          el("tbody", {}, ranked.map((s) => el("tr", {},
            el("td", {}, locParts(s.r)),
            el("td", {}, el("div", { class: "est-chips" }, s.lines.map((x) => el("span", { class: "est-chip", title: `${fmt(x.price)} per SCU` + (x.demand ? ` · demand ${fmt(x.demand)} SCU` : "") },
              `${x.l.c.name} ${fmt(x.price)}/SCU`, x.demand && x.l.n > x.demand ? el("b", { class: "warn" }, " · demand " + fmt(x.demand)) : null))),
              s.lines.length < lines.length ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:4px" },
                "Doesn't buy: " + lines.filter((l) => !s.lines.some((x) => x.l === l)).map((l) => l.c.name).join(", ")) : null),
            el("td", { class: "num pos" }, fmt(s.total)))))))
          : el("div", { class: "empty" }, "No terminal reports buying these.")),
      el("div", { class: "faint est-note" }, "Prices and demand are what UEX Corp players last reported, per SCU; they change through the day. Selling a lot at once can drop the price."),
      systems.length > 1 ? null : null);
    sysSel.replaceChildren(el("option", { value: "" }, "All systems"), ...systems.map((s) => el("option", { value: s, selected: s === E.system || null }, s)));
  };

  const sysSel = el("select", { "aria-label": "Only sell in", onchange: (e) => { E.system = e.target.value; compute(); } });
  const linesBox = el("div", { class: "est-lines" });
  let timer = null;
  const later = () => { clearTimeout(timer); timer = setTimeout(compute, 300); };
  const drawLines = () => setKids(linesBox, E.lines.map((l, i) => {
    const name = el("input", { list: "est-commodities", placeholder: "Commodity, e.g. Laranite", value: l.name, "aria-label": "Commodity", class: "grow" });
    const scu = el("input", { type: "number", min: "1", step: "1", inputmode: "numeric", placeholder: "SCU", value: l.scu, "aria-label": "SCU", style: "width:110px" });
    name.addEventListener("input", () => { l.name = name.value; name.classList.toggle("bad", !!name.value.trim() && !commodities.some((c) => c.name.toLowerCase() === name.value.trim().toLowerCase())); later(); });
    scu.addEventListener("input", () => { l.scu = scu.value; later(); });
    return el("div", { class: "est-line" }, name, scu, el("span", { class: "faint" }, "SCU"),
      el("button", { class: "small ghost", "aria-label": "Remove line", disabled: E.lines.length === 1 || null, onclick: () => { E.lines.splice(i, 1); drawLines(); compute(); } }, "×"));
  }));

  setKids(wrap,
    el("div", { class: "card est-cargo" },
      el("h2", { style: "margin:0 0 10px" }, "In your hold"),
      dl, linesBox,
      el("div", { class: "row", style: "margin-top:10px;gap:10px" },
        el("button", { class: "small", onclick: () => { E.lines.push({ name: "", scu: "" }); drawLines(); linesBox.querySelector(".est-line:last-child input")?.focus(); } }, "+ Add commodity"),
        el("span", { class: "grow" }),
        el("label", { class: "row", style: "gap:8px;font-size:calc(13px * var(--ts, 1))" }, "Sell in", sysSel))),
    results);
  drawLines();
  uexCached("commodities").then((c) => {
    commodities = (c || []).filter((x) => x.name);
    setKids(dl, commodities.map((x) => el("option", { value: x.name })));
    compute();
  }).catch((e) => setKids(results, el("div", { class: "card empty" }, String(e))));
  return wrap;
}

PAGES.hangar = () => fleetView();
PAGES.ships = PAGES.hangar; // old name

// Where Bastion last saw a ship (see Fleet::put_location).
const SHIP_STATE = {
  in_use: ["With you", "green"], parked: ["Stored", "blue"], left: ["Left", "amber"],
  destroyed: ["Destroyed", "red"], claimed: ["Claimed", "blue"],
};
function shipWhere(name) {
  const L = S.fleet?.locations || {}, n = normName(name);
  if (L[n]) return L[n];
  // "Drake Cutlass Black" in your hangar, "Cutlass Black" from the game.
  const k = Object.keys(L).find((k) => n.endsWith(" " + k) || k.endsWith(" " + n));
  return k ? L[k] : null;
}
function shipWhereCell(name) {
  const w = shipWhere(name);
  if (!w) return el("span", { class: "faint", title: "Bastion hasn't seen this ship since it was installed. It shows up here the next time you fly it." }, "Not seen yet");
  const [label, color] = SHIP_STATE[w.state] || ["Seen", ""];
  const place = (w.place || []).filter(Boolean);
  const where = place.length ? place[place.length - 1] : "somewhere unknown";
  const tip = place.length > 1 ? place.join(" › ") : "";
  const text = w.state === "in_use" ? (place.length ? `Flying, last at ${where}` : "Flying")
    : w.state === "destroyed" ? (place.length ? `Near ${where}. Claim it at a ship terminal` : "Claim it at a ship terminal")
    : w.state === "claimed" ? `Ready at ${where}`
    : w.state === "left" ? `Left near ${where}` : `At ${where}`;
  return el("div", { title: tip }, el("span", { class: "badge " + color }, label), " ", el("span", {}, text),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Last seen " + when(w.at)));
}

// Hangar options, kept between starts (Customize).
const HG_OPTS_KEY = "bastion.hangarView";
const hgOpts = () => Object.assign({ start: "cards", summary: true, pics: true, flown: true, compact: false, sort: "seen" }, store.get(HG_OPTS_KEY, {}));
const setHgOpt = (k, v) => { store.set(HG_OPTS_KEY, { ...hgOpts(), [k]: v }); render(); };
// A ship's status for the Hangar: [key, label, colour class, sort rank].
function hgStatus(w) {
  if (!w) return ["unseen", "Not seen yet", "", 5];
  return { in_use: ["with", "With you", "green", 0], left: ["left", "Left", "amber", 1], destroyed: ["destroyed", "Destroyed", "red", 2], claimed: ["claimed", "Claimed", "blue", 3], parked: ["stored", "Stored", "blue", 4] }[w.state] || ["stored", "Seen", "", 4];
}
const hgPlace = (w) => { const p = (w?.place || []).filter(Boolean); return p.length ? p[p.length - 1] : ""; };

function fleetView() {
  const o = hgOpts();
  const view = (S.ui.hgView ||= o.start);
  const f = S.ui.hgFilter || "all";
  const dl = el("datalist", { id: "vehicle-names" });
  const hadVehicles = !!S.vehicles?.length;
  uexCached("vehicles").then((v) => {
    S.vehicles = v || [];
    setKids(dl, ...S.vehicles.map((x) => el("option", { value: x.name_full || x.name })));
    // Cargo and SCU need the ship list: draw again once, the first time it arrives.
    if (!hadVehicles && S.vehicles.length && S.page === "hangar") render();
  }).catch(() => {});
  const vehicleFor = (name) => { const n = normName(name); return (S.vehicles || []).find((x) => normName(x.name_full || x.name) === n) || (S.vehicles || []).find((x) => n.endsWith(" " + normName(x.name))); };

  const add = async (shipName, ownership, noteText) => {
    if (!shipName.trim()) return;
    const v = vehicleFor(shipName);
    const ship = await call("add_ship", { ship: {
      id: "", added_at: "", name: shipName.trim(), manufacturer: v?.company_name || "",
      uex_id: v?.id ?? null, ownership, note: noteText || "",
    } });
    S.fleet.owned.push(ship);
    toast(`Added ${ship.name} to your hangar`, "good");
    render();
  };
  const remove = async (ship) => {
    if (!confirm(`Remove ${ship.name} from your hangar?`)) return;
    await call("remove_ship", { id: ship.id });
    S.fleet.owned = (S.fleet.owned || []).filter((x) => x.id !== ship.id);
    render();
  };

  const owned = S.fleet.owned || [];
  const rows = owned.map((ship) => {
    const w = shipWhere(ship.name), stt = hgStatus(w), v = vehicleFor(ship.name);
    return { ship, w, stt, v, seenAt: w?.at || "" };
  });
  const keep = (r) => f === "all" || (f === "out" && ["with", "left"].includes(r.stt[0])) || (f === "stored" && ["stored", "claimed"].includes(r.stt[0])) || r.stt[0] === f;
  const sorted = rows.filter(keep).sort((a, b) =>
    o.sort === "name" ? a.ship.name.localeCompare(b.ship.name) :
    o.sort === "status" ? a.stt[3] - b.stt[3] || a.ship.name.localeCompare(b.ship.name) :
    String(b.seenAt).localeCompare(String(a.seenAt)) || a.ship.name.localeCompare(b.ship.name));

  // ---- the pieces ----
  const where = (r) => r.stt[0] === "unseen" ? "Fly it once and Bastion will know"
    : r.stt[0] === "destroyed" ? (hgPlace(r.w) ? `Near ${hgPlace(r.w)}. Claim it at a ship terminal` : "Claim it at a ship terminal")
    : r.stt[0] === "left" ? `Near ${hgPlace(r.w) || "somewhere unknown"}`
    : r.stt[0] === "claimed" ? `Ready at ${hgPlace(r.w) || "the terminal"}`
    : hgPlace(r.w) || "Somewhere unknown";
  const pic = (name, big) => {
    const box = el("div", { class: "hg-pic-img" + (big ? "" : " small") });
    box.dataset.ship = name;
    shipThumbSeen.observe(box);
    return box;
  };
  const card = (r) => el("div", { class: "card hg-card" + (r.stt[0] === "destroyed" ? " lost" : "") },
    o.pics ? el("div", { class: "hg-pic" + (o.compact ? " compact" : "") }, pic(r.ship.name, true), el("span", { class: "badge " + r.stt[2] }, r.stt[1])) : null,
    el("div", { class: "hg-body" },
      el("div", { class: "row", style: "justify-content:space-between;align-items:flex-start;flex-wrap:nowrap;gap:8px" },
        el("div", { style: "min-width:0" }, el("div", { class: "hg-name" }, r.ship.name),
          el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, [r.ship.manufacturer, r.ship.ownership === "in-game" ? "Bought in game" : r.ship.ownership ? r.ship.ownership[0].toUpperCase() + r.ship.ownership.slice(1) : ""].filter(Boolean).join(" · "))),
        o.pics ? (r.v?.scu ? el("span", { class: "mono faint", style: "font-size:calc(12px * var(--ts, 1));white-space:nowrap" }, fmt(r.v.scu) + " SCU") : null) : el("span", { class: "badge " + r.stt[2] }, r.stt[1])),
      el("div", { class: "row hg-where", title: (r.w?.place || []).join(" › ") },
        el("span", { class: "hg-pin" }, pinIcon()), el("span", { class: "grow" }, where(r)),
        r.seenAt ? el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));white-space:nowrap" }, when(r.seenAt)) : null),
      r.ship.note ? el("div", { class: "muted", style: "font-size:calc(12.5px * var(--ts, 1))" }, r.ship.note) : null,
      el("div", { class: "row hg-actions" },
        el("button", { class: "small ghost grow", onclick: () => openShipInDatabase(r.ship.name) }, "Open in Database"),
        el("button", { class: "small ghost", "aria-label": `Remove ${r.ship.name}`, title: "Remove from your hangar", onclick: () => remove(r.ship) }, "Remove"))));

  const placeRow = (r) => el("div", { class: "hg-row" },
    el("div", { style: "min-width:0" }, el("b", {}, r.ship.name), el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, [r.ship.manufacturer, r.v?.scu ? fmt(r.v.scu) + " SCU" : ""].filter(Boolean).join(" · "))),
    el("span", { class: "badge " + r.stt[2] }, r.stt[1]),
    el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));text-align:right" }, r.seenAt ? when(r.seenAt) : ""),
    el("button", { class: "small ghost", onclick: () => openShipInDatabase(r.ship.name) }, "Open"));

  const byPlace = () => {
    const here = normName(hgPlace({ place: S.state?.snapshot?.location || [] }));
    const groups = new Map();
    for (const r of sorted) {
      const key = r.stt[0] === "destroyed" ? "~claim" : r.stt[0] === "unseen" ? "~unseen" : (hgPlace(r.w) || "Somewhere unknown");
      if (!groups.has(key)) groups.set(key, { key, rows: [], path: (r.w?.place || []).slice(0, -1).join(" › "), left: r.stt[0] === "left" });
      groups.get(key).rows.push(r);
    }
    const rank = (g) => g.key === "~claim" ? 8 : g.key === "~unseen" ? 9 : normName(g.key) === here || g.rows.some((r) => r.stt[0] === "with") ? 0 : 1;
    const list = [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key));
    return el("div", { class: "hg-places" }, list.map((g) => {
      const isHere = rank(g) === 0;
      const title = g.key === "~claim" ? "Needs a claim" : g.key === "~unseen" ? "Not seen yet" : (g.left ? "Near " : "") + g.key;
      const sub = g.key === "~claim" ? "Destroyed ships: claim them at any ship terminal" : g.key === "~unseen" ? "Fly these once and Bastion will know where they are" : [g.path, isHere ? "you are here" : ""].filter(Boolean).join(" · ");
      return el("div", { class: "card flush hg-place" + (isHere ? " here" : "") + (g.key === "~claim" ? " claim" : "") },
        el("div", { class: "hg-place-h" },
          el("div", {}, el("b", {}, title), sub ? el("span", { class: "faint" }, " · " + sub) : null),
          el("span", { class: "muted", style: "font-size:calc(13px * var(--ts, 1))" }, g.rows.length === 1 ? "1 ship" : `${g.rows.length} ships`)),
        g.rows.map(placeRow));
    }));
  };

  // ---- summary ----
  const withYou = rows.find((r) => r.stt[0] === "with");
  const lost = rows.filter((r) => r.stt[0] === "destroyed");
  const scu = rows.reduce((a, r) => a + (Number(r.v?.scu) || 0), 0);
  const pledged = owned.filter((x) => x.ownership === "pledge").length;
  const summary = o.summary && owned.length ? el("div", { class: "kf-stats" },
    el("div", { class: "card stat" }, el("span", { class: "label" }, "Ships"), el("span", { class: "value" }, owned.length), el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `${pledged} pledged · ${owned.length - pledged} other`)),
    el("div", { class: "card stat" }, el("span", { class: "label" }, "With you"), el("span", { class: "value pos", style: "font-size:calc(20px * var(--ts, 1))" }, withYou ? withYou.ship.name : "—"), el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, withYou ? (hgPlace(withYou.w) || "flying") : "On foot or not in game")),
    el("div", { class: "card stat" }, el("span", { class: "label" }, "Needs a claim"), el("span", { class: "value " + (lost.length ? "neg" : "") }, lost.length), el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, lost.map((r) => r.ship.name).join(", ") || "None")),
    el("div", { class: "card stat" }, el("span", { class: "label" }, "Total cargo"), el("span", { class: "value" }, fmt(scu), el("span", { class: "faint", style: "font-size:calc(13px * var(--ts, 1))" }, " SCU")), el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "across ships you own"))) : null;

  // ---- ships flown but not in your list ----
  const ownedNames = new Set(owned.map((x) => normName(x.name)));
  const flown = (() => {
    const fromLoc = Object.values(S.fleet.locations || {}).filter((w) => !owned.some((x) => shipWhere(x.name) === w)).map((w) => ({ name: w.name, w, at: w.at }));
    const fromSeen = (S.fleet.seen || []).filter((x) => !ownedNames.has(normName(x.name)) && !shipWhere(x.name)).map((x) => ({ name: x.name, w: null, at: x.last_seen }));
    return [...fromLoc, ...fromSeen].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 8);
  })();
  const flownStrip = o.flown && flown.length ? el("div", { class: "card hg-flown" },
    el("span", { class: "label" }, "Flown, not in your list"),
    flown.map((x) => el("div", { class: "row", style: "gap:10px;flex-wrap:nowrap" },
      el("div", {}, el("b", {}, x.name), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, x.w ? `${hgStatus(x.w)[1]} · ${hgPlace(x.w) || "somewhere"} · ${when(x.at)}` : "Last flown " + when(x.at))),
      el("button", { class: "small ghost", onclick: () => add(x.name, "in-game", "") }, "+ Add")))) : null;

  // ---- add a ship ----
  const nameIn = el("input", { placeholder: "Add a ship…", list: "vehicle-names", "aria-label": "Ship to add", style: "width:200px" });
  const own = el("select", { "aria-label": "Ownership" }, [["pledge", "Pledged"], ["in-game", "Bought in game"], ["loaner", "Loaner"], ["other", "Other"]].map(([v, l]) => el("option", { value: v }, l)));
  const radio = (v, label) => el("label", { class: "row", style: "gap:8px" }, el("input", { type: "radio", name: "hg-start", checked: o.start === v, onchange: () => { S.ui.hgView = v; setHgOpt("start", v); } }), label);
  const check = (k, label) => el("label", { class: "row", style: "gap:8px" }, el("input", { type: "checkbox", checked: !!o[k], onchange: (e) => setHgOpt(k, e.target.checked) }), label);
  const counts = { all: rows.length, out: rows.filter((r) => ["with", "left"].includes(r.stt[0])).length, stored: rows.filter((r) => ["stored", "claimed"].includes(r.stt[0])).length, destroyed: lost.length, unseen: rows.filter((r) => r.stt[0] === "unseen").length };

  return el("div", {},
    head("Hangar", "Your ships, and where Bastion last saw them",
      seg([["cards", "Cards"], ["places", "By place"]], view, (v) => { S.ui.hgView = v; render(); }),
      customizeButton(S.ui.hgCustom, () => { S.ui.hgCustom = !S.ui.hgCustom; render(); }),
      nameIn, own, dl,
      el("button", { class: "primary", onclick: () => add(nameIn.value, own.value, "") }, "+ Add")),
    telePaused() ? el("div", { class: "banner warn" }, "Telemetry is paused, so Bastion can't see which ship you're in. \"With you\" and \"Left near\" pause; stored, claimed and destroyed still update from Game.log.") : null,
    S.ui.hgCustom ? el("div", { class: "card tx-custom" },
      el("div", {}, el("div", { class: "label" }, "Open on"), radio("cards", "Cards"), radio("places", "By place")),
      el("div", {}, el("div", { class: "label" }, "Show"), check("summary", "Summary cards"), check("pics", "Ship pictures"), check("flown", "Ships flown but not in your list")),
      el("div", {}, el("div", { class: "label" }, "Cards"), check("compact", "Compact (more across)"),
        el("label", { class: "row", style: "gap:8px" }, "Sort by",
          el("select", { onchange: (e) => setHgOpt("sort", e.target.value) }, [["seen", "Last seen"], ["name", "Name"], ["status", "Status"]].map(([v, l]) => el("option", { value: v, selected: o.sort === v }, l)))))) : null,
    summary,
    owned.length ? el("div", { style: "margin-bottom:14px" }, seg([["all", `All · ${counts.all}`], ["out", "Out and about"], ["stored", "Stored"], ["destroyed", "Needs a claim"], ["unseen", "Not seen yet"]], f, (v) => { S.ui.hgFilter = v; render(); })) : null,
    owned.length
      ? (sorted.length
          ? (view === "places" ? byPlace() : el("div", { class: "hg-grid" + (o.compact ? " compact" : "") }, sorted.map(card)))
          : el("div", { class: "card empty" }, "No ships match this filter."))
      : el("div", { class: "card empty" }, "No ships yet. Add one above: RSI doesn't offer an API for your hangar, so pledge ships are added by hand. Ships you fly show up below."),
    flownStrip,
    el("div", { class: "sub", style: "margin-top:10px" }, "Where: Bastion notes it when you get in or out of a ship, log off, lose one or claim one. The game doesn't list where every ship is stored, so ships you haven't flown since installing Bastion show as Not seen yet."));
}

// Wait for a promise, but not forever (pictures shouldn't hold up a page).
function within(ms, p) {
  return Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
}
// A picture address -> data: address for <img>, or null.
async function pictureFor(urlPromise) {
  const url = await urlPromise.catch(() => "");
  return url ? picture(url) : null;
}

// Wikelo rewards (built-in list from the Star Citizen Wiki).
const normName = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
async function loadWikelo() {
  if (!S.wikelo) S.wikelo = await call("wikelo_ships").catch(() => null) || { rewards: [] };
  return S.wikelo;
}
function wikeloFor(v) {
  const W = (S.wikelo && S.wikelo.rewards) || [];
  const full = normName(v.name_full || v.name);
  const cands = new Set([normName(v.name), full, full.split(" ").slice(1).join(" ")]);
  const co = normName(v.company_name);
  if (co && full.startsWith(co + " ")) cands.add(full.slice(co.length + 1));
  cands.delete("");
  return W.filter((r) => r.ships.some((sh) => cands.has(normName(sh))));
}

// Open a ship (by name) in a Database tab, e.g. from the Hangar.
async function openShipInDatabase(name) {
  const all = (await uexCached("vehicles").catch(() => [])) || [];
  const n = normName(name);
  const v = all.find((x) => normName(x.name_full || x.name) === n) || all.find((x) => normName(x.name) === n)
    || all.find((x) => n.endsWith(" " + normName(x.name)));
  if (!v) { toast(`Couldn't find ${name} in the ship list`, "error"); return; }
  S.db.tile = "ships";
  const id = "s" + v.id;
  if (!S.db.tabs.some((t) => t.id === id)) S.db.tabs.push({ id, kind: "ship", ship: v, name: v.name_full || v.name });
  S.db.active = id;
  go("lookup");
}

// One ship's tab: picture, Wikelo, where to buy and rent.
function shipDetail(v) {
  const detail = el("div", {}, el("div", { class: "card empty" }, "Loading…"));
  (async () => {
    // The Bastion team's picture (Lookup edits) wins over the Wiki's.
    const imgP = v._pic ? pictureFor(Promise.resolve(v._pic)) : pictureFor(call("ship_image", { name: v.name || v.name_full })
      .then((u) => u || (v.name_full && v.name_full !== v.name ? call("ship_image", { name: v.name_full }) : "")));
    const [buy, rent, img] = await Promise.all([
      // A new ship Bastion adds itself has no UEX id to look prices up with.
      v.bastion_extra ? [] : uexCached("vehicles_purchases_prices", { id_vehicle: String(v.id) }).catch(() => []),
      v.bastion_extra ? [] : uexCached("vehicles_rentals_prices", { id_vehicle: String(v.id) }).catch(() => []),
      within(8000, imgP),
      loadWikelo(),
    ]);
    const buyRows = (buy || []).filter((r) => r.price_buy > 0).sort((a, b) => a.price_buy - b.price_buy);
    const rentRows = (rent || []).filter((r) => (r.price_rent || r.price_buy) > 0).sort((a, b) => (a.price_rent || a.price_buy) - (b.price_rent || b.price_buy));
    const owned = (S.fleet.owned || []).some((o) => normName(o.name) === normName(v.name_full || v.name));
    const wik = wikeloFor(v);
    const facts = [v.type ? [v.type, "Type"] : null, v.role ? [v.role, "Role"] : null, v.scu ? [fmt(v.scu), "Cargo (SCU)"] : null, v.crew ? [v.crew, "Crew"] : null, v.pad_type ? [v.pad_type, "Landing pad"] : null].filter(Boolean);
    // The team's stats: same name replaces, new ones are added.
    for (const [k, val] of Object.entries(v._stats || {})) { const f = facts.find((x) => x[1].toLowerCase() === k.toLowerCase()); if (f) f[0] = val; else facts.push([val, k]); }
    setKids(detail, el("div", { class: "grid" },
      el("div", { class: "card" },
        el("div", { class: "row", style: "align-items:flex-start;gap:18px;flex-wrap:wrap" },
          img ? el("div", { class: "ship-hero" }, el("img", { src: img, alt: v.name_full || v.name, draggable: "false" })) : null,
          el("div", { class: "grow", style: "min-width:240px" },
            el("div", { class: "label" }, "Ships" + (v.company_name ? " › " + v.company_name : "")),
            el("div", { class: "db-title" }, v.name_full || v.name),
            el("div", { class: "row", style: "margin-top:8px;gap:6px" },
              wik.length ? el("span", { class: "badge amber" }, "Wikelo reward") : null,
              owned ? el("span", { class: "badge green" }, "In your hangar") : null,
              v.bastion_extra ? el("span", { class: "badge", title: "UEX doesn't list this yet, so Bastion adds it. Crew, cargo and prices fill in once UEX has it." }, "New: details to come") : null),
            v._desc ? el("div", { class: "db-desc" }, v._desc) : null,
            facts.length ? el("div", { class: "db-stats" }, facts.map(([v2, lbl]) => el("div", { class: "db-stat" }, el("div", { class: "v" }, v2), el("div", { class: "label" }, lbl)))) : null)),
        img ? el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));margin-top:8px" }, v._pic ? "Picture: Bastion" : "Picture: Star Citizen Wiki") : null),
      wik.length ? el("div", { class: "card flush" },
        el("h2", {}, "Earn it from Wikelo"),
        el("table", {},
          el("thead", {}, el("tr", {}, el("th", {}, "Contract"), el("th", {}, "Reward"), el("th", {}))),
          el("tbody", {}, wik.map((r) => el("tr", {}, el("td", {}, el("b", {}, r.contract)), el("td", {}, r.reward), el("td", { class: "muted" }, r.needs || ""))))),
        el("div", { class: "sub", style: "padding:10px 16px 14px;margin:0;font-size:calc(12px * var(--ts, 1))" },
          "Turn in the contract's items at a Wikelo Emporium. ", S.wikelo.note || "", " List: ", S.wikelo.source || "Star Citizen Wiki", ".")) : null,
      el("div", { class: "db-cols" },
        el("div", { class: "card flush" },
          el("h2", {}, "Buy with aUEC (cheapest first)"),
          buyRows.length
            ? el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Location"), el("th", { class: "num" }, "Price"))),
                el("tbody", {}, buyRows.map((r) => el("tr", {}, el("td", {}, locParts(r)), el("td", { class: "num" }, fmt(r.price_buy) + " aUEC")))))
            : el("div", { class: "empty" }, v.bastion_extra ? "No prices yet: UEX hasn't added this one." : wik.length ? "Not reported for sale in-game. Wikelo is the way to earn it." : "Not reported for sale in-game.")),
        el("div", { class: "card flush" },
          el("h2", {}, "Rent"),
          rentRows.length
            ? el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Location"), el("th", { class: "num" }, "Price"))),
                el("tbody", {}, rentRows.map((r) => el("tr", {}, el("td", {}, locParts(r)), el("td", { class: "num" }, fmt(r.price_rent || r.price_buy) + " aUEC")))))
            : el("div", { class: "empty" }, v.bastion_extra ? "No rentals yet: UEX hasn't added this one." : "No rentals reported.")))));
  })().catch((e) => setKids(detail, el("div", { class: "card empty" }, String(e))));
  return detail;
}

// ---------------------------------------------------------------------------
// Database: browse items by category; each item opens in its own tab with its
// picture, stats and details (Star Citizen Wiki) and prices (UEX Corp).
// ---------------------------------------------------------------------------
S.db = { mode: "items", open: {}, cat: { items: null, armor: null, weapons: null }, catLabel: {}, tabs: [], active: "browse", query: "", shipFilter: "all" };
const isArmorCat = (c) => /armou?r|undersuit/i.test(`${c.section} ${c.name}`);
// Personal and ship weapons, with their ammo and attachments.
const isWeaponCat = (c) => /weapon|gun|rifle|pistol|smg|shotgun|sniper|launcher|grenade|knife|melee|magazine|ammo|attachment|optic|barrel|missile|torpedo|turret/i.test(`${c.section} ${c.name}`);
const catMode = (c) => (isArmorCat(c) ? "armor" : isWeaponCat(c) ? "weapons" : "items");

// Admin: pictures the Bastion team adds for items, on Bastion's server, so
// everyone gets them (they win over the Wiki's). Shrunk here to at most 800px
// and saved as WebP before sending.
function shrinkToWebp(file, max = 800) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      res(c.toDataURL("image/webp", 0.86));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej("That file isn't a picture Bastion can read."); };
    img.src = url;
  });
}
function itemPictureTools(uuid, name, ours, after) {
  if (!uuid || !canAdmin()) return null;
  const busy = { on: false };
  const done = () => { INFO.delete(uuid); BP_PICS.delete(uuid); after && after(); };
  const input = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp", style: "display:none", onchange: async (e) => {
    const f = e.target.files && e.target.files[0]; e.target.value = "";
    if (!f || busy.on) return;
    if (f.size > 20 * 1024 * 1024) return toast("That file is over 20 MB. Pick a smaller picture.", "error");
    busy.on = true; toast("Uploading the picture…");
    try {
      const data = await shrinkToWebp(f);
      await call("item_picture_upload", { uuid, name: name || "", data });
      toast("Picture added. Everyone gets it within a few hours (you see it now).", "good"); done();
    } catch (x) { toast(String(x), "error"); } finally { busy.on = false; }
  } });
  const remove = async () => {
    if (!confirm(`Remove Bastion's picture for ${name || "this item"}? The Wiki's picture shows again, if it has one.`)) return;
    try { await call("item_picture_remove", { uuid }); toast("Picture removed", "good"); done(); } catch (x) { toast(String(x), "error"); }
  };
  return el("div", { class: "row item-pic-tools", style: "gap:6px;flex-wrap:wrap;align-items:center" }, input,
    el("button", { class: "small", onclick: () => input.click() }, ours ? "Replace picture" : "Add picture"),
    ours ? el("button", { class: "small ghost", onclick: remove }, "Remove picture") : null,
    el("span", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1))" }, ours ? "Bastion's picture · only you see these buttons" : "Only you see this · the picture goes to everyone"));
}
const INFO = new Map();
function itemInfo(uuid) {
  if (!uuid) return Promise.resolve(null);
  let p = INFO.get(uuid);
  if (!p) {
    p = call("item_info", { uuid }).catch(() => null).then((r) => { if (!r || !r.image) setTimeout(() => INFO.delete(uuid), 60000); return r; });
    INFO.set(uuid, p);
  }
  return p;
}
// A few lookups at a time, so scrolling a long list doesn't flood the wiki.
const thumbQueue = { busy: 0, jobs: [] };
function queueThumb(job) {
  thumbQueue.jobs.push(job);
  const pump = () => {
    while (thumbQueue.busy < 6 && thumbQueue.jobs.length) {
      const j = thumbQueue.jobs.shift();
      thumbQueue.busy++;
      j().finally(() => { thumbQueue.busy--; pump(); });
    }
  };
  pump();
}
const thumbSeen = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    thumbSeen.unobserve(e.target);
    const box = e.target, uuid = box.dataset.uuid;
    fastThumbs(box, "uuid:" + uuid, 160, () => queueThumb(async () => {
      const r = await itemInfo(uuid);
      const d = r && r.image ? await thumbPicture(r.image, 160) : null;
      if (d && box.isConnected) setKids(box, el("img", { src: d, alt: "", draggable: "false", decoding: "async" }));
    }));
  }
}, { rootMargin: "400px" });

const shipQueue = { busy: false, jobs: [] };
function queueShipThumb(job) {
  shipQueue.jobs.push(job);
  const pump = async () => {
    if (shipQueue.busy) return;
    shipQueue.busy = true;
    while (shipQueue.jobs.length) {
      const t0 = Date.now();
      await shipQueue.jobs.shift()().catch(() => {});
      if (Date.now() - t0 > 300) await new Promise((r) => setTimeout(r, 1100)); // went to the wiki: pace it
    }
    shipQueue.busy = false;
  };
  pump();
}
// Thumbnails already saved on this PC show at once, many per call, without
// waiting in the queues below (those are for pictures still to download).
const fastThumb = { boxes: [], timer: 0 };
function fastThumbs(box, key, px, slow) {
  fastThumb.boxes.push({ box, key, px, slow });
  if (fastThumb.timer) return;
  fastThumb.timer = setTimeout(async () => {
    const batch = fastThumb.boxes.splice(0);
    fastThumb.timer = 0;
    const byPx = {};
    for (const b of batch) (byPx[b.px] ||= []).push(b);
    for (const [px, list] of Object.entries(byPx)) {
      const got = await call("known_thumbs", { keys: list.map((b) => b.key), px: Number(px) }).catch(() => null);
      list.forEach((b, i) => {
        const f = got?.[i]?.[1];
        if (f) {
          if (b.box.isConnected) setKids(b.box, el("img", { src: f.startsWith("data:") ? f : T.core.convertFileSrc(f, "piimg"), alt: "", draggable: "false", decoding: "async" }));
        } else b.slow();
      });
    }
  }, 16);
}

const shipThumbSeen = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    shipThumbSeen.unobserve(e.target);
    const box = e.target, name = box.dataset.ship;
    fastThumbs(box, name, 320, () => queueShipThumb(async () => {
      if (!box.isConnected) return;
      const url = await call("ship_image", { name }).catch(() => "");
      const d = url ? await thumbPicture(url, 320) : null;
      if (d && box.isConnected) setKids(box, el("img", { src: d, alt: "", draggable: "false" }));
    }));
  }
}, { rootMargin: "400px" });

// Group paint/color editions under their base item: "P4-AR Rifle Blacklist" and
// "P4-AR Rifle Boneyard" become one "P4-AR Rifle" tile with editions inside.
const KIND_WORD = /^(rifle|pistol|smg|shotgun|lmg|launcher|railgun|knife|blade|core|helmet|arms|legs|backpack|undersuit|armor|armour|gloves|boots|jacket|pants|shirt|hat|mask|magazine|battery|grenade|suit|vest|torso|sight|scope|barrel|compensator|suppressor|flashlight|laser|canister)$/i;
function editionBase(name, allNames) {
  const w = name.trim().split(/\s+/);
  let k = -1;
  w.forEach((x, i) => { if (KIND_WORD.test(x.replace(/[(),.]/g, ""))) k = i; });
  if (k >= 0) {
    let end = k + 1;
    if (w[end] && w[end].startsWith("(")) { while (end < w.length && !w[end].endsWith(")")) end++; end++; }
    return w.slice(0, Math.min(end, w.length)).join(" ");
  }
  // No item-type word: the shortest other name this one starts with.
  let best = name;
  for (const n of allNames) if (n !== name && name.startsWith(n + " ") && n.length < best.length) best = n;
  return best;
}
function groupEditions(items) {
  const names = items.map((x) => x.name.trim());
  const groups = new Map();
  for (const x of items) {
    let base = editionBase(x.name, names);
    if (/^\d+$/.test(x.name.trim().slice(base.length).trim())) base = x.name.trim(); // "Mk 2" style numbers are models, not paints
    const key = (x.company_name || "") + "|" + base.toLowerCase();
    if (!groups.has(key)) groups.set(key, { base, maker: x.company_name || "", editions: [] });
    const rest = x.name.trim().slice(base.length).trim();
    groups.get(key).editions.push({ x, label: rest || "Standard" });
  }
  return [...groups.values()].map((g) => {
    g.editions.sort((a, b) => (a.label === "Standard" ? -1 : b.label === "Standard" ? 1 : a.label.localeCompare(b.label, undefined, { numeric: true })));
    g.thumbUuid = (g.editions.find((e) => e.x.uuid) || {}).x?.uuid || "";
    return g;
  }).sort((a, b) => a.base.localeCompare(b.base, undefined, { numeric: true }));
}

function dbPriceTable(title, rows, key, asc) {
  rows = (rows || []).filter((r) => r[key] > 0).sort((a, b) => asc ? a[key] - b[key] : b[key] - a[key]);
  return el("div", { class: "card flush" },
    el("h2", {}, title),
    rows.length
      ? el("table", {},
          el("thead", {}, el("tr", {}, el("th", {}, "Location"), el("th", { class: "num" }, "Price"), el("th", { class: "num" }, "Updated"))),
          el("tbody", {}, rows.map((r) => el("tr", {},
            el("td", {}, locParts(r)),
            el("td", { class: "num" }, fmt(r[key]) + " aUEC"),
            el("td", { class: "num faint" }, r.date_modified ? ago(r.date_modified * 1000) : "")))))
      : el("div", { class: "empty" }, "No reported prices."));
}

// ---------------------------------------------------------------------------
// Database › Lookup: every ship, ship part, weapon, armor piece, outfit and
// gadget on one page. Seven tiles pick where to look; the search under them
// looks everywhere. Ships and vehicles come from UEX (with Wikelo's list from
// the Star Citizen Wiki), items from UEX's categories and the Wiki. The
// Bastion team's edits (name, text, stats, editions, places, pictures, and
// entries the sources don't have yet) come from Bastion's server and show
// for everyone over that data. Each thing opens in its own tab.
// ---------------------------------------------------------------------------
const LK_TILES = [
  ["ships", "Ships", "M12 2.5L14 8L21 11.5L14 12.8L13 19.5L11 19.5L10 12.8L3 11.5L10 8Z M10.5 21.5H13.5"],
  ["parts", "Ship parts", "M12 8.5a3.5 3.5 0 1 0 0.01 0Z M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"],
  ["weapons", "Weapons", "M2 10H16L21 9V12L16 13H11L9 17H6.5L7.5 13H2Z M8 10V8H13V10"],
  ["armor", "Armor", "M12 2.5L19 5.5V11C19 16 16 19.5 12 21.5C8 19.5 5 16 5 11V5.5Z M12 2.5V21.5 M5 10H19"],
  ["clothing", "Clothing", "M8 3L12 5.5L16 3L21 7.5L18.5 10V21H5.5V10L3 7.5Z M12 5.5V21"],
  ["gear", "Gear", "M8 6V4.5C8 3.7 8.7 3 9.5 3H14.5C15.3 3 16 3.7 16 4.5V6 M4 6H20V20H4Z M12 10V16M9 13H15"],
  ["misc", "Misc", "M4 4H10.5V10.5H4Z M13.5 4H20V10.5H13.5Z M4 13.5H10.5V20H4Z M13.5 13.5H20V20H13.5Z"],
];
// Which tile a UEX category (or a Wiki item kind) belongs on.
function lkTileOf(text) {
  const s = String(text || "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  if (/liver|paint|decor|flair|poster|trophy|plant|figurine|hangar/.test(s)) return "misc";
  if (/vehicle|\bship|cooler|power ?plant|shield gen|quantum|radar|turret|missile|torpedo|\bbomb|mining (laser|module|head)|salvage|tractor|fuel|life support|countermeasure|\bemp\b|qed|jump drive|flight blade/.test(s)) return "parts";
  if (/undersuit|armou?r|helmet/.test(s)) return "armor";
  if (/weapon|\bgun|rifle|pistol|smg|shotgun|sniper|launcher|grenade|knife|melee|magazine|ammo|attachment|optic|barrel|scope|compensator|suppressor/.test(s)) return "weapons";
  if (/cloth|jacket|shirt|pants|legwear|footwear|shoe|boot|\bhat|glove|eyewear|coat|dress|hoodie/.test(s)) return "clothing";
  if (/medic|med ?pen|food|drink|tool|gadget|multi|utility|backpack|container|consumable|flare|beacon|hack|tractor beam/.test(s)) return "gear";
  return "misc";
}
// Ship editions with their own names: Teach's Specials, Executive, Wikelo…
const LK_SPECIAL = /teach|executive|wikelo|best in show|\bedition\b|\bpirate\b|citizencon|emerald|\bwb\b/i;
const lkKind = (name) => /teach/i.test(name) ? "Teach's Special" : /executive/i.test(name) ? "Executive" : /wikelo/i.test(name) ? "Wikelo"
  : /best in show/i.test(name) ? "Best in Show" : /pirate/i.test(name) ? "Pirate" : "Special edition";
const LK = { edits: null, at: 0, bps: null, edit: false };
// A stroked SVG icon from one path.
function lkIcon(d, px, sw = 2) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: px, height: px, fill: "none", stroke: "currentColor", "stroke-width": sw, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, String(v));
  const path = document.createElementNS(NS, "path"); path.setAttribute("d", d); svg.append(path);
  return svg;
}
const lkShipKey = (v) => "ship:" + normName(v.name_full || v.name);
const lkItemKey = (x) => "item:" + (x.uuid ? String(x.uuid).toLowerCase() : normName(x.name));
const lkE = (key) => (LK.edits && LK.edits[key]) || {};
async function lkLoadEdits(force) {
  if (!force && LK.edits && Date.now() - LK.at < 10 * 60e3) return LK.edits;
  LK.edits = await call("lookup_edits").catch(() => LK.edits || {}) || {};
  LK.at = Date.now();
  return LK.edits;
}
async function lkLoadBps() {
  if (!LK.bps) LK.bps = ((await call("blueprints").catch(() => null)) || {}).items || [];
  return LK.bps;
}
// The blueprint that makes this item, if any.
const lkBp = (name) => (LK.bps || []).find((b) => normName(b.name) === normName(name));
function lkOpenBp(b) {
  BP.mode = "craft"; BP.sel = b.uuid; BP.view = "detail";
  go("blueprints");
}
// A picture id for a ship (item pictures are kept by game id; ships use one
// made from their name, so Bastion's server can keep their pictures too).
async function lkShipPicId(name) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("bastion-ship:" + normName(name)));
  const h = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
async function lkSave(key, data) {
  const clean = JSON.parse(JSON.stringify(data, (k, v) => (v === "" || (Array.isArray(v) && !v.length) ? undefined : v)));
  const saved = await call("lookup_edit_save", { key, data: Object.keys(clean).length ? clean : null });
  await lkLoadEdits(true);
  return saved;
}
// What a page carries from the Bastion team: a note box, extra stats and places.
function lkExtras(key) {
  const E = lkE(key);
  const places = E.places || [];
  return [
    E.note ? el("div", { class: "lk-note" }, el("b", {}, "From Bastion: "), el("span", {}, E.note)) : null,
    places.length ? el("div", { class: "card flush" }, el("h2", {}, "Other ways to get it"),
      el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "How"), el("th", {}, "Where"), el("th", { class: "num" }, "Price or cost"))),
        el("tbody", {}, places.map((p) => el("tr", {}, el("td", {}, p.how || ""), el("td", {}, p.where || ""), el("td", { class: "num" }, p.price || "")))))) : null,
  ];
}
const lkEditButton = (open) => (canAdmin() ? el("button", { class: "lk-editbtn", onclick: open, title: "Only you see this: changes show for everyone" },
  lkIcon("M4 20h4L19 9l-4-4L4 16z M14 6l4 4", 15), "Edit page") : null);

// Old names: Database › Ships and Database › Shop open Lookup on their tile.
PAGES.lookup = () => dbPage();
PAGES.dbships = () => { S.db.tile = "ships"; return dbPage(); };
PAGES.shop = () => { if (S.db.tile === "ships") S.db.tile = "weapons"; return dbPage(); };
PAGES.database = PAGES.lookup;

function dbPage() {
  const D = S.db;
  D.tile ||= "ships";
  D.sub ||= {};
  const tabsBar = el("div", { class: "db-tabs", role: "tablist" });
  const body = el("div");

  const openItem = (it) => {
    if (!D.tabs.some((t) => t.id === it.id)) D.tabs.push(it);
    D.active = it.id;
    show();
    document.querySelector(".db-tabs")?.scrollIntoView({ block: "nearest" });
  };
  const closeTab = (id) => {
    D.tabs = D.tabs.filter((t) => t.id !== id);
    if (D.active === id) D.active = "browse";
    show();
  };
  if (D.active !== "browse" && !D.tabs.some((t) => t.id === D.active)) D.active = "browse";
  const drawTabs = () => setKids(tabsBar,
    el("button", { class: "db-tab" + (D.active === "browse" ? " on" : ""), role: "tab", onclick: () => { D.active = "browse"; show(); } }, "☰  Browse"),
    D.tabs.map((t) => el("div", { class: "db-tab" + (D.active === t.id ? " on" : "") + (t.kind === "edit" ? " edit" : "") },
      el("button", { class: "db-tab-open", role: "tab", title: t.name, onclick: () => { D.active = t.id; show(); } }, t.kind === "edit" ? "✎ " + t.name : t.name),
      el("button", { class: "db-tab-x", "aria-label": "Close " + t.name, onclick: () => closeTab(t.id) }, "×"))));
  const show = () => {
    drawTabs();
    const t = D.tabs.find((x) => x.id === D.active);
    setKids(body, !t ? browse() : t.kind === "ship" ? shipPage(t) : t.kind === "edit" ? editPage(t) : t.kind === "extra" ? extraPage(t) : itemView(t));
  };
  const openShip = (v) => openItem({ id: "s" + (v.id ?? normName(v.name_full || v.name)), kind: "ship", ship: v, name: lkE(lkShipKey(v)).name || v.name_full || v.name });
  const openEdit = (key, base) => openItem({ id: "e:" + key, kind: "edit", key, base, name: base.name });

  // ---- Browse: tiles, search, categories on the left, the list ----
  const browse = () => {
    const tiles = el("div", { class: "lk-tiles", role: "tablist", "aria-label": "What to look up" });
    const q = el("input", { class: "lk-search", type: "search", value: D.lq || "", placeholder: "Search every ship, part, weapon, armor, outfit and gadget…", "aria-label": "Search everything" });
    const searchLab = el("div", { class: "label" }, "Search everything");
    const tree = el("div", { class: "card db-tree" }, el("div", { class: "empty" }, "Loading…"));
    const listHead = el("div", { class: "db-list-head" });
    const list = el("div", { class: "db-list" }, el("div", { class: "empty" }, "Loading…"));
    const editBar = el("div");
    let cats = [], vehicles = [], hits = null, items = [], seq = 0;

    const adminEdit = () => canAdmin() && LK.edit;
    const visible = (key) => adminEdit() || !lkE(key).hide;
    const inHangar = (v) => (S.fleet.owned || []).some((o) => normName(o.name) === normName(v.name_full || v.name));
    const special = (v) => LK_SPECIAL.test(v.name_full || v.name);
    const ground = (v) => /ground|vehicle/i.test(v.type || "") && !/ship/i.test(v.type || "") || v.is_ground_vehicle === 1;
    const extras = () => Object.entries(LK.edits || {}).filter(([k, e]) => k.startsWith("extra:") && e && e.name).map(([k, e]) => ({ key: k, ...e }));
    // Other editions of a base ship (UEX's, plus ones the team added).
    const editionsOf = (v) => {
      const base = normName(v.name_full || v.name);
      const fromUex = vehicles.filter((x) => x !== v && special(x) && normName(x.name_full || x.name).startsWith(base + " ")).map((x) => lkKind(x.name_full || x.name));
      const fromEdits = (lkE(lkShipKey(v)).editions || []).map((e) => e.kind || e.name);
      return [...new Set([...fromUex, ...fromEdits])];
    };

    const shipSubs = () => [["all", "All ships"], ["special", "Special editions"], ["wikelo", "Wikelo rewards"], ["hangar", "In your hangar"], ["ground", "Ground vehicles"]];
    const makers = () => [...new Set(vehicles.map((x) => x.company_name || "Other"))].sort();
    const tileCats = (t) => cats.filter((c) => lkTileOf(`${c.section} ${c.name}`) === t);

    // Rows: one button per thing, with a Blueprint link and (editing) Edit.
    const row = ({ key, name, maker, thumb, badges = [], open, bp, edit, sub }) => {
      const E = lkE(key);
      const hidden = E.hide;
      return el("div", { class: "lk-row" + (hidden ? " hid" : "") },
        el("button", { class: "db-row grow", onclick: open },
          thumb,
          el("span", { class: "grow", style: "min-width:0" },
            el("span", { class: "db-name" }, E.name || name),
            el("span", { class: "db-maker" }, E.maker || maker || ""),
            sub && sub.length ? el("span", { class: "lk-eds" }, sub) : null),
          badges,
          adminEdit() && Object.keys(E).length ? el("span", { class: "badge amber", title: "Changed for Bastion" }, hidden ? "Hidden" : "Edited") : null,
          el("span", { class: "faint" }, "›")),
        bp ? el("button", { class: "lk-bp", title: bp.owned ? "You own this blueprint" : "Blueprint: not owned yet", onclick: () => lkOpenBp(bp) },
          lkIcon("M4 4H16L20 8V20H4Z M8 9H14M8 13H16", 14), "Blueprint") : null,
        adminEdit() && edit ? el("button", { class: "lk-editbtn small", onclick: edit, "aria-label": "Edit " + name }, "Edit") : null);
    };
    const shipThumb = (v) => {
      const box = el("div", { class: "db-thumb wide" }, el("span", { class: "db-thumb-ph" }));
      const E = lkE(lkShipKey(v));
      if (E.pic) thumbPicture(E.pic, 320).then((d) => { if (d && box.isConnected) setKids(box, el("img", { src: d, alt: "", draggable: "false" })); });
      else { box.dataset.ship = v.name || v.name_full; shipThumbSeen.observe(box); }
      return box;
    };
    const itemThumb = (uuid) => {
      const box = el("div", { class: "db-thumb" }, el("span", { class: "db-thumb-ph" }));
      if (uuid) { box.dataset.uuid = uuid; thumbSeen.observe(box); }
      return box;
    };
    const shipRow = (v) => {
      const key = lkShipKey(v), w = wikeloFor(v).length, eds = special(v) ? [] : editionsOf(v);
      return row({ key, name: v.name_full || v.name, maker: v.company_name, thumb: shipThumb(v), open: () => openShip(v),
        sub: eds.length ? [el("span", {}, "Also:"), " ", el("span", { "data-no-tr": "" }, eds.join(" · "))] : "",
        badges: [special(v) ? el("span", { class: "badge blue" }, lkKind(v.name_full || v.name)) : null, w ? el("span", { class: "badge amber" }, "Wikelo") : null, inHangar(v) ? el("span", { class: "badge green" }, "Hangar") : null],
        edit: () => openEdit(key, { kind: "ship", name: v.name_full || v.name, maker: v.company_name || "", role: v.role || v.type || "", ship: v }) });
    };
    const extraRow = (x) => row({ key: x.key, name: x.name, maker: x.maker, thumb: x.kind === "ship" ? shipThumb({ name: x.name }) : itemThumb(""),
      badges: [el("span", { class: "badge" }, x.edition || "Added by Bastion")], open: () => openItem({ id: x.key, kind: "extra", key: x.key, name: x.name }),
      edit: () => openEdit(x.key, { kind: x.kind || "item", name: x.name, extra: true }) });
    const groupRow = (g, catLabel) => {
      const x0 = g.editions[0].x, key = lkItemKey(x0), n = g.editions.length;
      const id = "g:" + g.maker + "|" + g.base;
      return row({ key, name: g.base, maker: g.maker, thumb: itemThumb(g.thumbUuid), bp: lkBp(g.base) || lkBp(x0.name),
        badges: [n > 1 ? el("span", { class: "badge", title: g.editions.map((e) => e.label).join(", ") }, `${n} editions`) : null],
        open: () => openItem({ id, kind: "item", group: g, sel: 0, name: lkE(key).name || g.base, cat: catLabel }),
        edit: () => openEdit(key, { kind: "item", name: g.base, maker: g.maker, uuid: x0.uuid, item: x0 }) });
    };

    const drawTiles = () => {
      const searching = !!hits;
      setKids(tiles, LK_TILES.map(([id, name, d]) => {
        const n = searching ? hits.filter((h) => h.tile === id).length : null;
        const on = searching ? D.only === id : D.tile === id;
        return el("button", { class: "lk-tile" + (on ? " on" : "") + (searching && !n ? " dim" : ""), role: "tab", "aria-selected": String(on),
          onclick: () => {
            if (searching) D.only = D.only === id ? null : id;
            else {
              D.tile = id; D.only = null;
              if (id !== "ships" && !D.sub[id]) { const first = tileCats(id).sort((a, b) => a.section.localeCompare(b.section) || a.name.localeCompare(b.name))[0]; if (first) D.sub[id] = first.id; }
            }
            drawAll();
          } },
          lkIcon(d, 40, 1.5),
          el("b", {}, name),
          el("span", { class: "mono faint" }, searching ? (n === 1 ? "1 match" : `${n} matches`) : ""));
      }));
      setKids(searchLab, searching ? (D.only ? [el("span", {}, LK_TILES.find((t) => t[0] === D.only)[1]), " · ", el("span", {}, "click the tile again to search everything")] : [el("span", {}, "Searching everything"), " · ", el("span", {}, "click a tile to look in one place")]) : "Search everything");
    };

    const drawTree = () => {
      if (hits) return setKids(tree, el("div", { class: "db-sec", style: "cursor:default" }, "Search"), el("div", { class: "empty", style: "text-align:left;padding:6px 10px" }, "Results from every tile. Clear the search to browse."));
      if (D.tile === "ships") {
        const cur = D.sub.ships || "all";
        const pick = (k) => { D.sub.ships = k; drawTree(); drawList(); };
        return setKids(tree,
          shipSubs().map(([k, l]) => el("button", { class: "db-cat top" + (cur === k ? " on" : ""), onclick: () => pick(k) }, l)),
          el("div", { class: "db-sec", style: "cursor:default" }, "Manufacturers"),
          makers().map((m) => el("button", { class: "db-cat" + (cur === "m:" + m ? " on" : ""), onclick: () => pick("m:" + m) }, m)));
      }
      const tc = tileCats(D.tile);
      const sections = [...new Set(tc.map((c) => c.section))].sort();
      D.open ||= {};
      if (sections.length && !sections.some((x) => D.open[x])) D.open[sections[0]] = true;
      const cur = D.sub[D.tile];
      const extrasHere = extras().filter((x) => x.kind !== "ship" && (x.tile || "misc") === D.tile);
      setKids(tree,
        sections.map((sec) => [
          sections.length > 1 ? el("button", { class: "db-sec", onclick: () => { D.open[sec] = !D.open[sec]; drawTree(); } }, (D.open[sec] ? "▾ " : "▸ ") + sec) : null,
          D.open[sec] || sections.length === 1 ? tc.filter((c) => c.section === sec).sort((a, b) => a.name.localeCompare(b.name)).map((c) =>
            el("button", { class: "db-cat" + (cur === c.id ? " on" : ""), onclick: () => { D.sub[D.tile] = c.id; drawTree(); drawList(); } }, c.name)) : null]),
        extrasHere.length ? el("button", { class: "db-cat top" + (cur === "extras" ? " on" : ""), onclick: () => { D.sub[D.tile] = "extras"; drawTree(); drawList(); } }, "Added by Bastion") : null,
        !tc.length && !extrasHere.length ? el("div", { class: "empty" }, "Nothing here yet.") : null);
    };

    const drawList = async () => {
      const my = ++seq;
      if (hits) {
        const shown = hits.filter((h) => !D.only || h.tile === D.only);
        setKids(listHead, el("div", { class: "label" }, "Search"), el("div", { class: "db-cat-title" }, el("span", {}, shown.length === 1 ? "1 match" : `${shown.length} matches`), " · ", el("span", { "data-no-tr": "" }, `“${D.lq.trim()}”`)));
        return setKids(list, shown.length ? shown.map((h) => h.row()) : el("div", { class: "empty" }, "Nothing matches. Search looks at names and makers in every tile."));
      }
      if (D.tile === "ships") {
        const f = D.sub.ships || "all";
        const label = f.startsWith("m:") ? f.slice(2) : shipSubs().find((x) => x[0] === f)[1];
        let shown = vehicles.filter((v) => visible(lkShipKey(v)) && (f === "all" ? !special(v) : f === "special" ? special(v) : f === "wikelo" ? wikeloFor(v).length : f === "hangar" ? inHangar(v) : f === "ground" ? ground(v) : (v.company_name || "Other") === f.slice(2)));
        const added = extras().filter((x) => x.kind === "ship" && (f === "all" || (f === "special" && x.edition)));
        setKids(listHead, el("div", { class: "label" }, "Ships and vehicles"), el("div", { class: "db-cat-title" }, `${label} · ${shown.length + added.length}`));
        return setKids(list, shown.length || added.length ? [...shown.map(shipRow), ...added.map(extraRow)] : el("div", { class: "empty" }, f === "hangar" ? "No ships in your hangar list yet." : "No ships here."));
      }
      const cid = D.sub[D.tile];
      if (cid === "extras") {
        const xs = extras().filter((x) => x.kind !== "ship" && (x.tile || "misc") === D.tile);
        setKids(listHead, el("div", { class: "label" }, LK_TILES.find((t) => t[0] === D.tile)[1]), el("div", { class: "db-cat-title" }, `Added by Bastion · ${xs.length}`));
        return setKids(list, xs.map(extraRow));
      }
      const c = cats.find((x) => x.id === cid);
      if (!c) { setKids(listHead); return setKids(list, el("div", { class: "empty" }, "Pick a category on the left.")); }
      setKids(listHead, el("div", { class: "label" }, c.section), el("div", { class: "db-cat-title" }, c.name));
      loading(list);
      try {
        items = ((await uexCached("items", { id_category: String(c.id) })) || []).slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        if (my !== seq) return;
        const groups = groupEditions(items).filter((g) => visible(lkItemKey(g.editions[0].x)));
        setKids(listHead, el("div", { class: "label" }, c.section), el("div", { class: "db-cat-title" }, `${c.name} · ${groups.length}`));
        setKids(list, groups.length ? groups.map((g) => groupRow(g, `${c.section} › ${c.name}`)) : el("div", { class: "empty" }, "No items in this category."));
      } catch (e) { if (my === seq) setKids(list, el("div", { class: "empty" }, String(e))); }
    };

    // Search: ships (UEX), items (the Wiki's list), and the team's added entries.
    const runSearch = async () => {
      const text = (D.lq || "").trim();
      if (!text) { hits = null; D.only = null; return drawAll(); }
      const my = ++seq, ql = text.toLowerCase();
      const found = await call("search_items", { query: text, limit: 50 }).catch(() => []);
      if (my !== seq) return;
      const has = (s) => String(s || "").toLowerCase().includes(ql);
      const out = [];
      for (const v of vehicles) if (visible(lkShipKey(v)) && (has(v.name_full || v.name) || has(v.company_name) || has(lkE(lkShipKey(v)).name))) out.push({ tile: "ships", name: v.name_full || v.name, row: () => shipRow(v) });
      for (const it of found || []) {
        const key = lkItemKey(it);
        if (!visible(key)) continue;
        out.push({ tile: lkTileOf(it.kind || it.name), name: it.name, row: () => row({ key, name: it.name, maker: it.manufacturer, thumb: itemThumb(it.uuid), bp: lkBp(it.name),
          badges: [el("span", { class: "badge" }, LK_TILES.find((t) => t[0] === lkTileOf(it.kind || it.name))[1])],
          open: () => openItem({ id: "u:" + it.uuid, kind: "item", item: { name: it.name, company_name: it.manufacturer, uuid: it.uuid }, name: lkE(key).name || it.name, cat: it.kind ? it.kind.replace(/([a-z])([A-Z])/g, "$1 $2") : "" }),
          edit: () => openEdit(key, { kind: "item", name: it.name, maker: it.manufacturer || "", uuid: it.uuid, item: { name: it.name, uuid: it.uuid } }) }) });
      }
      for (const x of extras()) if (has(x.name) || has(x.maker)) out.push({ tile: x.kind === "ship" ? "ships" : x.tile || "misc", name: x.name, row: () => extraRow(x) });
      const rank = (n) => (n.toLowerCase().startsWith(ql) ? 0 : 1);
      hits = out.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
      if (D.only && !hits.some((h) => h.tile === D.only)) D.only = null;
      drawAll();
    };
    let tmr = 0;
    q.addEventListener("input", () => { D.lq = q.value; clearTimeout(tmr); tmr = setTimeout(runSearch, 220); });
    q.addEventListener("keydown", (e) => { if (e.key === "Escape" && q.value) { e.stopPropagation(); q.value = ""; D.lq = ""; runSearch(); } });

    const drawEditBar = () => setKids(editBar, adminEdit() ? el("div", { class: "lk-editbar" },
      el("b", {}, "Edit mode"),
      el("span", { class: "grow" }, "Edit on any row changes its name, text, stats, editions, places and pictures. Changes show for everyone, over the Wiki's own data."),
      el("button", { class: "small", onclick: () => {
        const tile = hits ? (D.only || "misc") : D.tile;
        const key = "extra:" + Math.random().toString(36).slice(2, 10);
        openEdit(key, { kind: tile === "ships" ? "ship" : "item", tile, name: "New entry", extra: true });
      } }, "+ Add something missing"),
      el("button", { class: "small ghost", onclick: () => openItem({ id: "e:history", kind: "edit", key: null, base: { name: "All changes" }, name: "All changes" }) }, "All changes")) : null);
    const drawAll = () => { drawTiles(); drawTree(); drawList(); drawEditBar(); };

    Promise.all([uexCached("categories"), uexCached("vehicles"), loadWikelo(), lkLoadEdits(), lkLoadBps()]).then(([c, v]) => {
      cats = (c || []).filter((x) => x.type === "item");
      vehicles = (v || []).slice().sort((a, b) => (a.name_full || a.name).localeCompare(b.name_full || b.name, undefined, { numeric: true }));
      S.vehicles = vehicles;
      if (D.tile !== "ships" && !D.sub[D.tile]) { const first = tileCats(D.tile).sort((a, b) => a.section.localeCompare(b.section) || a.name.localeCompare(b.name))[0]; if (first) D.sub[D.tile] = first.id; }
      if (D.lq) runSearch(); else drawAll();
    }).catch((e) => setKids(list, el("div", { class: "empty" }, String(e))));
    drawTiles();

    return el("div", { class: "lk" },
      tiles,
      el("label", { class: "lk-searchwrap" }, searchLab, q),
      editBar,
      el("div", { class: "db-browse" },
        tree,
        el("div", { class: "card flush db-items" },
          el("div", { class: "row", style: "padding:14px 16px;border-bottom:1px solid var(--line)" }, el("div", { class: "grow" }, listHead)),
          list,
          el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1));padding:8px 16px;border-top:1px solid var(--line)" },
            "Pictures and stats: Star Citizen Wiki, plus the Bastion team's edits · Prices: UEX Corp · Wikelo list: Star Citizen Wiki · Click anything to open it in its own tab"))));
  };

  // ---- A ship's tab: the existing page, plus the team's edits ----
  const shipPage = (t) => {
    const v = t.ship, key = lkShipKey(v), E = lkE(key);
    const vv = { ...v, name_full: E.name || v.name_full || v.name, company_name: E.maker || v.company_name, role: E.role || v.role, _pic: E.pic, _desc: E.desc, _stats: E.stats };
    const related = (S.vehicles || []).filter((x) => x !== v && normName(x.name_full || x.name).startsWith(normName(v.name_full || v.name) + " "));
    const eds = [...related.map((x) => ({ name: x.name_full || x.name, kind: lkKind(x.name_full || x.name), v: x })), ...(E.editions || [])];
    return el("div", { class: "grid" },
      el("div", { class: "row", style: "justify-content:flex-end;gap:8px" }, lkEditButton(() => openEdit(key, { kind: "ship", name: v.name_full || v.name, maker: v.company_name || "", role: v.role || v.type || "", ship: v }))),
      shipDetail(vv),
      eds.length ? el("div", { class: "card" }, el("h2", {}, "Editions"),
        el("div", { class: "lk-edlist" }, eds.map((e) => el("button", { class: "lk-ed", disabled: !e.v, onclick: () => e.v && openShip(e.v) },
          el("b", {}, e.name), el("span", { class: "faint" }, [e.kind, e.diff].filter(Boolean).join(" · ")))))) : null,
      lkExtras(key));
  };

  // ---- Something the team added that the sources don't have ----
  const extraPage = (t) => {
    const E = lkE(t.key);
    const box = el("div", { class: "db-pic" }, el("span", { class: "db-thumb-ph" }));
    if (E.pic) picture(E.pic).then((d) => { if (d && box.isConnected) setKids(box, el("img", { src: d, alt: E.name || "", draggable: "false" })); });
    const stats = Object.entries(E.stats || {});
    return el("div", { class: "grid" },
      el("div", { class: "card db-head" },
        el("div", { class: "row", style: "align-items:flex-start;gap:18px;flex-wrap:wrap" },
          box,
          el("div", { class: "grow", style: "min-width:240px" },
            el("div", { class: "label" }, [E.kind === "ship" ? "Ships" : (LK_TILES.find((x) => x[0] === E.tile) || [0, "Misc"])[1], E.edition].filter(Boolean).join(" › ")),
            el("div", { class: "db-title" }, E.name || t.name),
            el("div", { class: "sub", style: "margin:0" }, [E.maker, E.role].filter(Boolean).join(" · ")),
            el("span", { class: "badge", style: "margin-top:8px" }, "Added by Bastion"),
            E.desc ? el("div", { class: "db-desc" }, E.desc) : null),
          lkEditButton(() => openEdit(t.key, { kind: E.kind || "item", name: E.name, extra: true }))),
        stats.length ? el("div", { class: "db-stats" }, stats.map(([k, val]) => el("div", { class: "db-stat" }, el("div", { class: "v" }, val), el("div", { class: "label" }, k)))) : null),
      lkExtras(t.key));
  };

  // ---- The editor (admin) ----
  const editPage = (t) => {
    if (!t.key) return historyView(null);
    const base = t.base, E0 = lkE(t.key);
    t.draft ||= JSON.parse(JSON.stringify(E0));
    const d = t.draft;
    if (base.extra) { d.kind ||= base.kind; d.tile ||= base.tile || (base.kind === "ship" ? "ships" : "misc"); if (!d.name && base.name !== "New entry") d.name = base.name; }
    d.stats ||= {}; d.editions ||= []; d.places ||= [];
    t.tab ||= "Details";
    const wrap = el("div", { class: "grid" });
    const field = (label, k, opts = {}) => {
      const inp = el(opts.area ? "textarea" : "input", { value: d[k] || "", placeholder: opts.ph || "", rows: opts.area ? 4 : undefined, oninput: (e) => { d[k] = e.target.value; } });
      if (opts.area) inp.value = d[k] || "";
      return el("label", { class: "lk-field" + (opts.wide ? " wide" : "") }, el("span", { class: "label" }, label), inp, opts.wiki ? el("span", { class: "faint lk-wiki" }, el("span", {}, "Wiki:"), " ", el("span", { "data-no-tr": "" }, opts.wiki)) : null);
    };
    const check = (label, k) => el("label", { class: "row", style: "gap:8px" }, el("input", { type: "checkbox", checked: !!d[k], onchange: (e) => { d[k] = e.target.checked; } }), label);
    const listEditor = (arr, cols, blank, addLabel) => {
      const box = el("div", { class: "lk-list" });
      const draw = () => setKids(box, arr.map((r, i) => el("div", { class: "lk-lrow" },
        cols.map(([k, ph, opts]) => opts ? el("select", { "aria-label": ph, onchange: (e) => { r[k] = e.target.value; } }, opts.map((o) => el("option", { value: o, selected: (r[k] || opts[0]) === o }, o)))
          : el("input", { value: r[k] || "", placeholder: ph, "aria-label": ph, oninput: (e) => { r[k] = e.target.value; } })),
        el("button", { class: "small ghost", "aria-label": "Remove", onclick: () => { arr.splice(i, 1); draw(); } }, "Remove"))),
        el("button", { class: "small", onclick: () => { arr.push({ ...blank }); draw(); } }, addLabel));
      draw();
      return box;
    };
    const tabs = base.extra ? ["Details", "Stats", "Where to get it", "Picture", "History"] : base.kind === "ship" ? ["Details", "Stats", "Editions", "Where to get it", "Picture", "History"] : ["Details", "Stats", "Where to get it", "Picture", "History"];
    const panel = () => {
      if (t.tab === "Details") return el("div", { class: "card lk-form" },
        field("Name shown", "name", { wiki: base.extra ? "" : base.name, ph: base.extra ? "Its name" : base.name }),
        field("Maker", "maker", { wiki: base.extra ? "" : base.maker, ph: base.maker || "" }),
        base.kind === "ship" || base.extra ? field(base.kind === "ship" ? "Role" : "Type", "role", { wiki: base.role || "", ph: base.role || "" }) : null,
        base.extra ? el("label", { class: "lk-field" }, el("span", { class: "label" }, "Tile"),
          el("select", { onchange: (e) => { d.tile = e.target.value; d.kind = e.target.value === "ships" ? "ship" : "item"; } }, LK_TILES.map(([id, n]) => el("option", { value: id, selected: d.tile === id }, n)))) : null,
        base.extra && (d.kind === "ship") ? field("Edition (Teach's Special, Executive, Wikelo…)", "edition", { ph: "Leave empty for a standard ship" }) : null,
        field("Description", "desc", { area: true, wide: true, ph: base.extra ? "What it is" : "Leave empty to keep the Wiki's text" }),
        field("Your note on the page", "note", { wide: true, ph: "Shown in a box marked as from Bastion" }),
        el("div", { class: "lk-field wide" }, el("span", { class: "label" }, "Tags"), el("div", { class: "row", style: "gap:18px;flex-wrap:wrap" }, check("Hide from Lookup", "hide"), check("Pledge store only", "pledge"))));
      if (t.tab === "Stats") {
        const rows = Object.entries(d.stats).map(([k, v]) => ({ k, v }));
        const box = el("div", { class: "lk-list" });
        const sync = () => { d.stats = Object.fromEntries(rows.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v])); };
        const draw = () => setKids(box, rows.map((r, i) => el("div", { class: "lk-lrow" },
          el("input", { value: r.k, placeholder: "Stat (e.g. Cargo, SCM speed)", "aria-label": "Stat", oninput: (e) => { r.k = e.target.value; sync(); } }),
          el("input", { value: r.v, placeholder: "Value (e.g. 46 SCU)", "aria-label": "Value", oninput: (e) => { r.v = e.target.value; sync(); } }),
          el("button", { class: "small ghost", onclick: () => { rows.splice(i, 1); sync(); draw(); } }, "Remove"))),
          el("button", { class: "small", onclick: () => { rows.push({ k: "", v: "" }); draw(); } }, "+ Add a stat"));
        draw();
        return el("div", { class: "card" }, el("div", { class: "sub" }, base.extra ? "Stats shown on the page." : "Stats you set here show on the page in place of the Wiki's (same name) or next to them (a new one). Leave a stat out to keep the Wiki's value."), box);
      }
      if (t.tab === "Editions") return el("div", { class: "card" }, el("div", { class: "sub" }, "Editions UEX already lists show by themselves. Add the ones it doesn't have, like a Teach's Special or an Executive edition; each shows on this ship's page and in Special editions."),
        listEditor(d.editions, [["name", "Edition name"], ["kind", "Kind", ["Teach's Special", "Executive", "Wikelo", "Best in Show", "Pirate", "Other"]], ["diff", "What's different"]], { name: "", kind: "Teach's Special", diff: "" }, "+ Add an edition"));
      if (t.tab === "Where to get it") return el("div", { class: "card" }, el("div", { class: "sub" }, "Shop prices come from UEX by themselves. Add the places UEX doesn't know: Teach's, Executive hangars, Wikelo contracts, loot, events."),
        listEditor(d.places, [["how", "How", ["Shop", "Teach's Special", "Executive hangar", "Wikelo contract", "Loot", "Event", "Pledge store", "Other"]], ["where", "Where"], ["price", "Price or cost"]], { how: "Shop", where: "", price: "" }, "+ Add a place"));
      if (t.tab === "Picture") {
        if (base.kind === "item" && base.uuid && !base.extra) return el("div", { class: "card" }, el("div", { class: "sub" }, "Your picture replaces the Wiki's for everyone. Use your own screenshots."), itemPictureTools(base.uuid, base.name, false, () => {}));
        const input = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp", style: "display:none", onchange: async (e) => {
          const f = e.target.files && e.target.files[0]; e.target.value = "";
          if (!f) return;
          if (f.size > 20 * 1024 * 1024) return toast("That file is over 20 MB. Pick a smaller picture.", "error");
          try {
            toast("Uploading the picture…");
            const id = await lkShipPicId(t.key);
            d.pic = await call("item_picture_upload", { uuid: id, name: d.name || base.name, data: await shrinkToWebp(f) });
            toast("Picture uploaded. Save to put it on the page.", "good"); drawPanel();
          } catch (x) { toast(String(x), "error"); }
        } });
        const prev = el("div", { class: "db-pic" }, el("span", { class: "db-thumb-ph" }));
        if (d.pic) picture(d.pic).then((u) => { if (u && prev.isConnected) setKids(prev, el("img", { src: u, alt: "", draggable: "false" })); });
        return el("div", { class: "card" }, el("div", { class: "sub" }, "Your picture replaces the Wiki's for everyone. Use your own screenshots."),
          el("div", { class: "row", style: "gap:14px;align-items:flex-start;margin-top:10px" }, prev,
            el("div", { class: "grid", style: "gap:8px" }, input, el("button", { onclick: () => input.click() }, d.pic ? "Replace picture" : "Add picture"),
              d.pic ? el("button", { class: "ghost", onclick: () => { delete d.pic; drawPanel(); } }, "Use the Wiki's picture") : null)));
      }
      return historyView(t.key);
    };
    const panelBox = el("div");
    const drawPanel = () => setKids(panelBox, panel());
    const tabBar = el("div", { class: "lk-etabs", role: "tablist" });
    const drawTabs2 = () => setKids(tabBar, tabs.map((x) => el("button", { role: "tab", class: x === t.tab ? "on" : "", "aria-selected": String(x === t.tab), onclick: () => { t.tab = x; drawTabs2(); drawPanel(); } }, x)));
    drawTabs2(); drawPanel();
    const save = async () => {
      if (base.extra && !(d.name || "").trim()) return toast("Give it a name first.", "error");
      try {
        await lkSave(t.key, d);
        toast("Saved. Everyone sees it the next time Lookup loads.", "good");
        t.draft = null;
        // Back to the page it edits (open fresh, so it shows the changes), or the list.
        D.tabs = D.tabs.filter((x) => x.id !== t.id);
        const page = D.tabs.find((x) => (x.kind === "ship" && lkShipKey(x.ship) === t.key) || (x.kind === "extra" && x.key === t.key) || (x.kind === "item" && x.group && lkItemKey(x.group.editions[0].x) === t.key));
        if (page) page.name = d.name || page.name;
        D.active = page ? page.id : "browse";
        show();
      } catch (x) { toast(String(x), "error"); }
    };
    const revert = async () => {
      if (!confirm(base.extra ? `Delete ${d.name || "this entry"} from Lookup?` : `Put ${base.name} back to the Wiki's data? Your edits to it are removed (History can bring them back).`)) return;
      try { await lkSave(t.key, {}); toast(base.extra ? "Deleted" : "Back to the Wiki's data", "good"); closeTab(t.id); } catch (x) { toast(String(x), "error"); }
    };
    setKids(wrap,
      el("div", { class: "card lk-ehead" },
        el("div", { class: "grow" }, el("div", { class: "label" }, base.extra ? "Add to Lookup" : "Edit page"), el("div", { class: "db-title" }, (d.name || base.name)),
          el("div", { class: "sub", style: "margin:0" }, "What you change here shows for everyone using Bastion, over the Star Citizen Wiki's data. Needs two-step sign-in.")),
        Object.keys(E0).length ? el("button", { class: "ghost", onclick: revert }, base.extra ? "Delete entry" : "Use the Wiki's data") : null,
        el("button", { class: "ghost", onclick: () => { t.draft = null; closeTab(t.id); } }, "Discard"),
        el("button", { class: "primary", onclick: save }, "Save for everyone")),
      tabBar, panelBox);
    return wrap;
  };
  const historyView = (key) => {
    const box = el("div", { class: "card" }, el("div", { class: "empty" }, "Loading changes…"));
    call("lookup_edit_history", { key }).then((rows) => {
      const label = (k) => k.replace(/^(ship|item|extra):/, "");
      setKids(box, el("h2", {}, key ? "Changes to this page" : "All Lookup changes"),
        (rows || []).length ? el("div", { class: "lk-hist" }, rows.map((h) => el("div", { class: "lk-lrow" },
          el("span", { class: "mono faint" }, when(h.at)),
          el("b", {}, h.by || "Someone"),
          el("span", { class: "grow" }, (key ? "" : (h.after?.name || h.before?.name || label(h.key)) + ": ") + (h.after ? (h.before ? "Changed" : "Added") : "Put back to the Wiki's data")),
          el("button", { class: "small ghost", onclick: async () => { try { await call("lookup_edit_undo", { id: h.id }); await lkLoadEdits(true); toast("Undone", "good"); show(); } catch (x) { toast(String(x), "error"); } } }, "Undo")))) : el("div", { class: "empty" }, "No changes yet."));
    }).catch((x) => setKids(box, el("div", { class: "empty" }, String(x))));
    return box;
  };

  // ---- One item's tab ----
  const itemView = (t) => {
    if (!t.group) t.group = { base: t.item.name, maker: t.item.company_name || "", editions: [{ x: t.item, label: "Standard" }] };
    const eds = t.group.editions;
    const ed = eds[Math.min(t.sel || 0, eds.length - 1)];
    const x = ed.x;
    const key = lkItemKey(eds[0].x), E = lkE(key);
    const edToggle = eds.length > 1
      ? el("div", { class: "db-editions" },
          el("span", { class: "label", style: "margin-right:4px" }, "Edition"),
          eds.map((e, i) => el("button", { class: "db-ed" + (e === ed ? " on" : ""), onclick: () => { t.sel = i; show(); } }, e.label)))
      : null;
    const pic = el("div", { class: "db-pic" }, el("span", { class: "db-thumb-ph" }));
    const desc = el("div", { class: "db-desc" });
    const stats = el("div", { class: "db-stats" });
    const info = el("div", { class: "card db-info" }, el("div", { class: "empty" }, x.uuid ? "Loading details from the Star Citizen Wiki…" : "No game id for this item, so there are no Wiki details."));
    const prices = el("div", { class: "grid" }, el("div", { class: "card empty" }, "Loading prices…"));

    const picTools = el("div", {});
    itemInfo(x.uuid).then(async (r) => {
      const inf = r && r.info && typeof r.info === "object" ? r.info : null;
      if (r && r.image) picture(r.image).then((d) => { if (d) setKids(pic, el("img", { src: d, alt: x.name, draggable: "false" })); });
      setKids(picTools, itemPictureTools(x.uuid, x.name, !!(r && r.ours), () => show()));
      if (!inf) {
        if (E.desc) setKids(desc, E.desc);
        if (E.stats) setKids(stats, Object.entries(E.stats).map(([k, v]) => el("div", { class: "db-stat ours" }, el("div", { class: "v" }, v), el("div", { class: "label" }, k))));
        if (x.uuid) setKids(info, el("div", { class: "empty" }, "The Star Citizen Wiki has no details for this item yet."));
        return;
      }
      setKids(desc, E.desc || inf.desc || "");
      // The team's stats win over the Wiki's of the same name; new ones go after.
      const own = { ...(E.stats || {}) };
      const list = (inf.stats || []).map((s) => (own[s.label] != null ? (() => { const v = own[s.label]; delete own[s.label]; return { ...s, value: v, ours: true }; })() : s));
      for (const [k, v] of Object.entries(own)) list.push({ label: k, value: v, ours: true });
      setKids(stats, list.map((s) => el("div", { class: "db-stat" + (s.hi ? " hi" : "") + (s.ours ? " ours" : ""), title: s.ours ? "Set by the Bastion team" : null }, el("div", { class: "v" }, s.value), el("div", { class: "label" }, s.label))));
      setKids(info,
        (inf.chips || []).map((g) => el("div", {}, el("h2", {}, g.title), el("div", { class: "db-chips" }, g.items.map((c) => el("span", { class: "db-chip" }, c))))),
        (inf.details || []).length ? el("div", {}, el("h2", {}, "Details"),
          el("div", { class: "db-details" }, inf.details.map((d) => [el("span", { class: "muted" }, d.k), el("span", {}, d.v)]))) : null,
        el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1))" }, "Stats and picture: Star Citizen Wiki" + (inf.version ? " · " + inf.version : "")));
    });
    // Items found by search come from the Wiki and have no UEX id: find it by
    // the item's UUID first. Not on UEX: say so, not an error.
    const uexId = x.id != null && !String(x.id).startsWith("u:") ? Promise.resolve(x.id)
      : x.uuid ? uexQuiet("items", { uuid: x.uuid }).then((r) => (Array.isArray(r) ? r : r ? [r] : []).find((i) => i && i.id != null && i.uuid === x.uuid)?.id ?? null).catch(() => null)
      : Promise.resolve(null);
    uexId.then((id) => {
      if (id == null) return setKids(prices, el("div", { class: "card empty" }, "UEX doesn't list prices for this item yet."));
      return uexCached("items_prices", { id_item: String(id) }).then((rows) => {
        setKids(prices, dbPriceTable("Where to buy (cheapest first)", rows, "price_buy", true), dbPriceTable("Where to sell (best first)", rows, "price_sell", false));
      });
    }).catch((e) => setKids(prices, el("div", { class: "card empty" }, String(e))));

    return el("div", { class: "grid" },
      el("div", { class: "card db-head" },
        el("div", { class: "row", style: "align-items:flex-start;gap:18px;flex-wrap:wrap" },
          el("div", { style: "display:grid;gap:8px;justify-items:start" }, pic, picTools),
          el("div", { class: "grow", style: "min-width:240px" },
            el("div", { class: "label" }, t.cat || ""),
            el("div", { class: "db-title" }, E.name || t.group.base),
            el("div", { class: "sub", style: "margin:0" }, [x.company_name || "", eds.length > 1 ? ed.label + " edition" : ""].filter(Boolean).join(" · ")),
            edToggle,
            desc),
          el("div", { class: "grid", style: "gap:8px;justify-items:end" },
            el("button", { onclick: () => { D.active = "browse"; show(); } }, "Back to list"),
            lkBp(t.group.base) || lkBp(x.name) ? el("button", { class: "lk-bp", onclick: () => lkOpenBp(lkBp(t.group.base) || lkBp(x.name)) }, "Open blueprint") : null,
            lkEditButton(() => openEdit(key, { kind: "item", name: t.group.base, maker: x.company_name || "", uuid: eds[0].x.uuid, item: eds[0].x })))),
        stats),
      lkExtras(key),
      el("div", { class: "db-cols" }, info, prices));
  };

  show();
  return el("div", {},
    head("Lookup", "Every ship, ship part, weapon, armor piece, outfit and gadget: what it is, how it compares, where to get it",
      canAdmin() ? el("button", { class: LK.edit ? "lk-editbtn on" : "lk-editbtn", role: "switch", "aria-checked": String(!!LK.edit), title: "Only you see this: fix names, stats and pictures for everyone",
        onclick: () => { LK.edit = !LK.edit; D.active = "browse"; render(); } }, LK.edit ? "Editing · done" : "Edit (admin)") : null),
    tabsBar,
    body);
}

// ---------------------------------------------------------------------------
// Database › Keybinds: every action and default key, plus what you changed
// (the game's actionmaps.xml and exported layouts). Read-only.
// ---------------------------------------------------------------------------
S.kb = { data: null, loading: false, view: "list", device: "keyboard", mode: "all", q: "", sel: null, layout: 0, mapMode: "Flight", key: null, unset: false };
const KB_MODES = ["Flight", "On foot", "EVA", "Vehicles", "Mining & salvage", "Turrets", "Interface"];
const KB_COL = { move: "#4c8df6", land: "#d23545", qt: "#a77bf3", sys: "#3ccf8e", combat: "#f07a41", scan: "#f0b341", ui: "#9aabc8" };
const KB_CAT_NAME = { move: "Movement", land: "Landing", qt: "Quantum", sys: "Power, shields & ship", combat: "Weapons & targeting", scan: "Scanning, mining & salvage", ui: "Interface" };
// Words people search with -> words the actions use.
const KB_SYN = { land: ["landing", "autoland", "docking", "vtol"], gear: ["landing system"], qt: ["quantum"], quantum: ["qt", "spool"],
  shield: ["shields"], power: ["power"], gun: ["weapon", "fire"], shoot: ["fire", "weapon"], missile: ["missiles"], heal: ["medical", "consumable select"],
  med: ["medical", "consumable select"], medpen: ["medical pen", "consumable select"], landing: ["autoland"], light: ["lights", "flashlight", "headlights"], map: ["map"], starmap: ["map"], glass: ["mobiglas"], brake: ["space brake", "spacebrake"],
  scan: ["scanning", "ping"], mine: ["mining"], salvage: ["salvage", "beam"], cam: ["camera"], look: ["look around", "camera"], door: ["doors"],
  exit: ["exit seat"], decouple: ["decoupled"], cruise: ["cruise mode"], grenade: ["throwable"], interact: ["interaction", "inner thought"], target: ["lock", "pin", "cycle"] };

function kbCat(r) {
  if (r.cat) return r.cat;
  const s = (r.group + " " + r.label + " " + (r.action || "")).toLowerCase();
  if (/landing|vtol|dock/.test(s)) return "land";
  if (/quantum|qdrive/.test(s)) return "qt";
  if (/mining|salvage|scan|ping/.test(s)) return "scan";
  if (/weapon|missile|fire|target|gimbal|countermeasure|decoy|noise|pin/.test(s)) return "combat";
  if (/power|shield|flight ready|engine|thruster|exit|door|light/.test(s)) return "sys";
  if (/strafe|throttle|roll|pitch|yaw|boost|brake|move|forward|back|jump|crouch|prone|run|drive|turn/.test(s)) return "move";
  return "ui";
}

// Every row for the chosen device: defaults first, then your changes.
function kbRows() {
  const d = S.kb.data;
  if (!d) return [];
  const rows = [];
  const kbDevice = (dev) => dev === "keyboard" || dev === "mouse";
  if (S.kb.device === "keyboard") (d.defaults?.binds || []).forEach((b, i) => rows.push({ id: "d" + i, src: "default", device: "keyboard", ...b }));
  const lay = d.layouts?.[S.kb.layout];
  (lay?.binds || []).forEach((b, i) => {
    const want = S.kb.device === "keyboard" ? kbDevice(b.device) : b.device === S.kb.device;
    if (!want) return;
    rows.push({ id: "y" + i, src: "yours", mode: b.mode, group: b.group, label: b.label, keys: b.keys, how: b.how, device: b.device, instance: b.instance,
      unbound: b.unbound, action: b.action, input: b.input, map: b.map, menu: b.menu, menu_sure: b.menu_sure });
  });
  // A change of yours with the same name and mode as a default replaces that
  // default (keyboard only: the defaults are keyboard & mouse).
  const out = rows.filter((r) => {
    if (r.src !== "default") return true;
    const mine = r.action && rows.filter((y) => y.src === "yours" && y.action === r.action && y.menu === r.menu);
    if (!mine?.length) return true;
    mine.forEach((y) => { y.defaultKeys = r.keys; y.cat = r.cat; y.top = r.top; y.named = true; });
    return false;
  });
  out.forEach((r) => { r.cat = r.cat || kbCat(r); });
  // Sections in the game's own order, with your changes beside their neighbours.
  const at = new Map();
  (d.defaults?.binds || []).forEach((b, i) => { at.set(b.menu + "|" + (b.action || b.label), i); });
  out.forEach((r, i) => { r.at = at.get(r.menu + "|" + (r.action || r.label)) ?? 1e6 + i; });
  return out.sort((a, b) => a.at - b.at);
}

function kbDeviceName(r) {
  const lay = S.kb.data?.layouts?.[S.kb.layout];
  const dv = (lay?.devices || []).find((x) => x.kind === r.device && x.instance === r.instance);
  if (r.device === "joystick") {
    const side = dv?.side === "left" ? "L" : dv?.side === "right" ? "R" : "js" + r.instance;
    return { short: side, long: dv ? `${dv.name} (js${r.instance})` : `Joystick ${r.instance}` };
  }
  if (r.device === "gamepad") return { short: "Pad", long: dv?.name || "Gamepad" };
  return { short: "", long: "" };
}

function kbKeys(r, big) {
  if (r.unbound) return el("span", { class: "faint" }, "Cleared");
  if (!r.keys?.length) return el("span", { class: "faint" }, "Not bound");
  const pre = r.device === "joystick" || r.device === "gamepad" ? kbDeviceName(r).short : "";
  return el("span", { class: "kb-combo" + (big ? " big" : "") }, r.keys.map((k, i) => [i ? el("span", { class: "faint" }, "+") : null,
    el("kbd", { class: "kb-key" + (r.src === "yours" ? " mine" : "") }, i === 0 && pre ? pre + " · " + k : k)]));
}

function kbMatch(r, q) {
  if (!q) return true;
  const hay = (r.label + " " + r.group + " " + (r.keys || []).join(" ") + " " + (r.action || "") + " " + (r.menu || "")).toLowerCase();
  // Your own word can be part of a word; the extra words we add must be whole words ("pad" isn't "Numpad").
  const whole = (s) => new RegExp("(^|[^a-z])" + s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z]|$)").test(hay);
  return q.split(/\s+/).filter(Boolean).every((w) => hay.includes(w) || (KB_SYN[w] || []).some(whole) ||
    Object.entries(KB_SYN).some(([k, v]) => k.startsWith(w) && w.length >= 3 && v.some(whole)));
}

// ---------------------------------------------------------------------------
// Route Planner: type in hauling contracts and get the shortest order of
// pickups and drop-offs that never overfills the hold. Places and distances
// come from UEX (terminals with freight elevators, terminals_distances).
// Everything is saved on this PC only.
// ---------------------------------------------------------------------------
const RT_COLORS = ["#6aa4ff", "#f0b341", "#3ccf8e", "#c58bf2", "#f07a5a", "#5fd3e0", "#e88fb4", "#a3c95a"];
const RT_STOP_MIN = 6;        // landing, freight elevator, take-off
const RT_MIN_PER_GM = 0.4;    // rough quantum travel
const RT_GUESS_GM = 30;       // same system, no UEX distance yet
const RT_CROSS_GM = 250;      // another system, no UEX distance
const RT_DIST_DAYS = 14;
const RT = (() => {
  let saved = {}, dist = {};
  try { saved = JSON.parse(localStorage.getItem("bastion.routePlanner") || "{}") || {}; } catch {}
  try { dist = JSON.parse(localStorage.getItem("bastion.routeDist") || "{}") || {}; } catch {}
  return {
    missions: saved.missions || [], ship: saved.ship || "", scu: saved.scu || 0, start: saved.start || "",
    done: saved.done || {}, doneLog: saved.doneLog || [], nextId: saved.nextId || 1,
    form: null, formErr: "", places: null, placesErr: "", loadingPlaces: false, vehicles: null,
    dist, pending: new Set(),
  };
})();
function rtSave() {
  try { localStorage.setItem("bastion.routePlanner", JSON.stringify({ missions: RT.missions, ship: RT.ship, scu: RT.scu, start: RT.start, done: RT.done, doneLog: RT.doneLog, nextId: RT.nextId })); } catch {}
}
// Re-draw unless the person is typing in the mission form.
const rtRedraw = () => { if (S.page === "routes" && !RT.form) render(); };

function rtLoadPlaces() {
  if (RT.loadingPlaces) return;
  RT.loadingPlaces = true; RT.placesErr = "";
  uexCached("terminals").then((rows) => {
    rows = rows || [];
    let use = rows.filter((t) => +t.has_freight_elevator === 1 && +t.is_available_live !== 0);
    if (!use.length) use = rows.filter((t) => t.type === "commodity"); // older data without the elevator flag
    const map = new Map();
    for (const t of use) {
      const place = t.space_station_name || t.outpost_name || t.city_name || t.displayname || t.name;
      if (!place) continue;
      const sys = t.star_system_name || "", k = (place + "|" + sys).toLowerCase(), cur = map.get(k);
      if (!cur || (t.type === "commodity" && cur.type !== "commodity"))
        map.set(k, { id: +t.id, place, sys, type: t.type, near: t.moon_name || t.planet_name || t.orbit_name || "" });
    }
    const list = [...map.values()], count = new Map();
    list.forEach((p) => count.set(p.place.toLowerCase(), (count.get(p.place.toLowerCase()) || 0) + 1));
    list.forEach((p) => { p.label = count.get(p.place.toLowerCase()) > 1 && p.sys ? `${p.place} (${p.sys})` : p.place; });
    RT.places = list.sort((a, b) => a.sys.localeCompare(b.sys) || a.label.localeCompare(b.label));
  }).catch((e) => { RT.placesErr = String(e); })
    .finally(() => { RT.loadingPlaces = false; if (S.page === "routes") render(); });
}
const rtPlace = (label) => { const l = String(label || "").trim().toLowerCase(); return l ? (RT.places || []).find((p) => p.label.toLowerCase() === l) || null : null; };

const rtKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
function rtDist(a, b) {
  if (!a || !b || a.id === b.id) return { d: 0, known: true };
  const c = RT.dist[rtKey(a.id, b.id)];
  if (c && c.d != null) return { d: c.d, known: true };
  return { d: a.sys && b.sys && a.sys !== b.sys ? RT_CROSS_GM : RT_GUESS_GM, known: false };
}
// Ask UEX for any pair we don't have yet (three at a time), then re-plan.
function rtFetchDists(places) {
  const ids = [...new Set(places.filter(Boolean).map((p) => p.id))], todo = [], now = Date.now();
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const k = rtKey(ids[i], ids[j]), c = RT.dist[k];
    if ((!c || now - c.at > RT_DIST_DAYS * 864e5) && !RT.pending.has(k)) todo.push([ids[i], ids[j], k]);
  }
  if (!todo.length) return;
  todo.forEach((t) => RT.pending.add(t[2]));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const [a, b, k] = todo[next++];
      try {
        const v = await call("uex", { resource: "terminals_distances", params: { id_terminal_origin: String(a), id_terminal_destination: String(b) } });
        const row = Array.isArray(v) ? v[0] : v, d = row && row.distance != null && isFinite(+row.distance) ? +row.distance : null;
        RT.dist[k] = { d, at: Date.now() };
      } catch {
        RT.dist[k] = { d: null, at: Date.now() - (RT_DIST_DAYS * 864e5 - 6 * 36e5) }; // try again in about 6 hours
      } finally { RT.pending.delete(k); }
    }
  };
  Promise.all([worker(), worker(), worker()]).then(() => {
    try { localStorage.setItem("bastion.routeDist", JSON.stringify(RT.dist)); } catch {}
    rtRedraw();
  });
}

// Best order: shortest total distance, hold never over capacity.
// legs: [{ key, m, from, to, scu, cargo, picked }]; start: place or null.
function rtSolve(legs, cap, start) {
  if (!legs.length) return { stops: [], gm: 0, mins: 0 };
  const big = legs.find((l) => l.scu > cap);
  if (big) return { err: `${fmt(big.scu)} SCU of ${big.cargo} won't fit in ${fmt(cap)} SCU. Pick a bigger ship, or split that contract.` };
  const aboard = legs.filter((l) => l.picked).reduce((a, l) => a + l.scu, 0);
  if (aboard > cap) return { err: `You already have ${fmt(aboard)} SCU aboard, more than this ship's ${fmt(cap)} SCU. Check the ship.` };
  const n = legs.length, total = legs.reduce((a, l) => a + (l.picked ? 1 : 2), 0);
  const D = (a, b) => rtDist(a, b).d;
  const moves = (picked, dropped, load) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      if (!picked[i] && load + legs[i].scu <= cap) out.push([i, "load"]);
      else if (picked[i] && !dropped[i]) out.push([i, "drop"]);
    }
    return out;
  };
  // Nearest-next first: a good route straight away and a bound for the search.
  let best = (() => {
    const picked = legs.map((l) => !!l.picked), dropped = legs.map(() => false), path = [];
    let loc = start, load = aboard, d = 0;
    while (path.length < total) {
      const opts = moves(picked, dropped, load);
      if (!opts.length) return null;
      let pick = opts[0], pd = Infinity;
      for (const o of opts) { const to = o[1] === "load" ? legs[o[0]].from : legs[o[0]].to, dd = D(loc, to); if (dd < pd) { pd = dd; pick = o; } }
      const [i, act] = pick, L = legs[i];
      if (act === "load") { picked[i] = true; load += L.scu; loc = L.from; } else { dropped[i] = true; load -= L.scu; loc = L.to; }
      d += pd; path.push(pick);
    }
    return { d, path };
  })();
  const picked = legs.map((l) => !!l.picked), dropped = legs.map(() => false), path = [];
  let tries = 0;
  const dfs = (loc, load, d, done) => {
    if (++tries > 300000 || (best && d >= best.d - 1e-9)) return;
    if (done === total) { best = { d, path: path.slice() }; return; }
    for (const [i, act] of moves(picked, dropped, load)) {
      const L = legs[i];
      if (act === "load") { picked[i] = true; path.push([i, act]); dfs(L.from, load + L.scu, d + D(loc, L.from), done + 1); path.pop(); picked[i] = false; }
      else { dropped[i] = true; path.push([i, act]); dfs(L.to, load - L.scu, d + D(loc, L.to), done + 1); path.pop(); dropped[i] = false; }
    }
  };
  dfs(start, aboard, 0, 0);
  if (!best) return { err: "No order fits this hold. Try a bigger ship." };
  // Group into stops.
  const stops = []; let prev = start, t = 0, gm = 0, hold = legs.filter((l) => l.picked), guessed = false;
  for (const [i, act] of best.path) {
    const L = legs[i], at = act === "load" ? L.from : L.to;
    let s = stops[stops.length - 1];
    if (!s || s.at.id !== at.id) {
      const dd = rtDist(prev, at); gm += dd.d; t += dd.d * RT_MIN_PER_GM + RT_STOP_MIN; if (!dd.known) guessed = true;
      s = { at, gm: dd.d, known: dd.known, first: !prev, t, acts: [] }; stops.push(s); prev = at;
    }
    s.acts.push({ act, leg: L });
    hold = act === "load" ? [...hold, L] : hold.filter((x) => x !== L);
    s.hold = hold;
  }
  const dropStop = new Map(), finish = new Map();
  stops.forEach((s, si) => s.acts.forEach((a) => { if (a.act === "drop") { dropStop.set(a.leg, si); finish.set(a.leg.m, s.t); } }));
  stops.forEach((s) => { s.packing = s.acts.filter((a) => a.act === "load").map((a) => a.leg).sort((a, b) => dropStop.get(b) - dropStop.get(a)); });
  return { stops, gm, mins: t, finish, guessed };
}

const rtColor = (m) => RT_COLORS[(m.c || 0) % RT_COLORS.length];
const rtLegDone = (m, li, act) => !!RT.done[`${m.id}:${li}:${act}`];
const rtDelivered = (m) => m.legs.length > 0 && m.legs.every((_, li) => rtLegDone(m, li, "drop"));
const rtLeft = (m) => (m.mins ? m.mins - (Date.now() - (m.added || Date.now())) / 60e3 : null);
function rtVehicle(name) {
  const n = normName(name), vs = RT.vehicles || [];
  return vs.find((x) => normName(x.name_full || x.name) === n) || vs.find((x) => normName(x.name) === n) || vs.find((x) => n.endsWith(" " + normName(x.name))) || null;
}

function rtForm() {
  const F = RT.form, places = RT.places || [];
  const leg = (l, i) => el("div", { class: "rt-fleg" },
    el("div", { class: "row", style: "gap:8px" }, el("span", { class: "faint grow", style: "font-size:calc(12.5px * var(--ts, 1))" }, F.legs.length > 1 ? `Cargo ${i + 1}` : "Cargo"),
      el("button", { class: "ghost small", "aria-label": "Remove this cargo line", title: "Remove this cargo line", disabled: F.legs.length === 1, onclick: () => { F.legs.splice(i, 1); render(); } }, "×")),
    el("input", { list: "rt-places", placeholder: "Pick up at", "aria-label": "Pick up at", value: l.from, oninput: (e) => { l.from = e.target.value; } }),
    el("input", { list: "rt-places", placeholder: "Deliver to", "aria-label": "Deliver to", value: l.to, oninput: (e) => { l.to = e.target.value; } }),
    el("div", { class: "rt-fleg-row two" },
      el("input", { placeholder: "Cargo, e.g. Agricium", "aria-label": "Cargo", value: l.cargo, oninput: (e) => { l.cargo = e.target.value; } }),
      el("input", { type: "number", min: "1", step: "1", inputmode: "numeric", placeholder: "SCU", "aria-label": "SCU", value: l.scu, oninput: (e) => { l.scu = e.target.value; } })));
  const save = () => {
    const legs = F.legs.map((l) => ({ from: rtPlace(l.from)?.label || l.from.trim(), to: rtPlace(l.to)?.label || l.to.trim(), cargo: l.cargo.trim() || "Cargo", scu: Math.floor(+l.scu || 0) }));
    const unknown = legs.flatMap((l) => [l.from, l.to]).find((p) => p && !rtPlace(p));
    if (legs.some((l) => !l.from || !l.to || l.scu <= 0)) { RT.formErr = "Each cargo line needs a pickup, a drop-off and an SCU amount."; return render(); }
    if (legs.some((l) => l.from === l.to)) { RT.formErr = "A pickup and its drop-off can't be the same place."; return render(); }
    if (unknown) { RT.formErr = `"${unknown}" isn't in the list of places with a freight elevator. Pick one from the list as you type.`; return render(); }
    const m = { id: F.id || RT.nextId, c: F.c ?? (RT.nextId - 1), name: F.name.trim() || `Mission ${F.id || RT.nextId}`, reward: Math.floor(+String(F.reward).replace(/[^0-9]/g, "") || 0),
      mins: Math.floor(+F.mins || 0), added: Date.now(), on: true, legs };
    if (F.id) {
      const old = RT.missions.find((x) => x.id === F.id);
      if (old && JSON.stringify(old.legs) !== JSON.stringify(legs)) Object.keys(RT.done).forEach((k) => { if (k.startsWith(F.id + ":")) delete RT.done[k]; });
      m.on = old ? old.on : true;
      RT.missions = RT.missions.map((x) => (x.id === F.id ? m : x));
    } else { RT.missions.push(m); RT.nextId++; }
    RT.form = null; RT.formErr = ""; rtSave(); render();
  };
  return el("div", { class: "rt-form" },
    el("b", {}, F.id ? "Edit mission" : "New mission"),
    el("input", { placeholder: "Name, e.g. Covalex Hurston run", "aria-label": "Mission name", value: F.name, oninput: (e) => { F.name = e.target.value; } }),
    el("div", { class: "rt-fleg-row two" },
      el("label", { class: "rt-lab" }, el("span", { class: "faint" }, "Reward (aUEC)"), el("input", { inputmode: "numeric", value: F.reward, oninput: (e) => { F.reward = e.target.value; } })),
      el("label", { class: "rt-lab" }, el("span", { class: "faint" }, "Time left (minutes)"), el("input", { type: "number", min: "0", step: "1", inputmode: "numeric", placeholder: "No timer", value: F.mins, oninput: (e) => { F.mins = e.target.value; } }))),
    !places.length ? el("div", { class: "faint" }, RT.loadingPlaces ? "Loading places from UEX…" : "No places loaded from UEX yet.") : null,
    F.legs.map(leg),
    el("button", { class: "ghost small", style: "align-self:flex-start", onclick: () => { F.legs.push({ from: F.legs[F.legs.length - 1]?.from || "", to: "", cargo: "", scu: "" }); render(); } }, "+ Another pickup or drop-off"),
    RT.formErr ? el("div", { class: "warn", style: "font-size:calc(13px * var(--ts, 1))" }, RT.formErr) : null,
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start" },
      el("button", { class: "primary", onclick: save }, F.id ? "Save mission" : "Add mission"),
      el("button", { onclick: () => { RT.form = null; RT.formErr = ""; render(); } }, "Cancel")),
    el("datalist", { id: "rt-places" }, places.map((p) => el("option", { value: p.label }, [p.near, p.sys].filter(Boolean).join(" · ")))));
}

PAGES.tools = () => toolsPage();
PAGES.loadouts = () => loadoutsPage();

PAGES.routes = () => {
  if (!RT.places && !RT.loadingPlaces && !RT.placesErr) rtLoadPlaces();
  if (!RT.vehicles) { RT.vehicles = []; uexCached("vehicles").then((v) => { RT.vehicles = v || []; rtRedraw(); }).catch(() => {}); }

  // Ship: the one you're flying, then your hangar, then every ship with cargo.
  const cur = S.state?.snapshot?.vehicle || "";
  const owned = (S.fleet?.owned || []).map((x) => x.name);
  const withScu = (RT.vehicles || []).filter((v) => +v.scu > 0).map((v) => v.name_full || v.name);
  if (!RT.ship) {
    const first = [cur, ...owned].find((n) => n && +rtVehicle(n)?.scu > 0);
    if (first) { RT.ship = first; RT.scu = +rtVehicle(first).scu; }
  }
  const opt = (n, label) => el("option", { value: n, selected: n === RT.ship }, label || n);
  const scuOf = (n) => { const v = rtVehicle(n); return v && +v.scu ? ` · ${fmt(+v.scu)} SCU` : ""; };
  const groups = [
    cur ? el("optgroup", { label: "Flying now" }, opt(cur, cur + scuOf(cur))) : null,
    owned.length ? el("optgroup", { label: "Your hangar" }, [...new Set(owned)].map((n) => opt(n, n + scuOf(n)))) : null,
    withScu.length ? el("optgroup", { label: "All ships with cargo" }, [...new Set(withScu)].sort().map((n) => opt(n, n + scuOf(n)))) : null,
  ];
  const known = [cur, ...owned, ...withScu].includes(RT.ship);
  const shipSel = el("select", { "aria-label": "Ship", style: "width:290px", onchange: (e) => { RT.ship = e.target.value; const v = rtVehicle(RT.ship); if (v && +v.scu) RT.scu = +v.scu; rtSave(); render(); } },
    !RT.ship ? el("option", { value: "", selected: true }, "Pick your ship") : null, RT.ship && !known ? opt(RT.ship) : null, groups);
  const scuIn = el("input", { type: "number", min: "1", step: "1", inputmode: "numeric", value: RT.scu || "", "aria-label": "Hold size in SCU", title: "Hold size in SCU. Change it if your ship carries more or less.", style: "width:90px",
    onchange: (e) => { RT.scu = Math.max(0, Math.floor(+e.target.value || 0)); rtSave(); render(); } });

  const places = RT.places || [];
  const bySys = new Map(); places.forEach((p) => { if (!bySys.has(p.sys)) bySys.set(p.sys, []); bySys.get(p.sys).push(p); });
  const startSel = el("select", { "aria-label": "Starting at", style: "width:220px", disabled: RT.doneLog.length > 0, title: RT.doneLog.length ? "The route goes on from your last finished stop" : "",
    onchange: (e) => { RT.start = e.target.value; rtSave(); render(); } },
    el("option", { value: "", selected: !RT.start }, "Your first pickup"),
    [...bySys].map(([sys, list]) => el("optgroup", { label: sys || "Other" }, list.map((p) => el("option", { value: p.label, selected: p.label === RT.start }, p.label)))));

  // Legs still to do, from ticked-on missions.
  const active = RT.missions.filter((m) => m.on && !rtDelivered(m));
  const missing = new Set(), legs = [];
  for (const m of active) m.legs.forEach((l, li) => {
    if (rtLegDone(m, li, "drop")) return;
    const from = rtPlace(l.from), to = rtPlace(l.to);
    if (places.length && (!from || !to)) { missing.add(!from ? l.from : l.to); return; }
    if (!from || !to) return;
    legs.push({ key: `${m.id}:${li}`, m, li, from, to, scu: l.scu, cargo: l.cargo, picked: rtLegDone(m, li, "load") });
  });
  const lastDone = RT.doneLog.length ? rtPlace(RT.doneLog[RT.doneLog.length - 1].at) : null;
  const start = lastDone || rtPlace(RT.start);
  if (places.length) rtFetchDists([start, ...legs.flatMap((l) => [l.from, l.to])]);
  const cap = RT.scu || 0;
  const R = !places.length ? { stops: [] } : !cap ? { err: "Pick your ship, or type its hold size in SCU." } : rtSolve(legs, cap, start);
  const stops = R.stops || [];
  const waiting = RT.pending.size;

  const tick = (s) => {
    const keys = s.acts.map((a) => `${a.leg.key}:${a.act}`);
    keys.forEach((k) => { RT.done[k] = true; });
    RT.doneLog.push({ at: s.at.label, keys, what: s.acts.map((a) => (a.act === "load" ? "+" : "−") + a.leg.scu + " " + a.leg.cargo).join(", ") });
    rtSave(); render();
  };
  const undo = () => { const last = RT.doneLog.pop(); if (last) last.keys.forEach((k) => delete RT.done[k]); rtSave(); render(); };

  // ---- missions column ----
  const delivered = RT.missions.filter(rtDelivered);
  const mission = (m) => {
    const left = rtLeft(m), done = rtDelivered(m);
    return el("div", { class: "rt-m" + (m.on && !done ? "" : " off") },
      el("div", { class: "rt-m-top" },
        el("input", { type: "checkbox", checked: m.on, disabled: done, "aria-label": "Include in the route", title: "Include in the route", onchange: () => { m.on = !m.on; rtSave(); render(); } }),
        el("span", { class: "rt-dot", style: `background:${rtColor(m)}` }),
        el("b", { class: "grow rt-ell" }, m.name),
        done ? el("span", { class: "badge pos" }, "Delivered") : el("button", { class: "ghost small", onclick: () => { RT.form = { id: m.id, c: m.c, name: m.name, reward: m.reward || "", mins: left != null ? Math.max(0, Math.round(left)) : "", legs: m.legs.map((l) => ({ ...l, scu: String(l.scu) })) }; RT.formErr = ""; render(); } }, "Edit"),
        el("button", { class: "ghost small", "aria-label": "Remove mission", title: "Remove mission", onclick: () => { RT.missions = RT.missions.filter((x) => x !== m); Object.keys(RT.done).forEach((k) => { if (k.startsWith(m.id + ":")) delete RT.done[k]; }); RT.doneLog = RT.doneLog.filter((d) => !d.keys.some((k) => k.startsWith(m.id + ":"))); rtSave(); render(); } }, "×")),
      el("div", { class: "faint rt-m-meta" }, [m.reward ? fmt(m.reward) + " aUEC" : null, left == null ? null : left > 0 ? fmtMins(left) + " left" : "time's up", fmt(m.legs.reduce((a, l) => a + l.scu, 0)) + " SCU"].filter(Boolean).join(" · ")),
      m.legs.map((l, li) => el("div", { class: "rt-m-leg" + (rtLegDone(m, li, "drop") ? " done" : "") },
        rtLegDone(m, li, "drop") ? "✓ " : rtLegDone(m, li, "load") ? "▸ " : "", l.from, " → ", l.to, el("span", { class: "faint" }, ` · ${fmt(l.scu)} SCU ${l.cargo}`))));
  };
  const missionsCol = el("div", { class: "card rt-col" },
    el("div", { class: "row" }, el("span", { class: "rt-k grow" }, "Missions"), el("span", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, RT.missions.length ? `${active.length} in the route` : "")),
    RT.form ? rtForm() : [
      RT.missions.length ? null : el("div", { class: "faint", style: "line-height:1.5" }, "Add the hauling contracts you've accepted: where each load is picked up, where it goes, and how many SCU."),
      el("div", { class: "rt-mlist" }, RT.missions.map(mission)),
      el("button", { class: "rt-add", onclick: () => { RT.form = { id: null, name: "", reward: "", mins: "", legs: [{ from: "", to: "", cargo: "", scu: "" }] }; RT.formErr = ""; render(); } }, "+ Add mission"),
      delivered.length ? el("button", { class: "ghost small", style: "align-self:flex-start", onclick: () => {
        const gone = new Set(delivered.map((m) => m.id + ":"));
        RT.missions = RT.missions.filter((m) => !rtDelivered(m));
        Object.keys(RT.done).forEach((k) => { if ([...gone].some((g) => k.startsWith(g))) delete RT.done[k]; });
        RT.doneLog = RT.doneLog.filter((d) => !d.keys.some((k) => [...gone].some((g) => k.startsWith(g))));
        rtSave(); render(); } }, `Clear ${delivered.length} delivered`) : null,
    ]);

  // ---- route column ----
  const stop = (s, i) => el("div", { class: "rt-stop" + (i === 0 ? " next" : "") },
    el("div", { class: "rt-rail" }, el("span", { class: "rt-line" }), el("span", { class: "rt-num" }, String(i + 1)), el("span", { class: "rt-line grow" })),
    el("div", { class: "rt-body" },
      el("div", { class: "rt-stop-top" },
        el("b", { class: "rt-place" }, s.at.label),
        el("span", { class: "mono faint", style: "font-size:calc(12px * var(--ts, 1))", title: s.known ? "" : "UEX has no distance for this pair yet, so this is a guess" }, s.first ? "start" : s.gm < 1 ? "same area" : (s.known ? "" : "~") + s.gm.toFixed(1) + " Gm"),
        el("span", { class: "grow" }),
        el("span", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, "about " + fmtMins(s.t) + " in"),
        i === 0 ? el("button", { class: "small", onclick: () => tick(s), title: "Mark everything at this stop as done" }, "✓ Done here") : null),
      el("div", { class: "rt-acts" }, s.acts.map((a) => { const c = rtColor(a.leg.m); return el("span", { class: "rt-act", style: `background:${c}22;border-color:${c}55` }, el("b", { style: `color:${c}` }, a.act === "load" ? "Load" : "Drop"), ` ${fmt(a.leg.scu)} SCU ${a.leg.cargo}`); })),
      el("div", { class: "rt-holdrow" },
        el("div", { class: "rt-hold" }, s.hold.map((l) => el("span", { style: `width:${(l.scu / cap) * 100}%;background:${rtColor(l.m)}` }))),
        el("span", { class: "mono faint", style: "font-size:calc(11.5px * var(--ts, 1));min-width:96px;text-align:right" }, `${fmt(s.hold.reduce((a, l) => a + l.scu, 0))} / ${fmt(cap)} SCU`))));
  const routeCol = el("div", { class: "card rt-col" },
    el("div", { class: "row" }, el("span", { class: "rt-k grow" }, "Best route"),
      el("span", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, waiting ? `Getting distances from UEX… ${waiting} left` : stops.length ? `${stops.length} stop${stops.length === 1 ? "" : "s"} · ${fmt(cap)} SCU hold` : "")),
    RT.placesErr ? el("div", { class: "banner" }, "Couldn't load places from UEX: ", RT.placesErr, " ", el("button", { class: "small", onclick: () => { RT.placesErr = ""; delete S.uex["terminals{}"]; rtLoadPlaces(); } }, "Try again")) : null,
    !places.length && !RT.placesErr ? el("div", { class: "faint" }, "Loading places from UEX…") : null,
    missing.size ? el("div", { class: "banner" }, `Not in UEX's list any more: ${[...missing].join(", ")}. Edit those missions.`) : null,
    R.err ? el("div", { class: "banner warn" }, R.err) : null,
    RT.doneLog.length ? el("div", { class: "rt-done" },
      el("span", { class: "pos" }, "✓"), el("span", { class: "grow" }, `${RT.doneLog.length} stop${RT.doneLog.length === 1 ? "" : "s"} done · last: ${RT.doneLog[RT.doneLog.length - 1].at}`),
      el("button", { class: "ghost small", onclick: undo }, "Undo")) : null,
    places.length && !legs.length && !R.err ? el("div", { class: "faint", style: "padding:14px 0" }, RT.missions.length ? (delivered.length === RT.missions.length ? "All delivered. Nice run." : "Tick a mission on the left to plan its route.") : "Add a mission to see the best route.") : null,
    el("div", { class: "rt-stops" },
      stops.length && start ? el("div", { class: "rt-startrow" }, el("span", { class: "rt-startdot" }, "▲"), el("b", {}, start.label), el("span", { class: "faint" }, lastDone ? "your last stop" : "you start here")) : null,
      stops.map(stop)));

  // ---- side column ----
  const reward = active.reduce((a, m) => a + (m.reward || 0), 0);
  const stat = (k, v, cls2) => el("div", {}, el("div", { class: "rt-k" }, k), el("div", { class: "rt-big " + (cls2 || "") }, v));
  const timers = active.filter((m) => R.finish?.has(m));
  const packs = stops.filter((s) => s.packing.length);
  const sideCol = el("div", { class: "rt-side" },
    el("div", { class: "card rt-stats" },
      stat("Distance", stops.length ? (R.guessed ? "~" : "") + R.gm.toFixed(1) + " Gm" : "—"),
      stat("Time", stops.length ? "~" + fmtMins(R.mins) : "—"),
      stat("Reward", reward ? fmt(reward) + " aUEC" : "—"),
      stat("Per hour", stops.length && reward && R.mins ? fmt(reward / (R.mins / 60)) + " /h" : "—", "pos")),
    timers.length ? el("div", { class: "card rt-col" }, el("span", { class: "rt-k" }, "Timers"),
      timers.map((m) => {
        const left = rtLeft(m), t = R.finish.get(m), late = left != null && t > left;
        return el("div", { class: "row", style: "gap:8px" }, el("span", { class: "rt-dot", style: `background:${rtColor(m)}` }), el("span", { class: "grow rt-ell", style: "font-size:calc(13.5px * var(--ts, 1))" }, m.name),
          el("span", { class: late ? "warn" : "pos", style: "font-size:calc(12.5px * var(--ts, 1));white-space:nowrap" }, left == null ? "no timer" : late ? `late by ~${fmtMins(t - left)}` : `~${fmtMins(left - t)} spare`));
      })) : null,
    packs.length ? el("div", { class: "card rt-col" }, el("span", { class: "rt-k" }, "Packing order"),
      el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, "Load the deepest first, so the first drop-off sits by the door."),
      packs.map((s) => el("div", { style: "font-size:calc(13px * var(--ts, 1))" }, el("b", {}, s.at.label),
        el("div", { class: "faint", style: "color:var(--text-2)" }, s.packing.length === 1 ? `${fmt(s.packing[0].scu)} SCU ${s.packing[0].cargo}`
          : s.packing.map((l, i) => `${i === 0 ? "Deep: " : i === s.packing.length - 1 ? "By the door: " : ""}${fmt(l.scu)} ${l.cargo}`).join(" → "))))) : null,
    el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1));line-height:1.5" }, "Places and distances: UEX Corp (uexcorp.space). Times are rough: about 6 minutes a stop plus quantum travel. Saved on this PC only."));

  return el("div", { class: "rt" },
    el("div", { class: "row", style: "gap:12px;flex-wrap:wrap;align-items:flex-end" },
      el("div", { style: "flex:1 1 380px;min-width:0" }, el("h1", { style: "margin:0" }, "Route Planner"), el("div", { class: "faint" }, "Type in your hauling contracts. Bastion finds the shortest order that fits your hold.")),
      el("label", { class: "rt-lab" }, el("span", { class: "rt-k" }, "Ship"), el("div", { class: "row", style: "gap:6px" }, shipSel, scuIn, el("span", { class: "faint" }, "SCU"))),
      el("label", { class: "rt-lab" }, el("span", { class: "rt-k" }, "Starting at"), startSel)),
    el("div", { class: "rt-grid" }, missionsCol, routeCol, sideCol));
};

PAGES.keybinds = () => {
  const wrap = el("div", { class: "kb-page" });
  const draw = () => setKids(wrap, kbView());
  if (!S.kb.data && !S.kb.loading) {
    S.kb.loading = true;
    call("keybinds").then((d) => { S.kb.data = d; }).catch((e) => { S.kb.data = { layouts: [], errors: [String(e)], defaults: { binds: [] } }; })
      .finally(() => { S.kb.loading = false; if (S.page === "keybinds") draw(); });
  }
  draw();
  return wrap;
};

function kbView() {
  const K = S.kb, d = K.data;
  const redraw = (focus) => {
    const pos = focus ? document.activeElement?.selectionStart : null;
    const w = $(".kb-page"); if (w) setKids(w, kbView());
    if (focus) { const s = $(".kb-search input"); s?.focus(); if (pos != null) s?.setSelectionRange(pos, pos); }
  };
  const lay = d?.layouts?.[K.layout];
  const head0 = head("Keybinds", "Star Citizen's keys, with the ones you've changed · " + (d?.channel || S.state?.channel || "LIVE"),
    seg([["keyboard", "Keyboard & mouse"], ["joystick", "Joystick"], ["gamepad", "Gamepad"]], K.device, (v) => { K.device = v; K.sel = null; K.key = null; redraw(); }),
    seg([["list", "List"], ["map", "Map"]], K.view, (v) => { K.view = v; redraw(); }));
  if (!d) return el("div", {}, head0, el("div", { class: "card empty" }, "Reading your keybindings…"));

  // Which file, and what's in it.
  const n = lay ? lay.binds.length : 0;
  const sticks = (lay?.devices || []).filter((x) => x.kind === "joystick");
  const source = el("div", { class: "kb-source" },
    d.layouts.length > 1
      ? el("select", { "aria-label": "Keybindings file", onchange: (e) => { K.layout = +e.target.value; K.sel = null; redraw(); } },
          d.layouts.map((l, i) => el("option", { value: String(i), selected: i === K.layout || null }, l.name + (i === 0 && l.name === "Your keybindings" ? "" : " (exported)"))))
      : null,
    el("span", { class: "grow" },
      lay ? [el("b", {}, lay.name), ` · ${n} change${n === 1 ? "" : "s"}`, lay.modified ? " · saved " + when(lay.modified) : "",
             sticks.length ? " · " + sticks.map((s) => s.name).join(", ") : ""]
        : ["No keybindings file yet. ", el("span", { class: "faint" }, "The game writes one after you change a key in Options › Keybindings; until then you see the defaults.")]),
    el("button", { class: "small ghost", onclick: () => { K.data = null; go("keybinds"); } }, "Read again"));

  const body = K.view === "map" ? kbMap(redraw) : kbList(redraw);
  const credit = el("div", { class: "kb-credit faint" },
    `Names and default keys: the game's own keybindings screen, as of ${d.defaults?.as_of || "2027"}. Driving keys: ${d.defaults?.wiki?.source || "Star Citizen Wiki"} (${d.defaults?.wiki?.license || "CC BY-SA 4.0"}). Patches can change them. `,
    "Your changes: read from your Star Citizen folder, never written.",
    d.errors?.length ? el("div", { class: "warn" }, "Couldn't read: " + d.errors.join("; ")) : null);
  return el("div", {}, head0, source, body, credit);
}

function kbList(redraw) {
  const K = S.kb;
  const all = kbRows();
  const q = K.q.trim().toLowerCase();
  const byMode = all.filter((r) => K.mode === "all" || r.mode === K.mode);
  // Most actions have no key until you give them one; searching finds those too.
  const isSet = (r) => r.src === "yours" || r.keys?.length;
  const spare = byMode.filter((r) => !isSet(r)).length;
  const list = byMode.filter((r) => kbMatch(r, q) && (q || K.unset || isSet(r)));
  if (q) list.sort((x, y) => (isSet(y) ? 1 : 0) - (isSet(x) ? 1 : 0));
  const modes = KB_MODES.filter((m) => all.some((r) => r.mode === m));

  const search = el("input", { placeholder: 'What do you want to do? e.g. "landing", "quantum", "medpen"', value: K.q, "aria-label": "Search keybinds" });
  search.addEventListener("input", () => { K.q = search.value; redraw(true); });
  search.addEventListener("keydown", (e) => { if (e.key === "Escape" && K.q) { e.stopPropagation(); K.q = ""; redraw(true); } });
  const tools = el("div", { class: "kb-tools" },
    el("label", { class: "kb-search" }, kbIcon('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>'), search),
    el("div", { class: "kb-pills", role: "group", "aria-label": "Mode" },
      [["all", "All modes"], ...modes.map((m) => [m, m])].map(([v, label]) =>
        el("button", { class: "kb-pill" + (K.mode === v ? " on" : ""), "aria-pressed": String(K.mode === v), onclick: () => { K.mode = v; redraw(); } }, label))),
    spare && !q ? el("button", { class: "kb-pill kb-unset" + (K.unset ? " on" : ""), "aria-pressed": String(K.unset), title: "Actions the game has no key for until you set one", onclick: () => { K.unset = !K.unset; redraw(); } }, `Without a key (${spare})`) : null);

  // Groups in a stable order: modes first, then groups as they come.
  const groups = new Map();
  list.forEach((r) => { if (!groups.has(r.group)) groups.set(r.group, []); groups.get(r.group).push(r); });
  if (!K.sel || !list.some((r) => r.id === K.sel)) K.sel = list[0]?.id || null;
  const rows = [...groups.entries()].map(([g, rs]) => el("section", { class: "kb-group" },
    el("h3", { class: "kb-group-h" }, g),
    rs.map((r) => el("button", { class: "kb-row" + (r.id === K.sel ? " on" : ""), onclick: () => { K.sel = r.id; redraw(); } },
      el("span", { class: "grow kb-label" }, el("b", { "data-no-tr": "" }, r.label), r.menu ? el("small", { class: "faint" }, (r.menu_sure ? "In game: " : "In game, probably: ") + r.menu) : null),
      r.src === "yours" ? el("span", { class: "badge red tiny" }, r.unbound ? "Cleared by you" : "Changed by you") : null,
      r.how ? el("span", { class: "kb-how " + r.how.split(" ")[0].toLowerCase() }, r.how) : null,
      el("span", { class: "kb-keys" }, kbKeys(r))))));
  const empty = el("div", { class: "card empty" },
    K.device === "keyboard" ? (q ? `Nothing matches “${K.q}”. Try another word, e.g. "gear" or "quantum".` : "No keys.")
      : `No ${K.device} binds in this keybindings file. Bastion only knows the keyboard and mouse defaults, so for a ${K.device} it lists the binds you've set in the game.`);

  const sel = list.find((r) => r.id === K.sel);
  return el("div", {}, tools,
    el("div", { class: "kb-cols" },
      el("div", { class: "kb-list grow" }, q ? el("div", { class: "faint kb-count" }, `${list.length} result${list.length === 1 ? "" : "s"} for “${K.q}”`) : null,
        list.length ? rows : empty),
      sel ? kbDetail(sel, all) : null));
}

function kbDetail(r, all) {
  const same = all.filter((x) => x !== r && x.mode === r.mode && !x.unbound && x.keys?.length && r.keys?.length &&
    x.keys.join("+") === r.keys.join("+") && x.device === r.device && (x.instance || 1) === (r.instance || 1));
  const dn = kbDeviceName(r);
  return el("aside", { class: "card kb-detail" },
    el("div", { class: "kb-detail-g" }, r.group),
    el("h2", { class: "kb-detail-t", "data-no-tr": "" }, r.label),
    el("div", { class: "kb-detail-grid" },
      el("span", { class: "muted" }, r.device === "joystick" ? "Stick" : r.device === "gamepad" ? "Gamepad" : "Key"),
      el("span", {}, kbKeys(r, true), dn.long ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:4px" }, dn.long) : null),
      r.how ? el("span", { class: "muted" }, "How") : null, r.how ? el("span", {}, r.how) : null,
      r.defaultKeys ? el("span", { class: "muted" }, "Default") : null,
      r.defaultKeys ? el("span", {}, r.defaultKeys.length ? kbKeys({ keys: r.defaultKeys, src: "default" }) : el("span", { class: "faint" }, "Not bound")) : null,
      el("span", { class: "muted" }, "Where from"),
      el("span", {}, r.src === "yours" ? ["You changed this in the game", el("div", { class: "faint mono", style: "font-size:calc(11.5px * var(--ts, 1));margin-top:3px" }, r.map + " › " + r.action)]
        : r.from === "wiki" ? "Game default (Star Citizen Wiki)" : r.from ? "Game default (published key lists)" : "Game default (the game's keybindings screen)")),
    same.length ? el("div", { class: "kb-also" + (same.length ? " warn-box" : "") },
      el("b", {}, `${r.keys.join(" + ")} also does this in ${r.mode}:`),
      same.map((x) => el("div", {}, "• " + x.label + (x.how ? ` (${x.how.toLowerCase()})` : "")))) : null,
    kbWhere(r),
    el("div", { class: "faint kb-howto" }, "After you change it in the game, Bastion picks it up once the game saves your keybindings (Read again)."));
}

// The most telling word of an action name, for the game's search.
function kbKeyword(label) {
  const stop = new Set(["toggle", "activate", "increase", "decrease", "raise", "reset", "level", "mode", "cycle", "number", "equip", "move", "with", "left", "right", "front", "back", "fire", "group", "launch", "type", "index"]);
  const words = label.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !stop.has(w));
  const best = words.sort((a, b) => b.length - a.length)[0];
  return best && best !== label.toLowerCase() ? best : "";
}

// Where to find an action in the game's own keybindings screen.
function kbWhere(r) {
  const copy = (text, btn) => {
    navigator.clipboard?.writeText(text).then(() => { btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy"; }, 1500); })
      .catch(() => toast("Couldn't copy", "error"));
  };
  const name = el("button", { class: "small ghost", title: "Copy the name, then paste it into the game's keybindings search" }, "Copy");
  name.addEventListener("click", () => copy(r.label, name));
  const crumbs = ["Options", "Keybindings", "Advanced Controls Customization", ...(r.menu ? [r.menu] : [])];
  return el("div", { class: "kb-where" },
    el("div", { class: "kb-where-h" }, kbIcon('<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0113 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>', 14), "Find it in the game"),
    el("ol", { class: "kb-steps" },
      el("li", {}, el("span", { class: "kb-crumbs" }, crumbs.map((c, i) => [i ? el("span", { class: "faint" }, " › ") : null, el("b", {}, c)])),
        r.menu && !r.menu_sure ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:3px" }, "Probably this section; the game renames sections now and then.") : null,
        !r.menu ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:3px" }, "Bastion doesn't know the section for this one; use the search below.") : null),
      el("li", {}, "Or type its name into the keybindings search at the top: ",
        el("span", { class: "kb-searchname" }, el("kbd", { class: "kb-key" }, r.label), name),
        (r.src === "yours" ? !r.named : r.from) && kbKeyword(r.label) ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:4px" }, `The game words some names differently; if nothing comes up, search just “${kbKeyword(r.label)}”.`) : null),
      r.device === "joystick" ? el("li", {}, "Set the device switch in the game to Joystick / HOTAS first.") : r.device === "gamepad" ? el("li", {}, "Set the device switch in the game to Gamepad first.") : null));
}

function kbIcon(path, size = 15) {
  const s = el("span", { class: "kb-ic", "aria-hidden": "true" });
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  return s;
}

// ---- Map: keyboard, or a grid per stick ----
const KB_LAYOUT = [
  [["Esc", 1], [null, .5], ["F1", 1], ["F2", 1], ["F3", 1], ["F4", 1], [null, .5], ["F5", 1], ["F6", 1], ["F7", 1], ["F8", 1], [null, .5], ["F9", 1], ["F10", 1], ["F11", 1], ["F12", 1]],
  [["`", 1], ["1", 1], ["2", 1], ["3", 1], ["4", 1], ["5", 1], ["6", 1], ["7", 1], ["8", 1], ["9", 1], ["0", 1], ["-", 1], ["=", 1], ["Backspace", 2]],
  [["Tab", 1.5], ..."QWERTYUIOP".split("").map((c) => [c, 1]), ["[", 1], ["]", 1], ["\\", 1.5]],
  [["Caps Lock", 1.75], ..."ASDFGHJKL".split("").map((c) => [c, 1]), [";", 1], ["'", 1], ["Enter", 2.25]],
  [["Left Shift", 2.25], ..."ZXCVBNM".split("").map((c) => [c, 1]), [",", 1], [".", 1], ["/", 1], ["Right Shift", 2.75]],
  [["Left Ctrl", 1.25], ["Win", 1.25], ["Left Alt", 1.25], ["Space", 6.25], ["Right Alt", 1.25], ["Fn", 1.25], ["Menu", 1.25], ["Right Ctrl", 1.25]],
];
const KB_NAV = [[["Insert", 1], ["Home", 1], ["Page Up", 1]], [["Delete", 1], ["End", 1], ["Page Down", 1]], [], [[null, 1], ["↑", 1], [null, 1]], [["←", 1], ["↓", 1], ["→", 1]]];
const KB_PAD = [[["Numpad /", 1], ["Numpad ×", 1], ["Numpad −", 1]], [["Numpad 7", 1], ["Numpad 8", 1], ["Numpad 9", 1]], [["Numpad 4", 1], ["Numpad 5", 1], ["Numpad 6", 1]], [["Numpad 1", 1], ["Numpad 2", 1], ["Numpad 3", 1]], [["Numpad 0", 1], ["Numpad .", 1], ["Numpad +", 1]]];
const KB_MOUSE = ["Left click", "Right click", "Middle click", "Wheel up", "Wheel down", "Mouse 4", "Mouse 5"];
const kbShort = (k) => ({ "Left Shift": "Shift", "Right Shift": "Shift", "Left Ctrl": "Ctrl", "Right Ctrl": "Ctrl", "Left Alt": "Alt", "Right Alt": "Alt", "Caps Lock": "Caps", "Backspace": "Back", "Page Up": "PgUp", "Page Down": "PgDn", "Delete": "Del", "Insert": "Ins" }[k] || k.replace("Numpad ", "").replace("click", "").trim());

function kbOnKey(rows, key) {
  // The last key of a combo is the one you press; "Wheel up/down" and "Numpad 1–9" count for each.
  return rows.filter((r) => !r.unbound && r.keys?.length && (() => {
    const k = r.keys[r.keys.length - 1];
    if (k === key) return true;
    if (k === "Wheel up/down") return key === "Wheel up" || key === "Wheel down";
    if (k === "Numpad 1–9") return /^Numpad [1-9]$/.test(key);
    return false;
  })()).sort((a, b) => a.keys.length - b.keys.length || (a.top || 99) - (b.top || 99)); // the plain key first, then combos
}

function kbMap(redraw) {
  const K = S.kb;
  const all = kbRows().filter((r) => r.mode === K.mapMode);
  const modes = KB_MODES.filter((m) => kbRows().some((r) => r.mode === m));
  if (!modes.includes(K.mapMode) && modes.length) K.mapMode = modes[0];
  const pills = el("div", { class: "kb-pills", role: "group", "aria-label": "Mode" },
    modes.map((m) => el("button", { class: "kb-pill" + (K.mapMode === m ? " on" : ""), "aria-pressed": String(K.mapMode === m), onclick: () => { K.mapMode = m; K.key = null; redraw(); } }, m)));
  if (K.device === "gamepad") return el("div", {}, el("div", { class: "card empty" }, "The map shows keyboards and sticks. Use List for gamepad binds."));
  if (K.device === "joystick") return el("div", {}, el("div", { class: "kb-tools" }, pills), kbStickGrid(all, redraw));

  const keyEl = (name, w) => {
    if (!name) return el("span", { class: "kb-gap", style: `--w:${w}` });
    const on = kbOnKey(all, name);
    const first = on[0];
    const col = first ? KB_COL[first.cat] : null;
    const mine = on.some((r) => r.src === "yours");
    return el("button", { class: "kb-cap" + (on.length ? " used" : "") + (K.key === name ? " sel" : ""), style: `--w:${w};${col ? "--c:" + col : ""}`,
      title: on.length ? on.map((r) => (r.keys.length > 1 ? r.keys.join(" + ") + ": " : "") + r.label).join("\n") : name + ": not used in " + K.mapMode,
      onclick: () => { K.key = K.key === name ? null : name; redraw(); } },
      el("span", { class: "kb-cap-k" }, kbShort(name)),
      first ? el("span", { class: "kb-cap-a" }, first.label.replace(/^(Toggle|Activate) /, "")) : null,
      on.length > 1 ? el("span", { class: "kb-cap-n" }, "+" + (on.length - 1)) : null,
      mine ? el("i", { class: "kb-cap-dot", title: "Changed by you" }) : null);
  };
  const block = (rows, cls) => el("div", { class: "kb-block " + (cls || "") }, rows.map((r) => el("div", { class: "kb-krow" }, r.map(([n, w]) => keyEl(n, w)))));
  const mouse = el("div", { class: "kb-block kb-mouse" }, el("div", { class: "kb-mouse-h" }, "Mouse"), KB_MOUSE.map((m) => el("div", { class: "kb-krow" }, keyEl(m, 3))));
  const picked = K.key ? kbOnKey(all, K.key) : null;
  const side = el("aside", { class: "card kb-keycard" },
    picked ? [el("div", { class: "kb-keycard-h" }, el("kbd", { class: "kb-key big" }, K.key), el("div", {}, el("b", {}, `${K.key} in ${K.mapMode}`), el("div", { class: "faint" }, picked.length ? `${picked.length} action${picked.length === 1 ? "" : "s"}` : "Not used"))),
      picked.map((r) => el("div", { class: "kb-keycard-row" }, el("div", { class: "grow" }, el("b", {}, r.label), el("div", { class: "faint" }, r.keys.length > 1 ? "With " + r.keys.slice(0, -1).join(" + ") : r.group)),
        r.src === "yours" ? el("span", { class: "badge red tiny" }, "Yours") : null, r.how ? el("span", { class: "kb-how " + r.how.split(" ")[0].toLowerCase() }, r.how) : null)),
      !picked.length ? el("div", { class: "faint", style: "margin-top:8px" }, `Free in ${K.mapMode}: a good spot for something new.`) : null]
      : [el("b", {}, "Click a key"), el("div", { class: "faint", style: "margin-top:6px" }, "to see everything on it in " + K.mapMode + ", including combos with Alt, Ctrl and Shift.")]);
  const cats = [...new Set(all.map((r) => r.cat))];
  const legend = el("div", { class: "kb-legend" }, cats.map((c) => el("span", {}, el("i", { style: "background:" + KB_COL[c] }), KB_CAT_NAME[c])),
    el("span", {}, el("i", { class: "dot" }), "Changed by you"));
  return el("div", {}, el("div", { class: "kb-tools" }, pills),
    el("div", { class: "kb-mapwrap" },
      el("div", { class: "kb-board" }, block(KB_LAYOUT, "main"), el("div", { class: "kb-side-blocks" }, block(KB_NAV, "nav"), block(KB_PAD, "pad")), mouse),
      side),
    legend);
}

function kbStickGrid(rows, redraw) {
  const lay = S.kb.data?.layouts?.[S.kb.layout];
  const inst = [...new Set(rows.map((r) => r.instance))].sort();
  (lay?.devices || []).filter((x) => x.kind === "joystick").forEach((x) => { if (!inst.includes(x.instance)) inst.push(x.instance); });
  if (!inst.length) return el("div", { class: "card empty" }, "No joystick binds in this keybindings file.");
  const panel = (i) => {
    const mine = rows.filter((r) => r.instance === i && !r.unbound);
    const dv = (lay?.devices || []).find((x) => x.kind === "joystick" && x.instance === i);
    const btn = (k) => mine.filter((r) => r.keys?.[r.keys.length - 1] === k);
    const maxBtn = Math.max(12, ...mine.map((r) => +((r.keys?.[r.keys.length - 1] || "").match(/^Button (\d+)$/)?.[1] || 0)));
    const tile = (k) => {
      const on = btn(k);
      const col = on[0] ? KB_COL[on[0].cat] : null;
      return el("div", { class: "kb-tile" + (on.length ? " used" : ""), style: col ? "--c:" + col : "", title: on.map((r) => r.label).join("\n") || "Free in " + S.kb.mapMode },
        el("div", { class: "kb-tile-k" }, k, on[0]?.how ? el("span", { class: "kb-how " + on[0].how.split(" ")[0].toLowerCase() }, on[0].how) : null),
        el("div", { class: "kb-tile-a" }, on.length ? on[0].label + (on.length > 1 ? ` +${on.length - 1}` : "") : "Free"));
    };
    const others = [...new Set(mine.map((r) => r.keys?.[r.keys.length - 1]).filter((k) => k && !/^Button \d+$/.test(k)))].sort();
    return el("section", { class: "card kb-stick" },
      el("div", { class: "kb-stick-h" }, el("b", {}, dv?.side === "left" ? "Left stick" : dv?.side === "right" ? "Right stick" : "Joystick " + i),
        el("span", { class: "faint" }, (dv?.name || "Joystick") + " · js" + i)),
      el("h3", { class: "kb-group-h" }, "Buttons"),
      el("div", { class: "kb-tiles" }, Array.from({ length: maxBtn }, (_, n) => tile("Button " + (n + 1)))),
      others.length ? [el("h3", { class: "kb-group-h" }, "Hats & axes"), el("div", { class: "kb-tiles" }, others.map(tile))] : null);
  };
  const cats = [...new Set(rows.map((r) => r.cat))];
  return el("div", {}, el("div", { class: "kb-sticks" }, inst.map(panel)),
    el("div", { class: "kb-legend" }, cats.map((c) => el("span", {}, el("i", { style: "background:" + KB_COL[c] }), KB_CAT_NAME[c])), el("span", { class: "faint" }, "Grey tiles are free in " + S.kb.mapMode)));
}

// ---------------------------------------------------------------------------
// Refinery: estimate time, cost and SCU out for every method. Method yield,
// time and cost are learned from real work orders players reported to UEX
// (refineries_audits); each refinery's bonus per material is from
// refineries_yields. The in-game terminal's quote is always the final word.
// ---------------------------------------------------------------------------
const REF_UNITS_PER_SCU = 100; // UEX reports refinery quantities in cSCU
S.ref = { terminal: null, rows: [], sel: null };
S.refQuotes = [];
S.refJobs = [];

function cmpVer(a, b) {
  const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}
const median = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// y = k·x^p, fitted on log–log scales (refining time and fees grow slower than
// the amount: small loads take nearly as long as big ones). Falls back to a
// plain ratio when there's only one report or the amounts are all alike.
function fitCurve(pts) {
  pts = pts.filter(([x, y]) => x > 0 && y > 0);
  if (!pts.length) return null;
  // One report (or all the same size): assume growth with the square root of the amount.
  const ratio = { k: median(pts.map(([x, y]) => y / Math.sqrt(x))), p: 0.5 };
  const L = pts.map(([x, y]) => [Math.log(x), Math.log(y)]);
  const n = L.length, sx = L.reduce((t, q) => t + q[0], 0), sy = L.reduce((t, q) => t + q[1], 0);
  const sxx = L.reduce((t, q) => t + q[0] * q[0], 0), sxy = L.reduce((t, q) => t + q[0] * q[1], 0);
  const den = n * sxx - sx * sx;
  if (n < 2 || den < 1e-6) return ratio;
  const p = Math.min(1.3, Math.max(0.1, (n * sxy - sx * sy) / den));
  const k = Math.exp((sy - p * sx) / n);
  return { k, p };
}
const curve = (f, x) => f.k * Math.pow(x, f.p);
const methodKey = (name) => normName(name).split(" ")[0];

// How refining works at the terminal:
// - yield depends only on the method's yield tier (High 45%, Moderate 38.25%,
//   Low 31.5% of what goes in), times the station's bonus for the commodity;
// - the fee depends on the cost tier and grows with the amount;
// - each method has a fixed time multiplier (XCR 0.5 … Dinyx 48).
// Time and fee scale are learned from your saved quotes (workload changes both).
const METHOD_TRAITS = {
  dinyx:             { y: "H", c: "L", t: 48,  speed: "Slowest" },
  ferron:            { y: "H", c: "M", t: 16,  speed: "Very slow" },
  thermonatic:       { y: "M", c: "L", t: 12,  speed: "Slow" },
  pyrometric:        { y: "H", c: "H", t: 8,   speed: "Slightly fast" },
  electrostarolysis: { y: "M", c: "M", t: 4,   speed: "Moderate speed" },
  kazen:             { y: "L", c: "L", t: 3,   speed: "Slightly slow" },
  gaskin:            { y: "M", c: "H", t: 2,   speed: "Fast" },
  cormack:           { y: "L", c: "M", t: 1,   speed: "Very fast" },
  xcr:               { y: "L", c: "H", t: 0.5, speed: "Fastest" },
};
const TIER_NAME = { H: "High", M: "Moderate", L: "Low" };
const COST_REL = { L: 1, M: 127 / 63, H: 383 / 63 };
// Yield: every commodity keeps the same share for a given method (High 45%,
// Moderate 38.25%, Low 31.5% of what goes in), and the station's bonus for
// that commodity multiplies it (+1% at HUR-L2 for Corundum: 45% × 1.01 =
// 45.45%, which gives exactly the 414 and 211 your two Corundum lots kept).
// Quality doesn't change it. A material whose saved quotes don't fit that
// (construction materials at Levski kept 20%, not 48.6%) gets its own factor
// learned from those quotes, shown on the page.
const BASE_YIELD = { H: 0.45, M: 0.3825, L: 0.315 };
const keptWith = (base, bonus) => Math.max(0, Math.min(1, base * (1 + bonus / 100)));
const matKey = (name) => normName(String(name || "").replace(/\((raw|ore)\)/gi, ""));
function refObservations(quotes, audits, bonusAt, bonusByName = () => null) {
  const obs = [];
  for (const q of quotes || []) {
    const known = q.id_terminal != null && q.id_terminal !== "";
    const given = q.bonus != null && q.bonus !== "";
    // Bonus: as saved; else UEX's table for that refinery and material (by id, or by name).
    const byName = !given && !known && q.terminal ? bonusByName(q.terminal, q.material) : null;
    const bonus = given ? Number(q.bonus) : known && q.id_commodity != null ? bonusAt(q.id_terminal, q.id_commodity) : byName ?? 0;
    obs.push({ src: "quote", key: methodKey(q.method || ""), mat: matKey(q.material), name: q.material, q: +q.quantity, out: +q.yield,
      cost: +q.cost || 0, min: +q.minutes || 0, bonus, given, terminal: q.terminal || "", hasTerminal: known || given || !!q.terminal });
  }
  return obs.filter((o) => o.q > 0 && o.out > 0 && METHOD_TRAITS[o.key]);
}
// Orders other players chose to share (Industrial › Refinery timers). Loaded
// once per session, without who shared them; yours are left out (they're in
// your own quotes already). Odd ones are dropped before they count.
S.refShared = null;
async function loadSharedOrders(force) {
  if (S.refShared && !force) return S.refShared;
  try { const l = await sc("refinery_shared_list"); S.refShared = Array.isArray(l) ? l : []; } catch { S.refShared = S.refShared || []; }
  return S.refShared;
}
function sharedObservations(shared, own, bonusAt, bonusByName) {
  const obs = refObservations((shared || []).filter((o) => !o.mine), [], bonusAt, bonusByName).map((o) => ({ ...o, shared: true }));
  if (!obs.length) return [];
  const mine = refObservations(own || [], [], bonusAt, bonusByName);
  // Kept share: within 25% of the middle of everyone's for that method and material.
  const kept = (o) => o.out / o.q;
  const groups = {};
  for (const o of [...obs, ...mine]) (groups[o.key + "|" + o.mat] = groups[o.key + "|" + o.mat] || []).push(kept(o));
  // Time: within 4× of the middle for the amount, across all methods.
  const tnorm = (o) => o.min / METHOD_TRAITS[o.key].t / Math.sqrt(o.q);
  const tm = median([...obs, ...mine].filter((o) => o.min > 0).map(tnorm));
  return obs.filter((o) => {
    const g = groups[o.key + "|" + o.mat], m = median(g);
    if (g.length >= 3 && Math.abs(kept(o) - m) > 0.25 * m) return false;
    if (kept(o) > 0.9) return false;
    if (tm && o.min > 0 && (tnorm(o) > tm * 4 || tnorm(o) < tm / 4)) return false;
    return true;
  });
}

const isSalvage = (name) => /construction|salvage|rubble|rmc|recycled|scrap/i.test(name || "");
const stationKey = (o, i) => (matKey(o.terminal) || "?" + i);

// Fit y = k·x^p where the growth p comes only from quotes taken at the same
// refinery (workload differs between refineries), and k from the refinery
// asked about, else the middle of all refineries' scales.
function fitByStation(pts, here) {
  pts = pts.filter((q) => q.x > 0 && q.y > 0);
  if (!pts.length) return { fit: null, local: false };
  const groups = {};
  for (const q of pts) (groups[q.s] = groups[q.s] || []).push(q);
  let sxx = 0, sxy = 0;
  for (const g of Object.values(groups)) {
    if (new Set(g.map((q) => q.x)).size < 2) continue;
    const mx = g.reduce((t, q) => t + Math.log(q.x), 0) / g.length, my = g.reduce((t, q) => t + Math.log(q.y), 0) / g.length;
    for (const q of g) { sxx += (Math.log(q.x) - mx) ** 2; sxy += (Math.log(q.x) - mx) * (Math.log(q.y) - my); }
  }
  const p = sxx > 1e-6 ? Math.min(1.3, Math.max(0.1, sxy / sxx)) : 0.5;
  const scale = (g) => median(g.map((q) => q.y / Math.pow(q.x, p)));
  const h = here.filter((q) => q.x > 0 && q.y > 0);
  if (h.length) return { fit: { k: scale(h), p }, local: true };
  return { fit: { k: median(Object.values(groups).map(scale)), p }, local: false };
}

function refineryModel(methods, obs, terminal = "") {
  const ms = (methods || []).map((m) => {
    const key = methodKey(m.name);
    return { name: /^cormack$/i.test(m.name.trim()) ? "Cormack Method" : m.name, key, code: m.code, tr: METHOD_TRAITS[key] };
  }).filter((m) => m.tr);
  const quotes = obs.filter((o) => o.src === "quote");
  // Per-material factor: 1 unless your quotes for it say otherwise (rounding
  // on small loads aside, so within 1.5% counts as 1).
  const C = {};
  for (const mat of new Set(quotes.map((o) => o.mat))) {
    const os = quotes.filter((o) => o.mat === mat);
    const f = median(os.map((o) => (o.out / o.q) / keptWith(BASE_YIELD[METHOD_TRAITS[o.key].y], o.bonus)));
    C[mat] = { f: Math.abs(f - 1) < 0.015 ? 1 : f, unsure: os.every((o) => !o.hasTerminal) };
  }
  const tk = matKey(terminal);
  const atHere = (o) => tk && matKey(o.terminal) && tk.startsWith(matKey(o.terminal));
  const here = quotes.filter(atHere);
  const pts = (f, val) => quotes.filter(f).map((o, i) => ({ x: o.q, y: val(o), s: stationKey(o, i), here: atHere(o) }));
  const tp = pts((o) => o.min > 0, (o) => o.min / METHOD_TRAITS[o.key].t);
  const cp = pts((o) => o.cost > 0, (o) => o.cost / COST_REL[METHOD_TRAITS[o.key].c]);
  const tq = fitByStation(tp, tp.filter((q) => q.here)), cq = fitByStation(cp, cp.filter((q) => q.here));
  // Salvage without quotes of its own borrows from your other salvage quotes.
  const sf = Object.entries(C).filter(([m]) => isSalvage(m)).map(([, c]) => c.f);
  return { methods: ms, C, salvageF: sf.length ? median(sf) : null, time: tq.fit, cost: cq.fit, timeLocal: tq.local, costLocal: cq.local,
    exact: new Set(here.map((o) => o.mat + "|" + o.key)), nQuotes: quotes.length };
}

// Station bonuses seen at the terminal that UEX's table may not list.
// Levski: Construction Salvage +8%, Construction Rubble +9%.
const KNOWN_BONUSES = [
  { station: "levski", id: -1001, material: "Construction Material Salvage", value: 8 },
  { station: "levski", id: -1002, material: "Construction Rubble", value: 9 },
];
function addKnownBonuses(yields) {
  for (const k of KNOWN_BONUSES) {
    const at = yields.filter((y) => [y.city_name, y.space_station_name, y.terminal_name].some((n) => n && matKey(n).includes(k.station)));
    if (!at.length || at.some((y) => matKey(y.commodity_name) === matKey(k.material))) continue;
    const t = at[0];
    yields.push({ id_terminal: t.id_terminal, star_system_name: t.star_system_name, terminal_name: t.terminal_name, city_name: t.city_name,
      space_station_name: t.space_station_name, id_commodity: k.id, commodity_name: k.material, value: k.value });
  }
}

// Estimate one method for a work order: rows = [{ id_commodity, name, scu }].
function refineQuote(fit, model, rows, bonus) {
  const scu = rows.reduce((t, r) => t + r.scu, 0);
  const units = scu * REF_UNITS_PER_SCU;
  const rank = { quote: 4, learned: 3, salvage: 2, standard: 1 };
  let src = "quote";
  const per = rows.map((r) => {
    const b = bonus[r.id_commodity] || 0, mk = matKey(r.name), c = model.C[mk];
    const borrow = !c && isSalvage(r.name) && model.salvageF != null;
    const f = c ? c.f : borrow ? model.salvageF : 1;
    const s1 = c && model.exact.has(mk + "|" + fit.key) ? "quote" : c && c.f !== 1 ? "learned" : borrow ? "salvage" : "standard";
    if ((rank[s1] || 0) < (rank[src] || 0)) src = s1;
    const kept = keptWith(BASE_YIELD[fit.tr.y] * f, b);
    return { ...r, bonus: b, y: kept, out: r.scu * kept, src: s1 };
  });
  const out = per.reduce((t, r) => t + r.out, 0);
  const minutes = model.time && units ? Math.max(0.5, fit.tr.t * curve(model.time, units)) : null;
  const cost = model.cost && units ? COST_REL[fit.tr.c] * curve(model.cost, units) : null;
  return { fit, scu, out, y: scu ? out / scu : 0, src, minutes, cost, per };
}
const SRC_LABEL = { quote: "your quote", learned: "from your quotes for this material", salvage: "from your other salvage quotes", standard: "standard yield × station bonus" };

function fmtDur(min) {
  if (min == null) return "—";
  if (min < 1) return `${Math.max(1, Math.round(min * 60))}s`;
  const m = Math.round(min), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${mm}m`;
}
const fmtScu = (x) => (Math.round(x * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });

PAGES.refinery = () => {
  const R = S.ref;
  const left = el("div", { class: "card ref-order" }, el("div", { class: "empty" }, "Loading refinery data from UEX…"));
  const bestBox = el("div", { class: "card ref-best" });
  const methodsBox = el("div", { class: "card flush" }, el("div", { class: "empty" }, "Loading…"));
  const selBox = el("div", { class: "card ref-sel" });
  const jobsBox = el("div");
  const quotesBox = el("div", { class: "card" });
  let methods = [], audits = [], model = { methods: [], C: {} }, yields = [], caps = [], commodities = [], terminals = [];

  const bonusByName = (term, material) => {
    const tk = matKey(term), mk = matKey(material);
    const y = yields.find((x) => matKey(x.commodity_name) === mk && [x.city_name, x.space_station_name, x.terminal_name].some((n) => n && matKey(n).startsWith(tk)));
    return y ? Number(y.value) || 0 : null;
  };
  const bonusAt = (t, c) => { const y = yields.find((x) => String(x.id_terminal) === String(t) && String(x.id_commodity) === String(c)); return y ? Number(y.value) || 0 : 0; };
  const bonusMap = (t = R.terminal) => {
    const m = {};
    for (const y of yields) if (String(y.id_terminal) === String(t)) m[y.id_commodity] = Number(y.value) || 0;
    // Materials UEX doesn't list: use the bonus from your latest saved quote at this refinery.
    const tk = matKey((termById(t) || {}).label || "");
    for (const c of commodities) {
      if (c.id >= 0 || m[c.id] != null || !tk) continue;
      const q = S.refQuotes.filter((x) => x.bonus != null && x.bonus !== "" && matKey(x.material) === matKey(c.name) && matKey(x.terminal) && tk.startsWith(matKey(x.terminal))).pop();
      if (q) m[c.id] = Number(q.bonus);
    }
    return m;
  };
  const rowsNow = () => R.rows.filter((r) => r.scu > 0).map((r) => ({ ...r, name: (commodities.find((c) => c.id === r.id_commodity) || {}).name || "?" }));
  const termById = (id) => terminals.find((t) => String(t.id) === String(id));
  const terminalName = () => (termById(R.terminal) || {}).label || "";
  const rebuild = () => {
    const sharedObs = sharedObservations(S.refShared, S.refQuotes, bonusAt, bonusByName);
    model = refineryModel(methods, [...refObservations(S.refQuotes, audits, bonusAt, bonusByName), ...sharedObs], terminalName());
    model.nShared = sharedObs.length;
  };

  // Which refinery gives this load the most extra SCU (bonus table from UEX).
  const drawBest = () => {
    const rows = rowsNow();
    if (!rows.length || !terminals.length) { setKids(bestBox, null); bestBox.style.display = "none"; return; }
    bestBox.style.display = "";
    const gain = (t) => { const b = bonusMap(t.id); return rows.reduce((s2, r) => s2 + r.scu * (b[r.id_commodity] || 0) / 100, 0); };
    const ranked = terminals.map((t) => ({ t, g: gain(t), load: (caps.find((c) => String(c.id_terminal) === String(t.id)) || {}).value })).sort((x, y) => y.g - x.g);
    const top = ranked.slice(0, 4);
    const cur = ranked.find((x) => String(x.t.id) === String(R.terminal));
    if (cur && !top.includes(cur)) top.push(cur);
    setKids(bestBox,
      el("h2", {}, "Best refineries for this load"),
      el("table", {}, el("tbody", {}, top.map((x) => el("tr", { class: "ref-row" + (String(x.t.id) === String(R.terminal) ? " on" : ""), onclick: () => { R.terminal = x.t.id; rebuild(); drawOrder(); drawAll(); } },
        el("td", {}, x.t.label),
        el("td", { class: "num " + (x.g > 0 ? "pos" : x.g < 0 ? "neg" : "faint"), style: "white-space:nowrap" }, (x.g >= 0 ? "+" : "") + fmtScu(x.g) + " SCU"),
        el("td", { class: "num faint", style: "white-space:nowrap", title: "UEX's workload reading for this refinery (UEX doesn't say exactly what it measures)" }, x.load != null ? "load " + fmt(x.load) : ""))))),
      el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1));margin-top:6px" }, "Extra SCU from each refinery's bonus for your materials. Click one to use it."));
  };

  const drawResults = () => {
    const rows = rowsNow(), bonus = bonusMap();
    if (!rows.length) {
      setKids(methodsBox, el("div", { class: "empty" }, "Add the material from your refinery terminal to compare methods."));
      setKids(selBox, null); selBox.style.display = "none";
      return;
    }
    selBox.style.display = "";
    const quotes = model.methods.map((f) => refineQuote(f, model, rows, bonus)).sort((a, b) => b.out - a.out);
    const best = Math.max(...quotes.map((q) => q.out));
    const timed = quotes.filter((q) => q.minutes != null);
    const fast = timed.length ? Math.min(...timed.map((q) => q.minutes)) : null;
    const highYield = timed.filter((q) => q.fit.tr.y === "H");
    const perHour = (q) => q.out / Math.max(1, q.minutes / 60);
    const bal = highYield.length ? highYield.reduce((a, b) => (perHour(b) > perHour(a) ? b : a)) : null;
    if (!R.sel || !quotes.some((q) => q.fit.key === R.sel)) R.sel = (bal || quotes[0]).fit.key;
    setKids(methodsBox,
      el("div", { class: "row", style: "padding:14px 16px" }, el("h2", { class: "grow", style: "margin:0" }, "Compare methods · click one", el("span", { class: "badge tiny", title: "Rough estimates. Check the refinery terminal before you confirm." }, "Estimates")),
        el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Sorted by SCU out")),
      el("div", { style: "overflow-x:auto" }, el("table", { class: "ref-table" },
        el("thead", {}, el("tr", {}, el("th", {}, "Method"), el("th", {}, "Time"), el("th", { class: "num" }, "Fee"), el("th", { class: "num" }, "Yield"), el("th", { class: "num" }, "SCU out"), el("th", {}))),
        el("tbody", {}, quotes.map((q) => el("tr", { class: "ref-row" + (q.fit.key === R.sel ? " on" : ""), onclick: () => { R.sel = q.fit.key; drawResults(); } },
          el("td", {}, el("b", {}, q.fit.name),
            el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `${TIER_NAME[q.fit.tr.y]} yield · ${TIER_NAME[q.fit.tr.c]} cost · ${q.fit.tr.speed}`)),
          el("td", {}, fmtDur(q.minutes)),
          el("td", { class: "num" }, q.cost == null ? "—" : fmt(q.cost) + " aUEC"),
          el("td", { class: "num" }, (q.y * 100).toFixed(1) + "%", el("div", { class: "ref-src " + q.src }, SRC_LABEL[q.src])),
          el("td", { class: "num", style: "font-size:calc(15px * var(--ts, 1));font-weight:700" }, fmtScu(q.out)),
          el("td", {}, el("div", { class: "row", style: "gap:6px;flex-wrap:wrap" },
            q.out === best ? el("span", { class: "badge green" }, "Most SCU") : null,
            fast != null && q.minutes === fast ? el("span", { class: "badge blue" }, "Fastest") : null,
            bal && q === bal ? el("span", { class: "badge amber" }, "Best per hour") : null))))))),
      el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1));padding:8px 16px 12px" },
        `Yield: every commodity keeps 45% (High), 38.25% (Moderate) or 31.5% (Low yield methods), times this station's bonus for it. ` +
        (Object.entries(model.C).filter(([, c]) => c.f !== 1).length
          ? `Your quotes show these keep a different share: ${Object.entries(model.C).filter(([, c]) => c.f !== 1).map(([m, c]) => `${(S.refQuotes.find((q) => matKey(q.material) === m) || {}).material || m} ${(c.f * 100).toFixed(0)}% of that`).join(", ")}. `
          : "") +
        (model.salvageF != null ? `Other salvage without quotes uses ${(model.salvageF * 100).toFixed(0)}% of that. ` : "") +
        `Time and fee: from your ${S.refQuotes.length} saved quote${S.refQuotes.length === 1 ? "" : "s"}${model.nShared ? ` and ${model.nShared} order${model.nShared === 1 ? "" : "s"} other players shared` : ""}, ${model.timeLocal ? "at this refinery" : "at other refineries (workload changes both)"}.`));

    const q = quotes.find((x) => x.fit.key === R.sel) || quotes[0];
    const ready = q.minutes != null ? new Date(Date.now() + q.minutes * 60e3) : null;
    const stat = (v, l, cls) => el("div", { class: "db-stat" + (cls ? " " + cls : "") }, el("div", { class: "v" }, v), el("div", { class: "label" }, l));
    setKids(selBox,
      el("div", { class: "row", style: "align-items:flex-start;flex-wrap:wrap" },
        el("div", { class: "grow" }, el("div", { class: "label" }, "Selected"), el("div", { class: "db-title", style: "font-size:calc(22px * var(--ts, 1))" }, q.fit.name), el("div", { class: "sub", style: "margin:0" }, "at " + terminalName())),
        el("button", { class: "primary", disabled: q.minutes == null, title: q.minutes == null ? "Needs time data for this method" : "", onclick: () => trackJob(q) }, "I started this job · track it")),
      el("div", { class: "db-stats" },
        stat(fmtScu(q.out) + " SCU", "SCU out", "good"),
        stat(fmtDur(q.minutes), "Refining time"),
        stat(ready ? ready.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "—", "Ready if started now"),
        stat(q.cost == null ? "—" : fmt(q.cost) + " aUEC", "Refinery fee")),
      el("table", { style: "margin-top:12px" },
        el("thead", {}, el("tr", {}, el("th", {}, "Material"), el("th", { class: "num" }, "Raw in"), el("th", { class: "num" }, "Kept"), el("th", { class: "num" }, "Refinery bonus"), el("th", { class: "num" }, "SCU out"))),
        el("tbody", {}, q.per.map((r) => el("tr", {},
          el("td", {}, el("b", {}, r.name), el("div", { class: "ref-src " + r.src }, SRC_LABEL[r.src])),
          el("td", { class: "num" }, fmtScu(r.scu)), el("td", { class: "num" }, (r.y * 100).toFixed(1) + "%"),
          el("td", { class: "num " + (r.bonus > 0 ? "pos" : r.bonus < 0 ? "neg" : "faint") }, (r.bonus > 0 ? "+" : "") + r.bonus + "%"),
          el("td", { class: "num", style: "font-weight:700" }, fmtScu(r.out)))))),
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:10px" },
        model.mode === "add"
          ? "Kept = this method's yield for the material + the refinery's bonus (it offsets attrition). Estimates; the refinery terminal's quote is the final word. Save it below and Bastion gets more exact."
          : "Kept = this method's yield for the material × (1 + the refinery's bonus). Estimates; the refinery terminal's quote is the final word. Save it below and Bastion gets more exact."));
  };

  const drawQuotes = () => {
    const sel = (opts, cur) => opts.map(([v, l]) => el("option", { value: v, selected: String(v) === String(cur) }, l));
    const first = rowsNow()[0];
    const mSel = el("select", {}, sel(model.methods.map((m) => [m.name, m.name]), (model.methods.find((m) => m.key === R.sel) || {}).name));
    const cSel = el("select", {}, sel(commodities.map((c) => [c.id, c.name]), first ? first.id_commodity : ""));
    const tSel = el("select", {}, sel([["", "Not recorded"], ...terminals.map((t) => [t.id, t.label])], R.terminal || ""));
    const num = (ph, v) => el("input", { type: "number", min: "0", placeholder: ph, value: v ?? "" });
    const qty = num("e.g. 800", first ? Math.round(first.scu * REF_UNITS_PER_SCU) : ""), yld = num("e.g. 160"), cost = num("aUEC"), hh = num("h"), mm = num("m");
    const bon = num("e.g. 8", first ? bonusMap()[first.id_commodity] ?? "" : ""), qual = num("0", 0);
    bon.min = "-100";
    const syncBonus = () => { const b = bonusMap(tSel.value)[cSel.value]; if (b != null) bon.value = b; };
    cSel.addEventListener("change", syncBonus); tSel.addEventListener("change", syncBonus);
    const save = async () => {
      const c = commodities.find((x) => String(x.id) === cSel.value), t = termById(tSel.value);
      const quote = { method: mSel.value, material: c ? c.name : "", id_commodity: c ? c.id : null, terminal: t ? t.label : "", id_terminal: t ? t.id : null,
        quantity: +qty.value, yield: +yld.value, cost: +cost.value || 0, minutes: (+hh.value || 0) * 60 + (+mm.value || 0),
        bonus: bon.value === "" ? null : +bon.value, quality: +qual.value || 0 };
      try { S.refQuotes.unshift(await call("add_refinery_quote", { quote })); rebuild(); drawAll(); drawQuotes(); toast("Saved. Estimates updated.", "good"); }
      catch (e) { toast(String(e), "error"); }
    };
    setKids(quotesBox,
      el("h2", {}, "Save a real quote"),
      el("div", { class: "sub", style: "margin:0 0 10px" }, "Copy the numbers from the refinery terminal before you confirm. QTY and YIELD as the terminal shows them (in cSCU, so 800 = 8 SCU). The bonus is in the terminal's Material Specializations list. Flip through all nine methods for one load and Bastion learns that material and refinery completely."),
      el("div", { class: "ref-qform" },
        el("label", { class: "field" }, "Method", mSel), el("label", { class: "field" }, "Material", cSel), el("label", { class: "field" }, "Refinery", tSel),
        el("label", { class: "field" }, "QTY", qty), el("label", { class: "field" }, "YIELD", yld), el("label", { class: "field" }, "Total cost", cost),
        el("label", { class: "field" }, "Refinery bonus for it (%)", bon), el("label", { class: "field" }, "Quality", qual),
        el("label", { class: "field" }, "Processing time", el("div", { class: "row", style: "gap:6px;flex-wrap:nowrap" }, hh, el("span", { class: "faint" }, "h"), mm, el("span", { class: "faint" }, "m")))),
      el("div", { class: "row", style: "margin-top:10px" }, el("button", { class: "primary", onclick: save }, "Save quote")),
      S.refQuotes.length ? el("table", { style: "margin-top:14px" },
        el("thead", {}, el("tr", {}, el("th", {}, "Saved quotes"), el("th", { class: "num" }, "In → out"), el("th", { class: "num" }, "Kept"), el("th", { class: "num" }, "Cost"), el("th", { class: "num" }, "Time"), el("th"))),
        el("tbody", {}, S.refQuotes.map((qq) => el("tr", {},
          el("td", {}, el("b", {}, qq.method), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, [qq.material, qq.terminal || "", qq.bonus != null && qq.bonus !== "" ? (qq.bonus > 0 ? "+" : "") + qq.bonus + "%" : "", qq.note || ""].filter(Boolean).join(" · "))),
          el("td", { class: "num", style: "white-space:nowrap" }, `${fmtScu(qq.quantity / REF_UNITS_PER_SCU)} → ${fmtScu(qq.yield / REF_UNITS_PER_SCU)} SCU`),
          el("td", { class: "num" }, (100 * qq.yield / qq.quantity).toFixed(1) + "%"),
          el("td", { class: "num" }, qq.cost ? fmt(qq.cost) : "—"),
          el("td", { class: "num" }, fmtDur(qq.minutes)),
          el("td", { class: "num" }, el("button", { class: "small ghost", onclick: async () => {
            await call("remove_refinery_quote", { id: qq.id }); S.refQuotes = S.refQuotes.filter((x) => x.id !== qq.id); rebuild(); drawAll(); drawQuotes();
          } }, "Remove")))))) : null);
  };

  const trackJob = async (q) => {
    const job = {
      terminal: terminalName(), method: q.fit.name, minutes: Math.round(q.minutes), out_scu: Math.round(q.out * 100) / 100,
      materials: q.per.map((r) => ({ name: r.name, scu: r.scu, out: Math.round(r.out * 100) / 100 })),
      summary: `${q.fit.name} at ${terminalName()}`,
    };
    try { const j = await call("add_refinery_job", { job }); S.refJobs.unshift(j); drawJobs(); toast("Tracking it in Refinery timers. Bastion will tell you when it's ready.", "good"); }
    catch (e) { toast(String(e), "error"); }
  };
  const drawJobs = () => {
    const n = (S.refJobs || []).length, ready = (S.refJobs || []).filter((j) => j.started_at + j.minutes * 60 <= Date.now() / 1000).length;
    setKids(jobsBox, el("button", { class: "card ref-timerlink", onclick: () => go("reftimers") },
      el("span", { class: "ref-timerlink-ic", "aria-hidden": "true" }, setIcon("clock", 18)),
      el("span", { class: "grow" }, el("b", {}, n ? `${n} refinery order${n === 1 ? "" : "s"} running${ready ? ` · ${ready} ready` : ""}` : "Refinery timers"),
        el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Log the real order from the terminal and Bastion times it, and learns from it.")),
      el("span", { class: "faint" }, "Open ›")));
  };
  const drawAll = () => { drawBest(); drawResults(); };

  const drawOrder = () => {
    const bonus = bonusMap();
    const termSel = el("select", { onchange: (e) => { R.terminal = e.target.value; rebuild(); drawOrder(); drawAll(); } },
      terminals.map((t) => el("option", { value: String(t.id), selected: String(t.id) === String(R.terminal) }, t.label)));
    const list = el("div", { class: "ref-rows" });
    R.rows.forEach((r, i) => {
      const b = bonus[r.id_commodity] || 0;
      const ore = el("select", { "aria-label": "Material", onchange: (e) => { r.id_commodity = Number(e.target.value); drawOrder(); drawAll(); } },
        commodities.map((c) => el("option", { value: String(c.id), selected: String(c.id) === String(r.id_commodity) }, c.name)));
      const amt = el("input", { type: "number", min: "0", step: "0.01", value: r.scu || "", placeholder: "SCU", "aria-label": "Raw SCU" });
      amt.addEventListener("input", () => { r.scu = Math.max(0, parseFloat(amt.value) || 0); drawTotals(); drawAll(); });
      list.append(el("div", { class: "ref-line" }, ore, amt,
        el("span", { class: b > 0 ? "pos" : b < 0 ? "neg" : "faint", style: "font-weight:600" }, (b > 0 ? "+" : "") + b + "%"),
        el("button", { class: "small ghost", "aria-label": "Remove", onclick: () => { R.rows.splice(i, 1); drawOrder(); drawAll(); } }, "✕")));
    });
    const totals = el("div", { class: "row", style: "gap:28px;border-top:1px solid var(--line);padding-top:12px" });
    const drawTotals = () => setKids(totals,
      el("div", { class: "stat" }, el("span", { class: "label" }, "Raw SCU in"), el("span", { class: "value" }, fmtScu(R.rows.reduce((t, r) => t + (r.scu || 0), 0)))),
      el("div", { class: "stat" }, el("span", { class: "label" }, "Materials"), el("span", { class: "value" }, String(R.rows.length))));
    drawTotals();
    setKids(left,
      el("h2", {}, "Work order"),
      el("label", { class: "field" }, "Refinery", termSel),
      el("div", { class: "ref-line head" }, el("span", {}, "Material"), el("span", {}, "Raw SCU"), el("span", {}, "Bonus"), el("span")),
      list,
      el("div", { class: "row" },
        el("button", { onclick: () => { R.rows.push({ id_commodity: commodities[0]?.id, scu: 0 }); drawOrder(); } }, "+ Add material"),
        R.rows.length ? el("button", { class: "ghost", onclick: () => { R.rows = []; drawOrder(); drawAll(); } }, "Clear") : null),
      totals,
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Enter each material and amount (in SCU) as the refinery terminal lists them. Inert material isn't refined, so leave it out."));
  };

  Promise.all([uexCached("refineries_methods"), uexCached("refineries_yields"), uexCached("refineries_audits").catch(() => []),
    uexCached("refineries_capacities").catch(() => []), call("refinery_quotes").catch(() => []), loadSharedOrders()]).then(([m, y, a, c, q]) => {
    methods = m || []; yields = y || []; audits = a || []; caps = c || []; S.refQuotes = q || [];
    addKnownBonuses(yields);
    const tmap = new Map(), cmap = new Map();
    for (const r of [...yields, ...audits]) {
      if (r.id_terminal && !tmap.has(r.id_terminal)) tmap.set(r.id_terminal, { id: r.id_terminal, label: [r.space_station_name || r.city_name || r.outpost_name || r.terminal_name, r.star_system_name].filter(Boolean).join(" · ") });
      if (r.id_commodity && r.commodity_name && !cmap.has(r.id_commodity)) cmap.set(r.id_commodity, { id: r.id_commodity, name: r.commodity_name });
    }
    terminals = [...tmap.values()].sort((p, q2) => p.label.localeCompare(q2.label));
    // Materials from saved quotes that UEX doesn't list (like Construction Pieces).
    let extra = -1;
    for (const qq of S.refQuotes) if (qq.material && ![...cmap.values()].some((c2) => matKey(c2.name) === matKey(qq.material))) cmap.set(extra, { id: extra--, name: qq.material });
    commodities = [...cmap.values()].sort((p, q2) => p.name.localeCompare(q2.name));
    // Saved quotes without a material id (like the first one) get matched by name.
    for (const qq of S.refQuotes) if (qq.id_commodity == null) { const c2 = commodities.find((x) => matKey(x.name) === matKey(qq.material)); if (c2) qq.id_commodity = c2.id; }
    if (!R.terminal && terminals.length) R.terminal = terminals[0].id;
    if (!R.rows.length && commodities.length) R.rows.push({ id_commodity: commodities[0].id, scu: 0 });
    rebuild();
    drawOrder();
    drawAll();
    drawQuotes();
  }).catch((e) => setKids(left, el("div", { class: "empty" }, "Couldn't load refinery data from UEX: " + e)));

  drawJobs();
  return el("div", {},
    head("Refinery calculator", "Compare every refining method: time, fee and the SCU you get back"),
    el("div", { class: "banner warn ref-disclaimer", role: "note" },
      el("span", { class: "ref-mark", "aria-hidden": "true" }, "!"),
      el("span", {}, el("b", {}, "All figures here are rough estimates. "),
        "Yield, time and cost are worked out from standard method yields, UEX's station bonuses and your saved quotes, and can be off, especially at a refinery you haven't quoted or when its workload changes. ",
        "Always check the refinery terminal before you confirm: its numbers are the ones that count.")),
    el("div", { class: "ref-grid" },
      el("div", { class: "grid", style: "min-width:0;align-content:start" }, left, bestBox),
      el("div", { class: "grid", style: "min-width:0" }, jobsBox, methodsBox, selBox, quotesBox)));
};

// ---------------------------------------------------------------------------
// Industrial › Mining codex: every mineable material, what it's worth (UEX),
// and what your game says about it: inventory, refinery jobs, Wikelo goals
// and the blueprints that use it.
// ---------------------------------------------------------------------------
const CODEX_SHIP = "Ship mining", CODEX_ROC = "Vehicle (ROC)", CODEX_HAND = "Hand mining";
const CODEX = [
  ["Quantanium", CODEX_SHIP, "#c9a6ff", true], ["Taranite", CODEX_SHIP, "#7fd3c8"], ["Bexalite", CODEX_SHIP, "#ffb3d1"], ["Laranite", CODEX_SHIP, "#8fb7ff"],
  ["Agricium", CODEX_SHIP, "#ffd27a"], ["Borase", CODEX_SHIP, "#c7d38a"], ["Hephaestanite", CODEX_SHIP, "#ff9b7a"], ["Gold", CODEX_SHIP, "#f2cf5b"],
  ["Beryl", CODEX_SHIP, "#9ee0b5"], ["Titanium", CODEX_SHIP, "#b9c4d4"], ["Tungsten", CODEX_SHIP, "#9aa3b5"], ["Copper", CODEX_SHIP, "#e0965c"],
  ["Iron", CODEX_SHIP, "#b08f7a"], ["Corundum", CODEX_SHIP, "#d98f9a"], ["Quartz", CODEX_SHIP, "#e3e8f0"], ["Aluminum", CODEX_SHIP, "#c9d2dc"],
  ["Hadanite", CODEX_ROC, "#ff8fb8"], ["Aphorite", CODEX_ROC, "#a99cff"], ["Dolivine", CODEX_ROC, "#8fe0a0"], ["Janalite", CODEX_ROC, "#ffd08f"],
  ["Beradom", CODEX_HAND, "#9fd6ff"], ["Feynmaline", CODEX_HAND, "#ffb38a"], ["Glacosite", CODEX_HAND, "#bfe8ff"],
].map(([name, kind, color, volatile]) => ({ name, kind, color, volatile: !!volatile }));
const CX = { q: "", kind: "all", pick: "Laranite", bps: null, prices: {}, view: "materials" };
const cxKey = (s) => normName(String(s || "").replace(/\((raw|ore)\)/i, ""));
const cxMatch = (s, m) => cxKey(s).includes(normName(m));

PAGES.codex = () => {
  const listBox = el("div", { class: "cx-list" }), detail = el("div", { class: "cx-detail" });
  const search = el("input", { type: "search", placeholder: "Find a material", "aria-label": "Find a material", value: CX.q,
    oninput: (e) => { CX.q = e.target.value; drawList(); } });
  const kinds = el("div", { class: "row", style: "gap:6px;flex-wrap:wrap" });
  const drawKinds = () => setKids(kinds, [["all", "All"], ["ship", "Ship"], ["roc", "ROC"], ["hand", "Hand"]].map(([id, l]) =>
    el("button", { class: "small" + (CX.kind === id ? " primary" : " ghost"), "aria-pressed": String(CX.kind === id), onclick: () => { CX.kind = id; drawKinds(); drawList(); } }, l)));
  const kindOf = { ship: CODEX_SHIP, roc: CODEX_ROC, hand: CODEX_HAND };
  const drawList = () => {
    const q = CX.q.trim().toLowerCase();
    const shown = CODEX.filter((m) => (CX.kind === "all" || m.kind === kindOf[CX.kind]) && m.name.toLowerCase().includes(q));
    setKids(listBox, shown.length ? shown.map((m) => el("button", { class: "cx-item" + (m.name === CX.pick ? " on" : ""), "aria-current": m.name === CX.pick ? "true" : null,
      onclick: () => { CX.pick = m.name; drawList(); drawDetail(); } },
      el("i", { class: "cx-sw", style: `background:${m.color}` }), el("span", { class: "grow" }, m.name),
      el("small", { class: "faint" }, m.kind === CODEX_SHIP ? "Ship" : m.kind === CODEX_ROC ? "ROC" : "Hand"))) : el("div", { class: "empty" }, "No material matches."));
  };
  const kv = (rows) => el("div", { class: "cx-kv" }, rows.flatMap(([k, v]) => [el("span", { class: "faint" }, k), el("b", {}, v)]));
  const drawDetail = () => {
    const m = CODEX.find((x) => x.name === CX.pick) || CODEX[0];
    const have = bpHave(m.name);
    const jobs = (S.refJobs || []).filter((j) => (j.materials || []).some((x) => cxMatch(x.name, m.name)));
    const goals = (WK.data?.contracts || []).filter((c) => (WK.goals || S.state?.wikelo?.goals || []).includes(c.id) && (c.needs || []).some((n) => cxMatch(n.item, m.name)));
    const bps = (CX.bps || []).filter((b) => (b.ingredients || []).some((i) => cxMatch(i.name, m.name)));
    const pr = CX.prices[m.name];
    const priceRows = pr === undefined ? [["Prices", "Loading from UEX…"]] : pr && pr.length ? pr.map((x) => [x.label, x.best ? `${fmt(x.best.price_sell)} aUEC per SCU at ${x.best.terminal_name}` : "No reported sell price"]) : [["Prices", "UEX doesn't list it"]];
    const status = (b) => bpCanCraft(b) ? ["Can craft now", "badge green"] : b.owned ? ["Owned", "badge"] : b.wanted ? ["★ Wanted", "badge amber"] : ["Not owned", "badge faint"];
    setKids(detail,
      el("div", { class: "row", style: "gap:14px;align-items:center" },
        el("span", { class: "cx-ic", style: `background:${m.color}`, "aria-hidden": "true" }),
        el("div", { class: "grow" }, el("div", { class: "label" }, m.kind), el("h2", { style: "margin:0;font-size:calc(26px * var(--ts, 1))" }, m.name)),
        m.volatile ? el("span", { class: "badge amber" }, "Volatile · sell or refine it fast") : null),
      el("div", { class: "cx-cards" },
        el("div", { class: "card" }, el("h3", {}, "About it"), kv([
          ["Mined with", m.kind === CODEX_SHIP ? "A mining ship (Prospector, MOLE…)" : m.kind === CODEX_ROC ? "A ROC, or by hand" : "A hand-held multi-tool"],
          ["Then", m.kind === CODEX_SHIP ? "Refine the ore, then sell" : "Sell it as it is"]])),
        el("div", { class: "card" }, el("h3", {}, "What it's worth"), kv(priceRows),
          el("button", { class: "link", style: "margin-top:8px", onclick: () => { S.marketPick = m.name; S.ui.marketView = ""; go("market"); } }, "See it in Commodities ›"))),
      el("div", { class: "card" }, el("h3", {}, "From your game"),
        el("div", { class: "cx-three" },
          el("div", {}, el("div", { class: "faint" }, "In your inventory"), el("b", { class: "mono cx-big" }, String(have.count || 0)), el("div", { class: "faint" }, have.places.slice(0, 2).join(", ") || (S.inv ? "None stored" : "Open your inventory in the game"))),
          el("div", {}, el("div", { class: "faint" }, "At the refinery"), el("b", { class: "mono cx-big" }, `${jobs.length} job${jobs.length === 1 ? "" : "s"}`), el("div", { class: "faint" }, jobs[0] ? `${jobs[0].terminal}` : "Nothing refining")),
          el("div", {}, el("div", { class: "faint" }, "Wikelo goals that need it"), el("b", { class: "mono cx-big" }, String(goals.length)), el("div", { class: "faint" }, goals[0] ? goals[0].reward : "No goal needs it")))),
      el("div", { class: "card" },
        el("div", { class: "row", style: "justify-content:space-between;align-items:baseline" }, el("h3", { style: "margin:0" }, "Blueprints that use it"),
          el("span", { class: "faint", style: "font-size:calc(13px * var(--ts, 1))" }, CX.bps == null ? "Loading…" : bps.length ? `${bps.length} blueprint${bps.length === 1 ? "" : "s"} · ${bps.filter(bpCanCraft).length} you can craft now` : "")),
        CX.bps != null && !bps.length ? el("div", { class: "faint", style: "margin-top:8px" }, "No blueprint uses it yet. When the Wiki adds one, it shows here.") : null,
        bps.length ? el("table", { style: "margin-top:6px" }, el("tbody", {}, bps.slice(0, 40).map((b) => {
          const ing = b.ingredients.find((i) => cxMatch(i.name, m.name)), st = status(b);
          return el("tr", {}, el("td", {}, el("b", {}, b.name), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, b.type || "")),
            el("td", { class: "num mono" }, ing && ing.quantity_scu != null ? `${fmtScu(ing.quantity_scu)} SCU` : ""),
            el("td", { class: "num" }, el("span", { class: st[1] }, st[0])));
        }))) : null,
        bps.length ? el("button", { class: "link", style: "margin-top:8px", onclick: () => { BP.query = m.name; go("blueprints"); } }, "Open these in Blueprints ›") : null),
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Prices come from UEX and blueprint recipes from the Star Citizen Wiki. Your numbers come from Game.log and your inventory."));
    if (pr === undefined) loadPrices(m);
  };
  const loadPrices = async (m) => {
    try {
      const all = (await uexCached("commodities")) || [];
      const hits = all.filter((c) => cxMatch(c.name, m.name) && normName(c.name).length <= normName(m.name).length + 6).slice(0, 2);
      const out = [];
      for (const c of hits) {
        const rows = (await uexCached("commodities_prices", { id_commodity: String(c.id) })) || [];
        const best = rows.filter((r) => r.price_sell > 0).sort((a, b) => b.price_sell - a.price_sell)[0];
        out.push({ label: /raw|ore/i.test(c.name) ? "Raw ore" : hits.length > 1 ? "Refined" : "Best sell", best });
      }
      CX.prices[m.name] = out;
    } catch { CX.prices[m.name] = null; }
    if (S.page === "codex" && CX.pick === m.name) drawDetail();
  };
  if (CX.bps == null) call("blueprints").then((d) => { CX.bps = (d && d.items) || []; if (S.page === "codex") drawDetail(); }).catch(() => { CX.bps = []; });
  if (!WK.data) wkLoad().then(() => { if (S.page === "codex") drawDetail(); }).catch(() => {});
  if (!S.inv) call("get_inventory").then((inv) => { if (inv) { S.inv = inv; if (S.page === "codex") drawDetail(); } }).catch(() => {});
  // Materials, the RS calculator (type a signature) and the Scan log.
  const tabs = el("div", { class: "row cx-tabs", role: "tablist", "aria-label": "Mining codex", style: "gap:6px;margin-bottom:12px;flex-wrap:wrap" },
    [["materials", "Materials"], ["rs", "RS calculator"], ["log", "Scan log"]].map(([id, l]) => el("button", { role: "tab", "aria-selected": String(CX.view === id), class: "small" + (CX.view === id ? " primary" : " ghost"), onclick: () => { CX.view = id; render(); } }, l)));
  if (CX.view === "rs") return el("div", {}, head("Mining codex", "Type a radar signature (RS) from your HUD and see what the rocks are"), tabs, rsCalcView());
  if (CX.view === "log") return el("div", {}, head("Mining codex", "Every signature you scanned or typed in"), tabs, rsLogView());
  drawKinds(); drawList(); drawDetail();
  return el("div", {}, head("Mining codex", "Every mineable material, what it's worth and what you hold"), tabs,
    el("div", { class: "cx-grid" }, el("div", { class: "card cx-side" }, el("label", { class: "set-search", style: "margin:0" }, setIcon("search", 15), search), kinds, listBox), detail));
};

// ---------------------------------------------------------------------------
// Industrial › Refinery timers: log the real order from the refinery terminal.
// Bastion times it with the terminal's own time, saves each material as a
// quote (so the calculator learns from it) and, if the player turned sharing
// on, shares the numbers anonymously so everyone's calculator gets better.
// ---------------------------------------------------------------------------
const RTF = { terminal: "", method: "", rows: [{ material: "", qty: "", yld: "" }], cost: "", hh: "", mm: "", bonus: "" };
PAGES.reftimers = () => {
  const formBox = el("div", { class: "card" }, el("div", { class: "empty" }, "Loading refineries from UEX…"));
  const jobsBox = el("div"), checkBox = el("div", { class: "card" }), shareBox = el("div", { class: "card rt-share" });
  let methods = [], terminals = [], commodities = [];
  const signedIn = () => !!AUTH.status?.signed_in && !AUTH.status.needs_code;
  const sharing = () => !!S.settings?.refinery_share;

  const drawJobs = () => setKids(jobsBox, refineryJobsCard(drawJobs) || el("div", { class: "card" }, el("h2", {}, "Running orders"),
    el("div", { class: "faint" }, "Nothing refining. Log an order when you confirm it at the terminal and it shows here with a timer.")));

  const drawForm = () => {
    const opt = (list, cur) => list.map(([v, l]) => el("option", { value: v, selected: String(v) === String(cur) }, l));
    const termSel = el("select", { "aria-label": "Refinery", onchange: (e) => { RTF.terminal = e.target.value; } }, opt([["", "Pick the refinery"], ...terminals.map((x) => [x, x])], RTF.terminal));
    const methSel = el("select", { "aria-label": "Method", onchange: (e) => { RTF.method = e.target.value; } }, opt([["", "Pick the method"], ...methods.map((x) => [x, x])], RTF.method));
    const num = (key, ph, obj = RTF, min = "0") => { const i = el("input", { type: "number", min, placeholder: ph, value: obj[key] ?? "" }); i.addEventListener("input", () => { obj[key] = i.value; }); return i; };
    const rows = el("div", { class: "rt-rows" },
      el("div", { class: "rt-row head" }, el("span", {}, "Material"), el("span", {}, "QTY"), el("span", {}, "YIELD"), el("span")),
      RTF.rows.map((r, i) => el("div", { class: "rt-row" },
        el("select", { "aria-label": "Material", onchange: (e) => { r.material = e.target.value; } }, opt([["", "Material"], ...commodities.map((c) => [c, c])], r.material)),
        num("qty", "e.g. 1800", r), num("yld", "e.g. 812", r),
        RTF.rows.length > 1 ? el("button", { class: "small ghost", "aria-label": "Remove material", onclick: () => { RTF.rows.splice(i, 1); drawForm(); } }, "✕") : el("span"))));
    const submit = async () => {
      const mats = RTF.rows.filter((r) => r.material && +r.qty > 0);
      const minutes = (+RTF.hh || 0) * 60 + (+RTF.mm || 0);
      if (!RTF.terminal || !RTF.method) return toast("Pick the refinery and the method.", "error");
      if (!mats.length) return toast("Add at least one material with its QTY.", "error");
      if (mats.some((r) => +r.yld > +r.qty)) return toast("YIELD can't be more than QTY. Both are in cSCU, as the terminal shows them.", "error");
      if (!minutes) return toast("Enter the processing time the terminal shows.", "error");
      const out = mats.reduce((t, r) => t + (+r.yld || 0), 0) / REF_UNITS_PER_SCU;
      const job = { terminal: RTF.terminal, method: RTF.method, minutes, out_scu: Math.round(out * 100) / 100,
        materials: mats.map((r) => ({ name: r.material, scu: +r.qty / REF_UNITS_PER_SCU, out: (+r.yld || 0) / REF_UNITS_PER_SCU })),
        summary: `${RTF.method} at ${RTF.terminal}` };
      // One quote per material. Time and fee belong to the whole order, so
      // they're only kept when it's one material (else the calculator would
      // think each material took the whole time).
      const one = mats.length === 1;
      const quotes = mats.filter((r) => +r.yld > 0).map((r) => ({ method: RTF.method, material: r.material, id_commodity: null, terminal: RTF.terminal, id_terminal: null,
        quantity: +r.qty, yield: +r.yld, cost: one ? +RTF.cost || 0 : 0, minutes: one ? minutes : 0, bonus: RTF.bonus === "" ? null : +RTF.bonus, quality: 0, note: "Logged order" }));
      try {
        const j = await call("add_refinery_job", { job }); S.refJobs.unshift(j);
        for (const q of quotes) S.refQuotes.unshift(await call("add_refinery_quote", { quote: q }));
        let shared = 0;
        if (sharing() && signedIn() && quotes.length) {
          try { shared = await sc("refinery_share", { orders: quotes.map(({ note, id_commodity, id_terminal, ...q }) => q) }); loadSharedOrders(true); }
          catch (e) { toast("Saved, but sharing didn't work: " + e, "error"); }
        }
        RTF.rows = [{ material: "", qty: "", yld: "" }]; RTF.cost = RTF.hh = RTF.mm = RTF.bonus = "";
        toast(`Timing it. Bastion will tell you when it's ready${quotes.length ? ", and the calculator learned from it" : ""}${shared ? " (shared anonymously)" : ""}.`, "good");
        drawForm(); drawJobs(); drawCheck();
      } catch (e) { toast(String(e), "error"); }
    };
    setKids(formBox,
      el("h2", {}, "Log a real order"),
      el("div", { class: "sub", style: "margin:0 0 12px" }, "Copy it from the refinery terminal when you confirm. QTY and YIELD as the terminal shows them (in cSCU, so 800 = 8 SCU). The timer uses the terminal's own processing time."),
      el("div", { class: "rt-two" }, el("label", { class: "field" }, "Refinery", termSel), el("label", { class: "field" }, "Method", methSel)),
      rows,
      el("button", { class: "small", style: "margin:6px 0 12px", onclick: () => { RTF.rows.push({ material: "", qty: "", yld: "" }); drawForm(); } }, "+ Add material"),
      el("div", { class: "rt-three" },
        el("label", { class: "field" }, "Total cost (aUEC)", num("cost", "e.g. 4812")),
        el("label", { class: "field" }, "Processing time", el("div", { class: "row", style: "gap:6px;flex-wrap:nowrap" }, num("hh", "h"), el("span", { class: "faint" }, "h"), num("mm", "m"), el("span", { class: "faint" }, "m"))),
        el("label", { class: "field" }, "Refinery bonus (%) · optional", num("bonus", "e.g. 3", RTF, "-100"))),
      el("div", { class: "row", style: "margin-top:12px;gap:12px;align-items:center" },
        el("button", { class: "primary", onclick: submit }, "Start timer"),
        el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, sharing() && signedIn() ? "This order will be shared anonymously (Sharing is on)." : "Stays on this PC.")));
  };

  const drawCheck = () => {
    const logged = S.refQuotes.filter((q) => q.note === "Logged order").length, nShared = (S.refShared || []).filter((o) => !o.mine).length;
    setKids(checkBox, el("h2", {}, "What the calculator learns from"),
      el("div", { class: "rt-src" },
        el("div", {}, el("span", { class: "rt-dot you" }), el("b", {}, "Your orders"), el("div", { class: "faint" }, `${S.refQuotes.length} saved quote${S.refQuotes.length === 1 ? "" : "s"}${logged ? `, ${logged} from orders logged here` : ""}`)),
        el("div", {}, el("span", { class: "rt-dot shared" }), el("b", {}, "Other players · opt-in"), el("div", { class: "faint" }, S.refShared == null ? "Loading…" : `${nShared} shared order${nShared === 1 ? "" : "s"} from the last 120 days; odd ones are left out`)),
        el("div", {}, el("span", { class: "rt-dot uex" }), el("b", {}, "UEX"), el("div", { class: "faint" }, "Refinery bonuses and method list"))),
      el("button", { class: "link", style: "margin-top:10px", onclick: () => go("refinery") }, "Open the Refinery calculator ›"));
  };

  const drawShare = () => {
    const on = sharing();
    const toggle = async () => {
      try {
        const s = await call("get_settings"); s.refinery_share = !on;
        await call("save_settings", { settings: s }); S.settings = s;
        toast(s.refinery_share ? "Sharing on. Orders you log from now on are shared anonymously." : "Sharing off. Nothing more is shared.", "good");
      } catch (e) { toast(String(e), "error"); }
      drawShare(); drawForm();
    };
    const unshare = async () => {
      try { const n = await sc("refinery_unshare"); await loadSharedOrders(true); toast(`Removed ${n || 0} shared order${n === 1 ? "" : "s"}.`, "good"); drawCheck(); }
      catch (e) { toast(String(e), "error"); }
    };
    setKids(shareBox,
      el("div", { class: "row", style: "align-items:center;gap:12px" },
        el("div", { class: "grow" }, el("h2", { style: "margin:0" }, "Help everyone's calculator"), el("div", { class: "faint", style: "font-size:calc(13px * var(--ts, 1))" }, "Off unless you turn it on")),
        el("button", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": String(on), "aria-label": "Share my refinery orders anonymously", disabled: !signedIn() && !on, onclick: toggle }, el("i"))),
      el("div", { class: "rt-share-what" },
        el("div", {}, el("b", {}, "Shared"), el("div", { class: "faint" }, "Refinery, method, material, QTY, YIELD, cost, time, bonus and the date")),
        el("div", {}, el("b", {}, "Never shared"), el("div", { class: "faint" }, "Your name, handle or org, the exact time, your location, ship or anything from the game's telemetry"))),
      !signedIn() ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:8px" }, "Sign in to Social Tools to share, so you can remove what you shared later. Shared orders from others still help your calculator without signing in.") : null,
      signedIn() ? el("button", { class: "small ghost", style: "margin-top:10px", onclick: unshare }, "Remove everything I shared") : null);
  };

  Promise.all([uexCached("refineries_methods"), uexCached("refineries_yields"), call("refinery_quotes").catch(() => []), loadSharedOrders()]).then(([m, y, q]) => {
    methods = [...new Set((m || []).map((x) => /^cormack$/i.test(x.name.trim()) ? "Cormack Method" : x.name))].sort();
    terminals = [...new Set((y || []).map((r) => [r.space_station_name || r.city_name || r.outpost_name || r.terminal_name, r.star_system_name].filter(Boolean).join(" · ")).filter(Boolean))].sort();
    commodities = [...new Set([...(y || []).map((r) => r.commodity_name), ...(q || []).map((x) => x.material)].filter(Boolean))].sort();
    S.refQuotes = q || [];
    drawForm(); drawCheck();
  }).catch((e) => setKids(formBox, el("div", { class: "empty" }, "Couldn't load refineries from UEX: " + e)));
  if (S.settings == null) call("get_settings").then((s) => { S.settings = s; drawShare(); drawForm(); }).catch(() => {});
  if (!AUTH.status) authRefresh();

  drawJobs(); drawCheck(); drawShare();
  return el("div", {}, head("Refinery timers", "Log the real order from the terminal: Bastion times it and learns from it"),
    el("div", { class: "rt-grid" },
      el("div", { class: "grid", style: "min-width:0;align-content:start" }, formBox, jobsBox),
      el("div", { class: "grid", style: "min-width:0;align-content:start" }, checkBox, shareBox)));
};

// Tracked refinery jobs, with time left. Shown on Industrial › Refinery timers.
function refineryJobsCard(redraw) {
  const jobs = S.refJobs || [];
  if (!jobs.length) return null;
  const now = Date.now() / 1000;
  return el("div", { class: "card flush" },
    el("h2", {}, "Your refinery jobs", el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));font-weight:400;margin-left:8px" }, "times are estimates unless you entered the terminal's")),
    el("table", {}, el("tbody", {}, jobs.map((j) => {
      const end = j.started_at + j.minutes * 60, left = end - now, done = left <= 0;
      const pct = Math.min(100, Math.max(0, 100 * (now - j.started_at) / Math.max(60, j.minutes * 60)));
      return el("tr", {},
        el("td", {}, el("b", {}, j.method), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `${j.terminal} · ${fmtScu(j.out_scu)} SCU`)),
        el("td", { style: "width:40%" },
          el("div", { class: "upd-track" }, el("div", { class: "upd-fill", style: `width:${pct}%;background:${done ? "var(--green)" : "var(--blue)"}` })),
          el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:4px" }, done ? "Ready to collect" : `${fmtDur(left / 60)} left · ready ${new Date(end * 1000).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}`)),
        el("td", { class: "num" }, el("button", { class: "small ghost", onclick: async () => {
          await call("remove_refinery_job", { id: j.id }); S.refJobs = S.refJobs.filter((x) => x.id !== j.id); redraw();
        } }, done ? "Collected" : "Remove")));
    }))));
}

// Tell the pilot when a tracked job is ready, wherever they are in the app.
const refNotified = new Set();
function checkRefineryJobs() {
  const now = Date.now() / 1000;
  for (const j of S.refJobs || []) {
    if (refNotified.has(j.id)) continue;
    if (j.started_at + j.minutes * 60 <= now) {
      refNotified.add(j.id);
      if (now - (j.started_at + j.minutes * 60) < 6 * 3600) toast(`Refinery job ready: ${j.out_scu} SCU at ${j.terminal}`, "good");
    }
  }
  if (S.page === "refinery" || S.page === "reftimers") refresh([S.page]);
}

// ---------------------------------------------------------------------------
// Social Tools (preview): Crew, Trade Board, Ops and Settings, filled with test
// data. Nothing is sent anywhere yet; changes last until Bastion closes. The
// real version will sign in with Discord and sync through the org's backend.
// ---------------------------------------------------------------------------
const previewBanner = () => el("div", { class: "banner" }, el("span", { class: "tag" }, "Preview"),
  "Social Tools is showing test data. Nothing is shared with anyone yet, and changes reset when Bastion closes.");

const SOC_COLORS = ["#d23545", "#3ccf8e", "#4c8df6", "#f0b341", "#b48cff", "#5aa39d", "#e0783a", "#8ea0bf", "#e86fa8", "#7cc6bf", "#c9a227", "#6f8cff"];
const socColor = (name) => { let h = 0; for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return SOC_COLORS[h % SOC_COLORS.length]; };
// A player's picture: their Discord one if they chose it (fetched through
// Bastion, Discord's address only), else a letter in their chosen colour.
const AV_CACHE = new Map();
function socAvatar(name, size = 32, who) {
  const bg = who && who.color != null && who.color !== 0 ? SOC_COLORS[who.color % 8] : socColor(name);
  const node = el("span", { class: "soc-av", style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;background:${bg}`, "aria-hidden": "true" }, String(name || "?")[0].toUpperCase());
  const url = who && (who.avatar || who.with_avatar || who.seller_avatar);
  if (url && /^https:\/\/cdn\.discordapp\.com\//.test(url)) {
    const put = (src) => { if (src) { node.replaceChildren(el("img", { src, alt: "" })); node.classList.add("pic"); } };
    let got = AV_CACHE.get(url);
    if (got === undefined) { got = call("player_avatar", { url }).catch(() => null).then((x) => { AV_CACHE.set(url, x || ""); return x; }); AV_CACHE.set(url, got); }
    if (typeof got === "string") put(got); else got.then(put);
  }
  return node;
}
const SOC_STATUS = { game: ["In game", "var(--green)"], app: ["Bastion open", "var(--blue)"], off: ["Offline", "#5b7099"] };
const SOC_ROLES = ["Leadership", "Officer", "Member", "Recruit"];
const SOC_PERMS = {
  Leadership: "Admin: everything, including Social Tools settings",
  Officer: "Create and edit ops, remove any listing",
  Member: "Sign up for ops, post listings, see the crew map",
  Recruit: "See ops and listings only",
};

function socSeed() {
  const now = Date.now(), h = 3600e3, m = 60e3;
  const at = (ms) => new Date(now - ms).toISOString();
  // An op start time: days from today at a local hour.
  const day = (d, hh, mm = 0) => { const t = new Date(); t.setDate(t.getDate() + d); t.setHours(hh, mm, 0, 0); return t.toISOString(); };
  const members = [
    { name: "RangerMoss", discord: "rangermoss", role: "Officer", title: "Logistics", status: "game", loc: ["Stanton", "Hurston", "Lorville"], ship: "Crusader C2 Hercules", activity: "Hauling", seen: at(2 * m), joined: "2026-03-14" },
    { name: "Vex_Ironside", discord: "vex.ironside", role: "Officer", title: "Security", status: "game", loc: ["Pyro", "Pyro IV", "Ruin Station"], ship: "Anvil F7C-M Super Hornet", activity: "Bounty hunting", seen: at(1 * m), joined: "2025-11-02" },
    { name: "NovaHex", discord: "novahex", role: "Member", title: "Mining", status: "game", loc: null, ship: "Argo MOLE", activity: "Mining", seen: at(4 * m), joined: "2026-01-20" },
    { name: "Kestrel_Rae", discord: "kestrel_rae", role: "Member", title: "", status: "game", loc: ["Stanton", "Crusader", "Seraphim Station"], ship: "Drake Cutlass Red", activity: "Medical rescue", seen: at(1 * m), joined: "2026-05-08" },
    { name: "Cmdr_Hale", discord: "cmdr.hale", role: "Leadership", title: "Director", status: "game", loc: ["Stanton", "microTech", "New Babbage"], ship: "Anvil Carrack", activity: "Exploring", seen: at(3 * m), joined: "2025-06-01" },
    { name: "Dusty_Mule", discord: "dustymule", role: "Member", title: "Salvage", status: "game", loc: ["Stanton", "ArcCorp", "Area18"], ship: "Drake Vulture", activity: "Salvaging", seen: at(6 * m), joined: "2026-02-11" },
    { name: "Ironclad77", discord: "ironclad77", role: "Member", title: "", status: "app", loc: null, ship: null, activity: "", seen: at(20 * m), joined: "2026-04-30" },
    { name: "Quill", discord: "quill.sc", role: "Member", title: "Medical", status: "app", loc: null, ship: null, activity: "", seen: at(45 * m), joined: "2025-12-19" },
    { name: "Juno_Varga", discord: "junovarga", role: "Recruit", title: "", status: "off", loc: null, ship: null, activity: "", seen: at(2 * h), joined: "2026-11-28" },
    { name: "Sable_Wren", discord: "sablewren", role: "Member", title: "Racing", status: "off", loc: null, ship: null, activity: "", seen: at(9 * h), joined: "2026-07-03" },
    { name: "Tarkin_Bell", discord: "tarkinbell", role: "Officer", title: "Training", status: "off", loc: null, ship: null, activity: "", seen: at(26 * h), joined: "2025-09-15" },
    { name: "Mako_Ortiz", discord: "makoortiz", role: "Recruit", title: "", status: "off", loc: null, ship: null, activity: "", seen: at(3 * 24 * h), joined: "2026-12-02" },
    { name: "Pike_Larsen", discord: "pike.larsen", role: "Member", title: "Gunnery", status: "game", loc: ["Stanton", "Hurston", "Everus Harbor"], ship: "Aegis Redeemer", activity: "Escorting", seen: at(2 * m), joined: "2026-06-22" },
    { name: "Orla_Finch", discord: "orlafinch", role: "Member", title: "Trading", status: "game", loc: ["Stanton", "ArcCorp", "Baijini Point"], ship: "Drake Caterpillar", activity: "Trading", seen: at(5 * m), joined: "2026-08-09" },
  ];
  const L = (type, item, kind, qty, unit, price, loc, by, ageMin, discord, note, uex) => ({ id: Math.random().toString(36).slice(2), type, item, kind, qty, unit, price, loc, by, at: at(ageMin * m), discord, note: note || "", uex: uex || null });
  const listings = [
    L("WTS", "Agricium", "Commodity", 46, "SCU", 2750, "Port Tressler", "@me", 12, true, "Pickup only", 2860),
    L("WTS", "FS-9 LMG + 6 magazines", "Weapon", 1, "", 38000, "Ruin Station, Pyro", "Vex_Ironside", 60, true, "", 35200),
    L("WTB", "Quantanium (raw)", "Commodity", 200, "SCU", 22400, "Any Stanton refinery", "NovaHex", 120, true, "Paying on delivery, partial loads fine", 22850),
    L("WTS", "Pembroke Armor Set (RSI Edition)", "Armor", 1, "", 61500, "Lorville", "RangerMoss", 180, false, ""),
    L("WTB", "Help with a Spectre blueprint run", "Service", 1, "", 0, "Pyro", "Kestrel_Rae", 300, true, "Split loot 50/50"),
    L("WTS", "Laranite", "Commodity", 32, "SCU", 3120, "Everus Harbor", "RangerMoss", 1440, true, "", 3090),
    L("WTS", "Medical Supplies", "Commodity", 64, "SCU", 1680, "Seraphim Station", "Kestrel_Rae", 95, true, "", 1720),
    L("WTB", "Size 3 quantum drive (Atlas)", "Ship component", 1, "", 210000, "Area18", "Dusty_Mule", 400, false, "Will pick up anywhere in Stanton"),
    L("WTS", "Recycled Material Composite", "Commodity", 120, "SCU", 1210, "Area18", "Dusty_Mule", 50, true, "From last night's salvage", 1180),
    L("WTS", "Arrowhead Sniper Rifle", "Weapon", 2, "", 7400, "New Babbage", "Cmdr_Hale", 700, false, "", 7900),
    L("WTB", "Hadanite", "Commodity", 15, "SCU", 6100, "Orison", "Orla_Finch", 35, true, "", 6350),
    L("WTS", "Escort for hauling runs", "Service", 1, "", 25000, "Stanton", "Pike_Larsen", 240, true, "Per run, Redeemer crew of 3"),
    L("WTS", "ORC-mkX Armor (Woodland)", "Armor", 1, "", 18800, "Lorville", "Juno_Varga", 2000, false, ""),
    L("WTB", "Titanium", "Commodity", 400, "SCU", 840, "Baijini Point", "Orla_Finch", 160, true, "Can meet at any L-point", 870),
    L("WTS", "Gold", "Commodity", 24, "SCU", 6050, "Port Tressler", "Orla_Finch", 15, true, "", 6230),
    L("WTB", "MedPens (x20)", "Misc", 20, "", 260, "Seraphim Station", "Quill", 80, false, ""),
  ];
  const role = (name, ship, need, who = []) => ({ name, ship, need, who });
  const ops = [
    { id: "op1", title: "Quantanium mining op", type: "Mining", start: day(1, 20), hours: 2, rally: "Port Tressler", lead: "NovaHex", discord: true, fromDiscord: 2,
      brief: "Meet at Port Tressler, then QT to Yela's belt. Miners crack and fill, the C2 collects every 30 minutes. Refine at Levski (Dinyx Solventation).",
      estimate: "3,000 SCU ore → about 1,214 SCU refined, roughly 2.7M aUEC split 6 ways. Rough estimate from the refinery calculator.",
      roles: [role("Mining lead", "MOLE", 1, ["NovaHex"]), role("Miners", "Prospector or MOLE", 3, ["Kestrel_Rae"]), role("Hauler", "C2 Hercules or bigger", 1, ["RangerMoss"]), role("Escort", "Any fighter", 1)] },
    { id: "op2", title: "Bunker clear · Daymar", type: "Combat", start: day(3, 21), hours: 1.5, rally: "Port Tressler", lead: "Vex_Ironside", discord: true, fromDiscord: 1,
      brief: "Two bunkers on Daymar. Medium armor, bring two MedPens and a multitool. Dropship lands us 1 km out.",
      roles: [role("Squad lead", "On foot", 1, ["Vex_Ironside"]), role("Riflemen", "On foot", 3, ["Pike_Larsen"]), role("Medic", "Cutlass Red or similar", 1, ["Quill"]), role("Dropship pilot", "Valkyrie or Cutlass", 1)] },
    { id: "op3", title: "Org hauling convoy", type: "Hauling", start: day(7, 19, 30), hours: 3, rally: "Area18", lead: "RangerMoss", discord: true, fromDiscord: 0,
      brief: "Laranite and Titanium loop around Stanton. Haulers stay in formation; escorts keep 5 km.",
      roles: [role("Convoy lead", "Any hauler", 1, ["RangerMoss"]), role("Haulers", "Caterpillar, C2, Hull B or bigger", 4, ["Orla_Finch"]), role("Escorts", "Any fighter", 3)] },
    { id: "op4", title: "Salvage night", type: "Salvage", start: day(2, 19), hours: 2, rally: "Area18", lead: "Dusty_Mule", discord: false, fromDiscord: 0,
      brief: "Vultures and the Reclaimer on a Yela wreck field. Bring tractor beams.",
      roles: [role("Salvage lead", "Reclaimer", 1, ["Dusty_Mule"]), role("Vulture pilots", "Vulture", 3), role("Escort", "Any fighter", 1, ["Pike_Larsen"])] },
    { id: "op5", title: "New member training", type: "Training", start: day(5, 18), hours: 1, rally: "New Babbage", lead: "Tarkin_Bell", discord: true, fromDiscord: 2,
      brief: "Ship basics, quantum travel and how we run ops. Recruits welcome.",
      roles: [role("Instructor", "Any", 1, ["Tarkin_Bell"]), role("Trainees", "Any starter ship", 6, ["Juno_Varga", "Mako_Ortiz"])] },
    { id: "op6", title: "Pyro patrol", type: "Combat", start: day(10, 21), hours: 2, rally: "Ruin Station", lead: "Vex_Ironside", discord: true, fromDiscord: 0,
      brief: "Sweep the Pyro IV jump lanes and answer org distress calls.",
      roles: [role("Flight lead", "Any fighter", 1, ["Vex_Ironside"]), role("Wingmen", "Any fighter", 3), role("Medical", "Cutlass Red or similar", 1)] },
  ];
  return {
    members, listings, ops,
    sel: "RangerMoss", tradeTab: "all", tradeKind: "", tradeQ: "", tradeSel: null, crewQ: "", crewFilter: "all",
    opSel: "op1", opNew: false,
    settings: { share: "Org", shareShip: true, shareOffline: false, status: true, statusLoc: true, statusShip: true, statusAct: true, statusOrg: false,
      chOps: "#ops", chTrade: "#trading", chShares: "#general" },
  };
}
const SOC = () => (S.social ||= socSeed());
// You, as Social Tools shows you: your real location and ship when Bastion has them.
function socMe() {
  const s = S.state.snapshot || {};
  return { name: AUTH.status?.signed_in ? profileName() : s.player_name || S.state.handle || "GameplayPatriot", discord: "gameplaypatriot", role: "Leadership", title: "Founder", status: s.location ? "game" : "app",
    loc: s.location && s.location.length ? s.location : ["Stanton", "microTech", "Port Tressler"], ship: s.vehicle || "Drake Cutlass Black", activity: "", seen: new Date().toISOString(), joined: "2025-05-20", me: true };
}
const socAll = () => [socMe(), ...SOC().members];
const socWho = (n) => (n === "@me" ? socMe().name : n);
const socIsMe = (n) => n === "@me" || n === socMe().name;
const socPlace = (m) => (m.loc ? m.loc[m.loc.length - 1] : null);
const socDiscord = (what) => toast(`${what} (opens in Discord when Social Tools goes live)`);
const socTabs = (opts, cur, set, label) => el("div", { class: "soc-tabs", role: "tablist", "aria-label": label },
  opts.map(([v, t]) => el("button", { class: "soc-tab" + (v === cur ? " on" : ""), role: "tab", "aria-selected": String(v === cur), onclick: () => { set(v); render(); } }, t)));

// ---------- Settings ----------
// ---------------------------------------------------------------------------
// Social Tools account: Discord sign-in, two-step sign-in, your profile and
// the RSI handle check. Tokens never come to the page: Bastion's Rust side
// keeps them and talks to Bastion's server; the page only hears the results.
// ---------------------------------------------------------------------------
const AUTH = { status: null, loading: false, avatar: undefined };
const PROF = { data: null, loading: false, error: "", rsi: null, rsiBusy: false, rsiMsg: "", enroll: null, mfaBusy: false };
async function authRefresh() {
  if (AUTH.loading) return;
  AUTH.loading = true;
  try { AUTH.status = await api.invoke("auth_status"); } catch (e) { AUTH.status = { signed_in: false, waiting: false, user: null, level: null, factors: [], needs_code: false, error: String(e) }; }
  AUTH.loading = false;
  // Your sharing settings, so your status is sent from the start (it used to
  // wait until you opened a social page or signed in again).
  const a = AUTH.status;
  if (typeof LIVE !== "undefined" && a?.signed_in && !a.needs_code && !LIVE.share && !SIDE) shareLoad().then(() => shareTick());
  render();
}
function authChanged(s) {
  const wasIn = AUTH.status?.signed_in;
  AUTH.status = s;
  if (!s?.signed_in) { AUTH.avatar = undefined; PROF.data = null; PROF.enroll = null; PROF.rsi = null; }
  else if (!wasIn) AUTH.avatar = undefined;
  if (!s?.signed_in || s.needs_code || s.level !== AUTH.lastLevel) { STAFF.role = s?.signed_in ? undefined : null; Object.assign(ADM, { ov: null, acc: null, accSel: null, reps: null, repSel: null, log: null, orgs: null }); if (typeof AEV !== "undefined") { AEV.list = null; AFL.list = null; TR.list = null; TR.chats = null; TR.chat = null; CAL.list = null; } Object.assign(ORGS, { data: null, err: "", hidden: null, open: "", roster: null }); }
  AUTH.lastLevel = s?.level;
  if (typeof LIVE !== "undefined") {
    if (!s?.signed_in || s.needs_code) Object.assign(LIVE, { share: null, crew: null, fleet: null, stats: null, friends: null, dir: null, prof: null, listing: null, blocks: undefined });
    else if (!LIVE.share) shareLoad().then(() => shareTick());
  }
  render();
}
async function authSignIn() {
  AUTH.status = { ...(AUTH.status || {}), waiting: true };
  render();
  try {
    authChanged(await api.invoke("auth_sign_in"));
    toast(AUTH.status.needs_code ? "Signed in. Now enter your two-step code." : `Signed in as ${AUTH.status.user?.name || "you"}`, "good");
  } catch (e) {
    toast(String(e), "error");
    AUTH.status = { ...(AUTH.status || {}), waiting: false };
    render();
  }
}
async function authSignOut() {
  try { authChanged(await api.invoke("auth_sign_out")); toast("Signed out of Social Tools"); } catch (e) { toast(String(e), "error"); }
}
async function authAvatar() {
  AUTH.avatar = null; // asked once per sign-in
  try { AUTH.avatar = (await api.invoke("auth_avatar")) || null; } catch { AUTH.avatar = null; }
  if (AUTH.avatar) render();
}

// Your profile's look. Saved on Bastion's server; a copy is kept on this PC so
// it shows straight away (and if the server can't be reached).
const PROFILE_KEY = "bastion.socialProfile";
function profile() {
  const local = { pic: "discord", name: "rsi", color: 0, bio: "", ...store.get(PROFILE_KEY, {}) };
  const d = PROF.data;
  return d ? { pic: d.picture, name: d.name_choice, color: d.letter_color, bio: d.bio || "" } : local;
}
async function setProfile(key, value) {
  const next = { ...profile(), [key]: value };
  store.set(PROFILE_KEY, next);
  const field = { pic: "picture", name: "name_choice", color: "letter_color", bio: "bio" }[key];
  if (PROF.data) PROF.data = { ...PROF.data, [field]: value };
  render();
  if (!AUTH.status?.signed_in || AUTH.status.needs_code) return;
  try { PROF.data = await api.invoke("profile_save", { changes: { [field]: value } }); } catch (e) { toast("Couldn't save your profile: " + String(e), "error"); }
}
async function profileLoad(force) {
  if (PROF.loading || (!force && (PROF.data || PROF.error))) return;
  if (!AUTH.status?.signed_in || AUTH.status.needs_code) return;
  PROF.loading = true;
  try {
    PROF.data = await api.invoke("profile_get");
    PROF.error = "";
    // First time on the server: bring over choices made on this PC.
    const local = store.get(PROFILE_KEY, null);
    if (local && PROF.data && PROF.data.picture === "discord" && PROF.data.name_choice === "rsi" && !PROF.data.bio && (local.pic !== "discord" || local.name !== "rsi" || local.color)) {
      PROF.data = await api.invoke("profile_save", { changes: { picture: local.pic, name_choice: local.name, letter_color: local.color || 0 } });
    }
  } catch (e) { PROF.error = String(e); }
  PROF.loading = false;
  render();
}
const verifiedHandle = () => (PROF.data?.rsi_verified_at && PROF.data?.rsi_handle) || "";
const rsiName = () => verifiedHandle() || (S.state?.snapshot || {}).player_name || S.state?.handle || "";
function profileName() {
  const u = AUTH.status?.user || {}, p = profile(), rsi = rsiName();
  if (p.name === "rsi" && rsi) return rsi;
  if (p.name === "username" && u.username) return u.username;
  return u.name || rsi || "You";
}
function profileAvatar(size) {
  const p = profile();
  if (AUTH.status?.signed_in && AUTH.avatar === undefined) authAvatar();
  if (p.pic === "discord" && AUTH.avatar) return el("img", { src: AUTH.avatar, alt: "", width: size, height: size, style: `width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex:none` });
  return el("span", { class: "soc-av", "aria-hidden": "true", style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;background:${SOC_COLORS[(p.color || 0) % SOC_COLORS.length]}` }, profileName()[0].toUpperCase());
}

// Your picture in the top-right corner (admin mode only while Social Tools
// is in preview). Click it for the account menu; signed out it's a Sign in button.
function renderCorner() {
  const box = document.getElementById("me-corner");
  if (!box) return;
  if (SIDE) { box.replaceChildren(); box.hidden = true; return; }
  box.hidden = false;
  const a = AUTH.status;
  if (!a) { authRefresh(); box.replaceChildren(); return; }
  if (!a.signed_in) {
    box.replaceChildren(el("button", { class: "small primary me-signin", onclick: () => go("profile") }, a.waiting ? "Signing in…" : "Sign in"));
    return;
  }
  if (STAFF.role === undefined && !a.needs_code) staffRefresh();
  const open = !!S.ui.meMenu, close = () => { S.ui.meMenu = false; render(); };
  const item = (label, fn, extra) => el("button", { class: "me-item", role: "menuitem", onclick: () => { S.ui.meMenu = false; fn(); } }, label, extra ? el("small", { class: "faint" }, extra) : null);
  box.replaceChildren(...[
    el("button", { class: "me-btn" + (S.page === "profile" ? " on" : ""), "aria-label": "Your profile and account", "aria-haspopup": "menu", "aria-expanded": String(open), title: smT("handle", profileName()), onclick: () => { S.ui.meMenu = !open; render(); } },
      profileAvatar(32), a.needs_code ? el("span", { class: "me-dot warn", "aria-hidden": "true" }) : el("span", { class: "me-dot", "aria-hidden": "true" })),
    open ? el("div", { class: "me-menu card", role: "menu" },
      el("div", { class: "row", style: "gap:10px;justify-content:flex-start;padding:6px 8px 10px" }, profileAvatar(36),
        el("span", {}, el("b", { style: "display:block", ...smA("handle") }, profileName()), el("small", { class: "faint", ...smA("always") }, a.user?.username ? "@" + a.user.username : "Discord"))),
      a.needs_code ? item("Enter your two-step code", () => go("profile"), "Needed") : null,
      item("View my profile", () => go("profile")),
      item("Edit profile", () => { S.ui.profEdit = true; go("profile"); }),
      item("Two-step sign-in", () => go("profile"), a.factors?.some((f) => f.status === "verified") ? "On" : "Off"),
      item("Settings", () => go("settings"), "App settings"),
      STAFF.role ? item("Admin dashboard", () => go("staff"), STAFF.role === "owner" ? "Owner" : "Staff") : null,
      ...rsiAccountMenu(item),
      el("div", { class: "me-sep" }),
      item("Switch Discord account", switchAccount),
      item("Sign out of Social Tools", authSignOut)) : null,
    open ? el("div", { class: "me-scrim", onclick: close }) : null].filter(Boolean));
}

function signInCard() {
  const a = AUTH.status;
  if (!a) { authRefresh(); return el("div", { class: "card" }, el("div", { class: "faint" }, "Checking sign-in…")); }
  if (a.waiting) {
    return el("div", { class: "card" }, el("div", { class: "soc-h" }, "Signing in"),
      el("b", { style: "display:block" }, "Waiting for your browser…"),
      el("div", { class: "faint", style: "margin:4px 0 12px" }, "Approve Bastion on Discord's page, then come back here. This stops by itself after 10 minutes."),
      el("button", { onclick: () => api.invoke("auth_cancel").catch(() => {}) }, "Cancel"));
  }
  return el("div", { class: "card" }, el("div", { class: "soc-h" }, "Social Tools account"),
    el("b", { style: "display:block" }, "Sign in to use Social Tools"),
    el("div", { class: "faint", style: "margin:4px 0 12px;line-height:1.5" }, "Your browser opens Discord's own sign-in page, so you never type your Discord password into Bastion. Bastion uses your Discord name and picture to show who you are."),
    el("button", { class: "primary", onclick: authSignIn }, "Continue with Discord"));
}

function codeCard() {
  const f = S.ui.codeDraft ?? "";
  const send = async () => {
    PROF.mfaBusy = true; render();
    try { authChanged(await api.invoke("auth_mfa_verify", { factorId: null, code: S.ui.codeDraft || "" })); S.ui.codeDraft = ""; toast("Two-step sign-in done", "good"); }
    catch (e) { toast(String(e), "error"); }
    PROF.mfaBusy = false; render();
  };
  return el("div", { class: "card" }, el("div", { class: "soc-h" }, "Two-step sign-in"),
    el("b", { style: "display:block" }, "Enter the 6-digit code from your authenticator app"),
    el("div", { class: "faint", style: "margin:4px 0 12px" }, "Signed in with Discord as " + (AUTH.status.user?.name || "you") + ". Your profile and Social Tools open after the code."),
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start" },
      el("input", { class: "code-in", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7", placeholder: "123 456", "aria-label": "Two-step code", value: f,
        oninput: (e) => { S.ui.codeDraft = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") send(); } }),
      el("button", { class: "primary", disabled: PROF.mfaBusy, onclick: send }, PROF.mfaBusy ? "Checking…" : "Continue"),
      el("button", { class: "ghost", onclick: authSignOut }, "Sign out")),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:10px" }, "Lost your phone? Use your backup authenticator if you added one, or contact the Bastion team."));
}

function rsiCard() {
  const d = PROF.data, v = verifiedHandle();
  if (!d) return null;
  if (v && !S.ui.rsiChange) {
    return el("div", { class: "card" }, el("div", { class: "soc-h" }, "RSI handle"),
      el("div", { class: "row", style: "gap:10px;justify-content:flex-start" }, el("span", { class: "badge green" }, "Verified"), el("b", {}, v),
        el("small", { class: "faint", style: "flex:1" }, "since " + new Date(d.rsi_verified_at).toLocaleDateString()),
        el("button", { class: "small ghost", onclick: () => { S.ui.rsiChange = true; render(); } }, "Change")),
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:8px" }, "You can remove the code from your RSI bio now."));
  }
  const c = PROF.rsi;
  // Not filled in from the game: on a second Discord account (an alt), the
  // game's handle is usually your main's. It's offered as a suggestion instead.
  const draft = S.ui.rsiDraft ?? "";
  const gameHandle = (S.state?.snapshot || {}).player_name || S.state?.handle || "";
  const clean = rsiClean(draft), problem = draft.trim() ? rsiProblem(draft) : "";
  const start = async () => {
    const h = rsiClean(S.ui.rsiDraft ?? "");
    const p = rsiProblem(S.ui.rsiDraft ?? "");
    if (p) { toast(p, "error"); return; }
    PROF.rsiBusy = true; PROF.rsiMsg = ""; render();
    try { PROF.rsi = await api.invoke("rsi_verify", { action: "start", handle: h }); } catch (e) { toast(String(e), "error"); }
    PROF.rsiBusy = false; render();
  };
  const check = async () => {
    PROF.rsiBusy = true; PROF.rsiMsg = ""; render();
    try {
      const r = await api.invoke("rsi_verify", { action: "check" });
      if (r?.verified) { toast(`RSI handle verified: ${r.handle}`, "good"); PROF.rsi = null; S.ui.rsiChange = false; await profileLoad(true); }
      else PROF.rsiMsg = r?.message || "Not found yet.";
    } catch (e) { toast(String(e), "error"); }
    PROF.rsiBusy = false; render();
  };
  return el("div", { class: "card" }, el("div", { class: "soc-h" }, "Verify your RSI handle"),
    !c ? el("div", {},
      el("div", { class: "faint", style: "margin-bottom:10px;line-height:1.5" }, "Prove the handle is yours, so nobody can pretend to be you. You'll need it to post on the public Trade Board and LFG."),
      el("div", { class: "row", style: "gap:8px;justify-content:flex-start" },
        el("input", { "aria-label": "RSI handle", placeholder: "Handle or profile link", value: draft, style: "width:280px",
          oninput: (e) => { S.ui.rsiDraft = e.target.value; const box = document.getElementById("rsi-hint"); if (box) { const p = e.target.value.trim() ? rsiProblem(e.target.value) : ""; const h = rsiClean(e.target.value); box.textContent = p || (h && h !== e.target.value.trim() ? `Bastion will check: ${h}` : ""); box.className = p ? "warn" : "faint"; } },
          onkeydown: (e) => { if (e.key === "Enter") start(); } }),
        el("button", { class: "primary", disabled: PROF.rsiBusy, onclick: start }, PROF.rsiBusy ? "…" : "Get my code"),
        S.ui.rsiChange ? el("button", { class: "ghost", onclick: () => { S.ui.rsiChange = false; render(); } }, "Cancel") : null),
      el("div", { id: "rsi-hint", class: problem ? "warn" : "faint", style: "font-size:calc(12.5px * var(--ts, 1));margin-top:6px;min-height:18px" }, problem || (clean && clean !== draft.trim() ? `Bastion will check: ${clean}` : "")),
      el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1));line-height:1.5" }, "Your handle is the last part of your RSI profile link (robertsspaceindustries.com/citizens/", el("b", {}, "Handle"), "), not your display name. You can paste the whole link.",
        gameHandle && !draft ? el("span", {}, " ", el("button", { class: "small", onclick: () => { S.ui.rsiDraft = gameHandle; render(); } }, `Use ${gameHandle} (from your game)`)) : null))
    : el("div", {},
      el("ol", { class: "rsi-steps" },
        el("li", {}, "Copy this code: ", el("code", { class: "rsi-code" }, c.code), " ",
          el("button", { class: "small", onclick: () => { navigator.clipboard?.writeText(c.code); toast("Code copied"); } }, "Copy")),
        el("li", {}, "Paste it anywhere in the ", el("b", {}, "Short Bio"), " on your RSI profile for ", el("b", {}, c.handle), ", and save. ",
          el("button", { class: "small", onclick: () => api.invoke("open_rsi_profile").catch((e) => toast(String(e), "error")) }, "Open my RSI profile")),
        el("li", {}, "Come back and press Check. The code works for 30 minutes.")),
      el("div", { class: "row", style: "gap:8px;justify-content:flex-start" },
        el("button", { class: "primary", disabled: PROF.rsiBusy, onclick: check }, PROF.rsiBusy ? "Checking…" : "Check my RSI profile"),
        el("button", { class: "ghost", onclick: () => { PROF.rsi = null; PROF.rsiMsg = ""; render(); } }, "Use a different handle")),
      PROF.rsiMsg ? el("div", { class: "faint", style: "margin-top:10px;color:var(--amber, #f0b341)" }, PROF.rsiMsg) : null,
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:10px" }, "Bastion's server reads only your public RSI profile page.")));
}

function twoStepCard() {
  const a = AUTH.status, on = (a.factors || []).filter((f) => f.status === "verified"), en = PROF.enroll;
  const begin = async () => {
    PROF.mfaBusy = true; render();
    try { PROF.enroll = { ...(await api.invoke("auth_mfa_enroll", { name: S.ui.mfaName || (on.length ? "Backup authenticator" : "Authenticator") })), code: "" }; }
    catch (e) { toast(String(e), "error"); }
    PROF.mfaBusy = false; render();
  };
  const finish = async () => {
    PROF.mfaBusy = true; render();
    try { authChanged(await api.invoke("auth_mfa_verify", { factorId: en.factor_id, code: en.code || "" })); PROF.enroll = null; S.ui.mfaName = ""; toast("Two-step sign-in is on", "good"); }
    catch (e) { toast(String(e), "error"); }
    PROF.mfaBusy = false; render();
  };
  const remove = async (f) => {
    if (!confirm(`Remove "${f.name}"? ${on.length === 1 ? "Two-step sign-in will be off." : ""}`)) return;
    try { authChanged(await api.invoke("auth_mfa_remove", { factorId: f.id })); toast("Authenticator removed"); } catch (e) { toast(String(e), "error"); }
  };
  return el("div", { class: "card" },
    el("div", { class: "row", style: "justify-content:space-between" }, el("div", { class: "soc-h", style: "margin:0" }, "Two-step sign-in"),
      on.length ? el("span", { class: "badge green" }, "On") : el("span", { class: "badge" }, "Off")),
    el("div", { class: "faint", style: "margin:6px 0 10px;line-height:1.5" }, "After Discord, Bastion also asks for a 6-digit code from an app on your phone, such as Authy, Google Authenticator, Microsoft Authenticator, 1Password or Bitwarden."),
    on.map((f) => el("div", { class: "row mfa-row", style: "gap:10px;justify-content:flex-start" },
      el("b", { style: "flex:1" }, f.name), el("button", { class: "small ghost", onclick: () => remove(f) }, "Remove"))),
    en ? el("div", { class: "mfa-enroll" },
      el("img", { src: en.qr, alt: "QR code for your authenticator app", width: 180, height: 180, class: "mfa-qr" }),
      el("div", { style: "flex:1;min-width:220px;display:flex;flex-direction:column;gap:8px" },
        el("b", {}, "1. Scan this with your authenticator app"),
        el("small", { class: "faint" }, "Can't scan? Type this key into the app:"),
        el("code", { class: "rsi-code", style: "word-break:break-all" }, en.secret),
        el("b", { style: "margin-top:6px" }, "2. Type the 6-digit code it shows"),
        el("div", { class: "row", style: "gap:8px;justify-content:flex-start" },
          el("input", { class: "code-in", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7", placeholder: "123 456", "aria-label": "Code from your authenticator app",
            oninput: (e) => { en.code = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") finish(); } }),
          el("button", { class: "primary", disabled: PROF.mfaBusy, onclick: finish }, PROF.mfaBusy ? "Checking…" : "Turn on"),
          el("button", { class: "ghost", onclick: () => { PROF.enroll = null; render(); } }, "Cancel")),
        el("small", { class: "faint" }, "This key is shown once. Bastion doesn't keep it.")))
    : el("div", { class: "row", style: "gap:8px;justify-content:flex-start;margin-top:8px" },
      el("input", { "aria-label": "Name for this authenticator", placeholder: on.length ? "Backup authenticator" : "e.g. Authy on my phone", value: S.ui.mfaName || "", oninput: (e) => { S.ui.mfaName = e.target.value; } }),
      el("button", { class: on.length ? "" : "primary", disabled: PROF.mfaBusy, onclick: begin }, on.length ? "Add a backup authenticator" : "Turn on two-step sign-in")),
    on.length === 1 && !en ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:10px" }, "Tip: add a second authenticator (another phone or a password manager) in case you lose this one.") : null);
}

function profileEditor() {
  const p = profile(), rsi = rsiName(), u = AUTH.status.user || {};
  const seg = (key, opts) => el("div", { class: "seg", role: "group" }, opts.map(([v, label, off]) =>
    el("button", { class: p[key] === v ? "on" : "", "aria-pressed": String(p[key] === v), disabled: !!off, title: off || "", onclick: () => setProfile(key, v) }, label)));
  return el("div", { class: "prof-edit" },
    el("div", { class: "soc-sub" }, "Picture"),
    seg("pic", [["discord", "Discord picture", AUTH.avatar ? "" : "Your Discord account has no picture"], ["letter", "Letter"]]),
    p.pic === "letter" || !AUTH.avatar ? el("div", { class: "row", style: "gap:8px;justify-content:flex-start;margin-top:10px" },
      SOC_COLORS.slice(0, 8).map((c, i) => el("button", { class: "swatch" + (p.color === i ? " on" : ""), "aria-label": "Letter colour " + (i + 1), "aria-pressed": String(p.color === i), style: "background:" + c, onclick: () => setProfile("color", i) }))) : null,
    el("div", { class: "soc-sub" }, "Name others see"),
    seg("name", [["rsi", rsi ? "RSI handle · " + rsi : "RSI handle", rsi ? "" : "Not seen yet: verify it below, or play once with Bastion open"], ["display", "Discord name · " + (u.name || "?")], ["username", "Discord username · @" + (u.username || "?")]]),
    el("div", { class: "soc-sub" }, "About you"),
    el("textarea", { rows: 2, maxlength: "200", placeholder: "A line about you: what you fly, when you play", value: p.bio || "", "aria-label": "About you",
      onchange: (e) => setProfile("bio", e.target.value.slice(0, 200)) }),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:8px" }, PROF.data ? "Saved to your Social Tools profile." : "Saved on this PC until Bastion's server can be reached."));
}

PAGES.profile = () => {
  const a = AUTH.status;
  if (!a || !a.signed_in) return el("div", { class: "prof-page" }, el("h1", { style: "margin:0 0 12px" }, "Your profile"), signInCard());
  if (a.needs_code) return el("div", { class: "prof-page" }, el("h1", { style: "margin:0 0 12px" }, "Your profile"), codeCard());
  profileLoad();
  const u = a.user || {}, v = verifiedHandle(), p = profile();
  return el("div", { class: "prof-page" },
    el("div", { class: "card prof-head" },
      profileAvatar(88),
      el("div", { style: "flex:1;min-width:240px" },
        el("div", { class: "row", style: "gap:10px;justify-content:flex-start;flex-wrap:wrap" }, el("h1", { style: "margin:0" }, profileName()),
          v ? el("span", { class: "badge green" }, "RSI verified") : el("span", { class: "badge" }, "RSI not verified"),
          a.level === "aal2" ? el("span", { class: "badge" }, "Two-step on") : null),
        el("div", { class: "faint" }, "Discord @" + (u.username || "?") + (v ? " · RSI " + v : "")),
        p.bio ? el("div", { style: "margin-top:8px" }, p.bio) : null),
      el("div", { class: "row", style: "gap:8px" },
        el("button", { class: S.ui.profEdit ? "on" : "primary", "aria-expanded": String(!!S.ui.profEdit), onclick: () => { S.ui.profEdit = !S.ui.profEdit; render(); } }, S.ui.profEdit ? "Done" : "Edit profile"),
        el("button", { class: "ghost", onclick: authSignOut }, "Sign out"))),
    S.ui.profEdit ? el("div", { class: "card" }, el("div", { class: "soc-h" }, "Edit profile"), profileEditor()) : null,
    PROF.error ? el("div", { class: "banner" }, el("span", { class: "tag" }, "Server"), "Couldn't load your profile from Bastion's server: " + PROF.error + " ",
      el("button", { class: "small", onclick: () => { PROF.error = ""; profileLoad(true); } }, "Try again")) : null,
    el("div", { class: "prof-grid" }, rsiCard() || el("div", { class: "card" }, el("div", { class: "faint" }, PROF.loading ? "Loading your profile…" : "Your RSI check appears once your profile loads.")), twoStepCard(), orgsCard()),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Only you can see this page for now. When Social Tools goes live, your org sees your picture, name, RSI badge and the line about you."));
};

// The Account card in Social Tools settings points to your profile.
function accountCard() {
  const a = AUTH.status;
  if (!a || !a.signed_in || a.waiting) return signInCard();
  if (a.needs_code) return codeCard();
  return el("div", { class: "card" }, el("div", { class: "soc-h" }, "Account"),
    el("div", { class: "row", style: "gap:12px;justify-content:flex-start" }, profileAvatar(40),
      el("span", { style: "flex:1" }, el("b", { style: "display:block", ...smA("handle") }, profileName()), el("small", { class: "faint", ...smA("always") }, a.user?.username ? "Discord · @" + a.user.username : "Discord")),
      el("button", { class: "small primary", onclick: () => go("profile") }, "Open my profile"),
      el("button", { class: "small", onclick: authSignOut }, "Sign out")));
}

// ---------------------------------------------------------------------------
// Bastion admin dashboard (staff only). Opened from the corner menu. The
// server checks every call: staff, and two-step done this session.
// ---------------------------------------------------------------------------
const STAFF = { role: undefined, loading: false };
const ADM = { tab: "overview", ov: null, acc: null, accQ: "", accSel: null, accMore: false, reps: null, repFilter: "new", repSel: null, repDraft: null, log: null, busy: "", err: "", reason: "" };
const REPORT_STATUS = [["new", "New"], ["looking", "Looking into it"], ["fixed", "Fixed in next version"], ["cant_reproduce", "Can't reproduce"], ["closed", "Closed"]];
const reportStatusName = (s) => (REPORT_STATUS.find(([k]) => k === s) || [s, s])[1];

async function staffRefresh() {
  const a = AUTH.status;
  if (!a?.signed_in || a.needs_code) { STAFF.role = a?.signed_in ? undefined : null; return; }
  if (STAFF.loading) return;
  STAFF.loading = true;
  try { STAFF.role = await api.invoke("staff_role"); } catch { STAFF.role = null; }
  STAFF.loading = false;
  render();
}

async function adm(name, args = {}) { return api.invoke("admin_call", { name, args }); }

async function admLoad(what, force) {
  const key = { overview: "ov", accounts: "acc", reports: "reps", log: "log", orgs: "orgs" }[what];
  if (!force && ADM[key]) return;
  ADM.busy = what; ADM.err = "";
  render();
  try {
    if (what === "overview") ADM.ov = await adm("admin_overview");
    if (what === "accounts") ADM.acc = await adm("admin_accounts", { p_q: ADM.accQ, p_limit: ADM.accMore ? 200 : 50, p_offset: 0 });
    if (what === "reports") ADM.reps = await adm("admin_reports", { p_status: ADM.repFilter });
    if (what === "log") ADM.log = await adm("admin_log", { p_limit: 200 });
    if (what === "orgs") ADM.orgs = await adm("admin_orgs");
  } catch (e) { ADM.err = String(e); }
  ADM.busy = "";
  render();
}

// Compare Bastion versions: 0.4.0-beta.5 < 0.4.0 < 0.4.1.
function vcmp(a, b) {
  const p = (v) => { const [main, pre] = String(v || "").split("-"); return { n: main.split(".").map((x) => parseInt(x) || 0), pre: pre || "" }; };
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if ((x.n[i] || 0) !== (y.n[i] || 0)) return (x.n[i] || 0) - (y.n[i] || 0);
  if (!x.pre !== !y.pre) return x.pre ? -1 : 1;
  return x.pre.localeCompare(y.pre, undefined, { numeric: true });
}

// Bastion-wide switch: telemetry-off mode for every player.
function admSwitchCard() {
  const f = FLAGS.telemetry_off || {}, on = !!f.on;
  ADM.flagNote ??= f.note || "";
  const set = async (v) => {
    if (v && !confirm("Turn on telemetry-off mode for every Bastion player? Within 15 minutes, telemetry-only features grey out and Transactions switches to Game.log and manual entries.")) return;
    try {
      const r = await adm("admin_flag_set", { p_key: "telemetry_off", p_on: v, p_note: ADM.flagNote });
      Object.keys(FLAGS).forEach((k) => delete FLAGS[k]); Object.assign(FLAGS, r || {});
      try { localStorage.setItem("bastion.flags", JSON.stringify(FLAGS)); } catch {}
      flagsApply(false); ADM.log = null; toast(v ? "Telemetry-off mode is on for everyone" : "Telemetry-off mode is off", "good"); render(); updateStatusBar();
    } catch (x) { toast(String(x), "error"); }
  };
  return el("div", { class: "card adm-switch" + (on ? " on" : "") },
    el("div", { class: "row", style: "gap:12px;align-items:flex-start;flex-wrap:wrap" },
      el("div", { class: "grow", style: "min-width:260px" },
        el("div", { class: "soc-h", style: "margin:0 0 4px" }, "Telemetry-off mode"),
        el("div", { class: "faint", style: "font-size:calc(13px * var(--ts, 1));line-height:1.5" }, on
          ? `On for every player${f.at ? " since " + new Date(f.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}. Telemetry-only features are greyed out; Transactions uses Game.log and manual entries.`
          : "For when Star Citizen ships without telemetry. Every Bastion picks it up within 15 minutes; turning it off undoes it the same way.")),
      switchEl(on, "Telemetry-off mode for everyone", (v) => set(v))),
    el("label", { class: "fl", style: "margin-top:10px" }, "Note to players (optional)",
      el("input", { value: ADM.flagNote, maxlength: "200", placeholder: "e.g. 5.0 launched without telemetry", oninput: (e) => { ADM.flagNote = e.target.value; } })),
    on ? el("button", { class: "small", style: "margin-top:8px", onclick: () => set(true) }, "Update the note") : null);
}

function admTile(label, value, sub, tone) {
  return el("div", { class: "card adm-tile" }, el("div", { class: "adm-k" }, label), el("div", { class: "adm-v" }, value), el("div", { class: "adm-s " + (tone || "") }, sub));
}

// Daily active installs: one series, so one colour and no legend. Hover or
// focus a bar for its day and count; a table follows for screen readers.
function admDailyChart(daily) {
  const max = Math.max(1, ...daily.map((d) => d.n));
  const label = el("div", { class: "adm-hover", "aria-hidden": "true" }, "Hover a day");
  const show = (d) => setKids(label, el("b", {}, fmt(d.n)), ` installs · ${new Date(d.day + "T12:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}`);
  const bars = el("div", { class: "adm-bars", role: "img", "aria-label": "Daily active installs, last 14 days" },
    daily.map((d, i) => {
      const last = i === daily.length - 1;
      const b = el("div", { class: "adm-bar" + (last ? " today" : ""), tabindex: "0", onmouseenter: () => show(d), onfocus: () => show(d) },
        el("i", { style: `height:${Math.max(2, (d.n / max) * 100)}%` }));
      return b;
    }));
  const axis = el("div", { class: "adm-axis", "aria-hidden": "true" },
    daily.map((d, i) => el("span", {}, i === 0 || i === daily.length - 1 || i === 6 ? (i === daily.length - 1 ? "Today" : new Date(d.day + "T12:00").toLocaleDateString([], { month: "short", day: "numeric" })) : "")));
  const table = el("table", { class: "sr-only" }, el("caption", {}, "Daily active installs"), el("tbody", {}, daily.map((d) => el("tr", {}, el("th", {}, d.day), el("td", {}, String(d.n))))));
  return el("div", {}, el("div", { class: "adm-yaxis" }, el("span", { class: "faint" }, fmt(max)), label), bars, axis, table);
}

function admShareList(rows, nameOf, total) {
  if (!rows.length) return el("div", { class: "faint" }, "Nothing yet.");
  return el("div", { class: "adm-share" }, rows.slice(0, 8).map((r) => {
    const pct = total ? Math.round((r.n / total) * 100) : 0;
    return el("div", { class: "adm-share-row" }, el("span", { class: "adm-share-n" }, nameOf(r)),
      el("span", { class: "adm-share-t" }, el("i", { style: `width:${pct}%` })), el("span", { class: "adm-share-p" }, `${pct}%`));
  }));
}

function admOverview() {
  const o = ADM.ov;
  if (!o) { admLoad("overview"); return el("div", { class: "faint" }, "Loading…"); }
  const change = o.last_week ? Math.round(((o.week - o.last_week) / o.last_week) * 100) : null;
  const stable = o.versions.filter((v) => v.channel === "stable");
  const latest = stable.map((v) => v.version).filter((v) => v !== "unknown").sort(vcmp).pop();
  const stableTotal = stable.reduce((t, v) => t + v.n, 0);
  const onLatest = latest ? stable.filter((v) => v.version === latest).reduce((t, v) => t + v.n, 0) : 0;
  const weekTotal = o.versions.reduce((t, v) => t + v.n, 0);
  return el("div", { class: "adm-stack" },
    admSwitchCard(),
    el("div", { class: "adm-tiles" },
      admTile("Active today", fmt(o.today), "installs that checked in"),
      admTile("Active this week", fmt(o.week), change === null ? `${fmt(o.new_week)} new this week` : `${change >= 0 ? "+" : ""}${change}% on last week`, change === null ? "" : change >= 0 ? "pos" : "neg"),
      admTile("Social Tools accounts", fmt(o.accounts), `${fmt(o.verified)} RSI-verified · ${fmt(o.two_step)} with two-step`),
      admTile("On latest stable", stableTotal ? `${Math.round((onLatest / stableTotal) * 100)}%` : "—", latest ? `v${latest} · stable channel, this week` : "No stable check-ins yet")),
    el("div", { class: "adm-two" },
      el("div", { class: "card" }, el("div", { class: "soc-h" }, "Daily active installs · last 14 days"), admDailyChart(o.daily)),
      el("div", { class: "card" }, el("div", { class: "soc-h" }, "Versions in use · this week"),
        admShareList(o.versions, (v) => `${v.version}${v.channel === "beta" ? " · beta" : ""}`, weekTotal),
        el("div", { class: "soc-h", style: "margin-top:16px" }, "Windows"),
        admShareList(o.windows, (w) => w.name, weekTotal))),
    el("div", { class: "faint adm-note" }, `${fmt(o.installs)} installs have ever checked in. Check-ins send a random install ID, the version, the update channel and the Windows version: no names, no handles, no sign-in. Players can turn them off in Settings › Help & diagnostics.`));
}

function admAccounts() {
  const d = ADM.acc;
  if (!d && ADM.busy !== "accounts") admLoad("accounts");
  let t = 0;
  const search = el("input", { type: "search", value: ADM.accQ, placeholder: "Search by Discord name or RSI handle", "aria-label": "Search accounts", style: "width:300px",
    oninput: (e) => { ADM.accQ = e.target.value; clearTimeout(t); t = setTimeout(() => admLoad("accounts", true), 350); } });
  const rows = d?.rows || [];
  const sel = ADM.accSel;
  const status = (r) => r.staff ? el("span", { class: "badge blue" }, r.staff === "owner" ? "Owner" : "Staff") : r.suspended ? el("span", { class: "badge red" }, "Suspended") : el("span", { class: "badge green" }, "Active");
  const table = el("div", { class: "card", style: "padding:0;min-width:0" }, el("div", { class: "table-wrap" }, el("table", {},
    el("thead", {}, el("tr", {}, ["Name", "RSI handle", "Version", "Last seen", "Two-step", "Status"].map((h) => el("th", {}, h)))),
    el("tbody", {}, rows.length ? rows.map((r) => el("tr", { class: "adm-row" + (sel?.id === r.id ? " on" : ""), tabindex: "0",
      onclick: () => admOpenAccount(r.id), onkeydown: (e) => { if (e.key === "Enter") admOpenAccount(r.id); } },
      el("td", {}, r.discord_name || "—"), el("td", {}, r.rsi_handle ? el("span", {}, r.rsi_handle, " ", el("span", { class: "pos", title: "Verified" }, "✓")) : el("span", { class: "faint" }, "Not verified")),
      el("td", { class: "mono" }, r.app_version || "—"), el("td", {}, r.last_seen ? ago(r.last_seen) : "—"),
      el("td", {}, r.two_step ? el("span", { class: "pos" }, "On") : el("span", { class: "faint" }, "Off")), el("td", {}, status(r))))
      : el("tr", {}, el("td", { colspan: "6", class: "faint" }, ADM.busy === "accounts" ? "Loading…" : "No accounts match."))))),
    d && d.total > rows.length ? el("div", { style: "padding:10px 14px" }, el("button", { class: "small", onclick: () => { ADM.accMore = true; admLoad("accounts", true); } }, `Show more (${fmt(d.total)} in all)`)) : null);
  return el("div", { class: "adm-stack" },
    el("div", { class: "row", style: "gap:10px;justify-content:flex-start" }, search, d ? el("span", { class: "faint" }, `${fmt(d.total)} account${d.total === 1 ? "" : "s"}`) : null),
    el("div", { class: sel ? "adm-split" : "" }, table, sel ? admAccountPanel(sel) : null),
    el("div", { class: "faint adm-note" }, "Only Social Tools accounts are listed. Emails, location, friends and org data are never shown here. Opening an account is recorded in the staff log."));
}

async function admOpenAccount(id) {
  ADM.accSel = { id, loading: true }; ADM.reason = "";
  render();
  try { ADM.accSel = await adm("admin_account", { p_id: id }); ADM.log = null; }
  catch (e) { toast(String(e), "error"); ADM.accSel = null; }
  render();
}

function admAccountPanel(a) {
  const close = el("button", { class: "ghost small", "aria-label": "Close", onclick: () => { ADM.accSel = null; render(); } }, "✕");
  if (a.loading) return el("div", { class: "card" }, el("div", { class: "row" }, el("span", { class: "faint grow" }, "Opening…"), close));
  const line = (k, v) => el("div", { class: "adm-kv" }, el("span", { class: "faint" }, k), el("span", {}, v ?? "—"));
  const suspended = !!a.suspended_at;
  const act = async () => {
    try {
      await adm("admin_set_suspended", { p_id: a.id, p_on: !suspended, p_reason: ADM.reason });
      toast(suspended ? "Suspension lifted" : "Account suspended", "good");
      ADM.acc = null; ADM.log = null;
      await admOpenAccount(a.id);
    } catch (e) { toast(String(e), "error"); }
  };
  return el("div", { class: "card adm-panel" },
    el("div", { class: "row" }, el("b", { class: "grow", style: "font-size:calc(16px * var(--ts, 1))" }, a.rsi_handle || a.discord_name || "Account"), close),
    line("Discord name", a.discord_name), line("RSI handle", a.rsi_handle ? `${a.rsi_handle} · verified ${when(a.rsi_verified_at)}` : "Not verified"),
    line("Bastion version", a.app_version), line("Last seen", a.last_seen ? `${ago(a.last_seen)} (${when(a.last_seen)})` : null),
    line("Joined", a.created_at ? when(a.created_at) : null), line("Authenticators", String(a.authenticators ?? 0)),
    a.bio ? line("About", a.bio) : null,
    suspended ? el("div", { class: "banner", style: "margin:10px 0 0" }, el("span", { class: "tag" }, "Suspended"), `${when(a.suspended_at)}${a.suspended_reason ? " · " + a.suspended_reason : ""}`) : null,
    el("div", { class: "soc-h", style: "margin-top:14px" }, "Bug reports"),
    a.reports?.length ? a.reports.map((r) => el("button", { class: "adm-link", onclick: () => { ADM.tab = "reports"; ADM.repFilter = "all"; ADM.reps = null; admOpenReport(r.id); } }, `#${r.id} · ${r.title}`, el("small", { class: "faint" }, " " + reportStatusName(r.status))))
      : el("div", { class: "faint" }, "None sent with their name."),
    a.staff ? el("div", { class: "faint", style: "margin-top:14px" }, "Staff accounts can't be suspended here.") : el("div", { style: "margin-top:14px" },
      suspended ? null : el("input", { type: "text", placeholder: "Reason (kept in the staff log)", "aria-label": "Reason for suspending", value: ADM.reason, maxlength: "200", style: "width:100%;margin-bottom:8px", oninput: (e) => (ADM.reason = e.target.value) }),
      el("button", { class: suspended ? "" : "danger", onclick: act }, suspended ? "Lift suspension" : "Suspend account"),
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:6px" }, "A suspended account can't change its profile or use Social Tools.")));
}

function admReports() {
  if (!ADM.reps && ADM.busy !== "reports") admLoad("reports");
  const list = ADM.reps || [];
  const sel = ADM.repSel;
  const filter = seg([["new", "New"], ["looking", "Looking into it"], ["fixed", "Fixed"], ["cant_reproduce", "Can't reproduce"], ["closed", "Closed"], ["all", "All"]], ADM.repFilter,
    (v) => { ADM.repFilter = v; ADM.reps = null; admLoad("reports", true); });
  const items = el("div", { class: "card adm-list", style: "padding:0" }, list.length ? list.map((r) => el("button", { class: "adm-item" + (sel?.id === r.id ? " on" : ""), onclick: () => admOpenReport(r.id) },
    el("span", { class: "adm-item-top" }, el("span", { class: "badge tiny " + ({ new: "red", looking: "amber", fixed: "green" }[r.status] || "") , style: "margin:0" }, reportStatusName(r.status)), el("small", { class: "faint" }, `#${r.id} · ${ago(r.created_at)}`)),
    el("b", {}, r.title),
    el("small", { class: "faint" }, [r.handle || "Anonymous", r.app_version ? "v" + r.app_version : null, r.has_file ? "zip " + Math.max(1, Math.round((r.file_size || 0) / 1024)) + " KB" : "no zip"].filter(Boolean).join(" · "))))
    : el("div", { class: "faint", style: "padding:14px" }, ADM.busy === "reports" ? "Loading…" : "No reports here."));
  return el("div", { class: "adm-stack" }, filter,
    el("div", { class: "adm-split" }, items, sel ? admReportPanel(sel) : el("div", { class: "card faint" }, "Pick a report to read it.")),
    el("div", { class: "faint adm-note" }, "Zips are stored privately, never opened automatically, and deleted after 90 days. Opening and downloading a report is recorded in the staff log."));
}

async function admOpenReport(id) {
  ADM.repSel = { id, loading: true };
  render();
  try { ADM.repSel = await adm("admin_report", { p_id: id }); ADM.repDraft = { status: ADM.repSel.status, note: ADM.repSel.note || "" }; ADM.log = null; }
  catch (e) { toast(String(e), "error"); ADM.repSel = null; }
  render();
}

function admReportPanel(r) {
  if (r.loading) return el("div", { class: "card faint" }, "Opening…");
  const d = ADM.repDraft || { status: r.status, note: r.note || "" };
  const line = (k, v) => el("div", { class: "adm-kv" }, el("span", { class: "faint" }, k), el("span", {}, v || "—"));
  const dl = el("button", { disabled: !r.has_file, onclick: async () => {
    dl.disabled = true;
    try { const p = await api.invoke("admin_download_report", { id: r.id }); toast("Saved " + p.split(/[\\/]/).pop() + " to Downloads (not opened)", "good"); ADM.log = null; }
    catch (e) { toast(String(e), "error"); }
    dl.disabled = false;
  } }, r.has_file ? `Download zip (${Math.max(1, Math.round((r.file_size || 0) / 1024))} KB)` : "No zip");
  const save = el("button", { class: "primary", onclick: async () => {
    save.disabled = true;
    try {
      await adm("admin_update_report", { p_id: r.id, p_status: d.status, p_note: d.note });
      toast(`Report #${r.id} updated. The player sees it next time they look.`, "good");
      r.status = d.status; r.note = d.note; ADM.reps = null; ADM.log = null; ADM.ov = null;
      admLoad("reports", true);
    } catch (e) { toast(String(e), "error"); }
    save.disabled = false;
  } }, "Save");
  return el("div", { class: "card adm-panel" },
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));letter-spacing:.1em" }, `REPORT #${r.id}`),
    el("b", { style: "display:block;font-size:calc(17px * var(--ts, 1));margin:2px 0 10px" }, r.title),
    r.details ? el("div", { class: "adm-details" }, r.details) : el("div", { class: "faint" }, "No details."),
    el("div", { style: "margin-top:12px" }, line("From", r.handle || "Anonymous"), line("Sent", when(r.created_at)),
      line("Bastion", [r.app_version, r.channel].filter(Boolean).join(" · ")), line("Windows", r.windows)),
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start;margin-top:12px" }, dl),
    el("div", { class: "soc-h", style: "margin-top:16px" }, "Status"),
    el("select", { "aria-label": "Report status", onchange: (e) => { d.status = e.target.value; ADM.repDraft = d; } },
      REPORT_STATUS.map(([k, l]) => el("option", { value: k, selected: k === d.status }, l))),
    el("textarea", { rows: "3", maxlength: "500", placeholder: "Note to the player (optional), e.g. Fixed in 0.4.0-beta.6", "aria-label": "Note to the player", style: "width:100%;margin-top:8px",
      oninput: (e) => { d.note = e.target.value; ADM.repDraft = d; } }, d.note),
    el("div", { class: "row", style: "justify-content:space-between;margin-top:8px" }, el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "The player sees the status and note in Bastion, even if they sent it anonymously."), save));
}

function admLog() {
  if (!ADM.log && ADM.busy !== "log") admLoad("log");
  const rows = ADM.log || [];
  return el("div", { class: "adm-stack" },
    el("div", { class: "card", style: "padding:0" }, el("div", { class: "table-wrap" }, el("table", {},
      el("thead", {}, el("tr", {}, ["When", "Who", "What", "On"].map((h) => el("th", {}, h)))),
      el("tbody", {}, rows.length ? rows.map((l) => el("tr", {}, el("td", { class: "faint" }, when(l.at)), el("td", {}, l.staff_name || "—"), el("td", {}, l.action), el("td", {}, l.target || "")))
        : el("tr", {}, el("td", { colspan: "4", class: "faint" }, ADM.busy === "log" ? "Loading…" : "Nothing yet.")))))),
    el("div", { class: "faint adm-note" }, "Every account or report opened, zip downloaded and change made by staff. It can't be edited from Bastion."));
}

PAGES.staff = () => {
  const a = AUTH.status;
  if (!a?.signed_in) return el("div", { class: "card" }, el("b", {}, "Sign in first"), el("div", { class: "faint" }, "The admin dashboard needs your Social Tools account."));
  if (a.needs_code) return codeCard();
  if (STAFF.role === undefined) { staffRefresh(); return el("div", { class: "faint" }, "Checking…"); }
  if (!STAFF.role) return el("div", { class: "card" }, el("b", {}, "Staff only"), el("div", { class: "faint" }, "This account isn't on Bastion's staff list."));
  if (a.level !== "aal2") {
    return el("div", { class: "card", style: "max-width:560px" }, el("div", { class: "soc-h" }, "Bastion admin"),
      el("b", { style: "display:block" }, "Turn on two-step sign-in first"),
      el("div", { class: "faint", style: "margin:4px 0 12px;line-height:1.5" }, "The admin dashboard only opens with two-step sign-in done, so a stolen Discord account can't get into it."),
      el("button", { class: "primary", onclick: () => go("profile") }, "Set up two-step sign-in"));
  }
  const nNew = ADM.ov?.reports_new;
  const nOrgs = ADM.orgs?.requests?.length;
  const nFlags = AFL.status === "open" ? AFL.list?.length : null;
  const tabs = [["overview", "Overview"], ["accounts", "Accounts"], ["reports", "Bug reports" + (nNew ? ` · ${nNew} new` : "")], ["flags", "Player reports" + (nFlags ? ` · ${nFlags}` : "")], ["orgs", "Orgs" + (nOrgs ? ` · ${nOrgs} waiting` : "")], ["events", "Events"], ["log", "Staff log"]];
  const body = { overview: admOverview, accounts: admAccounts, reports: admReports, flags: admFlags, orgs: admOrgs, events: admEvents, log: admLog }[ADM.tab]();
  if (!ADM.ov && ADM.tab !== "overview" && !ADM.busy) admLoad("overview");
  if (!ADM.orgs && ADM.tab !== "orgs" && !ADM.busy) admLoad("orgs");
  return el("div", { class: "adm" },
    el("div", { class: "row", style: "gap:12px;justify-content:flex-start;flex-wrap:wrap" },
      el("h1", { style: "margin:0" }, "Bastion admin"),
      el("span", { class: "badge green" }, "Two-step verified"),
      el("span", { class: "badge" }, STAFF.role === "owner" ? "Owner" : "Staff"),
      el("span", { class: "grow" }),
      el("button", { class: "small", disabled: !!ADM.busy, onclick: async () => { const k = ADM.tab; ADM.ov = null; await admLoad(k, true); if (k !== "overview") await admLoad("overview", true); if (k !== "orgs") await admLoad("orgs", true); AEV.list = null; AFL.list = null; render(); } }, ADM.busy ? "Loading…" : "Refresh")),
    el("div", { class: "seg adm-tabs", role: "tablist" }, tabs.map(([k, l]) => el("button", { class: ADM.tab === k ? "on" : "", role: "tab", "aria-selected": String(ADM.tab === k), onclick: () => { ADM.tab = k; render(); } }, l))),
    ADM.err ? el("div", { class: "banner" }, el("span", { class: "tag" }, "Server"), ADM.err, " ", el("button", { class: "small", onclick: () => { ADM.err = ""; admLoad(ADM.tab, true); } }, "Try again")) : null,
    body);
};

// ---------------------------------------------------------------------------
// Bug reports, the player's side: send to Bastion's server, and see what
// happened to the ones you sent.
// ---------------------------------------------------------------------------
const MYREP = { list: null, loading: false, err: "" };
async function myReportsLoad(refresh) {
  if (MYREP.loading) return;
  MYREP.loading = true;
  try { MYREP.list = await api.invoke("my_bug_reports", { refresh: false }); render(); if (refresh && MYREP.list.length) { MYREP.list = await api.invoke("my_bug_reports", { refresh: true }); MYREP.err = ""; } }
  catch (e) { MYREP.err = String(e); }
  MYREP.loading = false;
  render();
}

function myReportsRow() {
  if (MYREP.list === null) { myReportsLoad(true); return srow("My reports", null, "Loading…"); }
  if (!MYREP.list.length) return srow("My reports", null, "Reports you send show here, with what the developer did about them");
  return el("div", { class: "set-pad" },
    el("div", { class: "row", style: "justify-content:space-between" }, el("b", {}, "My reports"),
      el("button", { class: "small ghost", disabled: MYREP.loading, onclick: () => myReportsLoad(true) }, MYREP.loading ? "Checking…" : "Check for updates")),
    MYREP.err ? el("div", { class: "set-sub neg" }, MYREP.err) : null,
    el("div", { class: "myrep" }, MYREP.list.slice(0, 10).map((r) => el("div", { class: "myrep-row" },
      el("span", { class: "badge tiny " + ({ new: "", looking: "amber", fixed: "green" }[r.status] || ""), style: "margin:0" }, reportStatusName(r.status || "new")),
      el("span", { class: "grow" }, el("b", {}, `#${r.id} `), r.title, r.note ? el("div", { class: "set-sub" }, "Developer: " + r.note) : null),
      el("small", { class: "faint" }, when(r.sent_at))))));
}

function checkinRow(s) {
  return srow("Anonymous check-ins", switchEl(s.checkins !== false, "Anonymous check-ins", async (v) => {
    s.checkins = v;
    try { await api.invoke("set_checkins", { on: v, noteSeen: true }); toast(v ? "Check-ins on" : "Check-ins off", "good"); } catch (e) { toast(String(e), "error"); }
  }), "Every few hours Bastion sends a random install ID, its version, the update channel and your Windows version, so the developer can see how many people use it and which versions. No names, no handles, nothing from the game, and not tied to your sign-in");
}

// A one-time note on the Dashboard about check-ins.
const CHECKIN_NOTE = { seen: undefined };
function checkinNote() {
  if (CHECKIN_NOTE.seen === undefined) {
    CHECKIN_NOTE.seen = true;
    api.invoke("get_settings").then((s) => { CHECKIN_NOTE.seen = !!s.checkin_note_seen; if (!CHECKIN_NOTE.seen) render(); }).catch(() => {});
    return null;
  }
  if (CHECKIN_NOTE.seen) return null;
  const done = (on) => { CHECKIN_NOTE.seen = true; render(); api.invoke("set_checkins", { on, noteSeen: true }).catch((e) => toast(String(e), "error")); };
  return el("div", { class: "banner" }, el("span", { class: "tag" }, "New"),
    "Bastion now sends an anonymous check-in (a random install ID, version and Windows version) so the developer knows how many people use it. No names or game data. ",
    el("button", { class: "small", onclick: () => done(true) }, "OK"), " ",
    el("button", { class: "small ghost", onclick: () => done(false) }, "Turn off"));
}

// ---------------------------------------------------------------------------
// Orgs, checked through RSI. Bastion's server reads your public RSI
// organizations page. An org goes live in Bastion once the developer approves
// its first admin; org admins let in members whose membership is hidden on RSI.
// ---------------------------------------------------------------------------
const ORGS = { data: null, loading: false, checking: false, err: "", hidden: null, setup: "", setupNote: "", joinSid: "", joinNote: "", open: "", roster: null, rosterBusy: false };
async function orgCall(name, args = {}) { return api.invoke("org_call", { name, args }); }

async function orgsLoad(force) {
  if (ORGS.loading || (ORGS.data && !force)) return;
  ORGS.loading = true;
  try { ORGS.data = await orgCall("my_orgs"); ORGS.err = ""; } catch (e) { ORGS.err = String(e); }
  ORGS.loading = false;
  render();
}

async function orgsCheck() {
  ORGS.checking = true; render();
  try {
    const r = await api.invoke("rsi_verify", { action: "orgs", handle: null });
    ORGS.hidden = r.hidden || 0;
    await orgsLoad(true);
    toast(r.orgs.length ? `Found ${r.orgs.length} org${r.orgs.length === 1 ? "" : "s"} on RSI` : "No visible orgs on your RSI profile", "good");
  } catch (e) { toast(String(e), "error"); }
  ORGS.checking = false; render();
}

async function orgDo(name, args, ok) {
  try { await orgCall(name, args); if (ok) toast(ok, "good"); await orgsLoad(true); if (ORGS.open) await orgRosterLoad(ORGS.open); }
  catch (e) { toast(String(e), "error"); }
}

async function orgRosterLoad(sid) {
  ORGS.rosterBusy = true; render();
  try { ORGS.roster = await orgCall("org_roster", { p_sid: sid }); } catch (e) { toast(String(e), "error"); ORGS.open = ""; ORGS.roster = null; }
  ORGS.rosterBusy = false; render();
}

function orgsCard() {
  const v = verifiedHandle();
  const head = (extra) => el("div", { class: "row", style: "gap:10px" }, el("div", { class: "soc-h grow", style: "margin:0" }, "Orgs"), extra);
  if (!PROF.data) return null;
  if (!v) return el("div", { class: "card" }, head(null), el("div", { class: "faint", style: "margin-top:8px;line-height:1.5" }, "Verify your RSI handle first. Then Bastion can read your main org and affiliations from your public RSI profile."));
  if (!ORGS.data && !ORGS.err) orgsLoad();
  const d = ORGS.data || { orgs: [], requests: [] };
  const pending = (sid, kind) => d.requests.find((r) => r.sid === sid && r.kind === kind && r.status === "pending");
  const check = el("button", { class: "small", disabled: ORGS.checking, onclick: orgsCheck }, ORGS.checking ? "Reading RSI…" : d.checked_at ? "Check again" : "Check my orgs");

  const row = (o) => {
    const req = pending(o.sid, "admin");
    let state;
    if (o.active && o.role === "admin") {
      state = [el("span", { class: "badge green" }, "Org admin"),
        el("button", { class: "small" + (o.pending_joins && ORGS.open !== o.sid ? " primary" : ""), onclick: () => { ORGS.open = ORGS.open === o.sid ? "" : o.sid; ORGS.roster = null; if (ORGS.open) orgRosterLoad(o.sid); else render(); } },
          ORGS.open === o.sid ? "Close" : o.pending_joins ? `Manage · ${o.pending_joins} waiting` : "Manage")];
    } else if (o.active) {
      state = [el("span", { class: "badge blue" }, "In Bastion"), el("small", { class: "faint" }, `${fmt(o.members)} member${o.members === 1 ? "" : "s"}`),
        o.source === "approved" ? el("button", { class: "small ghost", onclick: () => orgDo("org_leave", { p_sid: o.sid }, "Left " + o.name) }, "Leave") : null];
    } else if (req) {
      state = [el("span", { class: "badge amber" }, "Waiting for approval"), el("button", { class: "small ghost", onclick: () => orgDo("org_cancel_request", { p_id: req.id }, "Request taken back") }, "Cancel")];
    } else if (o.source === "rsi") {
      state = [el("small", { class: "faint" }, "Not in Bastion yet"), el("button", { class: "small", onclick: () => { ORGS.setup = ORGS.setup === o.sid ? "" : o.sid; ORGS.setupNote = ""; render(); } }, "Set up in Bastion")];
    }
    return el("div", { class: "org-row" },
      el("div", { class: "org-main" },
        el("div", {}, el("b", {}, o.name || o.sid), o.main ? el("span", { class: "badge tiny" }, "Main") : null),
        el("small", { class: "faint" }, el("span", { class: "mono" }, o.sid), o.rank ? " · " + o.rank : "", o.source === "approved" ? " · let in by an org admin" : "")),
      el("div", { class: "org-state" }, state),
      ORGS.setup === o.sid ? el("div", { class: "org-form" },
        el("div", { class: "faint", style: "line-height:1.5" }, `Ask to run ${o.name} in Bastion. The Bastion developer checks it and makes you its first admin; you can add more admins after.`),
        el("input", { type: "text", maxlength: "300", placeholder: "Anything the developer should know (optional)", value: ORGS.setupNote, oninput: (e) => (ORGS.setupNote = e.target.value) }),
        el("div", { class: "row", style: "gap:8px;justify-content:flex-end" },
          el("button", { class: "small ghost", onclick: () => { ORGS.setup = ""; render(); } }, "Cancel"),
          el("button", { class: "small primary", onclick: async () => { const s = ORGS.setup; ORGS.setup = ""; await orgDo("org_request_admin", { p_sid: s, p_note: ORGS.setupNote }, "Sent. You'll see here when it's approved."); } }, "Send request"))) : null,
      ORGS.open === o.sid ? orgRosterPanel() : null);
  };

  const recent = d.requests.filter((r) => r.status !== "pending" || r.kind === "join");
  return el("div", { class: "card org-card" }, head(check),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin:2px 0 10px" },
      d.checked_at ? `From your RSI profile, checked ${ago(d.checked_at)}.` : "Read from your public RSI profile. Nothing is posted to RSI."),
    ORGS.err ? el("div", { class: "neg", style: "margin-bottom:8px" }, ORGS.err) : null,
    d.orgs.length ? d.orgs.map(row) : el("div", { class: "faint" }, ORGS.loading ? "Loading…" : d.checked_at ? "No visible orgs on your RSI profile." : "Press Check my orgs."),
    ORGS.hidden ? el("div", { class: "faint", style: "margin-top:8px" }, `${ORGS.hidden} org${ORGS.hidden === 1 ? " is" : "s are"} hidden on your RSI profile, so Bastion can't see ${ORGS.hidden === 1 ? "it" : "them"}.`) : null,
    recent.length ? el("div", { class: "org-reqs" }, recent.map((r) => el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" },
      `${r.kind === "admin" ? "Set up" : "Join"} ${r.name || r.sid}: `,
      el("b", { class: r.status === "approved" ? "pos" : r.status === "declined" ? "neg" : "" }, r.status === "pending" ? "waiting for an org admin" : r.status),
      r.reply ? ` · "${r.reply}"` : "",
      r.status === "pending" ? el("button", { class: "small ghost", style: "margin-left:6px", onclick: () => orgDo("org_cancel_request", { p_id: r.id }, "Request taken back") }, "Cancel") : null))) : null,
    el("details", { class: "org-join" }, el("summary", {}, "Org hidden on RSI? Ask its admins to let you in"),
      el("div", { class: "org-form" },
        el("div", { class: "faint", style: "line-height:1.5" }, "If you keep your membership hidden on RSI, Bastion can't see it. Type the org's SID (from its RSI page) and an org admin can let you in."),
        el("div", { class: "row", style: "gap:8px;justify-content:flex-start" },
          el("input", { type: "text", maxlength: "20", placeholder: "SID, e.g. PATRIOT", "aria-label": "Org SID", class: "mono", style: "width:150px;text-transform:uppercase", value: ORGS.joinSid, oninput: (e) => (ORGS.joinSid = e.target.value) }),
          el("input", { type: "text", maxlength: "300", placeholder: "Note to the org admins (optional)", "aria-label": "Note to the org admins", style: "flex:1", value: ORGS.joinNote, oninput: (e) => (ORGS.joinNote = e.target.value) }),
          el("button", { class: "small primary", onclick: async () => {
            if (!ORGS.joinSid.trim()) { toast("Type the org's SID", "error"); return; }
            await orgDo("org_request_join", { p_sid: ORGS.joinSid, p_note: ORGS.joinNote }, "Sent to the org's admins");
            ORGS.joinSid = ""; ORGS.joinNote = ""; render();
          } }, "Ask")))));
}

function orgRosterPanel() {
  const r = ORGS.roster;
  if (!r) return el("div", { class: "org-roster faint" }, "Loading members…");
  const reqs = r.requests || [];
  return el("div", { class: "org-roster" },
    reqs.length ? el("div", {}, el("div", { class: "soc-h" }, `Waiting to join · ${reqs.length}`),
      reqs.map((q) => el("div", { class: "org-mem" },
        el("span", { class: "grow" }, el("b", {}, q.name), q.note ? el("small", { class: "faint", style: "display:block" }, `"${q.note}"`) : null, el("small", { class: "faint", style: "display:block" }, "Hidden on RSI · asked " + ago(q.created_at))),
        el("button", { class: "small ghost", onclick: () => orgDo("org_decide_join", { p_id: q.id, p_approve: false, p_reply: null }, "Declined") }, "Decline"),
        el("button", { class: "small primary", onclick: () => orgDo("org_decide_join", { p_id: q.id, p_approve: true, p_reply: null }, `${q.name} is in`) }, "Let in")))) : null,
    el("div", { class: "soc-h", style: reqs.length ? "margin-top:12px" : "" }, `Members in Bastion · ${r.members.length}`),
    r.members.map((m) => el("div", { class: "org-mem" },
      el("span", { class: "grow" }, el("b", {}, m.name), m.me ? el("small", { class: "faint" }, " (you)") : null,
        el("small", { class: "faint", style: "display:block" }, [m.rank, m.source === "approved" ? "let in by hand" : "on RSI"].filter(Boolean).join(" · "))),
      m.role === "admin" ? el("span", { class: "badge green" }, "Admin") : null,
      el("button", { class: "small ghost", onclick: () => orgDo("org_set_role", { p_sid: r.sid, p_user: m.id, p_role: m.role === "admin" ? "member" : "admin" }, m.role === "admin" ? `${m.name} is a member now` : `${m.name} is an admin now`) }, m.role === "admin" ? "Make member" : "Make admin"),
      m.source === "approved" && !m.me ? el("button", { class: "small ghost", onclick: () => orgDo("org_remove", { p_sid: r.sid, p_user: m.id }, `${m.name} removed`) }, "Remove") : null)),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:8px" }, "Members on RSI follow RSI: if they leave the org there, they leave here at their next check."));
}

// The developer's side: approve orgs (admin dashboard tab).
async function admDecideOrg(id, approve, reply) {
  try { await adm("admin_decide_org", { p_id: id, p_approve: approve, p_reply: reply || null }); toast(approve ? "Org approved" : "Request declined", "good"); ADM.orgs = null; ADM.log = null; admLoad("orgs", true); }
  catch (e) { toast(String(e), "error"); }
}
function admOrgs() {
  if (!ADM.orgs && ADM.busy !== "orgs") admLoad("orgs");
  const d = ADM.orgs || { requests: [], orgs: [] };
  ADM.orgReply = ADM.orgReply || {};
  return el("div", { class: "adm-stack" },
    el("div", { class: "card" }, el("div", { class: "soc-h" }, `Waiting for you · ${d.requests.length}`),
      d.requests.length ? d.requests.map((r) => el("div", { class: "adm-org" },
        el("div", { class: "grow" },
          el("b", {}, r.name || r.sid), " ", el("span", { class: "mono faint" }, r.sid),
          el("div", { class: "faint", style: "font-size:calc(13px * var(--ts, 1))" }, `${r.who} · ${r.rank || "no rank shown"}${r.main ? " · main org" : " · affiliate"} · ${fmt(r.members_seen)} Bastion player${r.members_seen === 1 ? "" : "s"} in it · asked ${ago(r.created_at)}`),
          r.note ? el("div", { style: "font-size:calc(13px * var(--ts, 1));margin-top:4px" }, `"${r.note}"`) : null),
        el("input", { type: "text", maxlength: "300", placeholder: "Reply (optional)", "aria-label": "Reply", style: "width:200px", value: ADM.orgReply[r.id] || "", oninput: (e) => (ADM.orgReply[r.id] = e.target.value) }),
        el("button", { class: "small ghost", onclick: () => admDecideOrg(r.id, false, ADM.orgReply[r.id]) }, "Decline"),
        el("button", { class: "small primary", onclick: () => admDecideOrg(r.id, true, ADM.orgReply[r.id]) }, "Approve")))
        : el("div", { class: "faint" }, ADM.busy === "orgs" ? "Loading…" : "No orgs waiting.")),
    el("div", { class: "card", style: "padding:0" }, el("div", { class: "table-wrap" }, el("table", {},
      el("thead", {}, el("tr", {}, ["Org", "SID", "Admins", "Members", "Approved", ""].map((h) => el("th", {}, h)))),
      el("tbody", {}, d.orgs.length ? d.orgs.map((o) => el("tr", {},
        el("td", {}, o.name), el("td", { class: "mono" }, o.sid), el("td", {}, (o.admins || []).join(", ") || el("span", { class: "neg" }, "None")),
        el("td", { class: "num" }, fmt(o.members)), el("td", { class: "faint" }, o.approved_at ? when(o.approved_at) : "—"),
        el("td", {}, el("button", { class: "small ghost", onclick: async () => {
          if (!confirmInline(o.sid)) return;
          try { await adm("admin_close_org", { p_sid: o.sid }); toast(`${o.name} closed in Bastion`, "good"); ADM.orgs = null; ADM.log = null; admLoad("orgs", true); } catch (e) { toast(String(e), "error"); }
        } }, ADM.closeSid === o.sid ? "Sure? Close it" : "Close"))))
        : el("tr", {}, el("td", { colspan: "6", class: "faint" }, "No orgs live in Bastion yet.")))))),
    el("div", { class: "faint adm-note" }, "Approving makes the requester the org's first admin. Check the requester's rank and the org's RSI page first. Closing an org takes away its admins; members stay listed."));
}
// Two clicks to close an org (no browser pop-ups).
function confirmInline(sid) {
  if (ADM.closeSid === sid) { ADM.closeSid = ""; return true; }
  ADM.closeSid = sid; render();
  setTimeout(() => { if (ADM.closeSid === sid) { ADM.closeSid = ""; render(); } }, 4000);
  return false;
}

// ---------------------------------------------------------------------------
// Calendar: Star Citizen events (the Bastion team keeps them up to date) and
// your orgs' events (made by org admins). Times are stored once, in UTC, and
// shown in each player's own time zone. All-day events keep their dates.
// ---------------------------------------------------------------------------
async function sc(name, args = {}) { return api.invoke("social_call", { name, args }); }
const MY_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
const TZ_NAME = (() => { try { return new Intl.DateTimeFormat([], { timeZoneName: "long" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || MY_TZ; } catch { return MY_TZ; } })();

// Minutes a zone is ahead of UTC at a moment.
function tzOffsetMin(zone, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000) / 60000;
}
// "2026-12-18" + "11:00" in a zone (UTC, a city zone, or "local") → ISO in UTC.
function zonedToIso(date, time, zone) {
  const [y, m, d] = date.split("-").map(Number), [hh, mm] = (time || "00:00").split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  if (zone === "UTC") return new Date(guess).toISOString();
  const z = zone === "local" ? MY_TZ : zone;
  let t = guess - tzOffsetMin(z, guess) * 60000;
  t = guess - tzOffsetMin(z, t) * 60000;
  return new Date(t).toISOString();
}
// ISO → { date: "YYYY-MM-DD", time: "HH:MM" } in a zone.
function isoToZoned(iso, zone) {
  const z = zone === "local" ? MY_TZ : zone;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: z, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
// The days (local, or UTC dates for all-day events) an event covers.
function eventDays(e) {
  if (e.month_only) return ["9999-99-99", "0000-00-00"]; // on no day: shown in the month's "date to be announced" strip
  if (e.all_day) return [e.starts_at.slice(0, 10), e.ends_at.slice(0, 10)];
  const end = new Date(new Date(e.ends_at).getTime() - (e.ends_at === e.starts_at ? 0 : 1));
  return [isoToZoned(e.starts_at, "local").date, isoToZoned(end.toISOString(), "local").date];
}
const fmtDay = (iso, utc) => new Date(iso).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", ...(utc ? { timeZone: "UTC" } : {}) });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const fmtMonth = (iso) => new Date(iso).toLocaleDateString([], { month: "long", year: "numeric", timeZone: "UTC" });
function eventWhen(e) {
  if (e.month_only) return `Sometime in ${fmtMonth(e.starts_at)} · date TBA`;
  if (e.all_day) {
    const a = e.starts_at.slice(0, 10), b = e.ends_at.slice(0, 10);
    return (a === b ? fmtDay(e.starts_at, true) : `${fmtDay(e.starts_at, true)} – ${fmtDay(e.ends_at, true)}`) + " · all day";
  }
  const [a, b] = eventDays(e);
  if (e.starts_at === e.ends_at) return `${fmtDay(e.starts_at)} · ${fmtTime(e.starts_at)}`;
  return a === b ? `${fmtDay(e.starts_at)} · ${fmtTime(e.starts_at)} – ${fmtTime(e.ends_at)}` : `${fmtDay(e.starts_at)}, ${fmtTime(e.starts_at)} – ${fmtDay(e.ends_at)}, ${fmtTime(e.ends_at)}`;
}
const STATUS_NAME = { confirmed: "Confirmed", expected: "Expected", moved: "Moved", cancelled: "Cancelled" };
const statusChip = (s) => el("span", { class: "ev-chip " + s }, STATUS_NAME[s] || s);
const evColor = (e) => (e.scope === "sc" ? "var(--blue)" : socColor(e.sid || ""));

// Reminders live on this PC: { id: { at, title } }. Bastion nudges you 30
// minutes before, and tells you if a reminded event moves.
const REM = (() => { try { return JSON.parse(localStorage.getItem("bastion.reminders") || "{}"); } catch { return {}; } })();
const remSave = () => { try { localStorage.setItem("bastion.reminders", JSON.stringify(REM)); } catch {} };
function remToggle(e) {
  if (REM[e.id]) delete REM[e.id]; else REM[e.id] = { at: e.starts_at, title: e.title, fired: false, month: !!e.month_only };
  remSave(); render();
}
function remCheckMoves(list) {
  for (const e of list) {
    const r = REM[e.id];
    if (r && r.month && !e.month_only) { toast(`${e.title} now has a date: ${eventWhen(e)}`, "good"); ovSocial("event_moved", `${e.title} now has a date`, eventWhen(e), `${e.title}: dated`, ""); r.month = false; r.at = e.starts_at; r.fired = false; remSave(); }
    else if (r && !r.month && e.month_only) { r.month = true; r.at = e.starts_at; remSave(); }
    else if (r && r.at !== e.starts_at) { toast(`${e.title} moved: now ${eventWhen(e)}`, "good"); ovSocial("event_moved", `${e.title} moved`, "Now " + eventWhen(e), `${e.title} moved`, ""); r.at = e.starts_at; r.fired = false; remSave(); }
    if (r && e.status === "cancelled" && !r.cancelled) { toast(`${e.title} was cancelled`, "error"); ovSocial("event_moved", `${e.title} was cancelled`, "", `${e.title} cancelled`, ""); r.cancelled = true; remSave(); }
  }
}
setInterval(() => {
  const now = Date.now();
  for (const [id, r] of Object.entries(REM)) {
    const t = new Date(r.at).getTime();
    if (!r.month && !r.fired && !r.cancelled && t - now <= 30 * 60e3 && t > now) { r.fired = true; remSave(); toast(`${r.title} starts at ${fmtTime(r.at)}`, "good"); ovSocial("reminder", `${r.title} starts at ${fmtTime(r.at)}`, "In about 30 minutes", r.title, fmtTime(r.at)); }
    if (t < now - (r.month ? 40 : 7) * 864e5) { delete REM[id]; remSave(); }
  }
}, 60e3);

const CAL = { month: (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); })(), list: null, key: "", loading: false, err: "", sel: null, hide: {}, edit: null };

function calRange() {
  const first = CAL.month, start = new Date(first); start.setDate(1 - first.getDay());
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7);
  const end = new Date(start); end.setDate(start.getDate() + weeks * 7);
  return { start, end, weeks };
}
async function calLoad(force) {
  const { start, end } = calRange(), key = dayKey(start) + (AUTH.status?.signed_in ? "+" : "");
  if (CAL.loading || (!force && CAL.key === key && CAL.list)) return;
  CAL.loading = true; CAL.key = key;
  try {
    CAL.list = await sc("events_list", { p_from: new Date(start.getTime() - 864e5).toISOString(), p_to: new Date(end.getTime() + 864e5).toISOString() });
    CAL.err = ""; remCheckMoves(CAL.list);
  } catch (e) { CAL.err = String(e); CAL.list = CAL.list || []; }
  CAL.loading = false; render();
}
const calMove = (n) => { CAL.month = new Date(CAL.month.getFullYear(), CAL.month.getMonth() + n, 1); CAL.list = null; render(); };

PAGES.calendar = () => {
  if (!CAL.list && !CAL.loading) calLoad();
  if (AUTH.status?.signed_in && !AUTH.status.needs_code && !ORGS.data && !ORGS.loading && !ORGS.err) orgsLoad();
  const list = (CAL.list || []).filter((e) => !CAL.hide[e.scope === "sc" ? "sc" : e.sid]);
  const { start, weeks } = calRange(), today = dayKey(new Date());
  const sources = [["sc", "Star Citizen", "var(--blue)"], ...[...new Map((CAL.list || []).filter((e) => e.scope === "org").map((e) => [e.sid, e.org || e.sid])).entries()].map(([s, n]) => [s, n, socColor(s)])];
  const adminOf = (ORGS.data?.orgs || []).filter((o) => o.active && o.role === "admin");

  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const k = dayKey(d), inMonth = d.getMonth() === CAL.month.getMonth();
    const evs = list.filter((e) => { const [a, b] = eventDays(e); return k >= a && k <= b; });
    cells.push(el("div", { class: "cal-cell" + (inMonth ? "" : " out") },
      el("div", { class: "cal-num" + (k === today ? " today" : "") }, String(d.getDate())),
      evs.slice(0, 3).map((e) => el("button", { class: "cal-ev" + (CAL.sel === e.id ? " on" : "") + (e.status === "moved" ? " moved" : "") + (e.status === "cancelled" ? " cancelled" : ""),
        style: `--c:${evColor(e)}`, title: `${e.title} · ${eventWhen(e)}`, onclick: () => { CAL.sel = e.id; CAL.edit = null; render(); } }, e.title)),
      evs.length > 3 ? el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1));padding-left:4px" }, `+${evs.length - 3} more`) : null));
  }
  const mk = dayKey(CAL.month).slice(0, 7);
  const tba = list.filter((e) => e.month_only && e.starts_at.slice(0, 7) === mk);
  const now = new Date().toISOString();
  const upcoming = list.filter((e) => e.ends_at >= now && e.status !== "cancelled").slice(0, 6);
  const sel = (CAL.list || []).find((e) => e.id === CAL.sel) || upcoming[0] || null;

  return el("div", { class: "cal" },
    el("div", { class: "row", style: "gap:14px;flex-wrap:wrap" },
      el("div", { class: "grow" }, el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));letter-spacing:.1em" }, "SOCIAL TOOLS › CALENDAR"),
        el("h1", { style: "margin:2px 0 0" }, CAL.month.toLocaleDateString([], { month: "long", year: "numeric" }))),
      el("div", { class: "row", style: "gap:6px" },
        el("button", { "aria-label": "Previous month", onclick: () => calMove(-1) }, "‹"),
        el("button", { onclick: () => { const d = new Date(); CAL.month = new Date(d.getFullYear(), d.getMonth(), 1); CAL.list = null; render(); } }, "Today"),
        el("button", { "aria-label": "Next month", onclick: () => calMove(1) }, "›")),
      el("div", { class: "row", role: "group", "aria-label": "Show", style: "gap:6px;flex-wrap:wrap" }, sources.map(([k, n, c]) => el("button", { class: "cal-filter" + (CAL.hide[k] ? "" : " on"), style: `--c:${c}`, "aria-pressed": String(!CAL.hide[k]),
        onclick: () => { CAL.hide[k] = !CAL.hide[k]; render(); } }, el("i"), n))),
      adminOf.length ? el("button", { class: "primary", onclick: () => { CAL.edit = calBlank(adminOf[0].sid); CAL.sel = null; render(); } }, "+ Org event") : null),
    CAL.err ? el("div", { class: "banner" }, el("span", { class: "tag" }, "Server"), CAL.err) : null,
    !AUTH.status?.signed_in ? el("div", { class: "banner" }, "Showing Star Citizen events. Sign in and check your orgs (your profile) to see your org's events too.") : null,
    el("div", { class: "cal-wrap" },
      el("div", { class: "card cal-month" },
        tba.length ? el("div", { class: "cal-tba" }, el("span", { class: "faint" }, "This month · date to be announced"),
          tba.map((e) => el("button", { class: "cal-ev" + (CAL.sel === e.id ? " on" : "") + (e.status === "cancelled" ? " cancelled" : ""), style: `--c:${evColor(e)}`,
            title: `${e.title} · ${eventWhen(e)}`, onclick: () => { CAL.sel = e.id; CAL.edit = null; render(); } }, e.title))) : null,
        el("div", { class: "cal-head" }, ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => el("div", {}, d))),
        el("div", { class: "cal-grid" }, cells)),
      el("aside", { class: "cal-side" },
        CAL.edit ? calEditor(adminOf) : sel ? calDetail(sel) : el("div", { class: "card faint" }, CAL.loading ? "Loading…" : "Nothing on this month."),
        el("div", { class: "card" }, el("div", { class: "soc-h" }, "Coming up"),
          upcoming.length ? upcoming.map((e) => el("button", { class: "cal-up", onclick: () => { CAL.sel = e.id; CAL.edit = null; render(); } },
            el("i", { style: `background:${evColor(e)}` }),
            el("span", { class: "grow" }, el("b", {}, e.title), el("small", { class: "faint" }, (e.starts_at <= now && !e.month_only ? "On now · " : "") + eventWhen(e))),
            e.status !== "confirmed" ? statusChip(e.status) : null)) : el("div", { class: "faint" }, "Nothing coming up.")),
        el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));line-height:1.5" }, `Times are in your time zone (${TZ_NAME}). Star Citizen dates are kept up to date by the Bastion team and can move; moved ones get a Moved tag. Org events come from your org's admins.`))));
};
PAGES.ops = PAGES.calendar;

function calDetail(e) {
  const isOrg = e.scope === "org";
  const was = e.was_starts_at && e.was_starts_at !== e.starts_at ? `Moved: it was ${e.was_month_only ? "sometime in " + fmtMonth(e.was_starts_at) : e.all_day ? fmtDay(e.was_starts_at, true) : fmtDay(e.was_starts_at) + ", " + fmtTime(e.was_starts_at)}.` : "";
  const rsvp = async (a) => { try { await sc("event_rsvp", { p_id: e.id, p_answer: e.mine === a ? "" : a }); await calLoad(true); } catch (x) { toast(String(x), "error"); } };
  return el("div", { class: "card cal-detail" },
    el("div", { class: "row", style: "gap:8px;flex-wrap:wrap;justify-content:flex-start" },
      el("span", { class: "ev-kind", style: `--c:${evColor(e)}` }, (isOrg ? (e.org || e.sid) : "Star Citizen") + (e.kind ? " · " + e.kind : "")), statusChip(e.status)),
    el("div", { class: "ev-title" }, e.title),
    el("div", {}, el("b", {}, eventWhen(e)), el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, e.month_only ? "The exact date isn't announced yet" : e.all_day ? "Same dates for everyone" : "Your time (" + TZ_NAME + ")")),
    was ? el("div", { class: "cal-moved" }, was) : null,
    e.note ? el("div", { class: "cal-moved info" }, e.note) : null,
    e.about ? el("p", { style: "margin:0;line-height:1.5" }, e.about) : null,
    e.rally ? el("div", { class: "faint" }, "Meet at " + e.rally) : null,
    isOrg ? el("div", { class: "faint" }, `Hosted by ${e.host || "an org admin"} · ${e.going || 0} going${e.maybe ? " · " + e.maybe + " maybe" : ""}`) : null,
    isOrg ? el("div", { class: "row", role: "group", "aria-label": "Are you going?", style: "gap:6px;justify-content:flex-start;flex-wrap:wrap" },
      [["going", "Going"], ["maybe", "Maybe"], ["no", "Can't make it"]].map(([k, l]) => el("button", { class: "small" + (e.mine === k ? " on-green" : ""), "aria-pressed": String(e.mine === k), onclick: () => rsvp(k) }, l))) : null,
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start;flex-wrap:wrap" },
      e.status !== "cancelled" && e.ends_at > new Date().toISOString() ? el("button", { class: REM[e.id] ? "on-green" : "", "aria-pressed": String(!!REM[e.id]), onclick: () => remToggle(e) }, e.month_only ? (REM[e.id] ? "✓ I'll tell you when it's dated" : "Tell me when it's dated") : REM[e.id] ? "✓ Reminder · 30 min before" : "Remind me") : null,
      e.link ? el("button", { onclick: () => api.invoke("open_event_link", { url: e.link }).catch((x) => toast(String(x), "error")) }, "Official post ↗") : null,
      isOrg && e.can_edit ? el("button", { onclick: () => { CAL.edit = calDraft(e); render(); } }, "Edit") : null,
      isOrg && !e.can_edit ? el("button", { class: "ghost small", onclick: () => flagAsk("event", e.id, null, e.title) }, "Report") : null),
    el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1))" }, e.updated_by ? `Updated by ${e.updated_by} ${ago(e.updated_at)}` : ""));
}

// The org event editor (org admins). Times are typed in your own time zone.
function calBlank(sid) {
  const d = new Date(); d.setDate(d.getDate() + 1);
  const k = dayKey(d);
  return { sid, title: "", kind: "Org op", status: "confirmed", all_day: false, sd: k, st: "20:00", ed: k, et: "22:00", rally: "", about: "", note: "" };
}
function calDraft(e) {
  const a = e.all_day ? { date: e.starts_at.slice(0, 10), time: "" } : isoToZoned(e.starts_at, "local");
  const b = e.all_day ? { date: e.ends_at.slice(0, 10), time: "" } : isoToZoned(e.ends_at, "local");
  return { id: e.id, sid: e.sid, title: e.title, kind: e.kind, status: e.status, all_day: e.all_day, month_only: !!e.month_only, mon: e.starts_at.slice(0, 7), sd: a.date, st: a.time, ed: b.date, et: b.time, rally: e.rally, about: e.about, note: e.note };
}
function eventPayload(d, zone) {
  if (d.month_only) {
    if (!/^\d{4}-\d{2}$/.test(d.mon || "")) throw new Error("Pick a month");
    const [y, m] = d.mon.split("-").map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { ...(d.id ? { id: d.id } : {}), title: d.title, kind: d.kind, status: d.status, all_day: true, month_only: true, starts_at: `${d.mon}-01T00:00:00Z`, ends_at: `${d.mon}-${String(last).padStart(2, "0")}T23:59:59Z`, about: d.about || "", note: d.note || "", rally: d.rally || "", link: d.link || "" };
  }
  const starts = d.all_day ? `${d.sd}T00:00:00Z` : zonedToIso(d.sd, d.st, zone);
  const ends = d.all_day ? `${d.ed || d.sd}T23:59:59Z` : zonedToIso(d.ed || d.sd, d.et || d.st, zone);
  return { ...(d.id ? { id: d.id } : {}), title: d.title, kind: d.kind, status: d.status, all_day: !!d.all_day, month_only: false, starts_at: starts, ends_at: ends, about: d.about || "", note: d.note || "", rally: d.rally || "", link: d.link || "" };
}
// When: a set time, all day, or only the month (narrow it down later).
function evWhenFields(d, f, redraw) {
  const mode = d.month_only ? "month" : d.all_day ? "day" : "time";
  const setMode = (m) => {
    if (m === "month") d.mon = d.mon || (d.sd || dayKey(new Date())).slice(0, 7);
    else if (mode === "month" && d.mon && (d.sd || "").slice(0, 7) !== d.mon) { d.sd = `${d.mon}-01`; d.ed = d.sd; }
    if (m === "time" && !d.st) { d.st = "17:00"; d.et = "19:00"; }
    d.month_only = m === "month"; d.all_day = m !== "time"; redraw();
  };
  return [
    el("div", { class: "fl" }, "When", seg([["time", "Set time"], ["day", "All day"], ["month", "Month only"]], mode, setMode)),
    mode === "month"
      ? el("label", { class: "fl" }, "Month", el("input", { type: "month", value: d.mon || "", oninput: (e) => { d.mon = e.target.value; }, onchange: () => redraw() }))
      : el("div", { class: "cal-2" }, f("sd", "Starts", { type: "date" }), mode === "day" ? null : f("st", "at", { type: "time" }), f("ed", "Ends", { type: "date" }), mode === "day" ? null : f("et", "at", { type: "time" })),
  ];
}
function calEditor(adminOf) {
  const d = CAL.edit;
  const f = (k, label, attrs = {}) => el("label", { class: "fl" }, label, el("input", { value: d[k] ?? "", oninput: (e) => (d[k] = e.target.value), ...attrs }));
  const save = async () => {
    if (!d.title.trim()) { toast("Give it a title", "error"); return; }
    try { const r = await sc("org_event_save", { p_sid: d.sid, p: eventPayload(d, "local") }); CAL.edit = null; CAL.sel = r.id; toast("Saved. Your org sees it now.", "good"); await calLoad(true); }
    catch (x) { toast(String(x), "error"); }
  };
  const del = async () => {
    if (!CAL.delSure) { CAL.delSure = true; render(); setTimeout(() => { CAL.delSure = false; render(); }, 4000); return; }
    try { await sc("org_event_delete", { p_id: d.id }); CAL.edit = null; CAL.sel = null; CAL.delSure = false; toast("Deleted", "good"); await calLoad(true); } catch (x) { toast(String(x), "error"); }
  };
  return el("div", { class: "card cal-edit" },
    el("div", { class: "row" }, el("div", { class: "soc-h grow", style: "margin:0" }, d.id ? "Edit org event" : "New org event"), el("button", { class: "ghost small", "aria-label": "Close", onclick: () => { CAL.edit = null; render(); } }, "✕")),
    adminOf.length > 1 && !d.id ? el("label", { class: "fl" }, "Org", el("select", { onchange: (e) => (d.sid = e.target.value) }, adminOf.map((o) => el("option", { value: o.sid, selected: o.sid === d.sid }, o.name)))) : null,
    f("title", "Title", { maxlength: "100", placeholder: "e.g. Mining night" }),
    el("label", { class: "fl" }, "Type", el("select", { onchange: (e) => (d.kind = e.target.value) }, ["Org op", "Org meeting", "Training", "Social", "Other"].map((k) => el("option", { selected: k === d.kind }, k)))),
    evWhenFields(d, f, render),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, d.month_only ? "Members see \"Sometime in\" that month until you edit it and set the date." : d.all_day ? "Same dates for every member." : `In your time (${TZ_NAME}). Members see it in theirs.`),
    d.id ? el("label", { class: "fl" }, "Status", el("select", { onchange: (e) => (d.status = e.target.value) }, Object.entries(STATUS_NAME).map(([k, l]) => el("option", { value: k, selected: k === d.status }, l)))) : null,
    f("rally", "Meet at", { maxlength: "80", placeholder: "e.g. Lorville, Teasa Spaceport" }),
    el("label", { class: "fl" }, "About", el("textarea", { rows: "3", maxlength: "600", oninput: (e) => (d.about = e.target.value) }, d.about || "")),
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start" }, el("button", { class: "primary", onclick: save }, "Save"),
      d.id ? el("button", { class: "danger", onclick: del }, CAL.delSure ? "Sure? Delete" : "Delete") : null));
}

// ---------------------------------------------------------------------------
// Reporting and blocking (calendar, trade board)
// ---------------------------------------------------------------------------
function flagAsk(kind, ref, user, what) {
  document.querySelector(".flag-dlg")?.remove();
  const back = el("div", { class: "welcome-back flag-dlg", role: "dialog", "aria-modal": "true", "aria-labelledby": "flag-t" });
  const close = () => back.remove();
  const reason = el("textarea", { rows: "3", maxlength: "300", placeholder: "What's wrong? e.g. scam, abuse, spam", "aria-label": "What's wrong?" });
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  back.append(el("div", { class: "welcome", style: "max-width:460px" },
    el("h2", { id: "flag-t", style: "margin:0 0 6px" }, "Report"),
    el("div", { class: "faint", style: "margin-bottom:10px" }, `${what}. The Bastion team sees a copy of this one ${kind === "message" ? "message" : kind}, not the rest of any chat.`),
    reason,
    el("div", { class: "row", style: "gap:8px;justify-content:flex-end;margin-top:12px" }, el("button", { class: "ghost", onclick: close }, "Cancel"),
      el("button", { class: "primary", onclick: async () => {
        try { await sc("flag_submit", { p_kind: kind, p_ref: ref, p_user: user, p_reason: reason.value }); toast("Reported. Thanks.", "good"); close(); } catch (x) { toast(String(x), "error"); }
      } }, "Send report"))));
  document.body.append(back);
  reason.focus();
}
async function blockPlayer(id, name, on = true) {
  try { await sc("block_player", { p_user: id, p_on: on }); toast(on ? `Blocked ${name}. You won't see their posts, and neither of you can message the other.` : `Unblocked ${name}`, "good"); TR.list = null; TR.chats = null; render(); }
  catch (x) { toast(String(x), "error"); }
}

// ---------------------------------------------------------------------------
// Trade Board: WTS / WTB posts for everyone or for one org. Each buyer gets a
// private chat with the poster, so pickup spots stay between the two of them.
// Posting and messaging need a verified RSI handle. Chats are deleted 7 days
// after a post closes; posts close by themselves after 7 days.
// ---------------------------------------------------------------------------
const TR = { tab: "all", kind: "", q: "", list: null, mine: null, chats: null, key: "", loading: false, err: "", sel: null, chat: null, msgs: null, draft: "", form: null, poll: 0 };
const TRADE_CATS = ["Commodity", "Weapon", "Armor", "Ship component", "Ship", "Service", "Misc"];
const tradePrice = (p) => p.price == null ? "Make an offer" : `${fmt(p.price)} aUEC${p.unit && p.qty > 1 ? " / " + p.unit : ""}`;
const tradeQty = (p) => p.unit ? `${fmt(p.qty)} ${p.unit}` : p.qty > 1 ? `×${fmt(p.qty)}` : "";

async function trLoad(force) {
  const key = TR.tab + "|" + TR.kind + "|" + TR.q;
  if (TR.loading || (!force && TR.key === key && TR.list)) return;
  TR.loading = true; TR.key = key;
  try {
    if (TR.tab === "mine") TR.list = await sc("trade_mine");
    else if (TR.tab !== "chats") TR.list = await sc("trade_list", { p_scope: TR.tab === "all" ? "all" : TR.tab, p_kind: TR.kind, p_q: TR.q });
    TR.chats = await sc("trade_chats_list");
    TR.err = "";
  } catch (e) { TR.err = String(e); TR.list = TR.list || []; }
  TR.loading = false; render();
}
async function trOpenChat(id) {
  TR.chat = id; TR.msgs = null; TR.draft = ""; render();
  try { TR.msgs = await sc("trade_messages_list", { p_chat: id }); } catch (e) { toast(String(e), "error"); TR.chat = null; }
  render();
  const box = document.querySelector(".tr-msgs"); if (box) box.scrollTop = box.scrollHeight;
}
// While a chat is open, check for new messages every 10 seconds.
setInterval(async () => {
  if (S.page !== "trade" || !TR.chat || document.hidden) return;
  try {
    const m = await sc("trade_messages_list", { p_chat: TR.chat });
    if (JSON.stringify(m.messages) !== JSON.stringify(TR.msgs?.messages)) { TR.msgs = m; render(); const box = document.querySelector(".tr-msgs"); if (box) box.scrollTop = box.scrollHeight; }
  } catch {}
}, 10e3);

// ---------------------------------------------------------------------------
// Social Tools alerts for the overlay. The first check only notes what's there
// (no flood of alerts at start-up); later checks alert about what's new.
// Trade alerts never show the message itself.
// ---------------------------------------------------------------------------
const SW = { primed: false, n: 0, chats: new Map(), incoming: new Set(), online: new Set(), joins: new Map(), evAt: 0, busy: false };
const ovSocial = (alert, title, sub, pill, pillSub) => (["friend_online", "friend_req", "trade_msg", "party_req", "party_yes"].includes(alert) && playSound("friend"), call("overlay_social", { alert, title, sub: sub || "", pill: pill || "", pillSub: pillSub || "" }).catch(() => {}));
async function socialWatch() {
  if (SW.busy || !socialOpen()) return;
  if (document.hidden && !S.state?.session?.live) return;
  SW.busy = true;
  const first = !SW.primed, a = AUTH.status, signed = a?.signed_in && !a.needs_code;
  try {
    // Calendar: every 15 minutes, so moved events and reminders stay right
    // even if you never open the Calendar.
    if (Date.now() - SW.evAt > 15 * 60e3) {
      SW.evAt = Date.now();
      const list = await sc("events_list", { p_from: new Date(Date.now() - 864e5).toISOString(), p_to: new Date(Date.now() + 62 * 864e5).toISOString() }).catch(() => null);
      if (list) { remCheckMoves(list); if (S.page === "calendar" && !CAL.edit) calLoad(true); }
    }
    if (!signed) return;
    const chats = await sc("trade_chats_list").catch(() => null);
    if (chats) {
      TR.chats = chats;
      for (const c of chats) {
        const prev = SW.chats.get(c.id);
        if (!first && c.unread && prev !== c.last_at) {
          const gone = !c.i_sell && c.post_status === "closed" && !c.sold_here;
          ovSocial("trade_msg", gone ? `${c.item} is no longer available` : c.sold_here && !c.i_sell ? `${c.item}: sold to you` : `New message from ${c.with}`,
            `${c.i_sell ? "Your post" : "Their post"}: ${c.item}`, gone ? "Sold to someone else" : `Message: ${c.with}`, c.item);
        }
        SW.chats.set(c.id, c.last_at);
      }
    }
    // Friends every check (about a minute), so "came online" alerts are on
    // time; join requests every third check.
    const third = SW.n++ % 3 === 0;
    {
      const fr = await sc("friends_list").catch(() => null);
      if (fr) {
        for (const r of fr.incoming || []) {
          if (!first && !SW.incoming.has(r.id)) ovSocial("friend_req", `${r.name} wants to be friends`, "Answer on the Friends page", `Friend request: ${r.name}`, "");
          SW.incoming.add(r.id);
        }
        const now = new Set((fr.friends || []).filter((m) => m.online).map((m) => m.id));
        for (const m of fr.friends || []) {
          if (!first && m.online && !SW.online.has(m.id)) ovSocial("friend_online", `${m.name} is ${m.online === "game" ? "in game" : "online"}`, m.online === "game" ? "Playing Star Citizen" : "Bastion is open", `${m.name} online`, "");
        }
        SW.online = now;
        if (typeof LIVE !== "undefined") { LIVE.friends = fr; (LIVE.at = LIVE.at || {}).friends = Date.now(); }
      }
      const mo = third ? await sc("my_orgs").catch(() => null) : null;
      for (const o of mo?.orgs || []) {
        const n = o.pending_joins || 0, was = SW.joins.get(o.sid) ?? n;
        if (!first && n > was) ovSocial("join_req", `${n - was} new join request${n - was === 1 ? "" : "s"}`, `${o.name}: answer on your org's page`, `Join request: ${o.name}`, "");
        SW.joins.set(o.sid, n);
      }
    }
    SW.primed = true;
  } finally { SW.busy = false; updateRail(); }
}

// RSI handle from what was typed or pasted: a profile link, "@handle", or the
// handle with stray spaces or hidden characters from copying.
function rsiClean(raw) {
  let t = String(raw || "").replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "").replace(/\u00A0/g, " ").trim();
  const m = t.match(/robertsspaceindustries\.com\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?citizens\/([^\/?#\s]+)/i);
  if (m) t = decodeURIComponent(m[1]);
  return t.replace(/^@+/, "").replace(/\/+$/, "").trim();
}
function rsiProblem(raw) {
  const h = rsiClean(raw);
  if (!h) return "Type your RSI handle or paste your profile link.";
  if (/\s/.test(h)) return "That looks like a display name (it has spaces). Use the handle from your profile link instead.";
  if (!/^[A-Za-z0-9_-]{3,60}$/.test(h)) return "A handle is 3 to 60 letters, numbers, - or _. Copy it from your profile link.";
  return "";
}

function tradeGate() {
  const a = AUTH.status;
  if (!a?.signed_in || a.waiting) return signInCard();
  if (a.needs_code) return codeCard();
  return null;
}

PAGES.trade = () => {
  const gate = tradeGate();
  if (gate) return el("div", { class: "tr" }, el("h1", {}, "Trade Board"), el("div", { style: "max-width:560px" }, gate));
  if (!TR.list && !TR.loading && !TR.err) trLoad();
  if (!ORGS.data && !ORGS.loading && !ORGS.err) orgsLoad();
  const myOrgs = (ORGS.data?.orgs || []).filter((o) => o.active);
  const chats = TR.chats || [];
  const unread = chats.filter((c) => c.unread).length;
  const tabs = [["all", "Everyone"], ...myOrgs.map((o) => [o.sid, o.name]), ["mine", "My posts"], ["chats", "Chats" + (unread ? ` · ${unread}` : "")]];
  const setTab = (v) => { TR.tab = v; TR.list = null; TR.sel = null; TR.form = null; render(); };
  const verified = !!verifiedHandle() || PROF.data === null;
  if (PROF.data === null && !PROF.loading) profileLoad();
  const newPost = () => { TR.form = { kind: "wts", item: "", category: "Commodity", qty: 1, unit: "SCU", price: "", location: "", note: "", org_sid: "" }; TR.sel = null; TR.chat = null; TR.msgs = null; render(); };

  // ---- column 1: posts, or your chats ----
  const postRow = (p) => {
    const mineChats = p.mine ? chats.filter((c) => c.post_id === p.id && c.i_sell) : [];
    const dot = p.mine ? mineChats.some((c) => c.unread) : chats.some((c) => c.post_id === p.id && !c.i_sell && c.unread);
    return el("button", { class: "tr-post" + (TR.sel?.id === p.id ? " on" : ""), onclick: () => trSelect(p) },
      el("span", { class: "tr-kind " + p.kind }, p.kind.toUpperCase()),
      el("span", { class: "tr-main" }, el("b", {}, p.item, " ", el("span", { class: "faint", style: "font-weight:400" }, tradeQty(p))),
        el("small", { class: "faint" }, p.mine
          ? [p.status === "closed" ? (p.sold_to ? "Sold to " + p.sold_to : "Closed") : "Your post", mineChats.length ? `${mineChats.length} ${mineChats.length === 1 ? "person" : "people"} messaging` : "no messages yet"].join(" · ")
          : [p.location || "Anywhere", p.seller + (p.verified ? " ✓" : ""), p.org_sid ? p.org_sid + " only" : null].filter(Boolean).join(" · "))),
      el("span", { class: "tr-price" }, tradePrice(p), el("small", { class: "faint" }, ago(p.created_at))),
      dot ? el("span", { class: "tr-dot", "aria-label": "Unread messages" }) : el("span"));
  };
  const chatRow = (c) => el("button", { class: "tr-post tr-chatrow" + (TR.chat === c.id ? " on" : ""), onclick: () => { TR.sel = null; TR.form = null; trOpenChat(c.id); } },
    socAvatar(c.with, 30, c),
    el("span", { class: "tr-main" }, el("b", {}, c.with), el("small", { class: "faint" }, (c.i_sell ? "Your post: " : "") + c.item + (c.post_status === "closed" ? (c.sold_here ? " · sold here" : " · closed") : ""))),
    el("span", { class: "tr-last faint" }, c.last || "No messages yet"),
    c.unread ? el("span", { class: "tr-dot", "aria-label": "Unread" }) : el("small", { class: "faint" }, ago(c.last_at)));
  const list = TR.tab === "chats"
    ? (chats.length ? chats.map(chatRow) : [el("div", { class: "faint", style: "padding:16px" }, "No chats yet. Message someone from a post.")])
    : (TR.list?.length ? TR.list.map(postRow) : [el("div", { class: "faint", style: "padding:16px" }, TR.loading ? "Loading…" : TR.tab === "mine" ? "You haven't posted yet." : "No posts here yet. Be the first.")]);

  // ---- column 2: the post (with who's messaging you), or the form ----
  const selPost = TR.sel || (TR.msgs?.post && TR.chat ? TR.msgs.post : null);
  const col2 = TR.form ? trForm(myOrgs) : selPost ? trDetail(selPost) : el("div", { class: "card faint tr-empty" }, "Pick a post to see it", TR.tab === "chats" ? " or a chat to open it." : ".");
  // ---- column 3: the chat ----
  const col3 = TR.chat ? trChat() : el("div", { class: "card faint tr-empty" },
    selPost && !selPost.mine ? "Press \"Message\" to start a private chat with " + selPost.seller + "." : selPost?.mine ? "When someone messages you about this post, the chat opens here." : "Your chat shows here. Only the two of you see it.");

  return el("div", { class: "tr" },
    el("div", { class: "row", style: "gap:12px;flex-wrap:wrap" },
      el("div", { class: "grow" }, el("h1", { style: "margin:0" }, "Trade Board"), el("div", { class: "faint" }, "Posts on the left, the post in the middle, your chat on the right.")),
      el("button", { class: "primary", disabled: !verified, title: verified ? "" : "Verify your RSI handle first", onclick: newPost }, "+ New post")),
    !verified ? el("div", { class: "banner" }, "Verify your RSI handle to post or message. ", el("button", { class: "small", onclick: () => go("profile") }, "Open my profile")) : null,
    TR.err ? el("div", { class: "banner" }, el("span", { class: "tag" }, "Server"), TR.err, " ", el("button", { class: "small", onclick: () => { TR.err = ""; trLoad(true); } }, "Try again")) : null,
    el("div", { class: "row", style: "gap:10px;flex-wrap:wrap;justify-content:flex-start" },
      el("div", { class: "seg", role: "tablist" }, tabs.map(([v, l]) => el("button", { class: TR.tab === v ? "on" : "", role: "tab", "aria-selected": String(TR.tab === v), onclick: () => setTab(v) }, l))),
      TR.tab === "chats" || TR.tab === "mine" ? null : seg([["", "All"], ["wts", "Selling"], ["wtb", "Buying"]], TR.kind, (v) => { TR.kind = v; TR.list = null; render(); }),
      TR.tab === "chats" || TR.tab === "mine" ? null : el("input", { type: "search", placeholder: "Search items or places", value: TR.q, "aria-label": "Search posts", style: "width:240px",
        oninput: (e) => { TR.q = e.target.value; clearTimeout(TR.t); TR.t = setTimeout(() => { TR.list = null; render(); }, 350); } }),
      el("button", { class: "ghost small", onclick: () => trLoad(true) }, "Refresh")),
    el("div", { class: "tr3" },
      el("div", { class: "card tr-list", style: "padding:0" }, list),
      el("div", { class: "tr-col" }, col2),
      el("div", { class: "tr-col" }, col3)),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));line-height:1.5" }, "Never share your password or pay before you see the goods. Posts close after 7 days; chats are deleted 7 days after a post closes. Report anything shady."));
};

// Pick a post. Your own post opens its newest (or unread) chat; someone
// else's opens your chat with them, if you have one.
function trSelect(p) {
  TR.sel = p; TR.form = null;
  const mine = p.mine ? (TR.chats || []).filter((c) => c.post_id === p.id && c.i_sell) : [];
  const want = p.mine ? (mine.find((c) => c.unread) || mine[0])?.id : p.my_chat;
  if (want) trOpenChat(want); else { TR.chat = null; TR.msgs = null; render(); }
}

function trDetail(p) {
  const close = async () => { try { await sc("trade_close", { p_id: p.id }); toast("Post closed", "good"); TR.sel = null; trLoad(true); } catch (x) { toast(String(x), "error"); } };
  const message = async () => { try { const id = await sc("trade_open_chat", { p_post: p.id }); p.my_chat = id; trOpenChat(id); } catch (x) { toast(String(x), "error"); } };
  const buyers = p.mine ? (TR.chats || []).filter((c) => c.post_id === p.id && c.i_sell) : [];
  return el("div", { class: "card tr-detail" },
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start" }, el("span", { class: "tr-kind " + p.kind }, p.kind === "wts" ? "SELLING" : "BUYING"), el("span", { class: "faint" }, p.category), p.org_sid ? el("span", { class: "badge" }, p.org_sid + " only") : null),
    el("div", { class: "ev-title" }, p.item),
    el("div", { class: "adm-kv" }, el("span", { class: "faint" }, "Amount"), el("span", {}, tradeQty(p) || "1")),
    el("div", { class: "adm-kv" }, el("span", { class: "faint" }, "Price"), el("span", {}, tradePrice(p))),
    el("div", { class: "adm-kv" }, el("span", { class: "faint" }, "Where"), el("span", {}, p.location || "Anywhere")),
    el("div", { class: "adm-kv" }, el("span", { class: "faint" }, p.kind === "wts" ? "Seller" : "Buyer"),
      el("span", { class: "row", style: "gap:8px;justify-content:flex-start" }, socAvatar(p.seller, 22, { avatar: p.seller_avatar, color: p.seller_color }), p.mine ? "You" : p.seller, p.verified ? el("span", { class: "pos" }, " ✓ RSI verified") : null, p.seller_org ? el("small", { class: "faint" }, p.seller_org.sid) : null)),
    el("div", { class: "adm-kv" }, el("span", { class: "faint" }, "Posted"), el("span", {}, ago(p.created_at) + " · closes " + new Date(p.expires_at).toLocaleDateString([], { month: "short", day: "numeric" }))),
    p.note ? el("p", { style: "margin:6px 0 0;line-height:1.5" }, p.note) : null,
    p.sold_to ? el("div", { class: "cal-moved info", style: "color:var(--green);background:var(--green-soft)" }, `Sold to ${p.sold_to}. The others were told it's no longer available.`) : null,
    p.mine ? el("div", { class: "tr-buyers" },
      el("div", { class: "row", style: "gap:8px;justify-content:flex-start" }, el("b", {}, "People messaging you"), el("span", { class: "faint" }, buyers.length ? String(buyers.length) : "")),
      buyers.length ? buyers.map((c) => el("button", { class: "tr-buyer" + (TR.chat === c.id ? " on" : ""), onclick: () => trOpenChat(c.id) },
        socAvatar(c.with, 28, c),
        el("span", { class: "tr-main" }, el("b", {}, c.with, c.sold_here ? el("span", { class: "pos" }, " · bought it") : null), el("small", { class: "faint tr-ell" }, c.last || "No messages yet")),
        el("small", { class: "faint" }, ago(c.last_at)), c.unread ? el("span", { class: "tr-dot", "aria-label": "Unread" }) : null))
        : el("div", { class: "faint", style: "font-size:calc(13px * var(--ts, 1))" }, "Nobody yet. Each person who messages you gets their own private chat.")) : null,
    p.mine
      ? el("div", { class: "row", style: "gap:8px;justify-content:flex-start;margin-top:8px" }, p.status === "open" ? el("button", { class: "danger", onclick: close }, "Close post") : el("span", { class: "faint" }, "Closed"))
      : el("div", { class: "row", style: "gap:8px;justify-content:flex-start;margin-top:8px;flex-wrap:wrap" },
        p.status === "open" || p.my_chat ? el("button", { class: "primary", onclick: message }, p.my_chat ? "Open chat" : `Message ${p.kind === "wts" ? "seller" : "buyer"}`) : null,
        el("button", { class: "ghost small", onclick: () => flagAsk("post", p.id, null, `${p.item} from ${p.seller}`) }, "Report"),
        el("button", { class: "ghost small", onclick: () => blockPlayer(p.seller_id, p.seller) }, "Block " + p.seller)));
}

function trChatsList() {
  return null; // T2: chats are listed in the first column (Chats tab).
}

function trChat() {
  const m = TR.msgs;
  if (!m) return el("div", { class: "card faint" }, "Opening chat…");
  const iSell = !!m.post?.mine;
  const siblings = iSell ? (TR.chats || []).filter((c) => c.post_id === m.post.id && c.i_sell) : [];
  const send = async () => {
    const body = TR.draft.trim(); if (!body) return;
    try { await sc("trade_send", { p_chat: TR.chat, p_body: body }); TR.draft = ""; await trOpenChat(TR.chat); } catch (x) { toast(String(x), "error"); }
  };
  const sold = async () => {
    if (!confirm(`Mark ${m.post.item} as sold to ${m.with}? The post closes, and everyone else who messaged you is told it's no longer available.`)) return;
    try { const p = await sc("trade_mark_sold", { p_chat: TR.chat }); toast(`Sold to ${m.with}`, "good"); TR.sel = p; await trLoad(true); await trOpenChat(TR.chat); } catch (x) { toast(String(x), "error"); }
  };
  const input = el("textarea", { rows: "2", maxlength: "500", placeholder: m.blocked ? "You can't message this player" : "e.g. Meet at Port Tressler, hangar 04, 9 PM?", disabled: m.blocked, "aria-label": "Message",
    oninput: (e) => (TR.draft = e.target.value), onkeydown: (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } } }, TR.draft);
  return el("div", { class: "card tr-chat" },
    siblings.length > 1 ? el("div", { class: "tr-tabs", role: "tablist", "aria-label": "People messaging you about this post" }, siblings.map((c) => el("button", { class: "tr-tab" + (c.id === TR.chat ? " on" : ""), role: "tab", "aria-selected": String(c.id === TR.chat), onclick: () => trOpenChat(c.id) },
      socAvatar(c.with, 20, c), c.with.split(/[_\s-]/)[0], c.unread && c.id !== TR.chat ? el("span", { class: "tr-dot" }) : null))) : null,
    el("div", { class: "row", style: "gap:10px" },
      socAvatar(m.with, 32, m),
      el("div", { class: "grow", style: "min-width:0" }, el("b", {}, m.with), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `${iSell ? "About your post" : m.post.kind === "wts" ? "Selling" : "Buying"}: ${m.post.item}${m.post.status === "closed" ? (m.sold_here ? " · sold here" : " · closed") : ""}`)),
      iSell && m.post.status === "open" ? el("button", { class: "primary small", onclick: sold, title: "Close the post and tell the others" }, "Sold to " + m.with.split(/[_\s-]/)[0]) : null,
      el("button", { class: "ghost small", "aria-label": "Close chat", onclick: () => { TR.chat = null; TR.msgs = null; render(); } }, "✕")),
    el("div", { class: "tr-msgs", tabindex: "0", "aria-label": "Messages" }, m.messages.length ? m.messages.map((x) => x.system
      ? el("div", { class: "tr-sys" }, x.body)
      : el("div", { class: "tr-msg" + (x.mine ? " mine" : "") },
        el("div", { class: "tr-bubble" }, x.body),
        el("small", { class: "faint" }, hhmm(x.at), x.mine ? null : el("button", { class: "tr-rep", onclick: () => flagAsk("message", x.id, null, `A message from ${m.with}`) }, "Report"))))
      : el("div", { class: "faint", style: "padding:12px" }, "Say hi and sort out where to meet. Only the two of you see this.")),
    el("div", { class: "tr-send" }, input, el("button", { class: "primary", disabled: m.blocked, onclick: send }, "Send")),
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start" },
      el("button", { class: "ghost small", onclick: () => blockPlayer(m.with_id, m.with, !m.blocked) }, m.blocked ? "Blocked" : "Block " + m.with)));
}

function trForm(myOrgs) {
  const f = TR.form;
  const inp = (k, label, attrs = {}) => el("label", { class: "fl" }, label, el("input", { value: f[k] ?? "", oninput: (e) => (f[k] = e.target.value), ...attrs }));
  const submit = async () => {
    if (!f.item.trim()) { toast("Say what you're trading", "error"); return; }
    const price = String(f.price).replace(/[^0-9]/g, "");
    try {
      const p = await sc("trade_post", { p: { kind: f.kind, item: f.item, category: f.category, qty: Math.max(1, parseInt(f.qty) || 1), unit: f.category === "Commodity" ? f.unit : "", price: price === "" ? null : Number(price), location: f.location, note: f.note, org_sid: f.org_sid || null } });
      toast("Posted", "good"); TR.form = null; TR.tab = "mine"; TR.list = null; TR.sel = p; render();
    } catch (x) { toast(String(x), "error"); }
  };
  return el("div", { class: "card tr-form" },
    el("div", { class: "row" }, el("div", { class: "soc-h grow", style: "margin:0" }, "New post"), el("button", { class: "ghost small", "aria-label": "Close", onclick: () => { TR.form = null; render(); } }, "✕")),
    seg([["wts", "Selling"], ["wtb", "Buying"]], f.kind, (v) => { f.kind = v; render(); }),
    inp("item", "What", { maxlength: "80", placeholder: "e.g. Laranite, FS-9 LMG, escort for a run" }),
    el("label", { class: "fl" }, "Kind", el("select", { onchange: (e) => { f.category = e.target.value; render(); } }, TRADE_CATS.map((c) => el("option", { selected: c === f.category }, c)))),
    el("div", { class: "cal-2" }, inp("qty", "How many", { type: "number", min: "1" }),
      f.category === "Commodity" ? el("label", { class: "fl" }, "Unit", el("select", { onchange: (e) => (f.unit = e.target.value) }, ["SCU", "cSCU"].map((u) => el("option", { selected: u === f.unit }, u)))) : null),
    inp("price", f.category === "Commodity" ? "Price per unit (aUEC, blank = offers)" : "Price (aUEC, blank = offers)", { inputmode: "numeric" }),
    inp("location", "Where", { maxlength: "80", placeholder: "e.g. Port Tressler (exact spot in chat)" }),
    el("label", { class: "fl" }, "Note", el("textarea", { rows: "2", maxlength: "300", oninput: (e) => (f.note = e.target.value) }, f.note)),
    el("label", { class: "fl" }, "Who sees it", el("select", { onchange: (e) => (f.org_sid = e.target.value) },
      el("option", { value: "" }, "Everyone on Bastion"), myOrgs.map((o) => el("option", { value: o.sid, selected: o.sid === f.org_sid }, o.name + " only")))),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Keep exact pickup spots for the chat. Up to 5 posts a day; posts close after 7 days."),
    el("button", { class: "primary", onclick: submit }, "Post"));
}

// ---------------------------------------------------------------------------
// Admin dashboard: Events (Star Citizen dates) and Reports (from players)
// ---------------------------------------------------------------------------
const AEV = { view: "upcoming", list: null, d: null, tz: "America/Los_Angeles", sure: false };
async function aevLoad() { try { AEV.list = await adm("admin_events", { p_view: AEV.view }); } catch (e) { ADM.err = String(e); AEV.list = []; } render(); }
function aevDraft(e) {
  const z = AEV.tz;
  if (!e) { const k = dayKey(new Date()); return { title: "", kind: "In-game event", status: "expected", all_day: true, sd: k, st: "", ed: k, et: "", link: "", note: "", about: "" }; }
  const a = e.all_day ? { date: e.starts_at.slice(0, 10), time: "" } : isoToZoned(e.starts_at, z), b = e.all_day ? { date: e.ends_at.slice(0, 10), time: "" } : isoToZoned(e.ends_at, z);
  return { id: e.id, title: e.title, kind: e.kind, status: e.status, all_day: e.all_day, month_only: !!e.month_only, mon: e.starts_at.slice(0, 7), sd: a.date, st: a.time, ed: b.date, et: b.time, link: e.link, note: e.note, about: e.about, orig: e };
}
function admEvents() {
  if (!AEV.list) { aevLoad(); return el("div", { class: "faint" }, "Loading…"); }
  const d = AEV.d;
  const f = (k, label, attrs = {}) => el("label", { class: "fl" }, label, el("input", { value: d[k] ?? "", oninput: (e) => { d[k] = e.target.value; if (["sd", "st", "ed", "et"].includes(k)) render(); }, ...attrs }));
  const save = async () => {
    if (!d.title.trim()) { toast("Give it a title", "error"); return; }
    if (d.link && !/^https:\/\/(www\.)?(robertsspaceindustries\.com|support\.robertsspaceindustries\.com|starcitizen\.tools|youtube\.com|youtu\.be)(\/|$)/.test(d.link)) { toast("Bastion only opens links to RSI, the wiki or YouTube", "error"); return; }
    try { const r = await adm("admin_event_save", { p: eventPayload(d, AEV.tz) }); AEV.d = aevDraft(r); AEV.list = null; ADM.log = null; CAL.list = null; toast("Saved. Players see it now.", "good"); }
    catch (x) { toast(String(x), "error"); }
  };
  const del = async () => {
    if (!AEV.sure) { AEV.sure = true; render(); setTimeout(() => { AEV.sure = false; render(); }, 4000); return; }
    try { await adm("admin_event_delete", { p_id: d.id }); AEV.d = null; AEV.sure = false; AEV.list = null; ADM.log = null; CAL.list = null; toast("Deleted", "good"); } catch (x) { toast(String(x), "error"); }
  };
  let moved = "", preview = "", narrowing = false;
  if (d) {
    try {
      const p = eventPayload(d, AEV.tz);
      preview = eventWhen({ ...p, all_day: d.all_day });
      narrowing = d.orig?.month_only && !d.month_only && p.starts_at.slice(0, 7) === d.orig.starts_at.slice(0, 7);
      if (narrowing) moved = `Setting the date for ${fmtMonth(d.orig.starts_at)}. This isn't a move: players who asked will be told the new date.`;
      else if (d.orig && p.starts_at !== d.orig.starts_at) moved = `Date changed from ${eventWhen(d.orig)}. Save as Moved so players see the old date, and anyone with a reminder is told.`;
    } catch { preview = "Check the dates"; }
  }
  const zones = [["UTC", "UTC"], ["America/Los_Angeles", "Pacific (RSI posts)"], ["local", `Your time (${TZ_NAME})`]];
  return el("div", { class: "adm-split" },
    el("div", { class: "adm-stack" },
      el("div", { class: "row", style: "gap:10px;justify-content:flex-start" },
        seg([["upcoming", "Upcoming"], ["past", "Past"], ["all", "All"]], AEV.view, (v) => { AEV.view = v; AEV.list = null; render(); }),
        el("span", { class: "grow faint" }, `${AEV.list.length} event${AEV.list.length === 1 ? "" : "s"}`),
        el("button", { class: "primary", onclick: () => { AEV.d = aevDraft(null); render(); } }, "+ New event")),
      el("div", { class: "card", style: "padding:0" }, el("div", { class: "table-wrap" }, el("table", {},
        el("thead", {}, el("tr", {}, ["Event", "Status", "Starts (in your time)", "Updated"].map((h) => el("th", {}, h)))),
        el("tbody", {}, AEV.list.length ? AEV.list.map((e) => el("tr", { class: "adm-row" + (d?.id === e.id ? " on" : ""), tabindex: "0", onclick: () => { AEV.d = aevDraft(e); render(); }, onkeydown: (x) => { if (x.key === "Enter") { AEV.d = aevDraft(e); render(); } } },
          el("td", {}, el("b", {}, e.title), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, e.kind)), el("td", {}, statusChip(e.status)),
          el("td", { style: "font-size:calc(13px * var(--ts, 1))" }, eventWhen(e)), el("td", { class: "faint" }, e.updated_by ? `${ago(e.updated_at)} · ${e.updated_by}` : ago(e.updated_at))))
          : el("tr", {}, el("td", { colspan: "4", class: "faint" }, "No events. Add the next patch, Free Fly or in-game event.")))))),
      el("div", { class: "faint adm-note" }, "Star Citizen events everyone sees, with or without an account. Org events are added by each org's admins, not here. Every change goes in the staff log.")),
    d ? el("div", { class: "card adm-panel cal-edit" },
      el("div", { class: "row" }, el("div", { class: "soc-h grow", style: "margin:0" }, d.id ? "Edit event" : "New event"), el("button", { class: "ghost small", "aria-label": "Close", onclick: () => { AEV.d = null; render(); } }, "✕")),
      f("title", "Title", { maxlength: "100" }),
      el("div", { class: "cal-2" },
        el("label", { class: "fl" }, "Type", el("select", { onchange: (e) => (d.kind = e.target.value) }, ["Patch", "PTU", "Free Fly", "In-game event", "Sale", "Maintenance", "Convention", "Studio news"].map((k) => el("option", { selected: k === d.kind }, k)))),
        el("label", { class: "fl" }, "Typing times in", el("select", { onchange: (e) => { const keep = eventPayload(d, AEV.tz); AEV.tz = e.target.value; if (!d.all_day) { const a = isoToZoned(keep.starts_at, AEV.tz), b = isoToZoned(keep.ends_at, AEV.tz); Object.assign(d, { sd: a.date, st: a.time, ed: b.date, et: b.time }); } render(); } },
          zones.map(([v, l]) => el("option", { value: v, selected: v === AEV.tz }, l))))),
      el("div", { class: "fl" }, "Status", seg(Object.entries(STATUS_NAME), d.status, (v) => { d.status = v; render(); })),
      evWhenFields(d, f, render),
      f("link", "Official link", { placeholder: "https://robertsspaceindustries.com/comm-link/…" }),
      f("note", "Note to players", { maxlength: "300", placeholder: "e.g. Date from the latest Inside Star Citizen" }),
      el("label", { class: "fl" }, "About", el("textarea", { rows: "2", maxlength: "600", oninput: (e) => (d.about = e.target.value) }, d.about || "")),
      moved ? el("div", { class: "cal-moved" + (narrowing ? " info" : "") }, moved, " ", d.status !== "moved" && !narrowing ? el("button", { class: "small", onclick: () => { d.status = "moved"; render(); } }, "Mark as Moved") : null) : null,
      el("div", { class: "tr-prev" }, el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));letter-spacing:.1em" }, "YOU'LL SEE"), el("b", {}, d.title || "Untitled"), " ", statusChip(d.status), el("div", { class: "faint" }, preview + (d.all_day ? "" : ". Everyone sees their own time."))),
      el("div", { class: "row", style: "gap:8px;justify-content:flex-start" }, el("button", { class: "primary", onclick: save }, "Save"),
        d.id ? el("button", { onclick: () => { AEV.d = { ...d, id: undefined, orig: null, title: d.title + " (copy)" }; render(); } }, "Duplicate") : null,
        el("span", { class: "grow" }), d.id ? el("button", { class: "danger", onclick: del }, AEV.sure ? "Sure? Delete" : "Delete") : null))
      : el("div", { class: "card faint" }, "Pick an event to change its dates, or add a new one."));
}

const AFL = { status: "open", list: null, note: {} };
function admFlags() {
  if (!AFL.list) { adm("admin_flags", { p_status: AFL.status }).then((l) => { AFL.list = l; render(); }).catch((e) => { ADM.err = String(e); AFL.list = []; render(); }); return el("div", { class: "faint" }, "Loading…"); }
  const done = async (f, remove) => {
    try { await adm("admin_flag_done", { p_id: f.id, p_remove: remove, p_outcome: AFL.note[f.id] || (remove ? "Removed" : "No action") }); toast(remove ? "Removed and closed" : "Closed", "good"); AFL.list = null; ADM.log = null; ADM.ov = null; render(); }
    catch (x) { toast(String(x), "error"); }
  };
  const kindName = { post: "Trade post", message: "Chat message", event: "Org event", player: "Player" };
  return el("div", { class: "adm-stack" },
    seg([["open", "Open"], ["done", "Closed"], ["all", "All"]], AFL.status, (v) => { AFL.status = v; AFL.list = null; render(); }),
    AFL.list.length ? AFL.list.map((f) => el("div", { class: "card adm-flag" },
      el("div", { class: "row", style: "gap:8px;justify-content:flex-start;flex-wrap:wrap" }, el("span", { class: "badge" }, kindName[f.kind] || f.kind), el("b", {}, f.target || "?"),
        el("span", { class: "faint" }, `${f.target_reports} report${f.target_reports === 1 ? "" : "s"} about them · reported by ${f.reporter || "?"} · ${ago(f.created_at)}`),
        f.target_suspended ? el("span", { class: "badge red" }, "Suspended") : null),
      el("div", { class: "adm-details", style: "margin-top:8px" }, f.snapshot || "(nothing to show)"),
      el("div", { style: "margin-top:6px" }, el("span", { class: "faint" }, "Why: "), f.reason),
      f.status === "open" ? el("div", { class: "row", style: "gap:8px;justify-content:flex-start;margin-top:10px;flex-wrap:wrap" },
        el("input", { type: "text", maxlength: "300", placeholder: "Note (kept in the staff log)", value: AFL.note[f.id] || "", oninput: (e) => (AFL.note[f.id] = e.target.value), style: "flex:1;min-width:200px" }),
        f.still_there ? el("button", { class: "danger", onclick: () => done(f, true) }, "Remove it") : null,
        el("button", { onclick: () => done(f, false) }, "Close, no action"),
        f.target_id ? el("button", { class: "ghost", onclick: () => { ADM.tab = "accounts"; admOpenAccount(f.target_id); } }, "Open account") : null)
        : el("div", { class: "faint", style: "margin-top:6px" }, "Closed" + (f.outcome ? ": " + f.outcome : ""))))
      : el("div", { class: "card faint" }, AFL.status === "open" ? "No open reports." : "Nothing here."),
    el("div", { class: "faint adm-note" }, "Staff see a copy of the one post, message or event that was reported, never the rest of a private chat. To suspend someone, open their account."));
}

// Shared bits for the social tabs.
const socTile = (label, value, sub, live) => el("div", { class: "card adm-tile" }, el("div", { class: "adm-k" }, label, live ? null : el("span", { class: "soc-prev" }, "preview")), el("div", { class: "adm-v" }, value), el("div", { class: "adm-s" }, sub));
const socMainOrg = () => (ORGS.data?.orgs || []).find((o) => o.active && o.main) || (ORGS.data?.orgs || []).find((o) => o.active) || null;

// ---------------------------------------------------------------------------
// Social Tools, live: Home, Crew, member profiles, Fleet, Stats, Friends and
// the Org directory, from Bastion's server. Everything a player shares is off
// until they turn it on in Social Tools › Sharing settings.
// ---------------------------------------------------------------------------
const LIVE = { org: (() => { try { return localStorage.getItem("bastion.liveOrg") || ""; } catch { return ""; } })(), crew: null, crewKey: "", fleet: null, stats: null, friends: null, dir: null, dirQ: "", dirSel: "", listing: null, share: null, prof: null, profId: "", loading: {}, err: "", fhandle: "" };
const liveOrgs = () => (ORGS.data?.orgs || []).filter((o) => o.active);
function liveOrg() { const os = liveOrgs(); return os.find((o) => o.sid === LIVE.org) || os.find((o) => o.main) || os[0] || null; }
// How long a live list stays fresh before it's asked for again (while its
// page is open). Who's online changes by the minute; fleets and stats slowly.
const LIVE_TTL = { crew: 45e3, friends: 45e3, prof: 60e3, fleet: 5 * 60e3, stats: 5 * 60e3, dir: 5 * 60e3 };
async function liveLoad(key, fn, force) {
  LIVE.at = LIVE.at || {};
  const stale = LIVE_TTL[key] && Date.now() - (LIVE.at[key] || 0) > LIVE_TTL[key];
  if (LIVE.loading[key] || (!force && LIVE[key] !== null && !stale)) return;
  LIVE.loading[key] = true;
  try { LIVE[key] = await fn(); LIVE.err = ""; } catch (e) { LIVE.err = String(e); if (LIVE[key] === null) LIVE[key] = undefined; }
  LIVE.at[key] = Date.now();
  LIVE.loading[key] = false; render();
}
// Open social pages redraw now and then, which asks again for lists gone stale.
setInterval(() => { if (!document.hidden && ["home", "crew", "friends", "fleet", "stats", "member"].includes(S.page)) refresh([S.page]); }, 20e3);
const liveReset = () => Object.assign(LIVE, { crew: null, fleet: null, stats: null, listing: null });

// The gate for every live tab: signed in, two-step done, in an org that's live in Bastion.
function liveGate(needOrg = true) {
  const a = AUTH.status;
  if (!a?.signed_in || a.waiting) return el("div", { style: "max-width:560px" }, signInCard());
  if (a.needs_code) return el("div", { style: "max-width:560px" }, codeCard());
  if (!ORGS.data && !ORGS.loading && !ORGS.err) orgsLoad();
  if (!needOrg) return null;
  if (!ORGS.data) return el("div", { class: "faint" }, ORGS.err || "Loading your orgs…");
  if (!liveOrg()) return el("div", { class: "card", style: "max-width:600px" }, el("div", { class: "soc-h" }, "No org yet"),
    el("p", { style: "margin:0 0 10px;line-height:1.5" }, "Crew, Fleet and Stats are for orgs that are live in Bastion. Check your orgs on your profile, then ask to set yours up (or ask its admins to let you in)."),
    el("button", { class: "primary", onclick: () => go("profile") }, "Open my profile"));
  return null;
}
function orgPicker() {
  const os = liveOrgs();
  if (os.length < 2) return null;
  return seg(os.map((o) => [o.sid, o.name]), liveOrg()?.sid, (v) => { LIVE.org = v; try { localStorage.setItem("bastion.liveOrg", v); } catch {} liveReset(); render(); });
}
const statusOf = (m) => m.online === "game" ? "game" : m.online === "app" ? "app" : "off";
// Someone who isn't online: not sharing at all, or offline since some time.
// (shares_status comes from the 0020 server update; without it, no last-seen
// time may mean either.)
const offText = (m) => m.shares_status === false ? "Not sharing status" : m.seen_at ? "Last seen " + ago(m.seen_at) : m.shares_status ? "Offline" : "Doesn't share status";
// The same with "Offline" in front of a last-seen time, as separate parts.
const offParts = (m) => (m.shares_status !== false && m.seen_at ? [el("span", {}, "Offline"), " · ", el("span", {}, "Last seen " + ago(m.seen_at))] : [el("span", {}, offText(m))]);
const STATUS_TXT = { game: ["In game", "var(--green)"], app: ["Bastion open", "var(--blue)"], off: ["Offline", "var(--faint)"] };
const shareNudge = (what, key) => LIVE.share && !LIVE.share[key]
  ? el("div", { class: "banner" }, `You're not sharing ${what} yet, so you're not in this list. `, el("button", { class: "small", onclick: () => go("socialsettings") }, "Sharing settings")) : null;

// ---------- Home ----------
PAGES.home = () => {
  const gate = liveGate(); if (gate) return el("div", { class: "soc-page" }, el("h1", {}, "Home"), gate);
  const org = liveOrg();
  liveLoad("crew", () => sc("org_crew", { p_sid: org.sid }));
  if (!CAL.list && !CAL.loading) calLoad();
  const crew = LIVE.crew || [], inGame = crew.filter((m) => statusOf(m) === "game"), open = crew.filter((m) => statusOf(m) === "app");
  const now = new Date().toISOString(), week = new Date(Date.now() + 7 * 864e5).toISOString();
  const orgEvents = (CAL.list || []).filter((e) => e.scope === "org" && e.sid === org.sid && e.ends_at >= now && e.starts_at <= week && e.status !== "cancelled");
  const scEvents = (CAL.list || []).filter((e) => e.scope === "sc" && e.ends_at >= now && e.status !== "cancelled").slice(0, 3);
  const next = orgEvents[0];
  return el("div", { class: "soc-page" }, orgPicker(),
    el("div", { class: "row", style: "gap:12px;flex-wrap:wrap" },
      el("div", { class: "grow" }, el("h1", { style: "margin:0" }, org.name), el("div", { class: "faint" }, `${fmt(org.members)} member${org.members === 1 ? "" : "s"} in Bastion · ${org.sid}${org.role === "admin" ? " · you're an admin" : ""}`)),
      el("button", { onclick: () => { go("trade"); TR.form = { kind: "wts", item: "", category: "Commodity", qty: 1, unit: "SCU", price: "", location: "", note: "", org_sid: org.sid }; render(); } }, "Post a listing"),
      org.role === "admin" ? el("button", { class: "primary", onclick: () => { go("calendar"); CAL.edit = calBlank(org.sid); render(); } }, "+ New event") : null),
    el("div", { class: "adm-tiles" },
      socTile("In game now", String(inGame.length), `${open.length} more have Bastion open`, true),
      socTile("Next org event", next ? next.title : "None", next ? eventWhen(next) + ` · ${next.going || 0} going` : "Org admins add them on the Calendar", true),
      socTile("Org events this week", String(orgEvents.length), "from your org's calendar", true),
      socTile("Members sharing status", `${crew.filter((m) => m.seen_at).length} of ${crew.length}`, "turn yours on in Sharing settings", true)),
    el("div", { class: "adm-two" },
      el("div", { class: "card" }, el("div", { class: "row" }, el("div", { class: "soc-h grow" }, "Who's on"), el("button", { class: "ghost small", onclick: () => go("crew") }, "Open Crew")),
        [...inGame, ...open].length ? [...inGame, ...open].slice(0, 8).map((m) => el("button", { class: "soc-who", onclick: () => openMember(m.id) }, socAvatar(m.name, 30, m),
          el("span", { class: "grow" }, el("b", {}, el("span", smA(m.me ? "handle" : "member"), m.name), m.me ? el("span", { class: "faint", style: "font-weight:400" }, " (you)") : null),
            el("small", { class: "faint", ...(m.me && statusOf(m) === "game" ? smA("location") : {}) }, statusOf(m) === "game" ? [m.place || "In game", m.ship].filter(Boolean).join(" · ") : "Bastion open, not in game")),
          el("small", { class: "faint" }, m.activity || ""))) : el("div", { class: "faint" }, LIVE.crew ? "Nobody who shares their status is on right now." : "Loading…")),
      el("div", { class: "adm-stack" },
        el("div", { class: "card" }, el("div", { class: "row" }, el("div", { class: "soc-h grow" }, "This week"), el("button", { class: "ghost small", onclick: () => go("calendar") }, "Calendar")),
          orgEvents.length ? orgEvents.map((e) => el("button", { class: "cal-up", onclick: () => { CAL.sel = e.id; go("calendar"); } }, el("i", { style: `background:${evColor(e)}` }),
            el("span", { class: "grow" }, el("b", {}, e.title), el("small", { class: "faint" }, eventWhen(e) + ` · ${e.going || 0} going`)), e.mine === "going" ? el("span", { class: "badge green" }, "You're in") : null))
            : el("div", { class: "faint" }, "No org events this week.")),
        el("div", { class: "card" }, el("div", { class: "soc-h" }, "Star Citizen"),
          scEvents.length ? scEvents.map((e) => el("button", { class: "cal-up", onclick: () => { CAL.sel = e.id; go("calendar"); } }, el("i", { style: "background:var(--blue)" }),
            el("span", { class: "grow" }, el("b", {}, e.title), el("small", { class: "faint" }, (e.starts_at <= now && !e.month_only ? "On now · " : "") + eventWhen(e))), e.status !== "confirmed" ? statusChip(e.status) : null))
            : el("div", { class: "faint" }, "Nothing announced.")))));
};

// ---------- Crew ----------
const CREW_VIEW = (() => { try { return JSON.parse(localStorage.getItem("bastion.crewView") || "{}"); } catch { return {}; } })();
const crewView = () => ({ as: "cards", group: "status", offline: true, ships: true, ...CREW_VIEW });
const crewSet = (k, v) => { CREW_VIEW[k] = v; try { localStorage.setItem("bastion.crewView", JSON.stringify(CREW_VIEW)); } catch {} render(); };
const crewQ = { q: "", t: 0, custom: false };
PAGES.crew = () => {
  const gate = liveGate(); if (gate) return el("div", { class: "soc-page" }, el("h1", {}, "Crew"), gate);
  const org = liveOrg(), v = crewView(), q = crewQ.q.toLowerCase();
  liveLoad("crew", () => sc("org_crew", { p_sid: org.sid }));
  const all = (LIVE.crew || []).filter((m) => v.offline || statusOf(m) !== "off").filter((m) => !q || (m.name + " " + (m.place || "") + " " + (m.ship || "") + " " + (m.rank || "")).toLowerCase().includes(q));
  const roleName = (m) => m.role === "admin" ? "Org admins" : m.rank || "Members";
  const groups = v.group === "role" ? [...new Set(all.map(roleName))].map((r) => [r, all.filter((m) => roleName(m) === r)])
    : [["In game", all.filter((m) => statusOf(m) === "game")], ["Bastion open", all.filter((m) => statusOf(m) === "app")], ["Offline", all.filter((m) => statusOf(m) === "off")]];
  const line = (m) => statusOf(m) === "game" ? ([m.place, v.ships ? m.ship : null].filter(Boolean).join(" · ") || "In game") : statusOf(m) === "app" ? "Not in game" : offText(m);
  const card = (m) => el("button", { class: "crew-card", onclick: () => openMember(m.id) },
    el("span", { class: "soc-avwrap" }, socAvatar(m.name, 40, m), el("i", { class: "soc-dot", style: `background:${STATUS_TXT[statusOf(m)][1]}` })),
    el("span", { class: "grow", style: "min-width:0" }, el("b", {}, el("span", smA(m.me ? "handle" : "member"), m.name), m.me ? el("span", { class: "faint", style: "font-weight:400" }, " (you)") : null),
      el("small", { class: "faint" }, [m.role === "admin" ? "Org admin" : null, m.rank].filter(Boolean).join(" · ") || "Member"), el("small", {}, line(m)), m.activity ? el("small", { class: "faint" }, m.activity) : null,
        null));
  const row = (m) => el("tr", { class: "adm-row", tabindex: "0", onclick: () => openMember(m.id), onkeydown: (e) => { if (e.key === "Enter") openMember(m.id); } },
    el("td", {}, el("span", { class: "row", style: "gap:8px;justify-content:flex-start" }, socAvatar(m.name, 24, m), el("b", smA(m.me ? "handle" : "member"), m.name))), el("td", {}, m.rank || (m.role === "admin" ? "Org admin" : "Member")), el("td", {}, line(m)), el("td", { class: "faint" }, m.activity || ""));
  return el("div", { class: "soc-page" }, orgPicker(),
    el("div", { class: "row", style: "gap:10px;flex-wrap:wrap" },
      el("div", { class: "grow" }, el("h1", { style: "margin:0" }, "Crew"), el("div", { class: "faint" }, `${(LIVE.crew || []).length} members in Bastion · only what each person chooses to share`)),
      el("input", { type: "search", placeholder: "Search members, places, ships", value: crewQ.q, "aria-label": "Search members", style: "width:260px",
        oninput: (e) => { crewQ.q = e.target.value; clearTimeout(crewQ.t); crewQ.t = setTimeout(render, 250); } }),
      el("button", { class: "ghost small", onclick: () => { LIVE.crew = null; render(); } }, "Refresh"),
      el("button", { "aria-expanded": String(crewQ.custom), onclick: () => { crewQ.custom = !crewQ.custom; render(); } }, "Customize")),
    shareNudge("your status", "presence"),
    crewQ.custom ? el("div", { class: "card row", style: "gap:18px;flex-wrap:wrap;justify-content:flex-start" },
      el("span", { class: "row", style: "gap:8px" }, el("span", { class: "faint" }, "Show as"), seg([["cards", "Cards"], ["list", "List"]], v.as, (x) => crewSet("as", x))),
      el("span", { class: "row", style: "gap:8px" }, el("span", { class: "faint" }, "Group by"), seg([["status", "Status"], ["role", "Rank"]], v.group, (x) => crewSet("group", x))),
      el("label", { class: "row", style: "gap:6px" }, el("input", { type: "checkbox", checked: v.offline, onchange: (e) => crewSet("offline", e.target.checked) }), "Show offline members"),
      el("label", { class: "row", style: "gap:6px" }, el("input", { type: "checkbox", checked: v.ships, onchange: (e) => crewSet("ships", e.target.checked) }), "Show what they're flying"),
      el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Remembered on this PC.")) : null,
    !LIVE.crew ? el("div", { class: "faint" }, LIVE.err || "Loading…") : null,
    groups.filter(([, ms]) => ms.length).map(([g, ms]) => el("section", {}, el("div", { class: "soc-h" }, `${g} · ${ms.length}`),
      v.as === "cards" ? el("div", { class: "crew-grid" }, ms.map(card))
        : el("div", { class: "card", style: "padding:0" }, el("table", {}, el("thead", {}, el("tr", {}, ["Name", "Rank", "Where", "Doing"].map((h) => el("th", {}, h)))), el("tbody", {}, ms.map(row)))))),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Place and ship come from each member's own Game.log or telemetry, about once a minute, and only while they share it."));
};

// Send a friend request and say what happened: the server's answer, then the
// friends list read back, so a pending request shows under Waiting for them.
async function sendFriend(handle) {
  if (LIVE.fsending || !handle) return false;
  LIVE.fsending = true; LIVE.fmsg = null; render();
  const before = LIVE.friends || { friends: [], outgoing: [] };
  try {
    await sc("friend_request", { p_handle: handle });
    const d = await sc("friends_list");
    LIVE.friends = d; LIVE.at = LIVE.at || {}; LIVE.at.friends = Date.now();
    const nowFriends = (d.friends || []).length > (before.friends || []).length;
    LIVE.fmsgAt = Date.now();
    LIVE.fmsg = ["good", nowFriends ? `You and ${handle} are friends now: they had already asked you.`
      : `Request sent to ${handle}. It shows under Waiting for them until they answer.`];
    toast(LIVE.fmsg[1], "good");
    return true;
  } catch (x) {
    LIVE.fmsgAt = Date.now();
    LIVE.fmsg = ["bad", String(x).replace(/^Error:\s*/, "")];
    toast(LIVE.fmsg[1], "error");
    return false;
  } finally { LIVE.fsending = false; render(); }
}

// ---------- Member profile ----------
function openMember(id) { LIVE.profId = id; LIVE.prof = null; go("member"); }
PAGES.member = () => {
  const gate = liveGate(false); if (gate) return el("div", { class: "soc-page" }, gate);
  if (!LIVE.profId) return el("div", { class: "faint" }, "Pick someone in Crew or Friends.");
  if (!LIVE.prof && !LIVE.loading.prof) liveLoad("prof", () => sc("member_profile", { p_user: LIVE.profId }), true);
  const m = LIVE.prof;
  const back = el("button", { class: "ghost small", style: "align-self:flex-start", onclick: () => go(S.prevPage && S.prevPage !== "member" ? S.prevPage : "crew") }, "‹ Back");
  if (!m) return el("div", { class: "soc-page" }, back, el("div", { class: "faint" }, LIVE.err || "Loading…"));
  const st = statusOf(m), s = m.stats || null;
  liveLoad("friends", () => sc("friends_list"));
  const fl = LIVE.friends || { incoming: [], outgoing: [] };
  const pending = (fl.outgoing || []).some((r) => r.id === m.id), asked = (fl.incoming || []).some((r) => r.id === m.id);
  const addFriend = async () => { if (await sendFriend(m.name)) { LIVE.prof = null; render(); } };
  const accept = async () => { try { await sc("friend_answer", { p_user: m.id, p_accept: true }); toast(`You and ${m.name} are friends now`, "good"); LIVE.friends = null; LIVE.prof = null; render(); } catch (x) { toast(String(x), "error"); } };
  return el("div", { class: "soc-page" }, back,
    el("div", { class: "card row", style: "gap:16px;justify-content:flex-start;flex-wrap:wrap" }, socAvatar(m.name, 64, m),
      el("div", { class: "grow" }, el("div", { class: "row", style: "gap:8px;justify-content:flex-start;flex-wrap:wrap" }, el("h1", { style: "margin:0" }, m.name),
          m.verified ? el("span", { class: "badge green" }, "RSI handle verified") : null, m.friend ? el("span", { class: "badge blue" }, "Friend") : null),
        el("div", { class: "faint" }, [(m.orgs || []).map((o) => o.name + (o.rank ? ` (${o.rank})` : "")).join(", "), m.joined ? "on Bastion since " + new Date(m.joined).toLocaleDateString([], { month: "long", year: "numeric" }) : null].filter(Boolean).join(" · ")),
        el("div", { style: `color:${STATUS_TXT[st][1]}` }, "● " + (st === "game" ? `In game${m.activity ? " · " + m.activity : ""}${m.place ? " at " + m.place : ""}${m.ship ? " in a " + m.ship : ""}` : st === "app" ? "Bastion open" : offText(m))),
        m.bio ? el("p", { style: "margin:6px 0 0" }, m.bio) : null),
      m.me ? el("button", { onclick: () => go("profile") }, "Edit my profile") : el("div", { class: "row", style: "gap:8px;flex-wrap:wrap" },
        m.friend ? null : asked ? el("button", { class: "primary", onclick: accept }, "Accept friend request")
          : pending ? el("button", { disabled: true, title: "Waiting for them to answer. You can take it back on the Friends page" }, "✓ Request sent")
          : el("button", { class: "primary", disabled: !!LIVE.fsending, onclick: addFriend }, LIVE.fsending ? "Sending…" : "Add friend"),
        el("button", { class: "ghost small", onclick: () => flagAsk("player", null, m.id, m.name) }, "Report"),
        el("button", { class: "ghost small", onclick: () => blockPlayer(m.id, m.name) }, "Block"))),
    el("div", { class: "adm-tiles" },
      socTile("Org events going", m.events == null ? "—" : String(m.events), "events they said Going to", true),
      socTile("Missions this week", s ? fmt(s.missions || 0) : "—", s ? "contracts completed" : "not shared", true),
      socTile("Kills / deaths", s ? `${s.kills || 0} / ${s.deaths || 0}` : "—", s ? "this week" : "not shared", true),
      socTile("Hours this week", s ? (Number(s.hours) || 0).toFixed(1) : "—", s ? "played" : "not shared", true)),
    el("div", { class: "adm-two" },
      el("div", { class: "card" }, el("div", { class: "soc-h" }, `Ships${m.ships ? " · " + m.ships.length : ""}`), m.ships?.length ? m.ships.map((n) => el("div", { class: "adm-kv" }, el("span", {}, n), el("span", { class: "faint" }, SHIP_ROLE(n)))) : el("div", { class: "faint" }, "Not shared")),
      el("div", { class: "card" }, el("div", { class: "soc-h" }, "On the trade board"), m.posts?.length ? m.posts.map((l) => el("div", { class: "adm-kv" }, el("span", {}, el("span", { class: "tr-kind " + l.kind }, l.kind.toUpperCase()), " ", l.item), el("span", { class: "faint" }, l.price == null ? "Offers" : fmt(l.price)))) : el("div", { class: "faint" }, "Nothing posted"))));
};

// ---------- Fleet ----------
const SHIP_ROLE = (n) => /MOLE|Prospector|Golem|Arrastra/i.test(n) ? "Mining" : /Vulture|Reclaimer|Salvation/i.test(n) ? "Salvage" : /Hercules|Caterpillar|RAFT|Hull|Freelancer|C1|Hauler|Raptor/i.test(n) ? "Cargo" : /Red|Apollo|Cutlass Red|Pisces Rescue/i.test(n) ? "Medical" : /Carrack|Andromeda|Constellation|Corsair/i.test(n) ? "Multi-role" : /350r|M50|Razor/i.test(n) ? "Racing" : /Valkyrie|Redeemer/i.test(n) ? "Dropship" : "Combat";
const fleetQ = { q: "", t: 0 };
PAGES.fleet = () => {
  const gate = liveGate(); if (gate) return el("div", { class: "soc-page" }, el("h1", {}, "Org fleet"), gate);
  const org = liveOrg(), q = fleetQ.q.toLowerCase();
  liveLoad("fleet", () => sc("org_fleet", { p_sid: org.sid }));
  const f = LIVE.fleet || { owners: [], members: 0, sharing: 0 };
  const by = new Map();
  for (const o of f.owners) for (const s of o.ships || []) { const r = by.get(s) || { name: s, role: SHIP_ROLE(s), owners: [], out: 0 }; r.owners.push(o.name); if (o.flying === s) r.out++; by.set(s, r); }
  const rows = [...by.values()].filter((r) => !q || (r.name + " " + r.role).toLowerCase().includes(q)).sort((a, b) => b.owners.length - a.owners.length || a.name.localeCompare(b.name));
  const total = [...by.values()].reduce((t, r) => t + r.owners.length, 0), roles = new Set([...by.values()].map((r) => r.role));
  const missing = ["Mining", "Salvage", "Cargo", "Medical", "Combat"].filter((r) => !roles.has(r));
  return el("div", { class: "soc-page" }, orgPicker(),
    el("div", { class: "row", style: "gap:10px;flex-wrap:wrap" }, el("div", { class: "grow" }, el("h1", { style: "margin:0" }, "Org fleet"), el("div", { class: "faint" }, `Ships members share from their Hangar · ${f.sharing} of ${f.members} sharing`)),
      el("input", { type: "search", placeholder: "Find a ship or role", value: fleetQ.q, "aria-label": "Find a ship", style: "width:240px", oninput: (e) => { fleetQ.q = e.target.value; clearTimeout(fleetQ.t); fleetQ.t = setTimeout(render, 250); } }),
      el("button", { class: "ghost small", onclick: () => { LIVE.fleet = null; render(); } }, "Refresh")),
    shareNudge("your ships", "fleet"),
    el("div", { class: "adm-tiles" }, socTile("Ships", String(total), `${by.size} different models`, true), socTile("Out right now", String(rows.reduce((t, r) => t + r.out, 0)), "being flown by members", true),
      socTile("Roles covered", String(roles.size), [...roles].slice(0, 3).join(", ") || "none yet", true), socTile("Gaps", missing[0] || "None", missing.length ? "no " + missing.join(", ").toLowerCase() + " ships shared" : "every main role covered", true)),
    el("div", { class: "card", style: "padding:0" }, el("div", { class: "table-wrap" }, el("table", {},
      el("thead", {}, el("tr", {}, ["Ship", "Role", "Count", "Owned by", "Now"].map((h) => el("th", {}, h)))),
      el("tbody", {}, rows.length ? rows.map((r) => el("tr", {}, el("td", {}, el("b", {}, r.name)), el("td", {}, r.role), el("td", { class: "num" }, String(r.owners.length)),
        el("td", {}, r.owners.slice(0, 3).join(", ") + (r.owners.length > 3 ? ` +${r.owners.length - 3}` : "")), el("td", { class: r.out ? "pos" : "faint" }, r.out ? `${r.out} out` : "Stored")))
        : el("tr", {}, el("td", { colspan: "5", class: "faint" }, LIVE.fleet ? "Nobody shares their ships yet." : "Loading…")))))),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Each list comes from that member's own Hangar page. Nothing here changes anything in game."));
};

// ---------- Stats ----------
PAGES.stats = () => {
  const gate = liveGate(); if (gate) return el("div", { class: "soc-page" }, el("h1", {}, "Org stats"), gate);
  const org = liveOrg(), metric = ["missions", "kills", "hours"].includes(LIVE.metric) ? LIVE.metric : "missions";
  liveLoad("stats", () => sc("org_stats", { p_sid: org.sid }));
  const d = LIVE.stats || { rows: [], members: 0 }, rows = d.rows;
  const sum = (k) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
  // No aUEC here: earnings come from the game's telemetry, which CIG's
  // Developer Terms keep on each player's PC (and never pooled across players).
  const sorted = [...rows].sort((a, b) => (Number(b[metric]) || 0) - (Number(a[metric]) || 0));
  const val = (r) => metric === "hours" ? (Number(r.hours) || 0).toFixed(1) + " h" : fmt(r[metric] || 0);
  const toggle = (key, label) => el("label", { class: "row", style: "gap:8px;justify-content:flex-start;padding:6px 0" },
    el("input", { type: "checkbox", checked: !!LIVE.share?.[key], disabled: !LIVE.share, onchange: (e) => shareSet({ [key]: e.target.checked }) }), label);
  return el("div", { class: "soc-page" }, orgPicker(),
    el("div", { class: "row" }, el("div", { class: "grow" }, el("h1", { style: "margin:0" }, "Org stats"), el("div", { class: "faint" }, `Last 7 days · ${rows.length} of ${d.members} members share stats`)),
      el("button", { class: "ghost small", onclick: () => { LIVE.stats = null; render(); } }, "Refresh")),
    el("div", { class: "adm-tiles" },
      socTile("Missions", fmt(sum("missions")), "completed", true),
      socTile("Kills", fmt(sum("kills")), "this week", true), socTile("Deaths", fmt(sum("deaths")), "this week", true),
      socTile("Hours played", sum("hours").toFixed(0), "across the org", true)),
    el("div", { class: "adm-two" },
      el("div", { class: "card" }, el("div", { class: "row" }, el("div", { class: "soc-h grow" }, "Leaderboard"), seg([["missions", "Missions"], ["kills", "Kills"], ["hours", "Hours"]], metric, (v) => { LIVE.metric = v; render(); })),
        sorted.length ? sorted.map((r, i) => el("button", { class: "soc-who", onclick: () => openMember(r.id) }, el("b", { class: "mono", style: "width:24px" }, String(i + 1)), socAvatar(r.name, 26, r),
          el("span", { class: "grow" }, el("span", smA(r.me ? "handle" : "member"), r.name), r.me ? el("span", { class: "faint" }, " (you)") : null), el("b", { class: "mono" }, val(r))))
          : el("div", { class: "faint" }, LIVE.stats ? "Nobody shares stats yet." : "Loading…")),
      el("div", { class: "card" }, el("div", { class: "soc-h" }, "Your sharing"),
        toggle("stats", "Count me in org stats and leaderboards"),
        el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:6px" }, "Missions, kills and hours come from Game.log, sent every 30 minutes while you share. Nothing about your aUEC is shared: it comes from the game's telemetry, which stays on your PC."))));
};

// ---------- Party requests ----------
// "Want to party up?" between friends. Bastion passes the question and the
// answer; the party itself is made in game. Requests last 10 minutes.
const PARTY = { data: null, at: 0, seenIn: new Set(), seenYes: new Set(), seenMsg: new Set(), primed: false, busy: false, v2: true, asking: null, askNote: "", draft: {}, open: new Set() };
// Quick questions for a party request (tap one, or type your own).
const PARTY_QUICK = ["Bounties?", "Mining?", "Cargo run?", "Salvage?", "Combat missions?", "Just hang out?"];
const partyOpen = () => PARTY.data || { incoming: [], outgoing: [] };
// The latest request I sent to this friend (in the last 10 minutes), if any.
const partySent = (id) => partyOpen().outgoing.find((r) => r.to?.id === id);
async function partyLoad(alerts = true) {
  if (PARTY.busy) return PARTY.data;
  PARTY.busy = true;
  try {
    // Newer servers keep the chat (0019); fall back if it isn't there yet.
    let d;
    if (PARTY.v2) { try { d = await sc("party_list_v2"); } catch (x) { if (/party_list_v2|function|schema cache/i.test(String(x))) PARTY.v2 = false; else throw x; } }
    if (!d) d = await sc("party_list");
    PARTY.data = d; PARTY.at = Date.now();
    const quiet = !alerts || !PARTY.primed;
    // New lines from the other person in a chat.
    for (const r of [...(d.incoming || []), ...(d.outgoing || [])]) for (const m of r.chat || []) {
      if (!PARTY.seenMsg.has(m.id) && !m.mine && !quiet && !DOCK) {
        const who = (r.from || r.to)?.name || "A friend";
        toast(`${who}: ${m.text}`, "good");
        ovSocial("party_req", who, m.text, `Party chat: ${who}`, "");
      }
      PARTY.seenMsg.add(m.id);
    }
    for (const r of d.incoming || []) {
      if (r.open === false) { PARTY.seenIn.add(r.id); continue; }
      if (!PARTY.seenIn.has(r.id) && !quiet) {
        const who = r.from?.name || "A friend";
        if (!DOCK) {
          toast(`${who} wants to party up${r.note ? ": " + r.note : ""}`, "good");
          ovSocial("party_req", `${who} wants to party up`, r.note || "Answer in Bastion or the ring dock", `Party request: ${who}`, "");
        }
      }
      PARTY.seenIn.add(r.id);
    }
    for (const r of d.outgoing || []) {
      if (r.answer && !PARTY.seenYes.has(r.id) && !quiet && !DOCK) {
        const who = r.to?.name || "Your friend";
        if (r.answer === "yes") {
          toast(`${who} is up for it. Invite ${who} in game`, "good");
          ovSocial("party_yes", `${who} is up for a party`, `Invite ${who} in game`, `Party: ${who} said yes`, "");
        } else toast(`${who} can't party up right now`);
      }
      if (r.answer) PARTY.seenYes.add(r.id);
    }
    PARTY.primed = true;
    return d;
  } catch { return PARTY.data; } finally { PARTY.busy = false; }
}
async function partyAsk(m, note = "") {
  try { await sc("party_ask", { p_user: m.id, p_note: note }); await partyLoad(false); if (!DOCK) toast(`Asked ${m.name} to party up`, "good"); return true; }
  catch (x) { if (!DOCK) toast(String(x), "error"); return false; }
}
async function partyAnswer(r, yes) {
  try { await sc("party_answer", { p_id: r.id, p_yes: yes }); await partyLoad(false); if (!DOCK && yes) toast(`Told ${r.from?.name || "them"} you're up for it. They'll invite you in game`, "good"); return true; }
  catch (x) { await partyLoad(false); if (!DOCK) toast(String(x), "error"); return false; }
}
async function partyCancel(r) { try { await sc("party_cancel", { p_id: r.id }); } catch {} await partyLoad(false); }
async function partySay(r, text) {
  text = String(text || "").trim();
  if (!text) return false;
  try { await sc("party_say", { p_id: r.id, p_text: text }); await partyLoad(false); return true; }
  catch (x) { if (!DOCK) toast(String(x), "error"); return false; }
}
// A chat with recent lines (or one just opened) is checked every 5 s instead of 20.
const partyLively = () => [...partyOpen().incoming, ...partyOpen().outgoing].some((r) => Date.now() - Date.parse((r.chat || []).slice(-1)[0]?.at || r.at) < 3 * 60e3);
// Typing in a party box: don't redraw over it.
const partyTyping = () => !!document.activeElement?.closest?.(".party-chat, .party-ask");
// Every 20 seconds while signed in (requests are short-lived).
function partyWatch() {
  const a = AUTH.status;
  if (!(a?.signed_in && !a.needs_code)) return;
  if (document.hidden && !S.state?.session?.live && !DOCK) return;
  partyLoad(true).then(() => { if (S.page === "friends" && !DOCK && !partyTyping()) render(); });
}
function partyFastWatch() {
  if (PARTY.v2 && partyLively()) partyWatch();
}
// The chat on a request: the question it was sent with, then the lines, and
// a box to add one. `who` is the other person.
function partyChatBox(r, who, mineIsAsker) {
  if (!PARTY.v2) return null;
  const lines = [];
  if (r.note) lines.push({ mine: mineIsAsker, text: r.note, at: r.at, q: true });
  for (const m of r.chat || []) lines.push(m);
  const ended = Date.now() - Date.parse(r.at) > 30 * 60e3;
  const input = el("input", { type: "text", maxlength: "120", placeholder: lines.length ? "Reply…" : "Say something…", "aria-label": `Message ${who}`, value: PARTY.draft[r.id] || "",
    oninput: (e) => { PARTY.draft[r.id] = e.target.value; } });
  const send = async () => {
    const t = (PARTY.draft[r.id] || "").trim();
    if (!t) return;
    if (await partySay(r, t)) { PARTY.draft[r.id] = ""; render(); setTimeout(() => document.querySelector(`.party-chat[data-r="${r.id}"] input`)?.focus(), 0); }
  };
  input.onkeydown = (e) => { if (e.key === "Enter") send(); };
  return el("div", { class: "party-chat", "data-r": String(r.id) },
    lines.length ? el("div", { class: "party-lines" }, lines.slice(-8).map((m) => el("div", { class: "party-line" + (m.mine ? " mine" : "") },
      el("span", { class: "party-bub", "data-no-tr": "", ...(m.mine ? {} : smA("friend", "Message hidden")) }, m.text),
      el("small", { class: "faint" }, ...((l) => (l ? [el("span", {}, l), " · "] : []))(m.mine ? (m.q ? "You asked" : "You") : m.q ? "Asked" : ""), el("span", {}, ago(m.at)))))) : null,
    ended ? el("div", { class: "faint party-end" }, "This chat has ended. Send a new party request to talk again.")
      : el("div", { class: "party-say" }, input, el("button", { class: "small", onclick: send }, "Send")));
}
// A party request, as a card: who, their note, and the answer buttons.
function partyIncomingCard() {
  const inc = partyOpen().incoming;
  if (!inc.length) return null;
  const open = inc.filter((r) => r.open !== false);
  return el("div", { class: "card party-card" }, el("div", { class: "soc-h" }, open.length > 1 ? `Party requests · ${open.length}` : open.length ? "Party request" : "Party chat"),
    inc.map((r) => {
      const who = r.from?.name || "A friend", isOpen = r.open !== false;
      return el("div", { class: "party-req" },
        el("div", { class: "soc-who" }, socAvatar(who, 30, r.from),
          el("span", { class: "grow" }, el("b", smA("friend"), who), el("small", { class: "faint", style: "display:block" },
            isOpen ? (PARTY.v2 ? "wants to party up" : r.note ? el("span", { "data-no-tr": "" }, r.note) : "wants to party up") : r.answer === "yes" ? "You said you're in" : r.answer === "no" ? "You said not now" : "Request ended",
            " · ", ago(r.at))),
          isOpen ? el("button", { class: "small primary", onclick: async () => { await partyAnswer(r, true); render(); } }, "I'm in") : null,
          isOpen ? el("button", { class: "small ghost", onclick: async () => { await partyAnswer(r, false); render(); } }, "Not now") : null),
        partyChatBox(r, who, false));
    }),
    el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:6px" }, "Saying yes tells them; they invite you in game. Requests end after 10 minutes; the chat stays for 30."));
}
// The party button or status on a friend's row.
function partyRowBit(m) {
  const r = partySent(m.id);
  if (r && r.answer === "yes") return el("span", { class: "badge green", title: `Invite ${m.name} in game` }, "Up for it", " · ", el("button", { class: "linkish", onclick: () => navigator.clipboard?.writeText(m.name).then(() => toast("Name copied", "good")).catch(() => {}) }, "Copy name"));
  if (r && r.answer === "no") return el("span", { class: "badge" }, "Not now");
  if (r) return el("span", { class: "row", style: "gap:6px" }, el("span", { class: "badge amber" }, "Asked"), el("button", { class: "small ghost", onclick: async () => { await partyCancel(r); render(); } }, "Cancel"));
  if (statusOf(m) === "off") return null;
  return el("button", { class: "small", onclick: () => { PARTY.asking = PARTY.asking === m.id ? null : m.id; PARTY.askNote = ""; render(); setTimeout(() => document.querySelector(".party-ask input")?.focus(), 0); } }, "Party up?");
}
// Asking: an optional question, typed or picked.
function partyAskBox(m) {
  if (PARTY.asking !== m.id) return null;
  const input = el("input", { type: "text", maxlength: "80", placeholder: "Add a question (optional): Bounties at Crusader?", "aria-label": `Question for ${m.name}`, value: PARTY.askNote,
    oninput: (e) => { PARTY.askNote = e.target.value; } });
  const go2 = async (note) => { if (await partyAsk(m, note)) { PARTY.asking = null; PARTY.askNote = ""; } render(); };
  input.onkeydown = (e) => { if (e.key === "Enter") go2(PARTY.askNote.trim()); if (e.key === "Escape") { PARTY.asking = null; render(); } };
  return el("div", { class: "party-ask" },
    el("div", { class: "party-say" }, input, el("button", { class: "small primary", onclick: () => go2(PARTY.askNote.trim()) }, "Ask"), el("button", { class: "small ghost", onclick: () => { PARTY.asking = null; render(); } }, "Cancel")),
    el("div", { class: "party-quick" }, PARTY_QUICK.map((q) => el("button", { class: "small ghost", onclick: () => go2(q) }, q))));
}
// Under a friend's row: the chat on the request I sent them.
function partySentChat(m) {
  const r = partySent(m.id);
  return r ? partyChatBox(r, m.name, true) : null;
}

// ---------- Friends ----------
PAGES.friends = () => {
  const gate = liveGate(false); if (gate) return el("div", { class: "soc-page" }, el("h1", {}, "Friends"), gate);
  liveLoad("friends", () => sc("friends_list"));
  if (Date.now() - PARTY.at > 20e3 && !PARTY.busy) partyLoad(true).then(() => { if (S.page === "friends" && !partyTyping()) render(); });
  const d = LIVE.friends || { friends: [], incoming: [], outgoing: [] };
  const answer = async (id, yes) => { try { await sc("friend_answer", { p_user: id, p_accept: yes }); LIVE.friends = null; render(); } catch (x) { toast(String(x), "error"); } };
  const send = async () => { const h = LIVE.fhandle.trim(); if (h && await sendFriend(h)) LIVE.fhandle = ""; render(); };
  return el("div", { class: "soc-page" },
    el("div", {}, el("h1", { style: "margin:0" }, "Friends"), el("div", { class: "faint" }, "A small crew of your own, for people outside your org")),
    el("div", { class: "adm-two" },
      el("div", { class: "adm-stack" },
        el("div", { class: "card row", style: "gap:8px" }, el("input", { placeholder: "Their RSI handle", "aria-label": "Add a friend by RSI handle", style: "flex:1", value: LIVE.fhandle, oninput: (e) => (LIVE.fhandle = e.target.value), onkeydown: (e) => { if (e.key === "Enter") send(); } }),
          el("button", { class: "primary", disabled: !!LIVE.fsending, onclick: send }, LIVE.fsending ? "Sending…" : "Send request")),
        LIVE.fmsg && Date.now() - (LIVE.fmsgAt || 0) < 60e3 ? el("div", { class: "card " + (LIVE.fmsg[0] === "good" ? "ok-note" : "warn-note"), role: "status", style: `color:${LIVE.fmsg[0] === "good" ? "var(--green)" : "var(--red)"}` }, LIVE.fmsg[1]) : null,
        partyIncomingCard(),
        d.incoming.length ? el("div", { class: "card" }, el("div", { class: "soc-h" }, `Requests · ${d.incoming.length}`), d.incoming.map((r) => el("div", { class: "soc-who" }, socAvatar(r.name, 30, r),
          el("span", { class: "grow" }, el("b", smA("friend"), r.name), el("small", { class: "faint" }, "asked " + ago(r.at))), el("button", { class: "small primary", onclick: () => answer(r.id, true) }, "Accept"), el("button", { class: "small ghost", onclick: () => answer(r.id, false) }, "Ignore")))) : null,
        el("div", { class: "card" }, el("div", { class: "soc-h" }, `Friends · ${d.friends.length}`),
          d.friends.length ? d.friends.map((m) => el("div", { class: "party-fr" }, el("div", { class: "soc-who" }, el("span", { class: "soc-avwrap" }, socAvatar(m.name, 30, m), el("i", { class: "soc-dot", style: `background:${STATUS_TXT[statusOf(m)][1]}` })),
            el("button", { class: "grow tr-rep", style: "text-align:left;color:inherit;font-size:calc(14px * var(--ts, 1));padding:0", onclick: () => openMember(m.id) }, el("b", smA("friend"), m.name), el("small", { class: "faint", style: "display:block" }, statusOf(m) !== "off" ? STATUS_TXT[statusOf(m)][0] : offParts(m))),
            partyRowBit(m),
            el("button", { class: "small ghost", onclick: () => answer(m.id, false) }, "Remove")), partyAskBox(m), partySentChat(m)))
            : el("div", { class: "faint" }, LIVE.friends ? "No friends yet. Add someone by their RSI handle." : "Loading…")),
        d.outgoing.length ? el("div", { class: "card" }, el("div", { class: "soc-h" }, "Waiting for them"), d.outgoing.map((r) => el("div", { class: "soc-who" }, socAvatar(r.name, 26, r), el("span", { class: "grow" }, el("span", smA("friend"), r.name)), el("button", { class: "small ghost", onclick: () => answer(r.id, false) }, "Cancel")))) : null),
      el("div", { class: "card" }, el("div", { class: "soc-h" }, "Who sees what"),
        [["Your name and RSI badge", "Everyone"], ["Online or offline", "Friends and org, if you share status"], ["Where you are, what you're flying", "Org only, if you share status"], ["Your ships", "Friends and org, if you share them"], ["Your stats", "Org only, if you share them"], ["Your aUEC balance", "No one, ever"]].map(([a, b]) => el("div", { class: "adm-kv" }, el("span", {}, a), el("span", { class: "faint" }, b))),
        el("button", { class: "small", style: "margin-top:10px", onclick: () => go("socialsettings") }, "Sharing settings"))));
};

// ---------- Org directory ----------
PAGES.orgdir = () => {
  const gate = liveGate(false); if (gate) return el("div", { class: "soc-page" }, el("h1", {}, "Org directory"), gate);
  liveLoad("dir", () => sc("org_directory", { p_q: LIVE.dirQ }));
  const list = LIVE.dir || [], sel = list.find((o) => o.sid === LIVE.dirSel) || list[0];
  const adminOf = liveOrgs().filter((o) => o.role === "admin");
  const apply = async (o) => { try { await sc("org_request_join", { p_sid: o.sid, p_note: LIVE.applyNote || "Applied from the org directory" }); toast(`Sent to ${o.name}'s admins`, "good"); LIVE.dir = null; LIVE.applyNote = ""; render(); } catch (x) { toast(String(x), "error"); } };
  return el("div", { class: "soc-page" },
    el("div", { class: "row", style: "gap:10px;flex-wrap:wrap" }, el("div", { class: "grow" }, el("h1", { style: "margin:0" }, "Org directory"), el("div", { class: "faint" }, "Orgs that use Bastion and chose to be listed")),
      el("input", { type: "search", placeholder: "Search orgs", value: LIVE.dirQ, "aria-label": "Search orgs", style: "width:240px", oninput: (e) => { LIVE.dirQ = e.target.value; clearTimeout(LIVE.dt); LIVE.dt = setTimeout(() => { LIVE.dir = null; render(); }, 350); } })),
    adminOf.length ? orgListingCard(adminOf) : null,
    el("div", { class: "adm-split" },
      el("div", { class: "card", style: "padding:0" }, list.length ? list.map((o) => el("button", { class: "tr-post" + (o.sid === sel?.sid ? " on" : ""), onclick: () => { LIVE.dirSel = o.sid; render(); } },
        el("span", { class: "mono faint", style: "font-size:calc(12px * var(--ts, 1))" }, o.sid), el("span", { class: "tr-main" }, el("b", {}, o.name), el("small", { class: "faint" }, [`${o.members} in Bastion`, o.focus, o.playtimes].filter(Boolean).join(" · "))),
        el("span", { class: "badge " + (o.recruiting ? "green" : "") }, o.recruiting ? "Recruiting" : "Closed"), el("span", {})))
        : el("div", { class: "faint", style: "padding:16px" }, LIVE.dir ? "No orgs listed yet. Org admins can list theirs here." : "Loading…")),
      sel ? el("div", { class: "card cal-detail" }, el("span", { class: "mono faint" }, sel.sid), el("div", { class: "ev-title" }, sel.name), el("span", { class: "badge " + (sel.recruiting ? "green" : ""), style: "align-self:flex-start" }, sel.recruiting ? "Recruiting" : "Not recruiting"),
        sel.blurb ? el("p", { style: "margin:0;line-height:1.5" }, sel.blurb) : null,
        el("div", { class: "adm-kv" }, el("span", { class: "faint" }, "In Bastion"), el("span", {}, `${sel.members} member${sel.members === 1 ? "" : "s"}`)),
        sel.focus ? el("div", { class: "adm-kv" }, el("span", { class: "faint" }, "Focus"), el("span", {}, sel.focus)) : null,
        sel.playtimes ? el("div", { class: "adm-kv" }, el("span", { class: "faint" }, "Plays"), el("span", {}, sel.playtimes)) : null,
        sel.mine ? el("span", { class: "badge blue", style: "align-self:flex-start" }, "You're in this org")
          : sel.asked ? el("span", { class: "badge amber", style: "align-self:flex-start" }, "Asked to join · waiting for its admins")
          : sel.recruiting ? el("div", { class: "adm-stack" }, el("input", { placeholder: "A line about you (optional)", maxlength: "300", value: LIVE.applyNote || "", oninput: (e) => (LIVE.applyNote = e.target.value) }),
              el("button", { class: "primary", style: "align-self:flex-start", onclick: () => apply(sel) }, "Apply to join"),
              el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Its admins see your name, RSI badge and note, and let you in from their org page.")) : null) : el("div", {})));
};
function orgListingCard(adminOf) {
  const sid = LIVE.listSid && adminOf.some((o) => o.sid === LIVE.listSid) ? LIVE.listSid : adminOf[0].sid;
  if (!LIVE.listing || LIVE.listing.sid !== sid) { if (!LIVE.loading.listing) liveLoad("listing", () => sc("org_listing", { p_sid: sid }), true); return el("div", { class: "card faint" }, "Loading your org's listing…"); }
  const l = LIVE.listing, open = !!LIVE.listOpen;
  const save = async () => { try { LIVE.listing = await sc("org_listing_set", { p_sid: sid, p: l }); LIVE.dir = null; toast(l.listed ? "Listing saved. Players can find your org now." : "Saved. Your org isn't listed.", "good"); } catch (x) { toast(String(x), "error"); } };
  return el("div", { class: "card" }, el("div", { class: "row" }, el("div", { class: "grow" }, el("b", {}, `Your listing · ${l.name}`), el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, l.listed ? (l.recruiting ? "Listed and recruiting" : "Listed, not recruiting") : "Not listed")),
      adminOf.length > 1 ? el("select", { onchange: (e) => { LIVE.listSid = e.target.value; LIVE.listing = null; render(); } }, adminOf.map((o) => el("option", { value: o.sid, selected: o.sid === sid }, o.name))) : null,
      el("button", { class: "small", onclick: () => { LIVE.listOpen = !open; render(); } }, open ? "Close" : "Edit")),
    open ? el("div", { class: "adm-stack", style: "margin-top:10px" },
      el("label", { class: "row", style: "gap:8px;justify-content:flex-start" }, el("input", { type: "checkbox", checked: l.listed, onchange: (e) => (l.listed = e.target.checked) }), "Show my org in the directory"),
      el("label", { class: "row", style: "gap:8px;justify-content:flex-start" }, el("input", { type: "checkbox", checked: l.recruiting, onchange: (e) => (l.recruiting = e.target.checked) }), "Recruiting (players can apply)"),
      el("label", { class: "fl" }, "About your org", el("textarea", { rows: "2", maxlength: "300", oninput: (e) => (l.blurb = e.target.value) }, l.blurb)),
      el("div", { class: "cal-2" }, el("label", { class: "fl" }, "Focus", el("input", { maxlength: "60", value: l.focus, placeholder: "e.g. Industry and hauling", oninput: (e) => (l.focus = e.target.value) })),
        el("label", { class: "fl" }, "When you play", el("input", { maxlength: "60", value: l.playtimes, placeholder: "e.g. Americas evenings", oninput: (e) => (l.playtimes = e.target.value) }))),
      el("button", { class: "primary", style: "align-self:flex-start", onclick: save }, "Save listing")) : null);
}

// ---------- Sharing: settings and the once-a-minute sync ----------
async function shareLoad() { try { LIVE.share = await sc("share_settings"); render(); } catch {} }
async function shareSet(p) {
  try { LIVE.share = await sc("share_settings_set", { p }); toast("Saved", "good"); liveReset(); SHARE_SYNC.fleetHash = ""; SHARE_SYNC.statsAt = 0; shareTick(); render(); }
  catch (x) { toast(String(x), "error"); }
}
const SHARE_SYNC = { fleetHash: "", fleetAt: 0, statsAt: 0 };
function shareStats() {
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const txs = (S.txs || []).filter((t) => t.at >= since && t.kind !== "manual"), ks = (S.kills || []).filter((k) => k.at >= since);
  const se = S.state?.session || {};
  // Only Game.log counts: missions are its "Contract Complete" lines (each
  // one marks a mission entry), kills its kill lines. No aUEC: that's telemetry.
  return { missions: txs.filter((t) => t.kind === "mission").length,
    kills: ks.filter((k) => k.kind === "kill").length, deaths: ks.filter((k) => isDeath(k)).length,
    hours: se.started_at && new Date(se.started_at).toISOString() >= since ? Math.round((((se.live ? Date.now() : new Date(se.last_at || se.started_at).getTime()) - new Date(se.started_at).getTime()) / 3600e3) * 10) / 10 : 0 };
}
async function shareTick() {
  const a = AUTH.status;
  if (!socialOpen() || !a?.signed_in || a.needs_code || !LIVE.share) return;
  const s = S.state?.snapshot || {}, live = !!S.state?.session?.live;
  try {
    if (LIVE.share.presence) await sc("presence_update", { p: { status: live ? "game" : "app", place: live ? (s.log_place || "") : "", ship: "", activity: "", shard: "" } });
    // Only Game.log's place is shared. CIG's Developer Terms keep telemetry
    // (ship, activity, shard, telemetry location) on the player's own PC.
    if (LIVE.share.fleet) {
      const names = (S.fleet?.owned || []).map((x) => x.name).filter(Boolean), h = names.join("|");
      if (h !== SHARE_SYNC.fleetHash || Date.now() - SHARE_SYNC.fleetAt > 6 * 3600e3) { await sc("fleet_update", { p_ships: names }); SHARE_SYNC.fleetHash = h; SHARE_SYNC.fleetAt = Date.now(); }
    }
    if (LIVE.share.stats && Date.now() - SHARE_SYNC.statsAt > 30 * 60e3) { await sc("stats_update", { p: shareStats() }); SHARE_SYNC.statsAt = Date.now(); }
  } catch {}
}
// Your status every minute, also while Bastion is minimised or in the tray
// (it used to stop then, so you looked offline with Bastion open), and at
// once when you start or stop playing.
setInterval(() => { if (!SIDE) shareTick(); }, 60e3);
setInterval(() => {
  const live = !!S.state?.session?.live;
  if (SIDE || SHARE_SYNC.live === live) return;
  const first = SHARE_SYNC.live === undefined;
  SHARE_SYNC.live = live;
  if (!first) shareTick();
}, 5e3);

PAGES.socialsettings = () => {
  const gate = liveGate(false); if (gate) return el("div", { class: "soc-page" }, el("h1", {}, "Sharing settings"), gate);
  if (!LIVE.share) { shareLoad(); return el("div", { class: "faint" }, "Loading…"); }
  if (LIVE.blocks === undefined) { LIVE.blocks = null; sc("my_blocks").then((b) => { LIVE.blocks = b; render(); }).catch(() => { LIVE.blocks = []; render(); }); }
  const sh = LIVE.share;
  const row = (key, label, sub) => srow(label, switchEl(!!sh[key], label, (v) => shareSet({ [key]: v })), sub);
  return el("div", { class: "soc-page", style: "max-width:820px" },
    el("div", {}, el("h1", { style: "margin:0" }, "Sharing settings"), el("div", { class: "faint" }, "Everything starts off. Turn on only what you want others to see.")),
    sgroup("What you share", [
      row("presence", "My status and place", "Your org sees whether you're in game and where you are (from Game.log), about once a minute while you play. Nothing from the game's telemetry is shared. Friends only see online or offline"),
      row("fleet", "My ships", "Your org and friends see the ships on your Hangar page. Nothing else from your hangar"),
      row("stats", "My stats", "Your org sees this week's missions, kills and hours (from Game.log), and your place on the leaderboard. Nothing about your aUEC is shared"),
    ]),
    sgroup("Blocked players", [(LIVE.blocks || []).length ? el("div", { class: "set-pad" }, LIVE.blocks.map((b) => el("div", { class: "soc-who" }, socAvatar(b.name, 26), el("span", { class: "grow" }, b.name),
      el("button", { class: "small ghost", onclick: async () => { await blockPlayer(b.id, b.name, false); LIVE.blocks = undefined; render(); } }, "Unblock"))))
      : srow("Nobody blocked", null, "Block someone from their trade post, a chat or their profile")]),
    sgroup("Account", [srow("Switch account", el("button", { onclick: switchAccount }, "Switch account"), "Sign out and sign in with another Discord account, for testing with more than one player"),
      deleteAccountRow()]));
};

// Delete the Social Tools account and everything Bastion's server keeps about
// the player. Nothing on this PC is touched.
const DEL = { open: false, text: "", busy: false };
function deleteAccountRow() {
  if (!DEL.open) return srow("Delete my Social Tools account", el("button", { class: "danger", onclick: () => { DEL.open = true; DEL.text = ""; render(); } }, "Delete account…"),
    "Removes your profile, org memberships, friends, trade posts and messages, sharing and calendar RSVPs from Bastion's server, and bug reports sent with your name. Your history on this PC stays");
  const ok = DEL.text.trim() === "DELETE";
  return el("div", { class: "set-pad del-box", role: "group", "aria-label": "Delete account" },
    el("b", {}, "Delete your Social Tools account?"),
    el("div", { class: "faint", style: "margin:4px 0 8px;line-height:1.5" },
      "This can't be undone. Bastion's server removes your profile, RSI verification, org memberships and requests, friends, blocks, status sharing, trade posts with their chats, messages you sent, calendar RSVPs, reports you made and bug reports sent with your name. Events you created for an org stay for the org without your name. Everything on this PC stays, and you can sign in again later as a new player."),
    el("div", { class: "row", style: "gap:8px;justify-content:flex-start;flex-wrap:wrap" },
      el("input", { value: DEL.text, placeholder: "Type DELETE", "aria-label": "Type DELETE to confirm", spellcheck: "false", autocomplete: "off", style: "width:160px",
        oninput: (e) => { DEL.text = e.target.value; const b = e.target.parentNode.querySelector(".del-go"); if (b) b.disabled = DEL.busy || e.target.value.trim() !== "DELETE"; } }),
      el("button", { class: "danger del-go", disabled: !ok || DEL.busy, onclick: async () => {
        DEL.busy = true; render();
        try {
          authChanged(await api.invoke("auth_delete_account"));
          Object.assign(DEL, { open: false, text: "", busy: false });
          toast("Your Social Tools account and its data were deleted", "good");
        } catch (e) { DEL.busy = false; toast(String(e), "error"); render(); }
      } }, DEL.busy ? "Deleting…" : "Delete everything"),
      el("button", { class: "ghost", disabled: DEL.busy, onclick: () => { Object.assign(DEL, { open: false, text: "" }); render(); } }, "Cancel")));
}

// Switch account: sign out, then start a new sign-in. On Discord's page, use
// "Not you?" to pick the other account.
async function switchAccount() {
  try { await authSignOut(); } catch {}
  Object.assign(LIVE, { share: null, crew: null, fleet: null, stats: null, friends: null, dir: null, prof: null, blocks: undefined });
  toast("Signed out. On Discord's page, press \"Not you?\" to pick the other account.", "good");
  go("profile");
  setTimeout(() => authSignIn().catch(() => {}), 400);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
PAGES.settings = () => {
  const wrap = el("div", { class: "set-host" }, el("div", { class: "empty" }, "Loading…"));
  call("get_settings").then((s) => { S.settings = s; setKids(wrap, settingsView(s)); });
  return wrap;
};

// ---------------------------------------------------------------------------
// Themes: html[data-theme] picks a palette in styles.css. Remembered in
// Settings (and in localStorage so the next start paints in it straight away).
// ---------------------------------------------------------------------------
const THEMES = [
  { id: "default", name: "Bastion", sub: "Navy and red (default)", sw: ["#0a1222", "#13213c", "#d23545"] },
  { id: "terminal", name: "Terminal", sub: "Green phosphor", sw: ["#020602", "#0a1f0c", "#39ff6a"] },
  { id: "teal", name: "Teal Terminal", sub: "Teal on dark", sw: ["#0a1517", "#0f2b2e", "#33d9c6"] },
  { id: "industrial", name: "Industrial", sub: "Amber cockpit screens", sw: ["#0d0904", "#22170a", "#ffaa2b"] },
  { id: "mfd", name: "MFD", sub: "Cyan cockpit screens", sw: ["#04080a", "#0b1a1e", "#5fe3d8"] },
  { id: "holo", name: "Holo Glass", sub: "Frosted blue, like a wrist screen", sw: ["#061423", "#11294a", "#5cc8ff"] },
  { id: "watchtower", name: "WatchTower", sub: "Terminal green on black, gold accents", sw: ["#020602", "#0a1d0f", "#e8b931"] },
  { id: "violet", name: "Midnight Violet", sub: "Deep purple", sw: ["#0d0a1a", "#221a47", "#a77bff"] },
  { id: "crimson", name: "Ratjack", sub: "Black, steel grey and red", sw: ["#060606", "#55585d", "#e0242f"] },
  { id: "deepspace", name: "Deep Space", sub: "True black for OLED screens", sw: ["#000000", "#141414", "#e8eef7"] },
  { id: "spartan", name: "Spartan", sub: "Black, deep red and gold", sw: ["#070605", "#c8102e", "#d4af37"] },
  { id: "bombsquad", name: "Bomb Squad", sub: "Black, teal and purple", sw: ["#050608", "#14c8b4", "#a97cff"] },
  { id: "synthwave", name: "Synthwave", sub: "Neon pink and cyan on purple", sw: ["#120724", "#2a1352", "#ff4fd8"] },
  // Only for the org admin (Bastion knows by the in-game handle, like the admin tools).
  { id: "gp", name: "GP", sub: "Your logo's blue and yellow · only you see this", sw: ["#05060d", "#5468f2", "#faf950"], admin: true },
];
// The themes this person can pick: admin-only ones only for the org admin.
const themeList = () => THEMES.filter((t) => !t.admin || canAdmin());
// Bottom tab hover animations (Settings › Navigation › Bottom tabs), kept on this PC.
const TABFX = [
  { id: "off", name: "Simple", sub: "Just brightens" },
  { id: "flicker", name: "Flicker on", sub: "Powers up like a projection" },
  { id: "lift", name: "Projected lift", sub: "Tilts up with a light cone" },
  { id: "sweep", name: "Scan sweep", sub: "A bright band passes over" },
  { id: "lock", name: "Target lock", sub: "Brackets and a readout" },
  { id: "glitch", name: "Signal glitch", sub: "A split-second colour split" },
  { id: "ping", name: "Sonar ping", sub: "A ring pulses from the icon" },
];
function tabFxBits(readout) {
  return [el("span", { class: "nx-fx-br", "aria-hidden": "true" }), el("span", { class: "nx-fx-beam", "aria-hidden": "true" }), el("span", { class: "nx-fx-ro", "aria-hidden": "true" }, readout)];
}
function savedTabFx() { try { return localStorage.getItem("bastion.tabfx") || "off"; } catch { return "off"; } }
function applyTabFx(id, keep = true) {
  const v = TABFX.some((x) => x.id === id) ? id : "off";
  document.body.dataset.tabfx = v;
  if (keep) try { localStorage.setItem("bastion.tabfx", v); } catch {}
  return v;
}
function tabFxPicker() {
  const cur = savedTabFx();
  // Each preview tab plays its own animation (styles.css, .tabfx-opt[data-fx]); the
  // page waits to redraw while the pointer is here, so a preview isn't cut short.
  return el("div", { class: "tabfx-pick", role: "radiogroup", "aria-label": "Tab hover animation",
    onmouseleave: () => { if (pendingRender) { pendingRender = false; render(); } } }, TABFX.map((f) =>
    el("button", { class: "tabfx-opt" + (f.id === cur ? " on" : ""), role: "radio", "aria-checked": String(f.id === cur), "data-quiet": "1", "data-fx": f.id,
      onclick: () => { applyTabFx(f.id); uiSound("select"); render(); } },
      el("span", { class: "nx-tabwrap", "aria-hidden": "true" }, ...tabFxBits("▸ 9 PAGES"),
        el("span", { class: "nx-tab" + (f.id === cur ? " here" : "") }, el("span", { class: "nx-fx-ring" }), navSecIcon("lookup", 21), el("span", {}, "Database"))),
      el("b", {}, f.name), el("small", {}, f.sub))));
}
function applyTheme(id) {
  const t = themeList().some((x) => x.id === id) || (id === "gp" && !S.state) ? id : "default";
  document.documentElement.dataset.theme = t;
  requestAnimationFrame(fitTopbar);
  try { localStorage.setItem("bastion.theme", t); } catch {}
  return t;
}

// ---------------------------------------------------------------------------
// Start-up screen: chosen here or in the first-start welcome; drawn by
// splash-styles.js (shared with the start-up window itself).
// ---------------------------------------------------------------------------
function splashPicker(cur, pick) {
  const thumb = (id) => {
    const box = el("span", { class: "spl-thumb", "aria-hidden": "true" });
    box.innerHTML = window.BastionSplash.render(id, { ...window.BastionSplash.SAMPLE, version: S.version || "", edition: S.state?.edition, org: S.state?.org_name });
    return box;
  };
  return el("div", { class: "splash-pick", role: "radiogroup", "aria-label": "Start-up screen" },
    [...window.BastionSplash.STYLES, { id: "off", name: "None", sub: "Open straight away" }].map((t) =>
      el("button", { class: "splash-opt" + (t.id === cur ? " on" : ""), role: "radio", "aria-checked": String(t.id === cur), onclick: () => pick(t.id) },
        t.id === "off" ? el("span", { class: "splash-off", "aria-hidden": "true" }, "No start-up screen") : thumb(t.id),
        el("b", {}, t.name), el("small", {}, t.sub))));
}
async function chooseSplash(id) {
  try { await call("set_splash", { splash: id }); } catch (e) { return toast(String(e), "error"); }
  if (S.state) S.state.splash = id;
}

// ---------------------------------------------------------------------------
// First-run tour: a welcome, a setup check, "make it yours", a few spotlights
// on the app itself, then "You're set". New installs see it once; anyone can
// replay it from Settings › Help & diagnostics.
// ---------------------------------------------------------------------------
const TOUR = { i: 0, root: null, opts: null, steps: [], onResize: null, onKey: null };

function tourSteps() {
  const tick = (ok, title, sub, action) => el("div", { class: "tour-check" },
    el("span", { class: "set-mark " + (ok ? "ok" : "todo"), "aria-hidden": "true" }, ok ? "✓" : "!"),
    el("div", { class: "grow" }, el("b", {}, title), el("div", { class: "set-sub" }, sub)), action || null);
  const bullet = (icon, title, text) => el("div", { class: "tour-bullet" }, setIcon(icon, 18), el("div", {}, el("b", {}, title), el("div", { class: "set-sub" }, text)));
  // A small "try it" action inside a step: does one harmless thing so you see it work.
  const tryIt = (label, fn) => el("button", { class: "small tour-try", onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); b.textContent = "✓ " + label; } catch { b.disabled = false; } } }, label);
  const I = window.BastionI18n;
  const lang = I?.pick || "auto";
  return [
    // 1. Welcome, and the language first so the rest reads right.
    { kind: "modal", label: "Welcome", body: () => [
      el("div", { class: "tour-hero" }, el("span", { class: "tour-shield", "aria-hidden": "true" }), el("h2", { id: "tour-title" }, "Welcome to Bastion"),
        el("div", { class: "set-sub" }, "Your Star Citizen companion: where you are, your wallet, ships and loadouts, blueprints, mining scans, cargo, timers and more.")),
      I ? el("div", { class: "tour-langs", role: "radiogroup", "aria-label": "Language" },
        ["auto", ...I.langs].map((l) => el("button", { class: "tour-lang" + (l === lang ? " on" : ""), role: "radio", "aria-checked": String(l === lang), ...(l === "auto" ? {} : { "data-no-tr": "" }),
          onclick: () => { if (l === lang) return; try { sessionStorage.setItem("bastion.tourAt", "1"); } catch {} I.set(l); } }, I.names[l] || l))) : null,
      el("div", { class: "tour-bullets" },
        bullet("setup", "It reads, it never touches", "Bastion reads the game's own log and telemetry. No injection, nothing in the game's memory, never a key pressed for you."),
        bullet("data", "Stays on your PC", "Your history and settings live on this computer. Social Tools are optional and only share what you turn on."),
        bullet("help", "About three minutes", "Your setup and your look first, then a short look around. Skip any time; replay it from Settings › Help.")),
      el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:8px;line-height:1.45" }, "Bastion is unofficial and independent. It is neither endorsed nor supported by Roberts Space Industries or Cloud Imperium Games."),
    ], next: "Start the tour", skip: "Skip, I'll explore" },
    // 2. Game check.
    { kind: "modal", label: "Setup", body: () => {
      const st = S.state || {};
      const tel = st.statuses?.telemetry;
      const telOn = st.schema_ready && (!tel || tel.state === "connected");
      const fix = el("button", { class: "primary", onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true; b.textContent = "Turning it on…";
        try { await call("enable_game_telemetry"); S.state = await call("get_state"); updateStatus(); toast("Telemetry is set up", "good"); } catch {}
        drawTour();
      } }, "Turn it on");
      const installs = st.installs || [];
      return [
        el("h2", { id: "tour-title" }, "Let's check your setup"),
        el("div", { class: "set-sub", style: "margin-bottom:6px" }, "Bastion looked for these by itself. Only an orange one needs you."),
        tick(installs.length > 0, installs.length ? "Star Citizen found" : "Star Citizen not found", installs.length ? installs.map((i) => i.channel).join(" and ") + " · " + (installs[0].dir || "") : "Choose the game folder in Settings › Setup",
          installs.length ? null : el("button", { onclick: () => { endTour(true); goSettings("setup"); } }, "Choose")),
        tick(!!st.handle, st.handle ? `Your handle: ${st.handle}` : "Your handle", st.handle ? "Read from Game.log" : "Found the first time you play with Bastion open"),
        tick(!!telOn, telOn ? "Telemetry on" : "Telemetry is off", telOn ? "Live location, aUEC, your ship, shields and more" : "For live location, aUEC and your ship. Bastion turns it on in the game, then reads its format", telOn ? null : fix),
        tick(true, "Hotkeys work in game", "Alt+Shift+P for the ring dock, Alt+Shift+S for streamer mode. If you run the game as administrator, run Bastion that way too."),
        el("div", { class: "set-sub", style: "margin-top:8px" }, "You can change any of this later in Settings › Setup."),
      ];
    } },
    // 3. Look: theme, dashboard style, start-up screen.
    { kind: "modal", label: "Make it yours", body: () => {
      const theme = document.documentElement.dataset.theme || "default";
      const cur = typeof dashStyle === "function" ? dashStyle() : "classic";
      return [
        el("h2", { id: "tour-title" }, "Make it yours"),
        el("div", { class: "set-sub", style: "margin-bottom:8px" }, "A look, a Dashboard and a start-up screen. All of them can be changed in Settings › Appearance."),
        el("div", { class: "theme-pick", role: "radiogroup", "aria-label": "Theme" },
          themeList().map((th) => el("button", { class: "theme-opt" + (th.id === theme ? " on" : ""), role: "radio", "aria-checked": String(th.id === theme),
            onclick: () => { applyTheme(th.id); call("set_theme", { theme: th.id }).catch(() => {}); if (S.state) S.state.theme = th.id; drawTour(); } },
            el("span", { class: "theme-sw", "aria-hidden": "true" }, th.sw.map((c) => el("i", { style: `background:${c}` }))), el("b", {}, th.name), el("small", {}, th.sub)))),
        typeof DASH_STYLES !== "undefined" ? [el("b", { style: "display:block;margin-top:14px" }, "Dashboard"),
          el("div", { class: "tour-dash", role: "radiogroup", "aria-label": "Dashboard style" }, DASH_STYLES.map((d) =>
            el("button", { class: "theme-opt" + (d.id === cur ? " on" : ""), role: "radio", "aria-checked": String(d.id === cur), onclick: () => { store.set("bastion.dashStyle", d.id); drawTour(); } },
              el("b", {}, d.name), el("small", {}, d.desc))))] : null,
        el("div", { class: "row", style: "justify-content:space-between;align-items:baseline;margin-top:14px" }, el("b", {}, "Start-up screen"),
          el("button", { class: "small ghost", disabled: (S.state?.splash || "shield") === "off", onclick: () => call("preview_splash", { style: S.state?.splash || "shield" }).catch(() => {}) }, "Preview")),
        splashPicker(S.state?.splash || "shield", async (id) => { await chooseSplash(id); drawTour(); }),
      ];
    }, wide: true },
    // 4. Streaming.
    { kind: "modal", label: "Streaming", body: () => {
      const sm = S.settings?.streamer || {};
      const save = async (patch) => {
        try { const s = await call("get_settings"); s.streamer = { ...(s.streamer || {}), ...patch }; await call("save_settings", { settings: s }); S.settings = s; } catch {}
        drawTour();
      };
      const streams = TOUR.streams;
      return [
        el("h2", { id: "tour-title" }, "Do you stream or record?"),
        el("div", { class: "set-sub", style: "margin-bottom:10px" }, "Streamer mode hides what viewers shouldn't see, everywhere Bastion draws: where you are, quantum destinations, your ship, aUEC, your handle and friends' names."),
        el("div", { class: "row", style: "gap:8px" },
          el("button", { class: streams === true ? "primary" : "", onclick: () => { TOUR.streams = true; save({ auto_obs: true }); } }, "Yes, I stream"),
          el("button", { class: streams === false ? "primary" : "", onclick: () => { TOUR.streams = false; drawTour(); } }, "No")),
        streams === true ? el("div", { class: "tour-bullets", style: "margin-top:12px" },
          tick(sm.auto_obs !== false, "Turns on by itself", "When OBS Studio, Streamlabs or XSplit opens. Bastion only checks which programs are running.",
            el("button", { class: "small", onclick: () => save({ auto_obs: sm.auto_obs === false }) }, sm.auto_obs === false ? "Turn on" : "Turn off")),
          tick(true, `Or press ${sm.hotkey || "Alt+Shift+S"}`, "Also in game. The red button in the title bar shows it's on."),
          el("button", { class: "small", style: "justify-self:start", onclick: () => { endTour(true); goSettings("streamer"); } }, "Choose what to hide")) : null,
        streams === false ? el("div", { class: "set-sub", style: "margin-top:12px" }, "No problem. It's in Settings › Streamer mode if you ever need it.") : null,
      ];
    } },
    // 5–11. A look around, on the real pages.
    { kind: "spot", page: "dashboard", target: ".dash-now, .hud, .dw-grid, .dash", title: "Your Dashboard",
      text: "Where you are, Armistice, your wallet through the session, your ship and what just happened. It follows you live from the game's telemetry and Game.log." },
    { kind: "spot", target: "#search-btn", title: "Search everything · Ctrl+K",
      text: "Items, ships, commodities, blueprints and pages, from anywhere in the app, with prices and where to buy.",
      extra: () => tryIt("Try it", () => {
        // Step aside while the search is open, then come back to the tour.
        if (TOUR.root) TOUR.root.hidden = true;
        openPalette("Panther");
        const back = setInterval(() => { if (!PAL.open || !TOUR.root) { clearInterval(back); if (TOUR.root) { TOUR.root.hidden = false; drawTour(); } } }, 300);
      }) },
    { kind: "spot", target: "#cal-btn", title: "Calendar",
      text: "Star Citizen events and your org's ops. A dot on it means something's on today, and Bastion can remind you before it starts." },
    { kind: "spot", page: "tools", target: ".tools-grid", title: "Timers & Calculator",
      text: "Your own countdowns, and a calculator that understands 1.2M and 850k, with crew splits and aUEC an hour. Timers also show on the overlay, the ring dock and the touch screen.",
      extra: () => tryIt("Start a 1-minute test timer", () => tmAdd("Tour test", 60)) },
    { kind: "spot", page: "lookup", target: ".lk-tiles", title: "Lookup",
      text: "Every ship and every edition, ship parts, weapons, armor, clothing and gear in one place: what it is, how it compares and where to get it. Pick a tile, or search everything under them." },
    { kind: "spot", page: "loadouts", target: ".lo-grid", title: "Ship loadouts",
      text: "Pick a ship, swap weapons, shields, power, coolers and quantum drive, and see DPS, shields, power and range change. Save builds, compare them and share them as a code." },
    { kind: "spot", page: "blueprints", target: ".bpl-tabs, .bpl", title: "Blueprints and crafting",
      text: "Every craftable blueprint with what you own. Star the ones you want and Bastion shows which contracts give the most of them, and pings you when one drops." },
    { kind: "spot", page: "session", target: ".sh, .ses-grid", title: "Session and server history",
      text: "Your frame rate and ping, what you did this session, and every server you joined, so you know when a server hop put you back where you wanted." },
    // 12. Over the game.
    { kind: "modal", label: "While you fly", body: () => [
      el("h2", { id: "tour-title" }, "While you fly"),
      el("div", { class: "set-sub", style: "margin-bottom:8px" }, "Things that sit over the game, so you don't have to tab out. None of them show until you set them up."),
      el("div", { class: "tour-bullets" },
        bullet("overlay", "In-game overlay", "Pop-ups over the game: blueprints, aUEC, ships lost, quantum arrival, your timers. Clicks go straight through to the game."),
        bullet("window", "Ring dock", "A slim bar of rings at the screen's edge: quantum countdown, contracts, refinery, timers, a calculator and search. Alt+Shift+P."),
        bullet("mining", "RS scanning (beta)", "Draw a box once around the RS number on your scanner, and Bastion names the rocks while you scan. Still being tuned."),
        bullet("window", "Touch screen", "Your own cockpit of buttons and MFDs on a tablet or second screen.")),
      el("div", { class: "row", style: "gap:8px;margin-top:12px;flex-wrap:wrap" },
        el("button", { class: "small", onclick: () => { endTour(true); goSettings("overlay"); } }, "Overlay settings"),
        el("button", { class: "small", onclick: () => { endTour(true); goSettings("mining"); } }, "Set up RS scanning"),
        el("button", { class: "small", onclick: () => { endTour(true); openTouchEditor(); } }, "Set up the touch screen")),
    ] },
    // 13. Done.
    { kind: "modal", label: "Done", body: () => {
      const nxt = (icon, title, sub, label, fn) => el("div", { class: "tour-next" }, setIcon(icon, 19),
        el("div", { class: "grow" }, el("b", {}, title), el("div", { class: "set-sub" }, sub)), el("button", { onclick: fn }, label));
      return [
        el("div", { class: "tour-hero" }, el("span", { class: "tour-done", "aria-hidden": "true" }, "✓"), el("h2", { id: "tour-title" }, "You're set"),
          el("div", { class: "set-sub" }, "Start the game and Bastion fills in as you play. A few places to start:")),
        el("div", { class: "tour-nexts" },
          nxt("overlay", "Pop-ups over the game", "Turn on the overlay for alerts while you play", "Turn on", () => { endTour(true); goSettings("overlay"); }),
          nxt("data", "Ship loadouts", "Try a build for a ship you fly", "Open", () => { endTour(true); go("loadouts"); }),
          nxt("mining", "RS scanning (beta)", "Name rocks from the scanner's RS number", "Set up", () => { endTour(true); goSettings("mining"); }),
          nxt("data", "Blueprint library", "Star the ones you want", "Open", () => { endTour(true); go("blueprints"); })),
        el("div", { class: "set-sub", style: "text-align:center;margin-top:10px" }, "Replay this tour any time from Settings › Help & diagnostics. After an update, Bastion offers a short tour of what's new."),
      ];
    }, next: "Finish", back: true, noSkip: true },
  ];
}

// After an update: spotlights on what's new, by the version it came in.
// Shown from the "Updated to …" window when the update brought any of these.
const TOUR_NEW = [
  { v: "0.4.4-beta.13", page: "tools", target: ".tools-grid", title: "Timers & Calculator", text: "Your own countdowns and a calculator that understands 1.2M and 850k, with Star Citizen helpers. Pilot › Timers & Calculator." },
  { v: "0.4.4-beta.14", page: "session", target: ".sh", title: "Server history", text: "Every server you join, with whether it's the same one as before. Session page." },
  { v: "0.4.4-beta.15", target: "#cal-btn", title: "Calendar moved here", text: "The calendar is now a button in the title bar. A dot means something's on today." },
  { v: "0.4.4-beta.16", page: "loadouts", target: ".lo-grid", title: "Ship loadouts", text: "Swap a ship's parts and see DPS, shields, power and quantum change. Save, compare and share builds. Database › Loadouts." },
  { v: "0.4.4-beta.17", page: "settings", target: ".set-cats, .set-nav", title: "Recent problems", text: "Errors now have a short code, and Settings › Help › Recent problems lists them, with a button to send a bug report." },
  { v: "0.4.4-beta.19", target: "#search-btn", title: "A new tour", text: "New players get a fresh tour of Bastion. Replay it any time from Settings › Help." },
  { v: "0.4.4", page: "lookup", target: ".lk-tiles", title: "Lookup", text: "Ships and Shop are now one Lookup page: pick a tile, or search everything under them. Every ship edition is here, and anything craftable links to its blueprint. Database › Lookup." },
  { v: "0.4.5-beta.2", page: "tools", target: ".tools-counters", title: "Counters", text: "Tap + each time you finish a run of the same mission. Each counter shows when you did the last one and about how long one takes. Pilot › Timers & Calculator, and the Counters ring in the ring dock." },
];
// "0.4.4-beta.13" → comparable numbers ([0,4,4,13]; a release sorts after its betas).
function verKey(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?/.exec(String(v || "").replace(/^v/, ""));
  return m ? [+m[1], +m[2], +m[3], m[4] == null ? 1e6 : +m[4]] : [0, 0, 0, 0];
}
const verCmp = (a, b) => { const x = verKey(a), y = verKey(b); for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
// The new-feature spotlights for an update from `from` (exclusive) to `to` (inclusive).
function tourNewSteps(from, to) {
  const spots = TOUR_NEW.filter((t) => verCmp(t.v, to) <= 0 && (!from || verCmp(t.v, from) > 0));
  if (!spots.length) return [];
  return [
    { kind: "modal", label: "New", body: () => [el("div", { class: "tour-hero" }, el("span", { class: "tour-shield", "aria-hidden": "true" }), el("h2", { id: "tour-title" }, "New in this update"),
      el("div", { class: "set-sub" }, spots.length === 1 ? "One new thing to show you." : `${spots.length} new things to show you.`))], next: "Show me", skip: "Not now" },
    ...spots.map((t) => ({ kind: "spot", page: t.page, target: t.target, title: t.title, text: t.text })),
  ];
}

function startTour(opts = {}) {
  endTour(false);
  TOUR.opts = opts;
  TOUR.steps = opts.steps || tourSteps();
  TOUR.i = 0;
  // Back after picking a language (the window reloads): carry on from the next step.
  try { const at = +sessionStorage.getItem("bastion.tourAt"); if (at && !opts.steps) { TOUR.i = Math.min(at, TOUR.steps.length - 1); } sessionStorage.removeItem("bastion.tourAt"); } catch {}
  TOUR.returnPage = S.page;
  TOUR.root = el("div", { class: "tour-root" });
  document.body.append(TOUR.root);
  TOUR.onResize = () => drawTour();
  TOUR.onKey = (e) => {
    if (TOUR.root?.hidden) return; // stepped aside (a try-it is open)
    if (e.key === "Escape") { e.preventDefault(); endTour(true); }
    else if (e.key === "ArrowRight" && !e.target.closest?.("input,select,textarea")) { e.preventDefault(); tourMove(1); }
    else if (e.key === "ArrowLeft" && !e.target.closest?.("input,select,textarea")) { e.preventDefault(); tourMove(-1); }
  };
  window.addEventListener("resize", TOUR.onResize);
  document.addEventListener("keydown", TOUR.onKey, true);
  drawTour();
}

// Finished or skipped. The first time, it counts as done for good.
function endTour(done) {
  if (!TOUR.root) return;
  window.removeEventListener("resize", TOUR.onResize);
  document.removeEventListener("keydown", TOUR.onKey, true);
  TOUR.root.remove();
  TOUR.root = null;
  if (done && TOUR.opts?.first) {
    call("finish_welcome").catch(() => {});
    if (S.state) S.state.welcome_done = true;
  }
  const after = TOUR.opts?.after;
  TOUR.opts = null;
  if (done && after) after();
}

function tourMove(d) {
  let i = TOUR.i + d;
  // Leave out a spotlight whose part of the app isn't there.
  while (i > 0 && i < TOUR.steps.length && TOUR.steps[i].kind === "spot" && !tourTarget(TOUR.steps[i], true)) i += d;
  if (i >= TOUR.steps.length) { endTour(true); if (TOUR.returnPage) go(TOUR.returnPage === "settings" ? "settings" : "dashboard"); return; }
  TOUR.i = Math.max(0, i);
  drawTour();
}

function tourTarget(step, check) {
  if (step.page && S.page !== step.page) {
    if (check) return true; // the page is drawn when we get there
    go(step.page);
  }
  for (const sel of step.target.split(",")) {
    const n = document.querySelector(sel.trim());
    if (n && n.getBoundingClientRect().width > 0) return n;
  }
  return null;
}

function tourDots() {
  return el("div", { class: "tour-dots", "aria-label": `Step ${TOUR.i + 1} of ${TOUR.steps.length}` },
    TOUR.steps.map((_, n) => el("i", { class: n === TOUR.i ? "on" : n < TOUR.i ? "done" : "" })));
}

function drawTour() {
  if (!TOUR.root) return;
  const step = TOUR.steps[TOUR.i];
  const last = TOUR.i === TOUR.steps.length - 1;
  const buttons = el("div", { class: "tour-btns" },
    step.noSkip ? null : el("button", { class: "ghost", onclick: () => endTour(true) }, step.skip || "Skip tour"),
    TOUR.i > 0 ? el("button", { class: step.kind === "spot" ? "ghost" : "", onclick: () => tourMove(-1) }, "Back") : null,
    el("button", { class: "primary", onclick: () => tourMove(1) }, step.next || (last ? "Finish" : "Next")));
  if (step.kind === "modal") {
    setKids(TOUR.root, el("div", { class: "tour-dim" }),
      el("div", { class: "tour-modal" + (step.wide ? " wide" : ""), role: "dialog", "aria-modal": "true", "aria-labelledby": "tour-title" },
        el("div", { class: "tour-body" }, step.body()),
        el("div", { class: "tour-foot" }, tourDots(), el("span", { class: "grow" }), buttons)));
    const sh = TOUR.root.querySelector(".tour-shield");
    if (sh) sh.innerHTML = '<svg viewBox="0 0 100 100" width="58" height="58"><path d="M50 6 88 22v28c0 24-17 38-38 44C29 88 12 74 12 50V22Z" fill="none" stroke="var(--accent)" stroke-width="7" stroke-linejoin="round"/></svg>';
    setTimeout(() => TOUR.root?.querySelector(".tour-btns .primary")?.focus(), 0);
    return;
  }
  // Spotlight: go to its page, then light up the part and explain it.
  const node = tourTarget(step);
  const place = () => {
    const n = tourTarget(step);
    if (!n) return tourMove(1);
    n.scrollIntoView({ block: "nearest" });
    const r = n.getBoundingClientRect(), pad = 6;
    const hole = el("div", { class: "tour-hole", style: `left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + pad * 2}px;height:${r.height + pad * 2}px` });
    const tip = el("div", { class: "tour-tip", role: "dialog", "aria-labelledby": "tour-title" },
      el("div", { class: "tour-step" }, `STEP ${TOUR.i + 1} OF ${TOUR.steps.length}`),
      el("h3", { id: "tour-title" }, step.title), el("div", { class: "set-sub" }, step.text), step.extra ? step.extra() : null,
      el("div", { class: "tour-foot" }, buttons));
    setKids(TOUR.root, el("div", { class: "tour-block" }), hole, tip);
    // Beside the part if there's room, else below it; always on screen.
    const W = window.innerWidth, H = window.innerHeight, tw = 380, th = tip.offsetHeight || 220;
    let left = r.right + 18, top = r.top;
    if (left + tw > W - 12) { left = Math.min(W - tw - 12, Math.max(12, r.left + r.width / 2 - tw / 2)); top = r.bottom + 18; }
    if (top + th > H - 12) top = Math.max(12, r.top - th - 18);
    tip.style.left = left + "px"; tip.style.top = Math.max(12, top) + "px";
    tip.querySelector(".tour-btns .primary")?.focus();
  };
  if (node) requestAnimationFrame(place); else setTimeout(place, 250);
}


// ---------------------------------------------------------------------------
// Settings: categories down the left, one at a time on the right. Every
// change saves by itself (toggles straight away, text when you leave the box).
// ---------------------------------------------------------------------------
// ---------- Sounds (Settings › Sounds) ----------
// Short chimes made here with Web Audio: no sound files, nothing from the game.
// note: [start s, freq Hz, length s, gain, glide-to Hz]
const SN = (t, f, d, g = 1, to) => ({ t, f, d, g, to });
const SOUNDS = {
  idle: { label: "Idle warning", when: "Before the AFK kick", notes: [SN(0, 740, .14), SN(.22, 740, .14), SN(.44, 740, .14), SN(.66, 988, .3)] },
  goal: { label: "Wikelo goal ready", when: "Everything for a Wikelo goal is in your inventory", notes: [SN(0, 587, .2), SN(.18, 740, .2), SN(.36, 880, .2), SN(.54, 1175, .55, .9)] },
  pickup: { label: "Item picked up", when: "You pick up an item a Wikelo goal needs", notes: [SN(0, 1319, .08, .8), SN(.07, 1760, .14, .7)] },
  friend: { label: "Friend or trade message", when: "A friend comes online, a friend request, or a trade reply", notes: [SN(0, 698, .1), SN(.09, 932, .22, .9)] },
  blueprint: { label: "Wanted blueprint", when: "A blueprint on your wanted list drops", notes: [SN(0, 880, .12), SN(.1, 1320, .22, .8)] },
  timer: { label: "Timer finished", when: "One of your timers (Timers & Calculator) reaches zero", notes: [SN(0, 880, .12), SN(.16, 880, .12), SN(.32, 880, .12), SN(.5, 1175, .3)] },
  helmet: { label: "Helmet reminder", when: "You head out without your helmet on", notes: [SN(0, 523, .12), SN(.14, 523, .12), SN(.3, 392, .32, .9)] },
};
// Interface sounds: quieter, shorter, and off until turned on (Settings › Sounds).
const UI_SOUNDS = {
  tab: [SN(0, 1568, .03, .5), SN(.035, 2093, .04, .38)],
  click: [SN(0, 1800, .03, .5)],
  toggle: [SN(0, 660, .05, .6), SN(.05, 990, .07, .6)], toggle_off: [SN(0, 990, .05, .6), SN(.05, 660, .07, .6)],
  open: [SN(0, 700, .06, .5, 1150)], open_off: [SN(0, 1150, .06, .5, 700)],
  select: [SN(0, 1319, .04, .5), SN(.045, 1760, .06, .42)],
  search: [SN(0, 523, .07, .4, 880), SN(.06, 1319, .1, .34)],
  result: [SN(0, 988, .05, .5), SN(.05, 1480, .09, .45)],
  saved: [SN(0, 784, .06, .5), SN(.06, 1175, .12, .45)],
  copy: [SN(0, 2093, .03, .4), SN(.05, 2637, .05, .34)],
  delete: [SN(0, 880, .07, .5, 440)],
  sent: [SN(0, 784, .08, .7, 1568)],
  error: [SN(0, 330, .09, .55), SN(.11, 262, .16, .55)],
  slider: [SN(0, 1500, .015, .3)],
};
const SOUND_VOICE = {
  holo: { type: "sine", atk: .008, rel: 1.0, gain: .32, echo: .22, cut: 9000, detune: 6 },
  term: { type: "square", atk: .002, rel: .55, gain: .11, echo: 0, cut: 3800, detune: 0, step: true },
  soft: { type: "triangle", atk: .004, rel: .5, gain: .34, echo: .1, cut: 2200, detune: 0, pluck: true },
};
const SND = { ctx: null, master: null, last: {} };
function soundCtx() {
  if (!SND.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    SND.ctx = new AC();
    SND.master = SND.ctx.createGain();
    SND.master.connect(SND.ctx.createDynamicsCompressor()).connect(SND.ctx.destination);
  }
  if (SND.ctx.state === "suspended") SND.ctx.resume().catch(() => {});
  return SND.ctx;
}
// Browsers start audio paused until the first click; wake it then.
for (const ev of ["pointerdown", "keydown"]) addEventListener(ev, () => { if (SND.ctx) soundCtx(); }, { passive: true });
// Interface sounds for switches, menus, buttons, lists and sliders (off unless turned on).
addEventListener("click", (e) => {
  const b = e.target.closest?.("button");
  if (!b || b.disabled || b.closest("[data-quiet], #palette, #search-btn, .toast")) return;
  if (b.classList.contains("switch")) return setTimeout(() => uiSound("toggle", { off: b.getAttribute("aria-checked") !== "true" && !b.classList.contains("on") }), 0);
  if (b.hasAttribute("aria-expanded")) return setTimeout(() => uiSound("open", { off: b.getAttribute("aria-expanded") !== "true" }), 0);
  if (b.closest("nav, #sections, .bottom-tabs") || b.dataset.page || b.dataset.section) return; // page changes have their own sound
  uiSound("click");
}, true);
addEventListener("change", (e) => { if (e.target.matches?.("select")) uiSound("select"); }, true);
addEventListener("input", (e) => {
  const r = e.target;
  if (!r.matches?.("input[type=range]") || r.closest("[data-quiet]")) return;
  const lo = +r.min || 0, hi = +r.max || 100;
  uiSound("slider", { pitch: .7 + ((+r.value - lo) / ((hi - lo) || 1)) * .8 });
}, true);
// Your own sounds: files kept in this app's own storage on this PC (IndexedDB),
// never uploaded. Up to 2 MB and 10 seconds each.
const SND_MAX_BYTES = 2 * 1024 * 1024, SND_MAX_SECONDS = 10;
SND.custom = {}; // id -> { name, buf (decoded AudioBuffer) }
function soundDb() {
  return new Promise((ok, no) => {
    const r = indexedDB.open("bastion-sounds", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function soundDbDo(mode, fn) {
  const db = await soundDb();
  return new Promise((ok, no) => {
    const tx = db.transaction("files", mode), st = tx.objectStore("files"), req = fn(st);
    tx.oncomplete = () => { db.close(); ok(req?.result); }; tx.onerror = () => { db.close(); no(tx.error); };
  });
}
async function soundDecode(bytes) {
  const c = soundCtx();
  if (!c) throw new Error("Sound isn't available here");
  return await c.decodeAudioData(bytes.slice(0));
}
async function loadCustomSounds() {
  if (SIDE || !window.indexedDB) return;
  try {
    const keys = await soundDbDo("readonly", (st) => st.getAllKeys());
    for (const id of keys || []) {
      const rec = await soundDbDo("readonly", (st) => st.get(id));
      if (!rec || !SOUNDS[id]) continue;
      try { SND.custom[id] = { name: rec.name, buf: await soundDecode(rec.bytes) }; }
      catch { SND.custom[id] = { name: rec.name, buf: null, bad: true }; }
    }
  } catch (e) { console.warn("custom sounds", e); }
}
async function setCustomSound(id, file) {
  if (!/\.(mp3|wav|ogg|m4a)$/i.test(file.name)) throw new Error("Pick an MP3, WAV, OGG or M4A file");
  if (file.size > SND_MAX_BYTES) throw new Error("That file is over 2 MB. Pick a shorter sound");
  const bytes = await file.arrayBuffer();
  let buf;
  try { buf = await soundDecode(bytes); } catch { throw new Error("Bastion couldn't play that file"); }
  if (buf.duration > SND_MAX_SECONDS + .5) throw new Error(`That sound is ${Math.round(buf.duration)} seconds. Pick one under ${SND_MAX_SECONDS}`);
  await soundDbDo("readwrite", (st) => st.put({ name: file.name, bytes }, id));
  SND.custom[id] = { name: file.name, buf };
}
async function clearCustomSound(id) {
  await soundDbDo("readwrite", (st) => st.delete(id));
  delete SND.custom[id];
}
function playCustom(c, buf) {
  const src = c.createBufferSource(), g = c.createGain();
  src.buffer = buf; g.gain.value = .8;
  src.connect(g).connect(SND.master);
  src.start(); src.stop(c.currentTime + SND_MAX_SECONDS);
}
// try: play even if sounds are off or this moment is switched off (the Play buttons).
function playSound(id, { trySound = false } = {}) {
  try {
    const cfg = S.settings?.sounds || {};
    if (SIDE || !SOUNDS[id]) return;
    if (!trySound && (cfg.on === false || cfg[id] === false)) return;
    const now = Date.now();
    if (!trySound && now - (SND.last[id] || 0) < 4000) return; // no pile-ups
    SND.last[id] = now;
    const c = soundCtx();
    if (!c) return;
    SND.master.gain.value = ((cfg.volume ?? 60) / 100) ** 2 * .9;
    if (SND.custom[id]?.buf) return playCustom(c, SND.custom[id].buf);
    playNotes(c, SOUNDS[id].notes, cfg.style, 1);
  } catch (e) { console.warn("sound", e); }
}
// An interface sound: only with "Interface sounds" on (or trySound), about half as loud.
function uiSound(id, { off = false, pitch = 1, trySound = false } = {}) {
  try {
    const cfg = S.settings?.sounds || {};
    if (SIDE) return;
    if (!trySound && (cfg.on === false || cfg.ui !== true)) return;
    const notes = UI_SOUNDS[off && UI_SOUNDS[id + "_off"] ? id + "_off" : id];
    if (!notes) return;
    const now = performance.now();
    if (!trySound && now - (SND.uiLast || 0) < 45) return;
    SND.uiLast = now;
    const c = soundCtx();
    if (!c) return;
    SND.master.gain.value = ((cfg.volume ?? 60) / 100) ** 2 * .9;
    playNotes(c, pitch === 1 ? notes : notes.map((n) => ({ ...n, f: n.f * pitch, to: n.to && n.to * pitch })), cfg.style, .55);
  } catch (e) { console.warn("ui sound", e); }
}
function playNotes(c, list, style, level) {
  try {
    const v = SOUND_VOICE[style] || SOUND_VOICE.holo;
    const at = c.currentTime + .02, bus = c.createGain(), lp = c.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = v.cut;
    bus.connect(lp).connect(SND.master);
    if (v.echo) {
      const dl = c.createDelay(), fb = c.createGain();
      dl.delayTime.value = .16; fb.gain.value = v.echo;
      lp.connect(dl); dl.connect(fb).connect(dl); dl.connect(SND.master);
      setTimeout(() => { try { dl.disconnect(); fb.disconnect(); } catch {} }, 4000);
    }
    for (const n of list) {
      const t = at + n.t, d = v.pluck ? Math.min(n.d, .18) + .12 : n.d;
      const voices = v.detune ? [-v.detune, v.detune] : [0];
      for (const dt of voices) {
        const o = c.createOscillator(), g = c.createGain();
        o.type = v.type; o.frequency.setValueAtTime(n.f, t); o.detune.value = dt;
        if (n.to) v.step ? o.frequency.setValueAtTime(n.to, t + d * .6) : o.frequency.exponentialRampToValueAtTime(n.to, t + d);
        const peak = v.gain * n.g * level / voices.length;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(peak, t + v.atk);
        if (v.pluck) g.gain.exponentialRampToValueAtTime(.0005, t + d * v.rel + .1);
        else { g.gain.setValueAtTime(peak, t + d * .7); g.gain.exponentialRampToValueAtTime(.0005, t + d + .05 * v.rel); }
        o.connect(g).connect(bus);
        o.start(t); o.stop(t + d + .4);
      }
    }
  } catch (e) { console.warn("sound", e); }
}

const SET_ICONS = {
  streamer: '<circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/>',
  setup: '<path d="M4 12l5 5L20 6"/>',
  problems: '<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  look: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 000 17z" fill="currentColor"/>',
  nav: '<rect x="3" y="3.5" width="18" height="17" rx="2"/><path d="M3 16h18M8.5 16v4.5M15.5 16v4.5"/><rect x="9.5" y="9" width="5" height="4" rx="1"/>',
  overlay: '<rect x="3" y="4" width="18" height="13" rx="2"/><rect x="12" y="6.5" width="7" height="3.5" rx="1"/><path d="M8 21h8M12 17v4"/>',
  sounds: '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
  afk: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9.5 2.5h5"/>',
  mining: '<path d="M12 12l6-6M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5"/><circle cx="12" cy="12" r="1.2"/>',
  window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8h18"/><rect x="12" y="11" width="6" height="6" rx="1"/>',
  updates: '<path d="M20 12a8 8 0 01-14.3 4.9M4 12A8 8 0 0118.3 7.1"/><path d="M18.5 3v4.2h-4.2M5.5 21v-4.2h4.2"/>',
  data: '<ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6M5 12v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.5a2.4 2.4 0 014.6.9c0 1.6-2.3 2-2.3 3.4M12 16.8h.01"/>',
  advanced: '<path d="M8 6L3 12l5 6M16 6l5 6-5 6M14 4l-4 16"/>',
  admin: '<path d="M12 3l7 3v5.5c0 4.4-3 7.6-7 9.5-4-1.9-7-5.1-7-9.5V6z"/><path d="M9.5 12l2 2 3.5-3.5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
};
function setIcon(name, size = 18) {
  const s = el("span", { class: "set-ic", "aria-hidden": "true" });
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${SET_ICONS[name] || ""}</svg>`;
  return s;
}
// Settings › AFK & helmet › Helmet reminder.
function helmetGroup(s, save) {
  const h = s.helmet || (s.helmet = { on: true, leave_armistice: true, ship_out: true, hip: true });
  const hsw = (key, label, dis) => switchEl(h[key] !== false && (!dis || h.on !== false), label, (v) => { h[key] = v; save(label); });
  const now = S.helmet || S.state?.helmet;
  const where = { head: "On your head", hip: "On your hip", off: "Not on you", unknown: "Not seen yet" }[now?.at || "unknown"];
  return sgroup("Helmet reminder", [
    srow("Remind me to put my helmet on", hsw("on", "Helmet reminder"), "When your helmet isn't on your head as you head out"),
    srow("When I leave a station or city", hsw("leave_armistice", "When I leave a station or city", true), "As you leave its armistice zone"),
    srow("When my ship is delivered", hsw("ship_out", "When my ship is delivered", true), "When a ship you called arrives at the pad or hangar"),
    srow("Also when it's on my hip", hsw("hip", "Also when it's on my hip", true), "Off: only when you have no helmet on you"),
    srow("Right now", el("span", { class: now?.at === "head" ? "pos" : now?.at === "hip" || now?.at === "off" ? "warn" : "faint" }, where + (now?.name ? ` · ${now.name}` : ""))),
  ], "From Game.log: the game notes when a helmet goes onto your head or onto the hook at your hip. It doesn't note taking one off into your backpack, so Bastion only knows you have none when you load in or respawn without one. Shown on the overlay, as a pop-up here and with the Helmet reminder sound.");
}

// Open Settings at a category (from a banner or button elsewhere).
function goSettings(cat) {
  if (cat) { S.ui.setCat = cat; S.ui.setJump = cat; }
  S.ui.setQuery = "";
  S.ui.setFilter = "all";
  go("settings");
}
// One setting: its name and a short explanation on the left, the control on the right.
function srow(label, ctl, sub, extra) {
  return el("div", { class: "set-row" + (extra ? " " + extra : "") },
    el("div", { class: "set-l" }, el("div", { class: "set-name" }, label), sub ? el("div", { class: "set-sub" }, sub) : null),
    ctl ? el("div", { class: "set-c" }, ctl) : null);
}
function sgroup(title, rows, note, id) {
  return el("section", { class: "set-group", id: id || null },
    title ? el("h3", {}, title) : null,
    note ? el("div", { class: "set-note" }, note) : null,
    el("div", { class: "set-box" }, rows));
}
function switchEl(on, label, onchange, disabled) {
  const b = el("button", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": String(!!on), "aria-label": label, disabled: !!disabled,
    onclick: () => { const v = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", String(v)); b.classList.toggle("on", v); onchange(v); } }, el("i"));
  return b;
}

// Settings › Appearance › Size: two sliders, with a live sample.
function sizeGroup(s, commit) {
  const pct = (v) => `${Math.round(v * 100)}%`;
  const row = (key, label, r, step, hint, live) => {
    const val = el("b", { class: "mono size-val" }, pct(clampTo(s[key], r)));
    const input = el("input", { type: "range", min: r.min, max: r.max, step, value: clampTo(s[key], r), "aria-label": label, class: "size-range",
      oninput: (e) => { val.textContent = pct(+e.target.value); if (live) live(+e.target.value); },
      onchange: (e) => { s[key] = +e.target.value; applyUiSize(s, true); commit(label); } });
    const reset = el("button", { class: "small ghost", onclick: () => { s[key] = 1; input.value = 1; val.textContent = "100%"; applyUiSize(s, true); commit(label); } }, "100%");
    return srow(label, el("div", { class: "size-ctl" }, el("span", { class: "faint", "aria-hidden": "true" }, pct(r.min)), input, el("span", { class: "faint", "aria-hidden": "true" }, pct(r.max)), val, reset), hint);
  };
  return sgroup("Size", [
    row("ui_zoom", "Interface zoom", UI_ZOOM, 0.05, "Everything bigger or smaller: text, buttons, icons and spacing. Ctrl + and Ctrl − change it too, Ctrl 0 resets", null),
    row("text_scale", "Text size", TEXT_SCALE, 0.05, "Only the text, on top of the zoom", (v) => applyTextScale(v)),
    el("div", { class: "set-pad size-sample" },
      el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));letter-spacing:.12em" }, "SAMPLE"),
      el("div", { style: "font-size:calc(15px * var(--ts, 1));font-weight:600" }, "Laranite · 9.4 SCU ready at ARC-L1"),
      el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, "Small print like this is what gets hard to read from across the room.")),
  ], "For every Bastion window except the in-game overlay, which has its own Small, Medium and Large under In-game overlay");
}

function settingsView(s) {
  const out = el("ul", { class: "steps" });
  // Saves are queued so quick changes don't overlap; services restart once.
  let timer = 0, saving = Promise.resolve();
  const savedAt = el("span", { class: "set-saved" }, "Changes save as you make them");
  const commit = (what) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      saving = saving.then(async () => {
        try {
          await call("save_settings", { settings: s });
          S.settings = s;
          if (S.betaChannel !== (s.update_channel === "beta")) { S.betaChannel = s.update_channel === "beta"; applyGate(); }
          S.state = await call("get_state");
          updateStatus();
          setKids(savedAt, el("span", { class: "pos" }, "✓ Saved"), what ? " · " + what : "");
          clearTimeout(savedAt._t); savedAt._t = setTimeout(() => setKids(savedAt, "Changes save as you make them"), 4000);
        } catch (e) { toast(String(e), "error"); }
      });
    }, 250);
  };
  // Fields that hold keys, paths (with the Windows user name) or handles hide in streamer mode.
  const SM_FIELD = { uex_token: "always", sc_path: "always", game_log_path: "always", schema_path: "always", handle: "handle" };
  const text = (key, label, placeholder, opts = {}) => el("input", { type: opts.type || "text", value: s[key] ?? opts.def ?? "", placeholder: placeholder || "", "aria-label": label,
    class: opts.mono ? "mono" : "", style: `width:${opts.w || 280}px`, ...(SM_FIELD[key] ? smA(SM_FIELD[key]) : {}), onchange: (e) => { s[key] = e.target.value; commit(label); } });
  const sw = (key, label, def = false) => switchEl(s[key] ?? def, label, (v) => { s[key] = v; commit(label); });

  const enable = async (btn) => {
    btn.disabled = true;
    const notes = await call("enable_game_telemetry").finally(() => (btn.disabled = false));
    setKids(out, ...notes.map((n) => el("li", {}, n)));
  };
  // What still needs you, for the Setup checklist and the sidebar.
  const checks = () => {
    const st = S.state || {};
    const tel = st.statuses?.telemetry;
    const telOn = s.telemetry_enabled !== false && st.schema_ready && (!tel || tel.state === "connected");
    return [
      { ok: (st.installs || []).length > 0, title: "Star Citizen found", sub: (st.installs || []).length ? (st.installs || []).map((i) => i.channel).join(" and ") : "Set the game folder below" },
      { ok: !!st.handle, title: st.handle ? `Your handle: ${st.handle}` : "Your handle", sub: st.handle ? (s.handle ? "Typed in below" : "Read from Game.log") : "Found the first time you play with Bastion open" },
      { ok: !!telOn, title: telOn ? "Telemetry on" : "Telemetry isn't set up", sub: telOn ? (tel?.detail || "Live location, aUEC and ship") : "Turn it on below: live location, aUEC and your ship" },
    ];
  };
  const needs = () => checks().filter((c) => !c.ok).length;

  const CATS = [
    { id: "setup", label: "Setup", status: () => needs() ? ["Needs you", "warn"] : ["All set", "pos"], draw: () => [
      el("div", { class: "set-checks" }, checks().map((c) => el("div", { class: "set-check" },
        el("span", { class: "set-mark " + (c.ok ? "ok" : "todo"), "aria-hidden": "true" }, c.ok ? "✓" : "!"),
        el("div", { class: "grow" }, el("b", {}, c.title), el("div", { class: "set-sub" }, c.sub))))),
      sgroup("Game", [
        srow("Star Citizen folder", text("sc_path", "Star Citizen folder", "C:\\Program Files\\Roberts Space Industries\\StarCitizen\\LIVE", { w: 380, mono: true }), "LIVE, PTU and other versions are found next to it"),
        (() => {
          const installs = S.state?.installs || [], mode = S.state?.channel_mode || "auto", cur = S.state?.channel || "LIVE";
          return srow("Follow", el("select", { "aria-label": "Which version to follow", onchange: (e) => setChannelMode(e.target.value) },
            el("option", { value: "auto", selected: mode === "auto" }, `The one I'm playing (now ${cur})`),
            installs.map((i) => el("option", { value: i.channel, selected: mode === i.channel }, `Always ${i.channel}`))),
            "Each version keeps its own wallet, transactions, deaths and inventory. Blueprints only count on LIVE");
        })(),
        srow((s.alt_handles || []).length ? "Main RSI account" : "Your handle", text("handle", "Your handle", S.state?.handle ? `${S.state.handle} (found by itself)` : "Found by itself"),
          (s.alt_handles || []).length ? "Your main handle. Social Tools always use this one" : "Only if Bastion gets it wrong"),
        altAccountsRow(s, commit),
        srow("Org name", text("org_name", "Org name", "Patriot Industries"), "Shown under the Bastion name"),
      ]),
      sgroup("Telemetry", [
        telePaused() ? srow("Use the game's telemetry", el("span", { class: "faint" }, "Paused by Bastion"), "Paused by Bastion while Star Citizen has telemetry off. It comes back on its own") : srow("Use the game's telemetry", sw("telemetry_enabled", "Use telemetry", true), "Live location, aUEC and your ship"),
        (() => { const ch = S.state?.channel || "LIVE", cur = (s.telemetry_passphrases || {})[ch] || "";
          return srow(`Telemetry passphrase (${ch})`,
            el("input", { class: "mono", ...smA("always"), value: cur, placeholder: "e.g. quartz-ultra-voyager", "aria-label": `Telemetry passphrase for ${ch}`, style: "width:240px", spellcheck: "false", autocomplete: "off",
              onchange: (e) => { s.telemetry_passphrases = { ...(s.telemetry_passphrases || {}), [ch]: e.target.value.trim() }; if (!e.target.value.trim()) delete s.telemetry_passphrases[ch]; commit("Telemetry passphrase"); } }),
            "Star Citizen: Options › Comms, FOIP, VR & Head Tracking › Game Telemetry Passphrase. If you press Regenerate there, paste the new one here. It only goes to the game on this PC"); })(),
        srow("Read Game.log", sw("gamelog_enabled", "Read Game.log", true), "Deaths, ships, blueprints, inventory and where you are"),
        srow("Turn telemetry on in the game", el("button", { class: needs() ? "primary" : "", onclick: (e) => enable(e.currentTarget) }, "Turn on"), "Changes a setting in the game's user.cfg. Once is enough. Or turn on Game Telemetry in the game's options"),
        srow("Telemetry format", el("span", { class: "faint" }, "Built in"), "CIG's official telemetry schema from the Star Citizen SDK (game 5.0), used under the Star Citizen Developer Terms"),
        el("div", { style: "padding:0 0 4px" }, out),
      ]),
    ] },
    { id: "look", label: "Appearance", draw: () => {
      const cur = document.documentElement.dataset.theme || "default", sp = S.state?.splash || "shield";
      const I = window.BastionI18n;
      return [
        I ? sgroup("Language", [
          srow("Language", el("select", { "aria-label": "Language", "data-no-tr": "", onchange: (e) => I.set(e.target.value) },
            ["auto", ...I.langs].map((l) => el("option", { value: l, selected: l === I.pick },
              l === "auto" ? `${I.tr("Automatic")} (${I.names[I.lang]})` : I.names[l]))),
            "Spanish, German, French and Russian are machine-assisted translations. Game names (ships, places, ores) stay in English, like in the game"),
        ]) : null,
        dashStyleGroup(),
        sgroup("Theme", [el("div", { class: "set-pad" }, el("div", { class: "theme-pick", role: "radiogroup", "aria-label": "Theme" },
          themeList().map((th) => el("button", { class: "theme-opt" + (th.id === cur ? " on" : ""), role: "radio", "aria-checked": String(th.id === cur),
            onclick: async () => { applyTheme(th.id); try { await call("set_theme", { theme: th.id }); } catch (e) { toast(String(e), "error"); } if (S.state) S.state.theme = th.id; render(); } },
            el("span", { class: "theme-sw", "aria-hidden": "true" }, th.sw.map((c) => el("i", { style: `background:${c}` }))), el("b", {}, th.name), el("small", {}, th.sub)))))],
          "Switches straight away"),
        sizeGroup(s, commit),
        sgroup("App icon", [
          srow("Match the theme", sw("icon_follows_theme", "App icon matches the theme", true),
            "The taskbar, tray and window icon take the theme's colours. Desktop and Start menu shortcuts follow; Windows can take a while to show it. Off keeps the red shield"),
          el("div", { class: "set-pad icon-row", "aria-hidden": "true" }, themeList().map((th) => el("span", { class: "icon-chip" + ((s.icon_follows_theme ?? true) ? (th.id === cur ? " on" : "") : (th.id === "default" ? " on" : "")) },
            el("i", { style: `background:${(th.admin ? THEMES[0] : th).sw[0]};--a:${(th.admin ? THEMES[0] : th).sw[2]}` }), th.name)))]),
        sgroup("Start-up screen", [el("div", { class: "set-pad" }, splashPicker(sp, async (id) => { await chooseSplash(id); render(); })),
          srow("See it", el("button", { disabled: sp === "off", onclick: () => call("preview_splash", { style: sp }).catch((e) => toast(String(e), "error")) }, "Preview"), "Not shown when Bastion starts with Windows")]),
      ];
    } },
    { id: "streamer", label: "Streamer mode", status: () => window.SM?.on ? ["On", "warn"] : null, draw: () => streamerSettings(s, commit) },
    { id: "nav", label: "Navigation", draw: () => [
      sgroup("Style", [el("div", { class: "set-pad" }, el("div", { class: "nav-pick", role: "radiogroup", "aria-label": "Navigation style" },
        NAV_STYLES.map((n) => el("button", { class: "nav-opt" + (n.id === NAVX.style ? " on" : ""), role: "radio", "aria-checked": String(n.id === NAVX.style),
          onclick: async () => { await setNav(n.id); render(); } },
          el("span", { class: "nav-mini nav-mini-" + n.id, "aria-hidden": "true" }, el("i"), el("i"), el("i"), el("i")),
          el("b", {}, n.name, n.id === "bottom" ? el("span", { class: "nav-def" }, "Default") : null), el("small", {}, n.sub)))))],
        "Changes straight away, so try each one"),
      NAVX.style === "bottom" ? sgroup("Bottom tabs", [
        srow("Hover animation", el("span", { class: "faint" }, TABFX.find((f) => f.id === savedTabFx())?.name || "Simple"), "Point at one to try it, click to choose. Follows your theme's colour"),
        el("div", { class: "set-pad" }, tabFxPicker()),srow("Pop-up shows pages as", el("div", { class: "seg-toggle", role: "group", "aria-label": "Pop-up layout" },
        el("button", { class: NAVX.grid ? "" : "on", "aria-pressed": String(!NAVX.grid), onclick: async () => { await setNav("bottom", false); render(); } }, "List"),
        el("button", { class: NAVX.grid ? "on" : "", "aria-pressed": String(NAVX.grid), onclick: async () => { await setNav("bottom", true); render(); } }, "Grid")))]) : null,
      NAVX.style === "wheel" ? sgroup("Quick wheel", [srow("Open the wheel", el("span", { class: "faint" }, "Corner button or Alt+Q"), "The round button in the bottom-right corner opens it, or press Alt+Q while Bastion has focus. Settings is on the wheel too")]) : null,
      NAVX.style !== "bottom" ? sgroup("", [srow("Back to the default", el("button", { onclick: async () => { await setNav("bottom", false); render(); } }, "Use bottom tabs"))]) : null,
    ].filter(Boolean) },
    { id: "overlay", label: "In-game overlay", status: () => s.overlay?.on ? ["On", "pos"] : null, draw: () => [overlayCard(s, true)] },
    { id: "sounds", label: "Sounds", status: () => s.sounds?.on === false ? ["Off", "muted"] : null, draw: () => {
      const d = s.sounds || (s.sounds = { on: true, volume: 60, style: "holo", idle: true, goal: true, pickup: true, friend: true, blueprint: true, helmet: true, ui: false });
      const save = (what) => { commit(what); render(); };
      const play = (id) => el("button", { class: "small ghost", "data-quiet": "1", "aria-label": `Play ${SOUNDS[id].label}`, onclick: () => playSound(id, { trySound: true }) }, "▶ Play");
      const pick = (id) => {
        const inp = el("input", { type: "file", accept: ".mp3,.wav,.ogg,.m4a,audio/*", style: "display:none", onchange: async (e) => {
          const f = e.target.files?.[0]; if (!f) return;
          try { await setCustomSound(id, f); toast(`${SOUNDS[id].label} now plays ${f.name}`, "good"); playSound(id, { trySound: true }); }
          catch (err) { toast(String(err.message || err), "error"); }
          render();
        } });
        const mine = SND.custom[id];
        return mine
          ? el("button", { class: "small ghost", title: mine.name, "aria-label": `${SOUNDS[id].label}: go back to Bastion's sound`,
              onclick: async () => { await clearCustomSound(id).catch(() => {}); toast(`${SOUNDS[id].label}: back to Bastion's sound`); render(); } }, "Use Bastion's")
          : el("span", {}, inp, el("button", { class: "small ghost", "aria-label": `${SOUNDS[id].label}: use my own sound file`, onclick: () => inp.click() }, "Use my own"));
      };
      const sub = (id) => SND.custom[id] ? (SND.custom[id].bad ? `Your file ${SND.custom[id].name} can't be played. Pick another` : `Your sound: ${SND.custom[id].name}`) : SOUNDS[id].when;
      const one = (id) => srow(SOUNDS[id].label, el("div", { class: "row", style: "gap:10px" }, pick(id), play(id),
        switchEl(d[id] !== false && d.on !== false, SOUNDS[id].label, (v) => { d[id] = v; save(SOUNDS[id].label); })), sub(id));
      return [
        sgroup("Sounds", [
          srow("Play sounds", switchEl(d.on !== false, "Play sounds", (v) => { d.on = v; save("Sounds"); }), "Short chimes for the moments below"),
          srow("Volume", el("div", { class: "row", style: "gap:10px" },
            el("input", { type: "range", min: 0, max: 100, step: 5, value: d.volume ?? 60, "aria-label": "Volume", "data-quiet": "1", style: "width:160px;accent-color:var(--accent-main)",
              onchange: (e) => { d.volume = +e.target.value; commit("Volume"); playSound("friend", { trySound: true }); } }))),
          srow("Style", el("select", { "aria-label": "Sound style", onchange: (e) => { d.style = e.target.value; commit("Sound style"); playSound("goal", { trySound: true }); } },
            [["holo", "Holo: soft glassy chimes"], ["term", "Terminal: retro beeps"], ["soft", "Soft: quiet plucks"]].map(([v, l]) => el("option", { value: v, selected: (d.style || "holo") === v }, l)))),
        ]),
        sgroup("Interface sounds", [
          srow("Sounds for using Bastion", switchEl(d.ui === true && d.on !== false, "Interface sounds", (v) => { d.ui = v; save("Interface sounds"); }),
            "Quiet ticks for tabs, buttons, switches, menus, search, sliders, and saved, copied, removed or failed"),
          srow("Try them", el("div", { class: "row", style: "gap:6px;flex-wrap:wrap;justify-content:flex-end", "data-quiet": "1" },
            [["tab", "Page"], ["click", "Button"], ["toggle", "Switch"], ["open", "Menu"], ["search", "Search"], ["saved", "Saved"], ["copy", "Copied"], ["delete", "Removed"], ["error", "Error"]]
              .map(([id, l]) => el("button", { class: "small ghost", onclick: () => uiSound(id, { trySound: true }) }, l)))),
        ], "About half as loud as the sounds above, in the same style."),
        sgroup("When to play them", Object.keys(SOUNDS).map(one),
          "Item picked up only plays when that Wikelo heads-up is on (Wikelo › My goals). Use my own takes an MP3, WAV, OGG or M4A file (up to 2 MB and 10 seconds). It stays in Bastion on this PC and is never uploaded."),
      ];
    } },
    { id: "afk", label: "AFK & helmet", status: () => s.afk?.on || s.helmet?.on !== false ? ["On", "pos"] : null, draw: () => {
      const a = s.afk || (s.afk = { on: false, warn_min: 10, last_min: 15, alt_tabbed: true, stick: false, menus: true });
      const save = (what) => { commit(what); render(); };
      const asw = (key, label) => switchEl(!!a[key], label, (v) => { a[key] = v; save(label); });
      const step = (key, label, lo, hi) => el("div", { class: "row afk-step" },
        el("button", { class: "small ghost", "aria-label": `${label}: less`, disabled: !a.on, onclick: () => { a[key] = Math.max(lo(), a[key] - 1); save(label); } }, "−"),
        el("b", { class: "mono" }, `${a[key]} min`),
        el("button", { class: "small ghost", "aria-label": `${label}: more`, disabled: !a.on, onclick: () => { a[key] = Math.min(hi(), a[key] + 1); save(label); } }, "+"));
      return [
        sgroup("AFK warning", [
          srow("Warn me before the AFK kick", asw("on", "AFK warning"), "When Star Citizen is in front and you haven't pressed a key or moved the mouse for a while"),
          srow("First warning after", step("warn_min", "First warning", () => 2, () => a.last_min - 1), "Shown on the overlay (or as a Windows notification if the overlay is off)"),
          srow("Last warning after", step("last_min", "Last warning", () => a.warn_min + 1, () => 60), "Set it a few minutes before the kick you've seen. The game doesn't publish its kick time"),
          srow("Also warn when alt-tabbed", asw("alt_tabbed", "Also warn when alt-tabbed"), "As a Windows notification, since the overlay hides when the game is behind"),
          srow("I fly with a joystick or HOTAS", asw("stick", "Joystick or HOTAS"), "Windows may not count stick input, so changes in your ship's speed count as activity too"),
          srow("Count the game's menus as AFK", asw("menus", "Count menus as AFK"), "Off: no warning while an in-game menu is open"),
        ], "Bastion only learns which program is in front and the seconds since your last key or mouse input, never which key. It never presses anything for you, and nothing leaves this PC."),
        helmetGroup(s, save),
      ];
    } },
    { id: "mining", label: "Mining", status: () => s.rs_scan?.read_screen ? ["Scan window on", "pos"] : null, draw: () => [rsSettingsGroup(s, commit)] },
    { id: "window", label: "Window & touch screen", draw: () => [
      sgroup("Window", [
        srow("When I click the X", el("select", { "aria-label": "When I click the X", onchange: (e) => { s.close_action = e.target.value; commit("When I click the X"); } },
          [["quit", "Quit the app"], ["minimize", "Minimize to the taskbar"], ["tray", "Keep running in the tray"]].map(([v, l]) => el("option", { value: v, selected: (s.close_action || "quit") === v }, l)))),
        srow("Start with Windows", autostartSwitch(), "Opens in the tray"),
      ]),
      dockSettingsGroup(s, commit),
      touchSettingsGroup(s, commit),
    ] },
    { id: "updates", label: "Updates", status: () => {
      const st = S.release?.status;
      return st === "ready" ? ["Ready", "pos"] : st === "available" ? ["New version", "warn"] : st === "current" ? ["Up to date", "muted"] : null;
    }, draw: () => [releaseSection(s, commit), sgroup("About Bastion", [el("div", { class: "set-pad", style: "line-height:1.55;font-size:calc(13px * var(--ts, 1))" },
      el("p", { style: "margin:0 0 8px" }, "Bastion is a free, fan-made companion app for Star Citizen. It reads the game's Game.log, keybindings and telemetry, and never changes the game."),
      el("p", { style: "margin:0 0 8px" }, el("b", {}, "Your data: "), "everything Bastion reads from the game stays on this PC; the game's telemetry never leaves it. Social Tools are optional: if you sign in, Bastion's server keeps your profile, org, trade posts, messages and calendar events, and your org sees your in-game status and Game.log place only if you turn status sharing on. Bug reports are sent only when you choose, with your tokens, passphrases and personal details removed, to Bastion's server (kept 90 days) and the developer's private Discord channel."),
      el("p", { style: "margin:0 0 8px" }, el("b", {}, "Contact: "), "Report a bug in the sidebar, or an issue on Bastion's GitHub page, for support and privacy questions. To delete your Social Tools account and its data yourself: Social Tools › Sharing settings › Delete account."),
      el("p", { class: "faint", style: "margin:0" }, "Bastion is unofficial and independent. It is neither endorsed nor supported by Roberts Space Industries or Cloud Imperium Games. Star Citizen is a trademark of Cloud Imperium Games. Telemetry is read with CIG's official schema from the Star Citizen SDK, under the Star Citizen Developer Terms and Licence."),
      el("div", { class: "row", style: "gap:8px;justify-content:flex-start;margin-top:10px" },
        el("button", { class: "small", onclick: () => showLegal("cig-sdk-LICENSE.txt", "Star Citizen Developer Terms and Licence") }, "CIG's licence"),
        el("button", { class: "small", onclick: () => showLegal("cig-sdk-NOTICE.txt", "Star Citizen SDK notice") }, "CIG's notice")),
      LEGAL.name ? el("div", { class: "legal-box" }, el("b", {}, LEGAL.title), el("pre", {}, LEGAL.text || "Loading…")) : null)]), kofiSettingsGroup(s, commit)] },
    { id: "data", label: "Names & data", draw: () => [
      namesSection(),
      sgroup("Prices", [srow("UEX Corp API token", text("uex_token", "UEX token", "Only if lookups start failing", { type: "password", w: 260 }),
        "Market and ship prices come from uexcorp.space. A free token is under My Apps in your UEX account")]),
      sgroup("Pictures for offline use", [offlinePicturesRow()], "Saves every item and ship picture so they show without internet. Pictures from the Star Citizen Wiki; they belong to Cloud Imperium Games."),
      sgroup("Saved files", [srow("Wiki pictures and lists", picturesRow(), "Downloaded again when needed")]),
    ] },
    { id: "problems", label: "Recent problems", status: () => (PROB.count ? [String(PROB.count), "warn"] : null), draw: () => [problemsSection()] },
    { id: "help", label: "Help & diagnostics", draw: () => [
      sgroup("Help", [srow("Tour of Bastion", el("button", { onclick: () => startTour() }, "Replay the tour"), "Two minutes: setup, then a look around")]),
      diagnosticsSection(s),
      aboutSection(),
    ] },
    { id: "advanced", label: "Advanced", draw: () => {
      const raw = el("pre", { class: "raw" }, "Press Refresh to see what the game is sending right now.");
      return [
        sgroup("", [
          srow("Game.log location", text("game_log_path", "Game.log location", "Next to the game", { w: 320, mono: true }), "Only if your Game.log isn't in the game folder"),
          srow("Telemetry address", text("grpc_addr", "Telemetry address", "http://127.0.0.1:2942", { w: 240, mono: true })),
          srow("Telemetry format file", text("schema_path", "Schema file", "The one from Setup", { w: 280, mono: true }), "A .protoset file, if you have one"),
          srow("Game version in the status bar", text("game_version", "Game version", S.state?.game?.patch ? `${S.state.game.patch} (from Game.log)` : "e.g. 4.10.3", { w: 200 }), "Only if Game.log shows the wrong one"),
        ], "For when a game patch changes things. You shouldn't need these."),
        sgroup("Telemetry inspector", [
          srow("What the game is sending", el("button", { onclick: async () => { raw.textContent = JSON.stringify(await call("get_raw_telemetry"), null, 2); } }, "Refresh"), "Handy when a patch renames fields"),
          el("div", { style: "padding:0 0 12px" }, raw)]),
      ];
    } },
  ];
  if (canAdmin()) CATS.push({ id: "admin", label: "Admin", badge: "Only you", draw: () => [adminSection(), updatesCard(s, commit)].filter(Boolean) });

  // One scrolling page: every section in order, a live index on the left,
  // filters for "Changed from default" and "Needs you", and a filter box.
  const GROUPS = [["Look & feel", ["look", "nav", "sounds"]], ["In the game", ["overlay", "streamer", "afk", "mining", "window"]],
    ["Data & accounts", ["data", "updates"]], ["Help", ["setup", "problems", "help", "advanced"]], ["Only you", ["admin"]]];
  const groupOf = {};
  for (const [g, ids] of GROUPS) for (const id of ids) groupOf[id] = g;
  const ORDER = GROUPS.flatMap(([, ids]) => ids).map((id) => CATS.find((c) => c.id === id)).filter(Boolean);
  for (const c of CATS) if (!ORDER.includes(c)) { ORDER.push(c); groupOf[c.id] = "More"; }
  // Which settings each section holds, to count what was changed from the defaults.
  const KEYS = { look: ["theme", "icon_follows_theme", "splash"], nav: ["nav_style", "nav_grid"], sounds: ["sounds"], overlay: ["overlay"], afk: ["afk"],
    mining: ["rs_scan"], streamer: ["streamer"], window: ["close_action", "dock", "touch"], data: ["handle", "alt_handles", "uex_token", "org_name"],
    updates: ["update_channel", "update_auto_download", "update_install_on_close"], setup: ["sc_path", "game_log_path", "telemetry_enabled", "gamelog_enabled"],
    advanced: ["grpc_addr", "schema_path", "channel_mode"] };
  const diffs = (a, b) => {
    if (a === b) return 0;
    if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a)) return Object.keys(b).reduce((n, k) => n + diffs(a[k], b[k]), 0);
    if (Array.isArray(a) && Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b) ? 0 : 1;
    if ((a == null || a === "") && (b == null || b === "")) return 0;
    return a === undefined ? 0 : 1;
  };
  const changed = (c) => { const d = S.ui.setDefaults; return d ? (KEYS[c.id] || []).reduce((n, k) => n + (k in d ? diffs(s[k], d[k]) : 0), 0) : 0; };
  const needsYou = (c) => (c.status ? c.status() : null)?.[1] === "warn";
  if (!S.ui.setDefaults) call("default_settings").then((d) => { S.ui.setDefaults = d; if (S.page === "settings") { drawNav(); drawFilters(); drawMain(); } }).catch(() => {});
  const F = () => S.ui.setFilter || "all";
  const shown = () => ORDER.filter((c) => F() === "changed" ? changed(c) > 0 : F() === "needs" ? needsYou(c) : true);

  const main = el("div", { class: "set-main set-one" });
  const navBox = el("nav", { class: "set-nav", "aria-label": "Settings sections" });
  const filters = el("div", { class: "set-filters", role: "group", "aria-label": "Show" });
  const secEls = {};
  const jump = (id) => { const e = secEls[id]; if (!e) return; S.ui.setCat = id; drawNav();
    main.scrollTo({ top: e.offsetTop - 12, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); };
  const drawNav = () => {
    const vis = new Set(shown().map((c) => c.id));
    let last = "";
    setKids(navBox, ORDER.filter((c) => vis.has(c.id)).map((c) => {
      const g = groupOf[c.id], head = g !== last ? el("div", { class: "set-gh" }, g) : null;
      last = g;
      const on = c.id === S.ui.setCat, st = c.status ? c.status() : null;
      return [head, el("button", { class: "set-cat" + (on ? " on" : ""), "aria-current": on ? "true" : null, onclick: () => jump(c.id) },
        setIcon(c.id), el("span", { class: "grow" }, c.label),
        st ? el("span", { class: "set-st " + st[1] }, st[0]) : c.badge ? el("span", { class: "badge amber" }, c.badge) : null)];
    }));
  };
  const drawFilters = () => {
    const nc = ORDER.filter((c) => changed(c) > 0).length, nn = ORDER.filter(needsYou).length;
    const b = (id, label, cls) => el("button", { class: "set-flt" + (cls ? " " + cls : "") + (F() === id ? " on" : ""), "aria-pressed": String(F() === id),
      onclick: () => { S.ui.setFilter = F() === id && id !== "all" ? "all" : id; drawNav(); drawFilters(); drawMain(); main.scrollTop = 0; } }, label);
    setKids(filters, b("all", "Everything"), b("changed", `Changed from default · ${nc}`), nn ? b("needs", `Needs you · ${nn}`, "warn") : null);
  };
  const drawMain = () => {
    const q = (S.ui.setQuery || "").trim().toLowerCase();
    const list = shown();
    const out = [];
    if (needs() && F() !== "needs" && !q) out.push(el("div", { class: "set-alert" }, el("b", {}, "Setup needs you"), el("span", { class: "grow" }, `${needs()} thing${needs() === 1 ? "" : "s"} to finish so Bastion can read the game`),
      el("button", { class: "small", onclick: () => jump("setup") }, "Go to Setup")));
    list.forEach((c, i) => {
      const body = el("div", { class: "set-sbody" }, c.draw());
      if (q) {
        const rows = [...body.querySelectorAll(".set-row")];
        const hit = c.label.toLowerCase().includes(q) || groupOf[c.id].toLowerCase().includes(q);
        let any = hit;
        if (!hit) for (const r of rows) { const m = r.textContent.toLowerCase().includes(q); r.hidden = !m; any = any || m; }
        if (!hit) body.querySelectorAll(".set-group").forEach((g) => { if (![...g.querySelectorAll(".set-row")].some((r) => !r.hidden)) g.hidden = true; });
        if (!any) return;
      }
      const n = body.querySelectorAll(".set-row, [role=radiogroup]").length, ch = changed(c), st = c.status ? c.status() : null;
      const prev = list[i - 1], next = list[i + 1];
      const sec = el("section", { class: "set-sec", id: "set-" + c.id, "aria-labelledby": "set-h-" + c.id },
        el("div", { class: "set-sh" },
          el("span", { class: "set-sh-ic" }, setIcon(c.id, 22)),
          el("div", {}, el("div", { class: "set-sh-g" }, groupOf[c.id]), el("h2", { id: "set-h-" + c.id }, c.label)),
          el("span", { class: "set-chip" }, `${n} setting${n === 1 ? "" : "s"}${ch ? ` · ${ch} changed` : ""}`),
          st && st[1] === "warn" ? el("span", { class: "set-chip warn" }, st[0]) : null,
          el("span", { class: "grow" }),
          prev && !q ? el("button", { class: "link set-sh-nav", onclick: () => jump(prev.id) }, "↑ " + prev.label) : null,
          next && !q ? el("button", { class: "link set-sh-nav", onclick: () => jump(next.id) }, next.label + " ↓") : null),
        body);
      secEls[c.id] = sec;
      out.push(sec);
    });
    if (!out.length) out.push(el("div", { class: "empty" }, q ? "Nothing matches. Try another word." : F() === "changed" ? "Everything is at its default." : "Nothing needs you."));
    setKids(main, el("div", { class: "set-page" }, out, el("div", { class: "set-end faint" }, "That's every setting")));
  };
  // The index follows the scroll.
  main.addEventListener("scroll", () => {
    S.ui.setScroll = main.scrollTop;
    const top = main.scrollTop + 40;
    let cur = null;
    for (const c of shown()) { const e = secEls[c.id]; if (e && e.isConnected && e.offsetTop <= top) cur = c.id; }
    if (cur && cur !== S.ui.setCat) { S.ui.setCat = cur; drawNav(); }
  }, { passive: true });
  const search = el("input", { type: "search", placeholder: "Filter settings", "aria-label": "Filter settings", value: S.ui.setQuery || "",
    oninput: (e) => { S.ui.setQuery = e.target.value; drawMain(); main.scrollTop = 0; } });
  drawNav();
  drawFilters();
  drawMain();
  // Keep the place after a change redraws the page; jump when opened at a section.
  requestAnimationFrame(() => {
    if (S.ui.setJump && secEls[S.ui.setJump]) { main.scrollTop = secEls[S.ui.setJump].offsetTop - 12; S.ui.setCat = S.ui.setJump; drawNav(); }
    else if (S.ui.setScroll) main.scrollTop = S.ui.setScroll;
    S.ui.setJump = null;
  });
  return el("div", { class: "set-wrap" },
    el("aside", { class: "set-side" },
      el("h1", {}, "Settings"),
      el("label", { class: "set-search" }, setIcon("search", 15), search),
      navBox,
      el("div", { class: "set-foot" }, el("div", {}, `Bastion ${S.version || ""}`), savedAt)),
    el("div", { class: "set-col" }, filters, main));
}

function autostartSwitch() {
  let b;
  b = switchEl(false, "Start with Windows", async (v) => {
    b.disabled = true;
    try {
      const on = await call("set_autostart", { on: v });
      b.setAttribute("aria-checked", String(!!on)); b.classList.toggle("on", !!on);
      toast(on ? "Bastion will start with Windows, in the tray" : "Bastion won't start with Windows", "good");
    } catch (e) { b.setAttribute("aria-checked", String(!v)); b.classList.toggle("on", !v); toast(String(e), "error"); }
    b.disabled = false;
  }, true);
  call("get_autostart").then((on) => { b.setAttribute("aria-checked", String(!!on)); b.classList.toggle("on", !!on); b.disabled = false; }).catch(() => {});
  return b;
}

function diagnosticsSection(s) {
  const btn = el("button", { class: "primary", onclick: async () => {
    btn.disabled = true; btn.textContent = "Exporting…";
    try { const path = await call("export_diagnostics"); toast("Saved " + path.split(/[\\/]/).pop() + " to your Downloads folder", "good"); }
    catch (e) { toast(String(e), "error"); }
    finally { btn.disabled = false; btn.textContent = "Export diagnostics"; }
  } }, "Export diagnostics");
  btn.classList.remove("primary");
  const privacy = sgroup("Privacy", [checkinRow(s || {})]);
  return [privacy, sgroup("Diagnostics", [
    srow("Report a bug", el("button", { class: "primary", onclick: openBugReport }, "Report a bug"), "Goes straight to the Bastion developer, no account needed. Your name, other players' names, IDs, IP addresses and your Windows user name are taken out of the logs first, and you can check them before sending"),
    myReportsRow(),
    srow("Something went wrong?", btn, "A zip in your Downloads folder with the app's log (last 7 days), update logs, crash info, your settings (UEX token removed) and the end of Game.log. Game.log has your handle and player ID, so share it with people you trust"),
    srow("App logs", el("button", { onclick: () => call("open_logs_folder") }, "Open logs folder")),
  ])];
}

// Report a bug: what happened, what's in it, what's taken out, a look at the
// cleaned log, then send it to Bastion's server (or save the zip instead).
// Report a bug opens in its own window in the app, so the player can click back
// to Bastion or the game to check something without losing what they typed.
// In a plain browser (the demo), or if the window can't open, it's a dialog.
function openBugReport(opts = {}) {
  if (!REPORT && T && !opts.inPage) {
    api.invoke("open_report_window").catch(() => openBugReport({ inPage: true }));
    return;
  }
  document.querySelector(".br-dlg")?.remove();
  const inWin = REPORT;
  const back = el("div", inWin ? { class: "br-dlg br-page" } : { class: "welcome-back br-dlg", role: "dialog", "aria-modal": "true", "aria-labelledby": "br-title" });
  const close = () => {
    if (inWin) { try { T?.window?.getCurrentWindow?.().close(); } catch {} return; }
    back.remove(); document.removeEventListener("keydown", onKey); document.removeEventListener("paste", onPaste);
  };
  // Cancel in the window asks first if something was typed, so nothing is lost by accident.
  const cancel = () => { if (inWin && (title.value.trim() || what.value.trim() || shots.length) && !confirm("Close without sending? What you typed will be lost.")) return; close(); };
  // Tell the main window (toast, refresh "Your reports"), then close this one.
  const done = (msg) => {
    if (inWin) { Promise.resolve(api.emit("bastion-report-done", { msg })).catch(() => {}).finally(close); return; }
    toast(msg, "good"); close();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  if (!inWin) {
    document.addEventListener("keydown", onKey);
    back.addEventListener("click", (e) => { if (e.target === back) close(); });
  }
  const card = el("div", { class: "welcome br-win" + (inWin ? " br-full" : "") });
  back.append(card);
  document.body.append(back);
  const title = el("input", { type: "text", maxlength: "120", placeholder: "e.g. Repair at Levski didn't show in Transactions", "aria-label": "What went wrong?", style: "width:100%" });
  const what = el("textarea", { rows: "5", maxlength: "4000", placeholder: "What were you doing? What did you expect to happen?", "aria-label": "What were you doing when it went wrong?" });
  const signedIn = !!(AUTH.status?.signed_in && !AUTH.status.needs_code);
  const logs = el("input", { type: "checkbox", checked: true });
  const named = el("input", { type: "checkbox", checked: false, disabled: !signedIn });
  const pre = el("pre", { class: "br-pre", tabindex: "0", "aria-label": "Cleaned Game.log" }, "Getting the logs ready…");
  const info = el("div", { class: "sub", style: "margin:0" }, "");
  const words = () => [title.value.trim(), what.value.trim()].filter(Boolean).join("\n\n");
  // Screenshots: Add screenshot, paste (Win+Shift+S then Ctrl+V) or drop.
  // Each is shrunk to 1920 px and saved as JPEG so reports stay small.
  const shots = [];
  let shrinking = 0; // pictures still being read, so four at once can't slip past three
  const shotRow = el("div", { class: "br-shots" });
  const shotCount = el("span", { class: "br-shot-count", "aria-live": "polite" });
  const picker = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/bmp", multiple: true, hidden: true,
    onchange: () => { for (const f of picker.files) addShot(f); picker.value = ""; } });
  const drawShots = () => {
    shotCount.textContent = shots.length ? `✓ ${shots.length} of 3 attached` : "";
    setKids(shotRow,
      shots.map((sh, i) => el("div", { class: "br-shot", title: `Screenshot ${i + 1} attached (${Math.round(sh.length * 0.75 / 1024)} KB)` },
        el("img", { src: "data:image/jpeg;base64," + sh, alt: `Screenshot ${i + 1}` }),
        el("span", { class: "br-shot-n", "aria-hidden": "true" }, String(i + 1)),
        el("button", { class: "br-shot-x", "aria-label": `Remove screenshot ${i + 1}`, title: "Remove", onclick: () => { shots.splice(i, 1); drawShots(); } }, "✕"))),
      shrinking ? el("div", { class: "br-shot br-shot-wait" }, "Adding…") : null,
      shots.length + shrinking < 3 ? el("button", { class: "br-shot-add", onclick: () => picker.click() }, el("b", {}, "+ Add screenshot"), el("small", { class: "faint" }, "or paste with Ctrl+V")) : null,
      picker);
  };
  async function addShot(blob) {
    if (!blob) return;
    if (!/^image\//.test(blob.type || "")) { toast(`${blob.name || "That file"} isn't a picture, so it wasn't added`, "error"); return; }
    if (shots.length + shrinking >= 3) { toast("Three screenshots at most", "error"); return; }
    shrinking++; drawShots();
    try {
      // Read it as a data: URL. The app's security rules allow data: pictures
      // but not blob: ones, so a blob: URL never loads in the app.
      const url = await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = bad; r.readAsDataURL(blob); });
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
      const k = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      let q = 0.85, data = "";
      do { data = c.toDataURL("image/jpeg", q).split(",")[1]; q -= 0.15; } while (data.length * 0.75 > 1.9 * 1024 * 1024 && q > 0.3);
      if (data.length * 0.75 > 1.9 * 1024 * 1024) { toast("That screenshot is too big even when shrunk", "error"); return; }
      shots.push(data);
      toast(`Screenshot ${shots.length} of 3 attached`, "good");
    } catch { toast("That image couldn't be read, so it wasn't added", "error"); }
    finally { shrinking--; drawShots(); }
  }
  function onPaste(e) {
    const items = [...(e.clipboardData?.items || [])].filter((it) => it.type.startsWith("image/"));
    if (!items.length) return;
    e.preventDefault();
    for (const it of items) addShot(it.getAsFile());
  }
  document.addEventListener("paste", onPaste);
  card.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.items || [])].some((i) => i.type.startsWith("image/"))) e.preventDefault(); });
  card.addEventListener("drop", (e) => { const fs = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith("image/")); if (fs.length) { e.preventDefault(); fs.forEach(addShot); } });
  drawShots();
  const save = el("button", { class: "ghost", onclick: async () => {
    save.disabled = true; save.textContent = "Saving…";
    try { const path = await call("export_bug_report", { what: words(), screenshots: shots }); done("Saved " + path.split(/[\\/]/).pop() + " to your Downloads folder."); }
    catch (e) { toast(String(e), "error"); save.disabled = false; save.textContent = "Save as a file instead"; }
  } }, "Save as a file instead");
  const send = el("button", { class: "primary", onclick: async () => {
    if (!title.value.trim()) { toast("Say what went wrong first", "error"); title.focus(); return; }
    if (shrinking) { toast("Still adding a screenshot: one moment", "error"); return; }
    send.disabled = true; send.textContent = "Sending…";
    try {
      const r = await call("send_bug_report", { title: title.value, details: what.value, includeLogs: logs.checked, withName: named.checked, screenshots: shots });
      const withShots = shots.length && !r.note ? ` with ${shots.length} screenshot${shots.length === 1 ? "" : "s"}` : "";
      MYREP.list = null;
      done(`Sent as report #${r.id}${withShots}. You'll see what happens to it under Settings › Help & diagnostics.${r.note ? " " + r.note : ""}`);
      render();
    } catch (e) { toast(String(e), "error"); send.disabled = false; send.textContent = "Send report"; }
  } }, "Send report");
  const chip = (t) => el("span", { class: "br-chip" }, t);
  setKids(card,
    el("div", { class: "row", style: "gap:10px" }, el("h2", { id: "br-title", class: "grow", style: "margin:0" }, "Report a bug"), inWin ? null : el("button", { class: "ghost small", "aria-label": "Close", onclick: close }, "✕")),
    el("p", { class: "sub" }, "Goes straight to the Bastion developer. No account needed. Your name and IDs are taken out of the logs first."),
    el("div", { class: "br-grid" },
      el("div", { class: "br-col" },
        el("label", { class: "br-l" }, el("b", {}, "What went wrong?"), title),
        el("label", { class: "br-l" }, el("b", {}, "What were you doing when it happened?"), what),
        el("div", { class: "br-l" }, el("div", { class: "row", style: "gap:8px;align-items:baseline" }, el("b", {}, "Screenshots (optional, up to 3)"), shotCount), shotRow,
          el("small", { class: "faint" }, "Sent as they are: crop or cover anything private first.")),
        el("div", { class: "br-opts" },
          el("label", { class: "br-opt" }, logs, el("span", {}, el("b", {}, "Include Bastion's logs and the end of Game.log"), el("small", { class: "faint" }, "Cleaned as listed below. Without them, bugs are much harder to find"))),
          el("label", { class: "br-opt" + (signedIn ? "" : " off") }, named, el("span", {}, el("b", {}, "Include my name so the developer can reply"),
            el("small", { class: "faint" }, signedIn ? "Off: the report is anonymous. You still see its status here either way" : "Sign in to Social Tools to include your name. Anonymous reports still show their status here")))),
        el("div", {}, el("b", {}, "Included"),
          el("ul", { class: "br-list" }, el("li", {}, "Bastion's log (last 7 days), without its telemetry lines"), el("li", {}, "The end of Game.log (last 3,000 lines)"), el("li", {}, "Bastion and game versions"), el("li", {}, "Settings, with tokens, names and folders removed"), el("li", {}, "Up to 6 pictures of your RS scan window, from times it couldn't read the number (only that small box, with the logs)"))),
        el("div", {}, el("b", {}, "Taken out"), el("div", { class: "br-chips" },
          chip("Your handle → Player"), chip("Player and account IDs"), chip("Other players → Player2, Player3…"), chip("Windows user name"), chip("IP addresses"), chip("Your org's name"), chip("Emails and login tokens"), chip("UEX token"), chip("Discord IDs"), chip("Anything from the game's telemetry: aUEC, ship, shields, location")))),
      el("div", { class: "br-col", style: "min-width:0" },
        el("div", { class: "row", style: "justify-content:space-between" }, el("b", {}, "Preview"), info),
        pre,
        el("div", { class: "sub", style: "margin:0" }, "This is the end of Game.log as it will be sent. Have a scroll first."))),
    el("div", { class: "row", style: "justify-content:flex-end;gap:8px;margin-top:14px" },
      el("span", { class: "faint grow", style: "font-size:calc(12px * var(--ts, 1))" }, "Up to 5 reports an hour. Stored privately and deleted after 90 days."),
      el("button", { class: "ghost", onclick: cancel }, "Cancel"), save, send));
  title.focus();
  call("bug_report_preview").then((p) => {
    pre.textContent = p.game_log || "(Game.log is empty or wasn't found)";
    pre.scrollTop = pre.scrollHeight;
    info.textContent = `${fmt(p.game_log_lines || 0)} lines · ${fmt(p.replaced || 0)} names and numbers taken out`;
  }).catch((e) => { pre.textContent = "Couldn't read the logs: " + e; });
}

function aboutSection() {
  return sgroup("About", [el("div", { class: "set-pad set-sub", style: "line-height:1.7" },
    el("div", { style: "color:var(--text);font-weight:600" }, `Bastion ${S.version ? "v" + S.version : ""}`),
    "Item and armor names, item and ship pictures: Star Citizen Wiki API (api.star-citizen.wiki).", el("br"),
    "Pictures are the property of Cloud Imperium Games, shown here for fan use.", el("br"),
    "Prices, shops and ships for sale: UEX Corp (uexcorp.space).", el("br"),
    "Default keybinds: names and keys as Star Citizen's own keybindings screen shows them; driving keys from the Star Citizen Wiki, Guide:Controls (starcitizen.tools, CC BY-SA 4.0).", el("br"),
    "Wikelo contracts and what they need: Star Citizen Wiki, Wikelo page (starcitizen.tools, CC BY-SA 4.0).", el("br"),
    "Fan-made and free. Not affiliated with Cloud Imperium Games or Roberts Space Industries.")]);
}

// ---------------------------------------------------------------------------
// Touch screen button (title bar). The first click asks
// which display; after that a click opens or closes it. Right-click: the menu.
// ---------------------------------------------------------------------------
function touchButton(on) {
  const b = $("#touch-btn");
  if (!b) return;
  b.classList.toggle("active", on);
  b.classList.toggle("touch-on", on);
  b.title = on ? "Touch screen is open. Click to close it (right-click for options)" : "Touch screen: a full-screen cockpit on another display (right-click for options)";
}
async function touchClick(btn, menu) {
  const st = await call("get_settings").catch(() => null);
  if (!st) return;
  if (!menu && st.touch?.monitor) return api.invoke("toggle_touch").catch((e) => { toast(String(e), "error"); touchMenu(btn, st); });
  touchMenu(btn, st);
}
const monLabel = (m) => `${m.label} · ${m.width} × ${m.height}${m.scale && m.scale !== 1 ? ` · ${Math.round(m.scale * 100)}%` : ""}`;
const monNote = (m) => [m.main_here ? "Bastion is on this one" : m.primary ? "Main display" : "", m.width / m.height >= 2.2 ? "Short and wide, like a touch strip" : m.height > m.width ? "Upright" : ""].filter(Boolean).join(" · ");
async function touchMenu(btn, st) {
  document.querySelector(".touch-pop")?.remove();
  const mons = await call("list_monitors").catch(() => []);
  const t = { ...(st.touch || {}) };
  let pick = mons.find((m) => m.id === t.monitor) || mons.find((m) => !m.main_here && m.width / m.height >= 2.2) || mons.find((m) => !m.main_here) || mons[0];
  const pop = el("div", { class: "touch-pop", role: "dialog", "aria-label": "Touch screen" });
  const close = () => { pop.remove(); document.removeEventListener("mousedown", away, true); };
  const away = (e) => { if (!pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close(); };
  const draw = () => {
    const xs = mons.map((m) => m.x), ys = mons.map((m) => m.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const maxX = Math.max(...mons.map((m) => m.x + m.width)), maxY = Math.max(...mons.map((m) => m.y + m.height));
    const k = Math.min(380 / Math.max(1, maxX - minX), 96 / Math.max(1, maxY - minY));
    setKids(pop,
      el("div", { class: "tp-head" }, el("b", {}, "Touch screen"), el("span", { class: "faint" }, "A full-screen cockpit you can tap")),
      mons.length ? [
        el("div", { class: "label" }, "Show it on"),
        el("div", { class: "tp-map", style: `height:${Math.round((maxY - minY) * k) + 8}px` }, mons.map((m, i) => el("button", { class: "tp-mon" + (m === pick ? " on" : ""), title: monLabel(m),
          style: `left:${Math.round((m.x - minX) * k)}px;top:${Math.round((m.y - minY) * k)}px;width:${Math.max(18, Math.round(m.width * k) - 3)}px;height:${Math.max(14, Math.round(m.height * k) - 3)}px`,
          onclick: () => { pick = m; draw(); } }, String(i + 1)))),
        mons.map((m) => el("button", { class: "tp-row" + (m === pick ? " on" : ""), onclick: () => { pick = m; draw(); } }, el("span", { class: "tp-radio" }),
          el("span", { class: "grow" }, el("b", {}, monLabel(m)), monNote(m) ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, monNote(m)) : null))),
        el("div", { class: "row", style: "justify-content:space-between;margin-top:4px" }, el("span", {}, "Open when Bastion starts"),
          switchEl(!!t.auto_open, "Open when Bastion starts", (v) => { t.auto_open = v; })),
        el("div", { class: "row", style: "gap:8px;margin-top:6px" },
          el("button", { class: "primary grow", onclick: async () => {
            t.monitor = pick.id; t.monitor_size = `${pick.width}x${pick.height}`;
            try { await call("set_touch_settings", { touch: t }); await api.invoke("set_touch", { on: true }); close(); } catch (e) { toast(String(e), "error"); }
          } }, `Open on ${pick.label}`),
          st.touch?.monitor ? el("button", { onclick: () => { api.invoke("set_touch", { on: false }).catch(() => {}); close(); } }, "Close it") : null),
        el("button", { class: "tp-edit", onclick: () => openTouchEditor() }, "Edit layouts…"),
        el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));line-height:1.45" }, "Opens full screen there, with no title bar, and never takes the keyboard from the game. Tap ✎ Edit on it to change the layout. Hotkey: " + (t.hotkey || "Alt+Shift+T") + "."),
      ] : el("div", { class: "faint" }, "Couldn't list your displays."));
  };
  draw();
  document.body.append(pop);
  const r = btn.getBoundingClientRect();
  pop.style.top = Math.round(r.bottom + 6) + "px";
  pop.style.right = Math.max(8, Math.round(innerWidth - r.right - 60)) + "px";
  setTimeout(() => document.addEventListener("mousedown", away, true), 0);
}

// Settings › Window & touch screen › Touch screen.
// Ring dock: slim bar of ring icons over the game (its window is dock.html).
function dockSettingsGroup(s, commit) {
  s.dock = s.dock || {};
  const d = s.dock;
  const sel = el("select", { "aria-label": "Ring dock display", onchange: (e) => { d.monitor = e.target.value; commit("Ring dock display"); } }, el("option", { value: "" }, "Loading…"));
  call("list_monitors").then((mons) => {
    setKids(sel, el("option", { value: "", selected: !d.monitor }, "Main display"),
      mons.map((m) => el("option", { value: m.id, selected: m.id === d.monitor }, monLabel(m) + (monNote(m) ? ` (${monNote(m)})` : ""))));
  }).catch(() => setKids(sel, el("option", { value: d.monitor || "" }, d.monitor || "Main display")));
  const swD = (key, label, def) => switchEl(d[key] ?? def, label, (v) => { d[key] = v; commit(label); });
  const segD = (key, opts, label, def) => seg(opts, d[key] ?? def, (v) => { d[key] = v; commit(label); });
  const horiz = d.edge === "top" || d.edge === "bottom";
  return sgroup("Ring dock", [
    srow("Try it", el("button", { class: "primary", onclick: () => api.invoke("toggle_dock").catch((e) => toast(String(e), "error")) }, "Show / hide ring dock"), "Rings for quantum, your contract, refinery jobs and fuel, plus Bastion's search, over the game"),
    srow("Ring dock hotkey", el("input", { type: "text", value: d.hotkey ?? "Alt+Shift+P", placeholder: "e.g. Alt+Shift+P", "aria-label": "Ring dock hotkey", style: "width:180px",
      onchange: (e) => { d.hotkey = e.target.value; commit("Ring dock hotkey"); } }), "Shows or hides it, also while the game is in front"),
    srow("Edge", segD("edge", [["left", "Left"], ["right", "Right"], ["top", "Top"], ["bottom", "Bottom"]], "Ring dock edge", "right"), "Top and bottom lay the rings out in a row"),
    srow("Along the edge", segD("align", horiz ? [["start", "Left"], ["center", "Middle"], ["end", "Right"]] : [["start", "Top"], ["center", "Middle"], ["end", "Bottom"]], "Where along the edge", "center")),
    srow("Display", sel),
    srow("See-through bar", swD("see_through", "See-through bar", false), "Only the rings show, with no bar behind them"),
    srow("How solid", el("input", { type: "range", min: "30", max: "100", step: "5", value: String(d.opacity ?? 90), style: "width:200px", "aria-label": "How solid the ring dock is",
      onchange: (e) => { d.opacity = Number(e.target.value); commit("How solid the ring dock is"); } }), "The bar and the sections that open from it"),
    srow("Numbers under the rings", swD("hints", "Numbers under the rings", true)),
    srow("Media ring", segD("media", [["off", "Off"], ["music", "Spotify & YouTube Music"], ["any", "Any player"]], "Media ring", "music"),
      "Shows what's playing with the album cover, and play/pause, next and previous, using Windows' own media controls. YouTube Music in a browser tab counts as the browser, so it needs Any player"),
    srow("Keep empty rings", swD("keep_empty", "Keep empty rings", false), "Off: rings with nothing to show fold away (no contract, no refinery jobs, not in a ship)"),
    srow("Open by itself", swD("auto_open", "Open by itself", true), "Quantum opens when a jump starts, and alerts when something needs you; they fold back after 10 seconds"),
    srow("Keep it on top", swD("on_top", "Keep the ring dock on top", true)),
    srow("Open when Bastion starts", swD("open_at_start", "Open the ring dock when Bastion starts", false)),
  ], "Set Star Citizen to Borderless Windowed (Graphics › Window Mode) to see it over the game. It never takes focus from the game, except while you type in its search; Esc hands the keys back.");
}

function touchSettingsGroup(s, commit) {
  s.touch = s.touch || {};
  const t = s.touch;
  const sel = el("select", { "aria-label": "Touch screen display", onchange: (e) => {
    const m = (sel._mons || []).find((x) => x.id === e.target.value);
    t.monitor = m ? m.id : ""; t.monitor_size = m ? `${m.width}x${m.height}` : ""; commit("Touch screen display");
  } }, el("option", { value: "" }, "Loading…"));
  call("list_monitors").then((mons) => {
    sel._mons = mons;
    setKids(sel, el("option", { value: "", selected: !t.monitor }, "Not picked yet"),
      mons.map((m) => el("option", { value: m.id, selected: m.id === t.monitor }, monLabel(m) + (monNote(m) ? ` (${monNote(m)})` : ""))),
      t.monitor && !mons.some((m) => m.id === t.monitor) ? el("option", { value: t.monitor, selected: true }, `Not connected (${t.monitor_size || t.monitor})`) : null);
  }).catch(() => setKids(sel, el("option", { value: t.monitor || "" }, t.monitor || "Couldn't list displays")));
  const swT = (key, label) => switchEl(!!t[key], label, (v) => { t[key] = v; commit(label); });
  return sgroup("Touch screen", [
    srow("Display", sel, "Where the touch screen opens, full screen"),
    srow("Open when Bastion starts", swT("auto_open", "Open the touch screen when Bastion starts"), "Only if that display is connected"),
    srow("Close when the game closes", swT("close_with_game", "Close the touch screen when the game closes")),
    srow("Touch screen hotkey", el("input", { type: "text", value: t.hotkey ?? "Alt+Shift+T", placeholder: "e.g. Alt+Shift+T", "aria-label": "Touch screen hotkey", style: "width:180px",
      onchange: (e) => { t.hotkey = e.target.value; commit("Touch screen hotkey"); } }), "Shows or hides it, also while the game is in front"),
    srow("Layouts", el("button", { class: "primary", onclick: () => openTouchEditor() }, "Edit layouts"), "Build your own cockpit: action keys, info tiles and MFD screens, with the mouse"),
    srow("Try it", el("button", { onclick: () => api.invoke("toggle_touch").catch((e) => toast(String(e), "error")) }, "Show / hide touch screen")),
  ], "Layouts are edited here or on the touch screen itself (✎ Edit).");
}





// Download all pictures: size first, then progress with Cancel. Runs in the
// background, so leaving the page doesn't stop it.
function offlinePicturesRow() {
  const box = el("div", { class: "set-pad offpics", "aria-live": "polite" });
  const MB = (b) => (b / 1048576 >= 100 ? Math.round(b / 1048576) : (b / 1048576).toFixed(1)) + " MB";
  let timer = 0, asking = false;
  const stop = () => { clearInterval(timer); timer = 0; };
  async function draw() {
    if (!box.isConnected && timer) return stop();
    let p;
    try { p = await call("pictures_plan"); } catch (e) { return setKids(box, el("div", { class: "set-sub neg" }, String(e))); }
    const j = p.job || {};
    if (j.running) {
      if (!timer) timer = setInterval(draw, 1000);
      const pct = j.total ? Math.floor((j.done / j.total) * 100) : 0;
      return setKids(box,
        el("div", { class: "row", style: "justify-content:space-between" },
          el("b", {}, j.waiting_for_list ? "Getting the item list first…" : `Downloading… ${fmt(j.done)} of ${fmt(j.total)} pictures`),
          el("span", { class: "mono" }, `${MB(j.bytes)} · ${pct}%`)),
        el("div", { class: "vbar-track", style: "margin:10px 0", role: "progressbar", "aria-valuenow": String(pct), "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "Picture download" },
          el("i", { style: `width:${pct}%;background:var(--accent-main)` })),
        el("div", { class: "row", style: "justify-content:space-between" },
          el("span", { class: "set-sub", style: "margin:0" }, "4 at a time from the Star Citizen Wiki. You can keep using Bastion."),
          el("button", { onclick: async () => { await call("cancel_picture_download"); toast("Stopping after the pictures already on their way", "info"); } }, "Cancel")));
    }
    stop();
    const last = j.total ? el("div", { class: "set-sub" + (j.failed ? " warn" : " pos"), style: "margin:6px 0 0" },
      j.cancelled ? `Stopped after ${fmt(j.done - j.failed)} pictures.` : `Done: ${fmt(j.done - j.failed)} pictures saved (${MB(j.bytes)})${j.failed ? `, ${fmt(j.failed)} couldn't be downloaded` : ""}.`) : null;
    if (asking) {
      return setKids(box,
        el("div", {}, p.missing
          ? [el("b", {}, `${fmt(p.missing)} pictures to download, about ${MB(p.estimate_bytes)}.`), el("div", { class: "set-sub" }, `${fmt(p.total - p.missing)} you already have are skipped.${p.catalog_ready ? "" : " The item list downloads first, so the count may grow."}`)]
          : el("b", {}, "You already have every picture Bastion knows about.")),
        el("div", { class: "row", style: "gap:8px;margin-top:10px" },
          p.missing || !p.catalog_ready ? el("button", { class: "primary", onclick: async () => { asking = false; try { await call("download_all_pictures"); } catch (e) { toast(String(e), "error"); } draw(); } }, "Download") : null,
          el("button", { class: "ghost", onclick: () => { asking = false; draw(); } }, p.missing ? "Not now" : "OK")));
    }
    setKids(box,
      el("div", { class: "row", style: "justify-content:space-between;gap:12px" },
        el("span", { class: "set-sub", style: "margin:0" }, `${fmt(p.total - p.missing)} of ${fmt(p.total)} pictures saved · ${MB(p.saved_bytes)}`),
        el("button", { class: "primary", onclick: () => { asking = true; draw(); } }, "Download all pictures")),
      last);
  }
  draw();
  return box;
}

function picturesRow() {
  const info = el("span", { class: "sub", style: "margin:0" }, "Saved pictures: …");
  const upd = () => Promise.all([call("pictures_size"), call("catalog_status").catch(() => null)]).then(([b, c]) => setKids(info,
    `Saved Wiki pictures: ${(b / 1048576).toFixed(1)} MB`,
    c ? ` · Weapon & armor list: ${c.running ? `downloading… ${fmt(c.items)} so far` : c.fetched_at ? `${fmt(c.items)} entries, updated ${ago(c.fetched_at * 1000)}` : "not downloaded yet"}` : "")).catch(() => setKids(info, ""));
  upd();
  return el("div", { class: "row" }, info,
    el("button", { class: "small ghost", onclick: async () => {
      const n = await call("clear_pictures"); PICS.clear(); toast(`Deleted ${n} saved picture${n === 1 ? "" : "s"}. They download again when needed.`, "good"); upd();
    } }, "Clear"));
}

// ---------------------------------------------------------------------------
// Updates (from a new zip in Downloads)
// ---------------------------------------------------------------------------
async function checkUpdate() {
  try { S.update = await api.invoke("check_update"); } catch { S.update = null; }
  return S.update;
}

// ---------------------------------------------------------------------------
// Updater window: the update builds in the background while the app stays
// open; the app closes itself only for the few seconds the install takes.
// ---------------------------------------------------------------------------
const UPD = { open: false, timer: null, details: false, quitting: false, last: null };
const SHIELD = '<svg width="18" height="18" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 2l12 4v9c0 7.5-5.2 12.8-12 15C9.2 27.8 4 22.5 4 15V6z" fill="#13213c" stroke="#4c8df6" stroke-width="1.6"/><path d="M6.5 20h19" stroke="#d23545" stroke-width="2.2"/><path d="M16 8.5l1.9 3.9 4.3.6-3.1 3 .7 4.3-3.8-2-3.8 2 .7-4.3-3.1-3 4.3-.6z" fill="#e6ecf5"/></svg>';

async function startUpdate() {
  const u = S.update;
  if (!u?.zip) return;
  try { await call("run_update", { zip: u.zip }); }
  catch (e) { toast(String(e), "error"); return; }
  UPD.open = true; UPD.details = false; UPD.quitting = false; UPD.last = null;
  drawUpdater();
  pollUpdate();
}

function pollUpdate() {
  clearTimeout(UPD.timer);
  call("update_status").then((st) => {
    if (st) UPD.last = st;
    const state = UPD.last?.state;
    if (state === "installing" && !UPD.quitting) {
      UPD.quitting = true;
      if (!UPD.open) toast("Installing the update. Bastion will reopen in a moment.", "good");
      drawUpdater();
      setTimeout(() => call("quit_for_update"), 1500);
      return;
    }
    if (UPD.open) drawUpdater();
    if (state === "failed") { if (!UPD.open) toast("The update didn't finish. Open Settings › Updates to see why.", "error"); return; }
    UPD.timer = setTimeout(pollUpdate, 700);
  }).catch(() => { UPD.timer = setTimeout(pollUpdate, 1500); });
}

function updWindow(title, body, footer, closable) {
  const head = el("div", { class: "upd-bar" });
  head.innerHTML = SHIELD; // fixed markup above
  head.append(el("span", { class: "grow" }, title));
  if (closable) head.append(el("button", { class: "upd-x", "aria-label": "Close", onclick: closeUpdater }, "✕"));
  return el("div", { class: "upd-back" }, el("div", { class: "upd-win", role: "dialog", "aria-modal": "true", "aria-label": title }, head,
    el("div", { class: "upd-body" }, body), footer ? el("div", { class: "upd-foot" }, footer) : null));
}
function closeUpdater() { UPD.open = false; document.querySelector(".upd-back")?.remove(); }

function updStep(state, label, extra) {
  return el("div", { class: "upd-step " + state },
    el("span", { class: "upd-dot" }, state === "done" ? "✓" : state === "now" ? el("span") : ""),
    el("div", { class: "grow" }, el("div", { class: "upd-label" }, label), extra || null));
}

function drawUpdater() {
  document.querySelector(".upd-back")?.remove();
  if (!UPD.open) return;
  const st = UPD.last || { state: "running", step: 0, steps: [] };
  const steps = st.steps && st.steps.length ? st.steps : ["Found the update", "Unpacked the new files", "Checking the build tool", "Building the app", "Installing", "Opening the new version"];
  const ver = st.version || S.update?.available || "";
  const tail = (st.tail || []).join("\n");
  const logBox = UPD.details ? el("pre", { class: "upd-log" }, tail || "No log yet.") : null;
  let node;
  if (st.state === "failed") {
    node = updWindow("Bastion · Update",
      [el("div", { class: "upd-hero" }, el("span", { class: "upd-badge bad" }, "!"),
        el("div", {}, el("h2", {}, "The update didn't finish"), el("div", { class: "sub" }, `Nothing changed. Version ${S.update?.current || S.version || ""} still works as before.`))),
       el("div", { class: "upd-box" }, el("div", { class: "label" }, "What went wrong"), el("div", { style: "white-space:pre-line" }, st.error || "Unknown problem."),
         el("div", { class: "sub", style: "margin:4px 0 0" }, "The full log is saved with the app's other logs.")),
       logBox],
      [el("button", { onclick: () => { navigator.clipboard?.writeText(`${st.error || ""}\n\n${tail}`); toast("Copied the log", "good"); } }, "Copy log"),
       el("button", { onclick: () => call("open_logs_folder") }, "Open log folder"),
       el("button", { onclick: () => { UPD.details = !UPD.details; drawUpdater(); } }, UPD.details ? "Hide details" : "Show details"),
       el("span", { class: "grow" }),
       el("button", { class: "primary", onclick: () => startUpdate() }, "Try again")], true);
  } else {
    const cur = st.state === "installing" ? 4 : Math.max(0, Math.min(steps.length - 1, st.step || 0));
    const pct = Math.max(0, Math.min(100, st.pct || 0));
    const bar = (i) => i === 3 && cur === 3
      ? el("div", { class: "upd-prog" }, el("div", { class: "upd-track" }, el("div", { class: "upd-fill", style: `width:${pct}%` })),
          el("div", { class: "upd-meta" }, el("span", { class: "grow" }, st.phase ? "Now: " + st.phase : "Starting the build…"), el("span", {}, pct + "%")))
      : null;
    node = updWindow("Bastion · Update",
      [el("div", {}, el("h2", {}, ver ? `Updating to ${ver}` : "Updating"),
         el("div", { class: "sub" }, st.state === "installing" ? "Installing now. Bastion will close and reopen by itself." : "Keep using the app while it builds. Star Citizen isn't touched.")),
       el("div", { class: "upd-steps" }, steps.map((label, i) => updStep(i < cur ? "done" : i === cur ? "now" : "todo", label, bar(i)))),
       logBox],
      st.state === "installing" ? null : [
        el("a", { class: "link grow", onclick: () => { UPD.details = !UPD.details; drawUpdater(); } }, UPD.details ? "Hide details" : "Show details"),
        el("button", { onclick: () => { closeUpdater(); toast("The update keeps going in the background. The app restarts when it's ready.", "good"); } }, "Run in background")],
      false);
  }
  document.body.append(node);
}

async function showWhatsNew() {
  const w = await call("finished_update").catch(() => null);
  if (!w || !w.version) return;
  UPD.open = true;
  const node = updWindow("Bastion · Update",
    [el("div", { class: "upd-hero" }, el("span", { class: "upd-badge good" }, "✓"),
      el("div", {}, el("h2", {}, `Updated to ${w.version}`),
        el("div", { class: "sub" }, w.freed ? `Cleaned up ${w.freed} of old build files.` : "Here's what this build changed."))),
     (w.notes || []).length ? el("div", { class: "upd-box" }, el("div", { class: "label" }, "What's new"), el("ul", {}, w.notes.map((n) => el("li", {}, n)))) : null,
     // Versions skipped over since the last notes shown.
     ...(w.earlier || []).filter((e) => (e.notes || []).length).map((e) => el("details", { class: "upd-box" },
       el("summary", { class: "label" }, `Also new since your last update · ${e.version}`), el("ul", {}, e.notes.map((n) => el("li", {}, n)))))],
    [el("span", { class: "grow" }),
     (() => {
       // The oldest version this update covers: the last notes shown were before it.
       const from = (w.earlier || []).map((e) => e.version).concat(w.version).sort(verCmp)[0];
       const prev = w.from || TOUR_NEW.map((t) => t.v).filter((v) => verCmp(v, from) < 0).pop() || null;
       const steps = tourNewSteps(prev, w.version);
       return steps.length ? el("button", { onclick: () => { closeUpdater(); startTour({ steps }); } }, "Show me what's new") : null;
     })(),
     el("button", { class: "primary", onclick: closeUpdater }, "Got it")], true);
  document.body.append(node);
}

function updateBanner() {
  if (!canAdmin()) return null;
  const u = S.update;
  if (!u?.available) return null;
  return el("div", { class: "update-banner" },
    el("div", { class: "update-icon" }, "↑"),
    el("div", { class: "grow" },
      el("div", { style: "font-weight:700" }, `Version ${u.available} is ready to install`),
      el("div", { class: "sub", style: "margin:0" }, u.problem || `You're on ${u.current}. Found in your Downloads folder.`)),
    el("button", { class: "primary", disabled: !!u.problem, onclick: startUpdate }, "Update now"));
}

// ---------------------------------------------------------------------------
// Updates from GitHub releases (everyone): banner + Settings › Updates.
// The core sends "release" events as it checks and downloads.
// ---------------------------------------------------------------------------
const relAgo = (ts) => { if (!ts) return ""; const m = Math.round((Date.now() / 1000 - ts) / 60); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
async function releaseInstall() {
  try { await call("release_install"); } catch (e) { toast(String(e), "error"); }
}
function releaseBanner() {
  const r = S.release;
  if (!r || !["available", "downloading", "ready"].includes(r.status)) return null;
  const ready = r.status === "ready";
  return el("div", { class: "update-banner", role: "status" },
    el("div", { class: "update-icon" }, "↓"),
    el("div", { class: "grow" },
      el("div", { style: "font-weight:700" }, ready ? `Bastion ${r.version} is ready to install` : r.status === "downloading" ? `Downloading Bastion ${r.version}… ${Math.round(r.progress || 0)}%` : `Bastion ${r.version} is available`),
      el("div", { class: "sub", style: "margin:0" }, ready ? "Downloaded and checked. Restarting takes a few seconds; your data is kept." : "It downloads in the background.")),
    el("button", { class: "ghost", onclick: () => goSettings("updates") }, "What's new"),
    ready ? el("button", { class: "primary", onclick: releaseInstall }, "Restart to update")
      : r.status === "available" ? el("button", { class: "primary", onclick: () => call("release_download").catch((e) => toast(String(e), "error")) }, "Download") : null);
}
function releaseSection(s, commit) {
  const r = S.release || { status: "idle" };
  const line = {
    off: "Updates aren't set up in this build.",
    idle: "Not checked yet.",
    checking: "Checking…",
    current: `You're up to date · checked ${relAgo(r.checked_at)}`,
    available: `Version ${r.version} is available.`,
    downloading: `Downloading version ${r.version}… ${Math.round(r.progress || 0)}%`,
    ready: `Version ${r.version} is downloaded and ready.`,
    installing: "Installing…",
    error: `Couldn't check for updates. ${r.error || "Something went wrong."} Bastion tries again every 15 minutes and when you open the Dashboard${r.checked_at ? " · last tried " + relAgo(r.checked_at) : ""}.`,
  }[r.status] || "";
  const seg = (key, opts) => el("div", { class: "seg", role: "group", "aria-label": "Which versions" }, opts.map(([v, label]) =>
    el("button", { class: s[key] === v ? "on" : "", "aria-pressed": String(s[key] === v), onclick: (e) => {
      s[key] = v; commit("Which versions");
      e.currentTarget.parentElement.querySelectorAll("button").forEach((b) => { const on = b === e.currentTarget; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
    } }, label)));
  const sw = (key, label) => switchEl(s[key] !== false, label, (v) => { s[key] = v; commit(label); });
  const action = r.status === "ready" ? el("button", { class: "primary", onclick: releaseInstall }, "Restart to update")
    : r.status === "available" ? el("button", { class: "primary", onclick: () => call("release_download").catch((e) => toast(String(e), "error")) }, "Download")
    : el("button", { class: r.status === "error" ? "primary" : "", disabled: r.status === "off" || r.status === "checking" || r.status === "downloading", onclick: () => call("release_check").then((v) => { S.release = v; refresh(["settings"]); }).catch((e) => toast(String(e), "error")) }, r.status === "error" ? "Check again" : "Check now");
  return el("div", { id: "release-card" },
    sgroup("", [
      el("div", { class: "set-row" },
        el("div", { class: "set-l" }, el("div", { style: "font-size:calc(18px * var(--ts, 1));font-weight:700" }, `Version ${r.current || S.version || "?"}`),
          el("div", { class: "set-sub " + (r.status === "error" ? "neg" : r.status === "ready" ? "pos" : "") }, line),
          r.status === "downloading" ? el("div", { class: "vbar-track", style: "margin-top:8px" }, el("i", { style: `width:${r.progress || 0}%;background:var(--accent-main)` })) : null),
        el("div", { class: "set-c" }, action)),
      r.status === "off" && canAdmin() ? el("div", { class: "set-sub", style: "padding:0 0 12px" }, "Admin: paste the update key's public half into src-tauri/updater-pubkey.txt and build a release to turn updates on.") : null,
    ]),
    sgroup("How", [
      srow("Download updates by themselves", sw("update_auto_download", "Download updates by themselves"), "Quietly, in the background"),
      srow("Install when I close Bastion", sw("update_install_on_close", "Install when I close Bastion"), "If you don't restart now, it installs next time Bastion closes, never mid-game"),
      srow("Which versions", seg("update_channel", [["stable", "Stable"], ["beta", "Beta"]]), "Beta gets new things first, and the odd bug"),
      srow("Every version", el("button", { onclick: () => call("open_releases_page").catch((e) => toast(String(e), "error")) }, "Open GitHub"), "Every update is signed; Bastion won't install one that doesn't match"),
    ]));
}

// The in-game overlay: changes save straight away so the test buttons show them.
const OVERLAY_NEWER = [
  ["contract_new", "Contract accepted", "Works on Live too (from Game.log)"],
  ["objective", "Contract objective done", "Works on Live too (from Game.log)"],
  ["crimestat", "CrimeStat goes up or down", ""],
  ["shield_face", "A shield face goes down", ""],
  ["hull_low", "Hull drops below 25%", ""],
  ["master_mode", "Ship switches NAV / SCM / Stealth", ""],
  ["gear_down", "Landing gear still down after take-off", "Once you're flying faster than 30 m/s for 10 seconds with the gear out"],
];
const OVERLAY_SOCIAL = [
  ["reminder", "Event reminder (30 min before)", ""],
  ["event_moved", "An event moved, got a date, or was cancelled", ""],
  ["trade_msg", "New trade message (never shows the text)", ""],
  ["friend_req", "Friend request", ""],
  ["join_req", "Someone asks to join your org (org admins)", ""],
  ["friend_online", "A friend comes online", ""],
  ["party_req", "A friend asks you to party up", ""],
  ["party_yes", "A friend says yes to your party request", ""],
];
const OVERLAY_KINDS = [
  ["blueprint", "Blueprint received", ""],
  ["wanted", "A wanted blueprint drops", ""],
  ["set_done", "Armor set completed", ""],
  ["money", "aUEC in or out", "money_min"],
  ["refinery", "Refinery job ready", ""],
  ["timer", "One of your timers finishes", "Set them in Pilot › Timers & Calculator or on the touch screen"],
  ["kills", "Kills and deaths", ""],
  ["armistice", "Entered or left Armistice", ""],
  ["quantum", "Quantum jump arrived", ""],
  ["hourly", "Every hour played", ""],
  ["update", "A Bastion update is ready", ""],
  ["helmet", "Helmet reminder (no helmet on, or it's on your hip)", ""],
  ["rs_scan", "RS scan result (beta; set up in Settings › Mining)", ""],
];
function overlayCard(s) {
  const o = s.overlay = { events: {}, ...(s.overlay || {}) };
  let t = 0;
  const save = (now) => {
    clearTimeout(t);
    t = setTimeout(() => call("set_overlay", { overlay: o }).then((v) => { if (v) Object.assign(o, v); }).catch((e) => toast(String(e), "error")), now ? 0 : 350);
  };
  const box = el("div", { id: "overlay-card" });
  // Changing where things go shows sample cards in the game for a few seconds.
  const showPlaces = () => setTimeout(() => call("overlay_test", { style: "positions" }).catch(() => {}), 450);
  const segO = (key, opts, label) => el("div", { class: "seg", role: "group", "aria-label": label }, opts.map(([v, l]) =>
    el("button", { class: String(o[key]) === String(v) ? "on" : "", "aria-pressed": String(String(o[key]) === String(v)), onclick: () => { o[key] = v; save(true); draw(); if (key === "corner") showPlaces(); } }, l)));
  const PLACE = { "top-left": "top left", "top-right": "top right", "bottom-left": "bottom left", "bottom-right": "bottom right", "top-center": "top centre", "bottom-center": "bottom centre" };
  const barPlace = () => (o.bar_at && o.bar_at !== "auto") ? o.bar_at : o.corner === "bottom-left" ? "bottom-right" : "bottom-left";
  // A small picture of the screen: where cards and the session bar go.
  const placePreview = () => {
    const pos = (p) => [p.startsWith("top") ? "top:7%" : "bottom:7%", p.endsWith("left") ? "left:4%" : p.endsWith("right") ? "right:4%" : "left:30%"].join(";");
    const c = o.corner || "top-right";
    const box = (h) => el("div", { style: `height:${h}px;background:var(--red-soft);border:1px solid var(--red);border-radius:4px` });
    return el("div", { class: "ov-place", role: "img", "aria-label": `Preview: cards at ${PLACE[c]}${o.session_bar ? ", session bar at " + PLACE[barPlace()] : ""}` },
      el("div", { style: `position:absolute;width:34%;display:flex;flex-direction:${c.startsWith("top") ? "column" : "column-reverse"};gap:4px;${pos(c)}` }, box(18), box(13)),
      o.session_bar ? el("div", { style: `position:absolute;width:40%;height:10px;background:var(--green-soft);border:1px solid var(--green);border-radius:99px;${pos(barPlace())}` }) : null);
  };

  const swO = (key, label) => switchEl(!!o[key], label, (v) => { o[key] = v; save(true); draw(); });
  const keyProblem = el("div", { class: "set-sub neg", role: "status", hidden: true, style: "padding:0 0 10px" });
  const checkKey = () => call("overlay_hotkey_problem").then((m) => { keyProblem.hidden = !m; keyProblem.textContent = m || ""; }).catch(() => {});
  setTimeout(checkKey, 300);
  function draw() {
    const kindRow = ([k, label, hint]) => srow(label,
      el("select", { "aria-label": label, onchange: (e) => { o.events[k] = e.target.value; save(true); } },
        [["default", "Default style"], ["card", "Card"], ["compact", "Compact"], ["banner", "Banner"], ["off", "Off"]].map(([v, l]) => el("option", { value: v, selected: (o.events[k] || "default") === v }, l))), hint || undefined);
    const social = OVERLAY_SOCIAL.map(kindRow);
    const newer = [
      srow("Quantum countdown", el("select", { "aria-label": "Quantum countdown", onchange: (e) => { o.quantum_style = e.target.value; o.quantum_countdown = true; save(true); } },
        [["top", "Bar at the top"], ["card", "Card"], ["compact", "Compact"], ["banner", "Banner"], ["off", "Off"]].map(([v, l]) => el("option", { value: v, selected: (o.quantum_style || (o.quantum_countdown === false ? "off" : "top")) === v }, l))),
        "Time and distance left, for the whole jump"),
      ...OVERLAY_NEWER.map(kindRow),
      srow("FPS and ping strip", switchEl(!!o.perf_strip, "FPS and ping strip", (v) => { o.perf_strip = v; save(true); }), "Small, top-left. Needs \"Game Telemetry Debug Info: Yes\" in the game"),
      srow("Wait while a menu is open", switchEl(o.wait_in_menus !== false, "Wait while a menu is open", (v) => { o.wait_in_menus = v; save(true); }), "Pop-ups show when you close the game's menu"),
    ];
    const kinds = OVERLAY_KINDS.map(([k, label, extra]) => srow(label,
      el("select", { "aria-label": label, onchange: (e) => { o.events[k] = e.target.value; save(true); } },
        [["default", "Default style"], ["card", "Card"], ["compact", "Compact"], ["banner", "Banner"], ["off", "Off"]].map(([v, l]) => el("option", { value: v, selected: (o.events[k] || "default") === v }, l))),
      extra === "money_min" ? el("span", {}, "Only amounts of ",
        el("input", { type: "number", min: "0", step: "500", value: String(o.money_min ?? 1000), style: "width:90px;height:26px;padding:0 6px", "aria-label": "Smallest amount to show",
          onchange: (e) => { o.money_min = Math.max(0, Number(e.target.value) || 0); save(true); } }), " aUEC or more") : null));
    setKids(box,
      sgroup("", [srow("Show pop-ups over the game", swO("on", "Show pop-ups over the game"), "A see-through window on top of Star Citizen. Clicks go straight through to the game; Bastion never hooks into the game itself")],
        o.on ? el("span", {}, el("b", {}, "Set Star Citizen to Borderless Windowed. "), "In Fullscreen the game covers every other window, so the overlay can't show (Graphics › Window Mode).") : null),
      o.on ? sgroup("Look and place", [
        srow("Default style", segO("style", [["card", "Card"], ["compact", "Compact"], ["banner", "Banner"]], "Default style")),
        srow("Cards and pills show at", segO("corner", [["top-left", "Top left"], ["top-right", "Top right"], ["bottom-left", "Bottom left"], ["bottom-right", "Bottom right"]], "Corner"), "Kills, blueprints, money and update cards. Sample cards show in the game for 5 seconds when you change it"),
        o.session_bar ? srow("Session bar shows at", el("select", { "aria-label": "Session bar position", onchange: (e) => { o.bar_at = e.target.value; save(true); draw(); showPlaces(); } },
          [["auto", "Auto: away from the cards"], ["top-left", "Top left"], ["top-center", "Top centre"], ["top-right", "Top right"], ["bottom-left", "Bottom left"], ["bottom-center", "Bottom centre"], ["bottom-right", "Bottom right"]]
            .map(([v, l]) => el("option", { value: v, selected: (o.bar_at || "auto") === v }, l))),
          (o.bar_at || "auto") === "auto" ? `A separate setting from the cards. Auto puts it at the ${PLACE[barPlace()]} right now` : "A separate setting from the cards") : null,
        el("div", { class: "set-row" }, el("div", { class: "set-l" }, el("div", {}, "Preview"), el("div", { class: "set-sub" }, el("span", { class: "ov-key red" }), "Cards ", o.session_bar ? [el("span", { class: "ov-key green" }), "Session bar"] : null)),
          el("div", { class: "set-c" }, placePreview(), el("button", { onclick: () => call("overlay_test", { style: "positions" }) }, "Show in game"))),
        srow("Banners show at", segO("banner_at", [["top", "Top centre"], ["bottom", "Bottom centre"]], "Banner position")),
        srow("Show each for", segO("seconds", [[4, "4 s"], [6, "6 s"], [10, "10 s"]], "How long")),
        srow("Size", segO("size", [["small", "Small"], ["medium", "Medium"], ["large", "Large"]], "Size")),
        srow("See-through", el("input", { type: "range", min: "40", max: "100", value: String(o.opacity || 90), style: "width:200px", "aria-label": "Opacity",
          oninput: (e) => { o.opacity = Number(e.target.value); save(); } })),
      ]) : null,
      o.on ? sgroup("Session bar and hotkey", [
        srow("Session bar", swO("session_bar", "Session bar"), "Play time, aUEC this session, where you are, Armistice"),
        ...(o.session_bar ? [
          srow("Clock on the session bar", swO("clock", "Clock on the session bar"), "Your PC's time, so you can see it without alt-tabbing"),
          ...(o.clock ? [
            srow("Clock format", segO("clock_format", [["auto", "Like Windows"], ["12", "12-hour"], ["24", "24-hour"]], "Clock format")),
            srow("Clock on the bar", segO("clock_pos", [["first", "First"], ["last", "Last"]], "Clock position")),
            srow("Also show UTC", swO("clock_utc", "Also show UTC"), "Handy for org events across time zones"),
            srow("Keep the bar up for the clock", swO("clock_keep", "Keep the bar up for the clock"), "In menus and loading screens too, when there's nothing else to show"),
          ] : []),
        ] : []),
        srow("Show or hide it", el("input", { value: o.hotkey || "", placeholder: "Alt+Shift+O", style: "width:160px", "aria-label": "Overlay hotkey",
          onchange: (e) => { o.hotkey = e.target.value.trim(); save(true); setTimeout(checkKey, 800); } }), "A hotkey that works while you play"),
        keyProblem,
        srow("Only while the game is in front", swO("game_front_only", "Only while the game is in front"), "Hides when you alt-tab away"),
      ]) : null,
      o.on ? sgroup("What it tells you, and how", kinds, "Each one can use any style or be turned off. \"Default style\" follows the style above.") : null,
      o.on ? sgroup("From the newer telemetry", newer, S.state?.snapshot?.crime_stat != null || S.state?.snapshot?.game ? "Your game sends these." : "Newer game versions (the PTU now) send these. On Live they stay quiet until it does.") : null,
      o.on ? sgroup("Social Tools alerts", [...social, srow("Try one", el("button", { onclick: () => ovSocial("trade_msg", "New message from NovaHex", "Your post: Laranite", "Message: NovaHex", "Laranite") }, "Show a sample"))],
        socialOpen() && AUTH.status?.signed_in ? "Bastion checks about once a minute, also while you play. Trade alerts never show what the message says." : "Sign in to Social Tools to get these. Event reminders work without an account.") : null,
      o.on ? sgroup("", [srow("Try it", el("div", { class: "row", style: "gap:6px" },
          el("button", { onclick: () => call("overlay_test", { style: "card" }) }, "Card"),
          el("button", { onclick: () => call("overlay_test", { style: "compact" }) }, "Pill"),
          el("button", { onclick: () => call("overlay_test", { style: "banner" }) }, "Banner")),
        o.game_front_only ? "With \"Only while the game is in front\" on, they show once you switch to the game" : "")]) : null);
  }
  draw();
  return box;
}

// Test builds from a zip (the admin's own builds from the project folder).
function updatesCard(s, commit) {
  if (!canAdmin()) return null;
  const status = el("div", { class: "sub", style: "margin:0" });
  const draw = () => {
    const u = S.update;
    setKids(status, !u ? "Checking…" :
      u.available ? el("span", { class: "pos" }, `Version ${u.available} is ready in Downloads.`) :
      `You're up to date (version ${u.current}). Download a new zip to your Downloads folder to update.`);
    btn.disabled = !u?.available || !!u?.problem;
    proj.placeholder = u?.project_dir || "Found automatically after the first installer build";
  };
  const btn = el("button", { class: "primary", onclick: startUpdate }, "Update now");
  const proj = el("input", { value: s.project_path || "", style: "width:300px", "aria-label": "Project folder", onchange: (e) => { s.project_path = e.target.value; commit && commit("Project folder"); } });
  checkUpdate().then(draw);
  setTimeout(draw, 0);
  return sgroup("Test builds from a zip", [
    srow("Zip in Downloads", el("div", { class: "row", style: "gap:6px" },
      el("button", { onclick: async () => { S.update = null; draw(); await checkUpdate(); draw(); } }, "Check again"), btn,
      el("button", { class: "ghost", onclick: () => { UPD.open = true; call("update_status").then((st) => { UPD.last = st || UPD.last; if (!UPD.last) { UPD.open = false; toast("No update has run yet", "info"); return; } drawUpdater(); }); } }, "Last update")),
      status),
    srow("Project folder", proj, "The one with update.bat"),
  ], "Build and install from a zip in Downloads, as before 0.3.0.");
}

function namesSection() {
  const status = el("span", {});
  call("export_renames").then((j) => {
    const n = Object.keys(JSON.parse(j || "{}")).length;
    status.textContent = n ? `You've renamed ${n} item${n === 1 ? "" : "s"}.` : "You haven't renamed any items yet.";
  });
  const exportBtn = el("button", { onclick: async () => {
    const json = await call("export_renames");
    const a = el("a", { href: URL.createObjectURL(new Blob([json], { type: "application/json" })), download: "patriot-item-names.json" });
    a.click();
    toast("Saved patriot-item-names.json to your Downloads", "good");
  } }, "Export my renames");
  const file = el("input", { type: "file", accept: ".json,application/json", style: "display:none", onchange: async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const n = await call("import_renames", { json: await f.text() });
    toast(`Imported ${n} name${n === 1 ? "" : "s"}`, "good");
    render();
  } });
  return sgroup("Item names", [
    srow("Your renames", el("div", { class: "row", style: "gap:6px" }, exportBtn, el("button", { onclick: () => file.click() }, "Import names"), file), status),
  ], "Gear names come from the Star Citizen Wiki. If one is wrong, click it on the Dashboard to rename it. Export your renames and send them over to have them built in for everyone.");
}


// ---------------------------------------------------------------------------
// Live events from the Rust core
// ---------------------------------------------------------------------------
function onCore(ev) {
  switch (ev.kind) {
    case "status":
      S.state.statuses = { ...S.state.statuses, [ev.source]: ev };
      updateStatus();
      refresh(["dashboard"]);
      break;
    case "telemetry": {
      const { kind, ...snap } = ev;
      const prevBalance = S.state.snapshot?.uec_balance;
      S.state.snapshot = snap;
      if (snap && !DOCK) wkAfterPlace(snap.log_place);
      if (snap.player_name && !S.state.handle) S.state.handle = snap.player_name;
      if (S.state.session_start == null && snap.uec_balance != null) S.state.session_start = snap.uec_balance;
      if (S.state.session_start != null && snap.uec_balance != null) S.state.session_net = snap.uec_balance - S.state.session_start;
      if (prevBalance !== snap.uec_balance) refresh(["dashboard", "crew"]);
      else throttledRefresh();
      break;
    }
    case "transaction": {
      const { kind, record_kind, ...t } = ev;
      t.kind = record_kind || "";
      const i = S.txs.findIndex((x) => x.id === t.id);
      if (i >= 0) S.txs[i] = t; else S.txs.push(t);
      refresh(["dashboard", "transactions"]);
      break;
    }
    case "kill": {
      const { kind, record_kind, ...k } = ev;
      k.kind = record_kind || "kill";
      // A guessed death corrected from Game.log comes again with the same ID.
      const i = S.kills.findIndex((x) => x.id === k.id);
      if (i >= 0) { S.kills[i] = k; refresh(["dashboard", "kills"]); break; }
      S.kills.push(k);
      if (k.kind === "kill") toast(`You killed ${k.victim_npc ? "an NPC" : k.victim}`, "good");
      if (k.kind === "death" && k.killer !== "Unknown") toast(`Killed by ${killerName(k)}`, "error");
      if (k.kind === "ship_lost") toast(`${k.weapon || "Your ship"} ${(k.zone || "destroyed").toLowerCase()}${k.killer && k.killer !== "Unknown" && k.killer !== k.victim ? " by " + killerName(k) : ""}`, "error");
      if (k.kind === "ship_kill") toast(`You ${(k.zone || "destroyed").toLowerCase()} a ${k.victim}`, "good");
      refresh(["dashboard", "kills"]);
      break;
    }
    case "inventory_changed":
      if (((WK.goals || S.state?.wikelo?.goals || []).length || S.page === "wikelo")) {
        call("get_inventory").then((inv) => { S.inv = inv; wkAfterInventory(inv); if (S.page === "wikelo") PAGES.wikelo.redraw?.(); }).catch(() => {});
      }
      if (S.page === "inventory" && !document.activeElement?.matches?.("#main input")) {
        call("get_inventory").then((inv) => { S.inv = inv; if (S.page === "inventory") refresh(["inventory"]); });
      }
      break;
    case "resync":
      S.histCache = {};
      reloadAll().then(() => render());
      break;
    case "channel_changed":
      S.histCache = {};
      toast(ev.channel === "LIVE" ? "Back on LIVE." : `Now following ${ev.channel}. Its history is kept apart from LIVE's.`, "good");
      break;
    case "gear":
      S.state.gear = ev.slots;
      throttledRefresh();
      break;
    case "afk": if (["warn", "last"].includes(ev.state) && ev.state !== S.afk?.state) playSound("idle"); S.afk = ev; updateStatusBar(); break;
    case "helmet": S.helmet = ev; if (ev.remind) { toast("⛑ " + ev.remind, "warn"); playSound("helmet"); } if (S.page === "pilot" || S.page === "home") refresh([S.page]); break;
    case "theme_changed":
      applyTheme(ev.theme);
      if (S.state) S.state.theme = ev.theme;
      if (TOUCH) render();
      break;
    case "blueprints_changed":
      PAGES.blueprints?.redraw?.();
      break;
    case "rs_scan":
      // A signature was read or typed in: the dock and touch screen draw it
      // themselves; the Scan log reloads next time it's shown.
      rsOnScan(ev);
      if (!SIDE && S.page === "codex" && CX.view === "log") render();
      break;
    case "rs_unreadable":
      RS.unreadable = true;
      if (!SIDE) toast("Can't read the scan window. If your resolution or HUD changed, set it up again: Settings › Mining › Pick the area…", "warn");
      break;
    case "blueprint_received":
      if (!SIDE) {
        const [setName, have, of] = ev.set || [];
        const extra = setName && have === of ? ` That completes your ${setName} set!` : setName ? ` ${setName} set: ${have} of ${of}.` : "";
        toast(ev.wanted ? `On your wanted list: ${ev.name}!${extra}` : `Blueprint received: ${ev.name}.${extra}`, "good");
        if (ev.wanted) playSound("blueprint");
      }
      break;
    case "fleet_changed":
      call("get_fleet").then((f) => { if (f) { S.fleet = f; refresh(["hangar"]); } });
      break;
    case "ship_seen":
      S.fleet.seen = [...(S.fleet.seen || []), { name: ev.name, last_seen: new Date().toISOString(), times: 1 }];
      refresh(["hangar"]);
      break;
  }
}

async function reloadAll() {
  const [state, kills, txs, fleet] = await Promise.all([
    call("get_state"), call("get_kills"), call("get_transactions"), call("get_fleet"),
  ]);
  Object.assign(S, { state, kills, txs, fleet: fleet || { owned: [], seen: [] } });
  if (state && state.theme) applyTheme(state.theme);
  if (state && state.nav && (state.nav.style !== NAVX.style || !!state.nav.grid !== NAVX.grid)) applyNav(state.nav.style, state.nav.grid);
  if (state) applyEdition(state.edition);
  if (S.page === "inventory" || S.page === "wikelo" || state?.wikelo?.goals?.length) S.inv = await call("get_inventory").catch(() => S.inv);
  // Heads-ups compare against this: what your Wikelo goals had at start-up.
  if (state?.wikelo?.goals?.length && S.inv) wkAfterInventory(S.inv);
  updateStatus();
}

// ---------------------------------------------------------------------------
// Blueprints (Lookup › Blueprints): a fabricator-style library. Data from the
// Star Citizen Wiki API: /api/blueprints (list) and /api/blueprints/{uuid}
// (requirements, minimum quality, quality modifiers, unlocking missions).
// ---------------------------------------------------------------------------
const BP = { sub: "", view: "library", lf: "all", groupBy: "set", lsel: null, quick: false, items: {}, mode: "craft", cat: "All", query: "", ownedOnly: false, sel: null, q: {}, details: {}, loading: {},
  dtab: "owned", dQuery: "", dsel: null, dQty: {}, mQuery: "", mSel: null };
// Category icons for the blueprint filter (simple line drawings, 24×24).
const BP_ICONS = {
  radar: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6-6"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  all: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  weapon: '<path d="M2 10h13l2-2h5v4h-3l-1 1H9l-2 5H4l1.5-5H2z"/><path d="M11 13l-1 3"/>',
  pistol: '<path d="M3 7h15v4h-6l-1 2h-2l-1.5 6H4l1.5-8H3z"/><path d="M10 11v2"/>',
  armor: '<path d="M12 3c4 0 7 3 7 7v4h-4v-3H9v3H5v-4c0-4 3-7 7-7z"/><path d="M8 18h8"/><path d="M9 14v4M15 14v4"/>',
  clothing: '<path d="M8 3l4 2 4-2 4 4-3 3v11H7V10L4 7z"/>',
  backpack: '<rect x="6" y="6" width="12" height="15" rx="3"/><path d="M9 6V4h6v2M9 13h6"/>',
  ammo: '<path d="M7 9l1.5-5L10 9v11H7zM14 9l1.5-5L17 9v11h-3z"/><path d="M7 14h3M14 14h3"/>',
  power: '<path d="M13 2L5 13h6l-1 9 8-11h-6z"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  cooler: '<path d="M12 2v20M4 7l16 10M20 7L4 17"/><path d="M9 4l3 2 3-2M9 20l3-2 3 2"/>',
  quantum: '<circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="10" ry="4"/><ellipse cx="12" cy="12" rx="4" ry="10"/>',
  shipweapon: '<circle cx="12" cy="12" r="8"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/><circle cx="12" cy="12" r="1.5"/>',
  mining: '<path d="M4 20l9-9M14 4c3 0 6 3 6 6l-3-1-4-4z"/><path d="M11 9l4 4"/>',
  container: '<path d="M3 8l9-4 9 4v9l-9 4-9-4z"/><path d="M3 8l9 4 9-4M12 12v9"/>',
  medical: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>',
  tool: '<path d="M14 6a4 4 0 005 5l-8 8a2 2 0 01-3-3l8-8a4 4 0 01-2-2z"/>',
  other: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  owned: '<path d="M5 12l5 5L20 7"/>',
};
const BP_AMMO = /\bammo\b|ammunition|magazine|\bmag\b|\bbattery\b|cartridge|\brounds\b|\(\d+ ?cap\)/;
function bpIconKey(type, name) {
  const t = String(type || "").toLowerCase();
  if (t === "all") return "all";
  if (BP_AMMO.test(t) || BP_AMMO.test(String(name || "").toLowerCase())) return "ammo";
  if (/pistol|sidearm/.test(t)) return "pistol";
  if (/power ?plant/.test(t)) return "power";
  if (/shield/.test(t)) return "shield";
  if (/cooler/.test(t)) return "cooler";
  if (/quantum|jump/.test(t)) return "quantum";
  if (/radar|scanner/.test(t)) return "radar";
  // Mining before weapons: ship mining lasers are typed as a kind of weapon.
  if (/mining|laser head|gadget/.test(t) || (/module/.test(t) && !/weapon/.test(t))) return "mining";
  if (/container|ore pod|pod|box|crate/.test(t)) return "container";
  if (/missile|turret|ship ?weapon|vehicle ?weapon|gun|cannon|torpedo/.test(t)) return "shipweapon";
  if (/weapon|rifle|smg|shotgun|sniper|launcher|lmg|melee|knife|scope|optic|red dot|sight|attachment|suppressor|compensator/.test(t)) return "weapon";
  if (/backpack/.test(t)) return "backpack";
  if (/undersuit|clothing|clothes|outfit|jacket|pants|shirt|shoe|hat/.test(t)) return "clothing";
  if (/armou?r|helmet|torso|core|arms|legs/.test(t)) return "armor";
  if (/med|food|drink|consumable|refill|canister/.test(t)) return "medical";
  if (/tool|multitool|tractor|repair|salvage/.test(t)) return "tool";
  // No type (or one we don't know, as after a big patch): go by the name.
  if (name && String(name).toLowerCase() !== t) return bpIconKey(name, "");
  return "other";
}
// The filter tabs on the Blueprints page (solid icons, 24×24; holes use evenodd).
const BP_GROUPS = [
  { key: "armor", label: "Armor" },
  { key: "clothing", label: "Clothing" },
  { key: "weapons", label: "Weapons" },
  { key: "tools", label: "Tools" },
  { key: "ammo", label: "Ammo" },
  { key: "ship", label: "Ship components" },
  { key: "food", label: "Food & medical" },
  { key: "cargo", label: "Cargo" },
  { key: "misc", label: "Misc" },
  { key: "mining", label: "Mining" },
];
const BP_TAB_ICONS = {
  armor: '<path d="M12 3C7.3 3 4 6.6 4 11.2v4.3c0 .9.5 1.6 1.3 2L9 19.2v-4.7c0-.8.7-1.5 1.5-1.5h3c.8 0 1.5.7 1.5 1.5v4.7l3.7-1.7c.8-.4 1.3-1.1 1.3-2v-4.3C20 6.6 16.7 3 12 3zM7.7 9.2h8.6c.6 0 1 .4 1 1v.9c0 .6-.4 1-1 1H7.7c-.6 0-1-.4-1-1v-.9c0-.6.4-1 1-1z"/>',
  clothing: '<path d="M8.6 3.5L4 5.6 1.8 10.2l3.1 1.6 1.6-1.7V21h11V10.1l1.6 1.7 3.1-1.6L20 5.6l-4.6-2.1C14.9 4.9 13.6 5.9 12 5.9s-2.9-1-3.4-2.4z"/>',
  weapons: '<path d="M3.3 5.5h17.4c.6 0 1 .4 1 1V9c0 .6-.4 1-1 1H3.3c-.6 0-1-.4-1-1V6.5c0-.6.4-1 1-1zM5.6 10.6h5.1l-1.9 9.2c-.1.5-.5.8-1 .8H4.4c-.6 0-1.1-.6-.9-1.2z"/><path d="M10.6 10.6v1.9c0 1.1.9 2 2 2h1.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  tools: '<path d="M21 6.2a4.6 4.6 0 01-6.2 4.3l-7.6 7.6a2.1 2.1 0 01-3-3l7.6-7.6A4.6 4.6 0 0118.4 2l-2.9 2.9.5 2.5 2.5.5z"/><path d="M2.6 4.1L4.1 2.6l3.6 2.6-.2 1.6 3.4 3.4-1.4 1.4-3.4-3.4-1.6.2zM13.4 14.8l1.4-1.4 6.1 6.1c.4.4.4 1 0 1.4l-.1.1c-.4.4-1 .4-1.4 0z"/>',
  ammo: '<path d="M3.5 9.2c0-2.4.8-4.4 2-5.7 1.2 1.3 2 3.3 2 5.7zM3.5 10.2h4V20.5h-4zM10 9.2c0-2.4.8-4.4 2-5.7 1.2 1.3 2 3.3 2 5.7zM10 10.2h4V20.5h-4zM16.5 9.2c0-2.4.8-4.4 2-5.7 1.2 1.3 2 3.3 2 5.7zM16.5 10.2h4V20.5h-4z"/>',
  ship: '<path d="M12 2l1.9 5.6 1.1.7v3.1l7 4v2.1l-7-1.4-.5 2.6 2.6 2v1.5L12 20.6l-5.1 1.6v-1.5l2.6-2-.5-2.6-7 1.4v-2.1l7-4V8.3l1.1-.7z"/>',
  food: '<path d="M3.5 10.3C3.5 6.6 7.3 4 12 4s8.5 2.6 8.5 6.3zM3.2 11.8h17.6a1.2 1.2 0 010 2.4H3.2a1.2 1.2 0 010-2.4zM4 15.7h16v1.6a2.7 2.7 0 01-2.7 2.7H6.7A2.7 2.7 0 014 17.3z"/>',
  cargo: '<path d="M12 2.4l8.6 4.3L12 11 3.4 6.7zM2.9 8.3l8.3 4.2v9.1l-8.3-4.2zM21.1 8.3v9.1l-8.3 4.2v-9.1z"/>',
  misc: '<path d="M12 2.3a9.7 9.7 0 110 19.4 9.7 9.7 0 010-19.4zm0 1.9a7.8 7.8 0 100 15.6 7.8 7.8 0 000-15.6z"/><circle cx="7.7" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="16.3" cy="12" r="1.5"/>',
  mining: '<path d="M6.8 3.5h10.4l4.5 5.6L12 21 2.3 9.1zM8.4 9.6h7.2L12 16.6z"/>',
};
function bpGroup(type, name) {
  const k = bpIconKey(type, name);
  if (k === "armor" || k === "backpack") return "armor";
  if (k === "clothing") return "clothing";
  if (k === "weapon" || k === "pistol") return "weapons";
  if (k === "tool") return "tools";
  if (k === "ammo") return "ammo";
  if (k === "power" || k === "shield" || k === "cooler" || k === "quantum" || k === "shipweapon" || k === "radar") return "ship";
  if (k === "medical") return "food";
  if (k === "container") return "cargo";
  if (k === "mining") return "mining";
  return "misc";
}
// Within a tab: what kind of thing it is (Primary, Side arms, Attachments…),
// for the second row of filters. Goes by the Wiki's type and size, then the name.
function bpSub(b) {
  const g = bpGroup(b.type, b.name), code = String(b.type_code || "").toLowerCase(), sub = String(b.sub_type || "").toLowerCase();
  const t = (String(b.type || "") + " " + code).toLowerCase(), n = String(b.name || "").toLowerCase(), both = t + " " + n;
  if (g === "weapons") {
    if (/attachment/.test(t) || /scope|optic|sight|compensator|suppressor|flash hider|barrel|underbarrel|laser pointer|flashlight|stabili[sz]er/.test(n)) return "Attachments";
    if (/melee|knife|blade/.test(both)) return "Melee";
    if (sub === "small" || /pistol|sidearm|side arm/.test(both)) return "Side arms";
    if (/grenade|throwable/.test(both)) return "Throwables";
    return "Primary";
  }
  if (g === "armor") {
    if (/helmet/.test(both)) return "Helmets";
    if (/backpack/.test(both)) return "Backpacks";
    if (/torso|core/.test(both)) return "Cores";
    if (/arms/.test(both)) return "Arms";
    if (/legs/.test(both)) return "Legs";
    if (/undersuit/.test(both)) return "Undersuits";
    return "Other";
  }
  if (g === "ship") {
    const k = bpIconKey(b.type, b.name);
    return { shipweapon: "Weapons", shield: "Shields", power: "Power plants", cooler: "Coolers", quantum: "Quantum drives", radar: "Radars" }[k] || b.type || "Other";
  }
  if (g === "mining") {
    if (/gadget/.test(both)) return "Gadgets";
    if (/module|modifier/.test(both)) return "Modules";
    if (/multitool|multi-tool|hand|fps|personal/.test(both)) return "Hand mining";
    if (/laser|head|weaponmining|mining laser/.test(both)) return "Ship lasers";
    return b.type || "Other";
  }
  return b.type || "Other";
}
const bpInSub = (b) => !BP.sub || BP.cat === "All" || bpSub(b) === BP.sub;
// The second row: All and each kind in this tab, with how many there are.
function bpSubChips(list, redraw) {
  if (BP.cat === "All") return null;
  const counts = new Map();
  for (const b of list) if (bpGroup(b.type, b.name) === BP.cat) { const s = bpSub(b); counts.set(s, (counts.get(s) || 0) + 1); }
  if (counts.size < 2) return null;
  const ORDER = ["Primary", "Side arms", "Attachments", "Melee", "Throwables", "Helmets", "Cores", "Arms", "Legs", "Backpacks", "Undersuits", "Weapons", "Shields", "Power plants", "Coolers", "Quantum drives", "Radars", "Ship lasers", "Modules", "Gadgets", "Hand mining"];
  const keys = [...counts.keys()].sort((a, b) => ((ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99)) || (a === "Other") - (b === "Other") || a.localeCompare(b));
  if (BP.sub && !counts.has(BP.sub)) BP.sub = "";
  const chip = (k, label, n) => el("button", { class: "fab-chip" + (BP.sub === k ? " on" : ""), "aria-pressed": String(BP.sub === k), onclick: () => { BP.sub = k; redraw(); } },
    label, el("span", { class: "faint", style: "margin-left:6px" }, String(n)));
  return el("div", { class: "bpl-subs", role: "group", "aria-label": "Filter this tab" },
    chip("", "All", [...counts.values()].reduce((a, b) => a + b, 0)), keys.map((k) => chip(k, k, counts.get(k))));
}
function bpTabIcon(key) {
  const s = document.createElement("span");
  s.className = "fab-svg";
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" fill-rule="evenodd">${BP_TAB_ICONS[key] || BP_TAB_ICONS.misc}</svg>`;
  return s;
}
BP_ICONS.chip = '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>';
function bpIcon(key, size = 22) {
  const s = document.createElement("span");
  s.className = "fab-svg";
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${BP_ICONS[key] || BP_ICONS.other}</svg>`;
  return s;
}

const bpShort = (n) => String(n || "").replace(/\s*\((ore|raw)\)\s*$/i, "");
const bpFmtTime = (sec) => (sec == null ? "—" : fmtDur(sec / 60));
const bpAbbr = (b) => (String(b.type || b.name || "?").replace(/[^A-Za-z ]/g, "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "BP");

// A blueprint's slots (Frame, Emitter, Barrel…): each takes one material, and
// that material's quality drives the slot's stat modifiers. The Wiki puts the
// modifiers on the slots ("aspects", and the groups in requirement_groups);
// the materials under them have none of their own.
function bpRows(b, d) {
  const rows = [];
  const asp = d && d.aspects && d.aspects.aspects;
  if (asp && asp.length) {
    const groups = (d.aspects.aspect_groups || []);
    asp.forEach((a, i) => {
      const inp = a.input || {};
      const g = groups.find((x) => (x.aspect_indexes || []).includes(i));
      const choice = g && (g.is_choice_group || (g.option_count || 1) > 1) ? g : null;
      rows.push({ key: a.key || "a" + i, slot: a.name || a.key || "", name: inp.name || a.name || "?", kind: inp.kind, scu: inp.quantity_scu, qty: inp.quantity,
        min: inp.min_quality || a.slider_min || 0, max: a.slider_max || 1000, init: a.initial_quality, mods: a.modifiers || [],
        group: choice ? { key: choice.key, name: choice.display_name || choice.name, need: choice.required_count || 1, of: choice.option_count || (choice.aspect_indexes || []).length } : null,
        selected: a.is_selected !== false });
    });
    return rows;
  }
  // No aspects: use requirement groups; a group's modifiers belong to its material slot.
  const groups = d && (d.requirement_groups || (d.tiers && d.tiers[0] && d.tiers[0].requirements && d.tiers[0].requirements.children));
  const leaves = (n, out = []) => { if (n.kind === "resource" || n.kind === "item") out.push(n); for (const c of n.children || []) leaves(c, out); return out; };
  for (const g of groups || []) {
    const kids = leaves(g);
    const own = (g.kind === "resource" || g.kind === "item") ? [g] : kids;
    own.forEach((n, j) => rows.push({ key: (g.key || g.name || "g") + "|" + j, slot: g.kind === "group" ? g.name || g.key || "" : "", name: n.name || "?", kind: n.kind,
      scu: n.quantity_scu, qty: n.quantity, min: n.min_quality || 0, max: 1000, init: null,
      mods: [...(j === 0 && g.kind === "group" ? g.modifiers || [] : []), ...(n.modifiers || [])],
      group: g.kind === "group" && g.required_count && own.length > g.required_count ? { key: g.key, name: g.name, need: g.required_count, of: own.length } : null, selected: true }));
  }
  if (!rows.length) for (const i of b.ingredients || []) rows.push({ key: i.resource_type_uuid || i.item_uuid || i.name, slot: "", name: i.name, kind: i.kind, scu: i.quantity_scu, qty: i.quantity, min: 0, max: 1000, init: null, mods: [], group: null, selected: true });
  return rows;
}

// Where a stat's base value sits in the crafted item's Wiki entry, by the
// blueprint's property_key. Unknown keys fall back to a field with that name.
const BP_BASE_PATHS = {
  health_maxhealth: ["durability.health", "health", "durability.hit_points"],
  weapon_damage: ["vehicle_weapon.damage_per_shot", "vehicle_weapon.damage.alpha_total", "personal_weapon.damage_per_shot", "personal_weapon.damage.alpha_total", "damage.alpha_total", "damage_per_shot"],
  weapon_firerate: ["vehicle_weapon.rate_of_fire", "personal_weapon.rate_of_fire", "vehicle_weapon.modes.0.rate_of_fire", "personal_weapon.modes.0.rate_of_fire", "rate_of_fire"],
  weapon_fire_rate: ["vehicle_weapon.rate_of_fire", "personal_weapon.rate_of_fire", "rate_of_fire"],
  weapon_range: ["vehicle_weapon.range", "personal_weapon.range", "range"],
  weapon_spread: ["personal_weapon.spread.max", "vehicle_weapon.spread.max"],
  mass: ["mass"],
};
const bpPath = (o, path) => path.split(".").reduce((v, k) => (v == null ? v : v[k]), o);
function bpBase(item, key) {
  if (!item || !key) return null;
  for (const p of BP_BASE_PATHS[key] || []) {
    const v = Number(bpPath(item, p));
    if (Number.isFinite(v) && v !== 0) return v;
  }
  // Fallback: a numeric field named like the key (or its last part), anywhere in the item.
  const names = [key, key.split("_").slice(1).join("_")].filter(Boolean);
  let found = null;
  const walk = (o, depth) => {
    if (found != null || !o || typeof o !== "object" || depth > 4) return;
    for (const [k, v] of Object.entries(o)) {
      if (names.includes(k) && typeof v === "number" && v) { found = v; return; }
      walk(v, depth + 1);
    }
  };
  walk(item, 0);
  return found;
}
const bpNum = (x) => (Math.abs(x) >= 100 ? fmt(x) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2));

// A quality modifier's value at quality q (linear segments, else the min..max range).
function bpModAt(m, q) {
  const segs = m.value_segments || [];
  if (segs.length) {
    let s = segs.find((x) => q >= x.quality_min && q <= x.quality_max);
    if (!s) s = q < segs[0].quality_min ? segs[0] : segs[segs.length - 1];
    const span = (s.quality_max - s.quality_min) || 1, t = Math.max(0, Math.min(1, (q - s.quality_min) / span));
    return s.modifier_at_start + (s.modifier_at_end - s.modifier_at_start) * t;
  }
  const r = m.modifier_range, qr = m.quality_range || { min: 0, max: 1000 };
  if (!r) return null;
  const t = Math.max(0, Math.min(1, (q - qr.min) / ((qr.max - qr.min) || 1)));
  return r.at_min_quality + (r.at_max_quality - r.at_min_quality) * t;
}

function bpStats(rows, qOf) {
  const by = new Map();
  rows.forEach((r, i) => {
    if (r.selected === false) return;
    for (const m of r.mods) {
      const k = m.property_key || m.label;
      const v = bpModAt(m, qOf(r, i)), lo = bpModAt(m, r.min || 0), hi = bpModAt(m, r.max || 1000);
      if (v == null) continue;
      const e = by.get(k) || { key: m.property_key || "", label: m.label || k, better: m.better_when || "higher", v: 1, lo: 1, hi: 1 };
      e.v *= v; e.lo *= lo; e.hi *= hi;
      by.set(k, e);
    }
  });
  return [...by.values()];
}

// What you have in your stored inventory, by name.
function bpHave(name) {
  const key = normName(bpShort(name));
  let count = 0;
  const places = [];
  for (const inv of S.inv?.inventories || []) {
    if (inv.kind === "lost") continue;
    const n = (inv.items || []).filter((it) => normName(it.name).includes(key)).reduce((t, it) => t + (it.count || 1), 0);
    if (n) { count += n; places.push(inv.title); }
  }
  return { count, places };
}
function bpOwnedItems(list) {
  const byName = new Map(list.map((b) => [normName(b.name), b]));
  const byClass = new Map(list.filter((b) => b.class).map((b) => [String(b.class).toLowerCase(), b]));
  const out = new Map();
  for (const inv of S.inv?.inventories || []) {
    if (inv.kind === "lost") continue;
    for (const it of inv.items || []) {
      const b = (it.class && byClass.get(String(it.class).toLowerCase())) || byName.get(normName(it.name));
      if (!b) continue;
      const e = out.get(b.uuid) || { b, count: 0, places: [] };
      e.count += it.count || 1;
      if (!e.places.includes(inv.title)) e.places.push(inv.title);
      out.set(b.uuid, e);
    }
  }
  return [...out.values()].sort((a, b) => a.b.name.localeCompare(b.b.name));
}

// Armor and clothing pieces that share a name are a set: "Morozov-SH Arms"
// and "Morozov-SH Legs" are both in "Morozov-SH". A word after the slot
// (a colour, "Gideon") stays part of the set name.
const BP_SLOTS = ["Helmet", "Core", "Torso", "Arms", "Legs", "Backpack", "Undersuit", "Jacket", "Shirt", "Pants", "Boots", "Gloves", "Hat"];
const BP_SLOT_RE = new RegExp(`^(.*?)\\s+(${BP_SLOTS.join("|")})\\b\\s*(.*)$`, "i");
function bpSlotOf(name) {
  const m = BP_SLOT_RE.exec(String(name || ""));
  if (!m || !m[1].trim()) return null;
  const slot = BP_SLOTS.find((s) => s.toLowerCase() === m[2].toLowerCase());
  return { set: (m[1] + (m[3] ? " " + m[3] : "")).trim(), slot };
}
function bpSets(list) {
  const sets = new Map();
  for (const b of list) {
    const g = bpGroup(b.type, b.name);
    if (g !== "armor" && g !== "clothing") continue;
    const s = bpSlotOf(b.name);
    if (!s) continue;
    const k = normName(s.set);
    const e = sets.get(k) || { name: s.set, items: [] };
    e.items.push(b);
    sets.set(k, e);
  }
  for (const [k, e] of sets) if (e.items.length < 2) sets.delete(k);
  const order = (b) => BP_SLOTS.indexOf((bpSlotOf(b.name) || {}).slot);
  for (const e of sets.values()) e.items.sort((a, b) => order(a) - order(b));
  return sets;
}
// Owned, and every material is in your stored inventory.
const bpCanCraft = (b) => !!b.owned && (b.ingredients || []).length > 0 && b.ingredients.every((i) => bpHave(i.name).count > 0);
// Where a blueprint came from, in a few words.
// The Wiki's blueprint list is from an older game version than yours (after a
// big patch, until the Wiki catches up): say so, and what Bastion does meanwhile.
function bpBehindNotice(data) {
  if (!data || !data.behind) return null;
  const short = (v) => (String(v || "").match(/\d+\.\d+(\.\d+)?/) || [""])[0];
  const n = data.pending || 0;
  return el("div", { class: "bpl-catch bpl-behind", role: "status" },
    el("div", { class: "grow" }, el("b", {}, `The Star Citizen Wiki's blueprint list is from ${short(data.wiki_version)}; you're playing ${short(data.game_version)}`),
      el("div", { class: "muted", style: "font-size:calc(12.5px * var(--ts, 1))" },
        "New blueprints, their recipes and the contracts that give them appear here once the Wiki adds them. Bastion checks once a day and each time you start the game." +
        (n ? ` Meanwhile ${n} you've received ${n === 1 ? "is" : "are"} kept as owned, marked "Not in the Wiki yet".` : ""))));
}
function bpSource(b) {
  const day = (d) => new Date(d).toLocaleDateString([], { month: "short", day: "numeric" });
  if (!b.owned) return "";
  if (b.owned_by === "log") return "From the game" + (b.received_at ? " · " + day(b.received_at) : "");
  if (b.owned_by === "default") return "Everyone has it";
  if (b.owned_by === "import") return "Imported" + (b.marked_at ? " · " + day(b.marked_at * 1000) : "");
  return "Marked by you" + (b.marked_at ? " · " + day(b.marked_at * 1000) : "");
}
// The contracts that can give a blueprint, from its Wiki details.
function bpMissions(d) {
  if (!d) return [];
  const out = [];
  const add = (m, chance) => {
    const title = m.title || m.name;
    if (!title) return;
    out.push({ title, chance: m.chance ?? chance, where: m.star_system || m.system || m.location || "", kind: m.reward_scope || "" });
  };
  for (const g of d.unlocking_missions_grouped || []) {
    if ((g.missions || []).length) g.missions.forEach((m) => add(m, g.chance));
    else add({ title: g.label }, g.chance);
  }
  if (!out.length) (d.unlocking_missions || []).forEach((m) => add(m, m.chance));
  const seen = new Set();
  return out.filter((m) => !seen.has(m.title) && seen.add(m.title));
}
const bpPct = (c) => (c == null ? "" : `${Math.round(c <= 1 ? c * 100 : c)}%`);
function bpRing(n, total, size = 72, w = 6) {
  const r = size / 2 - w, c = 2 * Math.PI * r, d = total ? (c * n) / total : 0;
  const s = document.createElement("span");
  s.className = "bpl-ring";
  s.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--line)" stroke-width="${w}"/>` +
    `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--green)" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="${d} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
  s.append(el("b", {}, total ? Math.round((n / total) * 100) + "%" : "–"));
  return s;
}
const BP_STAR = '<path d="M12 3.2l2.7 5.5 6 .9-4.4 4.2 1 6-5.3-2.8-5.3 2.8 1-6L3.3 9.6l6-.9z"/>';
function bpStar(on, size = 15) {
  const s = document.createElement("span");
  s.className = "bpl-star" + (on ? " on" : "");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">${BP_STAR}</svg>`;
  return s;
}
// Item pictures from the Wiki, for cards and the drawer: only for cards on
// screen, three at a time, 160px copies; the icon stays if there's none.
const BP_PICS = new Map(); // output uuid -> picture src, or "" for none
const bpPicQ = [];
let bpPicBusy = 0;
function bpPicPump() {
  while (bpPicBusy < 3 && bpPicQ.length) {
    const { id, done } = bpPicQ.shift();
    if (BP_PICS.has(id)) { done(BP_PICS.get(id)); continue; }
    bpPicBusy++;
    call("item_image", { uuid: id }).catch(() => "").then((url) => (url ? thumbPicture(url, 160) : null)).catch(() => null)
      .then((src) => { BP_PICS.set(id, src || ""); done(src || ""); }).finally(() => { bpPicBusy--; bpPicPump(); });
  }
}
const bpPicObs = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    bpPicObs.unobserve(e.target);
    const box = e.target;
    bpPicQ.push({ id: box.dataset.pic, done: (src) => { if (src && box.isConnected) setKids(box, el("img", { src, alt: "", draggable: "false" })); } });
  }
  bpPicPump();
}, { rootMargin: "200px" }) : null;
// The blueprint's icon, swapped for the item's picture when one arrives.
function bpThumb(b, size) {
  const box = el("span", { class: "fab-ic bpl-pic" + (b.owned ? "" : " dim"), style: `width:${size}px;height:${size}px` }, bpIcon(bpIconKey(b.type, b.name), Math.round(size / 2)));
  if (!b.output_uuid) return box;
  const known = BP_PICS.get(b.output_uuid);
  if (known) setKids(box, el("img", { src: known, alt: "", draggable: "false" }));
  else if (known === undefined && bpPicObs) { box.dataset.pic = b.output_uuid; bpPicObs.observe(box); }
  return box;
}
const bpLocalGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const bpLocalSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

// Import: paste names or open another tracker's export, check what Bastion
// makes of it, then add. One import can be taken back from History.
function openBlueprintImport(after) {
  document.querySelector(".bpl-dlg")?.remove();
  const back = el("div", { class: "welcome-back bpl-dlg", role: "dialog", "aria-modal": "true", "aria-labelledby": "bpi-title" });
  const close = () => { back.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  const card = el("div", { class: "welcome bpl-win" });
  back.append(card);
  document.body.append(back);
  const text = el("textarea", { rows: "9", placeholder: "One blueprint per line, for example:\nP4-AR Rifle\nMorozov-SH Helmet\nArbor MH2 Mining Laser", "aria-label": "Blueprint names" });
  const file = el("input", { type: "file", accept: ".txt,.csv,.json,text/plain,application/json", style: "display:none",
    onchange: async (e) => { const f = e.target.files[0]; if (!f) return; if (f.size > 2e6) return toast("That file is over 2 MB. Is it the right one?", "error"); text.value = await f.text(); preview(); } });
  let pv = null;
  const picks = new Map(); // check-list input -> uuid ("" = skip)
  async function preview() {
    if (!text.value.trim()) return toast("Paste some names first.", "error");
    try { pv = await call("blueprint_import_preview", { text: text.value }); } catch (e) { return toast(String(e), "error"); }
    picks.clear();
    for (const c of pv.check || []) picks.set(c.input, c.suggestions[0] ? c.suggestions[0].uuid : "");
    draw();
  }
  async function apply() {
    const uuids = [...(pv.add || []).map((x) => x.uuid), ...[...picks.values()].filter(Boolean)];
    if (!uuids.length) return toast("Nothing to add.", "error");
    let id;
    try { id = await call("blueprint_import", { uuids }); } catch (e) { return toast(String(e), "error"); }
    close();
    toast(`Added ${uuids.length} blueprint${uuids.length === 1 ? "" : "s"}. You can undo this from History.`, "good");
    after && after(id);
  }
  function draw() {
    const head = el("div", { class: "row", style: "gap:10px" }, el("h2", { id: "bpi-title", class: "grow", style: "margin:0" }, "Import blueprints you own"),
      el("button", { class: "ghost small", "aria-label": "Close", onclick: close }, "✕"));
    if (!pv) return setKids(card, head,
      el("p", { class: "sub" }, "Paste names from anywhere, or open a list or export file from another tracker (text, CSV or JSON). Nothing changes until you check the list and press Add."),
      text, file,
      el("div", { class: "row", style: "gap:8px;justify-content:flex-end" }, el("button", { class: "ghost", onclick: () => file.click() }, "Open a file…"), el("button", { class: "primary", onclick: preview }, "Check the list")));
    const n = (pv.add || []).length + [...picks.values()].filter(Boolean).length;
    const grp = (title, cls, kids) => kids.length ? el("div", { class: "bpl-imp" }, el("div", { class: "bpl-imp-h " + cls }, title), kids) : null;
    setKids(card, head,
      el("p", { class: "sub" }, `${n} to add. Check the ones Bastion wasn't sure about.`),
      el("div", { class: "bpl-imp-list" },
        grp(`Will be added · ${(pv.add || []).length}`, "pos", (pv.add || []).map((x) => el("div", { class: "bpl-imp-row" }, el("b", {}, x.name), x.input !== x.name ? el("span", { class: "faint" }, "from “" + x.input + "”") : null))),
        grp(`Check these · ${(pv.check || []).length}`, "warn", (pv.check || []).map((c) => el("div", { class: "bpl-imp-row" }, el("span", { class: "grow" }, "“" + c.input + "”"),
          el("select", { "aria-label": `Which blueprint is “${c.input}”?`, onchange: (e) => { picks.set(c.input, e.target.value); draw(); } },
            c.suggestions.map((s) => el("option", { value: s.uuid, selected: picks.get(c.input) === s.uuid }, s.name)), el("option", { value: "", selected: picks.get(c.input) === "" }, "Skip it"))))),
        grp(`Already owned · ${(pv.already || []).length}`, "faint", (pv.already || []).map((x) => el("div", { class: "bpl-imp-row faint" }, x.name))),
        grp(`Not found · ${(pv.unknown || []).length}`, "neg", (pv.unknown || []).map((x) => el("div", { class: "bpl-imp-row faint" }, x)))),
      el("div", { class: "row", style: "gap:8px;justify-content:flex-end" }, el("button", { class: "ghost", onclick: () => { pv = null; draw(); } }, "Back"),
        el("button", { class: "primary", disabled: !n, onclick: apply }, n ? `Add ${n}` : "Nothing to add")));
  }
  draw();
  setTimeout(() => text.focus(), 0);
}

// History: everything added, newest first, plus game lines Bastion couldn't
// match to a blueprint (point each at one, or say it isn't one).
async function openBlueprintHistory(list) {
  document.querySelector(".bpl-dlg")?.remove();
  const back = el("div", { class: "welcome-back bpl-dlg", role: "dialog", "aria-modal": "true", "aria-labelledby": "bph-title" });
  const close = () => { back.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  const card = el("div", { class: "welcome bpl-win" });
  back.append(card);
  document.body.append(back);
  const when = (s) => { const d = new Date(s); return isNaN(d) ? "" : d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); };
  async function draw() {
    let h;
    try { h = await call("blueprint_history"); } catch (e) { h = { events: [], unmatched: [] }; toast(String(e), "error"); }
    const src = { log: "From the game", you: "Marked by you", import: "Imported" };
    const missing = list.filter((b) => !b.owned).sort((a, b) => a.name.localeCompare(b.name));
    setKids(card,
      el("div", { class: "row", style: "gap:10px" }, el("h2", { id: "bph-title", class: "grow", style: "margin:0" }, "Blueprint history"), el("button", { class: "ghost small", "aria-label": "Close", onclick: close }, "✕")),
      (h.unmatched || []).length ? el("div", { class: "bpl-imp" }, el("div", { class: "bpl-imp-h warn" }, `Couldn't match · ${h.unmatched.length}`),
        el("div", { class: "sub", style: "margin:0 0 6px;font-size:calc(12.5px * var(--ts, 1))" }, "The game said you received these, but no blueprint in the list has that name. Tell Bastion which one it is and it'll remember."),
        h.unmatched.map((u) => {
          const pick = el("select", { "aria-label": `Which blueprint is “${u.name}”?` }, el("option", { value: "" }, "Pick a blueprint…"), missing.map((b) => el("option", { value: b.uuid }, b.name)));
          return el("div", { class: "bpl-imp-row" }, el("span", { class: "grow" }, el("b", {}, u.name), u.at ? el("small", { class: "faint" }, " · " + when(u.at)) : null), pick,
            el("button", { class: "small", onclick: async () => { if (!pick.value) return toast("Pick a blueprint first.", "error"); await call("blueprint_resolve", { name: u.name, uuid: pick.value }).catch((e) => toast(String(e), "error")); draw(); } }, "Save"),
            el("button", { class: "ghost small", title: "It isn't a blueprint: stop showing it", onclick: async () => { await call("blueprint_resolve", { name: u.name, uuid: null }).catch(() => {}); draw(); } }, "Not a blueprint"));
        })) : null,
      el("div", { class: "bpl-hist" }, (h.events || []).length ? h.events.map((e) => el("div", { class: "bpl-hist-row" },
        el("span", { class: "mono faint" }, when(e.at)),
        el("span", { class: "grow" }, el("b", {}, e.name), el("small", { class: "faint" }, " · " + (src[e.source] || e.source))),
        e.source === "import" ? el("button", { class: "ghost small", onclick: async () => { const n = await call("blueprint_import_undo", { id: e.batch }).catch((x) => toast(String(x), "error")); if (n != null) toast(`Took back ${n}.`); draw(); } }, "Undo") : null))
        : el("div", { class: "faint", style: "padding:12px" }, "Nothing yet. Blueprints you get in the game show up here.")),
      h.logs_since ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `Bastion reads your saved game logs, which start ${new Date(h.logs_since).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" })}.`) : null);
  }
  setKids(card, el("div", { class: "faint" }, "Loading…"));
  draw();
}

PAGES.blueprints = () => {
  const root = el("div", { class: "fab" });
  let data = { items: [] }, prices = new Map();
  const sec = (title, no) => el("div", { class: "fab-sec" }, el("span", {}, "// " + title), el("span", { class: "faint" }, no));

  const header = el("div", { class: "fab-top" });
  const body = el("div", {});
  root.append(head("Blueprints", "Your crafting blueprint library: what each one needs, how quality changes it, and what dismantling gives back"), header, body);

  const owned = (b) => !!b.owned;
  const detailOf = (b) => {
    if (!b) return null;
    if (b.pending) return { pending: true };
    if (BP.details[b.uuid]) return BP.details[b.uuid];
    if (!BP.loading[b.uuid]) {
      BP.loading[b.uuid] = true;
      call("blueprint_detail", { uuid: b.uuid }).then((d) => { BP.details[b.uuid] = d || {}; }).catch((e) => { BP.details[b.uuid] = { _error: String(e) }; })
        .finally(() => { BP.loading[b.uuid] = false; soon(); });
    }
    return null;
  };
  // Many details can arrive at once (the wanted list): redraw once for them.
  let soonT = 0;
  const soon = () => { clearTimeout(soonT); soonT = setTimeout(() => { if (S.page === "blueprints") draw(); }, 120); };
  const itemOf = (b) => {
    if (!b || !b.output_uuid) return null;
    const id = b.output_uuid;
    if (id in BP.items) return BP.items[id];
    if (!BP.loading["i:" + id]) {
      BP.loading["i:" + id] = true;
      call("blueprint_item", { uuid: id }).then((d) => { BP.items[id] = d || null; }).catch(() => { BP.items[id] = null; })
        .finally(() => { if (S.page === "blueprints" && BP.mode === "craft" && BP.sel === b.uuid) draw(); });
    }
    return undefined;
  };
  const qKey = (b, r) => b.uuid + "|" + r.key;
  const qOf = (b) => (r) => BP.q[qKey(b, r)] ?? Math.min(r.max || 1000, Math.max(r.min || 0, r.init ?? 500));

  function drawHeader() {
    const tab = (id, label) => el("button", { class: "fab-tab" + (BP.mode === id ? " on" : ""), onclick: () => { BP.mode = id; draw(); } }, label);
    const n = data.items.length, mine = data.items.filter(owned).length;
    const status = data.running ? el("span", { class: "faint" }, `Downloading blueprints from the Star Citizen Wiki… ${data.count || ""}`)
      : data.error && !n ? el("span", { class: "neg" }, "Couldn't download blueprints: " + data.error) : null;
    const lib = BP.mode === "craft" && BP.view === "library";
    setKids(header, tab("craft", "CRAFT"), tab("dismantle", "DISMANTLE"),
      BP.mode === "craft" && BP.view === "detail" ? el("button", { class: "fab-mini", style: "margin-left:8px", onclick: () => { BP.view = "library"; BP.lsel = BP.sel; draw(); } }, "← LIBRARY") : null,
      el("span", { class: "grow" }), status,
      n ? el("span", { class: "fab-count" }, BP.mode === "craft" ? "BLUEPRINTS OWNED " : "ITEMS YOU CAN DISMANTLE ",
        el("b", {}, BP.mode === "craft" ? `${mine} / ${n}` : String(bpOwnedItems(data.items).reduce((t, e) => t + e.count, 0)))) : null,
      lib ? el("button", { class: "fab-mini", title: "Add blueprints you own from a list or another tracker's export", onclick: () => openBlueprintImport(() => PAGES.blueprints.redraw()) }, "IMPORT") : null,
      lib ? el("button", { class: "fab-mini", title: "Everything added, and names the game sent that Bastion couldn't match", onclick: () => openBlueprintHistory(data.items) },
        "HISTORY", (data.unmatched || []).length ? el("span", { class: "bpl-dot", "aria-label": `${data.unmatched.length} to check` }, String(data.unmatched.length)) : null) : null,
      el("button", { class: "fab-mini", title: "Look through Game.log and your old logs for blueprints you've received", onclick: (e) => scanLogs(e.currentTarget) }, "SCAN OLD LOGS"),
      el("button", { class: "fab-mini", title: "Download the blueprint list again", onclick: () => { call("refresh_blueprints").catch(() => {}); data.running = true; drawHeader(); } }, "REFRESH"));
  }

  async function scanLogs(btn) {
    btn.disabled = true;
    btn.textContent = "SCANNING…";
    try {
      const r = await call("scan_blueprint_logs");
      const found = r.found || [], added = r.added || [];
      toast(found.length ? `Checked ${r.logs} logs: ${found.length} blueprint${found.length === 1 ? "" : "s"} received (${added.length} new). ${found.slice(0, 6).join(", ")}${found.length > 6 ? "…" : ""}`
        : `Checked ${r.logs} logs: no "Received Blueprint" lines found.`, found.length ? "good" : undefined);
      data = (await call("blueprints")) || data;
      draw();
    } catch (e) {
      toast(String(e), "error");
      btn.disabled = false;
      btn.textContent = "SCAN OLD LOGS";
    }
  }
  const ownedNote = (b) => (b.owned_by === "log" ? "received (Game.log)" : b.owned_by === "default" ? "default" : b.owned ? "owned" : "not collected yet");

  // ---------- Craft ----------
  function craftView() {
    const list = data.items;
    if (BP.cat !== "All" && !BP_GROUPS.some((g) => g.key === BP.cat)) BP.cat = "All";
    const listBox = el("div", { class: "fab-list" });
    const search = el("input", { placeholder: "Search blueprints or materials", value: BP.query, "aria-label": "Search blueprints",
      oninput: (e) => { BP.query = e.target.value; drawList(); } });
    const chips = el("div", { class: "fab-chips" });
    const countOf = (g) => list.filter((b) => bpGroup(b.type, b.name) === g).length;
    const groupLabel = (k) => (BP_GROUPS.find((g) => g.key === k) || {}).label || "";
    const drawChips = () => setKids(chips,
      BP_GROUPS.map((g) => el("button", { class: "fab-icon fab-tab" + (BP.cat === g.key ? " on" : "") + (countOf(g.key) ? "" : " empty"), title: `${g.label}${countOf(g.key) ? "" : " (none yet)"}${BP.cat === g.key ? ". Click again to show all" : ""}`, "aria-label": g.label,
        "aria-pressed": String(BP.cat === g.key), onclick: () => { BP.cat = BP.cat === g.key ? "All" : g.key; BP.sub = ""; drawChips(); drawList(); } }, bpTabIcon(g.key))),
      el("button", { class: "fab-icon good push" + (BP.ownedOnly ? " on" : ""), role: "switch", "aria-checked": String(BP.ownedOnly), "aria-label": "Owned only",
        title: BP.ownedOnly ? "Showing owned blueprints only" : "Show owned blueprints only", onclick: () => { BP.ownedOnly = !BP.ownedOnly; drawChips(); drawList(); } }, bpIcon("owned")),
      el("span", { class: "fab-cat faint" }, BP.cat === "All" ? "ALL BLUEPRINTS" : groupLabel(BP.cat).toUpperCase(), BP.ownedOnly ? " · OWNED ONLY" : ""),
      bpSubChips(list, () => { drawChips(); drawList(); }));
    function drawList() {
      const words = BP.query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = list.filter((b) => (BP.cat === "All" || bpGroup(b.type, b.name) === BP.cat) && bpInSub(b) && (!BP.ownedOnly || owned(b)) &&
        words.every((w) => (b.name + " " + (b.type || "") + " " + (b.ingredients || []).map((i) => i.name).join(" ")).toLowerCase().includes(w)));
      const shown = hits.slice(0, 300);
      setKids(listBox, shown.length ? shown.map((b) => el("button", { class: "fab-row" + (b.uuid === BP.sel ? " sel" : "") + (owned(b) ? "" : " dim"), onclick: () => { BP.sel = b.uuid; draw(); } },
          el("span", { class: "fab-ic" + (owned(b) ? "" : " dim") }, bpIcon(bpIconKey(b.type, b.name), 18)),
          el("span", { class: "grow fab-name" }, el("b", {}, b.name.toUpperCase()), el("small", {}, [b.type, ownedNote(b)].filter(Boolean).join(" · ")))))
        : el("div", { class: "faint", style: "padding:14px" }, list.length ? "No blueprints match." : data.running ? "Downloading…" : "No blueprints yet."),
        hits.length > shown.length ? el("div", { class: "faint", style: "padding:8px 10px;font-size:calc(12px * var(--ts, 1))" }, `Showing ${shown.length} of ${hits.length}. Search to narrow it down.`) : null);
    }
    drawChips(); drawList();
    const lib = el("section", { class: "fab-panel" }, sec("BLUEPRINT LIBRARY", "01"),
      el("label", { class: "fab-search" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"), search), chips, listBox,
      el("div", { class: "fab-foot" }, "Bright = owned · dim = not collected yet",
        (data.unmatched || []).length ? el("div", { class: "warn", style: "margin-top:4px", title: "Game.log says you received these, but the Wiki list has no blueprint by that name. Switch them on yourself if you find them." },
          "Received but not matched: " + data.unmatched.map((u) => u.name || u).join(", ")) : null));

    const b = list.find((x) => x.uuid === BP.sel) || list[0];
    if (b && !BP.sel) BP.sel = b.uuid;
    if (!b) return el("div", { class: "fab-grid" }, lib, el("section", { class: "fab-panel fab-empty" }, data.running ? "Downloading blueprints…" : "No blueprint selected"), el("section", { class: "fab-panel" }));
    const d = detailOf(b);
    const item = itemOf(b);
    const rows = bpRows(b, d);
    const qf = qOf(b);
    const statsBox = el("div", { class: "fab-stats" });
    const avgEl = el("b", {});
    const drawStats = () => {
      const have = rows.map((r, i) => qf(r, i));
      const avg = have.length ? Math.round(have.reduce((t, x) => t + x, 0) / have.length) : 0;
      avgEl.textContent = String(avg);
      const st = bpStats(rows, (r) => qf(r));
      setKids(statsBox, st.length ? st.map((s) => {
        const span = s.hi - s.lo, frac = Math.abs(span) < 1e-9 ? 1 : (s.v - s.lo) / span;
        const good = s.better === "lower" ? 1 - frac : frac;
        const pct = (s.v - 1) * 100;
        const base = bpBase(item, s.key);
        return el("div", { class: "fab-stat" }, el("span", { class: "faint" }, s.label.toUpperCase()),
          el("span", { class: "fab-bar" }, el("span", { style: `width:${Math.round(Math.max(0.03, Math.min(1, frac)) * 100)}%;background:${good >= 0.6 ? "var(--green)" : good >= 0.3 ? "var(--text)" : "var(--amber)"}` })),
          el("b", { class: "fab-val", title: base != null ? `Base ${bpNum(base)} × ${s.v.toFixed(3)} at your quality (from ${bpNum(base * s.lo)} to ${bpNum(base * s.hi)})` : item === undefined ? "Loading the item's base stats…" : "The Wiki doesn't list a base value for this stat" },
            base != null ? bpNum(base * s.v) : item === undefined ? "…" : "—"),
          el("span", { class: "mono", title: `×${s.v.toFixed(3)} · range ${((s.lo - 1) * 100).toFixed(1)}% to ${((s.hi - 1) * 100).toFixed(1)}%` }, `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`));
      }) : el("div", { class: "faint" }, d ? "This blueprint's quality doesn't change any stats." : "Loading stats…"));
    };
    const picBox = el("div", { class: "fab-pic" }, el("span", { class: "fab-ic big" }, bpAbbr(b)));
    if (b.output_uuid) pictureFor(call("item_image", { uuid: b.output_uuid })).then((src) => { if (src) setKids(picBox, el("img", { src, alt: b.name })); });
    const isOwned = owned(b);
    const rowEls = rows.map((r, i) => {
      const h = bpHave(r.name);
      const val = el("b", { class: "fab-q" }, String(qf(r)));
      const slider = el("input", { type: "range", min: String(r.min || 0), max: String(r.max || 1000), step: "1", value: String(qf(r)), "aria-label": r.name + " quality",
        oninput: (e) => { BP.q[qKey(b, r)] = Number(e.target.value); val.textContent = e.target.value; drawStats(); } });
      const jump = (v) => () => { BP.q[qKey(b, r)] = v; slider.value = String(v); val.textContent = String(v); drawStats(); };
      return el("div", { class: "fab-mat" },
        el("div", { class: "row", style: "gap:10px" }, el("b", { class: "grow ell" }, r.slot ? el("span", { class: "faint" }, r.slot.toUpperCase() + " · ") : null, bpShort(r.name).toUpperCase()),
          el("span", { class: "mono faint" }, r.scu != null ? `${fmtScu(r.scu)} SCU` : r.qty != null ? `×${r.qty}` : ""),
          el("span", { class: h.count ? "pos" : "neg", style: "font-size:calc(12px * var(--ts, 1))", title: h.places.join(", ") }, h.count ? `HAVE ${h.count}` : "NONE STORED")),
        r.group ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, `One of ${r.group.of} options for ${r.group.name || "this slot"} (choose ${r.group.need})`) : null,
        r.mods.length ? el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1))" }, "Changes " + r.mods.map((m) => m.label || m.property_key).join(", ")) : null,
        el("div", { class: "row", style: "gap:8px;margin-top:4px" }, slider, val,
          el("button", { class: "fab-mini", title: "Lowest quality this blueprint accepts", onclick: jump(r.min || 0) }, `MIN ${r.min || 0}`),
          el("button", { class: "fab-mini", onclick: jump(r.max || 1000) }, "MAX")),
        r.min > 1 ? el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1))" }, `Needs quality ${r.min} or better`) : null);
    });
    const allSlider = el("input", { type: "range", min: "0", max: "1000", step: "1", value: "500", "aria-label": "Set every material's quality",
      oninput: (e) => { const v = Number(e.target.value); rows.forEach((r) => { BP.q[qKey(b, r)] = Math.min(r.max || 1000, Math.max(r.min || 0, v)); }); drawRight(); } });
    const missions = (d && (d.unlocking_missions_grouped || []).length ? d.unlocking_missions_grouped.map((g) => ({ t: g.label || (g.missions || []).map((m) => m.title).slice(0, 2).join(", "), c: g.chance }))
      : (d && d.unlocking_missions || []).map((m) => ({ t: m.title, c: m.chance }))).slice(0, 3);
    const pctChance = (c) => (c == null ? "" : ` · ${Math.round(c <= 1 ? c * 100 : c)}% chance`);
    const right = el("section", { class: "fab-panel" });
    function drawRight() {
      setKids(right, sec("MATERIALS AND QUALITY", "03"),
        rows.length ? el("div", { class: "fab-all" }, el("span", { class: "faint" }, "SET ALL"), allSlider) : null,
        el("div", { class: "fab-mats" }, rows.length ? rowEls : el("div", { class: "faint" }, d ? "No materials listed." : "Loading materials…")),
        el("div", { class: "faint", style: "padding:6px 14px;font-size:calc(12px * var(--ts, 1))" }, "Average quality ", avgEl, ". Each slot's material quality sets that slot's stat effect."),
        el("div", { class: "grow" }),
        sec("PROCESSING", "04"),
        el("div", { class: "fab-kv" }, el("span", { class: "faint" }, "GET THE BLUEPRINT FROM"),
          el("span", { class: "warn", style: "text-align:right" }, b.default ? "Default: every player has it" : missions.length ? missions.map((m) => m.t + pctChance(m.c)).join(" · ") : d ? "No missions listed" : "Loading…")),
        el("div", { class: "fab-kv" }, el("span", { class: "faint" }, "CRAFT TIME"), el("b", { class: "fab-big" }, b.craft_time_label || bpFmtTime(b.craft_time_seconds))),
        el("div", { class: "fab-btns" },
          b.output_uuid ? el("button", { onclick: () => openCatalogItem({ uuid: b.output_uuid, name: b.name, manufacturer: "", kind: b.type || "" }) }, "OPEN IN DATABASE") : null,
          null));
      rows.forEach((r, i) => { const s = rowEls[i].querySelector("input[type=range]"), v = rowEls[i].querySelector(".fab-q"); s.value = String(qf(r)); v.textContent = String(qf(r)); });
      drawStats();
    }
    drawRight();
    const missing = rows.filter((r) => !bpHave(r.name).count).length;
    const status = !isOwned ? ["BLUEPRINT NOT COLLECTED YET", "faint"] : !d ? ["LOADING…", "faint"] : missing ? [`MISSING ${missing} MATERIAL${missing === 1 ? "" : "S"} IN YOUR STORED INVENTORY`, "warn"] : ["READY TO CRAFT", "pos"];
    const center = el("section", { class: "fab-panel" },
      el("div", { style: "padding:14px 16px 0" },
        el("div", { class: "faint fab-label" }, [b.type, b.grade ? "GRADE " + b.grade : ""].filter(Boolean).join(" · ").toUpperCase()),
        el("div", { class: "fab-title" }, b.name.toUpperCase()),
        el("div", { class: "row", style: "gap:12px;margin-top:6px" }, el("span", { class: "fab-label " + status[1] }, status[0]), el("span", { class: "grow" }),
          el("button", { class: "fab-switch" + (isOwned ? " on" : ""), role: "switch", "aria-checked": String(isOwned),
            title: b.owned_by === "log" ? `Game.log shows you received this${b.received_at ? " on " + new Date(b.received_at).toLocaleDateString() : ""}` : b.owned_by === "default" ? "Every player starts with this blueprint" : "",
            onclick: () => {
            b.owned = !isOwned; call("set_blueprint_owned", { uuid: b.uuid, owned: b.owned }).catch((e) => toast(String(e), "error")); draw();
          } }, "I OWN THIS BLUEPRINT", el("span", { class: "knob" })))),
      picBox, sec("STATS AT YOUR MATERIAL QUALITY", "02"), statsBox,
      d && d._error ? el("div", { class: "neg", style: "padding:0 16px 12px" }, "Couldn't load details: " + d._error) : null);
    return el("div", { class: "fab-grid" }, lib, center, right);
  }

  // ---------- Dismantle ----------
  function dismantleView() {
    const list = data.items;
    const mine = bpOwnedItems(list);
    const sub = el("div", { class: "fab-sub" },
      el("button", { class: BP.dtab === "owned" ? "on" : "", onclick: () => { BP.dtab = "owned"; draw(); } }, "ITEMS I OWN"),
      el("button", { class: BP.dtab === "material" ? "on" : "", onclick: () => { BP.dtab = "material"; draw(); } }, "MATERIAL SEARCH"));
    const pick = (uuid) => { BP.dsel = uuid; draw(); };
    const itemRow = (b, count, places) => el("button", { class: "fab-row" + (b.uuid === BP.dsel ? " sel" : "") + (count ? "" : " dim"), onclick: () => pick(b.uuid) },
      el("span", { class: "fab-ic" + (count ? "" : " dim") }, bpAbbr(b)),
      el("span", { class: "grow fab-name" }, el("b", {}, b.name.toUpperCase()), el("small", { class: count ? "pos" : "" }, count ? `You have ×${count} · ${places.join(", ")}` : "None in your inventory")));
    let left, middle = null;
    if (BP.dtab === "owned") {
      const box = el("div", { class: "fab-list" });
      const drawMine = () => {
        const w = BP.dQuery.toLowerCase().split(/\s+/).filter(Boolean);
        const hits = mine.filter((e) => w.every((x) => (e.b.name + " " + e.places.join(" ") + " " + (e.b.type || "")).toLowerCase().includes(x)));
        setKids(box, hits.length ? hits.map((e) => itemRow(e.b, e.count, e.places)) : el("div", { class: "faint", style: "padding:14px" },
          mine.length ? "Nothing matches." : "None of your stored items have a blueprint listed yet. Open your inventory in the game so Bastion sees it."));
      };
      drawMine();
      left = el("section", { class: "fab-panel" }, sec("YOUR ITEMS", "01"), sub,
        el("label", { class: "fab-search" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"),
          el("input", { placeholder: "Search your items or where they are", value: BP.dQuery, "aria-label": "Search your items", oninput: (e) => { BP.dQuery = e.target.value; drawMine(); } })),
        box, el("div", { class: "fab-foot" }, "From your stored inventory in Bastion"));
      if (!mine.some((e) => e.b.uuid === BP.dsel)) BP.dsel = mine[0] ? mine[0].b.uuid : null;
    } else {
      const mats = new Map();
      for (const b of list) for (const r of b.returns || []) {
        const k = normName(bpShort(r.name));
        const e = mats.get(k) || { name: bpShort(r.name), items: [] };
        e.items.push(b);
        mats.set(k, e);
      }
      const all = [...mats.values()].sort((a, b) => a.name.localeCompare(b.name));
      if (!BP.mSel && all[0]) BP.mSel = all.find((m) => /corundum/i.test(m.name))?.name || all[0].name;
      const mineIds = new Set(mine.map((e) => e.b.uuid));
      const box = el("div", { class: "fab-list" });
      const drawMats = () => {
        const q = BP.mQuery.toLowerCase().trim();
        setKids(box, all.filter((m) => !q || m.name.toLowerCase().includes(q)).map((m) => {
          const have = m.items.filter((b) => mineIds.has(b.uuid)).length;
          return el("button", { class: "fab-row" + (m.name === BP.mSel ? " sel" : ""), onclick: () => { BP.mSel = m.name; BP.dsel = null; draw(); } },
            el("span", { class: "grow fab-name" }, el("b", {}, m.name.toUpperCase()),
              el("small", {}, `${m.items.length} item${m.items.length === 1 ? " gives" : "s give"} it back${have ? ` · you have ${have}` : ""}`)),
            el("span", { class: "mono " + (have ? "pos" : "faint") }, String(m.items.length)));
        }));
      };
      drawMats();
      left = el("section", { class: "fab-panel" }, sec("MATERIALS", "01"), sub,
        el("label", { class: "fab-search" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"),
          el("input", { placeholder: "Search materials", value: BP.mQuery, "aria-label": "Search materials", oninput: (e) => { BP.mQuery = e.target.value; drawMats(); } })),
        box, el("div", { class: "fab-foot" }, "Every material an item can give back"));
      const m = mats.get(normName(BP.mSel || ""));
      const items = (m ? m.items : []).slice().sort((a, b) => (mineIds.has(b.uuid) - mineIds.has(a.uuid)) || a.name.localeCompare(b.name));
      if (!items.some((x) => x.uuid === BP.dsel)) BP.dsel = items[0] ? items[0].uuid : null;
      const mineBy = new Map(mine.map((e) => [e.b.uuid, e]));
      middle = el("section", { class: "fab-panel" }, sec("GIVES BACK " + String(BP.mSel || "").toUpperCase(), "02"),
        el("div", { class: "faint fab-label", style: "padding:0 12px 8px" }, `${items.length} ITEM${items.length === 1 ? "" : "S"} · ${items.filter((b) => mineIds.has(b.uuid)).length} IN YOUR INVENTORY`),
        el("div", { class: "fab-list" }, items.slice(0, 300).map((b) => { const e = mineBy.get(b.uuid); return itemRow(b, e ? e.count : 0, e ? e.places : []); })),
        el("div", { class: "fab-foot" }, "Bright = you have some to dismantle"));
    }
    const b = list.find((x) => x.uuid === BP.dsel);
    const e = b && mine.find((x) => x.b.uuid === b.uuid);
    const have = e ? e.count : 0;
    const qty = have ? Math.min(have, BP.dQty[b.uuid] || 1) : 1;
    let detail;
    if (!b) detail = el("section", { class: "fab-panel fab-empty" }, "Pick an item");
    else {
      const setQty = (n) => { BP.dQty[b.uuid] = Math.max(1, Math.min(have, n)); draw(); };
      const value = (b.returns || []).reduce((t, r) => { const p = prices.get(matKey(r.name)); return p && r.quantity_scu ? t + p * r.quantity_scu : t; }, 0);
      const picBox = el("div", { class: "fab-pic", style: "height:180px" }, el("span", { class: "fab-ic big" }, bpAbbr(b)));
      if (b.output_uuid) pictureFor(call("item_image", { uuid: b.output_uuid })).then((src) => { if (src) setKids(picBox, el("img", { src, alt: b.name })); });
      detail = el("section", { class: "fab-panel" },
        el("div", { style: "padding:14px 16px 0" },
          el("div", { class: "faint fab-label" }, [b.type, e ? e.places.join(", ") : "not in your inventory"].filter(Boolean).join(" · ").toUpperCase()),
          el("div", { class: "fab-title" }, b.name.toUpperCase()),
          el("div", { class: "fab-label " + (owned(b) ? "pos" : "warn"), style: "margin-top:6px" }, owned(b) ? "YOU OWN THIS BLUEPRINT: YOU CAN CRAFT IT AGAIN" : "YOU DON'T OWN THIS BLUEPRINT YET")),
        BP.dtab === "material" && BP.mSel ? el("div", { class: "fab-note" }, "GIVES BACK ",
          el("b", {}, fmtScu(((b.returns || []).find((r) => normName(bpShort(r.name)) === normName(BP.mSel)) || {}).quantity_scu || 0) + " SCU"), " " + String(BP.mSel).toUpperCase() + " EACH") : null,
        picBox, sec("HOW MANY", "02"),
        have ? el("div", { class: "row", style: "gap:10px;padding:0 16px" },
          el("button", { class: "fab-step", "aria-label": "One fewer", onclick: () => setQty(qty - 1) }, "−"), el("b", { class: "fab-big", style: "min-width:44px;text-align:center" }, String(qty)),
          el("button", { class: "fab-step", "aria-label": "One more", onclick: () => setQty(qty + 1) }, "+"), el("span", { class: "faint" }, `OF ${have} YOU HAVE`), el("span", { class: "grow" }),
          el("button", { class: "fab-mini", onclick: () => setQty(have) }, `ALL ${have}`))
          : el("div", { class: "fab-note warn" }, "You don't have any of these in your stored inventory. Figures are for one."),
        sec("MATERIALS BACK ARE WORTH", "03"),
        el("div", { class: "fab-kv", style: "padding:0 16px 14px" }, el("span", { class: "faint" }, "At UEX average sell prices"), el("b", { class: "fab-big" }, value ? `≈ ${fmt(value * qty)} aUEC` : "—")));
    }
    const returns = el("section", { class: "fab-panel" }, sec("MATERIALS RETURNED", "04"),
      el("div", { class: "fab-mats" }, b && (b.returns || []).length ? b.returns.map((r) => el("div", { class: "fab-mat row", style: "gap:10px" },
        el("b", { class: "grow ell" }, bpShort(r.name).toUpperCase()), el("span", { class: "mono faint" }, r.quantity_scu != null ? `${fmtScu(r.quantity_scu * qty)} SCU` : "—")))
        : el("div", { class: "faint" }, b ? "No returns listed." : "")),
      el("div", { class: "faint", style: "padding:8px 14px;font-size:calc(12px * var(--ts, 1))" }, "Returned materials go to the inventory you dismantle from."),
      el("div", { class: "grow" }), sec("PROCESSING", "05"),
      el("div", { class: "fab-kv" }, el("span", { class: "faint" }, "DISMANTLE TIME"), el("b", { class: "fab-big" }, b && b.dismantle ? (b.dismantle.time_label || bpFmtTime(b.dismantle.time_seconds)) : "—")),
      b && b.dismantle && b.dismantle.efficiency != null ? el("div", { class: "fab-kv" }, el("span", { class: "faint" }, "EFFICIENCY"), el("b", {}, `${Math.round(b.dismantle.efficiency * (b.dismantle.efficiency <= 1 ? 100 : 1))}%`)) : null,
      b ? el("div", { class: "fab-btns" }, el("button", { class: "go", onclick: () => { BP.mode = "craft"; BP.sel = b.uuid; BP.cat = "All"; BP.query = ""; draw(); } }, owned(b) ? "CRAFT ONE INSTEAD" : "SEE ITS BLUEPRINT")) : null);
    return el("div", { class: "fab-grid" + (BP.dtab === "material" ? " mat" : "") }, left, middle || detail, middle ? detail : returns);
  }

  // ---------- Library (cards, sets, wanted, catching up) ----------
  const setOwned = (b, on) => {
    b.owned = on;
    if (on) { b.wanted = false; b.owned_by = "you"; b.marked_at = Date.now() / 1000; }
    call("set_blueprint_owned", { uuid: b.uuid, owned: on }).catch((e) => toast(String(e), "error"));
    draw();
  };
  const setWanted = (b, on) => {
    b.wanted = on;
    call("set_blueprint_wanted", { uuid: b.uuid, wanted: on }).catch((e) => toast(String(e), "error"));
    draw();
  };
  let hist = null;
  const loadHist = () => call("blueprint_history").then((h) => { hist = h; if (S.page === "blueprints" && BP.view === "library") drawSide(); }).catch(() => {});
  let side = null, drawSide = () => {};

  function libraryView() {
    const list = data.items;
    if (BP.cat !== "All" && !BP_GROUPS.some((g) => g.key === BP.cat)) BP.cat = "All";
    const sets = bpSets(list);
    const setOf = new Map();
    for (const s of sets.values()) for (const b of s.items) setOf.set(b.uuid, s);
    const inCat = (b) => BP.cat === "All" || bpGroup(b.type, b.name) === BP.cat;
    const inView = (b) => inCat(b) && bpInSub(b);
    const FILTERS = [["all", "Everything"], ["owned", "Owned"], ["missing", "Missing"], ["wanted", "Wanted"], ["craft", "Can craft now"]];
    const passes = (b) => BP.lf === "all" || (BP.lf === "owned" ? b.owned : BP.lf === "missing" ? !b.owned : BP.lf === "wanted" ? b.wanted : bpCanCraft(b));
    const words = () => BP.query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (b) => words().every((w) => (b.name + " " + (b.type || "") + " " + (b.ingredients || []).map((i) => i.name).join(" ")).toLowerCase().includes(w));

    // Category tabs: icon, name and how much of it you own.
    const tabs = el("div", { class: "bpl-tabs", role: "group", "aria-label": "Categories" },
      [{ key: "All", label: "All" }, ...BP_GROUPS].map((g) => {
        const items = list.filter((b) => g.key === "All" || bpGroup(b.type, b.name) === g.key);
        const own = items.filter((b) => b.owned).length;
        const on = BP.cat === g.key;
        return el("button", { class: "bpl-tab" + (on ? " on" : "") + (items.length ? "" : " empty"), "aria-pressed": String(on), "aria-label": `${g.label}, ${own} of ${items.length} owned`,
          title: `${g.label}: ${own} of ${items.length} owned`, onclick: () => { BP.cat = g.key; BP.sub = ""; BP.lsel = null; draw(); } },
          g.key === "All" ? bpIcon("all", 20) : bpTabIcon(g.key), el("span", { class: "bpl-tab-l" }, g.label),
          el("span", { class: "bpl-tab-bar", "aria-hidden": "true" }, el("span", { style: `width:${items.length ? Math.round((own / items.length) * 100) : 0}%` })));
      }));

    const grid = el("div", { class: "bpl-main" });
    const search = el("input", { placeholder: BP.cat === "All" ? "Search all blueprints or materials" : `Search ${(BP_GROUPS.find((g) => g.key === BP.cat) || {}).label.toLowerCase()} or materials`,
      value: BP.query, "aria-label": "Search blueprints", oninput: (e) => { BP.query = e.target.value; drawGrid(); } });
    const filterRow = () => el("div", { class: "bpl-filters" },
      el("label", { class: "fab-search grow", style: "margin:0" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"), search),
      FILTERS.map(([k, l]) => el("button", { class: "fab-chip" + (BP.lf === k ? " on" : "") + (k === "craft" ? " good" : ""), "aria-pressed": String(BP.lf === k), onclick: () => { BP.lf = k; drawGrid(); } },
        k === "wanted" ? bpStar(true, 11) : null, l)),
      el("button", { class: "fab-chip" + (BP.quick ? " on good" : ""), "aria-pressed": String(BP.quick), title: "Click cards to mark them owned or not, without opening them",
        onclick: () => { BP.quick = !BP.quick; drawGrid(); } }, "Quick mark"));

    const card = (b) => {
      const can = bpCanCraft(b);
      const s = setOf.get(b.uuid), slot = s ? (bpSlotOf(b.name) || {}).slot : "";
      const foot = can ? el("span", { class: "bpl-pill good" }, "Can craft now")
        : b.owned ? el("span", { class: "faint" }, bpSource(b))
        : el("span", { class: "muted" }, b.default ? "" : b.missions ? `${b.missions} contract${b.missions === 1 ? "" : "s"}` : "Not collected yet");
      return el("button", { class: "bpl-card" + (b.uuid === BP.lsel ? " sel" : "") + (b.owned ? "" : " dim") + (BP.quick ? " quick" : ""),
          "aria-label": `${b.name}, ${b.owned ? "owned" : "missing"}${b.wanted ? ", wanted" : ""}`,
          onclick: () => { if (BP.quick) return setOwned(b, !b.owned); BP.lsel = BP.lsel === b.uuid ? null : b.uuid; draw(); } },
        el("span", { class: "bpl-card-top" }, bpThumb(b, 52),
          el("span", { class: "row", style: "gap:6px" }, b.wanted ? bpStar(true) : null,
            BP.quick ? el("span", { class: "bpl-check" + (b.owned ? " on" : ""), "aria-hidden": "true" }, b.owned ? "✓" : "")
              : el("span", { class: "bpl-pill " + (b.owned ? "pos" : "") }, b.owned ? "Owned" : "Missing"))),
        el("span", { class: "bpl-card-name" }, b.name),
        el("span", { class: "faint bpl-card-sub" }, [slot || b.type, b.grade ? "Grade " + b.grade : ""].filter(Boolean).join(" · ")),
        b.pending ? el("span", { class: "bpl-new", title: "The Star Citizen Wiki doesn't list this blueprint yet. Its recipe appears once the Wiki adds it." }, "NOT IN THE WIKI YET") : null,
        el("span", { class: "bpl-card-foot" }, foot));
    };
    const cards = (items) => el("div", { class: "bpl-cards" }, items.map(card));
    // Long lists: a page of cards and a button for the next.
    const PAGE = 120;
    const pagedCards = (items) => {
      const box = el("div", {});
      let n = 0;
      const more = () => {
        const next = items.slice(n, n + PAGE);
        n += next.length;
        box.querySelector(".bpl-more")?.remove();
        box.append(cards(next));
        if (n < items.length) box.append(el("button", { class: "bpl-more", onclick: more }, `Show ${Math.min(PAGE, items.length - n)} more · ${items.length - n} left`));
      };
      more();
      return box;
    };
    const head = (title, right) => el("div", { class: "bpl-h" }, el("span", {}, title), right || null);

    function drawGrid() {
      const kids = [filterRow()];
      const q = words().length;
      // Overview: All, nothing typed, Everything.
      if (BP.cat === "All" && !q && BP.lf === "all") {
        const wanted = list.filter((b) => b.wanted), craft = list.filter(bpCanCraft);
        kids.push(head(el("span", { class: "row", style: "gap:6px" }, bpStar(true, 14), `Wanted · ${wanted.length}`),
          wanted.length > 8 ? el("button", { class: "link", onclick: () => { BP.lf = "wanted"; drawGrid(); } }, `See all ${wanted.length}`) : null));
        kids.push(wanted.length ? cards(wanted.slice(0, 8)) : el("div", { class: "bpl-empty" }, "Star a blueprint you're after and it shows up here, with the contracts that can give it."));
        kids.push(head(`Can craft now · ${craft.length}`, craft.length > 8 ? el("button", { class: "link", onclick: () => { BP.lf = "craft"; drawGrid(); } }, `See all ${craft.length}`) : null));
        kids.push(craft.length ? cards(craft.slice(0, 8)) : el("div", { class: "bpl-empty" }, S.inv ? "None of your owned blueprints have every material in your stored inventory." : "Open your inventory in the game so Bastion can see your materials."));
        kids.push(head(`All blueprints · ${list.length}`, el("span", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, `${list.filter((b) => b.owned).length} owned`)));
        kids.push(list.length ? pagedCards(list.slice().sort((a, b) => a.name.localeCompare(b.name))) : el("div", { class: "bpl-empty" }, data.running ? "Downloading blueprints…" : "No blueprints yet. Press Refresh."));
      } else {
        const hits = list.filter((b) => inView(b) && passes(b) && matches(b));
        const bySet = BP.groupBy === "set" && (BP.cat === "armor" || BP.cat === "clothing");
        if (BP.cat !== "All") {
          const all = list.filter(inCat), own = all.filter((b) => b.owned).length;
          const done = [...sets.values()].filter((s) => s.items.some(inCat) && s.items.every((b) => b.owned)).length;
          kids.unshift(el("div", { class: "bpl-cathead" }, bpTabIcon(BP.cat), el("b", { class: "bpl-cat" }, (BP_GROUPS.find((g) => g.key === BP.cat) || {}).label.toUpperCase()),
            bpRing(own, all.length, 44, 4), el("span", { class: "muted" }, el("b", { style: "color:var(--text)" }, String(own)), ` of ${all.length} owned · ${all.filter((b) => b.wanted).length} wanted`,
              BP.cat === "armor" || BP.cat === "clothing" ? ` · ${done} set${done === 1 ? "" : "s"} complete` : ""),
            el("span", { class: "grow" }),
            BP.cat === "armor" || BP.cat === "clothing" ? el("label", { class: "row muted", style: "gap:6px;font-size:calc(13px * var(--ts, 1))" }, "Group by",
              el("select", { onchange: (e) => { BP.groupBy = e.target.value; drawGrid(); } }, [["set", "Set"], ["none", "Nothing"]].map(([v, l]) => el("option", { value: v, selected: BP.groupBy === v }, l)))) : null));
          kids.splice(1, 0, bpSubChips(list, () => drawGrid()));
        }
        if (!hits.length) kids.push(el("div", { class: "bpl-empty" }, list.length ? "No blueprints match." : data.running ? "Downloading blueprints…" : "No blueprints yet. Press Refresh."));
        else if (bySet) {
          const shown = new Set();
          const groups = [...sets.values()].filter((s) => s.items.some((b) => hits.includes(b)))
            .sort((a, b) => (a.items.filter((x) => !x.owned).length - b.items.filter((x) => !x.owned).length) || a.name.localeCompare(b.name));
          for (const s of groups) {
            const own = s.items.filter((b) => b.owned).length;
            kids.push(head(s.name + " set", el("span", { class: "row", style: "gap:10px" },
              el("span", { class: "bpl-bar" }, el("span", { style: `width:${Math.round((own / s.items.length) * 100)}%` })), el("span", { class: "mono muted" }, `${own}/${s.items.length}`))));
            const items = s.items.filter((b) => hits.includes(b));
            items.forEach((b) => shown.add(b.uuid));
            kids.push(cards(items));
          }
          const rest = hits.filter((b) => !shown.has(b.uuid));
          if (rest.length) { kids.push(head("Not in a set")); kids.push(pagedCards(rest)); }
        } else {
          kids.push(pagedCards(hits));
          if (hits.length > 200) kids.push(el("div", { class: "faint" }, `Showing 200 of ${hits.length}. Search to narrow it down.`));
        }
      }
      setKids(grid, kids);
      const s = grid.querySelector("input");
      if (s && document.activeElement !== s && q) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
    }

    // Right side: the selected blueprint, or your collection at a glance.
    side = el("aside", { class: "bpl-side" });
    drawSide = () => {
      const b = list.find((x) => x.uuid === BP.lsel);
      if (b) return setKids(side, drawer(b));
      const own = list.filter((x) => x.owned).length, wanted = list.filter((x) => x.wanted), craft = list.filter(bpCanCraft).length;
      const close = [...sets.values()].map((s) => ({ s, miss: s.items.filter((x) => !x.owned) })).filter((x) => x.miss.length && x.miss.length < x.s.items.length && x.miss.length <= 2)
        .sort((a, b) => a.miss.length - b.miss.length || b.s.items.length - a.s.items.length).slice(0, 4);
      // Best contracts: the ones that can give the most of what you want.
      const pending = wanted.slice(0, 40).filter((x) => !detailOf(x));
      const best = new Map();
      for (const w of wanted.slice(0, 40)) for (const m of bpMissions(BP.details[w.uuid])) {
        const e = best.get(m.title) || { ...m, items: [] };
        e.items.push(w.name);
        best.set(m.title, e);
      }
      const top = [...best.values()].sort((a, b) => b.items.length - a.items.length || a.title.localeCompare(b.title)).slice(0, 5);
      const recent = (hist && hist.events || []).slice(0, 4);
      const ago = (s) => { const d = new Date(s); return isNaN(d) ? "" : d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { month: "short", day: "numeric" }); };
      const srcWord = { log: "From the game", you: "Marked by you", import: "Imported" };
      setKids(side,
        el("section", { class: "bpl-box bpl-sum" }, bpRing(own, list.length),
          el("div", {}, el("div", { class: "bpl-sum-n" }, String(own), el("small", {}, ` of ${list.length}`)),
            el("div", { class: "muted", style: "font-size:calc(12.5px * var(--ts, 1));margin-top:4px" }, `${wanted.length} wanted · ${craft} you can craft now`))),
        wanted.length ? el("section", { class: "bpl-box" }, el("div", { class: "fab-sec" }, el("span", {}, "// BEST CONTRACTS FOR YOUR WANTED"), el("span", { class: "faint" }, String(wanted.length))),
          el("div", { class: "bpl-box-in" }, top.length ? top.map((m) => el("div", { class: "bpl-li" },
            el("span", { class: "grow" }, el("b", {}, m.title), el("small", { class: "muted", title: m.items.join(", ") }, [m.where, m.items.length > 1 ? `${m.items.length} you want` : m.items[0]].filter(Boolean).join(" · "))),
            el("span", { class: "mono " + (m.items.length > 1 ? "pos" : "muted") }, "×" + m.items.length)))
            : el("div", { class: "faint", style: "padding:6px 0" }, pending.length ? `Looking up contracts for ${pending.length}…` : "The Wiki lists no contracts for these."),
            el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1));padding-top:6px" }, "Mission data from the Star Citizen Wiki."))) : null,
        close.length ? el("section", { class: "bpl-box" }, el("div", { class: "fab-sec" }, el("span", {}, "// CLOSEST SETS"), el("span", {})),
          el("div", { class: "bpl-box-in" }, close.map(({ s, miss }) => el("button", { class: "bpl-li btn", onclick: () => { BP.cat = bpGroup(s.items[0].type, s.items[0].name); BP.lsel = miss[0].uuid; BP.lf = "all"; BP.query = ""; draw(); } },
            el("span", { class: "grow" }, el("b", {}, s.name), el("small", { class: "muted" }, "Missing " + miss.map((x) => (bpSlotOf(x.name) || {}).slot || x.name).join(", "))),
            el("span", { class: "mono" }, `${s.items.length - miss.length}/${s.items.length}`))))) : null,
        el("section", { class: "bpl-box" }, el("div", { class: "fab-sec" }, el("span", {}, "// RECENTLY ADDED"), el("button", { class: "link", onclick: () => openBlueprintHistory(list) }, "History")),
          el("div", { class: "bpl-box-in" }, recent.length ? recent.map((e) => el("div", { class: "bpl-li" },
            el("span", { class: "grow" }, el("b", {}, e.name), el("small", { class: "muted" }, srcWord[e.source] || "")), el("span", { class: "mono muted" }, ago(e.at))))
            : el("div", { class: "faint", style: "padding:6px 0" }, hist ? "Nothing yet." : "Loading…"),
            (data.unmatched || []).length ? el("button", { class: "bpl-warnrow", onclick: () => openBlueprintHistory(list) },
              `${data.unmatched.length} from the game couldn't be matched. Check them`) : null)));
    };
    const drawer = (b) => {
      const d = detailOf(b);
      const s = setOf.get(b.uuid);
      const sOwn = s ? s.items.filter((x) => x.owned).length : 0;
      const ms = bpMissions(d);
      const can = bpCanCraft(b);
      return el("section", { class: "bpl-box bpl-drawer" },
        el("div", { class: "fab-sec" }, el("span", {}, "// SELECTED"), el("button", { class: "link", "aria-label": "Close", onclick: () => { BP.lsel = null; draw(); } }, "✕")),
        el("div", { class: "bpl-box-in", style: "display:grid;gap:12px" },
          el("div", { class: "row", style: "gap:12px" }, bpThumb(b, 72),
            el("div", {}, el("div", { class: "bpl-d-name" }, b.name), el("div", { class: "muted", style: "font-size:calc(12px * var(--ts, 1))" },
              [b.type, b.grade ? "Grade " + b.grade : "", (b.craft_time_label || "") && b.craft_time_label + " to craft"].filter(Boolean).join(" · ")))),
          b.output_uuid && canAdmin() ? (() => { const box = el("div", {}); itemInfo(b.output_uuid).then((r) => setKids(box, itemPictureTools(b.output_uuid, b.name, !!(r && r.ours), () => draw()))); return box; })() : null,
          el("div", { class: "row", style: "gap:6px;flex-wrap:wrap" },
            el("span", { class: "bpl-pill " + (b.owned ? "pos" : "") }, b.owned ? "Owned" : "Missing"),
            b.owned ? el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, bpSource(b))
              : el("button", { class: "bpl-pill btn" + (b.wanted ? " wanted" : ""), "aria-pressed": String(!!b.wanted), onclick: () => setWanted(b, !b.wanted) }, bpStar(!!b.wanted, 11), b.wanted ? "Wanted" : "Want it")),
          s && !b.owned && s.items.length - sOwn === 1 ? el("div", { class: "bpl-note" }, "The last piece of your ", el("b", {}, s.name), ` set (${sOwn} of ${s.items.length}).`)
            : s ? el("div", { class: "muted", style: "font-size:calc(12.5px * var(--ts, 1))" }, `Part of the ${s.name} set: you have ${sOwn} of ${s.items.length}.`) : null,
          can ? el("div", { class: "bpl-note" }, "Everything it needs is in your stored inventory.") : null,
          el("div", {}, el("div", { class: "bpl-d-h" }, "MATERIALS"),
            (b.ingredients || []).length ? b.ingredients.map((i) => { const h = bpHave(i.name); return el("div", { class: "bpl-li" },
              el("b", { class: "grow" }, bpShort(i.name)), el("span", { class: "mono" }, i.quantity_scu != null ? `${fmtScu(i.quantity_scu)} SCU` : i.quantity != null ? `×${i.quantity}` : ""),
              el("span", { class: h.count ? "pos" : "warn", style: "font-size:calc(12px * var(--ts, 1));min-width:84px;text-align:right", title: h.places.join(", ") }, h.count ? `${h.count} stored` : "none stored")); })
              : el("div", { class: "faint" }, b.pending ? "Not known yet: the Star Citizen Wiki doesn't list this blueprint." : "None listed.")),
          b.pending ? el("div", { class: "muted", style: "font-size:calc(12.5px * var(--ts, 1))" }, "Game.log shows you received this. Its recipe, quality bonuses and contracts appear once the Wiki adds it, and Bastion links it up by name.")
          : b.default ? el("div", { class: "muted", style: "font-size:calc(12.5px * var(--ts, 1))" }, "Every player starts with this blueprint.")
            : el("div", {}, el("div", { class: "bpl-d-h" }, ms.length ? `GET IT FROM · ${ms.length} CONTRACT${ms.length === 1 ? "" : "S"}` : "GET IT FROM"),
              ms.length ? ms.slice(0, 5).map((m) => el("div", { class: "bpl-li" }, el("span", { class: "grow" }, el("b", {}, m.title),
                el("small", { class: "muted" }, [m.where, m.kind].filter(Boolean).join(" · "))), m.chance != null ? el("span", { class: "mono muted", title: "Chance this contract gives it" }, bpPct(m.chance)) : null))
                : el("div", { class: "faint" }, d ? "The Wiki lists no contracts for it." : "Loading…")),
          el("div", { class: "row", style: "gap:8px" },
            b.pending ? null : el("button", { class: "primary grow", onclick: () => { BP.view = "detail"; BP.sel = b.uuid; draw(); } }, "Full details"),
            el("button", { class: "grow", onclick: () => setOwned(b, !b.owned) }, b.owned ? "I don't own it" : "I own it"))));
    };

    // Catching up: Bastion only sees blueprints in the saved logs.
    const caught = bpLocalGet("bpl-caught") === "1";
    const notice = !caught && data.logs_since ? el("div", { class: "bpl-catch" },
      el("div", { class: "grow" }, el("b", {}, "Got blueprints before " + new Date(data.logs_since).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) + "?"),
        el("div", { class: "muted", style: "font-size:calc(12.5px * var(--ts, 1))" }, "Bastion finds blueprints in your saved game logs, and those start then. Add older ones yourself: import a list, or switch on Quick mark and click the ones you have.")),
      el("button", { class: "small", onclick: () => openBlueprintImport(() => PAGES.blueprints.redraw()) }, "Import a list"),
      el("button", { class: "small", onclick: () => { BP.quick = true; BP.lf = "missing"; draw(); } }, "Quick mark"),
      el("button", { class: "ghost small", onclick: () => { bpLocalSet("bpl-caught", "1"); draw(); } }, "I'm caught up")) : null;

    drawGrid();
    drawSide();
    if (!hist) loadHist();
    return el("div", { class: "bpl" }, tabs, notice, bpBehindNotice(data), el("div", { class: "bpl-body" }, grid, side));
  }

  function draw() {
    if (holdWhileSliding(draw)) return;
    drawHeader();
    setKids(body, BP.mode === "craft" ? (BP.view === "library" ? libraryView() : craftView()) : dismantleView());
  }
  PAGES.blueprints.redraw = () => call("blueprints").then((d) => { data = d || data; hist = null; if (S.page === "blueprints") draw(); }).catch(() => {});

  Promise.all([call("blueprints").catch(() => ({ items: [] })), S.inv ? S.inv : call("get_inventory").catch(() => null), uexCached("commodities").catch(() => [])]).then(([d, inv, comms]) => {
    data = d || data;
    if (inv) S.inv = inv;
    for (const c of comms || []) if (c.price_sell) prices.set(matKey(c.name), Number(c.price_sell));
    draw();
    if (data.running) {
      const t = setInterval(() => { if (S.page !== "blueprints") return clearInterval(t); PAGES.blueprints.redraw(); if (!data.running) clearInterval(t); }, 3000);
    }
  });
  setKids(body, el("div", { class: "empty" }, "Loading blueprints…"));
  return root;
};

// ---------------------------------------------------------------------------
// Cargo Grids (Lookup › Cargo Grids): each ship's cargo grids in 3D, built by
// hand from 1 SCU cells (the admin's layouts). The Wiki gives total SCU and the
// largest box; its grid sizes are shown to the admin as a reference only.
// ---------------------------------------------------------------------------
const CG = { zoom: 1, limits: {}, ship: null, query: "", yaw: 35, tilt: 58, boxes: true, tags: (() => { try { return localStorage.getItem("bastion.cgTags") !== "off"; } catch { return true; } })(), size: null, sel: -1, edit: false, draft: null, agrid: 0, tool: "add", brush: [1, 1, 1], undo: [], data: {}, layouts: {}, admin: false };
const CG_BOX = { 1: [1, 1, 1], 2: [2, 1, 1], 4: [2, 2, 1], 8: [2, 2, 2], 16: [2, 4, 2], 24: [2, 6, 2], 32: [2, 8, 2] };
const CG_SIZES = [32, 24, 16, 8, 4, 2, 1];
const CG_CELL = 1.25;
const cgKey = (n) => String(n || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ");
const cgLetter = (i) => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26)) : "");
// A grid's cells, with its bounding box.
function cgShape(g) {
  const cells = (g.cells || []).filter((c) => Array.isArray(c) && c.length === 3);
  if (!cells.length) return { name: g.name || "", cells, set: new Set(), x0: 0, y0: 0, z0: 0, w: 0, l: 0, h: 0, scu: 0 };
  const xs = cells.map((c) => c[0]), ys = cells.map((c) => c[1]), zs = cells.map((c) => c[2]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), z0 = Math.min(...zs);
  return { name: g.name || "", cells, set: new Set(cells.map((c) => c.join())), x0, y0, z0, w: Math.max(...xs) - x0 + 1, l: Math.max(...ys) - y0 + 1, h: Math.max(...zs) - z0 + 1, scu: cells.length };
}
// Containers keep their height: they only turn flat on the floor.
function cgFit(g, n) {
  const b = CG_BOX[n];
  let best = { count: 0, o: b };
  for (const o of [[b[0], b[1], b[2]], [b[1], b[0], b[2]]]) {
    const c = Math.floor(g.w / o[0]) * Math.floor(g.l / o[1]) * Math.floor(g.h / o[2]);
    if (c > best.count) best = { count: c, o };
  }
  return best;
}
// Packing: biggest boxes first, each size up to its max (none = no max), then
// the space left goes to the next size down. Boxes stay inside the grid's
// cells, sit on its floor or on other boxes, keep their height and only turn flat.
function cgPack(shapes, top, limits) {
  const sizes = CG_SIZES.filter((n) => n <= top);
  const out = shapes.map(() => ({ boxes: [], counts: {} }));
  const totals = {};
  const occ = shapes.map((g) => {
    const o = new Uint8Array(g.w * g.l * g.h).fill(2); // 2 = not part of the grid
    for (const c of g.cells) o[((c[2] - g.z0) * g.l + (c[1] - g.y0)) * g.w + (c[0] - g.x0)] = 0;
    return o;
  });
  for (const n of sizes) {
    let left = limits && limits[n] != null ? limits[n] : Infinity;
    const b = CG_BOX[n];
    for (let gi = 0; gi < shapes.length && left > 0; gi++) {
      const g = shapes[gi], o = occ[gi];
      const at = (x, y, z) => (z * g.l + y) * g.w + x;
      const free = (x, y, z, w, l, h) => {
        if (x + w > g.w || y + l > g.l || z + h > g.h) return false;
        for (let k = z; k < z + h; k++) for (let j = y; j < y + l; j++) for (let i = x; i < x + w; i++) if (o[at(i, j, k)]) return false;
        if (z > 0) for (let j = y; j < y + l; j++) for (let i = x; i < x + w; i++) if (!o[at(i, j, z - 1)]) return false;
        return true;
      };
      const orients = cgFit(g, n).o[0] === b[0] ? [[b[0], b[1]], [b[1], b[0]]] : [[b[1], b[0]], [b[0], b[1]]];
      for (let z = 0; z + b[2] <= g.h && left > 0; z++) for (let y = 0; y < g.l && left > 0; y++) for (let x = 0; x < g.w && left > 0; x++) {
        for (const [w, l] of orients) {
          if (!free(x, y, z, w, l, b[2])) continue;
          for (let k = z; k < z + b[2]; k++) for (let j = y; j < y + l; j++) for (let i = x; i < x + w; i++) o[at(i, j, k)] = 1;
          out[gi].boxes.push({ x: x + g.x0, y: y + g.y0, z: z + g.z0, w, l, h: b[2], n });
          out[gi].counts[n] = (out[gi].counts[n] || 0) + 1;
          totals[n] = (totals[n] || 0) + 1;
          left--;
          break;
        }
      }
    }
  }
  return { grids: out, totals, scu: Object.entries(totals).reduce((t, [n, c]) => t + n * c, 0) };
}
const CG_SHADE = { 32: ["#8a4310", "#c2611e", "#a85218"], 24: ["#9c4e12", "#d6782a", "#bb6220"], 16: ["#c96f17", "#f5a54a", "#e08423"], 8: ["#b8841a", "#f2c45a", "#d9a332"], 4: ["#8f8a2a", "#d4cd5c", "#b5ae42"], 2: ["#5f8a3a", "#9fcf6e", "#7fae52"], 1: ["#3c7d78", "#7cc6bf", "#5aa39d"] };
const cgLimits = () => (CG.limits[cgKey(CG.ship)] ||= {});
const cgMixed = () => Object.keys(cgLimits()).length > 0;
// Wiki grids (sizes only, no positions) as cells, side by side in rows.
function cgFromWiki(grids) {
  let x = 0, y = 0, rowD = 0;
  return (grids || []).filter((g) => g.w > 0 && g.l > 0 && g.h > 0).map((g) => {
    if (x > 0 && x + g.w > 14) { x = 0; y += rowD + 1; rowD = 0; }
    const cells = [];
    for (let k = 0; k < g.h; k++) for (let j = 0; j < g.l; j++) for (let i = 0; i < g.w; i++) cells.push([x + i, y + j, k]);
    x += g.w + 1; rowD = Math.max(rowD, g.l);
    return { name: "", cells };
  });
}
const CG_DIRS = { "-z": [0, 0, -1], "+z": [0, 0, 1], "-y": [0, -1, 0], "+y": [0, 1, 0], "-x": [-1, 0, 0], "+x": [1, 0, 0] };

// ---------------------------------------------------------------------------
// Database › Wikelo: the Banu trader's contracts, what he wants for each,
// how much of it is in your inventory (from Game.log and what you added by
// hand), and goals with one shopping list. List: Star Citizen Wiki, built in.
// ---------------------------------------------------------------------------
const WK = { data: null, mode: "contracts", sel: null, q: "", filter: "all", goals: null, alerts: null, last: null, place: "" };
async function wkLoad() {
  if (!WK.data) WK.data = await call("wikelo").catch(() => null) || { contracts: [], emporiums: [] };
  if (!WK.goals) { const w = S.state?.wikelo || {}; WK.goals = [...(w.goals || [])]; WK.alerts = [...(w.alerts || ["ready"])]; }
  return WK.data;
}
const wkKey = (t) => normName(t).replace(/\b(the|a|an)\b/g, " ").replace(/\s+/g, " ").trim();
// Everything in your inventories, totalled by item name (and by class name).
function wkStock(inv) {
  const m = new Map();
  for (const iv of (inv && inv.inventories) || []) {
    for (const it of iv.items || []) {
      for (const k of new Set([wkKey(it.name), it.class ? wkKey(it.class) : ""])) {
        if (!k) continue;
        const e = m.get(k) || { n: 0, at: [] };
        e.n += it.count || 0;
        e.at.push(`${iv.title} (${it.count})`);
        m.set(k, e);
      }
    }
  }
  return m;
}
function wkHave(stock, item) {
  const names = [item, ...(((WK.data || {}).aliases || {})[item] || [])].map(wkKey);
  let n = 0; const at = [];
  for (const k of names) { const e = stock.get(k); if (e) { n += e.n; at.push(...e.at); } }
  return { n, at };
}
// One contract against your stock: each line, and how far along you are.
function wkProgress(c, stock) {
  let got = 0, want = 0, sure = true;
  const lines = c.needs.map((nd) => {
    const manual = nd.unit === "SCU" || nd.check;
    const h = manual ? { n: 0, at: [] } : wkHave(stock, nd.item);
    if (manual) sure = false;
    const have = Math.min(h.n, nd.qty);
    if (!manual) { got += have; want += nd.qty; }
    return { ...nd, manual, have: h.n, at: h.at, done: !manual && h.n >= nd.qty };
  });
  const pct = want ? Math.floor((got / want) * 100) : 0;
  return { lines, got, want, pct, ready: want > 0 && got >= want && sure, sure };
}
const wkIsGoal = (c) => (WK.goals || []).includes(c.contract);
async function wkSave() {
  try { const r = await call("set_wikelo", { goals: WK.goals, alerts: WK.alerts }); WK.goals = r.goals; WK.alerts = r.alerts; if (S.state) S.state.wikelo = r; }
  catch (e) { toast(String(e), "error"); }
}
function wkToggleGoal(c) {
  WK.goals = wkIsGoal(c) ? WK.goals.filter((g) => g !== c.contract) : [...WK.goals, c.contract];
  wkSave();
  toast(wkIsGoal(c) ? `Added to your Wikelo goals: ${c.reward}` : `Taken off your Wikelo goals: ${c.reward}`, "good");
}

PAGES.wikelo = () => {
  const root = el("div", { class: "fab wk" });
  const top = el("div", { class: "fab-top" });
  const strip = el("div", { class: "wk-strip" });
  const body = el("div", {});
  root.append(head("Wikelo", "The Banu trader's contracts: what he wants, what you get, and what you already have"), top, strip, body);
  let stock = new Map(), favors = { n: 0, at: [] };
  const KINDS = [["all", "All"], ["ships", "Ships"], ["weapons", "Weapons"], ["armor", "Armor"], ["favors", "Favors"], ["goals", "Goals"], ["ready", "Can do now"]];

  function drawTop() {
    const tab = (id, label) => el("button", { class: "fab-tab" + (WK.mode === id ? " on" : ""), onclick: () => { WK.mode = id; draw(); } }, label);
    setKids(top, tab("contracts", "CONTRACTS"), tab("goals", `MY GOALS${WK.goals.length ? " · " + WK.goals.length : ""}`), el("span", { class: "grow" }),
      el("span", { class: "fab-count" }, "CONTRACTS ", el("b", {}, String(WK.data.contracts.length))),
      el("button", { class: "fab-mini", title: "Your stored items, where Bastion counts what you have", onclick: () => go("inventory") }, "INVENTORY"));
  }
  function drawStrip() {
    const here = (S.state?.snapshot?.log_place || "").toLowerCase();
    setKids(strip,
      (WK.data.emporiums || []).map((e) => {
        const at = here.includes(e.name.toLowerCase());
        return el("div", { class: "wk-card" + (at ? " here" : "") }, el("div", { class: "fab-label faint" }, "EMPORIUM"),
          el("b", {}, e.name), el("small", { class: at ? "pos" : "faint" }, at ? "You're here" : "near " + e.near));
      }),
      el("div", { class: "wk-card fav" }, el("div", { class: "fab-label faint" }, "YOUR WIKELO FAVORS"),
        el("b", { class: "mono" }, String(favors.n)), el("small", { class: "faint" }, favors.at.length ? "In your inventory at " + favors.at.slice(0, 2).join(", ") : "None in your inventory yet")));
  }

  function listRows() {
    const q = wkKey(WK.q);
    return WK.data.contracts.filter((c) => {
      if (WK.filter === "goals" && !wkIsGoal(c)) return false;
      if (WK.filter === "ready" && !wkProgress(c, stock).ready) return false;
      if (!["all", "goals", "ready"].includes(WK.filter) && c.kind !== WK.filter) return false;
      return !q || [c.contract, c.reward, ...c.needs.map((n) => n.item)].some((t) => wkKey(t).includes(q));
    });
  }
  function needRow(l) {
    const mark = l.manual ? el("span", { class: "wk-dot manual", title: "Bastion can't count this one" }, "?")
      : el("span", { class: "wk-dot" + (l.done ? " done" : ""), "aria-hidden": "true" }, l.done ? "✓" : "");
    const amount = l.manual ? el("span", { class: "mono faint" }, `${l.qty}${l.unit ? " " + l.unit : ""}`)
      : el("span", { class: "mono " + (l.done ? "pos" : l.have ? "warn" : "neg") }, `${Math.min(l.have, 9999)} / ${l.qty}`);
    const where = l.manual ? (l.unit === "SCU" ? "Cargo: check your ship's hold" : "Check these yourself")
      : l.at.length ? l.at.slice(0, 3).join(", ") : "None yet";
    return el("div", { class: "wk-need" }, mark, el("b", { class: "ell" }, l.item), amount, el("small", { class: "faint ell" }, where));
  }
  function detail(c) {
    if (!c) return el("section", { class: "fab-panel fab-empty" }, "Pick a contract to see what Wikelo wants for it");
    const p = wkProgress(c, stock), goal = wkIsGoal(c);
    const ship = c.kind === "ships" && !/paint/i.test(c.reward);
    return el("section", { class: "fab-panel wk-detail" },
      el("div", { class: "wk-dhead" },
        el("div", { style: "min-width:0" }, el("div", { class: "fab-label faint" }, "REWARD"), el("div", { class: "fab-title" }, c.reward),
          el("div", { class: "faint" }, `Contract “${c.contract}” · accept it inside a Wikelo Emporium`)),
        el("button", { class: goal ? "primary" : "", onclick: () => { wkToggleGoal(c); draw(); } }, goal ? "★ On my goals" : "☆ Add to my goals")),
      el("div", { class: "wk-tags" },
        c.rank ? el("span", { class: "badge amber" }, "Needs Wikelo rank: " + c.rank) : null,
        c.also ? el("span", { class: "badge" }, "Also gives: " + c.also) : null,
        ship ? el("span", { class: "badge" }, "Arrives in that Emporium's local inventory") : null),
      el("div", { class: "wk-prog" }, el("b", {}, "What Wikelo wants"),
        el("span", { class: "faint" }, p.want ? `${p.got} of ${p.want} items in your inventory${p.sure ? "" : ", plus some Bastion can't count"}` : "Bastion can't count these: check your cargo and lockers")),
      el("div", { class: "fab-bar wk-bar" }, el("span", { style: `width:${p.pct}%;background:${p.ready ? "var(--green)" : "var(--amber)"}` })),
      el("div", { class: "wk-needs" }, p.lines.map(needRow)),
      el("div", { class: "fab-note warn" }, (WK.data.note || "") + " Counts come from your inventory: items Bastion saw you store, plus what you added by hand."),
      el("div", { class: "wk-btns" },
        el("button", { onclick: () => go("inventory") }, "Show where my items are"),
        ship ? el("button", { onclick: () => openShipInDatabase(c.reward.replace(/\s+Wikelo.*$/, "")) }, "Open the ship in Database") : null));
  }
  function drawContracts() {
    const rows = listRows();
    if (!rows.some((c) => c.contract === WK.sel)) WK.sel = (rows[0] || {}).contract || null;
    const sel = WK.data.contracts.find((c) => c.contract === WK.sel);
    const list = el("div", { class: "fab-list" }, rows.length ? rows.map((c) => {
      const p = wkProgress(c, stock);
      return el("button", { class: "fab-row" + (c.contract === WK.sel ? " sel" : ""), onclick: () => { WK.sel = c.contract; draw(); } },
        el("span", { class: "fab-name", style: "flex:1" }, el("b", {}, c.reward), el("small", { class: p.ready ? "pos" : "" }, p.ready ? "Everything's in your inventory" : "Contract: " + c.contract)),
        wkIsGoal(c) ? el("span", { class: "wk-goal" }, "★ Goal") : null);
    }) : el("div", { class: "empty" }, "Nothing matches"));
    const search = el("input", { placeholder: "Search rewards, contracts or items", value: WK.q, "aria-label": "Search Wikelo contracts",
      oninput: (e) => { WK.q = e.target.value; const at = e.target.selectionStart; draw(); const i = $("#main .wk input"); if (i) { i.focus(); i.setSelectionRange(at, at); } } });
    setKids(body, el("div", { class: "wk-grid" },
      el("section", { class: "fab-panel" },
        el("label", { class: "fab-search", style: "margin-top:12px" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"), search),
        el("div", { class: "fab-chips" }, KINDS.map(([id, label]) => el("button", { class: "fab-chip" + (WK.filter === id ? " on" : ""), onclick: () => { WK.filter = id; draw(); } }, label))),
        list, el("div", { class: "fab-foot" }, `List: ${WK.data.source || "Star Citizen Wiki"}`)),
      detail(sel)));
  }
  function drawGoals() {
    const goals = WK.data.contracts.filter(wkIsGoal);
    // One list for all goals: what they need together, less what you have once.
    const need = new Map();
    for (const c of goals) for (const l of wkProgress(c, stock).lines) {
      const k = l.item + (l.unit ? " (" + l.unit + ")" : "");
      const e = need.get(k) || { item: l.item, unit: l.unit, manual: l.manual, want: 0, have: l.manual ? 0 : l.have, by: [] };
      e.want += l.qty; e.by.push(c.reward); need.set(k, e);
    }
    for (const [k, e] of need) { e.n = Math.max(0, e.want - e.have); if (!e.n) need.delete(k); }
    const alert = (id, label) => {
      const on = WK.alerts.includes(id);
      return el("div", { class: "row wk-alert" }, el("span", { class: "grow" }, label),
        el("button", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": String(on), "aria-label": label,
          onclick: () => { WK.alerts = on ? WK.alerts.filter((a) => a !== id) : [...WK.alerts, id]; wkSave(); draw(); } }, el("i")));
    };
    setKids(body, el("div", { class: "wk-goals" },
      el("div", { class: "wk-glist" },
        goals.length ? goals.map((c) => {
          const p = wkProgress(c, stock);
          const missing = p.lines.filter((l) => !l.done);
          return el("div", { class: "card wk-gcard" },
            el("div", { class: "row" }, el("div", { class: "grow", style: "min-width:0" }, el("b", { class: "ell", style: "display:block;font-size:calc(17px * var(--ts, 1))" }, c.reward),
              el("small", { class: "faint" }, `Contract “${c.contract}” · turn in at any Wikelo Emporium`)),
              el("div", { style: "text-align:right" }, el("b", { class: "mono", style: "font-size:calc(20px * var(--ts, 1))" }, p.want ? p.pct + "%" : "—"), el("br"),
                el("small", { class: "faint" }, p.ready ? "Ready to turn in" : `${p.got} of ${p.want} items`))),
            el("div", { class: "fab-bar wk-bar" }, el("span", { style: `width:${p.pct}%;background:${p.ready ? "var(--green)" : "var(--amber)"}` })),
            el("div", { class: "wk-tags" }, p.ready ? el("span", { class: "badge green" }, "✓ Everything is in your inventory")
              : missing.slice(0, 6).map((l) => el("span", { class: "badge" }, `${l.manual ? "Check" : "Missing"}: ${l.item} × ${l.manual ? l.qty : l.qty - Math.min(l.have, l.qty)}${l.unit ? " " + l.unit : ""}`)),
              el("span", { class: "grow" }),
              el("button", { class: "small ghost", onclick: () => { WK.mode = "contracts"; WK.sel = c.contract; WK.filter = "all"; draw(); } }, "Open"),
              el("button", { class: "small ghost", onclick: () => { wkToggleGoal(c); draw(); } }, "Remove")));
        }) : el("div", { class: "card wk-gcard empty" }, "No goals yet. Open a contract and choose Add to my goals."),
        goals.length ? el("button", { class: "ghost wk-add", onclick: () => { WK.mode = "contracts"; draw(); } }, "+ Add a goal from the Wikelo list") : null),
      el("div", { class: "wk-side" },
        el("div", { class: "card" }, el("h2", {}, "Still to get, for all goals"),
          need.size ? [...need.values()].sort((a, b) => b.by.length - a.by.length || b.n - a.n).map((e) =>
            el("div", { class: "wk-shop" }, el("span", { class: "grow", style: "min-width:0" }, el("span", { class: "ell", style: "display:block" }, e.item),
              el("small", { class: "faint" }, e.manual ? (e.unit ? "Cargo: Bastion can't count it" : "Check these yourself") : `${e.by.length > 1 ? `${e.by.length} goals need ${e.want}` : e.by[0]}${e.have ? ` · you have ${e.have}` : ""}`)),
              el("b", { class: "mono warn" }, `× ${e.n}${e.unit ? " " + e.unit : ""}`)))
            : el("div", { class: "faint" }, goals.length ? "Nothing left: every goal has what it needs." : "Add a goal to see one shopping list for all of them.")),
        el("div", { class: "card" }, el("h2", {}, "Heads-ups"),
          alert("pickup", "When I pick up an item on my list"), alert("ready", "When a goal is ready to turn in"), alert("land", "When I reach a Wikelo Emporium"),
          el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));margin-top:6px" }, "From your inventory and Game.log, shown as a message in Bastion.")))));
  }
  function draw() {
    if (S.page !== "wikelo") return;
    stock = wkStock(S.inv); favors = wkHave(stock, "Wikelo Favor");
    drawTop(); drawStrip();
    if (WK.mode === "goals") drawGoals(); else drawContracts();
  }
  setKids(body, el("div", { class: "empty" }, "Loading Wikelo's contracts…"));
  Promise.all([wkLoad(), S.inv ? S.inv : call("get_inventory").then((i) => { S.inv = i; }).catch(() => {})]).then(() => draw());
  PAGES.wikelo.redraw = draw;
  return root;
};

// Heads-ups: compare your goals' items before and after the inventory changes.
function wkCounts(inv) {
  const stock = wkStock(inv), out = {};
  for (const c of (WK.data?.contracts || []).filter(wkIsGoal)) out[c.contract] = { p: wkProgress(c, stock), c };
  return out;
}
async function wkAfterInventory(inv) {
  if (!(WK.goals || S.state?.wikelo?.goals || []).length) { WK.last = null; return; }
  await wkLoad();
  const now = wkCounts(inv), before = WK.last;
  WK.last = now;
  if (!before) return;
  for (const [k, { p, c }] of Object.entries(now)) {
    const was = before[k];
    if (!was) continue;
    if (WK.alerts.includes("ready") && p.ready && !was.p.ready) { toast(`Wikelo goal ready: ${c.reward}. Everything's in your inventory.`, "good"); playSound("goal"); continue; }
    if (WK.alerts.includes("pickup")) {
      for (const l of p.lines) {
        const o = was.p.lines.find((x) => x.item === l.item);
        if (o && !l.manual && l.have > o.have && o.have < l.qty) { toast(`Picked up ${l.item}: ${Math.min(l.have, l.qty)} of ${l.qty} for ${c.reward}`, "good"); playSound("pickup"); break; }
      }
    }
  }
}
function wkAfterPlace(place) {
  const p = String(place || "").toLowerCase();
  if (p === WK.place) return;
  WK.place = p;
  if (!p || !(WK.alerts || S.state?.wikelo?.alerts || []).includes("land")) return;
  const e = (WK.data?.emporiums || [{ name: "Dasi Station" }, { name: "Selo Station" }, { name: "Kinga Station" }]).find((x) => p.includes(x.name.toLowerCase()));
  if (!e) return;
  const ready = Object.values(WK.last || {}).filter((x) => x.p.ready).map((x) => x.c.reward);
  toast(`You're at Wikelo's Emporium, ${e.name}.${ready.length ? " Ready to turn in: " + ready.join(", ") + "." : ""}`, "good");
}

PAGES.cargo = () => {
  const root = el("div", { class: "fab" });
  const sec = (title, no) => el("div", { class: "fab-sec" }, el("span", { class: "ell" }, "// " + title), el("span", { class: "faint" }, no));
  let vehicles = [];
  const listBox = el("div", { class: "fab-list" });
  const view = el("div", { class: "cg-view", tabindex: "0", "aria-label": "3D view of the cargo grids. Drag to turn it." });
  const stage = el("div", { class: "cg-stage" });
  const viewNote = el("div", { class: "cg-note" }, "1 CUBE = 1 SCU (1.25 M)");
  const empty = el("div", { class: "cg-empty" });
  view.append(stage, viewNote, empty);
  const mid = el("section", { class: "fab-panel" });
  const right = el("section", { class: "fab-panel" });
  root.append(head("Cargo Grids", "Every ship's cargo grids in 3D, and how many boxes of each size fit"), el("div", { class: "fab-grid cg-grid" },
    el("section", { class: "fab-panel" }, sec("SHIPS", "01"),
      el("label", { class: "fab-search" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"),
        el("input", { placeholder: "Search ships", value: CG.query, "aria-label": "Search ships", oninput: (e) => { CG.query = e.target.value; drawList(); } })),
      listBox, el("div", { class: "fab-foot" }, "Bright = in your hangar · ◆ = grids built")),
    mid, right));

  const inHangar = (v) => (S.fleet?.owned || []).some((o) => (o.uex_id && o.uex_id === v.id) || normName(o.name) === normName(v.name_full || v.name));
  const cur = () => CG.data[cgKey(CG.ship)];
  const builtGrids = () => { const l = cur()?.layout; return l && l.v === 2 && Array.isArray(l.grids) ? l.grids : null; };
  // A hand-built layout wins; otherwise the Wiki's grids, side by side.
  const layoutGrids = () => builtGrids() || cgFromWiki(cur()?.ship?.grids);
  const fromWiki = () => !builtGrids() && (cur()?.ship?.grids || []).length > 0;
  // The grids being shown: your draft while editing, else the built layout.
  const raw = () => (CG.edit && CG.draft ? CG.draft : layoutGrids());
  const shapes = () => raw().map(cgShape);
  const maxBox = () => (CG.edit && CG.draft ? CG.draftMax : null) || cur()?.layout?.max_box || cur()?.ship?.max_box || null;
  const curSize = () => { const mb = maxBox(); return CG.size && mb && CG.size <= mb ? CG.size : mb; };
  // Default: the biggest boxes that fit, then the gaps filled with the next
  // sizes down. Your own box counts (MAX BOXES) replace that.
  const packFor = (gs) => { const size = curSize(); return size ? cgPack(gs, size, cgMixed() ? cgLimits() : {}) : null; };

  function drawList() {
    const q = CG.query.toLowerCase().trim();
    const hits = vehicles.filter((v) => !q || (v.name + " " + (v.company_name || "")).toLowerCase().includes(q));
    setKids(listBox, hits.slice(0, 400).map((v) => el("button", { class: "fab-row" + (v.name === CG.ship ? " sel" : "") + (inHangar(v) ? "" : " dim2"), onclick: () => pick(v.name) },
      el("span", { class: "grow fab-name" }, el("b", {}, v.name.toUpperCase() + (CG.layouts[cgKey(v.name)] ? " ◆" : "")),
        el("small", {}, [v.company_name, inHangar(v) ? "in your hangar" : ""].filter(Boolean).join(" · "))),
      el("span", { class: "mono" }, `${fmt(v.scu)} SCU`))));
  }

  async function pick(name) {
    if (CG.edit && CG.undo.length && CG.ship !== name && !confirmLeave()) return;
    CG.ship = name; CG.sel = -1; CG.edit = false; CG.draft = null; CG.undo = [];
    drawList();
    if (!cur()) {
      drawMid(true); drawRight();
      try { CG.data[cgKey(name)] = await call("cargo_ship", { name }); }
      catch (e) { CG.data[cgKey(name)] = { error: String(e), ship: { name, grids: [] } }; }
      if (CG.data[cgKey(name)].admin != null) CG.admin = CG.data[cgKey(name)].admin;
    }
    if (CG.ship === name) { drawMid(); drawRight(); }
  }
  const confirmLeave = () => {
    if (CG._leave === CG.ship) { CG._leave = null; return true; }
    CG._leave = CG.ship; toast("You have unsaved grid changes. Click the ship again to leave without saving.");
    setTimeout(() => { CG._leave = null; }, 5000);
    return false;
  };

  // ---------- 3D scene ----------
  function drawScene() {
    const gs = shapes(), d = cur();
    setKids(stage);
    view.classList.toggle("cg-editing", CG.edit);
    empty.hidden = !!gs.length || CG.edit;
    if (!gs.length && !CG.edit) {
      setKids(empty, d && d.error ? el("div", {}, el("b", {}, "COULDN'T LOAD THIS SHIP"), el("div", { class: "faint" }, d.error))
        : d ? el("div", {}, el("b", {}, "GRIDS NOT BUILT YET"), el("div", { class: "faint" }, `This ship carries ${fmt(d.ship.scu || 0)} SCU, but the Star Citizen Wiki doesn't list its grids and they haven't been mapped yet.`),
          CG.admin ? el("div", { class: "faint", style: "margin-top:6px" }, "You can map them with the grid builder on the right.") : null)
        : el("div", { class: "faint" }, "Loading…"));
      return;
    }
    const all = gs.flatMap((g) => g.cells);
    // While building, a floor to place on that reaches past your cells.
    let fx0 = 0, fy0 = 0, fx1 = 15, fy1 = 15;
    if (all.length) {
      const xs = all.map((c) => c[0]), ys = all.map((c) => c[1]);
      if (CG.edit) { fx0 = Math.min(0, Math.min(...xs) - 3); fy0 = Math.min(0, Math.min(...ys) - 3); fx1 = Math.max(15, Math.max(...xs) + 3); fy1 = Math.max(15, Math.max(...ys) + 3); }
      else { fx0 = Math.min(...xs); fy0 = Math.min(...ys); fx1 = Math.max(...xs); fy1 = Math.max(...ys); }
    }
    const minX = fx0, minY = fy0, minZ = Math.min(0, ...all.map((c) => c[2]));
    const W = fx1 - fx0 + 1, L = fy1 - fy0 + 1, H = all.length ? Math.max(...all.map((c) => c[2])) - minZ + 1 : 1;
    const px = Math.max(4, Math.min(120, Math.floor(CG.zoom * Math.min(view.clientWidth || 600, view.clientHeight || 420) * 0.7 / Math.max(W, L, H * 1.3, 1))));
    const frag = document.createDocumentFragment();
    const pos = (x, y, z) => [(x - minX) * px, (y - minY) * px, (z - minZ) * px];
    // One face of a cell, facing dir.
    const face = (x, y, z, dir, style, attrs) => {
      const [X, Y, Z] = pos(x, y, z);
      const tf = { "-z": `translate3d(${X}px,${Y}px,${Z}px)`, "+z": `translate3d(${X}px,${Y}px,${Z + px}px)`,
        "-y": `translate3d(${X}px,${Y}px,${Z}px) rotateX(90deg)`, "+y": `translate3d(${X}px,${Y + px}px,${Z}px) rotateX(90deg)`,
        "-x": `translate3d(${X}px,${Y}px,${Z}px) rotateZ(90deg) rotateX(90deg)`, "+x": `translate3d(${X + px}px,${Y}px,${Z}px) rotateZ(90deg) rotateX(90deg)` }[dir];
      frag.append(el("div", { class: "cg-f", style: `width:${px}px;height:${px}px;transform:${tf};${style}`, ...(attrs || {}) }));
    };
    // A box; label (its SCU) goes on the top and sides when there's room.
    const cuboid = (x0, y0, z0, w, l, h, look, label) => {
      const [X, Y, Z] = pos(x0, y0, z0), Wp = w * px, Lp = l * px, Hp = h * px;
      const f = (wd, ht, tf, st, text, fix) => {
        const fs = Math.floor(Math.min(wd, ht) * 0.55);
        const lab = text && fs >= 7 ? `display:flex;align-items:center;justify-content:center;color:#2a1405;font:700 ${Math.min(fs, 34)}px var(--mono);` : "";
        frag.append(el("div", { class: "cg-f cg-box", style: `width:${wd}px;height:${ht}px;transform:${tf};${st}${lab}` },
          lab ? el("span", { style: fix ? `transform:${fix}` : "" }, text) : ""));
      };
      f(Wp, Lp, `translate3d(${X}px,${Y}px,${Z}px)`, look.floor);
      f(Wp, Lp, `translate3d(${X}px,${Y}px,${Z + Hp}px)`, look.top, label);
      // Side faces stand up from the floor, so their text would read upside
      // down (and mirrored on the far ones); flip it to read from outside.
      f(Wp, Hp, `translate3d(${X}px,${Y}px,${Z}px) rotateX(90deg)`, look.side, label, "scale(-1,-1)");
      f(Wp, Hp, `translate3d(${X}px,${Y + Lp}px,${Z}px) rotateX(90deg)`, look.side, label, "scaleY(-1)");
      f(Lp, Hp, `translate3d(${X}px,${Y}px,${Z}px) rotateZ(90deg) rotateX(90deg)`, look.side, label, "scaleY(-1)");
      f(Lp, Hp, `translate3d(${X + Wp}px,${Y}px,${Z}px) rotateZ(90deg) rotateX(90deg)`, look.side, label, "scale(-1,-1)");
    };
    // Build floor: one tile per empty spot at height 0.
    const taken = new Set(all.map((c) => c.join()));
    if (CG.edit) for (let y = fy0; y <= fy1; y++) for (let x = fx0; x <= fx1; x++) {
      if (taken.has(`${x},${y},0`)) continue;
      const axis = x === 0 || y === 0;
      face(x, y, 0, "-z", `border:1px solid ${axis ? "rgba(240,138,36,0.35)" : "rgba(63,86,130,0.35)"};`, { class: "cg-f pick", "data-at": `${x},${y},-1`, "data-dir": "+z" });
    }
    const showBoxes = CG.boxes && !CG.edit;
    const pack = showBoxes && curSize() ? packFor(gs) : null;
    // Cells with a box in them: no grid outline there, the box shows instead.
    const filled = new Set();
    if (pack) for (const pg of pack.grids) for (const bx of pg.boxes)
      for (let k = 0; k < bx.h; k++) for (let j = 0; j < bx.l; j++) for (let i = 0; i < bx.w; i++) filled.add(`${bx.x + i},${bx.y + j},${bx.z + k}`);
    gs.forEach((g, i) => {
      const active = CG.edit ? i === CG.agrid : i === CG.sel;
      // Theme colours: the grid in --blue, the selected one in --accent.
      const tone = active ? "var(--accent)" : "var(--blue)";
      const edge = `color-mix(in srgb, ${tone} ${active ? 90 : 70}%, transparent)`;
      for (const c of g.cells) for (const [dir, n] of Object.entries(CG_DIRS)) {
        if (filled.has(c.join())) break;
        if (g.set.has(`${c[0] + n[0]},${c[1] + n[1]},${c[2] + n[2]}`)) continue;
        const a = dir === "-z" ? 0.2 : dir === "+z" ? (showBoxes ? 0.02 : 0.1) : (showBoxes ? 0.03 : 0.08);
        face(c[0], c[1], c[2], dir, `background:color-mix(in srgb, ${tone} ${Math.round(a * 100)}%, transparent);border:1px ${dir === "+z" && showBoxes ? "dashed" : "solid"} ${edge};`,
          CG.edit ? { class: "cg-f pick", "data-at": c.join(), "data-dir": dir } : null);
      }
    });
    if (pack) {
      for (const pg of pack.grids) for (const bx of pg.boxes) {
        const c = CG_SHADE[bx.n];
        cuboid(bx.x + 0.06, bx.y + 0.06, bx.z + 0.04, bx.w - 0.12, bx.l - 0.12, bx.h - 0.08,
          { floor: `background:${c[0]};border:1px solid #0a1222;`, top: `background:${c[1]};border:1px solid #0a1222;`, side: `background:${c[2]};border:1px solid #0a1222;` },
          bx.n > 1 ? String(bx.n) : "");
      }
    }
    // A tag over each grid with its letter and SCU, turned to face you (see turn()).
    if (!CG.edit && CG.tags && gs.length > 0) gs.forEach((g, i) => {
      if (!g.cells.length) return;
      const xs = g.cells.map((c) => c[0]), ys = g.cells.map((c) => c[1]), zs = g.cells.map((c) => c[2]);
      const [X, Y, Z] = pos((Math.min(...xs) + Math.max(...xs) + 1) / 2, (Math.min(...ys) + Math.max(...ys) + 1) / 2, Math.max(...zs) + 1);
      frag.append(el("div", { class: "cg-tag" + (i === CG.sel ? " sel" : ""), "data-x": String(X), "data-y": String(Y), "data-z": String(Z + px * 0.35) },
        el("b", {}, cgLetter(i)), `${fmt(g.scu)} SCU`));
    });
    stage.append(frag);
    stage.dataset.w = String(W * px); stage.dataset.l = String(L * px);
    turn();
  }
  const turn = () => {
    stage.style.transform = `rotateX(${CG.tilt}deg) rotateZ(${CG.yaw}deg) translate3d(${-(Number(stage.dataset.w) || 0) / 2}px,${-(Number(stage.dataset.l) || 0) / 2}px,0)`;
    // Undo the turn for the grid tags so they always face the screen.
    stage.querySelectorAll(".cg-tag").forEach((tag) => {
      tag.style.transform = `translate3d(${tag.dataset.x}px,${tag.dataset.y}px,${tag.dataset.z}px) rotateZ(${-CG.yaw}deg) rotateX(${-CG.tilt}deg) translate(-50%,-100%)`;
    });
  };

  // Drag to turn and tilt; a click (no drag) places or erases while building.
  let drag = null;
  view.addEventListener("wheel", (e) => {
    e.preventDefault();
    const z = Math.max(0.5, Math.min(5, CG.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    if (z !== CG.zoom) { CG.zoom = z; drawScene(); }
  }, { passive: false });
  view.addEventListener("contextmenu", (e) => { if (CG.edit) e.preventDefault(); });
  view.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, yaw: CG.yaw, tilt: CG.tilt, moved: false, btn: e.button, shift: e.shiftKey, target: e.target }; view.setPointerCapture(e.pointerId); });
  view.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 4) drag.moved = true;
    if (!drag.moved) return;
    CG.yaw = (drag.yaw - (e.clientX - drag.x) * 0.5 + 360) % 360;
    CG.tilt = Math.max(15, Math.min(85, drag.tilt - (e.clientY - drag.y) * 0.3));
    turn();
    const y = mid.querySelector("#cg-yaw"), t = mid.querySelector("#cg-tilt");
    if (y) y.value = String(Math.round(CG.yaw)); if (t) t.value = String(Math.round(CG.tilt));
  });
  view.addEventListener("pointerup", () => {
    const d = drag; drag = null;
    if (!d || d.moved || !CG.edit) return;
    const f = d.target.closest && d.target.closest(".pick");
    if (!f) return;
    const erase = CG.tool === "erase" || d.btn === 2 || d.shift;
    paint(f.dataset.at.split(",").map(Number), f.dataset.dir, erase);
  });
  view.addEventListener("keydown", (e) => {
    if (!CG.edit) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); return; }
    const m = { ArrowLeft: [-1, 0, 0], ArrowRight: [1, 0, 0], ArrowUp: [0, -1, 0], ArrowDown: [0, 1, 0], PageUp: [0, 0, 1], PageDown: [0, 0, -1] }[e.key];
    if (m) { e.preventDefault(); move(...m); }
    else if (e.key.toLowerCase() === "r") { e.preventDefault(); rotate(); }
    else if (e.key.toLowerCase() === "e") { CG.tool = CG.tool === "erase" ? "add" : "erase"; drawRight(); }
  });

  // ---------- Building ----------
  const snapshot = () => { CG.undo.push(JSON.stringify({ d: CG.draft, a: CG.agrid, m: CG.draftMax })); if (CG.undo.length > 200) CG.undo.shift(); };
  function undo() {
    const s = CG.undo.pop(); if (!s) return toast("Nothing to undo.");
    const o = JSON.parse(s); CG.draft = o.d; CG.agrid = o.a; CG.draftMax = o.m; drawScene(); drawRight();
  }
  // Place (or erase) the brush at a clicked face: on the floor or next to a cell.
  function paint(at, dir, erase) {
    const [bw, bl, bh] = CG.brush;
    let start;
    if (erase) {
      if (dir === "+z" && at[2] < 0) return; // the floor itself
      start = at;
    } else {
      const n = CG_DIRS[dir];
      start = [at[0] + n[0], at[1] + n[1], at[2] + n[2]];
      // Grow away from the face you clicked.
      if (n[0] < 0) start[0] -= bw - 1; if (n[1] < 0) start[1] -= bl - 1; if (n[2] < 0) start[2] -= bh - 1;
    }
    const want = [];
    for (let k = 0; k < bh; k++) for (let j = 0; j < bl; j++) for (let i = 0; i < bw; i++) want.push([start[0] + i, start[1] + j, start[2] + k]);
    snapshot();
    if (erase) {
      const kill = new Set(want.map((c) => c.join()));
      let n = 0;
      for (const g of CG.draft) { const b = g.cells.length; g.cells = g.cells.filter((c) => !kill.has(c.join())); n += b - g.cells.length; }
      if (!n) CG.undo.pop();
    } else {
      if (!CG.draft.length) { CG.draft.push({ name: "", cells: [] }); CG.agrid = 0; }
      const g = CG.draft[CG.agrid] || CG.draft[(CG.agrid = 0)];
      const taken = new Set(CG.draft.flatMap((x) => x.cells.map((c) => c.join())));
      const add = want.filter((c) => c[2] >= 0 && !taken.has(c.join()));
      if (!add.length) { CG.undo.pop(); return; }
      g.cells.push(...add);
    }
    drawScene(); drawRight();
  }
  function startEdit() {
    CG.draft = layoutGrids().map((g) => ({ name: g.name || "", cells: (g.cells || []).map((c) => [...c]) }));
    CG.draftMax = maxBox();
    CG.edit = true; CG.undo = []; CG.agrid = 0; CG.tool = "add";
    if (fromWiki()) toast("Started from the Wiki's grids. Move them into place, or erase and build by hand.");
    drawMid(); drawRight();
    view.focus();
  }
  function move(dx, dy, dz) {
    const g = CG.draft[CG.agrid]; if (!g || !g.cells.length) return;
    const others = new Set(CG.draft.filter((x) => x !== g).flatMap((x) => x.cells.map((c) => c.join())));
    const moved = g.cells.map((c) => [c[0] + dx, c[1] + dy, c[2] + dz]);
    if (moved.some((c) => c[2] < 0)) return toast("That would go below the floor.");
    if (moved.some((c) => others.has(c.join()))) return toast("That would run into another grid.");
    snapshot(); g.cells = moved; drawScene(); drawRight();
  }
  function rotate() {
    const g = CG.draft[CG.agrid]; if (!g || !g.cells.length) return;
    const s = cgShape(g), others = new Set(CG.draft.filter((x) => x !== g).flatMap((x) => x.cells.map((c) => c.join())));
    const turned = g.cells.map((c) => [s.x0 + (s.y0 + s.l - 1 - c[1]), s.y0 + (c[0] - s.x0), c[2]]);
    if (turned.some((c) => others.has(c.join()))) return toast("Turning it would run into another grid.");
    snapshot(); g.cells = turned; drawScene(); drawRight();
  }
  async function save() {
    const grids = CG.draft.filter((g) => g.cells.length);
    try {
      await call("cargo_save_layout", { ship: CG.ship, layout: { grids, max_box: CG.draftMax } });
      CG.data[cgKey(CG.ship)] = await call("cargo_ship", { name: CG.ship });
      CG.layouts[cgKey(CG.ship)] = { source: "draft" };
      CG.edit = false; CG.draft = null; CG.undo = [];
      toast(`Grids saved for ${CG.ship}. Export when you're ready to send them in.`, "good");
      drawList(); drawMid(); drawRight();
    } catch (e) { toast(String(e), "error"); }
  }

  // ---------- Panels ----------
  function drawMid(loading) {
    const d = cur(), mb = maxBox(), size = curSize();
    const title = CG.ship ? `${CG.ship.toUpperCase()} · ${fmt(d?.ship?.scu || 0)} SCU` : "PICK A SHIP";
    const controls = el("div", { class: "cg-ctl" },
      el("label", { for: "cg-yaw" }, "TURN"), el("input", { id: "cg-yaw", type: "range", min: "0", max: "359", value: String(Math.round(CG.yaw)), oninput: (e) => { CG.yaw = Number(e.target.value); turn(); } }),
      el("label", { for: "cg-tilt" }, "TILT"), el("input", { id: "cg-tilt", type: "range", min: "15", max: "85", value: String(Math.round(CG.tilt)), oninput: (e) => { CG.tilt = Number(e.target.value); turn(); } }),
      el("button", { class: "fab-mini", title: "Reset turn, tilt and zoom (scroll in the view to zoom)", onclick: () => { CG.yaw = 35; CG.tilt = 58; CG.zoom = 1; drawMid(); } }, "RESET"));
    const boxRows = CG.edit ? [el("div", { class: "cg-sizes faint", style: "font-size:calc(12px * var(--ts, 1))" },
      "Click the floor or a cell's face to place · right-click or Shift-click to erase · drag to turn · scroll to zoom · Ctrl Z undoes")] : [
      el("div", { class: "cg-sizes" },
        el("button", { class: "fab-chip" + (CG.boxes ? " on" : ""), role: "switch", "aria-checked": String(CG.boxes), onclick: () => { CG.boxes = !CG.boxes; drawMid(); drawRight(); } }, "SHOW BOXES"),
        el("button", { class: "fab-chip" + (CG.tags ? " on" : ""), role: "switch", "aria-checked": String(CG.tags), title: "A tag over each grid with its letter and SCU",
          onclick: () => { CG.tags = !CG.tags; try { localStorage.setItem("bastion.cgTags", CG.tags ? "on" : "off"); } catch {} drawMid(); } }, "GRID SCU"),
        el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));letter-spacing:.08em;margin-left:6px" }, "BOX SIZE"),
        [1, 2, 4, 8, 16, 24, 32].map((n) => el("button", { class: "fab-chip mono" + (n === size && CG.boxes ? " on" : ""), disabled: !(mb && n <= mb), title: mb && n <= mb ? `${n} SCU box` : "Too big for this ship's grids",
          onclick: () => { CG.size = n; CG.boxes = true; drawMid(); drawRight(); } }, String(n)))),
      size && CG.boxes ? el("div", { class: "cg-sizes cg-max" },
        el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1));letter-spacing:.08em" }, "MAX BOXES"),
        CG_SIZES.filter((n) => n <= size).map((n) => el("label", { class: "cg-lim", title: `Most ${n} SCU boxes to use. Blank = as many as fit.` },
          el("span", { class: "mono", style: `color:${CG_SHADE[n][1]}` }, String(n)),
          el("input", { type: "number", min: "0", max: "999", class: "cg-num", placeholder: "∞", "aria-label": `Most ${n} SCU boxes`, value: cgLimits()[n] ?? "",
            onchange: (e) => { const v = e.target.value.trim(); if (v === "") delete cgLimits()[n]; else cgLimits()[n] = Math.max(0, Math.min(999, Math.floor(Number(v) || 0))); drawScene(); drawRight(); } }))),
        el("button", { class: "fab-mini", onclick: () => { CG.limits[cgKey(CG.ship)] = {}; drawMid(); drawRight(); } }, "CLEAR"),
        el("span", { class: "faint", style: "font-size:calc(11px * var(--ts, 1))" }, "Blank = as many as fit. Set any max to mix sizes, biggest first.")) : null];
    setKids(mid, sec(CG.edit ? title + " · BUILDING" : title, "02"), view, controls, ...boxRows);
    if (!loading) requestAnimationFrame(drawScene); else { setKids(stage); empty.hidden = false; setKids(empty, el("div", { class: "faint" }, "Loading the ship…")); }
  }

  function drawRight() {
    const d = cur();
    if (!d) return setKids(right, sec("GRIDS", "03"), el("div", { class: "faint", style: "padding:14px" }, CG.ship ? "Loading…" : "Pick a ship."));
    if (CG.edit) return drawBuilder();
    const gs = shapes(), mb = maxBox(), size = curSize(), mixed = cgMixed();
    const tile = (label, val) => el("div", { class: "cg-tile" }, el("div", { class: "faint" }, label), el("b", {}, val));
    const pack = CG.boxes ? packFor(gs) : null;
    const total = gs.reduce((t, g) => t + g.scu, 0);
    const list = (counts) => Object.entries(counts).sort((a, b) => b[0] - a[0]).map(([n, c]) => `${c} × ${n}`).join(" + ") || "nothing";
    const rows = gs.map((g, i) => {
      const pg = pack ? pack.grids[i] : null;
      const left = g.scu - (pg ? pg.boxes.reduce((t, b) => t + b.n, 0) : 0);
      return el("button", { class: "fab-row cg-row" + (i === CG.sel ? " sel" : ""), onclick: () => { CG.sel = CG.sel === i ? -1 : i; drawScene(); drawRight(); } },
        el("span", { class: "fab-ic" }, cgLetter(i)),
        el("span", { class: "grow fab-name" }, el("b", {}, (g.name ? g.name.toUpperCase() + " · " : "") + `${g.w} × ${g.l} × ${g.h}`),
          el("small", {}, `${fmtScu(g.w * CG_CELL)} × ${fmtScu(g.l * CG_CELL)} × ${fmtScu(g.h * CG_CELL)} m` + (g.scu !== g.w * g.l * g.h ? " · not a plain box" : "")),
          pg ? el("small", { class: left ? "warn" : "pos" }, `Holds ${list(pg.counts)} SCU` + (left ? ` (${left} SCU empty)` : "")) : null),
        el("span", { class: "mono" }, `${g.scu} SCU`));
    });
    const src = d.layout_source;
    const parts = [sec("GRIDS", "03"),
      el("div", { class: "cg-tiles" }, tile("TOTAL", `${fmt(d.ship.scu || total)} SCU`), tile("GRIDS", gs.length || "—"), tile("LARGEST BOX", mb ? `${mb} SCU` : "—")),
      el("div", { class: "fab-mats", style: "flex:1" }, rows.length ? rows : el("div", { class: "faint" }, "Not built yet.")),
      el("div", { class: "fab-foot", style: "line-height:1.45" },
        pack && gs.length ? `In total: ${list(pack.totals)} SCU boxes (${pack.scu} of ${total} SCU). ` : "",
        src === "draft" && gs.length ? "Your saved draft (not built in yet)." : "",
        fromWiki() ? "Grid sizes from the Star Citizen Wiki, laid out side by side: the Wiki doesn't say where each grid sits." : "",
        gs.length && d.ship.scu && total !== d.ship.scu ? el("div", { class: "warn" }, `These grids add up to ${total} SCU; the ship is listed at ${fmt(d.ship.scu)}.`) : null,
        pack && mixed ? Object.entries(cgLimits()).filter(([n, c]) => n <= size && (pack.totals[n] || 0) < c).map(([n, c]) => el("div", { class: "warn" }, `Only room for ${pack.totals[n] || 0} of your ${c} × ${n} SCU boxes.`)) : null)];
    if (CG.admin) parts.push(el("div", { class: "cg-admin" },
      el("div", { class: "faint fab-label" }, "ADMIN · GRID BUILDER"),
      el("div", { class: "cg-btns" },
        el("button", { class: "fab-mini", disabled: !!d.error, onclick: startEdit, title: fromWiki() ? "Starts from the Wiki's grids so you can arrange them" : "" }, gs.length ? "EDIT GRIDS" : "BUILD GRIDS"),
        src === "draft" ? el("button", { class: "fab-mini", onclick: async () => {
          if (!confirmTwice(CG.ship)) return;
          await call("cargo_delete_layout", { ship: CG.ship }).catch((e) => toast(String(e), "error"));
          CG.data[cgKey(CG.ship)] = await call("cargo_ship", { name: CG.ship }); delete CG.layouts[cgKey(CG.ship)]; drawList(); drawMid(); drawRight();
        } }, "DELETE DRAFT") : null,
        el("button", { class: "fab-mini", onclick: async () => {
          try { const p = await call("cargo_export"); toast(`Exported every layout to ${p}. Send that file in to build them into Bastion.`, "good"); } catch (e) { toast(String(e), "error"); }
        } }, "EXPORT ALL"))));
    setKids(right, ...parts);
  }

  function drawBuilder() {
    const d = cur(), gs = CG.draft.map(cgShape), total = gs.reduce((t, g) => t + g.scu, 0);
    const wiki = (d.ship.grids || []);
    const ref = wiki.length ? Object.entries(wiki.reduce((m, g) => { const k = `${g.w}×${g.l}×${g.h}`; m[k] = (m[k] || 0) + 1; return m; }, {})).map(([k, c]) => `${c} × ${k}`).join(", ") : "";
    const tile = (label, val, cls) => el("div", { class: "cg-tile" }, el("div", { class: "faint" }, label), el("b", { class: cls || "" }, val));
    const rows = CG.draft.map((g, i) => {
      const s = gs[i];
      return el("div", { class: "fab-row cg-row" + (i === CG.agrid ? " sel" : ""), role: "button", tabindex: "0", onclick: (e) => { if (e.target.tagName === "INPUT") return; CG.agrid = i; drawScene(); drawRight(); } },
        el("span", { class: "fab-ic" }, cgLetter(i)),
        el("span", { class: "grow fab-name" },
          el("input", { class: "cg-name", value: g.name || "", placeholder: `Grid ${cgLetter(i)} name`, maxlength: "40", "aria-label": `Name for grid ${cgLetter(i)}`, onchange: (e) => { snapshot(); g.name = e.target.value; } }),
          el("small", {}, s.scu ? `${s.w} × ${s.l} × ${s.h} box around it` : "Empty: click to place cells")),
        el("span", { class: "mono" }, `${s.scu} SCU`));
    });
    const bnum = (i, label) => el("input", { type: "number", min: "1", max: "16", class: "cg-num", value: String(CG.brush[i]), "aria-label": `Brush ${label}`,
      onchange: (e) => { CG.brush[i] = Math.max(1, Math.min(16, Math.floor(Number(e.target.value) || 1))); } });
    const tool = (t, label) => el("button", { class: "fab-chip" + (CG.tool === t ? " on" : ""), onclick: () => { CG.tool = t; drawRight(); } }, label);
    const mbSel = el("select", { "aria-label": "Largest box", onchange: (e) => { snapshot(); CG.draftMax = Number(e.target.value) || null; } },
      [1, 2, 4, 8, 16, 24, 32].map((n) => el("option", { value: String(n), selected: n === CG.draftMax }, `${n} SCU`)));
    const sel = CG.draft[CG.agrid];
    setKids(right, sec("BUILDING GRIDS", "03"),
      el("div", { class: "cg-tiles" }, tile("BUILT", `${total} SCU`, d.ship.scu && total > d.ship.scu ? "neg" : ""), tile("SHIP", `${fmt(d.ship.scu || 0)} SCU`), tile("GRIDS", CG.draft.length || "—")),
      ref ? el("div", { class: "faint", style: "padding:0 12px 8px;font-size:calc(12px * var(--ts, 1))" }, `Wiki grid sizes (cells): ${ref}`) : null,
      el("div", { class: "cg-admin", style: "margin-top:0" },
        el("div", { class: "cg-btns", style: "margin-top:0" }, tool("add", "PLACE"), tool("erase", "ERASE (E)")),
        el("div", { class: "cg-btns" }, el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "BRUSH W × L × H"), bnum(0, "width"), el("span", { class: "faint" }, "×"), bnum(1, "length"), el("span", { class: "faint" }, "×"), bnum(2, "height")),
        el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));margin-top:4px" }, "Brush 1 × 1 × 1 places a single SCU cell. Bigger brushes fill a block in one click.")),
      el("div", { class: "fab-mats", style: "flex:1" }, rows.length ? rows : el("div", { class: "faint" }, "No grids yet. Click the floor to place your first cell."),
        el("button", { class: "fab-mini", style: "margin-top:6px", onclick: () => { snapshot(); CG.draft.push({ name: "", cells: [] }); CG.agrid = CG.draft.length - 1; drawRight(); view.focus(); } }, "+ NEW GRID")),
      el("div", { class: "cg-admin" },
        sel ? el("div", { class: "faint fab-label" }, `GRID ${cgLetter(CG.agrid)} · ARROWS / PAGE UP-DOWN MOVE IT, R TURNS IT`) : null,
        sel ? el("div", { class: "cg-btns" },
          ["X−", "X+", "Y−", "Y+", "Z−", "Z+"].map((t, k) => el("button", { class: "fab-mini", onclick: () => move(...[[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]][k]) }, t)),
          el("button", { class: "fab-mini", onclick: rotate }, "TURN 90°"),
          el("button", { class: "fab-mini", onclick: () => { snapshot(); CG.draft.splice(CG.agrid, 1); CG.agrid = Math.max(0, Math.min(CG.agrid, CG.draft.length - 1)); drawScene(); drawRight(); } }, "DELETE GRID")) : null,
        el("div", { class: "cg-btns" }, el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "LARGEST BOX"), mbSel,
          el("button", { class: "fab-mini", onclick: undo }, "UNDO")),
        el("div", { class: "fab-btns", style: "padding:8px 0 0" },
          el("button", { onclick: () => { if (CG.undo.length && !confirmCancel()) return; CG.edit = false; CG.draft = null; CG.undo = []; drawMid(); drawRight(); } }, "CANCEL"),
          el("button", { class: "go", style: "grid-column:auto", onclick: save }, "SAVE GRIDS"))));
  }
  const confirmCancel = () => {
    if (CG._cancel) { CG._cancel = false; return true; }
    CG._cancel = true; toast("Click Cancel again to throw away your changes.");
    setTimeout(() => { CG._cancel = false; }, 5000);
    return false;
  };
  const confirmTwice = (ship) => {
    const k = "del:" + ship;
    if (CG._confirm === k) { CG._confirm = null; return true; }
    CG._confirm = k; toast(`Click Delete draft again to delete your ${ship} grids.`);
    setTimeout(() => { if (CG._confirm === k) CG._confirm = null; }, 5000);
    return false;
  };

  Promise.all([uexCached("vehicles").catch(() => []), call("cargo_layouts").catch(() => ({ admin: false, layouts: {} })), S.fleet ? null : call("get_fleet").catch(() => null)]).then(([vs, ly, fl]) => {
    if (fl) S.fleet = fl;
    vehicles = (vs || []).filter((v) => Number(v.scu) > 0).map((v) => ({ ...v, scu: Number(v.scu) })).sort((a, b) => a.name.localeCompare(b.name));
    CG.layouts = Object.fromEntries(Object.entries(ly.layouts || {}).filter(([, v]) => v.layout && v.layout.v === 2)); CG.admin = !!ly.admin;
    drawList();
    const first = CG.ship || (vehicles.find((v) => inHangar(v)) || vehicles[0] || {}).name;
    if (first) pick(first); else { drawMid(); drawRight(); }
  });
  drawMid(); drawRight();
  return root;
};

// ---------------------------------------------------------------------------
// Size (Settings › Appearance › Size): interface zoom for the whole window and
// text size on top of it. Every font size in Bastion is written as
// calc(Npx * var(--ts, 1)), so text grows without changing the layout's grid.
// ---------------------------------------------------------------------------
const UI_ZOOM = { min: 0.7, max: 1.6 }, TEXT_SCALE = { min: 0.8, max: 1.6 };
const clampTo = (v, r, d = 1) => { const n = +v; return Number.isFinite(n) && n > 0 ? Math.min(r.max, Math.max(r.min, n)) : d; };
function applyTextScale(v) { document.documentElement.style.setProperty("--ts", String(clampTo(v, TEXT_SCALE))); }
function applyUiZoom(v) { if (T) call("set_ui_zoom", { zoom: clampTo(v, UI_ZOOM) }).catch(() => {}); }
function applyUiSize(s, tell) {
  applyTextScale(s?.text_scale);
  applyUiZoom(s?.ui_zoom);
  if (tell && T) Promise.resolve(api.emit("bastion-ui-size", { text_scale: s?.text_scale })).catch(() => {});
}
// Ctrl + / Ctrl - / Ctrl 0: interface zoom, like a browser. Saved straight away.
async function stepUiZoom(dir) {
  try {
    const s = await call("get_settings");
    const cur = clampTo(s.ui_zoom, UI_ZOOM);
    s.ui_zoom = dir === 0 ? 1 : Math.round(clampTo(cur + dir * 0.1, UI_ZOOM) * 100) / 100;
    if (s.ui_zoom === cur && dir !== 0) return;
    await call("save_settings", { settings: s }); S.settings = s;
    applyUiZoom(s.ui_zoom);
    toast(`Interface zoom ${Math.round(s.ui_zoom * 100)}%`, "good");
    if (S.page === "settings") render();
  } catch (e) { toast(String(e), "error"); }
}
addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.key === "=" || e.key === "+") { e.preventDefault(); stepUiZoom(1); }
  else if (e.key === "-" || e.key === "_") { e.preventDefault(); stepUiZoom(-1); }
  else if (e.key === "0") { e.preventDefault(); stepUiZoom(0); }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(async function boot() {
  call("get_settings").then((st) => { S.settings = S.settings || st; applyUiSize(st); }).catch(() => {});
  // The tray menu and Windows notifications follow the language shown here.
  if (window.BastionI18n) call("set_language", { lang: window.BastionI18n.lang }).catch(() => {});
  api.listen?.("bastion-ui-size", (e) => applyTextScale(e?.payload?.text_scale));
  if (REPORT) {
    // The bug report window: sign-in status (for "include my name"), then the form.
    await authRefresh().catch(() => {});
    openBugReport();
    return;
  }
  if (DOCK) {
    // The ring dock: live game state and refinery jobs, nothing else.
    await api.listen("core", (e) => onCore(e.payload));
    await reloadAll().catch(() => {});
    await dockStart();
    render();
    window.SM?.onChange((st) => { if (typeof dkPaint === "function") dkPaint(true); smConfirm(st); });
    setTimeout(() => api.invoke("dock_ready").catch(() => {}), 120);
    return;
  }
  readNav();
  loadCustomSounds();
  applyTabFx(savedTabFx(), false);
  // A copy of the settings for things that read them while you use the app (sounds).
  call("get_settings").then((st) => { S.settings = st; }).catch(() => {});
  // From the bug report window: show what happened here, and refresh "Your reports".
  api.listen?.("bastion-report-done", (e) => { if (e?.payload?.msg) toast(e.payload.msg, "good"); MYREP.list = null; render(); });
  NAV_LINKS().forEach((a) => a.addEventListener("click", () => go(a.dataset.page)));
  document.querySelectorAll("#sections [data-section]").forEach((b) => b.addEventListener("click", () => {
    const sec = b.dataset.section;
    if (isSocial(sec) && !socialOpen()) return soonToast();
    go(lastInSection[sec] || SECTION_PAGES[sec][0]);
  }));
  $("#nav-fold")?.addEventListener("click", () => setFold(true));
  $("#nav-unfold")?.addEventListener("click", () => setFold(false));
  $("#side-bug")?.addEventListener("click", () => openBugReport());
  $("#rail-bug")?.addEventListener("click", () => openBugReport());
  applyFold();
  applyNav(NAVX.style, NAVX.grid);
  call("get_settings").then((st) => { S.betaChannel = st.update_channel === "beta"; applyGate(); updateRail(); if (socialOpen()) setTimeout(() => calLoad(), 3000); }).catch(() => {});
  setInterval(sessSample, 5e3);
  // Bastion-wide switches: the last known answer now, the server's soon after, then every 15 minutes.
  flagsApply(true);
  setTimeout(flagsCheck, 4000);
  setInterval(flagsCheck, 15 * 60e3);
  // Unread trade chats for the badge, overlay alerts and calendar changes:
  // once a minute, also while you play with Bastion in the background.
  setTimeout(socialWatch, 20e3);
  setInterval(socialWatch, 60e3);
  setTimeout(partyWatch, 8e3);
  setInterval(partyWatch, 20e3);
  setInterval(partyFastWatch, 5e3);
  wirePalette();
  wireWindowButtons();
  wireTooltips();
  if ($("#sections")) showSection(SECTION_OF[S.page] || "pilot");
  $("#sm-btn")?.addEventListener("click", () => window.SM?.toggle());
  for (const id of ["#kofi-btn", "#rail-kofi"]) $(id)?.addEventListener("click", (e) => { e.stopPropagation(); kofiOpen(e.currentTarget); });
  window.SM?.onChange(() => { smButton(); render(); renderNavX(); });
  $("#cal-btn")?.addEventListener("click", () => go("calendar"));
  // Timers: tick the Timers page, and say when one finishes (the overlay does too, in game).
  if (!SIDE) setInterval(() => {
    toolsTick();
    for (const t of tmNewlyDone()) { toast(`Timer done: ${t.name}`, "good"); playSound("timer"); }
  }, 1000);
  if (!SIDE) tmWire(() => { if (S.page === "tools") toolsRedrawTimers(); });
  $("#touch-btn")?.addEventListener("click", (e) => touchClick(e.currentTarget));
  $("#touch-btn")?.addEventListener("contextmenu", (e) => { e.preventDefault(); touchClick(e.currentTarget, true); });
  await api.listen("core", (e) => onCore(e.payload));
  await api.listen("auth-changed", (e) => authChanged(e.payload));
  if (!SIDE) {
    await api.listen("touch-changed", (e) => touchButton(!!e.payload));
    await api.listen("touch-go", (e) => { if (PAGES[e.payload]) go(e.payload); });
    await api.listen("dock-open", (e) => dockOpenInMain(e.payload));
    // The scan window picker saved a frame: take it into the settings shown here.
    await api.listen("rs-region-saved", async () => {
      const fresh = await call("get_settings").catch(() => null);
      if (fresh && S.settings) S.settings.rs_scan = fresh.rs_scan;
      toast("Scan window saved. Bastion reads it while you scan in NAV or SCM.", "good");
      if (S.page === "settings") render();
    });
    api.invoke("touch_is_open").then((on) => touchButton(!!on)).catch(() => {});
    await api.listen("release", (e) => {
      const before = S.release?.status;
      S.release = e.payload;
      if (S.page === "settings" && !document.activeElement?.closest?.("#release-card")) refresh(["settings"]);
      if (before !== S.release.status) refresh(["dashboard"]);
    });
    S.release = await call("release_status").catch(() => null);
  }
  await reloadAll();
  if (TOUCH) {
    S.refJobs = (await call("refinery_jobs").catch(() => [])) || [];
    setInterval(async () => { S.refJobs = (await call("refinery_jobs").catch(() => S.refJobs)) || []; }, 30000);
  }
  if (!SIDE) {
    if (S.state.welcome_done === false) S.welcomePending = true;
    else showWhatsNew();
    S.refJobs = (await call("refinery_jobs").catch(() => [])) || [];
    // Jobs that were already done before this start don't need a pop-up.
    const t0 = Date.now() / 1000;
    for (const j of S.refJobs) if (j.started_at + j.minutes * 60 <= t0) refNotified.add(j.id);
    setInterval(checkRefineryJobs, 30000);
    setInterval(updateStatusBar, 2000);
  }
  S.version = await api.invoke("app_version").catch(() => "");
  if (S.state.snapshot?.uec_balance != null && S.state.session_net != null) S.state.session_start = S.state.snapshot.uec_balance - S.state.session_net;
  updateStatus();
  render();
  if (TOUCH) {
    window.SM?.onChange((st) => { CKV.dirty = true; render(); smConfirm(st); });
    setTimeout(() => api.invoke("touch_ready").catch(() => {}), 50);
    return;
  }
  {
    // Plain timer (the window is still hidden): close the start-up screen and show us.
    setTimeout(() => api.invoke("app_ready").catch(() => {}), 50);
    if (S.welcomePending) startTour({ first: true, after: () => showWhatsNew() });
    // Start-up screen off: the main window asks "Admin or Public view?" itself.
    else if ((S.state?.splash || "shield") === "off") {
      api.invoke("startup_question").then((yes) => {
        if (!yes) return;
        const back = el("div", { class: "welcome-back" });
        document.body.append(back);
        window.BastionSplash.ask(back, { handle: S.state?.handle, admin: S.state?.admin_mode !== false }, async (admin, remember) => {
          await call("choose_mode", { admin, remember }).catch((e) => toast(String(e), "error"));
          back.remove();
          await reloadAll();
          render();
        });
      }).catch(() => {});
    }
  }
  const recheck = async () => { const before = S.update?.available; await checkUpdate(); if (S.update?.available !== before) refresh(["dashboard"]); };
  recheck();
  setInterval(recheck, 10 * 60e3);
  window.addEventListener("focus", recheck);
})();

// ---------------------------------------------------------------------------
// Session: time per activity and how the game runs (newer telemetry). Sampled
// here every 5 s while you play; kept for the current session only.
// ---------------------------------------------------------------------------
const SESS = { key: null, act: {}, perf: [], lastPerf: 0 };
function sessSample() {
  const se = S.state?.session, s = S.state?.snapshot || {};
  if (!se?.live || !se.started_at) return;
  if (SESS.key !== se.started_at) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("bastion.sessionAct") || "null"); } catch {}
    Object.assign(SESS, { key: se.started_at, act: saved && saved.key === se.started_at ? saved.act : {}, perf: [], lastPerf: 0 });
  }
  if (s.doing && !s.game?.menu_open) {
    SESS.act[s.doing] = (SESS.act[s.doing] || 0) + 5;
    try { localStorage.setItem("bastion.sessionAct", JSON.stringify({ key: SESS.key, act: SESS.act })); } catch {}
  }
  const d = s.game?.debug;
  if (d?.fps && Date.now() - SESS.lastPerf >= 10e3) {
    SESS.lastPerf = Date.now();
    SESS.perf.push({ t: Date.now(), ...d });
    if (SESS.perf.length > 60) SESS.perf.shift();
  }
  if (S.page === "session" && !document.hidden) render();
}
const ACT_COLORS = { Mining: "#f0b341", Flight: "#4c8df6", Quantum: "#c58bf2", Combat: "#d23545", Turret: "#f07a5a", Missiles: "#e88fb4", Scanning: "#5fd3e0", Refuel: "#3ccf8e", Salvage: "#a3c95a" };
PAGES.session = () => {
  const s = S.state?.snapshot || {}, se = S.state?.session || {}, d = s.game?.debug;
  const acts = Object.entries(SESS.act).sort((a, b) => b[1] - a[1]);
  const total = acts.reduce((a, [, v]) => a + v, 0);
  const hm = (sec) => (sec < 60 ? Math.round(sec) + "s" : fmtMins(sec / 60));
  const newer = s.crime_stat != null || s.game || s.doing;
  const actCard = el("div", { class: "card ses-col" },
    el("div", { class: "row" }, el("span", { class: "rt-k grow" }, "What you did this session"), total ? el("span", { class: "faint" }, hm(total)) : null),
    total ? [
      el("div", { class: "ses-stack" }, acts.map(([k, v]) => el("i", { title: `${k}: ${hm(v)}`, style: `width:${(v / total) * 100}%;background:${ACT_COLORS[k] || "var(--muted)"}` }))),
      acts.map(([k, v]) => el("div", { class: "ses-row" }, el("span", { class: "rt-dot", style: `background:${ACT_COLORS[k] || "var(--muted)"}` }), el("span", { class: "grow" }, k), el("b", { class: "mono" }, hm(v)), el("span", { class: "faint", style: "width:44px;text-align:right" }, Math.round((v / total) * 100) + "%"))),
    ] : el("div", { class: "faint", style: "line-height:1.5" }, se.live ? "Nothing yet. Bastion notes what you're doing every few seconds while you play." : "Start Star Citizen. Bastion notes what you're doing (flying, mining, salvage…) while you play."),
    !newer ? el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, "Needs a newer game version (the PTU now). Live doesn't send this yet.") : null);
  const P = SESS.perf, fpsMax = Math.max(60, ...P.map((x) => x.fps || 0));
  const avg = (k) => (P.length ? P.reduce((a, x) => a + (x[k] || 0), 0) / P.length : null);
  const low = P.length ? [...P].sort((a, b) => a.fps - b.fps)[Math.floor(P.length * 0.05)].fps : null;
  const fr = d ? [["Whole frame", d.frame_ms], ["Main thread", d.main_ms], ["Render thread", d.render_ms], ["GPU", d.gpu_ms]].filter(([, v]) => v > 0) : [];
  const slow = fr.filter(([k]) => k !== "Whole frame").sort((a, b) => b[1] - a[1])[0];
  const tile = (k, v, sub, cls2) => el("div", {}, el("div", { class: "rt-k" }, k), el("div", { class: "rt-big " + (cls2 || "") }, v), sub ? el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, sub) : null);
  const perfCard = el("div", { class: "card ses-col ses-perf" },
    el("div", { class: "row" }, el("span", { class: "rt-k grow" }, "Performance · last 10 minutes")),
    !d ? el("div", { class: "faint", style: "line-height:1.5" }, "Turn on ", el("b", {}, "Game Telemetry Debug Info"), " in Star Citizen (Options › Comms, FOIP, VR & Head Tracking) to see FPS, frame times, video memory, ping and the server here.") : [
      el("div", { class: "ses-tiles" },
        tile("Average FPS", P.length ? Math.round(avg("fps")) : Math.round(d.fps), "last 10 min"),
        tile("5% low", low != null ? Math.round(low) : "—", "the worst moments", low != null && low < 30 ? "neg" : ""),
        tile(slow ? slow[0] : "Frame", slow ? slow[1].toFixed(1) + " ms" : "—", slow ? "slowest part" : "", "warn"),
        tile("Ping", d.ping_ms ? Math.round(d.ping_ms) + " ms" : "—", d.loss_pct != null ? d.loss_pct.toFixed(1) + "% loss" : "")),
      el("div", { class: "rt-k", style: "margin-top:4px" }, "FPS"),
      el("div", { class: "ses-fps", role: "img", "aria-label": `FPS over the last ${P.length * 10} seconds` }, P.map((x) => el("i", { title: `${Math.round(x.fps)} FPS`, style: `height:${(x.fps / fpsMax) * 100}%;background:${x.fps < 30 ? "var(--red)" : "var(--blue)"}` }))),
      el("div", { class: "ses-two" },
        el("div", {}, el("div", { class: "rt-k" }, "Frame time (ms)"), fr.map(([k, v]) => el("div", { class: "ses-bar" }, el("span", { class: "faint" }, k), el("div", { class: "ses-track" }, el("i", { style: `width:${Math.min(100, (v / 33) * 100)}%;background:${slow && k === slow[0] ? "var(--amber)" : "var(--blue)"}` })), el("b", { class: "mono" }, v.toFixed(1))))),
        el("div", {}, el("div", { class: "rt-k" }, "Video memory and network"),
          d.vram_budget_mb ? el("div", { class: "ses-bar" }, el("span", { class: "faint" }, "VRAM"), el("div", { class: "ses-track" }, el("i", { style: `width:${Math.min(100, (d.vram_used_mb / d.vram_budget_mb) * 100)}%;background:${d.vram_used_mb / d.vram_budget_mb > 0.9 ? "var(--red)" : "var(--amber)"}` })), el("b", { class: "mono" }, `${(d.vram_used_mb / 1024).toFixed(1)}/${(d.vram_budget_mb / 1024).toFixed(0)} GB`)) : null,
          d.bps_in != null ? el("div", { class: "ses-bar" }, el("span", { class: "faint" }, "Data in / out"), el("span"), el("b", { class: "mono" }, `${Math.round((d.bps_in || 0) / 1000)}/${Math.round((d.bps_out || 0) / 1000)} kb/s`)) : null))]);
  const serverCard = el("div", { class: "card ses-col" },
    el("div", { class: "rt-k" }, "Server"),
    !d ? el("div", { class: "faint" }, "Also needs Game Telemetry Debug Info.") : [
      el("b", { style: "font-size:calc(17px * var(--ts, 1))", ...(d.shard ? smA("location", "Server hidden") : {}) }, d.shard || "—"),
      el("div", { class: "ses-tiles two" },
        tile("Server FPS", d.server_fps ? Math.round(d.server_fps) : "—", d.server_fps && d.server_fps < 15 ? "slow server, not your PC" : "", d.server_fps && d.server_fps < 15 ? "warn" : ""),
        tile("Hitches", d.hitches != null ? Math.round(d.hitches) : "—", "")),
      el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, "Only you see this. The game's telemetry stays on your PC.")]);
  return el("div", { class: "rt" },
    el("div", {}, el("h1", { style: "margin:0" }, "Session"), el("div", { class: "faint" }, se.live ? "This session: " + fmtMins((Date.now() - new Date(se.started_at)) / 60e3) : "Not playing right now")),
    el("div", { class: "ses-grid" }, perfCard, actCard, serverCard),
    shardHistoryCard(se));
};

// ---- Session › Server history (Game.log's "Join PU" lines; the shard name only) ----
const SH = { list: null, at: 0, more: false, scanning: false };
function shLoad(force) {
  if (!force && SH.list && Date.now() - SH.at < 15000) return;
  SH.at = Date.now();
  call("shard_history").then((l) => { const was = JSON.stringify(SH.list); SH.list = l || []; if (S.page === "session" && JSON.stringify(SH.list) !== was) render(); }).catch(() => { SH.list = SH.list || []; });
}
// "pub_use1b_13165946_490" → { region: "US East", zone: "use1b", id: "13165946_490" }
function shParts(shard) {
  const b = String(shard || "").split("_");
  const zone = b.length > 2 ? b[1] : "", id = b.length > 2 ? b.slice(2).join("_") : String(shard || "");
  const z = zone.toLowerCase();
  const region = [["use", "US East"], ["usw", "US West"], ["usc", "US Central"], ["euw", "EU West"], ["euc", "EU Central"], ["eun", "EU North"], ["apse", "Asia Pacific"], ["apne", "Asia Pacific"], ["aps", "Asia Pacific"], ["sae", "South America"]].find(([p]) => z.startsWith(p))?.[1] || "";
  return { region, zone, id };
}
function shardHistoryCard(se) {
  shLoad();
  const list = (SH.list || []).filter((j) => !j.channel || j.channel === (S.state?.channel || "LIVE"));
  const hide = window.SM?.hides?.("location");
  const name = (shard) => (hide ? "Server hidden" : shard);
  const copy = (shard) => el("button", { class: "link sh-copy", title: "Copy the server name", "aria-label": `Copy ${name(shard)}`, onclick: () => { navigator.clipboard?.writeText(shard).then(() => toast("Server name copied", "good")).catch(() => {}); } }, "Copy");
  const sessionStart = se.started_at ? new Date(se.started_at).toISOString() : null;
  const scanBtn = el("button", { class: "small", disabled: SH.scanning, onclick: async () => {
    SH.scanning = true; render();
    try { const r = await call("shard_scan"); toast(r.added ? `Found ${r.added} more server joins in ${r.logs} logs` : `Checked ${r.logs} logs: nothing new`, "good"); } catch (e) { toast(String(e), "error"); }
    SH.scanning = false; shLoad(true); render();
  } }, SH.scanning ? "Looking…" : "Look through old logs");
  const head = el("div", { class: "sh-head" }, el("div", { class: "rt-k" }, "Server history"), el("span", { class: "grow" }), scanBtn);
  if (SH.list == null) return el("div", { class: "card sh" }, head, el("div", { class: "faint" }, "Loading…"));
  if (!list.length) return el("div", { class: "card sh" }, head, el("div", { class: "faint" }, "No servers yet. Bastion notes the server (shard) each time you join one, from Game.log."));
  const cur = list[0], prev = list[1];
  const cp = shParts(cur.shard);
  const times = (shard) => list.filter((j) => j.shard === shard).length;
  const now = se.live && (!sessionStart || cur.at >= sessionStart);
  const top = el("div", { class: "sh-now" },
    el("div", {},
      el("div", { class: "faint" }, now ? "On now" : "Last server"),
      el("div", { class: "sh-big mono", ...(hide ? {} : { "data-no-tr": "" }) }, name(cur.shard)),
      el("div", { class: "faint" }, cp.region ? [el("span", {}, cp.region), " · "] : null, el("span", {}, `Joined ${fmtDay(cur.at)} ${fmtTime(cur.at)}`))),
    el("div", { class: "sh-badges" },
      prev ? (prev.shard === cur.shard ? el("span", { class: "sh-badge same" }, "Same server as before") : el("span", { class: "sh-badge new" }, "New server")) : null,
      times(cur.shard) > 1 ? el("span", { class: "sh-badge" }, `Been here ${times(cur.shard)} times`) : null,
      hide ? null : copy(cur.shard)));
  const rows = list.slice(0, SH.more ? 300 : 25);
  let lastDay = "";
  const table = el("div", { class: "sh-list", role: "list" }, rows.map((j, i) => {
    const day = fmtDay(j.at), p = shParts(j.shard), before = list[i + 1];
    const out = [];
    if (day !== lastDay) { lastDay = day; out.push(el("div", { class: "sh-day" }, day)); }
    out.push(el("div", { class: "sh-row" + (sessionStart && j.at >= sessionStart && se.live ? " cur" : ""), role: "listitem" },
      el("span", { class: "sh-time faint" }, fmtTime(j.at)),
      el("span", { class: "sh-name mono", ...(hide ? {} : { "data-no-tr": "" }) }, name(j.shard)),
      el("span", { class: "sh-region faint" }, p.region),
      before && before.shard === j.shard ? el("span", { class: "sh-badge same" }, "Same as before") : before ? el("span", { class: "sh-badge new" }, "Changed") : el("span"),
      hide ? el("span") : copy(j.shard)));
    return out;
  }));
  return el("div", { class: "card sh" }, head, top, table,
    list.length > 25 ? el("button", { class: "link", onclick: () => { SH.more = !SH.more; render(); } }, SH.more ? "Show fewer" : `Show all ${Math.min(list.length, 300)}`) : null,
    el("div", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, "From Game.log's server joins: only the server's name is kept, never its address. Only you see this."));
}

// ---------------------------------------------------------------------------
// Pilot › Contracts: what you've taken this game session (from Game.log, plus
// the telemetry's tracked contract on newer games) and what's ended.
// ---------------------------------------------------------------------------
const CT = { data: null, loading: false, at: 0 };
async function loadContracts() {
  if (CT.loading) return;
  CT.loading = true;
  try { CT.data = await call("contracts"); CT.at = Date.now(); } catch (e) { CT.data = CT.data || { active: [], finished: [], err: String(e) }; }
  CT.loading = false;
  if (S.page === "contracts") render();
}
setInterval(() => { if (S.page === "contracts" && !document.hidden) loadContracts(); }, 5e3);
PAGES.contracts = () => {
  if (!CT.data && !CT.loading) loadContracts();
  const d = CT.data || { active: [], finished: [] };
  const tracked = d.tracked && d.tracked.title ? d.tracked : null;
  const same = (a, b) => (a || "").trim().toLowerCase() === (b || "").trim().toLowerCase();
  const active = d.active || [];
  // The telemetry's tracked contract, when Game.log didn't see it being taken.
  const extra = tracked && !active.some((c) => same(c.title, tracked.title)) ? [{ ...tracked, source: "telemetry" }] : [];
  const all = [...extra, ...active];
  const reward = (title) => {
    const t = (S.txs || []).slice().reverse().find((x) => x.delta > 0 && same((x.note || "").replace(/^(Mission|Contract):\s*/i, ""), title));
    return t ? t.delta : null;
  };
  const howCls = (h) => /complete/i.test(h) ? "green" : /fail/i.test(h) ? "red" : "";
  const card = (c) => el("div", { class: "card ct-card" + (tracked && same(c.title, tracked.title) ? " tracked" : "") },
    el("div", { class: "row", style: "gap:6px;margin-bottom:2px" },
      tracked && same(c.title, tracked.title) ? el("span", { class: "badge blue" }, "Tracked in game") : null,
      c.accepted_at ? el("span", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, "Taken " + when(c.accepted_at)) : null),
    contractSec(c, true));
  return el("div", { class: "rt" },
    el("div", {}, el("h1", { style: "margin:0" }, "Contracts"),
      el("div", { class: "faint" }, "Contracts you take this game session, read from Game.log. The ✕ hides one in Bastion only; the game isn't touched.")),
    el("div", { class: "ct-grid" },
      el("div", { class: "ct-col" },
        el("div", { class: "rt-k" }, `Going now${all.length ? " · " + all.length : ""}`),
        all.length ? all.map(card) : el("div", { class: "card faint", style: "line-height:1.5" },
          CT.data ? "No contracts yet this session. Accept one in the mobiGlas and it shows up here, with each objective." : "Loading…")),
      el("div", { class: "ct-col" },
        el("div", { class: "rt-k" }, "Ended this session"),
        (d.finished || []).length ? el("div", { class: "card flush" }, (d.finished || []).map((f) => {
          const r = /complete/i.test(f.how) ? reward(f.title) : null;
          return el("div", { class: "ct-done" },
            el("div", { class: "grow" }, el("b", {}, f.title), el("div", { class: "faint", style: "font-size:calc(12px * var(--ts, 1))" }, when(f.at))),
            r != null ? el("span", { class: "mono", style: "color:var(--green)" }, "+" + fmt(r)) : null,
            el("span", { class: "badge " + howCls(f.how) }, f.how));
        })) : el("div", { class: "card faint" }, "Completed, failed and abandoned contracts show here."))));
};

// The licence and notice for CIG's telemetry schema, shipped with the app.
const LEGAL = { name: null, title: "", text: "" };
async function showLegal(name, title) {
  if (LEGAL.name === name) { LEGAL.name = null; render(); return; }
  Object.assign(LEGAL, { name, title, text: "" });
  render();
  try { LEGAL.text = await (await fetch("legal/" + name)).text(); } catch (e) { LEGAL.text = "Couldn't open it: " + e; }
  render();
}

// ---------------------------------------------------------------------------
// Several RSI accounts: your main plus alts, each with its own history. Only
// you switch; Bastion never does. If the game is logged into a different one
// of your accounts, Bastion stops recording and says so.
// ---------------------------------------------------------------------------
const accInfo = () => S.state?.snapshot?.account || null;
const accList = (a) => [a.main, ...(a.alts || [])].filter(Boolean);
async function useAccount(name) {
  try {
    await call("switch_account", { name });
    S.state = await call("get_state");
    updateStatus(); render();
    toast(`Now showing ${name || accInfo()?.main || "your main account"}. Each account keeps its own history.`, "good");
  } catch (e) { toast(String(e), "error"); }
}
function rsiAccountMenu(item) {
  const a = accInfo();
  if (!a?.alts?.length) return [];
  return [el("div", { class: "me-sep" }), el("div", { class: "me-label faint" }, "RSI account"),
    ...accList(a).map((h) => item((a.showing || "").toLowerCase() === h.toLowerCase() ? "✓ " + h : h, () => useAccount(h), h === a.main ? "Main" : "Alt"))];
}
function openAccountMenu(anchor) {
  document.querySelector(".acc-pop")?.remove();
  const a = accInfo();
  if (!a) return;
  const r = anchor.getBoundingClientRect();
  const pop = el("div", { class: "acc-pop card", role: "menu", style: `left:${Math.max(8, r.left)}px;bottom:${window.innerHeight - r.top + 6}px` },
    el("div", { class: "faint", style: "font-size:calc(11px * var(--ts, 1));letter-spacing:.08em;padding:2px 8px 6px" }, "RSI ACCOUNT"),
    accList(a).map((h) => {
      const on = (a.showing || "").toLowerCase() === h.toLowerCase();
      const inGame = (a.in_game || "").toLowerCase() === h.toLowerCase();
      return el("button", { class: "me-item" + (on ? " on" : ""), role: "menuitemradio", "aria-checked": String(on), onclick: () => { pop.remove(); if (!on) useAccount(h); } },
        el("span", {}, on ? "✓ " : "", el("span", smA("handle"), h)), el("small", { class: "faint" }, [h === a.main ? "Main" : "Alt", inGame ? "in game" : ""].filter(Boolean).join(" · ")));
    }),
    el("div", { class: "me-sep" }),
    el("button", { class: "me-item", onclick: () => { pop.remove(); goSettings("setup"); } }, "Manage accounts…"));
  document.body.append(pop);
  setTimeout(() => document.addEventListener("click", function off(e) { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener("click", off); } }), 0);
}
// The game is logged into another account than the one shown.
// ---- Streamer mode (streamer.js decides what's hidden; this is the main window's part).
// smA(kind): attributes that hide an element in streamer mode (empty without streamer.js).
// One of your own handles (main or alts)?
const smIsMe = (name) => { const n = String(name || "").toLowerCase(); return !!n && [S.state?.handle, ...(S.settings?.alt_handles || [])].some((h) => h && h.toLowerCase() === n); };
const smH = (kind) => !!window.SM?.hides(kind);
// A transaction note that names where it happened ("Ship services at Levski").
const txNamesPlace = (t) => !!t.note && (t.location || "").split("›").some((p) => (p = p.trim()).length > 2 && t.note.includes(p));
const smT = (kind, value, label) => (window.SM ? window.SM.text(kind, value, label) : value);
const smA = (kind, label) => (window.SM ? window.SM.attrs(kind, label) : {});
// Mark a node (or the first child matching `sub`) and return the node.
function smMark(node, kind, sub, label) { const n = sub ? node?.querySelector(sub) : node; if (n && window.SM) window.SM.mark(n, kind, label); return node; }
const smKey = () => (window.SM?.settings?.hotkey || "").trim();
function smBanner() {
  const SM = window.SM;
  if (!SM?.on) return null;
  const st = SM.settings || {};
  const what = [st.location && "Location", st.ship && "Ship", st.money && "aUEC", (st.handle || st.names) && "Names", st.places && "Contract places"].filter(Boolean);
  const why = SM.why === "obs" ? "Streaming software is open." : SM.why === "grace" ? `Turning off in ${Math.max(1, SM.status?.grace_s || 0)} s.` : "";
  return el("div", { class: "sm-banner", role: "status" },
    el("span", { class: "sm-dot", "aria-hidden": "true" }),
    el("div", { class: "grow" }, el("b", {}, "Streamer mode is on."), " ",
      el("span", { class: "faint" }, "Hidden here, in the overlay, on the dock and in pop-ups:", " ", what.length ? what.flatMap((w, i) => [i ? " · " : "", el("span", {}, w)]) : "Keys and sign-in details", why ? [" ", el("span", {}, why)] : null)),
    smKey() ? el("span", { class: "sm-key" }, smKey()) : null,
    el("button", { class: "small", onclick: () => goSettings("streamer") }, "Settings"),
    el("button", { class: "small", onclick: () => window.SM.set(false) }, "Turn off"));
}
// After the hotkey: a short "Streamer mode on/off" note, so you know it worked.
function smConfirm(st) {
  if (st?.by !== "hotkey") return;
  document.querySelector(".sm-toast")?.remove();
  const n = el("div", { class: "sm-toast", role: "status" }, el("span", { class: "sm-chip" }, el("span", { class: "sm-dot", "aria-hidden": "true" }), st.on ? "STREAMER MODE ON" : "STREAMER MODE OFF"));
  document.body.append(n);
  setTimeout(() => n.remove(), 2500);
}
// A whole page that's all about something hidden.
function smPageHidden(title, line) {
  return el("div", {}, el("h1", { style: "margin:0 0 14px" }, title),
    el("div", { class: "card", style: "display:flex;align-items:center;gap:14px;flex-wrap:wrap" },
      el("span", { class: "sm-dot", style: "width:10px;height:10px;border-radius:50%;background:#ff5a6a;flex:none", "aria-hidden": "true" }),
      el("div", { class: "grow" }, el("b", {}, line), el("div", { class: "faint" }, "Choose what's hidden in Settings › Streamer mode.")),
      el("button", { class: "small", onclick: () => goSettings("streamer") }, "Settings"),
      el("button", { class: "small", onclick: () => window.SM.set(false) }, "Turn off")));
}
// ---------- Supporting Bastion (Ko-fi) ----------
// One fixed page, opened by the backend (pages can't pass another address).
// CIG's Developer Terms (section 2) allow voluntary donations if we name who
// gets them, say RSI neither collects nor endorses them, and give donors
// nothing: so every spot says all three, and nothing nags or glows.
const KOFI = { pop: false, anchor: null };
const KOFI_CUP = "M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9ZM16 10h1.5a2.5 2.5 0 0 1 0 5H16";
function openKofi() { kofiClose(); api.invoke("open_kofi").catch((e) => toast(String(e), "error")); }
// The three lines every spot shows.
function kofiLines(short = false) {
  return el("ul", { class: "kofi-lines" },
    el("li", {}, "Tips go to GameplayPatriot, who makes Bastion."),
    el("li", {}, short ? "Voluntary, and you get nothing extra: every feature stays free." : "A tip is voluntary and gets you nothing extra: every feature stays free for everyone."),
    el("li", {}, "Roberts Space Industries and Cloud Imperium Games neither collect nor endorse donations."));
}
// The title bar's cup and the sidebar's link: shown unless turned off, or while streamer mode is on.
const kofiShown = () => !TOUCH && !DOCK && S.settings?.support_button !== false && !window.SM?.on;
function kofiSync() {
  for (const id of ["kofi-btn", "rail-kofi"]) { const b = document.getElementById(id); if (b) b.hidden = !kofiShown(); }
  if (KOFI.pop && !kofiShown()) kofiClose();
}
function kofiClose() {
  if (!KOFI.pop) return;
  KOFI.pop = false;
  document.getElementById("kofi-pop")?.remove();
  document.getElementById("kofi-btn")?.setAttribute("aria-expanded", "false");
  KOFI.anchor?.focus?.();
}
// A small panel under (or beside) whatever opened it.
function kofiOpen(anchor) {
  if (KOFI.pop) { kofiClose(); return; }
  KOFI.pop = true; KOFI.anchor = anchor;
  const r = anchor.getBoundingClientRect(), w = 360;
  const below = r.bottom + 8 + 260 < innerHeight;
  const left = Math.max(8, Math.min(innerWidth - w - 8, below ? r.right - w : r.right + 8));
  const top = below ? r.bottom + 8 : Math.max(8, r.bottom - 260);
  const open = el("button", { class: "primary", onclick: openKofi }, "Open Ko-fi");
  const pop = el("div", { class: "card kofi-pop", id: "kofi-pop", role: "dialog", "aria-labelledby": "kofi-pop-h", style: `left:${left}px;top:${top}px;width:${w}px` },
    el("h3", { id: "kofi-pop-h" }, "Support Bastion"),
    el("p", {}, "Bastion is free and always will be. A tip on Ko-fi helps with its costs."),
    kofiLines(true),
    el("div", { class: "row", style: "gap:8px;align-items:center" }, open, el("button", { class: "ghost small", onclick: kofiClose }, "Not now"), el("span", { class: "faint grow", style: "text-align:right;font-size:calc(12px * var(--ts, 1))" }, "Opens in your browser")));
  document.body.append(pop);
  document.getElementById("kofi-btn")?.setAttribute("aria-expanded", String(anchor.id === "kofi-btn"));
  setTimeout(() => open.focus(), 0);
}
document.addEventListener("click", (e) => { if (KOFI.pop && !e.target.closest("#kofi-pop, #kofi-btn, .kofi-open")) kofiClose(); });
document.addEventListener("keydown", (e) => { if (KOFI.pop && e.key === "Escape") { e.preventDefault(); kofiClose(); } });
// Settings › Updates › About: the block with the link, and the switch for the button.
function kofiSettingsGroup(s, commit) {
  return sgroup("Support Bastion", [
    el("div", { class: "set-pad kofi-block" },
      el("span", { class: "kofi-badge", "aria-hidden": "true" }, navSvg(KOFI_CUP + "M10 15.5s-2.6-1.5-2.6-3.1c0-.9.7-1.5 1.4-1.5.6 0 1 .4 1.2.8.2-.4.6-.8 1.2-.8.7 0 1.4.6 1.4 1.5 0 1.6-2.6 3.1-2.6 3.1Z", 30)),
      el("div", { class: "grow" },
        el("p", { style: "margin:0 0 10px" }, "Bastion is free and always will be. If you'd like to help with its costs, you can leave a tip on Ko-fi."),
        el("div", { class: "row", style: "gap:12px;flex-wrap:wrap;align-items:center" },
          el("button", { class: "primary", onclick: openKofi }, navSvg(KOFI_CUP, 16), el("span", {}, "Tip on Ko-fi")),
          el("span", { class: "faint", style: "font-size:calc(12.5px * var(--ts, 1))" }, el("span", {}, "Opens "), el("span", { class: "mono", "data-no-tr": "" }, "ko-fi.com/gameplaypatriot_"), el("span", {}, " in your browser"))),
        kofiLines())),
    srow("Support button", switchEl(s.support_button !== false, "Support button", (v) => { s.support_button = v; commit("Support button"); kofiSync(); renderNavX(); }),
      "The cup in the title bar and the link in the sidebar. Hidden while streamer mode is on"),
  ]);
}

function smButton() {
  const b = $("#sm-btn");
  if (!b) return;
  const on = !!window.SM?.on;
  b.classList.toggle("on", on);
  b.setAttribute("aria-pressed", String(on));
  b.title = on ? `Streamer mode is on. Click to turn it off${smKey() ? ` (${smKey()})` : ""}` : `Streamer mode: hide your location, ship, aUEC and names${smKey() ? ` (${smKey()})` : ""}`;
}
// Settings › Streamer mode.
function streamerSettings(s, commit) {
  const sm = (s.streamer = { hotkey: "Alt+Shift+S", auto_obs: true, grace: true, start_on: false, look: "tag", dot: true, location: true, quantum: true, ship: true, money: true, handle: true, names: true, places: true, toasts: true, rs: false, ...(s.streamer || {}) });
  const sw = (k, label) => switchEl(!!sm[k], label, (v) => { sm[k] = v; commit(label); });
  const on = !!window.SM?.on;
  const looks = [["tag", "Hidden tag"], ["blur", "Blur"], ["omit", "Leave it out"]];
  const hide = (k, label, sub) => srow(label, sw(k, label), sub);
  return [
    sgroup("", [srow(on ? "Streamer mode is on" : "Streamer mode is off",
      switchEl(on, "Streamer mode", (v) => window.SM?.set(v)),
      on ? (window.SM.why === "obs" ? "Turned on because streaming software is open" : window.SM.why === "grace" ? "Turning off in a moment" : "Turned on by you") : "Hides what viewers shouldn't see, everywhere Bastion draws: this window, the overlay, the ring dock, the touch screen and pop-ups")]),
    sgroup("Turning it on", [
      srow("Hotkey", el("input", { value: sm.hotkey, placeholder: "Alt+Shift+S", "aria-label": "Streamer mode hotkey", style: "width:160px", onchange: (e) => { sm.hotkey = e.target.value.trim(); commit("Streamer mode hotkey"); } }),
        "Works while you play too. Leave it empty for none"),
      srow("Turn on when streaming software is open", sw("auto_obs", "Turn on when streaming software is open"), "OBS Studio, Streamlabs or XSplit. Bastion only checks which programs are running"),
      srow("Keep hiding for 30 seconds after it turns off", sw("grace", "Keep hiding for 30 seconds after it turns off"), "When streaming software closes, so nothing flashes up while you end the stream"),
      srow("Start Bastion in streamer mode", sw("start_on", "Start Bastion in streamer mode"), "For a streaming PC where it should never be off"),
    ]),
    sgroup("How hidden things look", [el("div", { class: "set-pad" }, el("div", { class: "seg-toggle", role: "group", "aria-label": "How hidden things look" },
      looks.map(([id, name]) => el("button", { class: sm.look === id ? "on" : "", "aria-pressed": String(sm.look === id), onclick: () => { sm.look = id; commit("How hidden things look"); render(); } }, name))),
      el("div", { class: "set-sub", style: "margin-top:8px" }, "A blur can sometimes be read back, so the tag is the default."))]),
    sgroup("What to hide", [
      srow("Keys, passphrases and sign-in details", el("span", { class: "faint" }, "Always"), "UEX token, telemetry passphrase, account email and your Windows user name in file paths"),
      hide("location", "Where you are", "Location, jurisdiction, places this session"),
      hide("quantum", "Quantum destinations and routes", "The countdown stays; the place doesn't"),
      hide("ship", "Your current ship"),
      hide("money", "aUEC, earnings and prices"),
      hide("handle", "Your handle and alt names"),
      hide("names", "Friends' and org members' names", "Shown as Friend 1, Member 2"),
      hide("places", "Where contracts and refinery jobs are", "Names, ores and timers stay"),
      hide("toasts", "What pop-ups say", "Friend requests and messages show only \"New friend request\" or \"New message\""),
      hide("rs", "RS scan results", "Off by default; viewers usually like seeing these"),
    ]),
    sgroup("Only on your screen", [srow("Red \"Streamer mode\" chip on the overlay", sw("dot", "Red Streamer mode chip on the overlay"), "OBS game capture doesn't record Bastion's overlay; a full display capture does")]),
  ];
}

function accountBar() {
  const a = accInfo();
  if (!a || a.recording || !a.in_game || !a.alts?.length) return null;
  const known = accList(a).find((h) => h.toLowerCase() === a.in_game.toLowerCase());
  return el("div", { class: "acc-bar", role: "status" },
    el("span", { class: "sb-dot warn", "aria-hidden": "true" }),
    el("span", { class: "grow" }, el("b", {}, `Star Citizen is logged in as ${a.in_game}`), ` but Bastion is showing ${a.showing}, so this session isn't being recorded.`),
    known
      ? el("button", { class: "small primary", onclick: () => useAccount(known) }, `Switch to ${known}`)
      : el("button", { class: "small primary", onclick: async () => {
          const s = await call("get_settings");
          s.alt_handles = [...(s.alt_handles || []), a.in_game];
          try { await call("save_settings", { settings: s }); await useAccount(a.in_game); } catch (e) { toast(String(e), "error"); }
        } }, `Add ${a.in_game} as an alt`));
}
// Settings › Setup: your alt accounts.
function altAccountsRow(s, commit) {
  const box = el("div", { class: "alt-list" });
  const input = el("input", { type: "text", placeholder: "Alt handle", "aria-label": "Add an alt RSI handle", style: "width:160px", spellcheck: "false" });
  const draw = () => setKids(box,
    (s.alt_handles || []).map((h, i) => el("span", { class: "alt-chip" }, el("span", smA("handle"), h),
      el("button", { class: "icon-x", "aria-label": `Remove ${h}`, title: `Remove ${h}. Its history stays saved and comes back if you add it again`,
        onclick: () => { s.alt_handles = s.alt_handles.filter((_, j) => j !== i); commit("Alt removed"); draw(); } }, "✕"))),
    el("span", { class: "row", style: "gap:6px" }, input, el("button", { class: "small", onclick: add }, "Add")));
  function add() {
    const h = cleanHandle(input.value);
    if (!h) return;
    const main = s.handle?.trim() || S.state?.handle || "";
    if (!main) { toast("Set your main handle first", "error"); return; }
    if ([main, ...(s.alt_handles || [])].some((x) => (x || "").toLowerCase() === h.toLowerCase())) { toast("That account is already there", "error"); return; }
    if (!s.handle?.trim()) s.handle = main;
    s.alt_handles = [...(s.alt_handles || []), h];
    input.value = "";
    commit("Alt added"); draw();
  }
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
  draw();
  return srow("Other RSI accounts (alts)", box,
    "Each account keeps its own transactions, kill feed, inventory, hangar, play time, blueprints and contracts. Switch from the bottom bar or your picture's menu");
}
const cleanHandle = (v) => (v || "").trim().replace(/^.*\/citizens\//i, "").replace(/^@/, "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60);


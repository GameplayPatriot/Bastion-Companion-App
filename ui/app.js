"use strict";

// ---------------------------------------------------------------------------
// Backend bridge: Tauri when running as the app, demo data in a plain browser
// ---------------------------------------------------------------------------
const T = window.__TAURI__;
const api = T
  ? { invoke: T.core.invoke, listen: T.event.listen }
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

function toast(msg, kind = "") {
  const t = el("div", { class: "toast " + kind }, msg);
  $("#toast").append(t);
  setTimeout(() => t.remove(), kind === "error" ? 7000 : 4000);
}

async function call(cmd, args) {
  try {
    return await api.invoke(cmd, args);
  } catch (e) {
    toast(String(e), "error");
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
const MINI = document.body.classList.contains("mini") || /mini\.html$/.test(location.pathname);

// Re-render the current page, but never while someone is typing in it.
let pendingRender = false;
function refresh(pages) {
  if (pages && !MINI && !pages.includes(S.page)) return;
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
function render() {
  if (renderQueued) return;
  renderQueued = true;
  // setTimeout rather than requestAnimationFrame: frames are paused in hidden windows.
  setTimeout(() => { renderQueued = false; renderNow(); }, 16);
}

function renderNow() {
  const fn = MINI ? miniView : PAGES[S.page] || PAGES.dashboard;
  const scroll = $("#main").scrollTop;
  $("#main").replaceChildren(fn());
  $("#main").scrollTop = scroll;
}

// Pages by section (top tabs). Settings sits on its own, in the top bar.
const NAV_LINKS = () => document.querySelectorAll(".pagenav a[data-page], .topbar [data-page]");
const SECTION_OF = {};
const SECTION_PAGES = { pilot: [], lookup: [], org: [] };
const lastInSection = {};
function readNav() {
  document.querySelectorAll(".pagenav a[data-page]").forEach((a) => {
    SECTION_OF[a.dataset.page] = a.dataset.section;
    if (!SECTION_PAGES[a.dataset.section].includes(a.dataset.page)) SECTION_PAGES[a.dataset.section].push(a.dataset.page);
  });
  SECTION_OF.ships = "pilot"; // old name for Hangar
}
function showSection(sec) {
  if (!sec || !$("#sections")) return;
  S.section = sec;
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
function applyEdition(ed) {
  const e = ed === "admin" ? "admin" : "public";
  document.documentElement.dataset.edition = e;
  try { localStorage.setItem("bastion.edition", e); } catch {}
  const b = document.querySelector('#sections [data-section="org"]');
  const pub = e !== "admin";
  if (b) { b.setAttribute("aria-disabled", String(pub)); b.title = pub ? "Social Tools is coming soon" : ""; }
  const tag = document.getElementById("admin-tag");
  if (tag) {
    tag.hidden = !canAdmin();
    tag.textContent = pub ? "Public view" : "Admin";
    tag.classList.toggle("off", pub);
    tag.title = pub ? "Public view: what everyone else sees. Click for admin mode" : "Admin mode. Click to see the public view";
  }
  if (!canAdmin()) S.update = null;
  if (pub && SECTION_OF[S.page] === "org") go("dashboard");
}
async function setAdminMode(on) {
  try { await call("set_admin_mode", { on }); } catch (e) { return toast(String(e), "error"); }
  await reloadAll();
  render();
  toast(on ? "Admin mode" : "Public view: this is what everyone else sees");
}
function adminCard() {
  if (!canAdmin()) return null;
  const on = !isPublic();
  return el("div", { class: "card grid" },
    el("h2", {}, "Admin mode"),
    el("div", { class: "sub", style: "margin:0" }, `The game says you're ${S.state?.handle || "the org admin"}, so you can switch between admin mode and the public view everyone else gets. Nobody else sees this.`),
    el("div", { class: "seg", role: "group", "aria-label": "Mode", style: "justify-self:start" },
      el("button", { class: on ? "on" : "", "aria-pressed": String(on), onclick: () => !on && setAdminMode(true) }, "Admin"),
      el("button", { class: on ? "" : "on", "aria-pressed": String(!on), onclick: () => on && setAdminMode(false) }, "Public view")),
    el("label", { class: "check" }, el("input", { type: "checkbox", checked: S.state?.admin_ask !== false,
      onchange: async (e) => { try { await call("set_admin_ask", { on: e.target.checked }); S.state.admin_ask = e.target.checked; } catch (err) { toast(String(err), "error"); } } }),
      "Ask which to use when Bastion starts"));
}
const soonToast = () => toast("Social Tools is coming soon: crew map, trade board and org ops, tied into your Discord.");

function go(page) {
  if (isPublic() && SECTION_OF[page] === "org") { soonToast(); if (!S.page || SECTION_OF[S.page] === "org") page = "dashboard"; else return; }
  S.page = page;
  const sec = SECTION_OF[page];
  if (sec) { lastInSection[sec] = page; showSection(sec); }
  NAV_LINKS().forEach((a) => {
    const on = a.dataset.page === page || (page === "ships" && a.dataset.page === "hangar");
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  $("#main").scrollTop = 0;
  render();
  updateStatusBar();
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
function channelCard() {
  const installs = S.state?.installs || [];
  const mode = S.state?.channel_mode || "auto", cur = S.state?.channel || "LIVE";
  return el("div", { class: "card grid" },
    el("h2", {}, "Star Citizen versions"),
    el("div", { class: "sub", style: "margin:0" }, installs.length
      ? `Found ${installs.map((i) => i.channel).join(", ")}. Bastion reads the one you choose; each keeps its own wallet, transactions, kills and inventory. LIVE's history is the main one.`
      : "No installs found next to the game folder above."),
    el("label", { class: "field" }, "Follow",
      el("select", { onchange: (e) => setChannelMode(e.target.value) },
        el("option", { value: "auto", selected: mode === "auto" }, `The one I'm playing (now ${cur})`),
        installs.map((i) => el("option", { value: i.channel, selected: mode === i.channel }, `Always ${i.channel}`)))),
    installs.length ? el("div", { class: "chan-list" }, installs.map((i) => el("div", { class: "chan-row" },
      el("span", { class: "sb-chan " + i.channel.toLowerCase() }, i.channel),
      el("span", { class: "mono faint grow", style: "font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap", title: i.dir }, i.dir),
      i.channel === cur ? el("span", { class: "badge green" }, "Following") : i.playing ? el("span", { class: "badge" }, "Running") : null))) : null,
    el("div", { class: "sub", style: "margin:0" }, "Blueprints you receive only count on LIVE. \"Enable telemetry in the game\" sets it up for every install."));
}

function updateStatusBar() {
  if (!$("#statusbar")) return;
  setKids($("#sb-game"), gameVersionChip());
  const s = S.state?.snapshot || {};
  setKids($("#sb-ship"), s.vehicle || s.locomotion || "On foot");
  setKids($("#sb-zone"),
    s.armistice === true ? el("span", { class: "pos" }, "Armistice") : s.armistice === false ? el("span", { class: "neg" }, "Weapons free") : null,
    s.location?.length ? el("span", {}, (s.armistice != null ? " · " : "") + s.location[s.location.length - 1]) : null);
  const now = Date.now() / 1000;
  const jobs = (S.refJobs || []).map((j) => ({ j, left: j.started_at + j.minutes * 60 - now })).sort((a, b) => a.left - b.left);
  const ready = jobs.filter((x) => x.left <= 0).length, next = jobs.find((x) => x.left > 0);
  setKids($("#sb-refinery"), jobs.length
    ? el("a", { onclick: () => go("refinery"), title: "Open the Refinery page" },
        ready ? el("span", { class: "pos" }, `Refinery: ${ready} ready`) : null,
        next ? el("span", { class: "warn" }, `${ready ? " · " : "Refinery: "}${fmtDur(next.left / 60)} left`) : null)
    : null);
  setKids($("#sb-pilot"), [S.state?.handle, S.state?.org_name].filter(Boolean).join(" · "));
}

// ---------------------------------------------------------------------------
// Ctrl K search: pages, commodities, refining, ships and items in one place
// ---------------------------------------------------------------------------
const PAL = { open: false, items: [], sel: 0, seq: 0, timer: null };
const PAGE_WORDS = { kills: "kill feed deaths combat", transactions: "money wallet auec", hangar: "ships fleet", inventory: "items stash",
  market: "market commodity prices trade buy sell", database: "items armor weapons ships", refinery: "refine ore yield", blueprints: "crafting craft fabricator dismantle recipes", cargo: "scu grid boxes containers hauling", settings: "options setup theme colours colors look terminal teal industrial mfd start-up startup splash loading screen ptu live eptu version channel", crew: "members map location social org", trade: "board buy sell listings social", ops: "events operations sign up social", socialsettings: "discord social settings roles" };

function openPalette(text = "") {
  const back = $("#palette");
  if (!back) return;
  PAL.open = true;
  PAL.returnFocus = document.activeElement;
  back.hidden = false;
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
    .filter((a) => !(isPublic() && a.dataset.section === "org"))
    .filter((a) => !q || has(a.textContent + " " + (PAGE_WORDS[a.dataset.page] || "")))
    .slice(0, q ? 4 : 12)
    .map((a) => ({ group: "Go to", label: a.textContent.trim(), hint: { pilot: "Pilot", lookup: "Lookup", org: "Social Tools" }[a.dataset.section] || "",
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
  S.db.mode = /armor|clothing|helmet|undersuit/i.test(it.kind || "") ? "armor" : "items";
  S.db.active = id;
  go("database");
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

function killItem(k) {
  const who = (name, npc) => el("b", { class: npc ? "npc" : "" }, npc ? "NPC" : name);
  const bs = isBackspace(k);
  const label = k.kind === "kill" ? "Kill" : isDeath(k) ? "Death" : bs ? "Backspace" : "";
  const badgeCls = k.kind === "kill" ? "green" : bs ? "amber" : "red";
  const detail = [k.weapon, k.damage_type, k.zone].filter(Boolean).join(" · ") ||
    (k.source === "telemetry" ? (k.guessed ? "Guessed from your health. The game doesn't say how you died" : "From telemetry") : "");
  const canToggle = k.source === "telemetry" && (isDeath(k) || bs);
  return el("div", { class: "feed-item " + (bs ? "backspace" : k.kind) },
    el("div", { class: "time" }, when(k.at)),
    el("div", { class: "who" },
      bs ? el("div", {}, el("b", {}, k.victim), el("span", { class: "faint" }, " backspaced"))
         : el("div", {}, who(k.killer, k.killer_npc), el("span", { class: "arrow" }, "▸"), who(k.victim, k.victim_npc)),
      el("div", { class: "detail" }, detail)),
    el("div", { class: "row", style: "gap:6px;flex-wrap:nowrap" },
      canToggle ? el("button", { class: "small ghost", title: "Correct this", onclick: async () => {
        const r = await call("set_kill_kind", { id: k.id, kind: bs ? "death" : "backspace" });
        Object.assign(k, r); render();
      } }, bs ? "Was a death" : "Was a backspace") : null,
      label ? el("span", { class: "badge " + badgeCls }, label + (k.guessed ? "?" : "")) : el("span")));
}

function txRow(t, editable) {
  return el("tr", {},
    el("td", { class: "muted", style: "white-space:nowrap" }, when(t.at)),
    el("td", { class: "num " + cls(t.delta) }, signed(t.delta)),
    el("td", { class: "num" }, fmt(t.balance)),
    el("td", {}, t.location || el("span", { class: "faint" }, "Unknown")),
    editable ? el("td", { class: "muted" }, t.vehicle || "") : null,
    editable
      ? el("td", { style: "width:26%" }, el("input", {
          class: "inline", value: t.note, placeholder: "Add a note…",
          onchange: async (e) => { await call("annotate_transaction", { id: t.id, note: e.target.value }); t.note = e.target.value; },
        }))
      : el("td", { class: "muted" }, t.note));
}

const locParts = (r) => {
  const parts = [r.space_station_name || r.city_name || r.outpost_name, r.moon_name || r.planet_name || r.orbit_name, r.star_system_name]
    .filter((x, i, a) => x && a.indexOf(x) === i && x !== r.terminal_name);
  return el("div", {}, el("div", {}, r.terminal_name || "Unknown terminal"), el("div", { class: "faint", style: "font-size:12px" }, parts.join(" · ")));
};

async function uexCached(resource, params) {
  const key = resource + JSON.stringify(params || {});
  if (!S.uex[key]) S.uex[key] = call("uex", { resource, params: params || null }).catch((e) => { delete S.uex[key]; throw e; });
  return S.uex[key];
}

function loading(node) {
  setKids(node, el("div", { class: "empty" }, "Loading…"));
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------
const PAGES = {};

PAGES.dashboard = () => {
  const s = S.state.snapshot || {};
  const tel = S.state.statuses?.telemetry;
  const net = S.state.session_net;
  const se = S.state.session || {};
  const now = Date.now(), dayAgo = now - 86400e3;
  const recentKills = S.kills.filter((k) => new Date(k.at) > dayAgo);
  const k = recentKills.filter((x) => x.kind === "kill").length;
  const d = recentKills.filter((x) => isDeath(x) || (kdIncludesBackspace() && isBackspace(x))).length;
  const bsCount = recentKills.filter(isBackspace).length;
  const started = se.started_at ? new Date(se.started_at).getTime() : null;
  const hours = started ? (now - started) / 3600e3 : null;

  const banner = !S.state.schema_ready
    ? el("div", { class: "banner warn" }, "Telemetry isn't set up yet, so location and aUEC won't show.",
        el("button", { class: "small", onclick: () => go("settings") }, "Set it up"))
    : tel && tel.state !== "connected"
      ? el("div", { class: "banner" }, tel.detail)
      : null;

  // ---- Now column ----
  const loc = s.location || [];
  const place = loc.length ? loc[loc.length - 1] : null;
  const where = el("div", { class: "now-sec" },
    el("div", { class: "now-h" }, "Now", (S.state?.channel || "LIVE") !== "LIVE" ? el("span", { class: "sb-chan " + S.state.channel.toLowerCase(), style: "margin-left:8px;vertical-align:1px" }, S.state.channel) : null),
    place ? el("div", { class: "now-place" }, place) : el("div", { class: "now-place faint" }, "Waiting for a location…"),
    loc.length > 1 ? el("div", { class: "faint" }, loc.slice(0, -1).join(" › ")) : null,
    el("div", { class: "badges" },
      s.armistice === true ? el("span", { class: "badge green" }, "Armistice") : null,
      s.armistice === false ? el("span", { class: "badge red" }, "Weapons free") : null,
      s.qt_destination ? el("span", { class: "badge blue" }, "QT → " + s.qt_destination) : null,
      s.jurisdiction ? el("span", { class: "badge" }, s.jurisdiction) : null),
    s.location_source === "gamelog"
      ? el("div", { class: "faint", style: "font-size:11px;margin-top:8px" }, `From Game.log${s.location_at ? ", " + hhmm(s.location_at) : ""}. Updates when you arrive somewhere or open your inventory.`)
      : null);

  // Balance through the session, from your transactions.
  const spark = (() => {
    if (!started || s.uec_balance == null || net == null) return null;
    const pts = [[started, s.uec_balance - net], ...S.txs.filter((t) => new Date(t.at).getTime() >= started && t.balance != null).map((t) => [new Date(t.at).getTime(), t.balance]), [now, s.uec_balance]];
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
  const wallet = el("div", { class: "now-sec" },
    el("div", { class: "now-h" }, "Wallet"),
    el("div", { class: "big" }, fmt(s.uec_balance), el("span", { class: "unit" }, "aUEC")),
    el("div", { class: "sub " + cls(net) }, net == null ? "This session: —" : `${signed(net)} this session`),
    spark);

  const ship = el("div", { class: "now-sec" },
    el("div", { class: "now-h" }, "Ship"),
    el("div", { class: "now-ship" }, s.vehicle || el("span", { class: "faint" }, s.locomotion || "On foot")),
    s.vehicle ? el("div", { class: "faint", id: "dash-ship-sub" }, s.vehicle_manufacturer || "") : null);

  const pct = (o) => (o && o.max ? Math.round((o.current / o.max) * 100) : null);
  const v = s.vitals, env = s.environment;
  const bar = (label, p, color) => p == null ? null : el("div", { class: "vbar" },
    el("div", { class: "row", style: "justify-content:space-between" }, el("span", { class: "faint" }, label), el("span", { class: "mono" + (p < 25 ? " neg" : "") }, p + "%")),
    el("div", { class: "vbar-track" }, el("i", { style: `width:${Math.max(0, Math.min(100, p))}%;background:${p < 25 ? "var(--red)" : color}` })));
  const num = (x, dd = 0) => (typeof x === "number" ? x.toFixed(dd) : null);
  const extras = [num(v?.bodyTemperature?.current, 1) && `Body ${num(v.bodyTemperature.current, 1)} °C`, num(v?.heartRate) && `Heart ${num(v.heartRate)} bpm`,
    env?.breathableAtmosphere === true ? "Air: breathable" : env?.breathableAtmosphere === false ? "Air: not breathable" : null,
    num(env?.externalTemperature) && `Outside ${num(env.externalTemperature)} °C`].filter(Boolean);
  const vitals = v || env ? el("div", { class: "now-sec" },
    el("div", { class: "now-h" }, "Vitals"),
    bar("Health", pct(v?.health), "var(--green)"), bar("Oxygen", pct(v?.oxygen), "var(--blue)"),
    bar("Hunger", pct(v?.hunger), "var(--amber)"), bar("Thirst", pct(v?.thirst), "var(--blue)"),
    extras.length ? el("div", { class: "faint", style: "font-size:12px;display:flex;flex-wrap:wrap;gap:4px 12px" }, extras.map((x) => el("span", {}, x))) : null) : null;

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

  return el("div", {},
    updateBanner(), banner,
    el("div", { class: "dash" },
      el("aside", { class: "dash-now" }, where, wallet, ship, vitals),
      el("div", { class: "dash-main" },
        el("div", { class: "row", style: "justify-content:space-between;align-items:baseline" },
          el("h1", { style: "margin:0" }, s.player_name || S.state.handle ? `Welcome back, ${s.player_name || S.state.handle}` : "Dashboard"),
          S.state.org_name ? el("span", { class: "faint" }, S.state.org_name) : null),
        quick,
        el("div", { class: "grid", style: "grid-template-columns:1fr 1fr" },
          el("div", { class: "card" },
            el("h2", {}, "Combat · last 24h"),
            el("div", { class: "row", style: "gap:26px;align-items:flex-end" }, stat("Kills", k, "pos"), stat("Deaths", d, "neg"), stat("K/D", d ? (k / d).toFixed(2) : k ? "∞" : "—"), chart),
            bsCount ? el("div", { class: "sub", style: "margin-top:6px;font-size:12px" }, `${bsCount} backspace${bsCount === 1 ? "" : "s"}${kdIncludesBackspace() ? " (counted as deaths)" : " (not counted)"}`) : null),
          el("div", { class: "card" },
            el("h2", {}, "This session"),
            el("div", { class: "row", style: "gap:26px" },
              stat("Played", dur(hours)), stat("Places", se.places ? se.places.length : "—"),
              stat("Earned / hr", perHour == null ? "—" : (perHour >= 0 ? "+" : "−") + short(Math.abs(perHour)), perHour == null ? "" : cls(perHour))),
            se.places && se.places.length ? el("div", { class: "sub", style: "margin-top:6px;font-size:12px", title: se.places.join(", ") }, se.places.slice(-4).join(" · ")) : null),
          el("div", { class: "card flush" },
            el("h2", {}, "Recent transactions"),
            S.txs.length
              ? el("div", { class: "dash-tx" }, S.txs.slice(-8).reverse().map((t) => {
                  const placeName = (t.location || "").split("›").pop().trim();
                  return el("div", { class: "dash-tx-row", title: [t.location, t.note].filter(Boolean).join(" · ") },
                    el("span", { class: "mono faint" }, when(t.at)),
                    el("span", { class: "ell" }, t.note || placeName || el("span", { class: "faint" }, "Unknown place"),
                      t.note && placeName ? el("small", { class: "faint" }, " · " + placeName) : null),
                    el("span", { class: "mono " + cls(t.delta) }, signed(t.delta)));
                }), el("button", { class: "small ghost", style: "margin:8px 18px 14px", onclick: () => go("transactions") }, "All transactions →"))
              : el("div", { class: "empty" }, "Balance changes will show up here.")),
          el("div", { class: "card flush" },
            el("h2", {}, "Kill feed"),
            S.kills.length
              ? el("div", { class: "feed" }, S.kills.slice().sort(byNewest).slice(0, 8).map(killItem))
              : el("div", { class: "empty" }, "No kills or deaths yet."))),
        gearCard(S.state.gear))));
};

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
// Small copy first; the full picture if the small one isn't available.
function thumbPicture(url, px) {
  const s = smallPic(url, px);
  return s === url ? picture(url) : picture(s).then((d) => d || picture(url));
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
      set ? el("span", { class: "badge " + (set.good ? "green" : "") }, set.text) : null,
      el("span", { class: "faint", style: "font-size:12px" }, "Click a piece to see it · double-click a name to rename it")),
    el("div", { class: "gear-doll" },
      el("div", { class: "gear-col" }, GEAR_LEFT.map((k) => tile(k, "left"))),
      el("div", { class: "gear-center" }, photo, caption),
      el("div", { class: "gear-col" }, GEAR_RIGHT.map((k) => tile(k, "right")))),
    GEAR_BOTTOM.some((k) => bySlot[k])
      ? el("div", { class: "gear-bottom" }, GEAR_BOTTOM.filter((k) => bySlot[k]).map((k) => tile(k, "bottom")))
      : null,
    anyPic ? el("div", { class: "faint", style: "font-size:11.5px;text-align:right;margin-top:8px" }, "Pictures: Star Citizen Wiki (api.star-citizen.wiki)") : null);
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
      el("div", { class: "faint", style: "font-size:11px;margin-top:3px" },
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
    el("div", { class: "stat" }, el("span", { class: "label" }, label), el("span", { class: "value " + cls, style: "font-size:20px" }, value));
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

PAGES.transactions = () => {
  const r = S.ui.txRange;
  const TXS = histData("txs"), mine = histView() === (S.state?.channel || "LIVE");
  const since = r === "session" ? new Date(S.launchedAt) : r === "day" ? new Date(Date.now() - 86400e3) : r === "week" ? new Date(Date.now() - 7 * 86400e3) : new Date(0);
  const list = TXS.filter((t) => new Date(t.at) >= since);
  const income = list.filter((t) => t.delta > 0).reduce((a, t) => a + t.delta, 0);
  const spend = list.filter((t) => t.delta < 0).reduce((a, t) => a + t.delta, 0);

  const exportCsv = () => {
    const rows = [["time", "change", "balance", "location", "ship", "note"], ...list.map((t) => [t.at, t.delta, t.balance, t.location, t.vehicle || "", t.note])];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: "transactions.csv" });
    a.click();
  };

  return el("div", {},
    histNote(),
    head("Transactions", "Every change in your aUEC balance, with where you were",
      histSwitch(),
      seg([["session", "This session"], ["day", "24h"], ["week", "7 days"], ["all", "All"]], r, (v) => { S.ui.txRange = v; render(); }),
      el("button", { onclick: exportCsv, disabled: !list.length }, "Export CSV"),
      mine ? el("button", { class: "ghost", onclick: async () => { if (confirm(`Delete all ${S.state?.channel || "LIVE"} transaction history?`)) { await call("clear_transactions"); S.txs = []; render(); } } }, "Clear") : null),
    el("div", { class: "grid g4", style: "margin-bottom:16px" },
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Income"), el("span", { class: "value pos" }, "+" + fmt(income))),
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Spending"), el("span", { class: "value neg" }, "−" + fmt(-spend))),
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Net"), el("span", { class: "value " + cls(income + spend) }, signed(income + spend))),
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Transactions"), el("span", { class: "value" }, list.length))),
    el("div", { class: "card flush" },
      list.length
        ? el("div", { class: "table-wrap", style: "max-height:none" },
            el("table", {},
              el("thead", {}, el("tr", {}, el("th", {}, "Time"), el("th", { class: "num" }, "Change"), el("th", { class: "num" }, "Balance"), el("th", {}, "Location"), el("th", {}, "Ship"), el("th", {}, "Note"))),
              el("tbody", {}, list.slice().reverse().map((t) => txRow(t, mine)))))
        : el("div", { class: "empty" }, "No transactions in this range. The game doesn't report what you bought, so add notes to keep track.")));
};

PAGES.kills = () => {
  const f = S.ui.killFilter;
  const KILLS = histData("kills"), mine = histView() === (S.state?.channel || "LIVE");
  const list = KILLS.filter((k) =>
    f === "kills" ? k.kind === "kill" :
    f === "deaths" ? isDeath(k) || isBackspace(k) :
    f === "players" ? (k.kind === "kill" || isDeath(k)) && !k.killer_npc && !k.victim_npc && k.killer !== "Unknown" :
    true);
  const kills = KILLS.filter((k) => k.kind === "kill");
  const deaths = KILLS.filter(isDeath);
  const backspaces = KILLS.filter(isBackspace);
  const withBs = kdIncludesBackspace();
  const denom = deaths.length + (withBs ? backspaces.length : 0);
  const weapons = {};
  kills.forEach((k) => k.weapon && (weapons[k.weapon] = (weapons[k.weapon] || 0) + 1));
  const top = Object.entries(weapons).sort((a, b) => b[1] - a[1])[0];

  return el("div", {},
    histNote(),
    head("Kill Feed", "Kills, deaths and backspaces",
      histSwitch(),
      seg([["all", "All"], ["kills", "My kills"], ["deaths", "My deaths"], ["players", "Players only"]], f, (v) => { S.ui.killFilter = v; render(); }),
      mine ? el("button", { class: "ghost", onclick: async () => { if (confirm(`Delete ${S.state?.channel || "LIVE"} kill history?`)) { await call("clear_kills"); S.kills = []; render(); } } }, "Clear") : null),
    el("div", { class: "grid g4", style: "margin-bottom:16px" },
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Kills"), el("span", { class: "value pos" }, kills.length)),
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Deaths"), el("span", { class: "value neg" }, deaths.length)),
      el("div", { class: "card stat" }, el("span", { class: "label" }, "Backspaces"), el("span", { class: "value warn" }, backspaces.length)),
      el("div", { class: "card stat" },
        el("span", { class: "label" }, "K/D"),
        el("span", { class: "value" }, denom ? (kills.length / denom).toFixed(2) : kills.length ? "∞" : "—"),
        el("label", { class: "check", style: "font-size:12px;color:var(--muted)" },
          el("input", { type: "checkbox", checked: withBs, onchange: (e) => { store.set("pi.kdBackspace", e.target.checked); render(); } }), "Count backspaces"))),
    el("div", { class: "banner warn" },
      "This game build doesn't write kills or deaths to Game.log, so names and weapons aren't available. Deaths still come from telemetry. The app guesses a backspace when you were at full health and not downed. Use \"Was a death\" / \"Was a backspace\" to fix a wrong guess."),
    top ? el("div", { class: "sub", style: "margin:-6px 0 12px" }, `Top weapon: ${top[0]} (${top[1]})`) : null,
    el("div", { class: "card flush" },
      list.length ? el("div", { class: "feed" }, list.slice().sort(byNewest).map(killItem)) : el("div", { class: "empty" }, "Nothing here yet.")));
};

PAGES.inventory = () => {
  const wrap = el("div", {}, S.inv ? inventoryView(S.inv) : head("Inventory", "Loading…"));
  call("get_inventory").then((inv) => { S.inv = inv; setKids(wrap, inventoryView(inv)); });
  return wrap;
};

function inventoryView(inv) {
  const q = (S.ui.invSearch || "").trim().toLowerCase();
  const rank = (i) => (i.kind === "lost" ? 0 : i.home ? 1 : i.kind === "location" ? 2 : 3);
  const invs = inv.inventories.slice().sort((a, b) =>
    rank(a) - rank(b) || (a.kind === "lost" ? String(b.updated_at).localeCompare(String(a.updated_at)) : a.title.localeCompare(b.title)));

  const search = el("input", { class: "grow search-big", placeholder: "Search your stuff, e.g. \"Kiba\" or \"rifle\"", value: S.ui.invSearch || "" });
  search.addEventListener("input", () => {
    S.ui.invSearch = search.value;
    const pos = search.selectionStart;
    $("#main").replaceChildren(inventoryView(S.inv));
    const s2 = $(".search-big"); s2.focus(); s2.setSelectionRange(pos, pos);
  });

  const patch = inv.pending_version ? el("div", { class: "banner warn" },
    el("div", { class: "grow" },
      el("b", {}, `New game version ${inv.pending_version}. `),
      `Your stashes were recorded on ${inv.game_version || "an older version"}. Big patches sometimes wipe inventories. Did yours reset?`),
    el("button", { class: "small", onclick: async () => { await call("resolve_patch", { clear: false }); go("inventory"); } }, "Keep my stashes"),
    el("button", { class: "small primary", onclick: async () => { if (confirm("Clear every stash and the history?")) { await call("resolve_patch", { clear: true }); go("inventory"); } } }, "It was wiped: clear")) : null;

  // Search results across every stash and what you're wearing.
  let results = null;
  if (q) {
    const hits = [];
    invs.forEach((i) => i.items.forEach((it) => {
      if ((it.name + " " + (it.manufacturer || "") + " " + (it.class || "")).toLowerCase().includes(q)) hits.push({ it, where: i.title, sub: i.subtitle, home: i.home });
    }));
    (S.state.gear || []).forEach((g) => g.items.forEach((it) => {
      if ((it.name + " " + it.class).toLowerCase().includes(q)) hits.push({ it, where: "Wearing", sub: g.slot });
    }));
    results = el("div", { class: "card flush", style: "margin-bottom:16px" },
      el("h2", {}, `${hits.length} result${hits.length === 1 ? "" : "s"}`),
      hits.length ? el("table", {}, el("tbody", {}, hits.map((h) => el("tr", {},
        el("td", {}, el("b", {}, h.it.name), h.it.manufacturer ? el("div", { class: "faint", style: "font-size:12px" }, h.it.manufacturer) : null),
        el("td", { class: "num" }, "× " + h.it.count),
        el("td", {}, h.home ? "★ " : "", el("b", {}, h.where), el("div", { class: "faint", style: "font-size:12px" }, h.sub)))))) 
        : el("div", { class: "empty" }, "Not found. It may be somewhere the app hasn't seen you put it yet."));
  }

  const card = (i) => {
    const name = el("input", { placeholder: "Add item…", class: "grow", list: "inv-suggest" });
    const qty = el("input", { type: "number", min: "1", value: "1", style: "width:64px" });
    const add = async () => {
      if (!name.value.trim()) return;
      await call("inventory_manual", { key: i.key, name: name.value.trim(), delta: +qty.value || 1 });
      go("inventory");
    };
    name.addEventListener("keydown", (e) => e.key === "Enter" && add());
    const untracked = i.game_count != null && i.game_count > i.tracked ? i.game_count - i.tracked : 0;
    const lost = i.kind === "lost";
    return el("div", { class: "card stash" + (i.home ? " home" : "") + (lost ? " lost" : "") },
      el("div", { class: "row", style: "align-items:flex-start;margin-bottom:8px" },
        el("div", { class: "grow" },
          el("div", { class: "stash-title" }, i.title),
          el("div", { class: "faint", style: "font-size:12px" }, lost ? [i.subtitle, i.subtitle ? " · " : "", when(i.updated_at)] : i.subtitle)),
        lost ? el("button", { class: "small", title: "You got your stuff back, or gave up on it",
          onclick: async () => { await call("dismiss_lost", { key: i.key }); go("inventory"); } }, "Dismiss")
        : i.kind === "location" ? el("button", {
          class: "star" + (i.home ? " on" : ""), title: i.home ? "Your home location" : "Set as home location",
          onclick: async () => { await call("set_home", { key: i.home ? null : i.key }); go("inventory"); },
        }, i.home ? "★" : "☆") : el("span", { class: "badge" }, "Worn")),
      i.items.length ? el("div", { class: "stash-items" }, i.items.map((it) => el("div", { class: "stash-item" },
        el("div", { class: "grow", style: "min-width:0" },
          el("div", { class: it.source === "guess" ? "guess-name" : "" }, it.name,
            it.bought ? el("span", { class: "badge blue tiny", title: "Added from a purchase here. It may have gone straight into your hands; moving or equipping it confirms it." }, "bought here") : null),
          it.manufacturer ? el("div", { class: "faint", style: "font-size:11.5px" }, it.manufacturer) : it.manual ? el("div", { class: "faint", style: "font-size:11.5px" }, "Added by you") : null),
        el("span", { class: "count" }, "× " + it.count),
        el("button", { class: "small ghost x", title: "Remove one", onclick: async () => {
          if (it.manual) await call("inventory_manual", { key: i.key, name: it.name, delta: -1 });
          else await call("inventory_remove", { key: i.key, class: it.class });
          go("inventory");
        } }, "−"))))
        : el("div", { class: "faint", style: "padding:6px 0" }, "Nothing tracked here yet."),
      lost ? el("div", { class: "sub", style: "font-size:12px;margin-top:8px" }, "These were in your backpack/armor when you died. Recover them from your body, then click Dismiss.") : null,
      untracked ? el("div", { class: "sub", style: "font-size:12px;margin-top:8px" },
        `The game says ${i.game_count} items are here. ${untracked} of them haven't been seen by the app yet. Add them below, or they'll show up when you move them.`) : null,
      i.kind === "location" ? el("div", { class: "row", style: "margin-top:10px;flex-wrap:nowrap" }, name, qty, el("button", { class: "small", onclick: add }, "Add")) : null);
  };

  const suggestions = el("datalist", { id: "inv-suggest" },
    [...new Set(invs.flatMap((i) => i.items.map((it) => it.name)))].map((n) => el("option", { value: n })));

  const historyCard = el("div", { class: "card flush" },
    el("h2", {}, "Recent moves"),
    inv.history.length ? el("table", {}, el("tbody", {}, inv.history.slice(0, 40).map((h) => el("tr", {},
      el("td", { class: "muted", style: "white-space:nowrap" }, when(h.at)),
      el("td", {}, el("span", { class: "badge " + ({ stored: "blue", moved: "", equipped: "green", added: "blue", removed: "red", bought: "blue", sold: "amber", lost: "red" }[h.kind] || "") }, h.kind)),
      el("td", {}, el("b", {}, h.name), h.count > 1 && h.kind !== "lost" ? ` × ${h.count}` : ""),
      el("td", { class: "muted" }, [h.from, h.to].filter(Boolean).join(" → ") || (h.kind === "equipped" ? "" : ""))))))
      : el("div", { class: "empty" }, "Moves you make in-game will show up here."));

  return el("div", {},
    head("Inventory", `What you've stored where${inv.game_version ? " · game " + inv.game_version : ""}`),
    patch,
    el("div", { class: "row", style: "margin-bottom:16px" }, search),
    suggestions,
    results,
    !q && !invs.length ? el("div", { class: "card empty", style: "margin-bottom:16px" },
      "No stashes yet. Store, move or equip something in-game and it shows up here. The game only logs moves, so things already in storage appear once you've touched them, or add them by hand.") : null,
    !q ? el("div", { class: "stash-grid" }, invs.map(card)) : null,
    el("div", { style: "height:16px" }),
    historyCard);
}

let marketShowing = 0;
PAGES.market = () => {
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
            el("div", { style: "font-size:20px;font-weight:600" }, x.name),
            el("div", { class: "sub" }, tab === "commodities" ? "Prices per SCU · data from UEX Corp" : "Prices per unit · data from UEX Corp"),
            img ? el("div", { class: "faint", style: "font-size:11px;margin-top:4px" }, "Picture: Star Citizen Wiki") : null)),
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
      const pick = S.marketPick != null ? all.find((x) => x.id === S.marketPick) : null;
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
    head("Commodities", "Where to buy and sell each commodity, from UEX Corp community data",
      el("button", { onclick: () => { S.db.mode = "items"; S.db.active = "browse"; go("database"); } }, "Items, weapons & armor → Database")),
    el("div", { class: "grid", style: "grid-template-columns: 320px 1fr; align-items:start" },
      el("div", { class: "card flush" },
        el("div", { class: "row", style: "padding:12px" }, tab === "items" ? catSelect : null),
        el("div", { class: "row", style: "padding:0 12px 12px" }, search),
        listBox),
      detail));
};

PAGES.hangar = () => el("div", {}, head("Hangar", "Ships you own"), fleetView());
PAGES.ships = PAGES.hangar; // old name

function fleetView() {
  const name = el("input", { placeholder: "Ship name, e.g. Drake Cutlass Black", class: "grow", list: "vehicle-names" });
  const own = el("select", {}, ["pledge", "in-game", "loaner", "other"].map((o) => el("option", { value: o }, o[0].toUpperCase() + o.slice(1))));
  const note = el("input", { placeholder: "Note (LTI, paint, loadout…)", style: "width:240px" });
  const dl = el("datalist", { id: "vehicle-names" });
  uexCached("vehicles").then((v) => {
    S.vehicles = v || [];
    setKids(dl, ...S.vehicles.map((x) => el("option", { value: x.name_full || x.name })));
  }).catch(() => {});

  const add = async (shipName, ownership, noteText) => {
    if (!shipName.trim()) return;
    const v = (S.vehicles || []).find((x) => (x.name_full || x.name) === shipName);
    const ship = await call("add_ship", { ship: {
      id: "", added_at: "", name: shipName.trim(), manufacturer: v?.company_name || "",
      uex_id: v?.id ?? null, ownership, note: noteText,
    } });
    S.fleet.owned.push(ship);
    toast(`Added ${ship.name} to your hangar`, "good");
    render();
  };

  const owned = S.fleet.owned || [];
  const ownedNames = new Set(owned.map((o) => o.name));
  const seen = (S.fleet.seen || []).filter((s) => !ownedNames.has(s.name)).sort((a, b) => b.last_seen.localeCompare(a.last_seen));

  return el("div", { class: "grid" },
    el("div", { class: "card" },
      el("h2", {}, "Add a ship"),
      el("div", { class: "row" }, name, own, note, dl,
        el("button", { class: "primary", onclick: () => add(name.value, own.value, note.value) }, "Add")),
      el("div", { class: "sub", style: "margin-top:8px" }, "RSI doesn't offer an API for your hangar, so pledge ships are added by hand. Ships you fly show up below.")),
    seen.length ? el("div", { class: "card" },
      el("h2", {}, "Recently flown, not in your hangar"),
      el("div", { class: "row" }, seen.slice(0, 12).map((s) =>
        el("button", { class: "small", onclick: () => add(s.name, "in-game", "") }, "+ " + s.name)))) : null,
    el("div", { class: "card flush" },
      el("h2", {}, `Your ships · ${owned.length}`),
      owned.length
        ? el("table", {},
            el("thead", {}, el("tr", {}, el("th", {}), el("th", {}, "Ship"), el("th", {}, "Manufacturer"), el("th", {}, "Type"), el("th", {}, "Note"), el("th", {}))),
            el("tbody", {}, owned.map((o) => el("tr", {},
              el("td", { style: "width:80px" }, o.image ? picEl(smallPic(o.image, 160), o.name, "ship-thumb") : el("div", { class: "ship-thumb" })),
              el("td", {}, el("b", {}, o.name)),
              el("td", { class: "muted" }, o.manufacturer),
              el("td", {}, el("span", { class: "badge " + (o.ownership === "pledge" ? "blue" : "") }, o.ownership)),
              el("td", { class: "muted" }, o.note),
              el("td", { class: "num" },
                el("button", { class: "small ghost", onclick: () => openShipInDatabase(o.name) }, "Details"),
                el("button", { class: "small ghost", onclick: async () => { await call("remove_ship", { id: o.id }); S.fleet.owned = owned.filter((x) => x.id !== o.id); render(); } }, "Remove"))))))
        : el("div", { class: "empty" }, "No ships yet.")));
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
  S.db.mode = "ships";
  const id = "s" + v.id;
  if (!S.db.tabs.some((t) => t.id === id)) S.db.tabs.push({ id, kind: "ship", ship: v, name: v.name_full || v.name });
  S.db.active = id;
  go("database");
}

// One ship's tab: picture, Wikelo, where to buy and rent.
function shipDetail(v) {
  const detail = el("div", {}, el("div", { class: "card empty" }, "Loading…"));
  (async () => {
    const imgP = pictureFor(call("ship_image", { name: v.name || v.name_full })
      .then((u) => u || (v.name_full && v.name_full !== v.name ? call("ship_image", { name: v.name_full }) : "")));
    const [buy, rent, img] = await Promise.all([
      uexCached("vehicles_purchases_prices", { id_vehicle: String(v.id) }).catch(() => []),
      uexCached("vehicles_rentals_prices", { id_vehicle: String(v.id) }).catch(() => []),
      within(8000, imgP),
      loadWikelo(),
    ]);
    const buyRows = (buy || []).filter((r) => r.price_buy > 0).sort((a, b) => a.price_buy - b.price_buy);
    const rentRows = (rent || []).filter((r) => (r.price_rent || r.price_buy) > 0).sort((a, b) => (a.price_rent || a.price_buy) - (b.price_rent || b.price_buy));
    const owned = (S.fleet.owned || []).some((o) => normName(o.name) === normName(v.name_full || v.name));
    const wik = wikeloFor(v);
    const facts = [v.scu ? [fmt(v.scu), "Cargo (SCU)"] : null, v.crew ? [v.crew, "Crew"] : null, v.pad_type ? [v.pad_type, "Landing pad"] : null].filter(Boolean);
    setKids(detail, el("div", { class: "grid" },
      el("div", { class: "card" },
        el("div", { class: "row", style: "align-items:flex-start;gap:18px;flex-wrap:wrap" },
          img ? el("div", { class: "ship-hero" }, el("img", { src: img, alt: v.name_full || v.name, draggable: "false" })) : null,
          el("div", { class: "grow", style: "min-width:240px" },
            el("div", { class: "label" }, "Ships" + (v.company_name ? " › " + v.company_name : "")),
            el("div", { class: "db-title" }, v.name_full || v.name),
            el("div", { class: "row", style: "margin-top:8px;gap:6px" },
              wik.length ? el("span", { class: "badge amber" }, "Wikelo reward") : null,
              owned ? el("span", { class: "badge green" }, "In your hangar") : null),
            facts.length ? el("div", { class: "db-stats" }, facts.map(([v2, lbl]) => el("div", { class: "db-stat" }, el("div", { class: "v" }, v2), el("div", { class: "label" }, lbl)))) : null)),
        img ? el("div", { class: "faint", style: "font-size:11px;margin-top:8px" }, "Picture: Star Citizen Wiki") : null),
      wik.length ? el("div", { class: "card flush" },
        el("h2", {}, "Earn it from Wikelo"),
        el("table", {},
          el("thead", {}, el("tr", {}, el("th", {}, "Contract"), el("th", {}, "Reward"), el("th", {}))),
          el("tbody", {}, wik.map((r) => el("tr", {}, el("td", {}, el("b", {}, r.contract)), el("td", {}, r.reward), el("td", { class: "muted" }, r.needs || ""))))),
        el("div", { class: "sub", style: "padding:10px 16px 14px;margin:0;font-size:12px" },
          "Turn in the contract's items at a Wikelo Emporium. ", S.wikelo.note || "", " List: ", S.wikelo.source || "Star Citizen Wiki", ".")) : null,
      el("div", { class: "db-cols" },
        el("div", { class: "card flush" },
          el("h2", {}, "Buy with aUEC (cheapest first)"),
          buyRows.length
            ? el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Location"), el("th", { class: "num" }, "Price"))),
                el("tbody", {}, buyRows.map((r) => el("tr", {}, el("td", {}, locParts(r)), el("td", { class: "num" }, fmt(r.price_buy) + " aUEC")))))
            : el("div", { class: "empty" }, wik.length ? "Not reported for sale in-game. Wikelo is the way to earn it." : "Not reported for sale in-game.")),
        el("div", { class: "card flush" },
          el("h2", {}, "Rent"),
          rentRows.length
            ? el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Location"), el("th", { class: "num" }, "Price"))),
                el("tbody", {}, rentRows.map((r) => el("tr", {}, el("td", {}, locParts(r)), el("td", { class: "num" }, fmt(r.price_rent || r.price_buy) + " aUEC")))))
            : el("div", { class: "empty" }, "No rentals reported.")))));
  })().catch((e) => setKids(detail, el("div", { class: "card empty" }, String(e))));
  return detail;
}

// ---------------------------------------------------------------------------
// Database: browse items by category; each item opens in its own tab with its
// picture, stats and details (Star Citizen Wiki) and prices (UEX Corp).
// ---------------------------------------------------------------------------
S.db = { mode: "items", open: {}, cat: { items: null, armor: null }, catLabel: {}, tabs: [], active: "browse", query: "", shipFilter: "all" };
const isArmorCat = (c) => /armou?r|undersuit/i.test(`${c.section} ${c.name}`);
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
    queueThumb(async () => {
      const r = await itemInfo(uuid);
      const d = r && r.image ? await thumbPicture(r.image, 160) : null;
      if (d && box.isConnected) setKids(box, el("img", { src: d, alt: "", draggable: "false", decoding: "async" }));
    });
  }
}, { rootMargin: "200px" });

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
const shipThumbSeen = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    shipThumbSeen.unobserve(e.target);
    const box = e.target, name = box.dataset.ship;
    queueShipThumb(async () => {
      if (!box.isConnected) return;
      const url = await call("ship_image", { name }).catch(() => "");
      const d = url ? await thumbPicture(url, 320) : null;
      if (d && box.isConnected) setKids(box, el("img", { src: d, alt: "", draggable: "false" }));
    });
  }
}, { rootMargin: "150px" });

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

PAGES.database = () => {
  const D = S.db;
  const tabsBar = el("div", { class: "db-tabs", role: "tablist" });
  const body = el("div");

  const openItem = (it) => {
    if (!D.tabs.some((t) => t.id === it.id)) D.tabs.push(it);
    D.active = it.id;
    show();
  };
  const closeTab = (id) => {
    D.tabs = D.tabs.filter((t) => t.id !== id);
    if (D.active === id) D.active = "browse";
    show();
  };
  const drawTabs = () => setKids(tabsBar,
    el("button", { class: "db-tab" + (D.active === "browse" ? " on" : ""), role: "tab", onclick: () => { D.active = "browse"; show(); } }, "☰  Browse"),
    D.tabs.map((t) => el("div", { class: "db-tab" + (D.active === t.id ? " on" : "") },
      el("button", { class: "db-tab-open", role: "tab", title: t.name, onclick: () => { D.active = t.id; show(); } }, t.name),
      el("button", { class: "db-tab-x", "aria-label": "Close " + t.name, onclick: () => closeTab(t.id) }, "×"))));
  const show = () => {
    drawTabs();
    const t = D.tabs.find((x) => x.id === D.active);
    setKids(body, t ? (t.kind === "ship" ? shipDetail(t.ship) : itemView(t)) : D.mode === "ships" ? shipBrowse() : browseView());
  };

  // ---- Browse: categories on the left, the category's items on the right ----
  const browseView = () => {
    const tree = el("div", { class: "card db-tree" }, el("div", { class: "empty" }, "Loading…"));
    const listHead = el("div", { class: "db-list-head" });
    const list = el("div", { class: "db-list" }, el("div", { class: "empty" }, "Pick a category."));
    const search = el("input", { placeholder: "Search this category…", value: D.query, class: "grow" });
    let items = [];

    const drawList = () => {
      const q = search.value.trim().toLowerCase();
      D.query = search.value;
      const groups = groupEditions(items).filter((g) => !q || `${g.base} ${g.maker} ${g.editions.map((e) => e.label).join(" ")}`.toLowerCase().includes(q));
      if (!groups.length) return setKids(list, el("div", { class: "empty" }, items.length ? "Nothing matches your search." : "No items in this category."));
      setKids(list, groups.map((g) => {
        const id = "g" + D.cat[mode] + ":" + g.maker + "|" + g.base;
        const thumb = el("div", { class: "db-thumb" }, el("span", { class: "db-thumb-ph" }));
        if (g.thumbUuid) { thumb.dataset.uuid = g.thumbUuid; thumbSeen.observe(thumb); }
        const isOpen = D.tabs.some((t) => t.id === id);
        const n = g.editions.length;
        return el("button", { class: "db-row" + (isOpen ? " open" : ""), onclick: () => openItem({ id, kind: "item", group: g, sel: 0, name: g.base, cat: D.catLabel[mode] }) },
          thumb,
          el("span", { class: "grow", style: "min-width:0" },
            el("span", { class: "db-name" }, g.base),
            el("span", { class: "db-maker" }, g.maker)),
          n > 1 ? el("span", { class: "badge", title: g.editions.map((e) => e.label).join(", ") }, `${n} editions`) : null,
          isOpen ? el("span", { class: "faint", style: "font-size:12px" }, "Open") : null,
          el("span", { class: "faint" }, "›"));
      }));
    };
    search.addEventListener("input", drawList);

    const mode = D.mode;
    const pickCat = async (c) => {
      D.cat[mode] = c.id; D.catLabel[mode] = `${c.section} › ${c.name}`;
      tree.querySelectorAll(".db-cat").forEach((b) => b.classList.toggle("on", b.dataset.id === String(c.id)));
      setKids(listHead, el("div", { class: "label" }, c.section), el("div", { class: "db-cat-title" }, c.name));
      loading(list);
      try {
        items = ((await uexCached("items", { id_category: String(c.id) })) || []).slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        if (D.cat[mode] === c.id) drawList();
      } catch (e) { setKids(list, el("div", { class: "empty" }, String(e))); }
    };

    uexCached("categories").then((all) => {
      const cats = (all || []).filter((c) => c.type === "item" && (mode === "armor") === isArmorCat(c));
      const sections = [...new Set(cats.map((c) => c.section))].sort();
      if (sections.length && !sections.some((x) => D.open[x])) D.open[sections[0]] = true;
      const draw = () => setKids(tree, sections.map((sec) => [
        el("button", { class: "db-sec", onclick: () => { D.open[sec] = !D.open[sec]; draw(); } }, (D.open[sec] ? "▾ " : "▸ ") + sec),
        D.open[sec] ? cats.filter((c) => c.section === sec).sort((a, b) => a.name.localeCompare(b.name)).map((c) =>
          el("button", { class: "db-cat" + (D.cat[mode] === c.id ? " on" : ""), "data-id": String(c.id), onclick: () => { D.query = ""; search.value = ""; pickCat(c); } }, c.name)) : null,
      ]));
      draw();
      const cur = cats.find((c) => c.id === D.cat[mode]);
      if (cur) pickCat(cur);
      else if (!cats.length) setKids(tree, el("div", { class: "empty" }, "No categories."));
    }).catch((e) => setKids(tree, el("div", { class: "empty" }, String(e))));

    return el("div", { class: "db-browse" },
      tree,
      el("div", { class: "card flush db-items" },
        el("div", { class: "row", style: "padding:14px 16px;border-bottom:1px solid var(--line)" }, el("div", { class: "grow" }, listHead), search),
        list,
        el("div", { class: "faint", style: "font-size:11.5px;padding:8px 16px;border-top:1px solid var(--line)" },
          "Pictures and stats: Star Citizen Wiki · Prices: UEX Corp · Click an item to open it in its own tab")));
  };

  // ---- Ships: makers on the left, ships on the right ----
  const shipBrowse = () => {
    const tree = el("div", { class: "card db-tree" }, el("div", { class: "empty" }, "Loading…"));
    const listHead = el("div", { class: "db-list-head" });
    const list = el("div", { class: "db-list" }, el("div", { class: "empty" }, "Loading ships…"));
    const search = el("input", { placeholder: "Search ships…", value: D.shipQuery || "", class: "grow" });
    let all = [];
    const filters = [["all", "All ships"], ["wikelo", "Wikelo rewards"], ["hangar", "In your hangar"]];
    const inHangar = (v) => (S.fleet.owned || []).some((o) => normName(o.name) === normName(v.name_full || v.name));

    const drawList = () => {
      D.shipQuery = search.value;
      const q = search.value.trim().toLowerCase();
      const f = D.shipFilter;
      const shown = all.filter((v) =>
        (f === "all" || (f === "wikelo" && wikeloFor(v).length) || (f === "hangar" && inHangar(v)) || (f.startsWith("m:") && (v.company_name || "Other") === f.slice(2))) &&
        (!q || `${v.name_full || v.name} ${v.company_name || ""}`.toLowerCase().includes(q)));
      const label = f.startsWith("m:") ? f.slice(2) : (filters.find((x) => x[0] === f) || filters[0])[1];
      setKids(listHead, el("div", { class: "label" }, "Ships"), el("div", { class: "db-cat-title" }, `${label} · ${shown.length}`));
      if (!shown.length) return setKids(list, el("div", { class: "empty" }, "No ships match."));
      setKids(list, shown.map((v) => {
        const id = "s" + v.id;
        const thumb = el("div", { class: "db-thumb wide" }, el("span", { class: "db-thumb-ph" }));
        thumb.dataset.ship = v.name || v.name_full;
        shipThumbSeen.observe(thumb);
        const isOpen = D.tabs.some((t) => t.id === id);
        return el("button", { class: "db-row" + (isOpen ? " open" : ""), onclick: () => openItem({ id, kind: "ship", ship: v, name: v.name_full || v.name }) },
          thumb,
          el("span", { class: "grow", style: "min-width:0" },
            el("span", { class: "db-name" }, v.name_full || v.name),
            el("span", { class: "db-maker" }, v.company_name || "")),
          wikeloFor(v).length ? el("span", { class: "badge amber" }, "Wikelo") : null,
          inHangar(v) ? el("span", { class: "badge green" }, "Hangar") : null,
          el("span", { class: "faint" }, "›"));
      }));
    };
    search.addEventListener("input", drawList);

    Promise.all([uexCached("vehicles"), loadWikelo()]).then(([v]) => {
      all = (v || []).slice().sort((a, b) => (a.name_full || a.name).localeCompare(b.name_full || b.name, undefined, { numeric: true }));
      S.vehicles = all;
      const makers = [...new Set(all.map((x) => x.company_name || "Other"))].sort();
      const pick = (f) => { D.shipFilter = f; drawTree(); drawList(); };
      const drawTree = () => setKids(tree,
        filters.map(([k, lbl]) => el("button", { class: "db-cat top" + (D.shipFilter === k ? " on" : ""), onclick: () => pick(k) }, lbl)),
        el("div", { class: "db-sec", style: "cursor:default" }, "Manufacturers"),
        makers.map((m) => el("button", { class: "db-cat" + (D.shipFilter === "m:" + m ? " on" : ""), onclick: () => pick("m:" + m) }, m)));
      drawTree();
      drawList();
    }).catch((e) => setKids(list, el("div", { class: "empty" }, String(e))));

    return el("div", { class: "db-browse" },
      tree,
      el("div", { class: "card flush db-items" },
        el("div", { class: "row", style: "padding:14px 16px;border-bottom:1px solid var(--line)" }, el("div", { class: "grow" }, listHead), search),
        list,
        el("div", { class: "faint", style: "font-size:11.5px;padding:8px 16px;border-top:1px solid var(--line)" },
          "Pictures: Star Citizen Wiki · Prices: UEX Corp · Wikelo list: Star Citizen Wiki · Click a ship to open it in its own tab")));
  };

  // ---- One item's tab ----
  const itemView = (t) => {
    if (!t.group) t.group = { base: t.item.name, maker: t.item.company_name || "", editions: [{ x: t.item, label: "Standard" }] };
    const eds = t.group.editions;
    const ed = eds[Math.min(t.sel || 0, eds.length - 1)];
    const x = ed.x;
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

    itemInfo(x.uuid).then(async (r) => {
      const inf = r && r.info && typeof r.info === "object" ? r.info : null;
      if (r && r.image) picture(r.image).then((d) => { if (d) setKids(pic, el("img", { src: d, alt: x.name, draggable: "false" })); });
      if (!inf) {
        if (x.uuid) setKids(info, el("div", { class: "empty" }, "The Star Citizen Wiki has no details for this item yet."));
        return;
      }
      setKids(desc, inf.desc || "");
      setKids(stats, (inf.stats || []).map((s) => el("div", { class: "db-stat" + (s.hi ? " hi" : "") }, el("div", { class: "v" }, s.value), el("div", { class: "label" }, s.label))));
      setKids(info,
        (inf.chips || []).map((g) => el("div", {}, el("h2", {}, g.title), el("div", { class: "db-chips" }, g.items.map((c) => el("span", { class: "db-chip" }, c))))),
        (inf.details || []).length ? el("div", {}, el("h2", {}, "Details"),
          el("div", { class: "db-details" }, inf.details.map((d) => [el("span", { class: "muted" }, d.k), el("span", {}, d.v)]))) : null,
        el("div", { class: "faint", style: "font-size:11.5px" }, "Stats and picture: Star Citizen Wiki" + (inf.version ? " · " + inf.version : "")));
    });
    uexCached("items_prices", { id_item: String(x.id) }).then((rows) => {
      setKids(prices, dbPriceTable("Where to buy (cheapest first)", rows, "price_buy", true), dbPriceTable("Where to sell (best first)", rows, "price_sell", false));
    }).catch((e) => setKids(prices, el("div", { class: "card empty" }, String(e))));

    return el("div", { class: "grid" },
      el("div", { class: "card db-head" },
        el("div", { class: "row", style: "align-items:flex-start;gap:18px;flex-wrap:wrap" },
          pic,
          el("div", { class: "grow", style: "min-width:240px" },
            el("div", { class: "label" }, t.cat || ""),
            el("div", { class: "db-title" }, t.group.base),
            el("div", { class: "sub", style: "margin:0" }, [x.company_name || "", eds.length > 1 ? ed.label + " edition" : ""].filter(Boolean).join(" · ")),
            edToggle,
            desc),
          el("button", { onclick: () => { D.active = "browse"; show(); } }, "Back to list")),
        stats),
      el("div", { class: "db-cols" }, info, prices));
  };

  show();
  return el("div", {},
    head("Database", "Ships, items and armor: pictures, stats and where to buy or sell",
      seg([["ships", "Ships"], ["items", "Items"], ["armor", "Armor"]], D.mode, (v) => { D.mode = v; D.active = "browse"; render(); })),
    tabsBar,
    body);
};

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
    model = refineryModel(methods, refObservations(S.refQuotes, audits, bonusAt, bonusByName), terminalName());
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
      el("div", { class: "faint", style: "font-size:11.5px;margin-top:6px" }, "Extra SCU from each refinery's bonus for your materials. Click one to use it."));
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
        el("span", { class: "faint", style: "font-size:12px" }, "Sorted by SCU out")),
      el("div", { style: "overflow-x:auto" }, el("table", { class: "ref-table" },
        el("thead", {}, el("tr", {}, el("th", {}, "Method"), el("th", {}, "Time"), el("th", { class: "num" }, "Fee"), el("th", { class: "num" }, "Yield"), el("th", { class: "num" }, "SCU out"), el("th", {}))),
        el("tbody", {}, quotes.map((q) => el("tr", { class: "ref-row" + (q.fit.key === R.sel ? " on" : ""), onclick: () => { R.sel = q.fit.key; drawResults(); } },
          el("td", {}, el("b", {}, q.fit.name),
            el("div", { class: "faint", style: "font-size:12px" }, `${TIER_NAME[q.fit.tr.y]} yield · ${TIER_NAME[q.fit.tr.c]} cost · ${q.fit.tr.speed}`)),
          el("td", {}, fmtDur(q.minutes)),
          el("td", { class: "num" }, q.cost == null ? "—" : fmt(q.cost) + " aUEC"),
          el("td", { class: "num" }, (q.y * 100).toFixed(1) + "%", el("div", { class: "ref-src " + q.src }, SRC_LABEL[q.src])),
          el("td", { class: "num", style: "font-size:15px;font-weight:700" }, fmtScu(q.out)),
          el("td", {}, el("div", { class: "row", style: "gap:6px;flex-wrap:wrap" },
            q.out === best ? el("span", { class: "badge green" }, "Most SCU") : null,
            fast != null && q.minutes === fast ? el("span", { class: "badge blue" }, "Fastest") : null,
            bal && q === bal ? el("span", { class: "badge amber" }, "Best per hour") : null))))))),
      el("div", { class: "faint", style: "font-size:11.5px;padding:8px 16px 12px" },
        `Yield: every commodity keeps 45% (High), 38.25% (Moderate) or 31.5% (Low yield methods), times this station's bonus for it. ` +
        (Object.entries(model.C).filter(([, c]) => c.f !== 1).length
          ? `Your quotes show these keep a different share: ${Object.entries(model.C).filter(([, c]) => c.f !== 1).map(([m, c]) => `${(S.refQuotes.find((q) => matKey(q.material) === m) || {}).material || m} ${(c.f * 100).toFixed(0)}% of that`).join(", ")}. `
          : "") +
        (model.salvageF != null ? `Other salvage without quotes uses ${(model.salvageF * 100).toFixed(0)}% of that. ` : "") +
        `Time and fee: from your ${S.refQuotes.length} saved quote${S.refQuotes.length === 1 ? "" : "s"}, ${model.timeLocal ? "at this refinery" : "at other refineries (workload changes both)"}.`));

    const q = quotes.find((x) => x.fit.key === R.sel) || quotes[0];
    const ready = q.minutes != null ? new Date(Date.now() + q.minutes * 60e3) : null;
    const stat = (v, l, cls) => el("div", { class: "db-stat" + (cls ? " " + cls : "") }, el("div", { class: "v" }, v), el("div", { class: "label" }, l));
    setKids(selBox,
      el("div", { class: "row", style: "align-items:flex-start;flex-wrap:wrap" },
        el("div", { class: "grow" }, el("div", { class: "label" }, "Selected"), el("div", { class: "db-title", style: "font-size:22px" }, q.fit.name), el("div", { class: "sub", style: "margin:0" }, "at " + terminalName())),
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
      el("div", { class: "faint", style: "font-size:12px;margin-top:10px" },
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
          el("td", {}, el("b", {}, qq.method), el("div", { class: "faint", style: "font-size:12px" }, [qq.material, qq.terminal || "", qq.bonus != null && qq.bonus !== "" ? (qq.bonus > 0 ? "+" : "") + qq.bonus + "%" : "", qq.note || ""].filter(Boolean).join(" · "))),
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
    try { const j = await call("add_refinery_job", { job }); S.refJobs.unshift(j); drawJobs(); toast("Tracking it. Bastion will tell you when it's ready.", "good"); }
    catch (e) { toast(String(e), "error"); }
  };
  const drawJobs = () => { const c = refineryJobsCard(drawJobs); setKids(jobsBox, c); jobsBox.style.display = c ? "" : "none"; };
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
      el("div", { class: "faint", style: "font-size:12px" }, "Enter each material and amount (in SCU) as the refinery terminal lists them. Inert material isn't refined, so leave it out."));
  };

  Promise.all([uexCached("refineries_methods"), uexCached("refineries_yields"), uexCached("refineries_audits").catch(() => []),
    uexCached("refineries_capacities").catch(() => []), call("refinery_quotes").catch(() => [])]).then(([m, y, a, c, q]) => {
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
    head("Refinery", "Compare every refining method: time, fee and the SCU you get back"),
    el("div", { class: "banner warn ref-disclaimer", role: "note" },
      el("span", { class: "ref-mark", "aria-hidden": "true" }, "!"),
      el("span", {}, el("b", {}, "All figures here are rough estimates. "),
        "Yield, time and cost are worked out from standard method yields, UEX's station bonuses and your saved quotes, and can be off, especially at a refinery you haven't quoted or when its workload changes. ",
        "Always check the refinery terminal before you confirm: its numbers are the ones that count.")),
    el("div", { class: "ref-grid" },
      el("div", { class: "grid", style: "min-width:0;align-content:start" }, left, bestBox),
      el("div", { class: "grid", style: "min-width:0" }, jobsBox, methodsBox, selBox, quotesBox)));
};

// Tracked refinery jobs, with time left. Shown on the Refinery page.
function refineryJobsCard(redraw) {
  const jobs = S.refJobs || [];
  if (!jobs.length) return null;
  const now = Date.now() / 1000;
  return el("div", { class: "card flush" },
    el("h2", {}, "Your refinery jobs", el("span", { class: "faint", style: "font-size:12px;font-weight:400;margin-left:8px" }, "times are estimates unless you entered the terminal's")),
    el("table", {}, el("tbody", {}, jobs.map((j) => {
      const end = j.started_at + j.minutes * 60, left = end - now, done = left <= 0;
      const pct = Math.min(100, Math.max(0, 100 * (now - j.started_at) / Math.max(60, j.minutes * 60)));
      return el("tr", {},
        el("td", {}, el("b", {}, j.method), el("div", { class: "faint", style: "font-size:12px" }, `${j.terminal} · ${fmtScu(j.out_scu)} SCU`)),
        el("td", { style: "width:40%" },
          el("div", { class: "upd-track" }, el("div", { class: "upd-fill", style: `width:${pct}%;background:${done ? "var(--green)" : "var(--blue)"}` })),
          el("div", { class: "faint", style: "font-size:12px;margin-top:4px" }, done ? "Ready to collect" : `${fmtDur(left / 60)} left · ready ${new Date(end * 1000).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}`)),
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
  if (S.page === "refinery") refresh(["refinery"]);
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
const socAvatar = (name, size = 32) => el("span", { class: "soc-av", style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;background:${socColor(name)}`, "aria-hidden": "true" }, String(name || "?")[0].toUpperCase());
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
  return { name: s.player_name || S.state.handle || "GameplayPatriot", discord: "gameplaypatriot", role: "Leadership", title: "Founder", status: s.location ? "game" : "app",
    loc: s.location && s.location.length ? s.location : ["Stanton", "microTech", "Port Tressler"], ship: s.vehicle || "Drake Cutlass Black", activity: "", seen: new Date().toISOString(), joined: "2025-05-20", me: true };
}
const socAll = () => [socMe(), ...SOC().members];
const socWho = (n) => (n === "@me" ? socMe().name : n);
const socIsMe = (n) => n === "@me" || n === socMe().name;
const socPlace = (m) => (m.loc ? m.loc[m.loc.length - 1] : null);
const socDiscord = (what) => toast(`${what} (opens in Discord when Social Tools goes live)`);
const socTabs = (opts, cur, set, label) => el("div", { class: "soc-tabs", role: "tablist", "aria-label": label },
  opts.map(([v, t]) => el("button", { class: "soc-tab" + (v === cur ? " on" : ""), role: "tab", "aria-selected": String(v === cur), onclick: () => { set(v); render(); } }, t)));

// ---------- Crew ----------
const SOC_PLANETS = { Hurston: [50, 14], Crusader: [86, 50], ArcCorp: [50, 86], microTech: [14, 50] };
PAGES.crew = () => {
  const so = SOC(), all = socAll(), q = so.crewQ.toLowerCase();
  const order = { game: 0, app: 1, off: 2 };
  const shown = all.filter((m) => (so.crewFilter === "game" ? m.status === "game" : so.crewFilter === "officers" ? m.role === "Leadership" || m.role === "Officer" : true))
    .filter((m) => !q || (m.name + " " + (socPlace(m) || "") + " " + (m.ship || "")).toLowerCase().includes(q))
    .sort((a, b) => (b.me ? 1 : 0) - (a.me ? 1 : 0) || order[a.status] - order[b.status] || a.name.localeCompare(b.name));
  const sel = all.find((m) => m.name === so.sel) || all[0];
  const visible = (m) => m.status === "game" && m.loc && (!m.me || so.settings.share !== "No one");
  const inGame = all.filter((m) => m.status === "game").length;

  const row = (m) => el("button", { class: "soc-row" + (m.name === sel.name ? " sel" : ""), onclick: () => { so.sel = m.name; render(); } },
    el("span", { class: "soc-avwrap" }, socAvatar(m.name), el("i", { class: "soc-dot", style: `background:${SOC_STATUS[m.status][1]}`, title: SOC_STATUS[m.status][0] })),
    el("span", { class: "soc-rowt" }, el("b", {}, m.name, m.me ? el("span", { class: "faint", style: "font-weight:400" }, " (you)") : null),
      el("small", { class: "faint" }, m.status === "game" ? (m.loc ? socPlace(m) : "Location hidden") + (m.ship && m.loc ? " · " + m.ship : "") : m.status === "app" ? "Not in game" : "Last seen " + ago(m.seen))));

  // Map: Stanton's planets in a ring and Pyro in its own box; members stack beside their planet.
  const groups = {};
  for (const m of all.filter(visible)) {
    const sys = m.loc[0], planet = m.loc[1] || "";
    const key = sys === "Pyro" ? "Pyro" : Object.keys(SOC_PLANETS).find((p) => planet.toLowerCase().startsWith(p.toLowerCase())) || "Stanton";
    (groups[key] ||= []).push(m);
  }
  const at = { ...SOC_PLANETS, Pyro: [86, 13], Stanton: [50, 50] };
  const map = el("div", { class: "soc-map", role: "img", "aria-label": "Map of where crew members are" },
    el("div", { class: "soc-ring" }),
    el("div", { class: "soc-sun" }), el("div", { class: "soc-plabel", style: "left:50%;top:56%" }, "STANTON"),
    el("div", { class: "soc-pyro" }),
    Object.entries(SOC_PLANETS).map(([n, [x, y]]) => [el("div", { class: "soc-planet", style: `left:${x}%;top:${y}%` }), el("div", { class: "soc-plabel", style: `left:${x}%;top:calc(${y}% - 32px)` }, n.toUpperCase())]),
    el("div", { class: "soc-planet pyro", style: "left:86%;top:13%" }), el("div", { class: "soc-plabel", style: "left:86%;top:calc(13% - 32px)" }, "PYRO"),
    Object.entries(groups).map(([k, ms]) => {
      const [x, y] = at[k], left = x > 60;
      return el("div", { class: "soc-pins" + (left ? " left" : ""), style: `${left ? "right" : "left"}:calc(${left ? 100 - x : x}% + 16px);top:calc(${y}% - 14px)` },
        ms.map((m) => el("button", { class: "soc-pin" + (m.name === sel.name ? " sel" : ""), onclick: () => { so.sel = m.name; render(); }, title: `${m.name} · ${socPlace(m)}` },
          socAvatar(m.name, 24), el("span", {}, socPlace(m)))));
    }),
    el("div", { class: "soc-mapnote faint" }, "Not to scale · only members sharing their location are shown"));

  const card = (h, ...kids) => el("div", { class: "card soc-card" }, el("div", { class: "soc-h" }, h), ...kids);
  const detail = el("aside", { class: "soc-side" },
    el("div", { class: "row", style: "gap:12px" }, socAvatar(sel.name, 52),
      el("div", {}, el("div", { class: "soc-name" }, sel.name), el("div", { style: `color:${SOC_STATUS[sel.status][1]};font-size:13px` }, "● " + SOC_STATUS[sel.status][0] + (sel.activity && sel.status === "game" ? " · " + sel.activity : "")))),
    card("Where", sel.status !== "game" ? el("div", { class: "faint" }, sel.status === "app" ? "Not in game right now" : "Last seen " + ago(sel.seen))
      : sel.loc && (!sel.me || so.settings.share !== "No one") ? [el("div", { class: "soc-big" }, socPlace(sel)), el("div", { class: "faint" }, sel.loc.slice(0, -1).join(" › ")), el("div", { class: "faint", style: "font-size:12px;margin-top:4px" }, "Updated " + ago(sel.seen))]
      : el("div", { class: "faint" }, sel.me ? "You aren't sharing your location." : "Not sharing their location")),
    sel.ship && sel.status === "game" && (!sel.me || so.settings.shareShip) ? card("Flying", el("div", { class: "soc-big" }, sel.ship)) : null,
    card("From Discord", el("div", {}, sel.discord), el("div", { class: "faint", style: "font-size:12px" }, [sel.role, sel.title, "joined " + new Date(sel.joined).toLocaleDateString([], { month: "short", year: "numeric" })].filter(Boolean).join(" · "))),
    sel.me ? null : el("div", { class: "soc-btns" },
      el("button", { class: "primary", onclick: () => socDiscord(`Message ${sel.name}`) }, "Message on Discord"),
      el("button", { onclick: () => { navigator.clipboard?.writeText(sel.name).catch(() => {}); toast(`Copied ${sel.name}. Use /invite ${sel.name} in game.`, "good"); } }, "Copy handle")),
    el("div", { class: "faint", style: "font-size:12px;line-height:1.45" }, "Members only see what each person chooses to share: location from Game.log or telemetry, and their current ship."));

  return el("div", {}, previewBanner(),
    el("div", { class: "soc-grid crew" },
      el("aside", { class: "soc-list" },
        el("div", { class: "row", style: "justify-content:space-between" }, el("div", { class: "soc-h", style: "margin:0" }, `${S.state.org_name || "Patriot Industries"} · ${all.length}`), el("span", { class: "faint", style: "font-size:12px" }, `${inGame} in game`)),
        el("input", { placeholder: "Search members, places, ships", value: so.crewQ, "aria-label": "Search members", oninput: (e) => { so.crewQ = e.target.value; const p = e.target.selectionStart; render(); setTimeout(() => { const i = document.querySelector(".soc-list input"); if (i) { i.focus(); i.setSelectionRange(p, p); } }, 30); } }),
        socTabs([["all", "All"], ["game", "In game"], ["officers", "Officers"]], so.crewFilter, (v) => (so.crewFilter = v), "Filter members"),
        el("div", { class: "soc-rows" }, shown.length ? shown.map(row) : el("div", { class: "empty" }, "No one matches."))),
      el("section", { class: "soc-center" },
        el("div", { class: "row", style: "justify-content:space-between;flex-wrap:wrap;gap:8px" }, el("h1", { style: "margin:0" }, "Crew map"),
          el("div", { class: "row", style: "gap:8px" }, el("span", { class: "faint", style: "font-size:13px" }, "Share my location with"),
            socTabs([["Org", "Org"], ["Officers", "Officers"], ["No one", "No one"]], so.settings.share, (v) => (so.settings.share = v), "Share my location with"))),
        map),
      detail));
};

// ---------- Trade Board ----------
const SOC_KINDS = ["Commodity", "Weapon", "Armor", "Ship component", "Service", "Misc"];
PAGES.trade = () => {
  const so = SOC(), q = so.tradeQ.toLowerCase();
  const all = so.listings;
  const shown = all.filter((l) => so.tradeTab === "all" ? true : so.tradeTab === "mine" ? socIsMe(l.by) : l.type === (so.tradeTab === "wts" ? "WTS" : "WTB"))
    .filter((l) => !so.tradeKind || l.kind === so.tradeKind)
    .filter((l) => !q || (l.item + " " + l.loc + " " + socWho(l.by) + " " + l.note).toLowerCase().includes(q))
    .sort((a, b) => new Date(b.at) - new Date(a.at));
  const vs = (l) => {
    if (!l.uex || !l.price) return null;
    const d = ((l.price - l.uex) / l.uex) * 100, good = l.type === "WTS" ? d < 0 : d > 0;
    return el("span", { class: good ? "pos" : "neg", style: "font-size:11px;margin-left:6px" }, `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(0)}% vs UEX`);
  };
  const price = (l) => !l.price ? "Negotiable" : fmt(l.price) + (l.unit === "SCU" ? " /SCU" : "");
  const sel = all.find((l) => l.id === so.tradeSel);
  const rows = shown.map((l) => el("tr", { class: l.id === so.tradeSel ? "sel" : "", style: "cursor:pointer", onclick: () => { so.tradeSel = so.tradeSel === l.id ? null : l.id; render(); } },
    el("td", {}, el("span", { class: "badge " + (l.type === "WTS" ? "green" : "blue") }, l.type)),
    el("td", {}, el("b", {}, l.item), el("div", { class: "faint", style: "font-size:12px" }, [l.kind, l.qty > 1 || l.unit ? `${fmt(l.qty)}${l.unit ? " " + l.unit : ""}` : ""].filter(Boolean).join(" · "))),
    el("td", { class: "num", style: "white-space:nowrap" }, el("span", { class: "mono" }, price(l)), vs(l)),
    el("td", { class: "muted" }, l.loc),
    el("td", {}, el("span", { class: "row", style: "gap:8px;flex-wrap:nowrap" }, socAvatar(socWho(l.by), 22), socWho(l.by))),
    el("td", { class: "faint", style: "white-space:nowrap;font-size:12px;text-align:right" }, ago(l.at), l.discord ? el("div", { style: "color:var(--blue)" }, so.settings.chTrade) : null)));

  // New listing form, with a price check against UEX for commodities.
  const f = so.form ||= { type: "WTS", item: "", kind: "Commodity", qty: "", price: "", loc: socPlace(socMe()) || "", note: "", discord: true };
  const check = el("div", { class: "card soc-check" }, el("span", { class: "faint" }, "Type a commodity to compare your price with UEX."));
  const runCheck = async () => {
    const name = f.item.trim().toLowerCase(), p = Number(String(f.price).replace(/[^\d.]/g, ""));
    if (!name) return setKids(check, el("span", { class: "faint" }, "Type a commodity to compare your price with UEX."));
    const known = all.find((l) => l.item.toLowerCase() === name && l.uex);
    let avg = known ? known.uex : null;
    if (!avg) try { const cs = (await uexCached("commodities")) || []; const c = cs.find((x) => String(x.name).toLowerCase() === name); if (c) avg = Number(f.type === "WTS" ? c.price_sell : c.price_buy) || null; } catch {}
    if (!avg) return setKids(check, el("b", {}, "UEX check"), el("div", { class: "faint" }, "No UEX price for this item."));
    const d = p ? ((p - avg) / avg) * 100 : null;
    setKids(check, el("b", {}, "UEX check"), el("div", { class: "faint" }, `Average ${f.type === "WTS" ? "sell" : "buy"}: ${fmt(Math.round(avg))} aUEC`),
      d == null ? null : el("div", { class: Math.abs(d) < 3 ? "" : (f.type === "WTS") === (d < 0) ? "pos" : "warn" }, `Your price is ${Math.abs(d).toFixed(0)}% ${d < 0 ? "below" : "above"} average`));
  };
  const inp = (key, label, attrs = {}) => el("label", { class: "field" }, label, el("input", { value: f[key], ...attrs, oninput: (e) => { f[key] = e.target.value; if (key === "item" || key === "price") runCheck(); } }));
  const form = el("aside", { class: "soc-side soc-form" },
    el("div", { class: "row", style: "justify-content:space-between" }, el("b", { style: "font-size:17px" }, "New listing"), el("span", { class: "faint", style: "font-size:12px" }, "Visible to the org")),
    socTabs([["WTS", "Selling"], ["WTB", "Buying"]], f.type, (v) => (f.type = v), "Listing type"),
    inp("item", "Item or commodity", { placeholder: "e.g. Laranite" }),
    el("label", { class: "field" }, "Kind", el("select", { onchange: (e) => (f.kind = e.target.value) }, SOC_KINDS.map((k) => el("option", { value: k, selected: k === f.kind }, k)))),
    el("div", { class: "soc-two" }, inp("qty", "Quantity", { placeholder: "32", inputmode: "numeric" }), inp("price", "Price each (aUEC)", { placeholder: "3120", inputmode: "numeric" })),
    check,
    inp("loc", "Where"),
    inp("note", "Note", { placeholder: "Pickup only, can deliver for a fee…" }),
    el("label", { class: "check" }, el("input", { type: "checkbox", checked: f.discord, onchange: (e) => (f.discord = e.target.checked) }), `Also post to ${so.settings.chTrade} on Discord`),
    el("button", { class: "primary", onclick: () => {
      if (!f.item.trim()) return toast("Add an item or commodity first.", "error");
      const known = all.find((l) => l.item.toLowerCase() === f.item.trim().toLowerCase() && l.uex);
      all.push({ id: Math.random().toString(36).slice(2), type: f.type, item: f.item.trim(), kind: f.kind, qty: Number(String(f.qty).replace(/[^\d]/g, "")) || 1, unit: f.kind === "Commodity" ? "SCU" : "", price: Number(String(f.price).replace(/[^\d]/g, "")) || 0,
        loc: f.loc.trim() || "Anywhere", by: "@me", at: new Date().toISOString(), discord: f.discord, note: f.note.trim(), uex: known ? known.uex : null });
      toast(f.discord ? `Listing posted, and shared to ${so.settings.chTrade} (preview)` : "Listing posted (preview)", "good");
      so.form = null; so.tradeTab = "all"; render();
    } }, "Post listing"),
    el("div", { class: "faint", style: "font-size:12px" }, "Buyers message you on Discord. Listings close after 48 hours or when you mark them sold; payment happens in game."));
  setTimeout(runCheck, 0);

  const detail = sel ? el("div", { class: "card soc-detail" },
    el("div", { class: "row", style: "justify-content:space-between;align-items:flex-start;gap:12px" },
      el("div", {}, el("span", { class: "badge " + (sel.type === "WTS" ? "green" : "blue") }, sel.type === "WTS" ? "Selling" : "Buying"), el("div", { class: "soc-big", style: "margin-top:6px" }, sel.item),
        el("div", { class: "faint" }, [`${fmt(sel.qty)}${sel.unit ? " " + sel.unit : ""}`, price(sel) + (sel.price ? " aUEC" : ""), sel.loc, "posted " + ago(sel.at) + " by " + socWho(sel.by)].join(" · ")),
        sel.note ? el("div", { style: "margin-top:6px" }, sel.note) : null),
      el("div", { class: "row", style: "gap:8px;flex-wrap:nowrap" },
        socIsMe(sel.by)
          ? [el("button", { onclick: () => { so.listings = all.filter((x) => x.id !== sel.id); so.tradeSel = null; toast("Marked as sold", "good"); render(); } }, "Mark sold"),
             el("button", { class: "ghost", onclick: () => { so.listings = all.filter((x) => x.id !== sel.id); so.tradeSel = null; render(); } }, "Remove")]
          : el("button", { class: "primary", onclick: () => socDiscord(`Message ${socWho(sel.by)} about ${sel.item}`) }, "Message on Discord")))) : null;

  return el("div", {}, previewBanner(),
    el("div", { class: "soc-grid trade" },
      el("section", { class: "soc-center" },
        el("div", { class: "row", style: "justify-content:space-between;flex-wrap:wrap;gap:8px" },
          el("div", {}, el("h1", { style: "margin:0" }, "Trade Board"), el("div", { class: "faint" }, "Buy and sell with your org")),
          socTabs([["all", `All · ${all.length}`], ["wts", "Selling"], ["wtb", "Buying"], ["mine", `Mine · ${all.filter((l) => socIsMe(l.by)).length}`]], so.tradeTab, (v) => (so.tradeTab = v), "Listings")),
        el("div", { class: "row", style: "gap:6px;flex-wrap:wrap" },
          el("input", { placeholder: "Search items, places, people", value: so.tradeQ, style: "flex:1;min-width:200px", "aria-label": "Search listings",
            oninput: (e) => { so.tradeQ = e.target.value; const p = e.target.selectionStart; render(); setTimeout(() => { const i = document.querySelector(".soc-center input"); if (i) { i.focus(); i.setSelectionRange(p, p); } }, 30); } }),
          SOC_KINDS.map((k) => el("button", { class: "small" + (so.tradeKind === k ? " primary" : ""), onclick: () => { so.tradeKind = so.tradeKind === k ? "" : k; render(); } }, k))),
        detail,
        el("div", { class: "card flush" }, shown.length ? el("table", { class: "soc-table" },
          el("thead", {}, el("tr", {}, el("th", {}, ""), el("th", {}, "Item"), el("th", { class: "num" }, "Price each"), el("th", {}, "Where"), el("th", {}, "Who"), el("th", { style: "text-align:right" }, "Posted"))),
          el("tbody", {}, rows)) : el("div", { class: "empty" }, "No listings match."))),
      form));
};

// ---------- Ops ----------
const SOC_OP_ROLES = {
  Mining: [["Mining lead", "MOLE", 1], ["Miners", "Prospector or MOLE", 3], ["Hauler", "C2 Hercules or bigger", 1], ["Escort", "Any fighter", 1]],
  Combat: [["Lead", "Any", 1], ["Fighters", "Any fighter", 3], ["Medic", "Cutlass Red or similar", 1]],
  Hauling: [["Convoy lead", "Any hauler", 1], ["Haulers", "Any hauler", 3], ["Escorts", "Any fighter", 2]],
  Salvage: [["Salvage lead", "Reclaimer or Vulture", 1], ["Vulture pilots", "Vulture", 2], ["Escort", "Any fighter", 1]],
  Training: [["Instructor", "Any", 1], ["Trainees", "Any", 6]],
};
PAGES.ops = () => {
  const so = SOC(), me = socMe().name;
  const ops = so.ops.slice().sort((a, b) => new Date(a.start) - new Date(b.start));
  const op = ops.find((o) => o.id === so.opSel) || ops[0];
  const filled = (o) => o.roles.reduce((t, r) => t + Math.min(r.need, r.who.length), 0), need = (o) => o.roles.reduce((t, r) => t + r.need, 0);
  const mine = (o) => o.roles.some((r) => r.who.includes(me));
  const when = (iso, long) => new Date(iso).toLocaleString([], long ? { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" } : { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const leave = (o) => o.roles.forEach((r) => (r.who = r.who.filter((w) => w !== me)));
  const join = (o, r) => { leave(o); r.who.push(me); toast(`Signed up as ${r.name.replace(/s$/, "")} for ${o.title}`, "good"); render(); };

  const list = el("aside", { class: "soc-list" },
    el("div", { class: "row", style: "justify-content:space-between" }, el("b", { style: "font-size:17px" }, "Upcoming ops"),
      el("button", { class: "primary small", onclick: () => { so.opNew = true; render(); } }, "+ New op")),
    ops.map((o) => el("button", { class: "soc-op" + (o.id === op?.id && !so.opNew ? " sel" : ""), onclick: () => { so.opSel = o.id; so.opNew = false; render(); } },
      el("div", { class: "row", style: "justify-content:space-between" }, el("span", { class: "faint", style: "font-size:12px;letter-spacing:.04em" }, when(o.start).toUpperCase()), el("span", { class: "badge" }, o.type)),
      el("div", { class: "soc-optitle" }, o.title),
      el("div", { class: "faint", style: "font-size:12px" }, `${filled(o)} / ${need(o)} signed up`, mine(o) ? el("span", { class: "pos" }, " · you're in") : null))),
    el("div", { class: "faint", style: "font-size:12px" }, "Times show in your time zone."));

  let main;
  if (so.opNew) {
    const n = so.opDraft ||= { title: "", type: "Mining", date: new Date(Date.now() + 86400e3).toISOString().slice(0, 10), time: "20:00", hours: "2", rally: socPlace(socMe()) || "", brief: "", discord: true };
    const inp = (k, label, attrs = {}) => el("label", { class: "field" }, label, el("input", { value: n[k], ...attrs, oninput: (e) => (n[k] = e.target.value) }));
    main = el("section", { class: "soc-center" }, el("h1", { style: "margin:0" }, "New op"),
      el("div", { class: "card", style: "max-width:720px;display:flex;flex-direction:column;gap:10px" },
        inp("title", "Name", { placeholder: "e.g. Quantanium mining op" }),
        el("div", { class: "soc-two" },
          el("label", { class: "field" }, "Type", el("select", { onchange: (e) => { n.type = e.target.value; render(); } }, Object.keys(SOC_OP_ROLES).map((t) => el("option", { value: t, selected: t === n.type }, t)))),
          inp("rally", "Rally point")),
        el("div", { class: "soc-two" }, inp("date", "Date", { type: "date" }), inp("time", "Start (your time)", { type: "time" })),
        el("label", { class: "field" }, "Briefing", el("textarea", { rows: "3", oninput: (e) => (n.brief = e.target.value) }, n.brief)),
        el("div", {}, el("div", { class: "soc-h" }, "Roles"), SOC_OP_ROLES[n.type].map(([r, sh, c]) => el("div", { class: "faint", style: "font-size:13px" }, `${r} · ${sh} · ${c} slot${c > 1 ? "s" : ""}`))),
        el("label", { class: "check" }, el("input", { type: "checkbox", checked: n.discord, onchange: (e) => (n.discord = e.target.checked) }), `Post to ${so.settings.chOps} on Discord with sign-up buttons`),
        el("div", { class: "row", style: "gap:8px" },
          el("button", { class: "primary", onclick: () => {
            if (!n.title.trim()) return toast("Give the op a name first.", "error");
            const start = new Date(`${n.date}T${n.time || "20:00"}`);
            if (isNaN(start)) return toast("Check the date and time.", "error");
            const id = "op" + Date.now();
            so.ops.push({ id, title: n.title.trim(), type: n.type, start: start.toISOString(), hours: Number(n.hours) || 2, rally: n.rally.trim() || "TBD", lead: me, discord: n.discord, fromDiscord: 0, brief: n.brief.trim(),
              roles: SOC_OP_ROLES[n.type].map(([r, sh, c], i) => ({ name: r, ship: sh, need: c, who: i === 0 ? [me] : [] })) });
            so.opSel = id; so.opNew = false; so.opDraft = null;
            toast(n.discord ? `Op created and posted to ${so.settings.chOps} (preview)` : "Op created (preview)", "good"); render();
          } }, "Create op"),
          el("button", { class: "ghost", onclick: () => { so.opNew = false; render(); } }, "Cancel"))));
  } else if (op) {
    const im = mine(op);
    const roleRow = (r) => {
      const open = Math.max(0, r.need - r.who.length), inThis = r.who.includes(me);
      return el("div", { class: "soc-role" },
        el("div", {}, el("b", {}, r.name), el("div", { class: "faint", style: "font-size:12px" }, r.ship)),
        el("div", { class: "row", style: "gap:6px;flex-wrap:wrap" },
          r.who.map((w) => el("span", { class: "soc-chip" + (w === me ? " me" : "") }, socAvatar(w, 22), w)),
          Array.from({ length: open }, () => el("span", { class: "soc-chip open" }, "Open"))),
        inThis ? el("button", { class: "small ghost", onclick: () => { leave(op); toast(`Left ${op.title}`); render(); } }, "Leave")
          : open ? el("button", { class: "small", onclick: () => join(op, r) }, im ? "Switch here" : "Sign up") : el("span", { class: "faint", style: "font-size:13px" }, "Full"));
    };
    const openRoles = op.roles.filter((r) => r.who.length < r.need).length;
    main = el("section", { class: "soc-center" },
      el("div", { class: "row", style: "justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px" },
        el("div", {}, el("div", { class: "faint", style: "font-size:13px;letter-spacing:.04em" }, `${when(op.start, true).toUpperCase()} · ABOUT ${op.hours} HOUR${op.hours === 1 ? "" : "S"}`),
          el("h1", { style: "margin:2px 0 6px" }, op.title),
          el("div", { class: "badges", style: "margin:0" }, el("span", { class: "badge" }, op.type), el("span", { class: "badge blue" }, "Rally: " + op.rally), el("span", { class: "badge" }, "Led by " + op.lead),
            op.discord ? el("span", { class: "badge", style: "color:var(--blue)" }, "Posted to " + so.settings.chOps) : null)),
        el("div", { class: "row", style: "gap:8px" },
          el("button", { onclick: () => toast("Calendar invites come with the live version (preview)") }, "Add to calendar"),
          im ? el("button", { class: "ghost", onclick: () => { leave(op); toast(`Left ${op.title}`); render(); } }, "Leave op")
            : el("button", { class: "primary", disabled: !openRoles, onclick: () => { const r = op.roles.slice(1).find((x) => x.who.length < x.need) || op.roles.find((x) => x.who.length < x.need); if (r) join(op, r); } }, openRoles ? "I'm in" : "Full"))),
      el("div", { class: "soc-opgrid" },
        el("div", { class: "card" }, el("div", { class: "soc-h" }, `Roles · ${filled(op)} of ${need(op)} filled${op.fromDiscord ? ` · ${op.fromDiscord} signed up from Discord` : ""}`), op.roles.map(roleRow)),
        el("div", { class: "soc-stack" },
          op.brief ? el("div", { class: "card" }, el("div", { class: "soc-h" }, "Briefing"), el("div", { style: "font-size:13px;line-height:1.55" }, op.brief)) : null,
          op.estimate ? el("div", { class: "card" }, el("div", { class: "soc-h" }, "Estimate"), el("div", { style: "font-size:13px;line-height:1.55" }, op.estimate)) : null,
          op.discord ? el("div", { class: "card" }, el("div", { class: "soc-h" }, `In ${so.settings.chOps} on Discord`),
            el("div", { class: "soc-discord" }, el("b", {}, op.title), el("div", { class: "faint" }, `${when(op.start)} · ${openRoles ? openRoles + " role" + (openRoles === 1 ? "" : "s") + " open" : "Full"}`),
              el("div", { class: "row", style: "gap:6px;margin-top:8px;flex-wrap:wrap" }, el("span", { class: "soc-dbtn go" }, "I'm in"), el("span", { class: "soc-dbtn" }, "Can't make it"), el("span", { class: "soc-dbtn" }, "Open in Bastion"))),
            el("div", { class: "faint", style: "font-size:12px;margin-top:8px" }, "Sign-ups from either side show here. Signed-up members get a Discord ping 30 minutes before."))
            : el("div", { class: "card faint", style: "font-size:13px" }, "Not posted to Discord. Only people who open Bastion will see this op."))));
  }
  return el("div", {}, previewBanner(), el("div", { class: "soc-grid ops" }, list, main));
};

// ---------- Settings ----------
PAGES.socialsettings = () => {
  const so = SOC(), st = so.settings, me = socMe(), s = S.state.snapshot || {};
  const tog = (key, label, sub) => el("label", { class: "soc-set" }, el("span", {}, el("b", {}, label), el("small", { class: "faint" }, sub)),
    el("input", { type: "checkbox", class: "soc-toggle", checked: st[key], onchange: (e) => { st[key] = e.target.checked; render(); } }));
  const pick = (key, label, sub, opts) => el("label", { class: "soc-set" }, el("span", {}, el("b", {}, label), el("small", { class: "faint" }, sub)),
    el("select", { onchange: (e) => { st[key] = e.target.value; render(); } }, opts.map((o) => el("option", { value: o, selected: o === st[key] }, o))));
  const statusText = [st.statusAct ? (s.vehicle ? "Flying" : "Playing") : null, st.statusLoc && s.location ? "at " + s.location[s.location.length - 1] : st.statusLoc ? "at Port Tressler" : null].filter(Boolean).join(" ");
  const status2 = [st.statusShip ? (s.vehicle || "Drake Cutlass Black") : null, st.statusOrg ? (S.state.org_name || "Patriot Industries") : null].filter(Boolean).join(" · ");
  const channels = ["#ops", "#trading", "#general", "#announcements", "#mining", "#hauling"];
  return el("div", {}, previewBanner(),
    el("div", { class: "soc-settings" },
      el("div", { class: "soc-stack" },
        el("div", {}, el("h1", { style: "margin:0" }, "Settings"), el("div", { class: "faint" }, "Yours, and your org's (admins only)")),
        el("div", { class: "card" }, el("div", { class: "soc-h" }, "You"),
          el("div", { class: "row soc-set", style: "justify-content:flex-start;gap:12px" }, socAvatar(me.name, 40),
            el("span", {}, el("div", { class: "row", style: "gap:8px" }, el("b", {}, me.name), el("span", { class: "badge green" }, "RSI handle verified")), el("small", { class: "faint", style: "display:block" }, `Signed in with Discord as ${me.discord} · ${me.role}`))),
          pick("share", "Share my location with", "Shown on the Crew map", ["Org", "Officers", "No one"]),
          tog("shareShip", "Share my ship", "Your current ship next to your location"),
          tog("shareOffline", "Show when I'm not in game", "Members see Bastion open even when Star Citizen isn't running")),
        el("div", { class: "card" }, el("div", { class: "soc-h" }, "Discord status"),
          tog("status", "Show my activity as my Discord status", "Sent from this PC to your Discord app. Nothing goes through a server."),
          el("div", { class: "row", style: "gap:16px;padding:10px 0;flex-wrap:wrap" },
            [["statusLoc", "Location"], ["statusShip", "Ship"], ["statusAct", "Activity"], ["statusOrg", "Org name"]].map(([k, t]) => el("label", { class: "check" },
              el("input", { type: "checkbox", checked: st[k], disabled: !st.status, onchange: (e) => { st[k] = e.target.checked; render(); } }), t))),
          el("div", { class: "soc-discord", style: st.status ? "" : "opacity:.45" }, el("small", { class: "faint", style: "letter-spacing:.08em" }, "PREVIEW"), el("b", { style: "display:block" }, "Star Citizen"),
            el("div", {}, statusText || "Playing"), status2 ? el("div", { class: "faint" }, status2) : null))),
      el("div", { class: "card soc-admin" },
        el("div", { class: "row", style: "justify-content:space-between" }, el("div", { class: "soc-h", style: "margin:0" }, S.state.org_name || "Patriot Industries"), el("span", { class: "badge red" }, "Admin")),
        el("div", { class: "soc-set" }, el("span", {}, el("b", {}, "Discord server"), el("small", { class: "faint" }, `Connected · 42 members · ${socAll().length} use Bastion`)),
          el("button", { class: "small", onclick: () => toast("Reconnecting happens through Discord in the live version (preview)") }, "Reconnect")),
        el("div", { class: "soc-sub" }, "Post to channels"),
        pick("chOps", "New ops and changes", "With I'm in and Can't make it buttons", channels),
        pick("chTrade", "Trade listings", "When the poster ticks Also post", channels),
        pick("chShares", "Shares from Bastion", "Locations, refinery quotes, cargo layouts", channels),
        el("div", { class: "soc-sub" }, "Discord roles → Bastion"),
        SOC_ROLES.map((r) => el("div", { class: "soc-rolemap" }, el("span", { class: "badge" }, "@" + r), el("span", {}, SOC_PERMS[r]),
          el("span", { class: "faint", style: "font-size:12px;text-align:right" }, `${socAll().filter((m) => m.role === r).length} people`))),
        el("div", { class: "faint", style: "font-size:12px;line-height:1.5;margin-top:10px" },
          "Membership comes from your Discord server: people in it can sign in, and anyone who leaves or is kicked loses access within a few minutes. Discord keys stay on Bastion's server, never in anyone's app."),
        el("button", { class: "ghost small", style: "margin-top:10px;align-self:flex-start", onclick: () => { S.social = null; toast("Test data reset", "good"); render(); } }, "Reset test data"))));
};

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
PAGES.settings = () => {
  const wrap = el("div", {}, el("div", { class: "empty" }, "Loading…"));
  call("get_settings").then((s) => setKids(wrap, settingsView(s)));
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
];
function applyTheme(id) {
  const t = THEMES.some((x) => x.id === id) ? id : "default";
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("bastion.theme", t); } catch {}
  return t;
}
function themeCard() {
  const cur = document.documentElement.dataset.theme || "default";
  return el("div", { class: "card", style: "grid-column:1 / -1" },
    el("h2", {}, "Theme"),
    el("div", { class: "theme-pick", role: "radiogroup", "aria-label": "Theme" },
      THEMES.map((t) => el("button", { class: "theme-opt" + (t.id === cur ? " on" : ""), role: "radio", "aria-checked": String(t.id === cur),
        onclick: async () => {
          applyTheme(t.id);
          try { await call("set_theme", { theme: t.id }); } catch (e) { toast(String(e), "error"); }
          if (S.state) S.state.theme = t.id;
          render();
        } },
        el("span", { class: "theme-sw", "aria-hidden": "true" }, t.sw.map((c) => el("i", { style: `background:${c}` }))),
        el("b", {}, t.name), el("small", {}, t.sub)))),
    el("div", { class: "sub", style: "margin:10px 0 0" }, "Switches straight away, including the pop-out. No need to press Save."));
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
function splashCard() {
  const cur = S.state?.splash || "shield";
  return el("div", { class: "card", style: "grid-column:1 / -1" },
    el("div", { class: "row", style: "justify-content:space-between" }, el("h2", { style: "margin:0" }, "Start-up screen"),
      el("button", { class: "small", disabled: cur === "off", onclick: () => call("preview_splash", { style: cur }).catch((e) => toast(String(e), "error")) }, "Preview")),
    el("div", { style: "height:10px" }),
    splashPicker(cur, async (id) => { await chooseSplash(id); render(); }),
    el("div", { class: "sub", style: "margin:10px 0 0" }, "Shown while Bastion starts, in your theme's colours. Not shown when Bastion starts with Windows."));
}

// The first-start welcome: pick a theme and a start-up screen. Both can be
// changed later in Settings.
function showWelcome(after) {
  const back = el("div", { class: "welcome-back", role: "dialog", "aria-modal": "true", "aria-labelledby": "welcome-title" });
  const draw = () => {
    const theme = document.documentElement.dataset.theme || "default";
    setKids(back, el("div", { class: "welcome" },
      el("div", {}, el("h1", { id: "welcome-title" }, "Welcome to Bastion"),
        el("div", { class: "sub", style: "margin:4px 0 0" }, "Make it yours. You can change both of these any time in Settings.")),
      el("div", {}, el("h2", {}, "Theme"),
        el("div", { class: "theme-pick", role: "radiogroup", "aria-label": "Theme" },
          THEMES.map((t) => el("button", { class: "theme-opt" + (t.id === theme ? " on" : ""), role: "radio", "aria-checked": String(t.id === theme),
            onclick: async () => { applyTheme(t.id); call("set_theme", { theme: t.id }).catch(() => {}); if (S.state) S.state.theme = t.id; draw(); render(); } },
            el("span", { class: "theme-sw", "aria-hidden": "true" }, t.sw.map((c) => el("i", { style: `background:${c}` }))),
            el("b", {}, t.name), el("small", {}, t.sub))))),
      el("div", {}, el("div", { class: "row", style: "justify-content:space-between;align-items:baseline" }, el("h2", {}, "Start-up screen"),
          el("button", { class: "small ghost", disabled: (S.state?.splash || "shield") === "off", onclick: () => call("preview_splash", { style: S.state?.splash || "shield" }).catch(() => {}) }, "Preview")),
        splashPicker(S.state?.splash || "shield", async (id) => { await chooseSplash(id); draw(); })),
      el("div", { class: "welcome-foot" },
        el("button", { class: "primary", onclick: async () => {
          await call("finish_welcome").catch(() => {});
          if (S.state) S.state.welcome_done = true;
          back.remove();
          if (after) after();
        } }, "Start using Bastion"))));
    setTimeout(() => back.querySelector(".theme-opt.on, button")?.focus(), 0);
  };
  draw();
  document.body.append(back);
}

function settingsView(s) {
  const f = (key, label, placeholder, type = "text") => el("label", { class: "field" }, label,
    el("input", { type, value: s[key] ?? "", placeholder: placeholder || "", oninput: (e) => (s[key] = e.target.value) }));
  const chk = (key, label) => el("label", { class: "check" },
    el("input", { type: "checkbox", checked: s[key], onchange: (e) => (s[key] = e.target.checked) }), label);
  const out = el("ul", { class: "steps" });
  const raw = el("pre", { class: "raw" }, "Click Refresh to see the latest telemetry from the game.");

  const save = async () => {
    await call("save_settings", { settings: s });
    toast("Settings saved. Reconnecting…", "good");
    S.state = await call("get_state");
    updateStatus();
  };

  const enable = async (btn) => {
    btn.disabled = true;
    const notes = await call("enable_game_telemetry").finally(() => (btn.disabled = false));
    setKids(out, ...notes.map((n) => el("li", {}, n)));
  };

  const scan = async (btn) => {
    btn.disabled = true;
    btn.textContent = "Scanning game files…";
    try {
      await call("save_settings", { settings: s });
      const r = await call("setup_schema");
      setKids(out, 
        el("li", { class: "pos" }, `Found ${r.service} › ${r.method}.`),
        el("li", {}, `Saved ${r.files_saved.length} schema file(s) out of ${r.files_found} found in the game.`));
      toast("Telemetry is set up", "good");
      S.state = await call("get_state");
      updateStatus();
    } catch (e) {
      setKids(out, el("li", { class: "neg" }, String(e)));
    } finally {
      btn.disabled = false;
      btn.textContent = "Set up telemetry";
    }
  };

  return el("div", {},
    head("Settings", S.version ? `Version ${S.version}` : "", el("button", { class: "primary", onclick: save }, "Save")),
    el("div", { class: "grid g2" },
      adminCard(),
      themeCard(),
      splashCard(),
      el("div", { class: "card grid" },
        el("h2", {}, "Game"),
        f("sc_path", "Star Citizen game folder (LIVE or PTU)", "C:\\Program Files\\Roberts Space Industries\\StarCitizen\\LIVE"),
        f("game_log_path", "Game.log location (optional)", "Leave empty to use the game folder"),
        f("handle", "Your in-game handle (optional)", "Detected automatically"),
        f("org_name", "Org name", "Patriot Industries"),
        f("game_version", "Game version (shown in the status bar)", (S.state?.game?.patch ? `${S.state.game.patch}${S.state.game.channel ? " " + S.state.game.channel : ""} (from Game.log)` : "e.g. 4.10.3 LIVE"))),
      el("div", { class: "card grid" },
        el("h2", {}, "Telemetry"),
        el("div", { class: "sub", style: "margin:0" }, "The game's built-in telemetry gives live location, aUEC and ship data. Set it up once:"),
        el("div", { class: "row" },
          el("button", { onclick: (e) => enable(e.currentTarget) }, "1 · Enable telemetry in the game"),
          el("button", { class: "primary", onclick: (e) => scan(e.currentTarget) }, "2 · Set up telemetry")),
        el("div", { class: "sub", style: "margin:0" }, "Step 2 reads the telemetry format from StarCitizen.exe. Run it again after big game patches."),
        out,
        el("div", { class: "row" }, chk("telemetry_enabled", "Use telemetry"), chk("gamelog_enabled", "Read Game.log")),
        f("grpc_addr", "Telemetry address", "http://127.0.0.1:2942"),
        f("schema_path", "Schema file override (.protoset, optional)", "Uses the one from step 2")),
      channelCard(),
      windowCard(s),
      updatesCard(s),
      namesCard(),
      diagnosticsCard(),
      aboutCard(),
      el("div", { class: "card grid" },
        el("h2", {}, "UEX Corp"),
        f("uex_token", "API token (optional)", "Only needed if lookups start failing", "password"),
        el("div", { class: "sub", style: "margin:0" }, "Market and ship prices come from uexcorp.space, a community site. You can get a free token from your UEX account under My Apps.")),
      el("div", { class: "card grid" },
        el("div", { class: "row" }, el("h2", { class: "grow", style: "margin:0" }, "Telemetry inspector"),
          el("button", { class: "small", onclick: async () => { raw.textContent = JSON.stringify(await call("get_raw_telemetry"), null, 2); } }, "Refresh")),
        el("div", { class: "sub", style: "margin:0" }, "Everything the game is currently sending. Handy when a patch renames fields."),
        raw)));
}

// ---------------------------------------------------------------------------
// Pop-out (quick info window)
// ---------------------------------------------------------------------------
function miniSearchResults(q) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  const hits = [];
  (S.inv?.inventories || []).forEach((i) => i.items.forEach((it) => {
    if ((it.name + " " + (it.manufacturer || "")).toLowerCase().includes(q)) hits.push({ name: it.name, count: it.count, where: i.title });
  }));
  (S.state.gear || []).forEach((g) => g.items.forEach((it) => {
    if (it.name.toLowerCase().includes(q)) hits.push({ name: it.name, count: it.count, where: "Wearing" });
  }));
  return hits.slice(0, 8);
}

function miniView() {
  const s = S.state.snapshot || {};
  const net = S.state.session_net;
  const v = s.vitals || {};
  const pct = (o) => (o && o.max ? Math.round((o.current / o.max) * 100) : null);
  const tone = (p) => (p < 25 ? "neg" : p < 50 ? "warn" : "pos");
  const bar = (label, p) => p == null ? null : el("div", { class: "mini-vital" },
    el("span", { class: "label" }, label),
    el("div", { class: "mini-track" }, el("div", { class: "mini-fill " + tone(p), style: `width:${p}%` })),
    el("span", { class: "mini-pct " + tone(p) }, p + "%"));

  const results = el("div", { class: "mini-results" });
  const drawResults = (q) => {
    const hits = miniSearchResults(q);
    setKids(results, ...(q.trim() ? (hits.length ? hits.map((h) => el("div", { class: "mini-hit" },
      el("div", { class: "grow", style: "min-width:0" }, el("div", { class: "mini-ellipsis" }, h.name), el("div", { class: "faint", style: "font-size:11px" }, h.where)),
      el("span", { class: "muted" }, "× " + h.count))) : [el("div", { class: "faint", style: "padding:6px 2px" }, "Not found")]) : []));
  };
  const search = el("input", { class: "mini-search", placeholder: "Find an item…", value: S.ui.miniSearch || "" });
  search.addEventListener("mousedown", async (e) => {
    if (document.activeElement === search) return;
    e.preventDefault();
    await api.invoke("mini_interactive", { on: true }).catch(() => {});
    search.focus();
  });
  search.addEventListener("input", () => { S.ui.miniSearch = search.value; drawResults(search.value); });
  search.addEventListener("keydown", (e) => { if (e.key === "Escape") { search.value = ""; S.ui.miniSearch = ""; drawResults(""); search.blur(); } });
  search.addEventListener("blur", () => api.invoke("mini_interactive", { on: false }).catch(() => {}));
  drawResults(search.value);

  return el("div", { class: "mini-wrap" },
    el("div", { class: "mini-section" },
      el("div", { class: "label" }, "Location"),
      el("div", { class: "mini-loc" }, s.location?.length ? s.location.slice(-2).join(" › ") : el("span", { class: "faint" }, "Unknown")),
      el("div", { class: "badges", style: "margin-top:6px" },
        s.armistice === true ? el("span", { class: "badge green" }, "Armistice") : null,
        s.armistice === false ? el("span", { class: "badge red" }, "Weapons free") : null,
        s.jurisdiction ? el("span", { class: "badge" }, s.jurisdiction) : null)),
    el("div", { class: "mini-section mini-row" },
      el("div", {},
        el("div", { class: "label" }, "Wallet"),
        el("div", { class: "mini-money" }, fmt(s.uec_balance), el("span", { class: "unit" }, "aUEC")),
        net != null ? el("div", { class: cls(net), style: "font-size:12px" }, `${signed(net)} this session`) : null),
      el("div", { style: "text-align:right" },
        el("div", { class: "label" }, "Ship"),
        el("div", { style: "font-weight:600" }, s.vehicle || el("span", { class: "faint" }, s.locomotion || "On foot")))),
    v.health || v.oxygen ? el("div", { class: "mini-section" },
      bar("Health", pct(v.health)), bar("Oxygen", pct(v.oxygen)), bar("Hunger", pct(v.hunger)), bar("Thirst", pct(v.thirst))) : null,
    el("div", { class: "mini-section" },
      el("div", { class: "label" }, "Recent transactions"),
      S.txs.length ? S.txs.slice(-3).reverse().map((t) => el("div", { class: "mini-tx" },
        el("span", { class: "num " + cls(t.delta), style: "min-width:72px" }, signed(t.delta)),
        el("span", { class: "mini-ellipsis muted" }, t.note || t.location || ""))) : el("div", { class: "faint" }, "None yet")),
    el("div", { class: "mini-section", style: "border:none" }, search, results));
}

function windowCard(s) {
  return el("div", { class: "card grid" },
    el("h2", {}, "Window & pop-out"),
    el("label", { class: "field" }, "When I click the X",
      el("select", { onchange: (e) => (s.close_action = e.target.value) },
        [["quit", "Quit the app"], ["minimize", "Minimize to the taskbar"], ["tray", "Close to tray (keeps running by the clock)"]]
          .map(([v, l]) => el("option", { value: v, selected: (s.close_action || "quit") === v }, l)))),
    el("label", { class: "field" }, "Pop-out hotkey (works while the game is focused)",
      el("input", { value: s.mini_hotkey ?? "Alt+Shift+P", placeholder: "e.g. Alt+Shift+P, Ctrl+Alt+Q, F9", oninput: (e) => (s.mini_hotkey = e.target.value) })),
    el("label", { class: "check" }, el("input", { type: "checkbox", checked: s.mini_on_top !== false, onchange: (e) => (s.mini_on_top = e.target.checked) }), "Keep the pop-out on top of other windows"),
    el("label", { class: "check" }, el("input", { type: "checkbox", checked: s.mini_no_focus !== false, onchange: (e) => (s.mini_no_focus = e.target.checked) }), "Don't take focus from the game (turn off if the pop-out shows up blank)"),
    autostartToggle(),
    el("div", { class: "row" }, el("button", { onclick: () => api.invoke("toggle_mini").catch((e) => toast(String(e), "error")) }, "Show / hide pop-out")),
    el("div", { class: "sub", style: "margin:0;font-size:12px" },
      "To see the pop-out over the game, set Star Citizen to Borderless (Graphics → Window Mode). Exclusive Fullscreen hides other windows. Pick a hotkey the game doesn't use. Click Save to apply."));
}

function autostartToggle() {
  const box = el("input", { type: "checkbox", disabled: true });
  call("get_autostart").then((on) => { box.checked = !!on; box.disabled = false; }).catch(() => {});
  box.addEventListener("change", async () => {
    box.disabled = true;
    try {
      box.checked = await call("set_autostart", { on: box.checked });
      toast(box.checked ? "Bastion will start with Windows, in the tray" : "Bastion won't start with Windows", "good");
    } catch (e) { box.checked = !box.checked; toast(String(e), "error"); }
    box.disabled = false;
  });
  return el("label", { class: "check" }, box, "Start with Windows (opens in the tray; applies right away)");
}

function diagnosticsCard() {
  const btn = el("button", { class: "primary", onclick: async () => {
    btn.disabled = true; btn.textContent = "Exporting…";
    try {
      const path = await call("export_diagnostics");
      toast("Saved " + path.split(/[\\/]/).pop() + " to your Desktop", "good");
    } finally { btn.disabled = false; btn.textContent = "Export diagnostics"; }
  } }, "Export diagnostics");
  return el("div", { class: "card grid" },
    el("h2", {}, "Logs & diagnostics"),
    el("div", { class: "sub", style: "margin:0" },
      "The app keeps a log of what it's doing (last 7 days). If something goes wrong, export diagnostics and send the zip over. It has the app log, update logs, crash info, your settings (UEX token removed) and the last 2,000 lines of Game.log."),
    el("div", { class: "row" }, btn, el("button", { onclick: () => call("open_logs_folder") }, "Open logs folder")),
    el("div", { class: "sub", style: "margin:0;font-size:12px" },
      "Game.log includes your handle and in-game player ID, so share the zip with people you trust."),
    picturesRow());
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
        el("div", { class: "sub" }, w.freed ? `Cleaned up ${w.freed} of old build files.` : "Old build files were cleaned up."))),
     (w.notes || []).length ? el("div", { class: "upd-box" }, el("div", { class: "label" }, "What's new"), el("ul", {}, w.notes.map((n) => el("li", {}, n)))) : null],
    [el("span", { class: "grow" }), el("button", { class: "primary", onclick: closeUpdater }, "Got it")], true);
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

function updatesCard(s) {
  if (!canAdmin()) return el("div", { class: "card grid" }, el("h2", {}, "Updates"),
    el("div", { class: "sub", style: "margin:0" }, `You're on version ${S.version || "?"}. New versions of Bastion come from the Bastion download page: install the new one over this and your settings and history are kept.`));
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
  const proj = el("input", { value: s.project_path || "", oninput: (e) => (s.project_path = e.target.value) });
  checkUpdate().then(draw);
  setTimeout(draw, 0);
  return el("div", { class: "card grid" },
    el("h2", {}, "Updates"),
    status,
    el("div", { class: "row" },
      el("button", { onclick: async () => { S.update = null; draw(); await checkUpdate(); draw(); } }, "Check again"),
      btn,
      el("button", { class: "ghost", onclick: () => { UPD.open = true; call("update_status").then((st) => { UPD.last = st || UPD.last; if (!UPD.last) { UPD.open = false; toast("No update has run yet", "info"); return; } drawUpdater(); }); } }, "Last update")),
    el("label", { class: "field" }, "Project folder (the one with update.bat)", proj));
}

function namesCard() {
  const status = el("div", { class: "sub", style: "margin:0" });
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
  return el("div", { class: "card grid" },
    el("h2", {}, "Item names"),
    el("div", { class: "sub", style: "margin:0" },
      "Gear names come from the Star Citizen Wiki. If one is wrong or missing, click it on the Dashboard to rename it. Your names are kept through updates."),
    status,
    el("div", { class: "row" }, exportBtn, el("button", { onclick: () => file.click() }, "Import names"), file),
    el("div", { class: "sub", style: "margin:0;font-size:12px" },
      "Export your renames and send them over to have them built into the app for everyone."));
}

function aboutCard() {
  return el("div", { class: "card grid" },
    el("h2", {}, "About"),
    el("div", {}, el("b", {}, "Bastion"), S.version ? el("span", { class: "faint" }, "  v" + S.version) : null),
    el("div", { class: "sub", style: "margin:0;font-size:12.5px;line-height:1.6" },
      "Item and armor names, item and ship pictures: Star Citizen Wiki API (api.star-citizen.wiki).", el("br"),
      "Pictures are the property of Cloud Imperium Games, shown here for fan use.", el("br"),
      "Prices, shops and ships for sale: UEX Corp (uexcorp.space).", el("br"),
      "Fan-made and free. Not affiliated with Cloud Imperium Games or Roberts Space Industries."));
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
      if (snap.player_name && !S.state.handle) S.state.handle = snap.player_name;
      if (S.state.session_start == null && snap.uec_balance != null) S.state.session_start = snap.uec_balance;
      if (S.state.session_start != null && snap.uec_balance != null) S.state.session_net = snap.uec_balance - S.state.session_start;
      if (prevBalance !== snap.uec_balance) refresh(["dashboard", "crew"]);
      else throttledRefresh();
      break;
    }
    case "transaction": {
      const { kind, ...t } = ev;
      const i = S.txs.findIndex((x) => x.id === t.id);
      if (i >= 0) S.txs[i] = t; else S.txs.push(t);
      refresh(["dashboard", "transactions"]);
      break;
    }
    case "kill": {
      const { kind, ...k } = ev;
      S.kills.push(k);
      if (k.kind === "kill") toast(`You killed ${k.victim_npc ? "an NPC" : k.victim}`, "good");
      if (k.kind === "death" && k.killer !== "Unknown") toast(`Killed by ${k.killer_npc ? "an NPC" : k.killer}`, "error");
      refresh(["dashboard", "kills"]);
      break;
    }
    case "inventory_changed":
      if (MINI) {
        call("get_inventory").then((inv) => { S.inv = inv; });
        break;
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
    case "theme_changed":
      applyTheme(ev.theme);
      break;
    case "blueprints_changed":
      PAGES.blueprints?.redraw?.();
      break;
    case "blueprint_received":
      if (!MINI) toast(`Blueprint received: ${ev.name}`, "good");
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
  if (state) applyEdition(state.edition);
  if (MINI || S.page === "inventory") S.inv = await call("get_inventory").catch(() => S.inv);
  updateStatus();
}

// ---------------------------------------------------------------------------
// Blueprints (Lookup › Blueprints): a fabricator-style library. Data from the
// Star Citizen Wiki API: /api/blueprints (list) and /api/blueprints/{uuid}
// (requirements, minimum quality, quality modifiers, unlocking missions).
// ---------------------------------------------------------------------------
const BP = { items: {}, mode: "craft", cat: "All", query: "", ownedOnly: false, sel: null, q: {}, details: {}, loading: {},
  dtab: "owned", dQuery: "", dsel: null, dQty: {}, mQuery: "", mSel: null };
// Category icons for the blueprint filter (simple line drawings, 24×24).
const BP_ICONS = {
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
function bpIconKey(type) {
  const t = String(type || "").toLowerCase();
  if (t === "all") return "all";
  if (/pistol|sidearm/.test(t)) return "pistol";
  if (/ammo|ammunition|magazine|battery/.test(t)) return "ammo";
  if (/power ?plant/.test(t)) return "power";
  if (/shield/.test(t)) return "shield";
  if (/cooler/.test(t)) return "cooler";
  if (/quantum|jump/.test(t)) return "quantum";
  if (/mining|laser head|module|gadget/.test(t) && !/weapon/.test(t)) return "mining";
  if (/container|ore pod|pod|box|crate/.test(t)) return "container";
  if (/missile|turret|ship ?weapon|vehicle ?weapon|gun|cannon|torpedo/.test(t)) return "shipweapon";
  if (/weapon|rifle|smg|shotgun|sniper|launcher|lmg|melee|knife/.test(t)) return "weapon";
  if (/backpack/.test(t)) return "backpack";
  if (/undersuit|clothing|clothes|outfit|jacket|pants|shirt|shoe|hat/.test(t)) return "clothing";
  if (/armou?r|helmet|torso|core|arms|legs/.test(t)) return "armor";
  if (/med|food|drink|consumable/.test(t)) return "medical";
  if (/tool|multitool|tractor|repair|salvage/.test(t)) return "tool";
  return "other";
}
// The five filter groups on the Blueprints page.
const BP_GROUPS = [
  { key: "armor", label: "Armor", icon: "armor" },
  { key: "weapons", label: "Weapons", icon: "weapon" },
  { key: "ammo", label: "Ammo", icon: "ammo" },
  { key: "ship", label: "Ship components", icon: "chip" },
  { key: "misc", label: "Misc", icon: "other" },
];
function bpGroup(type) {
  const k = bpIconKey(type);
  if (k === "armor" || k === "clothing" || k === "backpack") return "armor";
  if (k === "weapon" || k === "pistol") return "weapons";
  if (k === "ammo") return "ammo";
  if (k === "power" || k === "shield" || k === "cooler" || k === "quantum" || k === "shipweapon") return "ship";
  return "misc";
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
    if (BP.details[b.uuid]) return BP.details[b.uuid];
    if (!BP.loading[b.uuid]) {
      BP.loading[b.uuid] = true;
      call("blueprint_detail", { uuid: b.uuid }).then((d) => { BP.details[b.uuid] = d || {}; }).catch((e) => { BP.details[b.uuid] = { _error: String(e) }; })
        .finally(() => { BP.loading[b.uuid] = false; if (S.page === "blueprints") draw(); });
    }
    return null;
  };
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
    setKids(header, tab("craft", "CRAFT"), tab("dismantle", "DISMANTLE"), el("span", { class: "grow" }), status,
      n ? el("span", { class: "fab-count" }, BP.mode === "craft" ? "BLUEPRINTS OWNED " : "ITEMS YOU CAN DISMANTLE ",
        el("b", {}, BP.mode === "craft" ? `${mine} / ${n}` : String(bpOwnedItems(data.items).reduce((t, e) => t + e.count, 0)))) : null,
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
    const countOf = (g) => list.filter((b) => bpGroup(b.type) === g).length;
    const groupLabel = (k) => (BP_GROUPS.find((g) => g.key === k) || {}).label || "";
    const drawChips = () => setKids(chips,
      BP_GROUPS.map((g) => el("button", { class: "fab-icon" + (BP.cat === g.key ? " on" : ""), title: `${g.label} (${countOf(g.key)})${BP.cat === g.key ? ". Click again to show all" : ""}`, "aria-label": g.label,
        "aria-pressed": String(BP.cat === g.key), onclick: () => { BP.cat = BP.cat === g.key ? "All" : g.key; drawChips(); drawList(); } }, bpIcon(g.icon), el("span", { class: "n" }, String(countOf(g.key))))),
      el("button", { class: "fab-icon good push" + (BP.ownedOnly ? " on" : ""), role: "switch", "aria-checked": String(BP.ownedOnly), "aria-label": "Owned only",
        title: BP.ownedOnly ? "Showing owned blueprints only" : "Show owned blueprints only", onclick: () => { BP.ownedOnly = !BP.ownedOnly; drawChips(); drawList(); } }, bpIcon("owned")),
      el("span", { class: "fab-cat faint" }, BP.cat === "All" ? "ALL BLUEPRINTS" : groupLabel(BP.cat).toUpperCase(), BP.ownedOnly ? " · OWNED ONLY" : ""));
    function drawList() {
      const words = BP.query.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = list.filter((b) => (BP.cat === "All" || bpGroup(b.type) === BP.cat) && (!BP.ownedOnly || owned(b)) &&
        words.every((w) => (b.name + " " + (b.type || "") + " " + (b.ingredients || []).map((i) => i.name).join(" ")).toLowerCase().includes(w)));
      const shown = hits.slice(0, 300);
      setKids(listBox, shown.length ? shown.map((b) => el("button", { class: "fab-row" + (b.uuid === BP.sel ? " sel" : "") + (owned(b) ? "" : " dim"), onclick: () => { BP.sel = b.uuid; draw(); } },
          el("span", { class: "fab-ic" + (owned(b) ? "" : " dim") }, bpIcon(bpIconKey(b.type), 18)),
          el("span", { class: "grow fab-name" }, el("b", {}, b.name.toUpperCase()), el("small", {}, [b.type, ownedNote(b)].filter(Boolean).join(" · ")))))
        : el("div", { class: "faint", style: "padding:14px" }, list.length ? "No blueprints match." : data.running ? "Downloading…" : "No blueprints yet."),
        hits.length > shown.length ? el("div", { class: "faint", style: "padding:8px 10px;font-size:12px" }, `Showing ${shown.length} of ${hits.length}. Search to narrow it down.`) : null);
    }
    drawChips(); drawList();
    const lib = el("section", { class: "fab-panel" }, sec("BLUEPRINT LIBRARY", "01"),
      el("label", { class: "fab-search" }, el("span", { class: "faint", "aria-hidden": "true" }, "⌕"), search), chips, listBox,
      el("div", { class: "fab-foot" }, "Bright = owned · dim = not collected yet",
        (data.unmatched || []).length ? el("div", { class: "warn", style: "margin-top:4px", title: "Game.log says you received these, but the Wiki list has no blueprint by that name. Switch them on yourself if you find them." },
          "Received but not matched: " + data.unmatched.join(", ")) : null));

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
          el("span", { class: h.count ? "pos" : "neg", style: "font-size:12px", title: h.places.join(", ") }, h.count ? `HAVE ${h.count}` : "NONE STORED")),
        r.group ? el("div", { class: "faint", style: "font-size:12px" }, `One of ${r.group.of} options for ${r.group.name || "this slot"} (choose ${r.group.need})`) : null,
        r.mods.length ? el("div", { class: "faint", style: "font-size:11.5px" }, "Changes " + r.mods.map((m) => m.label || m.property_key).join(", ")) : null,
        el("div", { class: "row", style: "gap:8px;margin-top:4px" }, slider, val,
          el("button", { class: "fab-mini", title: "Lowest quality this blueprint accepts", onclick: jump(r.min || 0) }, `MIN ${r.min || 0}`),
          el("button", { class: "fab-mini", onclick: jump(r.max || 1000) }, "MAX")),
        r.min > 1 ? el("div", { class: "faint", style: "font-size:11.5px" }, `Needs quality ${r.min} or better`) : null);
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
        el("div", { class: "faint", style: "padding:6px 14px;font-size:12px" }, "Average quality ", avgEl, ". Each slot's material quality sets that slot's stat effect."),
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
      el("div", { class: "faint", style: "padding:8px 14px;font-size:12px" }, "Returned materials go to the inventory you dismantle from."),
      el("div", { class: "grow" }), sec("PROCESSING", "05"),
      el("div", { class: "fab-kv" }, el("span", { class: "faint" }, "DISMANTLE TIME"), el("b", { class: "fab-big" }, b && b.dismantle ? (b.dismantle.time_label || bpFmtTime(b.dismantle.time_seconds)) : "—")),
      b && b.dismantle && b.dismantle.efficiency != null ? el("div", { class: "fab-kv" }, el("span", { class: "faint" }, "EFFICIENCY"), el("b", {}, `${Math.round(b.dismantle.efficiency * (b.dismantle.efficiency <= 1 ? 100 : 1))}%`)) : null,
      b ? el("div", { class: "fab-btns" }, el("button", { class: "go", onclick: () => { BP.mode = "craft"; BP.sel = b.uuid; BP.cat = "All"; BP.query = ""; draw(); } }, owned(b) ? "CRAFT ONE INSTEAD" : "SEE ITS BLUEPRINT")) : null);
    return el("div", { class: "fab-grid" + (BP.dtab === "material" ? " mat" : "") }, left, middle || detail, middle ? detail : returns);
  }

  function draw() {
    drawHeader();
    setKids(body, BP.mode === "craft" ? craftView() : dismantleView());
  }
  PAGES.blueprints.redraw = () => call("blueprints").then((d) => { data = d || data; if (S.page === "blueprints") draw(); }).catch(() => {});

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
const CG = { zoom: 1, limits: {}, ship: null, query: "", yaw: 35, tilt: 58, boxes: true, size: null, sel: -1, edit: false, draft: null, agrid: 0, tool: "add", brush: [1, 1, 1], undo: [], data: {}, layouts: {}, admin: false };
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
  const packFor = (gs) => { const size = curSize(); return size ? cgPack(gs, size, cgMixed() ? cgLimits() : Object.fromEntries(CG_SIZES.filter((n) => n < size).map((n) => [n, 0]))) : null; };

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
    stage.append(frag);
    stage.dataset.w = String(W * px); stage.dataset.l = String(L * px);
    turn();
  }
  const turn = () => { stage.style.transform = `rotateX(${CG.tilt}deg) rotateZ(${CG.yaw}deg) translate3d(${-(Number(stage.dataset.w) || 0) / 2}px,${-(Number(stage.dataset.l) || 0) / 2}px,0)`; };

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
    const boxRows = CG.edit ? [el("div", { class: "cg-sizes faint", style: "font-size:12px" },
      "Click the floor or a cell's face to place · right-click or Shift-click to erase · drag to turn · scroll to zoom · Ctrl Z undoes")] : [
      el("div", { class: "cg-sizes" },
        el("button", { class: "fab-chip" + (CG.boxes ? " on" : ""), role: "switch", "aria-checked": String(CG.boxes), onclick: () => { CG.boxes = !CG.boxes; drawMid(); drawRight(); } }, "SHOW BOXES"),
        el("span", { class: "faint", style: "font-size:12px;letter-spacing:.08em;margin-left:6px" }, "BOX SIZE"),
        [1, 2, 4, 8, 16, 24, 32].map((n) => el("button", { class: "fab-chip mono" + (n === size && CG.boxes ? " on" : ""), disabled: !(mb && n <= mb), title: mb && n <= mb ? `${n} SCU box` : "Too big for this ship's grids",
          onclick: () => { CG.size = n; CG.boxes = true; drawMid(); drawRight(); } }, String(n)))),
      size && CG.boxes ? el("div", { class: "cg-sizes cg-max" },
        el("span", { class: "faint", style: "font-size:12px;letter-spacing:.08em" }, "MAX BOXES"),
        CG_SIZES.filter((n) => n <= size).map((n) => el("label", { class: "cg-lim", title: `Most ${n} SCU boxes to use. Blank = as many as fit.` },
          el("span", { class: "mono", style: `color:${CG_SHADE[n][1]}` }, String(n)),
          el("input", { type: "number", min: "0", max: "999", class: "cg-num", placeholder: "∞", "aria-label": `Most ${n} SCU boxes`, value: cgLimits()[n] ?? "",
            onchange: (e) => { const v = e.target.value.trim(); if (v === "") delete cgLimits()[n]; else cgLimits()[n] = Math.max(0, Math.min(999, Math.floor(Number(v) || 0))); drawScene(); drawRight(); } }))),
        el("button", { class: "fab-mini", onclick: () => { CG.limits[cgKey(CG.ship)] = {}; drawMid(); drawRight(); } }, "CLEAR"),
        el("span", { class: "faint", style: "font-size:11px" }, "Blank = as many as fit. Set any max to mix sizes, biggest first.")) : null];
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
          pg ? el("small", { class: left ? "warn" : "pos" }, (mixed ? `Holds ${list(pg.counts)} SCU` : `Fits ${pg.counts[size] || 0} × ${size} SCU`) + (left ? ` (${left} SCU ${mixed ? "empty" : "left for smaller boxes"})` : "")) : null),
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
      ref ? el("div", { class: "faint", style: "padding:0 12px 8px;font-size:12px" }, `Wiki grid sizes (cells): ${ref}`) : null,
      el("div", { class: "cg-admin", style: "margin-top:0" },
        el("div", { class: "cg-btns", style: "margin-top:0" }, tool("add", "PLACE"), tool("erase", "ERASE (E)")),
        el("div", { class: "cg-btns" }, el("span", { class: "faint", style: "font-size:12px" }, "BRUSH W × L × H"), bnum(0, "width"), el("span", { class: "faint" }, "×"), bnum(1, "length"), el("span", { class: "faint" }, "×"), bnum(2, "height")),
        el("div", { class: "faint", style: "font-size:11px;margin-top:4px" }, "Brush 1 × 1 × 1 places a single SCU cell. Bigger brushes fill a block in one click.")),
      el("div", { class: "fab-mats", style: "flex:1" }, rows.length ? rows : el("div", { class: "faint" }, "No grids yet. Click the floor to place your first cell."),
        el("button", { class: "fab-mini", style: "margin-top:6px", onclick: () => { snapshot(); CG.draft.push({ name: "", cells: [] }); CG.agrid = CG.draft.length - 1; drawRight(); view.focus(); } }, "+ NEW GRID")),
      el("div", { class: "cg-admin" },
        sel ? el("div", { class: "faint fab-label" }, `GRID ${cgLetter(CG.agrid)} · ARROWS / PAGE UP-DOWN MOVE IT, R TURNS IT`) : null,
        sel ? el("div", { class: "cg-btns" },
          ["X−", "X+", "Y−", "Y+", "Z−", "Z+"].map((t, k) => el("button", { class: "fab-mini", onclick: () => move(...[[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]][k]) }, t)),
          el("button", { class: "fab-mini", onclick: rotate }, "TURN 90°"),
          el("button", { class: "fab-mini", onclick: () => { snapshot(); CG.draft.splice(CG.agrid, 1); CG.agrid = Math.max(0, Math.min(CG.agrid, CG.draft.length - 1)); drawScene(); drawRight(); } }, "DELETE GRID")) : null,
        el("div", { class: "cg-btns" }, el("span", { class: "faint", style: "font-size:12px" }, "LARGEST BOX"), mbSel,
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
// Boot
// ---------------------------------------------------------------------------
(async function boot() {
  readNav();
  NAV_LINKS().forEach((a) => a.addEventListener("click", () => go(a.dataset.page)));
  document.querySelectorAll("#sections [data-section]").forEach((b) => b.addEventListener("click", () => {
    const sec = b.dataset.section;
    if (sec === "org" && isPublic()) return soonToast();
    go(lastInSection[sec] || SECTION_PAGES[sec][0]);
  }));
  wirePalette();
  wireWindowButtons();
  wireTooltips();
  if ($("#sections")) showSection(SECTION_OF[S.page] || "pilot");
  $("#popout-btn")?.addEventListener("click", () => api.invoke("toggle_mini").catch((e) => toast(String(e), "error")));
  $("#mini-open")?.addEventListener("click", () => api.invoke("show_main").catch(() => {}));
  $("#mini-close")?.addEventListener("click", () => api.invoke("toggle_mini").catch(() => {}));
  if (MINI) call("get_inventory").then((inv) => { S.inv = inv; }).catch(() => {});
  await api.listen("core", (e) => onCore(e.payload));
  await reloadAll();
  if (!MINI) {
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
  if (!MINI) {
    // Plain timer (the window is still hidden): close the start-up screen and show us.
    setTimeout(() => api.invoke("app_ready").catch(() => {}), 50);
    if (S.welcomePending) showWelcome(() => showWhatsNew());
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
  if (MINI) {
    // Plain timer: animation frames don't run while the window is still hidden.
    setTimeout(() => api.invoke("mini_ready").catch(() => {}), 50);
    return;
  }
  const recheck = async () => { const before = S.update?.available; await checkUpdate(); if (S.update?.available !== before) refresh(["dashboard"]); };
  recheck();
  setInterval(recheck, 10 * 60e3);
  window.addEventListener("focus", recheck);
})();

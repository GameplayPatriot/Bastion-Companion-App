// Tools: your own countdown timers and a calculator with a few Star Citizen
// helpers. Shared by the main window (Pilot › Timers & Calculator) and the
// touch screen (Timers and Calculator panels). Nothing here reads the game.

// ---- Timers -----------------------------------------------------------------
const TM = { list: null, seen: null, wired: false };

const tmNow = () => Date.now();
function tmLeft(t, now = tmNow()) {
  if (t.left_s != null) return t.left_s;
  return t.ends_at ? Math.max(0, Math.ceil((t.ends_at - now) / 1000)) : 0;
}
const tmDone = (t, now = tmNow()) => t.ends_at != null && t.ends_at <= now;
const tmPaused = (t) => t.left_s != null;
// Pieces joined with " · ", each its own text so each is translated on its own.
const tmJoin = (...parts) => parts.filter(Boolean).flatMap((p, i) => (i ? [" · ", el("span", {}, p)] : [el("span", {}, p)]));
// 1:02:03, 12:34 or 0:09
function tmClock(sec) {
  sec = Math.max(0, Math.round(sec));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const hms = h || d ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  return d ? `${d}d ${hms}` : hms;
}
// "25 min", "1 h 30 min", "45 s"
function tmLength(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h ? `${h} h` : "", m ? `${m} min` : "", s && !h ? `${s} s` : ""].filter(Boolean).join(" ") || "0 s";
}
// "25", "25m", "1h30", "1:30:00", "90s", "1h 30m" → seconds (a bare number is minutes).
function tmParse(text) {
  const s = String(text || "").trim().toLowerCase().replace(/,/g, ".");
  if (!s) return 0;
  if (/^\d+(:\d{1,2}){1,2}$/.test(s)) {
    const p = s.split(":").map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  }
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 60);
  let total = 0, any = false;
  const re = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)?/g;
  let rest = s, m;
  while ((m = re.exec(s))) {
    if (!m[0].trim()) { re.lastIndex++; continue; }
    const n = parseFloat(m[1]), u = (m[2] || "m")[0];
    total += n * (u === "d" ? 86400 : u === "h" ? 3600 : u === "s" ? 1 : 60);
    any = true;
    rest = rest.replace(m[0], "");
  }
  return any && !rest.trim() ? Math.round(total) : 0;
}

async function tmLoad() {
  try { TM.list = (await call("timers_list")) || []; } catch { TM.list = TM.list || []; }
  if (!TM.seen) TM.seen = new Set(TM.list.filter((t) => tmDone(t)).map((t) => t.id + ":" + t.ends_at));
  return TM.list;
}
function tmWire(onChange) {
  if (TM.wired) return;
  TM.wired = true;
  tmLoad().then(() => onChange && onChange());
  api.listen?.("timers", (e) => { TM.list = e.payload || []; onChange && onChange(); });
}
async function tmAdd(name, seconds) {
  try { TM.list = await call("timer_add", { name, seconds }); return true; }
  catch (e) { toast(String(e), "error"); return false; }
}
async function tmAct(id, act) {
  try { TM.list = await call("timer_act", { id, act }); }
  catch (e) { toast(String(e), "error"); }
}
// Timers that finished since last time: each is reported once per window.
function tmNewlyDone() {
  if (!TM.list || !TM.seen) return [];
  const now = tmNow(), out = [];
  for (const t of TM.list) {
    const key = t.id + ":" + t.ends_at;
    if (tmDone(t, now) && !TM.seen.has(key)) { TM.seen.add(key); out.push(t); }
  }
  return out;
}
// Running first (soonest first), then paused, then finished.
function tmSorted(list = TM.list || []) {
  const now = tmNow();
  const rank = (t) => (tmDone(t, now) ? 2 : tmPaused(t) ? 1 : 0);
  return list.slice().sort((a, b) => rank(a) - rank(b) || tmLeft(a, now) - tmLeft(b, now));
}

// ---- Counters ----------------------------------------------------------------
// Your own counters: tap + each time you finish a run of something.
const CNT = { list: null, wired: false };
async function ctLoad() {
  try { CNT.list = (await call("counters_list")) || []; } catch { CNT.list = CNT.list || []; }
  return CNT.list;
}
function ctWire(onChange) {
  if (CNT.wired) return;
  CNT.wired = true;
  ctLoad().then(() => onChange && onChange());
  api.listen?.("counters", (e) => { CNT.list = e.payload || []; onChange && onChange(); });
}
async function ctAdd(name, goal) {
  try { CNT.list = await call("counter_add", { name, goal: goal || null }); return true; }
  catch { return false; }
}
async function ctAct(id, act) {
  try { CNT.list = await call("counter_act", { id, act }); } catch {}
}
async function ctEdit(id, name, goal) {
  try { CNT.list = await call("counter_edit", { id, name, goal: goal || null }); return true; } catch { return false; }
}
// "12", or "12/25" with a goal.
const ctShown = (c) => (c.goal ? `${c.count}/${c.goal}` : String(c.count));
// A goal typed in: a whole number above 0, or none.
const ctGoal = (text) => { const n = Math.floor(Number(String(text || "").replace(/[, ]/g, ""))); return n > 0 ? n : null; };
// How long one usually takes: the middle gap between the last few +, leaving out
// breaks of over 3 hours (logging off for the night is not a slow run).
function ctTypical(c) {
  const t = (c.taps || []).slice(-11), gaps = [];
  for (let i = 1; i < t.length; i++) { const g = (t[i] - t[i - 1]) / 1000; if (g > 0 && g < 3 * 3600) gaps.push(g); }
  if (gaps.length < 2) return null;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}
// "Last one 12 min ago · about 14 min each · 5 today"
function ctInfo(c, now = Date.now()) {
  const t = c.taps || [], last = t[t.length - 1];
  if (!c.count || !last) return [c.goal ? `Goal: ${c.goal}` : "Tap + each time you finish one"];
  const ago = Math.max(0, Math.round((now - last) / 1000));
  const typ = ctTypical(c);
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const today = t.filter((x) => x >= day.getTime()).length;
  return [
    ago < 60 ? "Last one just now" : `Last one ${tmLength(ago < 3600 ? Math.round(ago / 60) * 60 : Math.round(ago / 600) * 600)} ago`,
    typ ? `About ${tmLength(typ < 3600 ? Math.max(60, Math.round(typ / 60) * 60) : Math.round(typ / 300) * 300)} each` : "",
    today && today !== c.count ? `${today} today` : "",
  ];
}

// ---- Calculator -------------------------------------------------------------
// + − × ÷, brackets and %, and the way numbers are written in the game:
// 1,250,000 · 1.2M · 850k · 2b. "a + 10%" adds 10% of a; "50%" alone is 0.5.
function calcEval(src) {
  const s = String(src || "").replace(/[−–]/g, "-").replace(/[×x✕]/gi, "*").replace(/÷/g, "/");
  let i = 0;
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const peek = () => { ws(); return s[i]; };
  const fail = () => { throw new Error("bad"); };
  function number() {
    ws();
    const m = /^(\d[\d,\s]*(?:\.\d*)?|\.\d+)/.exec(s.slice(i));
    if (!m) fail();
    let txt = m[1].trimEnd();
    i += txt.length;
    if (/,/.test(txt) && !/^\d{1,3}(,\d{3})*(\.\d*)?$/.test(txt.replace(/\s/g, ""))) fail();
    let v = parseFloat(txt.replace(/[,\s]/g, ""));
    ws();
    const u = (s[i] || "").toLowerCase();
    if (u === "k" || u === "m" || u === "b") { v *= u === "k" ? 1e3 : u === "m" ? 1e6 : 1e9; i++; }
    return v;
  }
  function primary() {
    const c = peek();
    if (c === "(") { i++; const v = expr(); if (peek() !== ")") fail(); i++; return v; }
    return number();
  }
  // A factor may end in %, which makes it a share of what came before.
  function factor() {
    const c = peek();
    if (c === "-") { i++; const f = factor(); return { v: -f.v, pct: f.pct }; }
    if (c === "+") { i++; return factor(); }
    const v = primary();
    if (peek() === "%") { i++; return { v: v / 100, pct: true }; }
    return { v, pct: false };
  }
  function term() {
    let f = factor(), v = f.v, pct = f.pct;
    for (;;) {
      const c = peek();
      if (c !== "*" && c !== "/") break;
      i++;
      const g = factor();
      if (c === "*") v *= g.v; else { if (g.v === 0) throw new Error("zero"); v /= g.v; }
      pct = false;
    }
    return { v, pct };
  }
  function expr() {
    let { v } = term();
    for (;;) {
      const c = peek();
      if (c !== "+" && c !== "-") break;
      i++;
      const t = term();
      const add = t.pct ? v * t.v : t.v;
      v = c === "+" ? v + add : v - add;
    }
    return v;
  }
  const v = expr();
  if (peek() !== undefined) fail();
  if (!isFinite(v)) fail();
  return v;
}
// What to show: the answer, or null while the sum isn't finished.
function calcTry(src) {
  try { return { v: calcEval(src) }; }
  catch (e) { return { err: e.message === "zero" ? "Can't divide by zero" : null }; }
}
function calcFmt(v) {
  if (v == null || !isFinite(v)) return "—";
  const abs = Math.abs(v);
  const dp = abs >= 1e6 ? 0 : abs >= 100 ? 2 : 6;
  return v.toLocaleString("en-US", { maximumFractionDigits: dp });
}
// 1.25M, 850k: for the line under the answer.
function calcShort(v) {
  const a = Math.abs(v);
  if (a < 10000) return "";
  const [d, u] = a >= 1e9 ? [1e9, "B"] : a >= 1e6 ? [1e6, "M"] : [1e3, "k"];
  return (v < 0 ? "−" : "") + (a / d).toLocaleString("en-US", { maximumFractionDigits: 2 }) + u;
}
const CALC_KEYS = [["C", "clear"], ["(", "("], [")", ")"], ["÷", "÷"], ["7"], ["8"], ["9"], ["×", "×"], ["4"], ["5"], ["6"], ["−", "−"], ["1"], ["2"], ["3"], ["+", "+"], ["k", "k"], ["0"], [".", "."], ["%", "%"], ["M", "M"], ["⌫", "back"], ["=", "eq"]];
// Apply a key to an expression: returns the new expression (and the answer on =).
function calcKey(expr, k) {
  if (k === "clear") return { expr: "" };
  if (k === "back") return { expr: expr.slice(0, -1) };
  if (k === "eq") { const r = calcTry(expr); return r.v != null ? { expr: calcPlain(r.v), done: r.v, from: expr } : { expr }; }
  return { expr: (expr + k).slice(0, 200) };
}
// An answer as something you can keep typing after.
const calcPlain = (v) => String(Math.round(v * 1e6) / 1e6);

function calcHistory() {
  try { return JSON.parse(localStorage.getItem("bastion.calcHistory") || "[]"); } catch { return []; }
}
function calcRemember(from, v) {
  try {
    const h = calcHistory().filter((x) => x.from !== from);
    h.unshift({ from, v });
    localStorage.setItem("bastion.calcHistory", JSON.stringify(h.slice(0, 12)));
  } catch {}
}

// ---- Pilot › Timers & Calculator page ----------------------------------------
const TP = { name: "", len: "", expr: "", scu: "", cscu: "", earn: "", time: "", total: "", costs: "", crew: "" };

function toolsPage() {
  tmWire(() => { if (S.page === "tools") toolsRedrawTimers(); });
  ctWire(() => { if (S.page === "tools") toolsRedrawCounters(); });
  const wrap = el("div", { class: "tools" },
    head("Timers & Calculator", "Your own countdowns and counters, and a calculator that understands 1.2M and 850k. Timers keep going with Bastion in the background; the overlay tells you when one ends."),
    el("div", { class: "tools-grid" },
      el("div", { class: "tools-right" },
        el("section", { class: "card tools-timers" }, toolsTimersCard()),
        el("section", { class: "card tools-counters" }, toolsCountersCard())),
      el("div", { class: "tools-right" },
        el("section", { class: "card tools-calc" }, toolsCalcCard()),
        el("section", { class: "card tools-help" }, toolsHelpersCard()))));
  return wrap;
}

// Timers -----------------------------------------------------------------------
function toolsTimersCard() {
  const name = el("input", { type: "text", maxlength: "40", placeholder: "What's it for? (Hangar mission)", "aria-label": "Timer name", value: TP.name, oninput: (e) => { TP.name = e.target.value; } });
  const len = el("input", { type: "text", class: "tools-len", placeholder: "25 or 1h30", "aria-label": "How long (a number is minutes; 1h30, 90s and 1:30:00 work too)", value: TP.len,
    oninput: (e) => { TP.len = e.target.value; setKids(hint, toolsLenHint()); }, onkeydown: (e) => { if (e.key === "Enter") start(); } });
  name.onkeydown = (e) => { if (e.key === "Enter") len.focus(); };
  const hint = el("div", { class: "muted tools-hint" }, toolsLenHint());
  const go = async (secs, label) => {
    if (await tmAdd(label || TP.name || "", secs)) { TP.name = ""; TP.len = ""; uiSound?.("saved"); toolsRedrawTimers(); }
  };
  const start = () => {
    const secs = tmParse(TP.len);
    if (!secs) { toast("How long? Type minutes (25) or 1h30, 90s or 1:30:00", "error"); len.focus(); return; }
    go(secs);
  };
  return [
    el("h3", { class: "tools-h" }, "Timers"),
    el("div", { class: "tools-add" }, name, len, el("button", { class: "primary", onclick: start }, "Start")),
    hint,
    el("div", { class: "tools-presets", role: "group", "aria-label": "Quick timers" },
      el("span", { class: "muted" }, "Quick:"),
      [[300, "5 min"], [600, "10 min"], [900, "15 min"], [1800, "30 min"], [3600, "1 h"]].map(([s, l]) =>
        el("button", { class: "chip", onclick: () => go(s, TP.name || l) }, l))),
    el("div", { class: "tools-list", id: "tools-list" }, toolsTimerRows()),
  ];
}
function toolsLenHint() {
  const secs = tmParse(TP.len);
  return TP.len.trim() ? (secs ? tmJoin(tmLength(secs), `Ends at ${new Date(Date.now() + secs * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`) : "Type minutes (25) or 1h30, 90s or 1:30:00") : "A number on its own is minutes";
}
function toolsTimerRows() {
  const list = tmSorted();
  if (TM.list == null) return el("div", { class: "muted tools-empty" }, "Loading…");
  if (!list.length) return el("div", { class: "muted tools-empty" }, "No timers yet. Start one above, or from the touch screen's Timers panel.");
  const now = tmNow();
  const anyDone = list.some((t) => tmDone(t, now));
  return [
    ...list.map((t) => {
      const done = tmDone(t, now), paused = tmPaused(t), left = tmLeft(t, now);
      const pct = done ? 100 : Math.max(0, Math.min(100, 100 - (left / t.total_s) * 100));
      const ends = t.ends_at && !done ? `Ends at ${new Date(t.ends_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "";
      return el("div", { class: "tools-t" + (done ? " done" : paused ? " paused" : "") },
        el("div", { class: "tools-t-top" },
          el("span", { class: "tools-t-name", "data-no-tr": "" }, t.name),
          el("span", { class: "tools-t-left num", "data-tm": t.id }, done ? "Done" : tmClock(left))),
        el("div", { class: "tools-bar" }, el("i", { "data-tm-bar": t.id, style: `width:${pct}%` })),
        el("div", { class: "tools-t-foot" },
          el("span", { class: "muted", "data-tm-sub": t.id }, done ? tmJoin(tmLength(t.total_s), "finished") : paused ? tmJoin("Paused", tmLength(t.total_s)) : tmJoin(tmLength(t.total_s), ends)),
          el("span", { class: "tools-t-acts" },
            done ? null : el("button", { class: "small", onclick: () => tmAct(t.id, paused ? "resume" : "pause").then(toolsRedrawTimers) }, paused ? "Resume" : "Pause"),
            el("button", { class: "small", onclick: () => tmAct(t.id, "restart").then(toolsRedrawTimers) }, "Restart"),
            el("button", { class: "small x", "aria-label": `Remove ${t.name}`, title: "Remove", onclick: () => tmAct(t.id, "remove").then(toolsRedrawTimers) }, "✕"))));
    }),
    anyDone ? el("button", { class: "link tools-clear", onclick: () => tmAct("", "clear_done").then(toolsRedrawTimers) }, "Clear finished timers") : null,
  ];
}
function toolsRedrawTimers() {
  const box = document.getElementById("tools-list");
  if (box) setKids(box, toolsTimerRows());
}
// Each second: the clocks and bars, without redrawing the page (typing stays put).
function toolsTick() {
  if (S.page !== "tools") return;
  // "Last one 12 min ago" moves on each half minute (not while editing one).
  const half = Math.floor(Date.now() / 30000);
  if (CNT.list?.length && CNT.half !== half && !CTP.editing) { CNT.half = half; toolsRedrawCounters(); }
  if (!TM.list) return;
  const now = tmNow();
  let changed = false;
  for (const t of TM.list) {
    const n = document.querySelector(`[data-tm="${t.id}"]`);
    if (!n) continue;
    const done = tmDone(t, now);
    if (done !== n.closest(".tools-t").classList.contains("done")) { changed = true; continue; }
    if (done || tmPaused(t)) continue;
    const left = tmLeft(t, now);
    n.textContent = tmClock(left);
    const b = document.querySelector(`[data-tm-bar="${t.id}"]`);
    if (b) b.style.width = `${Math.max(0, Math.min(100, 100 - (left / t.total_s) * 100))}%`;
  }
  if (changed) toolsRedrawTimers();
}

// Counters ---------------------------------------------------------------------
const CTP = { name: "", goal: "", editing: null, eName: "", eGoal: "" };
function toolsCountersCard() {
  const name = el("input", { type: "text", maxlength: "40", placeholder: "What are you counting? (Hauling run)", "aria-label": "Counter name", value: CTP.name, oninput: (e) => { CTP.name = e.target.value; } });
  const goal = el("input", { type: "text", inputmode: "numeric", class: "tools-len", placeholder: "Goal", "aria-label": "Goal (leave empty for none)", value: CTP.goal, oninput: (e) => { CTP.goal = e.target.value; } });
  const add = async () => {
    if (await ctAdd(CTP.name, ctGoal(CTP.goal))) { CTP.name = ""; CTP.goal = ""; name.value = ""; goal.value = ""; uiSound?.("saved"); toolsRedrawCounters(); }
  };
  name.onkeydown = (e) => { if (e.key === "Enter") add(); };
  goal.onkeydown = (e) => { if (e.key === "Enter") add(); };
  return [
    el("h3", { class: "tools-h" }, "Counters"),
    el("div", { class: "tools-add" }, name, goal, el("button", { class: "primary", onclick: add }, "Add")),
    el("div", { class: "muted tools-hint" }, "Count runs of the same mission, boxes delivered, bounties done. A goal is optional."),
    el("div", { class: "tools-list", id: "tools-ctr" }, toolsCounterRows()),
  ];
}
function toolsCounterRows() {
  if (CNT.list == null) return el("div", { class: "muted tools-empty" }, "Loading…");
  if (!CNT.list.length) return el("div", { class: "muted tools-empty" }, "No counters yet. Add one above, or from the ring dock's Counters ring.");
  const now = Date.now();
  return CNT.list.map((c) => {
    const redraw = () => toolsRedrawCounters();
    if (CTP.editing === c.id) {
      const n = el("input", { type: "text", maxlength: "40", value: CTP.eName, "aria-label": "Counter name", oninput: (e) => { CTP.eName = e.target.value; } });
      const g = el("input", { type: "text", inputmode: "numeric", class: "tools-len", placeholder: "Goal", value: CTP.eGoal, "aria-label": "Goal (leave empty for none)", oninput: (e) => { CTP.eGoal = e.target.value; } });
      const save = async () => { if (await ctEdit(c.id, CTP.eName, ctGoal(CTP.eGoal))) { CTP.editing = null; redraw(); } };
      for (const i of [n, g]) i.onkeydown = (e) => { if (e.key === "Enter") save(); if (e.key === "Escape") { CTP.editing = null; redraw(); } };
      setTimeout(() => n.focus(), 0);
      return el("div", { class: "tools-t tools-c editing" },
        el("div", { class: "tools-add" }, n, g, el("button", { class: "primary small", onclick: save }, "Save"), el("button", { class: "small", onclick: () => { CTP.editing = null; redraw(); } }, "Cancel")));
    }
    const pct = c.goal ? Math.min(100, (c.count / c.goal) * 100) : null, met = c.goal && c.count >= c.goal;
    return el("div", { class: "tools-t tools-c" + (met ? " done" : "") },
      el("div", { class: "tools-t-top" },
        el("span", { class: "tools-t-name", "data-no-tr": "" }, c.name),
        el("span", { class: "tools-c-btns" },
          el("button", { class: "small tools-c-minus", "aria-label": `One less ${c.name}`, title: "Take one back", disabled: c.count <= 0 ? "" : null, onclick: () => ctAct(c.id, "minus").then(redraw) }, "−"),
          el("span", { class: "tools-t-left num", "data-no-tr": "" }, ctShown(c)),
          el("button", { class: "primary tools-c-plus", "aria-label": `One more ${c.name}`, title: "One more", onclick: () => ctAct(c.id, "plus").then(() => { uiSound?.("click"); redraw(); }) }, "+"))),
      pct != null ? el("div", { class: "tools-bar" }, el("i", { style: `width:${pct}%` })) : null,
      el("div", { class: "tools-t-foot" },
        el("span", { class: "muted" }, met ? tmJoin("Goal reached", ...ctInfo(c, now).slice(1)) : tmJoin(...ctInfo(c, now))),
        el("span", { class: "tools-t-acts" },
          el("button", { class: "small", onclick: () => { CTP.editing = c.id; CTP.eName = c.name; CTP.eGoal = c.goal ? String(c.goal) : ""; redraw(); } }, "Edit"),
          c.count ? el("button", { class: "small", onclick: () => { if (confirmTwice(c.id)) ctAct(c.id, "reset").then(redraw); else redraw(); } }, CNT.armed === c.id ? "Sure? Reset" : "Reset") : null,
          el("button", { class: "small x", "aria-label": `Remove ${c.name}`, title: "Remove", onclick: () => { if (confirmTwice(c.id + ":x")) ctAct(c.id, "remove").then(redraw); else redraw(); } }, CNT.armed === c.id + ":x" ? "Sure?" : "✕"))));
  });
}
// Reset and remove need a second click within 4 s (no dialogs over the game).
function confirmTwice(key) {
  if (CNT.armed === key) { CNT.armed = null; return true; }
  CNT.armed = key;
  clearTimeout(CNT.armTimer);
  CNT.armTimer = setTimeout(() => { CNT.armed = null; if (typeof toolsRedrawCounters === "function") toolsRedrawCounters(); if (typeof dkPaint === "function") dkPaint(true); }, 4000);
  return false;
}
function toolsRedrawCounters() {
  const box = document.getElementById("tools-ctr");
  if (box) setKids(box, toolsCounterRows());
}

// Calculator -------------------------------------------------------------------
function toolsCalcCard() {
  const out = el("div", { class: "tools-out num", "aria-live": "polite" });
  const outSub = el("div", { class: "tools-out-sub muted" });
  const hist = el("div", { class: "tools-hist" });
  const input = el("input", { type: "text", class: "tools-expr num", value: TP.expr, placeholder: "1.2M ÷ 4 + 10%", "aria-label": "Sum", spellcheck: "false", autocomplete: "off",
    oninput: (e) => { TP.expr = e.target.value; show(); },
    onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); press("eq"); } else if (e.key === "Escape") { press("clear"); } } });
  const show = () => {
    const r = calcTry(TP.expr);
    out.textContent = r.v != null ? calcFmt(r.v) : TP.expr.trim() ? (r.err || "…") : "0";
    out.classList.toggle("err", !!r.err);
    outSub.textContent = r.v != null ? calcShort(r.v) : "";
  };
  const drawHist = () => setKids(hist, calcHistory().slice(0, 6).map((h) =>
    el("button", { class: "tools-h-row", title: "Use this", onclick: () => { TP.expr = calcPlain(h.v); input.value = TP.expr; show(); input.focus(); } },
      el("span", { class: "muted" }, h.from + " ="), el("b", { class: "num" }, calcFmt(h.v)))));
  const press = (k) => {
    const r = calcKey(TP.expr, k);
    if (r.done != null) { calcRemember(r.from, r.done); drawHist(); }
    TP.expr = r.expr; input.value = TP.expr; show();
    input.focus();
  };
  show(); drawHist();
  return [
    el("h3", { class: "tools-h" }, "Calculator"),
    input, out, outSub,
    el("div", { class: "tools-keys" }, CALC_KEYS.map(([label, k]) =>
      el("button", { class: "tools-key" + (k === "eq" ? " eq primary" : /[÷×−+%]/.test(label) ? " op" : k === "clear" || k === "back" ? " fn" : ""), "aria-label": { clear: "Clear", back: "Delete", eq: "Equals", k: "Thousand", M: "Million" }[k] || label,
        onclick: () => press(k || label) }, label))),
    el("div", { class: "muted tools-hint" }, "Type or tap. Write 1.2M or 850k for millions and thousands; 10% after + or − is 10% of the number before."),
    hist,
  ];
}

// Star Citizen helpers ---------------------------------------------------------
function toolsHelpersCard() {
  const num = (v) => { const r = calcTry(v); return r.v != null ? r.v : null; };
  const field = (key, label, ph, after) => el("label", { class: "tools-f" }, el("span", {}, label),
    el("input", { type: "text", inputmode: "decimal", class: "num", placeholder: ph, value: TP[key], oninput: (e) => { TP[key] = e.target.value; after(); } }));
  // Cargo
  const scuIn = el("input", { type: "text", inputmode: "decimal", class: "num", placeholder: "32", value: TP.scu, "aria-label": "SCU" });
  const cscuIn = el("input", { type: "text", inputmode: "decimal", class: "num", placeholder: "3,200", value: TP.cscu, "aria-label": "cSCU" });
  scuIn.oninput = () => { TP.scu = scuIn.value; const v = num(TP.scu); TP.cscu = v != null ? calcPlain(v * 100) : ""; cscuIn.value = TP.cscu ? calcFmt(+TP.cscu) : ""; };
  cscuIn.oninput = () => { TP.cscu = cscuIn.value; const v = num(TP.cscu); TP.scu = v != null ? calcPlain(v / 100) : ""; scuIn.value = TP.scu ? calcFmt(+TP.scu) : ""; };
  // aUEC an hour
  const rate = el("div", { class: "tools-res" });
  const drawRate = () => {
    const a = num(TP.earn), s = tmParse(TP.time);
    setKids(rate, a != null && s ? [el("b", { class: "num" }, `${calcFmt(Math.round(a / (s / 3600)))} aUEC`), el("span", { class: "muted" }, " an hour")] : el("span", { class: "muted" }, "Amount and time, e.g. 450k in 1h30"));
  };
  const useSession = () => {
    const se = S.state?.session || {}, net = S.state?.session_net;
    const start = se.started_at ? new Date(se.started_at).getTime() : null;
    const end = se.live ? Date.now() : se.last_at ? new Date(se.last_at).getTime() : null;
    if (net == null || !start || !end) { toast("No session to use yet", "error"); return; }
    const mins = Math.max(1, Math.round((end - start) / 60000));
    TP.earn = calcPlain(net); TP.time = `${Math.floor(mins / 60)}h${mins % 60}`;
    render();
  };
  // Split
  const split = el("div", { class: "tools-res" });
  const drawSplit = () => {
    const t = num(TP.total), c = num(TP.costs) || 0, n = Math.floor(num(TP.crew) || 0);
    if (t == null || n < 1) { setKids(split, el("span", { class: "muted" }, "Total, costs (fuel, repairs, refinery) and how many people")); return; }
    const each = Math.floor((t - c) / n), left = Math.round(t - c - each * n);
    setKids(split, el("b", { class: "num" }, `${calcFmt(each)} aUEC`), el("span", { class: "muted" }, ` each for ${n}${left > 0 ? ` · ${calcFmt(left)} left over` : ""}`));
  };
  drawRate(); drawSplit();
  return [
    el("h3", { class: "tools-h" }, "Star Citizen helpers"),
    el("div", { class: "tools-sec" },
      el("div", { class: "tools-sec-h" }, "Cargo units"),
      el("div", { class: "tools-row" }, el("label", { class: "tools-f" }, el("span", {}, "SCU"), scuIn), el("span", { class: "tools-eq", "aria-hidden": "true" }, "⇄"), el("label", { class: "tools-f" }, el("span", {}, "cSCU"), cscuIn)),
      el("div", { class: "muted tools-hint" }, "1 SCU = 100 cSCU.")),
    el("div", { class: "tools-sec" },
      el("div", { class: "tools-sec-h" }, "aUEC an hour", el("button", { class: "link", style: "margin-left:auto", onclick: useSession }, "Use this session")),
      el("div", { class: "tools-row" }, field("earn", "Made", "450k", drawRate), field("time", "Time", "1h30", drawRate)),
      rate),
    el("div", { class: "tools-sec" },
      el("div", { class: "tools-sec-h" }, "Split between the crew"),
      el("div", { class: "tools-row three" }, field("total", "Total", "2.7M", drawSplit), field("costs", "Costs", "150k", drawSplit), field("crew", "People", "6", drawSplit)),
      split),
  ];
}

"use strict";
// ---------------------------------------------------------------------------
// RS scanning: what a radar signature number means.
// - Mining codex › RS calculator: type a signature, see what the rocks are.
// - Mining codex › Scan log: every scan, read or typed.
// - Settings › Mining › RS scanning: the scan window and where results go.
// The scan window itself is read by the app (src-tauri/src/rsscan.rs); results
// come to every window as a core "rs_scan" event. Loaded before app.js.
// Signature values come from the Star Citizen Wiki, credited where shown.
// ---------------------------------------------------------------------------
const RS = { table: null, loading: null, q: "", res: null, log: null, last: null, lastAt: 0, unreadable: false };
const RS_CREDIT = "Signature values: Star Citizen Wiki";

const rsFmt = (n) => Number(n || 0).toLocaleString("en-US");
const rsName = (m) => (m ? `${m.short} ×${m.rocks}` : "");
const rsOff = (m) => (m.off === 0 ? "Exact" : `Off by ${rsFmt(Math.abs(m.off))}`);

// The table, from the app's copy; looked up on the wiki when it's empty or old.
async function rsLoad(force = false) {
  if (RS.loading && !force) return RS.loading;
  RS.loading = (async () => {
    RS.table = await call("rs_table").catch(() => RS.table || { sigs: [] });
    const old = !RS.table.sigs?.length || force;
    if (old || Object.keys(RS.table.sources || {}).length === 0) {
      try { RS.table = await call("rs_refresh", { force }); } catch (e) { if (force || !RS.table.sigs?.length) RS.error = String(e); }
    } else {
      call("rs_refresh", { force: false }).then((t) => { RS.table = t; }).catch(() => {}); // where you are now, quietly
    }
    return RS.table;
  })();
  try { return await RS.loading; } finally { RS.loading = null; }
}

// A result for show: big name, line under it, and a tag.
function rsResultView(res, big = true) {
  if (!res) return el("div", { class: "faint" }, "Type the number from the HUD.");
  const b = res.best;
  if (!b) return el("div", { class: "rs-none" }, el("b", {}, `No match for ${rsFmt(res.value)}`),
    el("div", { class: "faint" }, res.known ? "Check the number. It may be a material Bastion hasn't got a value for yet." : "Bastion has no signature values yet. Check your internet connection, then Refresh."));
  return el("div", { class: "rs-best" },
    el("div", { class: "grow" }, el("div", { class: big ? "rs-big mono" : "mono", style: big ? "" : "font-weight:700" }, rsName(b).toUpperCase() + (b.exact ? "" : "?")),
      el("div", { class: "faint" }, `${b.rocks} ${b.kind === "salvage" ? "piece" : "rock"}${b.rocks === 1 ? "" : "s"} · ${rsFmt(b.each)} each · ${b.name}`)),
    el("span", { class: "badge " + (b.exact ? "green" : "amber") }, rsOff(b)));
}

function rsOthersView(res) {
  const o = (res && res.others) || [];
  if (!o.length) return null;
  return el("div", { class: "rs-others" }, el("div", { class: "label" }, res.best ? "Other close ones" : "Closest"),
    o.map((m) => el("div", { class: "rs-row" }, el("span", {}, rsName(m)), el("span", { class: "mono faint" }, `${rsFmt(m.total)} · ${m.off > 0 ? "+" : "−"}${rsFmt(Math.abs(m.off))}`))));
}

// Mining codex › RS calculator
function rsCalcView() {
  const out = el("div", { class: "rs-res", "aria-live": "polite" });
  const others = el("div", {});
  const draw = () => { setKids(out, rsResultView(RS.res)); setKids(others, rsOthersView(RS.res)); };
  let t = 0;
  const run = async (keep) => {
    const v = parseInt(String(RS.q).replace(/[^0-9]/g, ""), 10);
    if (!v) { RS.res = null; return draw(); }
    if (!RS.table) await rsLoad();
    RS.res = keep ? await call("rs_typed", { value: v }) : await call("rs_match", { value: v });
    draw();
    if (keep) { RS.log = null; toast(`Added to the Scan log: ${rsFmt(v)}${RS.res.best ? " · " + rsName(RS.res.best) : ""}`); }
  };
  const input = el("input", { class: "rs-q mono", inputmode: "numeric", autocomplete: "off", placeholder: "e.g. 17080", value: RS.q, "aria-label": "Signature (RS) from the HUD",
    oninput: (e) => { RS.q = e.target.value; clearTimeout(t); t = setTimeout(() => run(false), 120); },
    onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); run(true); } } });
  const ex = (v) => el("button", { class: "small ghost mono", onclick: () => { RS.q = String(v); input.value = rsFmt(v); run(false); } }, rsFmt(v));
  const ref = el("div", {});
  const drawRef = () => {
    const sigs = (RS.table?.sigs || []).filter((s) => s.kind !== "salvage").slice(0, 40);
    if (!sigs.length) return setKids(ref, el("div", { class: "faint" }, RS.error || "Loading signature values from the Star Citizen Wiki…"));
    setKids(ref, el("div", { class: "tbl-wrap" }, el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Material"), [1, 2, 3, 4, 5, 6].map((k) => el("th", { class: "num" }, `×${k}`)))),
      el("tbody", {}, sigs.map((s) => el("tr", {}, el("td", {}, el("b", {}, s.name.split(" (")[0]), el("div", { class: "faint", style: "font-size:calc(11.5px * var(--ts, 1))" }, s.kind === "roc" ? "ROC" : s.kind === "hand" ? "Hand" : "Ship")),
        [1, 2, 3, 4, 5, 6].map((k) => el("td", { class: "num mono" + (k > 1 ? " faint" : "") }, rsFmt(s.signature * k)))))))));
  };
  if (!RS.table) rsLoad().then(() => { drawRef(); if (RS.q) run(false); });
  else if (RS.q) run(false);
  draw(); drawRef();
  return el("div", { class: "rs-calc" },
    el("div", { class: "card" },
      el("label", { class: "label", for: "rs-q" }, "Signature (RS)"),
      (input.id = "rs-q", input),
      el("div", { class: "row", style: "gap:6px;flex-wrap:wrap;margin-top:8px;align-items:center" }, el("span", { class: "faint" }, "Examples:"), ex(17080), ex(8600), ex(12840)),
      el("div", { style: "margin-top:14px" }, out), others,
      el("div", { class: "row", style: "gap:8px;margin-top:14px;flex-wrap:wrap" },
        el("button", { class: "primary", onclick: () => run(true) }, "Add to Scan log"),
        el("span", { class: "faint", style: "align-self:center" }, "or press Enter"))),
    el("div", { class: "card" },
      el("div", { class: "row", style: "justify-content:space-between;align-items:baseline" }, el("h3", { style: "margin:0" }, "Signatures · 1 to 6 rocks"),
        el("button", { class: "small ghost", onclick: async (e) => { e.target.disabled = true; RS.error = null; await rsLoad(true); drawRef(); e.target.disabled = false; } }, "Refresh")),
      el("p", { class: "faint", style: "margin:6px 0 10px" }, "A signature is one rock's value times the number of rocks: 17,080 is Iron 4,270 × 4. Values are looked up for where you play, so more appear as you go."),
      ref,
      el("div", { class: "faint", style: "margin-top:8px;font-size:calc(12px * var(--ts, 1))" }, RS_CREDIT)));
}

// Mining codex › Scan log
function rsLogView() {
  const box = el("div", {}, el("div", { class: "empty" }, "Loading…"));
  const draw = () => {
    const log = RS.log || [];
    if (!log.length) return setKids(box, el("div", { class: "empty" }, "No scans yet. Scan in game with the scan window set up, or type one in the RS calculator."));
    const found = {};
    log.forEach((r) => { if (r.best && r.best.exact) found[r.best.short] = (found[r.best.short] || 0) + r.best.rocks; });
    const top = Object.entries(found).sort((a, b) => b[1] - a[1])[0];
    setKids(box,
      el("div", { class: "row", style: "justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px" },
        el("span", { class: "faint" }, `${log.length} scan${log.length === 1 ? "" : "s"}${top ? ` · most found: ${top[0]} (${top[1]})` : ""}`),
        el("div", { class: "row", style: "gap:6px" },
          el("button", { class: "small ghost", onclick: () => { navigator.clipboard?.writeText(log.map((r) => [new Date(r.at * 1000).toLocaleString(), r.value, r.best ? rsName(r.best) : "", r.best ? rsOff(r.best) : "", r.place || ""].join("\t")).join("\n")); toast("Copied the Scan log"); } }, "Copy"),
          el("button", { class: "small ghost", onclick: async () => { if (!confirm("Clear the whole Scan log?")) return; await call("rs_clear_log"); RS.log = []; draw(); toast("Scan log cleared"); } }, "Clear"))),
      el("div", { class: "tbl-wrap", style: "margin-top:8px" }, el("table", {},
        el("thead", {}, el("tr", {}, el("th", {}, "When"), el("th", { class: "num" }, "RS"), el("th", {}, "Match"), el("th", {}, ""), el("th", {}, "Where"), el("th", {}, "How"))),
        el("tbody", {}, log.slice(0, 200).map((r) => el("tr", {},
          el("td", { class: "mono faint" }, new Date(r.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })),
          el("td", { class: "num mono" }, rsFmt(r.value)),
          el("td", {}, r.best ? el("b", {}, rsName(r.best) + (r.best.exact ? "" : "?")) : el("span", { class: "faint" }, "No match")),
          el("td", {}, r.best ? el("span", { class: r.best.exact ? "pos" : "warn" }, rsOff(r.best)) : ""),
          el("td", { class: "faint" }, r.place || ""),
          el("td", { class: "faint" }, r.source === "screen" ? "Scan window" : "Typed")))))));
  };
  call("rs_log").then((l) => { RS.log = l || []; draw(); }).catch(() => { RS.log = []; draw(); });
  return el("div", { class: "card" }, box, el("div", { class: "faint", style: "margin-top:8px;font-size:calc(12px * var(--ts, 1))" }, RS_CREDIT));
}

// Settings › Mining › RS scanning
function rsSettingsGroup(s, commit) {
  s.rs_scan = s.rs_scan || {};
  const r = s.rs_scan;
  const swR = (key, label, def) => switchEl(r[key] ?? def, label, (v) => { r[key] = v; commit(label); });
  const regions = Object.entries(r.regions || {});
  const monSel = el("select", { "aria-label": "Display to pick the scan window on" }, el("option", { value: "" }, "Main display"));
  call("list_monitors").then((mons) => setKids(monSel, el("option", { value: "" }, "Main display"), mons.map((m) => el("option", { value: m.id }, monLabel(m))))).catch(() => {});
  const where = (k) => { const size = k.split("@")[1]; return size ? size.replace("x", " × ") : k; };
  return sgroup("RS scanning · Beta", [
    el("div", { class: "banner", style: "margin:8px 12px" }, el("b", {}, "Beta. "),
      "RS scanning is still being tuned. It reads most scans, but it can misread a number now and then, and some ships' scanners are harder to read than others. If it gets one wrong, send a bug report from Bastion: it includes pictures of your scan window, which is how it gets better."),
    srow("Read the scan window", swR("read_screen", "Read the scan window", false),
      "While your seat is in Scanning and the ship is in NAV or SCM, Bastion reads just the small frame over the HUD's signature number (Windows text recognition) and says what the rocks are. Off: type signatures in the Mining codex's RS calculator instead"),
    regions.length && !r.read_screen ? el("div", { class: "banner warn", style: "margin:8px 12px" }, "Your scan window is saved but reading is off, so scans aren't read. ",
      el("button", { class: "small primary", onclick: () => { r.read_screen = true; commit("Read the scan window"); render(); } }, "Turn reading on")) : null,
    srow("Scan window", el("div", { class: "row", style: "gap:6px;flex-wrap:wrap" }, monSel,
      el("button", { class: "primary", onclick: () => call("rs_pick_start", { monitor: monSel.value }).catch((e) => toast(String(e), "error")) }, "Pick the area…")),
      "Shows a still of that display: drag the frame over the signature readout and Bastion checks it can read it. You set it once for each screen size"),
    srow("Saved for", regions.length ? el("div", { class: "row", style: "gap:6px;flex-wrap:wrap" }, regions.map(([k]) => el("span", { class: "badge" }, where(k),
      el("button", { class: "link", style: "margin-left:6px", "aria-label": `Forget the scan window for ${where(k)}`, onclick: (e) => { const b = e.currentTarget.closest(".badge"); delete r.regions[k]; commit("Scan window forgotten"); b?.remove(); } }, "✕")))) : el("span", { class: "faint" }, "Nothing yet")),
    srow("How close counts as a match", seg([["exact", "Exact"], ["near", "Within 1%"]], r.tolerance > 0 ? "near" : "exact", (v) => { r.tolerance = v === "near" ? 0.01 : 0; commit("Match"); })),
    srow("Show the result in the overlay", swR("to_overlay", "Show RS results in the overlay", true)),
    srow("Show the result in the ring dock", swR("to_dock", "Show RS results in the ring dock", true), "A Scan ring appears while you scan"),
    srow("Show the result on the touch screen", swR("to_touch", "Show RS results on the touch screen", false), "A SCAN page on the cockpit MFDs"),
    srow("Keep scans in the Scan log", swR("to_app", "Keep scans in the Scan log", true), "Mining codex › Scan log"),
    srow("Keep the result up for", seg([["5", "5 s"], ["10", "10 s"], ["0", "Until the next scan"]], String(r.hold_s ?? 10), (v) => { r.hold_s = Number(v); commit("Keep the result up for"); })),
  ], `Only that frame is read, only while you scan; nothing touches the game and nothing is sent anywhere. ${RS_CREDIT}.`);
}

// Every window: a scan came in.
function rsOnScan(ev) {
  RS.last = ev;
  RS.lastAt = Date.now();
  RS.unreadable = false;
  RS.log = null;
}

"use strict";
// The start-up window: draws the chosen style from Bastion's real progress
// (polled from the core) until the main window is ready and closes it.
// With ?preview=1 it plays a short demo and closes itself (Settings › Preview).
(function () {
  const T = window.__TAURI__;
  const invoke = T ? T.core.invoke : (c, a) => window.MockBackend.invoke(c, a);
  const q = new URLSearchParams(location.search);
  const style = q.get("style") || "shield";
  const preview = q.get("preview") === "1";
  const root = document.getElementById("splash");
  const tip = BastionSplash.TIPS[Math.floor(Math.random() * BastionSplash.TIPS.length)];
  // The screen plays for at least this long (MIN_SPLASH in windows.rs), its
  // bar filling over that time; the admin's question waits until it's done.
  const MIN_MS = 1500;
  const started = performance.now();
  const played = () => Math.min(1, (performance.now() - started) / MIN_MS);
  let version = "";
  invoke("app_version").then((v) => { version = v || ""; }).catch(() => {});

  const fromStatus = (st, label, okSub) => {
    if (!st) return { label, sub: "Starting…", state: "now" };
    if (st.state === "connected") return { label, sub: okSub || "Connected", state: "done" };
    if (st.state === "disabled") return { label, sub: "Turned off in Settings", state: "skip" };
    if (st.state === "error") return { label, sub: st.detail || "Not available", state: "fail" };
    return { label, sub: st.detail || "Waiting…", state: "now" };
  };
  function data(s) {
    const snap = s.snapshot || {}, st = s.statuses || {};
    const game = s.game?.patch ? `Star Citizen ${s.game.channel || ""} ${s.game.patch}`.replace(/\s+/g, " ") : "Found";
    const loc = snap.location && snap.location.length ? snap.location[snap.location.length - 1] : null;
    const steps = [
      { label: "Your settings", sub: [s.handle, s.org_name].filter(Boolean).join(" · ") || "Loaded", state: "done" },
      fromStatus(st.gamelog, "Game.log", game),
      loc ? { label: "Where you are", sub: loc, state: "done" } : { label: "Where you are", sub: "Shows once you're in game", state: "skip" },
      fromStatus(st.telemetry, "Telemetry", "Live data"),
      { label: "Opening Bastion", sub: "", state: "now" },
    ];
    const done = steps.filter((x) => x.state === "done" || x.state === "skip" || x.state === "fail").length;
    const cur = steps.find((x) => x.state === "now");
    return { version, edition: s.edition, org: s.org_name, steps, pct: Math.max(8, Math.min(((done + 1) / steps.length) * 100, played() * 100)),
      current: cur ? (cur.label === "Opening Bastion" ? "Opening Bastion…" : `${cur.label}: ${cur.sub}`) : "Ready", tip };
  }
  const paint = (d) => { root.innerHTML = BastionSplash.render(style, d); };

  if (preview) {
    // A short demo of the style, then close. Click to close sooner.
    const sample = JSON.parse(JSON.stringify(BastionSplash.SAMPLE));
    sample.tip = tip;
    let t = 0;
    const tick = () => {
      t++;
      sample.version = version;
      sample.pct = Math.min(100, 10 + t * 6);
      sample.steps.forEach((s, i) => { s.state = sample.pct > (i + 1) * 19 ? "done" : sample.pct > i * 19 ? "now" : "wait"; });
      const cur = sample.steps.find((s) => s.state === "now");
      sample.current = cur ? `${cur.label}…` : "Ready";
      paint(sample);
      if (sample.pct >= 100) setTimeout(close, 600); else setTimeout(tick, 220);
    };
    const close = () => invoke("close_splash").catch(() => window.close());
    document.addEventListener("click", close);
    tick();
    return;
  }
  // The org admin: ask "Admin or Public view?" before opening the main window.
  let asked = false;
  const ask = (s) => {
    if (asked || played() < 1) return;
    asked = true;
    invoke("startup_question").then((yes) => {
      if (!yes) return;
      const box = document.createElement("div");
      document.body.append(box);
      BastionSplash.ask(box, { handle: s.handle, admin: s.admin_mode !== false }, (admin, remember) => {
        invoke("choose_mode", { admin, remember }).catch(() => {}).finally(() => setTimeout(() => box.remove(), 400));
      });
    }).catch(() => {});
  };
  // The main window is open but this screen is still up (a close that was
  // lost on a slow start): close it ourselves.
  const selfClose = () => invoke("close_splash").catch(() => {}).finally(() => setTimeout(() => window.close(), 300));
  const poll = async () => {
    try {
      if (await invoke("splash_done").catch(() => false)) return selfClose();
      const s = await invoke("get_state");
      ask(s);
      if (s.theme) document.documentElement.dataset.theme = s.theme;
      paint(data(s));
    } catch {}
    setTimeout(poll, played() < 1 ? 60 : 250);
  };
  paint(data({}));
  poll();
})();

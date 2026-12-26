"use strict";
// The start-up screen styles, shared by the start-up window (splash.html), the
// first-start welcome and Settings. Each draws a 640 x 400 screen from:
//   { version, edition, steps: [{ label, sub, state: done|now|wait|skip|fail }], pct, current, tip }
// Colours come from the theme variables in styles.css.
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const SHIELD = "M50 6 88 22v28c0 24-17 38-38 44C29 88 12 74 12 50V22Z";
  const shield = (size, w = 6) => `<svg class="spl-shield" viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true"><path d="${SHIELD}" fill="none" stroke-width="${w}" stroke-linejoin="round"/></svg>`;
  const foot = (d) => `<div class="spl-foot"><span>v${esc(d.version)}</span><span>${d.edition === "public" ? "" : "ADMIN EDITION"}</span></div>`;
  const brand = (size) => `<div class="spl-word" style="font-size:${size}px">BASTION</div>`;
  const org = (d) => `<div class="spl-org">${esc((d.org || "Patriot Industries").toUpperCase())}</div>`;
  const tag = { done: "OK", now: "..", wait: "--", skip: "--", fail: "!!" };

  const STYLES = [
    { id: "shield", name: "Shield", sub: "Logo and a progress bar" },
    { id: "boot", name: "Boot log", sub: "Every step, line by line" },
    { id: "checklist", name: "Checklist", sub: "Steps with a tip" },
    { id: "preflight", name: "Pre-flight", sub: "Progress ring on a starfield" },
  ];

  const draw = {
    shield: (d) => `<div class="spl spl-shieldstyle">
      <div class="spl-glow"></div>
      <div class="spl-center">${shield(96)}${brand(40)}${org(d)}</div>
      <div class="spl-barwrap"><div class="spl-bar"><i style="width:${d.pct}%"></i></div><div class="spl-now">${esc(d.current)}</div></div>
      ${foot(d)}</div>`,
    boot: (d) => `<div class="spl spl-boot">
      <div class="spl-boothead">${shield(26, 9)}${brand(20)}<span class="spl-mono spl-faint">boot sequence</span></div>
      <div class="spl-log spl-mono">${d.steps.map((s) => `<div class="spl-line ${s.state}"><span class="spl-tag">[ ${tag[s.state]} ]</span><span class="spl-lbl">${esc(s.label)}</span><span class="spl-sub">${esc(s.sub)}</span></div>`).join("")}</div>
      <div class="spl-bootbar spl-mono"><span class="spl-seg"><i style="width:${d.pct}%"></i></span><span>${d.steps.filter((s) => s.state === "done" || s.state === "skip").length} / ${d.steps.length}</span></div>
      ${foot(d)}</div>`,
    checklist: (d) => `<div class="spl spl-check">
      <div class="spl-side">${shield(84)}${brand(32)}${org(d)}</div>
      <div class="spl-steps"><div class="spl-h">GETTING READY</div>
        ${d.steps.map((s) => `<div class="spl-step ${s.state}"><span class="spl-ic">${s.state === "done" ? '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.5 5 9l5-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' : s.state === "fail" ? "!" : ""}</span><span><b>${esc(s.label)}</b><small>${esc(s.sub)}</small></span></div>`).join("")}</div>
      <div class="spl-tip"><b>Tip</b> ${esc(d.tip)}</div>
      ${foot(d)}</div>`,
    preflight: (d) => {
      const r = 78, c = 2 * Math.PI * r;
      let stars = "";
      for (let i = 0; i < 70; i++) stars += `<i style="left:${(i * 137) % 640}px;top:${(i * 71) % 400}px;width:${i % 3 ? 1 : 2}px;height:${i % 3 ? 1 : 2}px;opacity:${0.15 + (i % 5) * 0.1}"></i>`;
      return `<div class="spl spl-pre">
        <div class="spl-space"></div><div class="spl-stars" aria-hidden="true">${stars}</div>
        <div class="spl-ring"><svg viewBox="0 0 200 200" width="200" height="200" aria-hidden="true">
          <circle cx="100" cy="100" r="${r}" class="spl-track" stroke-width="4" fill="none"/>
          <circle cx="100" cy="100" r="${r}" class="spl-prog" stroke-width="4" fill="none" stroke-linecap="round" stroke-dasharray="${((c * d.pct) / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 100 100)"/>
          <circle cx="100" cy="100" r="92" class="spl-track" stroke-width="1" fill="none" stroke-dasharray="2 6"/></svg>
          <div class="spl-ringmid">${shield(70)}</div></div>
        <div class="spl-pretext">${brand(26)}<div class="spl-mono spl-muted" style="font-size:12px;margin-top:6px;letter-spacing:.06em">PRE-FLIGHT CHECKS · ${Math.round(d.pct)}%</div><div class="spl-faint" style="font-size:12px;margin-top:4px">${esc(d.current)}</div></div>
        ${foot(d)}</div>`;
    },
  };

  // Example data for previews (Settings and the welcome).
  const SAMPLE = {
    version: "", edition: "admin", org: "Patriot Industries", pct: 62, current: "Connecting to telemetry…",
    tip: "Press Ctrl K anywhere to search ships, items, commodities and places.",
    steps: [
      { label: "Your settings", sub: "Patriot Industries", state: "done" },
      { label: "Game.log", sub: "Star Citizen LIVE", state: "done" },
      { label: "Where you are", sub: "Port Tressler", state: "done" },
      { label: "Telemetry", sub: "Connecting…", state: "now" },
      { label: "Opening Bastion", sub: "", state: "wait" },
    ],
  };
  const TIPS = [
    "Press Ctrl K anywhere to search ships, items, commodities and places.",
    "The touch screen can be your own cockpit: action keys, info tiles and MFD screens.",
    "Cargo Grids shows how many boxes of each size fit in any ship.",
    "Pick a different theme any time in Settings › Theme.",
    "The refinery calculator learns from your real refinery quotes.",
    "Blueprints you receive in game are added to your library automatically.",
  ];
  // "Admin or Public view?" for the org admin at start-up. Used by the
  // start-up screen, and by the main window when the start-up screen is off.
  // `opts`: { handle, admin (last choice) }; onChoose(admin, remember).
  function ask(box, opts, onChoose) {
    const esc = (s) => String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    box.className = "spl-ask";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "spl-ask-title");
    box.innerHTML = `<div class="spl-ask-card">
      <div class="spl-ask-hi">Welcome back${opts.handle ? `, <b>${esc(opts.handle)}</b>` : ""}</div>
      <div class="spl-ask-title" id="spl-ask-title">Open Bastion as</div>
      <div class="spl-ask-opts">
        <button data-admin="1"><b>Admin</b><small>Layout builder and Social Tools</small></button>
        <button data-admin="0"><b>Public view</b><small>What everyone else sees</small></button>
      </div>
      <label class="spl-ask-keep"><input type="checkbox" /> Always use this (change it in Settings)</label>
    </div>`;
    const buttons = [...box.querySelectorAll("button")];
    const keep = box.querySelector("input");
    let done = false;
    buttons.forEach((b) => b.addEventListener("click", () => {
      if (done) return;
      done = true;
      buttons.forEach((x) => { x.disabled = true; x.classList.toggle("on", x === b); });
      onChoose(b.dataset.admin === "1", keep.checked);
    }));
    box.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const i = buttons.indexOf(document.activeElement);
      if (i >= 0) { e.preventDefault(); buttons[(i + 1) % 2].focus(); }
    });
    setTimeout(() => buttons[opts.admin === false ? 1 : 0].focus(), 0);
  }
  window.BastionSplash = { STYLES, SAMPLE, TIPS, ask, render: (style, d) => (draw[style] || draw.shield)(d) };
})();

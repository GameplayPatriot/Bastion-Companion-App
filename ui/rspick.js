"use strict";
// The scan window picker: a still of the screen with a frame to drag over the
// HUD's signature readout. Coordinates are kept in the still's own pixels.
(() => {
  const invoke = (c, a) => (window.__TAURI__ ? window.__TAURI__.core.invoke(c, a) : window.MockBackend.invoke(c, a));
  const $ = (id) => document.getElementById(id);
  const shot = $("shot"), frame = $("frame");
  let W = 1, H = 1, R = null, readTimer = 0;
  const sx = () => W / innerWidth, sy = () => H / innerHeight; // still px per CSS px

  function draw() {
    frame.style.left = R.x / sx() + "px"; frame.style.top = R.y / sy() + "px";
    frame.style.width = R.w / sx() + "px"; frame.style.height = R.h / sy() + "px";
    $("size").textContent = `${R.w} × ${R.h}`;
    clearTimeout(readTimer);
    readTimer = setTimeout(read, 250);
  }
  function clamp() {
    R.w = Math.max(16, Math.min(R.w, 2000, W)); R.h = Math.max(12, Math.min(R.h, 600, H));
    R.x = Math.max(0, Math.min(R.x, W - R.w)); R.y = Math.max(0, Math.min(R.y, H - R.h));
    R.x = Math.round(R.x); R.y = Math.round(R.y); R.w = Math.round(R.w); R.h = Math.round(R.h);
  }
  async function read() {
    const r = await invoke("rs_pick_read", { region: R }).catch((e) => ({ error: String(e) }));
    const v = $("readv"), n = $("readn");
    if (r.error) { v.textContent = "—"; v.className = "val amb"; n.textContent = r.error; return; }
    if (r.value) { v.textContent = r.value.toLocaleString("en-US") + " ✓"; v.className = "val good"; n.textContent = "Read it. Save, and Bastion reads here while you scan."; }
    else { v.textContent = r.text ? `“${r.text.slice(0, 30)}”` : "Nothing yet"; v.className = "val amb"; n.textContent = "No number in the frame. Move it over the signature readout."; }
  }

  // Drag to move, or a corner to resize.
  let drag = null;
  frame.addEventListener("pointerdown", (e) => {
    frame.setPointerCapture(e.pointerId);
    drag = { h: e.target.dataset.h || "", x: e.clientX, y: e.clientY, r: { ...R } };
  });
  frame.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = (e.clientX - drag.x) * sx(), dy = (e.clientY - drag.y) * sy(), o = drag.r;
    R = { ...o };
    if (!drag.h) { R.x = o.x + dx; R.y = o.y + dy; }
    if (drag.h.includes("e")) R.w = o.w + dx;
    if (drag.h.includes("s")) R.h = o.h + dy;
    if (drag.h.includes("w")) { R.x = o.x + dx; R.w = o.w - dx; }
    if (drag.h.includes("n")) { R.y = o.y + dy; R.h = o.h - dy; }
    clamp(); draw();
  });
  frame.addEventListener("pointerup", () => { drag = null; });
  frame.addEventListener("keydown", (e) => {
    const step = e.ctrlKey ? 10 : 2, k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!k) return;
    e.preventDefault();
    if (e.shiftKey) { R.w += k[0] * step; R.h += k[1] * step; } else { R.x += k[0] * step; R.y += k[1] * step; }
    clamp(); draw();
  });

  const save = () => invoke("rs_pick_save", { region: R }).catch((e) => { $("readn").textContent = String(e); });
  const cancel = () => invoke("rs_pick_cancel").catch(() => window.close());
  $("save").onclick = save;
  $("cancel").onclick = cancel;
  addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); save(); }
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  });
  addEventListener("resize", () => R && draw());

  invoke("rs_pick_image").then((img) => {
    W = img.w; H = img.h;
    shot.src = img.url;
    // Start where it was saved, else a frame near the middle-bottom of the screen.
    R = img.region ? { ...img.region } : { x: Math.round(W * 0.45), y: Math.round(H * 0.7), w: Math.round(W * 0.09), h: Math.round(H * 0.05) };
    clamp(); draw();
    frame.focus();
  }).catch((e) => { $("help").textContent = String(e); });
})();

"use strict";
// Streamer mode, shared by every Bastion window (main, overlay, ring dock,
// touch screen). Bastion's core decides when it's on (button, hotkey, start-up
// or streaming software running) and sends a "streamer" event; this file puts
// classes on <html> and streamer.css hides whatever carries a matching
// data-sm="kind". Loaded after mock.js and before the window's own script.
(function () {
  const T = window.__TAURI__;
  const api = T ? { invoke: T.core.invoke, listen: T.event.listen } : window.MockBackend;
  if (!api) return;
  // The settings that can each be turned off. "always" (keys, passphrases,
  // sign-in details) has no switch: hidden whenever streamer mode is on.
  const KINDS = ["location", "quantum", "ship", "money", "handle", "names", "places", "toasts", "rs"];
  const LABEL = {
    location: "Location hidden", quantum: "Destination hidden", ship: "Ship hidden", money: "aUEC hidden", handle: "Handle hidden",
    friend: "Friend", member: "Member", places: "Place hidden", rs: "Hidden", always: "Hidden",
  };
  const tr = (s) => (window.BastionI18n && window.BastionI18n.tr ? window.BastionI18n.tr(s) : s);
  const fns = [];
  const SM = (window.SM = {
    on: false, why: "", settings: null, status: null,
    // Is this kind of thing hidden right now? (friend/member follow "names".)
    hides(kind) {
      if (!SM.on || !SM.settings) return false;
      if (kind === "always") return true;
      if (kind === "friend" || kind === "member") return !!SM.settings.names;
      return !!SM.settings[kind];
    },
    // Attributes for el(): data-sm and the label the hidden tag shows.
    attrs(kind, label) { return { "data-sm": kind, "data-sm-label": tr(label || LABEL[kind] || "Hidden") }; },
    mark(node, kind, label) {
      if (!node || !node.setAttribute) return node;
      const a = SM.attrs(kind, label);
      for (const k in a) node.setAttribute(k, a[k]);
      return node;
    },
    // Text for places where marking doesn't fit (pop-ups, titles): the value, or a word.
    text(kind, value, label) { return SM.hides(kind) ? tr(label || LABEL[kind] || "Hidden") : value; },
    set(on) { return api.invoke("streamer_set", { on: !!on }).then(apply).catch(() => {}); },
    toggle() { return SM.set(!SM.on); },
    onChange(fn) { fns.push(fn); if (SM.status) fn(SM.status); },
  });
  function apply(st) {
    if (!st || typeof st !== "object") return;
    SM.status = st; SM.on = !!st.on; SM.why = st.why || ""; SM.settings = st.settings || {};
    const c = document.documentElement.classList;
    for (const x of [...c]) if (x.startsWith("sm-")) c.remove(x);
    if (SM.on) {
      c.add("sm-on", "sm-look-" + (["tag", "blur", "omit"].includes(SM.settings.look) ? SM.settings.look : "tag"), "sm-k-always");
      for (const k of KINDS) if (SM.settings[k]) c.add("sm-k-" + k);
    }
    for (const fn of fns) { try { fn(st); } catch (e) { console.error(e); } }
  }
  api.invoke("streamer_status").then(apply).catch(() => {});
  api.listen("streamer", (e) => apply(e.payload));
})();

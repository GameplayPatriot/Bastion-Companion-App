// Bastion's translations. The app is written in English; this swaps the
// English text for the chosen language as it appears on screen (text, and
// the title, placeholder, aria-label and alt attributes), so no screen needs
// its own translated copy. A dictionary (i18n/<lang>.js) maps the English
// text to the translation; "{0}" in an entry stands for a part that changes
// (a number, a name), so "Hold for {0}" also covers "Hold for 3 s".
//
// Text the player typed, and game names (ships, places, ores), are never in a
// dictionary, so they stay as they are. Anything inside [data-no-tr] is left
// alone too.
(() => {
  const LANGS = ["en", "es", "de", "fr", "ru"];
  const KEY = "bastion.lang";
  let pick = "auto";
  try { pick = localStorage.getItem(KEY) || "auto"; } catch (e) {}
  const sys = (navigator.language || "en").slice(0, 2).toLowerCase();
  const lang = pick === "auto" ? (LANGS.includes(sys) ? sys : "en") : (LANGS.includes(pick) ? pick : "en");
  document.documentElement.lang = lang;

  const exact = new Map();
  let patterns = [];
  // "^Ends in " → "Termina en ": text that starts with the English piece
  // (code that glues a word in front of a value); "$ left" for the end.
  let prefixes = [];
  let suffixes = [];
  const cache = new Map();
  const ATTRS = ["title", "placeholder", "aria-label", "alt"];
  const SKIP = new Set(["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE"]);

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function compile(key, val) {
    const pieces = key.split(/\{(\d+)\}/);
    let re = "^";
    let longest = "";
    for (let i = 0; i < pieces.length; i++) {
      if (i % 2) re += "([\\s\\S]*?)";
      else {
        re += esc(pieces[i]);
        if (pieces[i].length > longest.length) longest = pieces[i];
      }
    }
    // With little fixed text ("{0} READY"), a plain word in the gap is more
    // likely other text ("GETTING READY") than a value: values there need a
    // digit or a mark.
    const loose = pieces.filter((_, i) => !(i % 2)).join("").replace(/[^A-Za-z]/g, "").length < 7;
    return { re: new RegExp(re + "$"), longest, val, loose };
  }

  function core(s) {
    if (exact.has(s)) return exact.get(s);
    if (cache.has(s)) return cache.get(s);
    let out = null;
    for (const p of patterns) {
      if (p.longest && !s.includes(p.longest)) continue;
      const m = p.re.exec(s);
      // Values are numbers and names; a lowercase word in the gap means it
      // swallowed other English text ("In game, probably: …").
      if (m && p.loose && m.slice(1).some((v) => (/^[A-Za-z ]+$/.test(v) && /[A-Za-z]{3}/.test(v)) || /(^|\s)[a-z]{4,}\b/.test(v))) continue;
      if (m) {
        // A part that is itself English UI text gets translated too.
        out = p.val.replace(/\{(\d+)\}/g, (_, i) => {
          const v = m[+i + 1];
          if (v === undefined) return "";
          const t = exact.get(v.trim());
          return t === undefined ? v : v.replace(v.trim(), t);
        });
        break;
      }
    }
    if (out === null && / [›·] /.test(s)) {
      // "Pilot › Dashboard", "Hauling · Medium cargo": each part on its own.
      let changed = false;
      const parts = s.split(/( [›·] )/).map((p, i) => {
        if (i % 2) return p;
        const t = exact.get(p.trim());
        if (t !== undefined) { changed = true; return p.replace(p.trim(), t); }
        return p;
      });
      if (changed) out = parts.join("");
    }
    if (out === null) {
      // The part after the glued-on piece may be UI text too ("Last: Killed by …").
      for (const [k, v] of prefixes) if (s.startsWith(k) && s.length > k.length) { const r = s.slice(k.length); out = v + (exact.get(r) ?? core(r) ?? r); break; }
    }
    if (out === null) {
      for (const [k, v] of suffixes) if (s.endsWith(k) && s.length > k.length) { out = s.slice(0, s.length - k.length) + v; break; }
    }
    if (cache.size > 4000) cache.clear();
    cache.set(s, out);
    return out;
  }

  /// The translation of one piece of English text, or the text unchanged.
  function tr(s) {
    if (lang === "en" || typeof s !== "string" || !s) return s;
    const lead = s.match(/^\s*/)[0];
    const tail = s.slice(lead.length).match(/\s*$/)[0];
    const mid = s.slice(lead.length, s.length - tail.length).replace(/\s+/g, " ");
    if (!mid || !/[A-Za-z]/.test(mid)) return s;
    const t = core(mid);
    return t === null || t === undefined ? s : lead + t + tail;
  }

  function skipped(node) {
    for (let n = node.nodeType === 1 ? node : node.parentElement; n; n = n.parentElement) {
      if (SKIP.has(n.tagName) || n.hasAttribute("data-no-tr") || n.isContentEditable) return true;
    }
    return false;
  }
  function doText(t) {
    const v = t.data;
    const n = tr(v);
    if (n !== v && !skipped(t)) t.data = n;
  }
  function doAttrs(e) {
    for (const a of ATTRS) {
      const v = e.getAttribute(a);
      if (v) {
        const n = tr(v);
        if (n !== v) e.setAttribute(a, n);
      }
    }
  }
  function walk(root) {
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1 || skipped(root)) return;
    doAttrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === 1 && (SKIP.has(n.tagName) || n.hasAttribute("data-no-tr")) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeType === 3) doText(n);
      else doAttrs(n);
    }
  }

  let started = false;
  function start() {
    if (started || lang === "en") return;
    started = true;
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === "childList") m.addedNodes.forEach(walk);
        else if (m.type === "characterData") doText(m.target);
        else if (m.type === "attributes" && m.target.nodeType === 1) {
          const v = m.target.getAttribute(m.attributeName);
          const n = tr(v);
          if (v && n !== v) m.target.setAttribute(m.attributeName, n);
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    walk(document.documentElement);
    if (document.title) document.title = tr(document.title);
    // Native boxes show text the page never puts in the DOM.
    for (const f of ["alert", "confirm", "prompt"]) {
      const orig = window[f];
      if (typeof orig === "function") window[f] = (msg, ...rest) => orig.call(window, tr(msg), ...rest);
    }
  }

  window.BastionI18n = {
    lang,
    pick,
    langs: LANGS,
    names: { auto: "Automatic", en: "English", es: "Español", de: "Deutsch", fr: "Français", ru: "Русский" },
    tr,
    /// Called by i18n/<lang>.js with its dictionary.
    load(dict) {
      for (const [k, v] of Object.entries(dict || {})) {
        if (!v) continue;
        if (k[0] === "^") { const t = v.replace(/^\^/, ""); prefixes.push([k.slice(1), / $/.test(k) && !/ $/.test(t) ? t + " " : t]); }
        else if (k[0] === "$") { const t = v.replace(/^\$/, ""); suffixes.push([k.slice(1), /^ /.test(k) && !/^ /.test(t) ? " " + t : t]); }
        else if (/\{\d+\}/.test(k)) patterns.push(compile(k, v));
        else exact.set(k, v);
      }
      // Longer, more specific patterns first.
      patterns.sort((a, b) => b.longest.length - a.longest.length);
      prefixes.sort((a, b) => b[0].length - a[0].length);
      suffixes.sort((a, b) => b[0].length - a[0].length);
      cache.clear();
      start();
    },
    /// Save a new choice ("auto", "en", "es", …) and reload every window.
    set(choice) {
      try { localStorage.setItem(KEY, choice); } catch (e) {}
      location.reload();
    },
  };


  // Another window changed the language: follow it.
  addEventListener("storage", (e) => { if (e.key === KEY) location.reload(); });

  if (lang !== "en") {
    // Loaded while the page is still being read, so the dictionary is
    // there before the app draws anything.
    document.write(`<script src="i18n/${lang}.js"><\/script>`);
  }
})();

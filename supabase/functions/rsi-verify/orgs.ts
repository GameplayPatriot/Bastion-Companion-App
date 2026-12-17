// Bastion: read a player's orgs from their public RSI organizations page
// (robertsspaceindustries.com/citizens/HANDLE/organizations).
//
// Each org on that page has a link to /orgs/SID, its name, a
// "Spectrum Identification (SID)" line and an "Organization rank" line. The
// main org comes first, under "Main organization"; the rest are affiliations.
// An org the player hid on RSI shows without its SID (or not at all); those
// are only counted.

export type RsiOrg = { sid: string; name: string; rank: string; main: boolean };

const SID = /^[A-Z0-9_-]{1,20}$/;

function decode(s: string): string {
  return s
    .replace(/<[^>]*>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function value(block: string, label: string): string {
  const i = block.indexOf(label);
  if (i < 0) return "";
  const m = block.slice(i + label.length, i + label.length + 400).match(/<strong[^>]*>([\s\S]*?)<\/strong>/);
  return m ? decode(m[1]) : "";
}

// `before` holds the org's name link, `after` starts at its SID label.
function orgFrom(before: string, after: string, main: boolean): RsiOrg | null {
  const sid = value(after, "Spectrum Identification (SID)").toUpperCase();
  if (!SID.test(sid)) return null;
  // The name is the text of a link to the org (the logo link has no text).
  let name = "";
  for (const m of (before + after).matchAll(/<a[^>]+href="[^"]*\/orgs\/([A-Za-z0-9_-]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/g)) {
    const t = decode(m[2]);
    if (t && m[1].toUpperCase() === sid) { name = t; break; }
  }
  return { sid, name: (name || sid).slice(0, 80), rank: value(after, "Organization rank").slice(0, 60), main };
}

export function parseOrgs(html: string): { orgs: RsiOrg[]; hidden: number } {
  const orgs: RsiOrg[] = [];
  let hidden = 0;
  // RSI's markup: <div class="box-content org main visibility-V"> and
  // <div class="box-content org affiliation visibility-V"> (R = redacted, H = hidden).
  const marks = [...html.matchAll(/<div[^>]+class="([^"]*\borg\b[^"]*\b(main|affiliation)\b[^"]*)"/g)];
  if (marks.length) {
    marks.forEach((m, i) => {
      const end = i + 1 < marks.length ? marks[i + 1].index! : html.length;
      const block = html.slice(m.index!, end);
      const shown = !/\bvisibility-[RH]\b/.test(m[1]);
      const at = block.indexOf("Spectrum Identification (SID)");
      const o = shown && at >= 0 ? orgFrom(block.slice(0, at), block.slice(at), m[2] === "main") : null;
      if (o) orgs.push(o); else hidden++;
    });
  } else {
    // If RSI changes its class names: split on the SID labels instead. The
    // first is the main org if the page says "Main organization" before it.
    const parts = html.split("Spectrum Identification (SID)");
    const mainFirst = /Main organi[sz]ation/i.test(parts[0] ?? "");
    for (let i = 1; i < parts.length; i++) {
      const o = orgFrom(parts[i - 1].slice(-3000), "Spectrum Identification (SID)" + parts[i].slice(0, 3000), i === 1 && mainFirst);
      if (o) orgs.push(o); else hidden++;
    }
    hidden += (html.match(/\bREDACTED\b/g) ?? []).length;
  }
  // Same org twice (shouldn't happen): keep the first.
  const seen = new Set<string>();
  return { orgs: orgs.filter((o) => (seen.has(o.sid) ? false : (seen.add(o.sid), true))), hidden };
}

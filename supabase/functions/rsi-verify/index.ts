// Bastion: check that an RSI handle belongs to the signed-in player.
//
// POST {"action":"start","handle":"PatriotPilot"} → a one-time code to put in
//      the player's RSI bio (valid 30 minutes).
// POST {"action":"check"} → reads the player's public RSI profile and, if the
//      code is there, marks the handle verified on their Bastion profile.
// POST {"action":"orgs"} → reads the verified player's RSI organizations page
//      and records their main org and affiliations (once a minute at most).
//
// Runs on Supabase with the service key, which never leaves the server.
// Only Bastion's own requests are answered: the caller must be signed in.

import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const HANDLE = /^[A-Za-z0-9_-]{3,60}$/;
const CODE_MINUTES = 30;
const CHECKS_PER_HOUR = 10;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

function newCode(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const s = [...bytes].map((b) => letters[b % letters.length]).join("");
  return `BSTN-${s.slice(0, 4)}-${s.slice(4, 8)}`;
}

// ---- parseOrgs: copied from orgs.ts (tested in orgs.test.ts). Keep the two the same.
// Bastion: read a player's orgs from their public RSI organizations page
// (robertsspaceindustries.com/citizens/HANDLE/organizations).
//
// Each org on that page has a link to /orgs/SID, its name, a
// "Spectrum Identification (SID)" line and an "Organization rank" line. The
// main org comes first, under "Main organization"; the rest are affiliations.
// An org the player hid on RSI shows without its SID (or not at all); those
// are only counted.

type RsiOrg = { sid: string; name: string; rank: string; main: boolean };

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

function parseOrgs(html: string): { orgs: RsiOrg[]; hidden: number } {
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
// ---- end of parseOrgs

// For ilike: match the handle literally (handles can contain "_").
const literal = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth, error: authError } = await admin.auth.getUser(token);
  const user = auth?.user;
  if (authError || !user) return json({ error: "Sign in to Social Tools first." }, 401);

  const body = await req.json().catch(() => ({}));
  const now = new Date();

  const { data: claim } = await admin
    .from("rsi_claims").select("*").eq("user_id", user.id).maybeSingle();

  // The hourly limit carries over between new codes, so asking for a fresh
  // code doesn't reset it.
  let checks = claim?.checks ?? 0;
  let windowStart = claim ? new Date(claim.window_start) : now;
  if (now.getTime() - windowStart.getTime() > 3600_000) {
    checks = 0;
    windowStart = now;
  }

  if (body.action === "start") {
    const handle = String(body.handle ?? "").trim();
    if (!HANDLE.test(handle)) {
      return json({ error: "That doesn't look like an RSI handle (letters, numbers, - and _)." }, 400);
    }
    const code = newCode();
    const expires = new Date(now.getTime() + CODE_MINUTES * 60_000);
    const { error } = await admin.from("rsi_claims").upsert({
      user_id: user.id,
      handle,
      code,
      expires_at: expires.toISOString(),
      checks,
      window_start: windowStart.toISOString(),
    });
    if (error) {
      console.error("rsi-verify start: saving the claim failed", error);
      return json({ error: "Couldn't start the check. Try again." }, 500);
    }
    return json({ handle, code, expires_at: expires.toISOString() });
  }

  if (body.action === "check") {
    if (!claim) return json({ error: "There's no code waiting. Start again." }, 400);
    if (new Date(claim.expires_at) < now) return json({ error: "That code has expired. Get a new one." }, 400);
    if (checks >= CHECKS_PER_HOUR) return json({ error: "Too many checks. Try again in an hour." }, 429);
    await admin.from("rsi_claims")
      .update({ checks: checks + 1, window_start: windowStart.toISOString() })
      .eq("user_id", user.id);

    let res: Response;
    try {
      res = await fetch(`https://robertsspaceindustries.com/en/citizens/${encodeURIComponent(claim.handle)}`, {
        headers: { "user-agent": "Bastion RSI handle check" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return json({ error: "Couldn't reach RSI's site. Try again in a minute." }, 502);
    }
    if (res.status === 404) return json({ error: "There's no RSI profile with that handle." }, 400);
    if (!res.ok) return json({ error: `RSI's site didn't answer (${res.status}). Try again in a minute.` }, 502);
    const page = (await res.text()).slice(0, 2_000_000);

    if (!page.includes(claim.code)) {
      return json({
        verified: false,
        message: "The code isn't on your RSI profile yet. Save your Short Bio on RSI, wait a minute, then check again.",
      });
    }

    // Use the handle exactly as RSI writes it.
    const m = page.match(/Handle name<\/span>\s*<strong[^>]*>\s*([A-Za-z0-9_-]{3,60})\s*<\/strong>/);
    const handle = m ? m[1] : claim.handle;
    if (handle.toLowerCase() !== String(claim.handle).toLowerCase()) {
      return json({ error: "That profile's handle didn't match. Start again." }, 400);
    }

    const { data: taken } = await admin.from("profiles").select("id")
      .ilike("rsi_handle", literal(handle))
      .not("rsi_verified_at", "is", null)
      .neq("id", user.id)
      .limit(1);
    if (taken && taken.length) {
      return json({ error: "That handle is already verified on another Bastion account. Contact the Bastion team if it's yours." }, 409);
    }

    const { error } = await admin.from("profiles")
      .update({ rsi_handle: handle, rsi_verified_at: now.toISOString() })
      .eq("id", user.id);
    if (error) {
      console.error("rsi-verify check: saving the result failed", error);
      return json({ error: "Couldn't save the result. Try again." }, 500);
    }
    await admin.from("rsi_claims").delete().eq("user_id", user.id);
    return json({ verified: true, handle });
  }

  if (body.action === "orgs") {
    // Two-step: if it's on, this session must have done it.
    let level = "";
    try { level = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).aal ?? ""; } catch { /* no level */ }
    if ((user.factors ?? []).some((f) => f.status === "verified") && level !== "aal2") {
      return json({ error: "Enter your two-step code first." }, 403);
    }
    const { data: prof } = await admin.from("profiles")
      .select("rsi_handle, rsi_verified_at, orgs_checked_at, suspended_at").eq("id", user.id).maybeSingle();
    if (!prof?.rsi_verified_at || !prof.rsi_handle) return json({ error: "Verify your RSI handle first." }, 400);
    if (prof.suspended_at) return json({ error: "This account is suspended." }, 403);
    if (prof.orgs_checked_at && now.getTime() - new Date(prof.orgs_checked_at).getTime() < 60_000) {
      return json({ error: "You just checked. Try again in a minute." }, 429);
    }
    await admin.from("profiles").update({ orgs_checked_at: now.toISOString() }).eq("id", user.id);

    let res: Response;
    try {
      res = await fetch(`https://robertsspaceindustries.com/en/citizens/${encodeURIComponent(prof.rsi_handle)}/organizations`, {
        headers: { "user-agent": "Bastion org check" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return json({ error: "Couldn't reach RSI's site. Try again in a minute." }, 502);
    }
    if (!res.ok) return json({ error: `RSI's site didn't answer (${res.status}). Try again in a minute.` }, 502);
    const page = (await res.text()).slice(0, 2_000_000);
    const { orgs, hidden } = parseOrgs(page);
    if (!orgs.length && !hidden && !/organi[sz]ation/i.test(page)) {
      console.error("rsi-verify orgs: the page didn't look like an RSI organizations page", page.length);
      return json({ error: "RSI's page looked different from usual. Try again later." }, 502);
    }

    if (orgs.length) {
      const { error: e1 } = await admin.from("orgs")
        .upsert(orgs.map((o) => ({ sid: o.sid, name: o.name })), { onConflict: "sid" });
      if (e1) { console.error("rsi-verify orgs: saving orgs failed", e1); return json({ error: "Couldn't save your orgs. Try again." }, 500); }
      const { error: e2 } = await admin.from("org_members").upsert(
        orgs.map((o) => ({ user_id: user.id, sid: o.sid, rank: o.rank || null, is_main: o.main, source: "rsi", checked_at: now.toISOString() })),
        { onConflict: "user_id,sid" },
      );
      if (e2) { console.error("rsi-verify orgs: saving memberships failed", e2); return json({ error: "Couldn't save your orgs. Try again." }, 500); }
    }
    // Orgs no longer on the RSI page are dropped (ones let in by an org admin stay).
    let gone = admin.from("org_members").delete().eq("user_id", user.id).eq("source", "rsi");
    if (orgs.length) gone = gone.not("sid", "in", `(${orgs.map((o) => o.sid).join(",")})`);
    const { error: e3 } = await gone;
    if (e3) console.error("rsi-verify orgs: dropping old memberships failed", e3);
    return json({ orgs, hidden });
  }

  return json({ error: "Unknown action." }, 400);
});

// Bastion: check that an RSI handle belongs to the signed-in player.
//
// POST {"action":"start","handle":"PatriotPilot"} → a one-time code to put in
//      the player's RSI bio (valid 30 minutes).
// POST {"action":"check"} → reads the player's public RSI profile and, if the
//      code is there, marks the handle verified on their Bastion profile.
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

  return json({ error: "Unknown action." }, 400);
});

// Bastion: receive a bug report from the app.
//
// Works without an account. Deploy with "Verify JWT" turned OFF (the app sends
// only the public key unless the player chose to include their name).
//
// Form fields: title, details, version, channel, windows, install (random
// install ID), key (secret the app keeps to look up the status later),
// with_name ("1" to attach the signed-in player's name), file (the zip).
//
// Limits: 5 reports an hour per install, 300 a day in total, 8 MB per zip.
// Reports and zips are deleted after 90 days.
import { createClient } from "jsr:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(URL_, SERVICE, { auth: { persistSession: false } });

const MAX_ZIP = 8 * 1024 * 1024;
const PER_HOUR = 5;
const PER_DAY = 300;
const KEEP_DAYS = 90;
const BUCKET = "bug-reports";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const field = (f: FormData, k: string, max: number) =>
  String(f.get(k) ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);

async function tidyOld() {
  const before = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString();
  const { data, error } = await db.from("bug_reports").select("id, file_path").lt("created_at", before).limit(100);
  if (error) { console.error("bug-report tidy: listing old reports failed", error); return; }
  if (!data?.length) return;
  const files = data.map((r) => r.file_path).filter(Boolean) as string[];
  if (files.length) {
    const { error: e } = await db.storage.from(BUCKET).remove(files);
    if (e) console.error("bug-report tidy: removing old zips failed", e);
  }
  const { error: e2 } = await db.from("bug_reports").delete().in("id", data.map((r) => r.id));
  if (e2) console.error("bug-report tidy: deleting old reports failed", e2);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  if (Number(req.headers.get("content-length") ?? "0") > MAX_ZIP + 64 * 1024) {
    return json({ error: "The report is too big (8 MB at most). Save it as a file instead." }, 413);
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ error: "That wasn't a bug report." }, 400);
  }

  const title = field(form, "title", 120);
  const details = field(form, "details", 4000);
  const version = field(form, "version", 24).replace(/[^0-9A-Za-z.+-]/g, "");
  const channel = ["stable", "beta"].includes(field(form, "channel", 10)) ? field(form, "channel", 10) : "other";
  const windows = field(form, "windows", 40).replace(/[^0-9A-Za-z .()-]/g, "");
  const install = field(form, "install", 40);
  const key = field(form, "key", 128);
  if (!title) return json({ error: "Say what went wrong first." }, 400);
  if (!/^[0-9a-f-]{36}$/i.test(install)) return json({ error: "Bastion didn't send its install ID. Update Bastion and try again." }, 400);
  if (!/^[0-9a-f]{32,128}$/i.test(key)) return json({ error: "Bastion didn't send a report key. Update Bastion and try again." }, 400);

  // The zip, if any.
  const file = form.get("file");
  let zip: Uint8Array | null = null;
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_ZIP) return json({ error: "The zip is too big (8 MB at most). Save it as a file instead." }, 413);
    zip = new Uint8Array(await file.arrayBuffer());
    if (zip[0] !== 0x50 || zip[1] !== 0x4b) return json({ error: "The attachment isn't a zip." }, 400);
  }

  // Limits. The install ID is stored only as a salted hash.
  const installHash = await sha256(SERVICE.slice(-24) + ":" + install.toLowerCase());
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const dayAgo = new Date(Date.now() - 864e5).toISOString();
  const mine = await db.from("bug_reports").select("id", { count: "exact", head: true }).eq("install_hash", installHash).gte("created_at", hourAgo);
  if (mine.error) { console.error("bug-report: counting this install's reports failed", mine.error); return json({ error: "Couldn't send the report. Try again." }, 500); }
  if ((mine.count ?? 0) >= PER_HOUR) return json({ error: `You've sent ${PER_HOUR} reports in the last hour. Try again later, or save it as a file.` }, 429);
  const all = await db.from("bug_reports").select("id", { count: "exact", head: true }).gte("created_at", dayAgo);
  if ((all.count ?? 0) >= PER_DAY) return json({ error: "Bastion's server has had a lot of reports today. Save it as a file and post it on Discord instead." }, 503);

  // Who, only if the player asked to include their name.
  let userId: string | null = null;
  let handle: string | null = null;
  if (form.get("with_name") === "1") {
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (token.split(".").length === 3) {
      const { data } = await db.auth.getUser(token);
      if (data?.user) {
        userId = data.user.id;
        const { data: p } = await db.from("profiles").select("rsi_handle, rsi_verified_at").eq("id", userId).maybeSingle();
        const meta = data.user.user_metadata ?? {};
        handle = (p?.rsi_verified_at ? p.rsi_handle : null) ?? meta.full_name ?? meta.name ?? null;
      }
    }
  }

  await tidyOld();

  const { data: row, error } = await db.from("bug_reports").insert({
    title, details, app_version: version || null, channel, windows: windows || null,
    user_id: userId, handle, install_hash: installHash, key_hash: await sha256(key),
  }).select("id").single();
  if (error || !row) {
    console.error("bug-report: saving the report failed", error);
    return json({ error: "Couldn't send the report. Try again." }, 500);
  }

  let saved = false;
  if (zip) {
    const path = `${row.id}/${crypto.randomUUID()}.zip`;
    const up = await db.storage.from(BUCKET).upload(path, zip, { contentType: "application/zip", upsert: false });
    if (up.error) {
      console.error("bug-report: storing the zip failed", up.error);
    } else {
      const { error: e } = await db.from("bug_reports").update({ file_path: path, file_size: zip.length }).eq("id", row.id);
      if (e) console.error("bug-report: linking the zip failed", e);
      saved = !e;
    }
  }
  // Also file it as an issue in the developer's private GitHub repo, so they
  // get a notification and it can be read from GitHub. Optional: needs the
  // GITHUB_REPORTS_TOKEN and GITHUB_REPORTS_REPO secrets. Never holds up the reply.
  const forward = toGitHub(row.id, { title, details, version, channel, windows, handle, zip });
  // @ts-ignore EdgeRuntime exists on Supabase
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(forward); else await forward;
  return json({ id: row.id, zip: saved });
});

const GH_TOKEN = Deno.env.get("GITHUB_REPORTS_TOKEN") ?? "";
const GH_REPO = Deno.env.get("GITHUB_REPORTS_REPO") ?? ""; // "owner/name", a PRIVATE repo

async function gh(path: string, method: string, body: unknown) {
  const res = await fetch(`https://api.github.com/repos/${GH_REPO}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${GH_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "Bastion bug reports",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function toGitHub(id: string, r: { title: string; details: string; version: string; channel: string; windows: string; handle: string | null; zip: Uint8Array | null }) {
  if (!GH_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(GH_REPO)) return;
  try {
    let zipLine = "No zip attached.";
    if (r.zip) {
      const path = `reports/${new Date().toISOString().slice(0, 10)}/${id}.zip`;
      await gh(`/contents/${path}`, "PUT", { message: `Bug report ${id}`, content: b64(r.zip) });
      zipLine = `Zip: \`${path}\` (${Math.max(1, Math.round(r.zip.length / 1024))} KB)`;
    }
    const body = [
      `**Version:** ${r.version || "?"} (${r.channel}) · **Windows:** ${r.windows || "?"}`,
      `**From:** ${r.handle ?? "anonymous"}`,
      `**Report ID:** \`${id}\``,
      zipLine,
      "",
      r.details ? r.details.replace(/@/g, "@\u200b") : "_No details._",
    ].join("\n");
    await gh("/issues", "POST", { title: `Bug report: ${r.title}`.slice(0, 200), body, labels: ["bug-report"] });
  } catch (e) {
    console.error("bug-report: forwarding to GitHub failed", e);
  }
}

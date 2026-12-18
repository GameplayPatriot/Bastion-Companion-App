// Bastion: delete the signed-in player's Social Tools account and data.
//
// POST {"confirm":"DELETE"} with the player's sign-in. Deploy with
// "Verify JWT" turned ON.
//
// 1. Calls account_delete_prepare() as the player: checks they're signed in
//    and passed two-step, clears trade messages, reports they made and bug
//    reports sent with their name, and returns those reports' zip files.
// 2. Removes the zips from the "bug-reports" bucket.
// 3. Deletes the account. Everything else goes with it (on delete cascade).
//
// Runs on Supabase with the service key, which never leaves the server.

import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth, error: authError } = await admin.auth.getUser(token);
  const user = auth?.user;
  if (authError || !user) return json({ error: "Sign in to Social Tools first." }, 401);

  const body = await req.json().catch(() => ({}));
  if (body.confirm !== "DELETE") return json({ error: "Type DELETE to confirm." }, 400);

  // As the player, so the database checks their sign-in and two-step code.
  const asPlayer = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: prep, error: prepError } = await asPlayer.rpc("account_delete_prepare");
  if (prepError) return json({ error: prepError.message }, 403);

  const files: string[] = Array.isArray(prep?.files) ? prep.files : [];
  if (files.length) {
    const { error } = await admin.storage.from("bug-reports").remove(files);
    if (error) console.error("delete-account: removing bug report zips failed", error);
  }

  const { error: delError } = await admin.auth.admin.deleteUser(user.id);
  if (delError) {
    console.error("delete-account: deleting the account failed", delError);
    return json({ error: "Couldn't delete the account. Try again, or use Report a bug." }, 500);
  }
  return json({ ok: true });
});

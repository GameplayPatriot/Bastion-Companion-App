-- Bastion: orgs, checked through RSI.
--   * orgs:          every org Bastion has seen on a verified player's RSI page.
--                    An org is "active" in Bastion once the developer approves
--                    someone as its first admin.
--   * org_members:   who is in which org: read from RSI (source 'rsi'), or let
--                    in by an org admin because their membership is hidden on
--                    RSI (source 'approved').
--   * org_requests:  "set up my org in Bastion" (to the developer) and "let me
--                    in, my membership is hidden" (to the org's admins).
-- Players can't read or change these tables directly: everything goes through
-- the functions below. The RSI page is read by the rsi-verify server function.

create table if not exists public.orgs (
  sid         text primary key check (sid ~ '^[A-Z0-9_-]{1,20}$'),
  name        text not null default '' check (char_length(name) <= 80),
  active      boolean not null default false,
  approved_at timestamptz,
  created_at  timestamptz not null default now()
);

create table if not exists public.org_members (
  user_id    uuid not null references auth.users(id) on delete cascade,
  sid        text not null references public.orgs(sid) on delete cascade,
  rank       text check (char_length(rank) <= 60),
  is_main    boolean not null default false,
  source     text not null default 'rsi' check (source in ('rsi', 'approved')),
  role       text not null default 'member' check (role in ('member', 'admin')),
  checked_at timestamptz not null default now(),
  primary key (user_id, sid)
);
create index if not exists org_members_sid on public.org_members (sid);

create table if not exists public.org_requests (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  sid        text not null references public.orgs(sid) on delete cascade,
  kind       text not null check (kind in ('admin', 'join')),
  status     text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  note       text check (char_length(note) <= 300),
  reply      text check (char_length(reply) <= 300),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null
);
-- One open request of each kind per player and org.
create unique index if not exists org_requests_open on public.org_requests (user_id, sid, kind) where status = 'pending';

alter table public.profiles add column if not exists orgs_checked_at timestamptz;

alter table public.orgs enable row level security;
alter table public.org_members enable row level security;
alter table public.org_requests enable row level security;
revoke all on public.orgs, public.org_members, public.org_requests from anon, authenticated;
grant select, insert, update, delete on public.orgs, public.org_members, public.org_requests to service_role;
grant update (orgs_checked_at) on public.profiles to service_role;

-- A player's display name for org lists: verified handle, else Discord name.
create or replace function public.player_name(p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(case when p.rsi_verified_at is not null then p.rsi_handle end,
                  u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', 'Player')
    from auth.users u left join public.profiles p on p.id = u.id where u.id = p_id;
$$;

-- Ready to use org tools: signed in, two-step done if it's on, not suspended.
create or replace function public.player_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
     and public.two_step_ok()
     and not exists (select 1 from public.profiles where id = auth.uid() and suspended_at is not null);
$$;

-- The same, with a clear reason when it isn't.
create or replace function public.player_check() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.two_step_ok() then raise exception 'Enter your two-step code first' using errcode = '42501'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and suspended_at is not null) then
    raise exception 'This account is suspended' using errcode = '42501';
  end if;
end $$;

create or replace function public.is_org_admin(p_sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.org_members m join public.orgs o on o.sid = m.sid
                  where m.user_id = auth.uid() and m.sid = upper(p_sid) and m.role = 'admin' and o.active);
$$;

-- ---------------------------------------------------------------------------
-- Players
-- ---------------------------------------------------------------------------

-- Your orgs, and your open requests.
create or replace function public.my_orgs() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.player_check();
  return jsonb_build_object(
    'checked_at', (select orgs_checked_at from public.profiles where id = auth.uid()),
    'orgs', (select coalesce(jsonb_agg(jsonb_build_object(
               'sid', m.sid, 'name', o.name, 'rank', m.rank, 'main', m.is_main, 'source', m.source,
               'role', m.role, 'active', o.active,
               'admins', (select count(*) from public.org_members a where a.sid = m.sid and a.role = 'admin'),
               'members', case when o.active then (select count(*) from public.org_members a where a.sid = m.sid) end,
               'pending_joins', case when m.role = 'admin' and o.active then
                  (select count(*) from public.org_requests r where r.sid = m.sid and r.kind = 'join' and r.status = 'pending') end)
             order by m.is_main desc, o.name), '[]'::jsonb)
             from public.org_members m join public.orgs o on o.sid = m.sid where m.user_id = auth.uid()),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'sid', r.sid, 'name', o.name, 'kind', r.kind, 'status', r.status, 'reply', r.reply, 'created_at', r.created_at)
             order by r.id desc), '[]'::jsonb)
             from public.org_requests r join public.orgs o on o.sid = r.sid
            where r.user_id = auth.uid() and (r.status = 'pending' or r.decided_at > now() - interval '14 days'))
  );
end $$;

-- "Set up my org in Bastion": you must be in the org on RSI, and it isn't set up yet.
create or replace function public.org_request_admin(p_sid text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.player_check();
  if not exists (select 1 from public.org_members where user_id = auth.uid() and sid = s and source = 'rsi') then
    raise exception 'Check your orgs first: you need to be in this org on RSI' using errcode = '42501';
  end if;
  if exists (select 1 from public.orgs where sid = s and active) then
    raise exception 'This org is already set up in Bastion. Ask one of its admins' using errcode = '23505';
  end if;
  insert into public.org_requests (user_id, sid, kind, note)
  values (auth.uid(), s, 'admin', left(nullif(trim(p_note), ''), 300))
  on conflict (user_id, sid, kind) where status = 'pending' do update set note = excluded.note;
end $$;

-- "Let me in, my membership is hidden on RSI": goes to the org's admins.
create or replace function public.org_request_join(p_sid text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.player_check();
  if not exists (select 1 from public.profiles where id = auth.uid() and rsi_verified_at is not null) then
    raise exception 'Verify your RSI handle first' using errcode = '42501';
  end if;
  if not exists (select 1 from public.orgs where sid = s and active) then
    raise exception 'That org isn''t set up in Bastion yet. Check the SID, or ask its leaders to set it up' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.org_members where user_id = auth.uid() and sid = s) then
    raise exception 'You''re already in this org in Bastion' using errcode = '23505';
  end if;
  insert into public.org_requests (user_id, sid, kind, note)
  values (auth.uid(), s, 'join', left(nullif(trim(p_note), ''), 300))
  on conflict (user_id, sid, kind) where status = 'pending' do update set note = excluded.note;
end $$;

-- Take back a request you made.
create or replace function public.org_cancel_request(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  delete from public.org_requests where id = p_id and user_id = auth.uid() and status = 'pending';
end $$;

-- Leave an org in Bastion (only ones you were let into; RSI orgs follow RSI).
create or replace function public.org_leave(p_sid text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  delete from public.org_members where user_id = auth.uid() and sid = upper(p_sid) and source = 'approved';
end $$;

-- ---------------------------------------------------------------------------
-- Org admins
-- ---------------------------------------------------------------------------

-- Members of an org, and its open join requests (admins), or just names (members).
create or replace function public.org_roster(p_sid text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, ''))); adm boolean;
begin
  perform public.player_check();
  if not exists (select 1 from public.org_members m join public.orgs o on o.sid = m.sid
                  where m.user_id = auth.uid() and m.sid = s and o.active) then
    raise exception 'You''re not in this org in Bastion' using errcode = '42501';
  end if;
  adm := public.is_org_admin(s);
  return jsonb_build_object(
    'sid', s, 'name', (select name from public.orgs where sid = s), 'admin', adm,
    'members', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', m.user_id, 'name', public.player_name(m.user_id), 'rank', m.rank, 'role', m.role,
                  'source', m.source, 'me', m.user_id = auth.uid()) order by (m.role = 'admin') desc, public.player_name(m.user_id)), '[]'::jsonb)
                from public.org_members m where m.sid = s),
    'requests', case when adm then (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', r.id, 'name', public.player_name(r.user_id), 'note', r.note, 'created_at', r.created_at) order by r.id), '[]'::jsonb)
                from public.org_requests r where r.sid = s and r.kind = 'join' and r.status = 'pending') end
  );
end $$;

create or replace function public.org_decide_join(p_id bigint, p_approve boolean, p_reply text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.org_requests;
begin
  perform public.player_check();
  select * into r from public.org_requests where id = p_id and kind = 'join' and status = 'pending';
  if r.id is null then raise exception 'That request is gone' using errcode = 'P0002'; end if;
  if not public.is_org_admin(r.sid) then raise exception 'Org admins only' using errcode = '42501'; end if;
  update public.org_requests set status = case when p_approve then 'approved' else 'declined' end,
         reply = left(nullif(trim(p_reply), ''), 300), decided_at = now(), decided_by = auth.uid()
   where id = p_id;
  if p_approve then
    insert into public.org_members (user_id, sid, source, role) values (r.user_id, r.sid, 'approved', 'member')
    on conflict (user_id, sid) do nothing;
  end if;
end $$;

-- Make a member an org admin, or back to member. The last admin can't step down.
create or replace function public.org_set_role(p_sid text, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.player_check();
  if not public.is_org_admin(s) then raise exception 'Org admins only' using errcode = '42501'; end if;
  if p_role not in ('member', 'admin') then raise exception 'Unknown role' using errcode = '22023'; end if;
  if p_role = 'member' and (select count(*) from public.org_members where sid = s and role = 'admin') <= 1
     and exists (select 1 from public.org_members where sid = s and user_id = p_user and role = 'admin') then
    raise exception 'An org needs at least one admin. Make someone else admin first' using errcode = '23514';
  end if;
  update public.org_members set role = p_role where sid = s and user_id = p_user;
  if not found then raise exception 'They''re not in this org in Bastion' using errcode = 'P0002'; end if;
end $$;

-- Remove someone who was let in by hand (RSI members follow RSI).
create or replace function public.org_remove(p_sid text, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.player_check();
  if not public.is_org_admin(s) then raise exception 'Org admins only' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'You can''t remove yourself' using errcode = '42501'; end if;
  delete from public.org_members where sid = s and user_id = p_user and source = 'approved';
  if not found then raise exception 'Only members let in by hand can be removed. RSI members follow RSI' using errcode = '42501'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- The developer (admin dashboard, staff with two-step)
-- ---------------------------------------------------------------------------

create or replace function public.admin_orgs() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'requests', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'sid', r.sid, 'name', o.name, 'who', public.player_name(r.user_id), 'rank', m.rank,
        'main', m.is_main, 'note', r.note, 'created_at', r.created_at,
        'members_seen', (select count(*) from public.org_members x where x.sid = r.sid)) order by r.id), '[]'::jsonb)
      from public.org_requests r join public.orgs o on o.sid = r.sid
      left join public.org_members m on m.user_id = r.user_id and m.sid = r.sid
     where r.kind = 'admin' and r.status = 'pending'),
    'orgs', (select coalesce(jsonb_agg(jsonb_build_object(
        'sid', o.sid, 'name', o.name, 'approved_at', o.approved_at,
        'members', (select count(*) from public.org_members x where x.sid = o.sid),
        'admins', (select coalesce(jsonb_agg(public.player_name(x.user_id)), '[]'::jsonb) from public.org_members x where x.sid = o.sid and x.role = 'admin'))
      order by o.name), '[]'::jsonb)
      from public.orgs o where o.active)
  );
end $$;

create or replace function public.admin_decide_org(p_id bigint, p_approve boolean, p_reply text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.org_requests;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  select * into r from public.org_requests where id = p_id and kind = 'admin' and status = 'pending';
  if r.id is null then raise exception 'That request is gone' using errcode = 'P0002'; end if;
  update public.org_requests set status = case when p_approve then 'approved' else 'declined' end,
         reply = left(nullif(trim(p_reply), ''), 300), decided_at = now(), decided_by = auth.uid()
   where id = p_id;
  if p_approve then
    update public.orgs set active = true, approved_at = coalesce(approved_at, now()) where sid = r.sid;
    update public.org_members set role = 'admin' where sid = r.sid and user_id = r.user_id;
    -- Other open "set up" requests for the same org are answered too.
    update public.org_requests set status = 'declined', reply = 'Already set up: ask its admins', decided_at = now(), decided_by = auth.uid()
     where sid = r.sid and kind = 'admin' and status = 'pending' and id <> p_id;
  end if;
  perform public.staff_note(case when p_approve then 'Approved org' else 'Declined org' end,
                            r.sid || ' · ' || public.player_name(r.user_id));
end $$;

-- Stop an org being active in Bastion (members stay listed, admins lose admin).
create or replace function public.admin_close_org(p_sid text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  update public.orgs set active = false where sid = upper(p_sid);
  if not found then raise exception 'No such org' using errcode = 'P0002'; end if;
  update public.org_members set role = 'member' where sid = upper(p_sid);
  perform public.staff_note('Closed org', upper(p_sid));
end $$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------
revoke all on function
  public.player_name(uuid), public.player_ok(), public.player_check(), public.is_org_admin(text),
  public.my_orgs(), public.org_request_admin(text, text), public.org_request_join(text, text),
  public.org_cancel_request(bigint), public.org_leave(text), public.org_roster(text),
  public.org_decide_join(bigint, boolean, text), public.org_set_role(text, uuid, text), public.org_remove(text, uuid),
  public.admin_orgs(), public.admin_decide_org(bigint, boolean, text), public.admin_close_org(text)
from public, anon, authenticated;

grant execute on function
  public.my_orgs(), public.org_request_admin(text, text), public.org_request_join(text, text),
  public.org_cancel_request(bigint), public.org_leave(text), public.org_roster(text),
  public.org_decide_join(bigint, boolean, text), public.org_set_role(text, uuid, text), public.org_remove(text, uuid),
  public.admin_orgs(), public.admin_decide_org(bigint, boolean, text), public.admin_close_org(text)
to authenticated;

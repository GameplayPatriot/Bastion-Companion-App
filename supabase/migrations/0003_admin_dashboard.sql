-- Bastion: the admin dashboard.
--   * staff:        who can open the dashboard (needs two-step to be done this session)
--   * installs:     anonymous check-ins (random install ID, version, channel, Windows version)
--   * bug_reports:  reports sent from Bastion (zips in the private "bug-reports" bucket)
--   * staff_log:    every look at an account or report, and every change, by staff
-- Players can't read or change any of these tables directly: everything goes
-- through the functions below, which check who is asking.

-- ---------------------------------------------------------------------------
-- Staff
-- ---------------------------------------------------------------------------
create table if not exists public.staff (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  role     text not null default 'admin' check (role in ('owner', 'admin')),
  added_at timestamptz not null default now()
);
alter table public.staff enable row level security;
revoke all on public.staff from anon, authenticated;

-- Your staff role, or null. Doesn't need two-step, so Bastion knows to ask for the code.
create or replace function public.staff_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.staff where user_id = auth.uid();
$$;

-- Staff, and two-step done this session.
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = auth.uid())
     and coalesce((auth.jwt() ->> 'aal') = 'aal2', false);
$$;

-- ---------------------------------------------------------------------------
-- Staff action log
-- ---------------------------------------------------------------------------
create table if not exists public.staff_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  staff_id   uuid references auth.users(id) on delete set null,
  staff_name text,
  action     text not null,
  target     text
);
alter table public.staff_log enable row level security;
revoke all on public.staff_log from anon, authenticated;

create or replace function public.staff_note(p_action text, p_target text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.staff_log (staff_id, staff_name, action, target)
  select auth.uid(),
         coalesce(case when p.rsi_verified_at is not null then p.rsi_handle end,
                  u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', 'staff'),
         left(p_action, 80), left(p_target, 200)
  from auth.users u left join public.profiles p on p.id = u.id
  where u.id = auth.uid();
end $$;

-- ---------------------------------------------------------------------------
-- Profiles: last seen, Bastion version, suspended
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists last_seen_at     timestamptz,
  add column if not exists app_version      text,
  add column if not exists suspended_at     timestamptz,
  add column if not exists suspended_reason text;

-- A suspended account can't change its profile (social tools will check this too).
drop policy if exists "not suspended" on public.profiles;
create policy "not suspended" on public.profiles as restrictive for update to authenticated
  using (suspended_at is null);

-- Signed-in players: when they last used Bastion, and which version.
create or replace function public.account_seen(p_version text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return; end if;
  update public.profiles
     set last_seen_at = now(),
         app_version  = case when left(coalesce(p_version, ''), 24) ~ '^[0-9A-Za-z.+-]+$' then left(p_version, 24) else 'unknown' end
   where id = auth.uid();
end $$;

-- ---------------------------------------------------------------------------
-- Anonymous check-ins
-- ---------------------------------------------------------------------------
create table if not exists public.installs (
  install_id uuid primary key,
  first_seen date not null default current_date,
  last_seen  date not null default current_date,
  version    text,
  channel    text,
  windows    text
);
create table if not exists public.install_days (
  day        date not null default current_date,
  install_id uuid not null,
  version    text,
  channel    text,
  primary key (day, install_id)
);
alter table public.installs enable row level security;
alter table public.install_days enable row level security;
revoke all on public.installs, public.install_days from anon, authenticated;

create or replace function public.checkin(p_install uuid, p_version text, p_channel text, p_windows text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v text := left(coalesce(p_version, ''), 24);
  c text := case when p_channel in ('stable', 'beta') then p_channel else 'other' end;
  w text := left(regexp_replace(coalesce(p_windows, ''), '[^0-9A-Za-z .()-]', '', 'g'), 40);
begin
  if p_install is null then return; end if;
  if v !~ '^[0-9A-Za-z.+-]+$' then v := 'unknown'; end if;
  insert into public.installs (install_id, version, channel, windows) values (p_install, v, c, w)
  on conflict (install_id) do update
     set last_seen = current_date, version = excluded.version, channel = excluded.channel, windows = excluded.windows;
  insert into public.install_days (day, install_id, version, channel) values (current_date, p_install, v, c)
  on conflict (day, install_id) do update set version = excluded.version, channel = excluded.channel;
  -- Day-by-day check-ins are kept for 120 days.
  delete from public.install_days where day < current_date - 120;
end $$;

-- ---------------------------------------------------------------------------
-- Bug reports
-- ---------------------------------------------------------------------------
create table if not exists public.bug_reports (
  id           bigint generated always as identity (start with 1001) primary key,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  title        text not null check (char_length(title) between 1 and 120),
  details      text not null default '' check (char_length(details) <= 4000),
  app_version  text,
  channel      text,
  windows      text,
  user_id      uuid references auth.users(id) on delete set null,
  handle       text,
  install_hash text,
  key_hash     text not null,
  file_path    text,
  file_size    integer,
  status       text not null default 'new'
               check (status in ('new', 'looking', 'fixed', 'cant_reproduce', 'closed')),
  staff_note   text check (char_length(staff_note) <= 500)
);
create index if not exists bug_reports_created on public.bug_reports (created_at);
create index if not exists bug_reports_install on public.bug_reports (install_hash, created_at);
alter table public.bug_reports enable row level security;
revoke all on public.bug_reports from anon, authenticated;

-- The private bucket for report zips (8 MB each at most).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bug-reports', 'bug-reports', false, 8388608, array['application/zip'])
on conflict (id) do nothing;
drop policy if exists "staff read bug reports" on storage.objects;
create policy "staff read bug reports" on storage.objects for select to authenticated
  using (bucket_id = 'bug-reports' and (select public.is_staff()));

-- The player's side: the status of reports they sent, by the secret key Bastion
-- kept for each one (works without an account).
create or replace function public.report_status(p_items jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'status', r.status, 'note', r.staff_note, 'updated_at', r.updated_at)), '[]'::jsonb)
  from (select (e ->> 'id')::bigint as id, e ->> 'key' as key
          from jsonb_array_elements(case when jsonb_typeof(p_items) = 'array' then p_items else '[]'::jsonb end) e
         where (e ->> 'id') ~ '^[0-9]{1,12}$' and length(e ->> 'key') between 32 and 128
         limit 50) i
  join public.bug_reports r
    on r.id = i.id and r.key_hash = encode(sha256(convert_to(i.key, 'UTF8')), 'hex');
$$;

-- ---------------------------------------------------------------------------
-- The dashboard (staff with two-step only)
-- ---------------------------------------------------------------------------
create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'today',     (select count(*) from public.install_days where day = current_date),
    'week',      (select count(distinct install_id) from public.install_days where day > current_date - 7),
    'last_week', (select count(distinct install_id) from public.install_days where day <= current_date - 7 and day > current_date - 14),
    'installs',  (select count(*) from public.installs),
    'new_week',  (select count(*) from public.installs where first_seen > current_date - 7),
    'accounts',  (select count(*) from public.profiles),
    'verified',  (select count(*) from public.profiles where rsi_verified_at is not null),
    'two_step',  (select count(distinct user_id) from auth.mfa_factors where status = 'verified'),
    'reports_new', (select count(*) from public.bug_reports where status = 'new'),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'n',
                (select count(*) from public.install_days x where x.day = d.day)) order by d.day), '[]'::jsonb)
              from (select generate_series(current_date - 13, current_date, interval '1 day')::date as day) d),
    'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', version, 'channel', channel, 'n', n) order by n desc), '[]'::jsonb)
                 from (select version, channel, count(*) as n from public.installs
                        where last_seen > current_date - 7 group by version, channel) v),
    'windows', (select coalesce(jsonb_agg(jsonb_build_object('name', windows, 'n', n) order by n desc), '[]'::jsonb)
                from (select coalesce(nullif(windows, ''), 'unknown') as windows, count(*) as n from public.installs
                       where last_seen > current_date - 7 group by 1) w)
  );
end $$;

create or replace function public.admin_accounts(p_q text, p_limit int, p_offset int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare q text := lower(trim(coalesce(p_q, '')));
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  return (
    with a as (
      select p.id,
             coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name') as discord_name,
             case when p.rsi_verified_at is not null then p.rsi_handle end as rsi_handle,
             p.app_version,
             coalesce(p.last_seen_at, u.last_sign_in_at) as last_seen,
             u.created_at,
             exists (select 1 from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified') as two_step,
             p.suspended_at is not null as suspended,
             (select s.role from public.staff s where s.user_id = p.id) as staff
        from public.profiles p join auth.users u on u.id = p.id
    ), m as (
      select * from a
       where q = '' or position(q in lower(coalesce(discord_name, '') || ' ' || coalesce(rsi_handle, ''))) > 0
    )
    select jsonb_build_object(
      'total', (select count(*) from m),
      'rows', coalesce((select jsonb_agg(to_jsonb(r)) from (
                 select * from m order by last_seen desc nulls last
                 limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) r), '[]'::jsonb))
  );
end $$;

create or replace function public.admin_account(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  select jsonb_build_object(
           'id', p.id,
           'discord_name', coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
           'rsi_handle', case when p.rsi_verified_at is not null then p.rsi_handle end,
           'rsi_verified_at', p.rsi_verified_at,
           'app_version', p.app_version,
           'last_seen', coalesce(p.last_seen_at, u.last_sign_in_at),
           'created_at', u.created_at,
           'authenticators', (select count(*) from auth.mfa_factors f where f.user_id = p.id and f.status = 'verified'),
           'bio', p.bio,
           'suspended_at', p.suspended_at,
           'suspended_reason', p.suspended_reason,
           'staff', (select s.role from public.staff s where s.user_id = p.id),
           'reports', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'title', b.title, 'status', b.status, 'created_at', b.created_at) order by b.id desc), '[]'::jsonb)
                         from public.bug_reports b where b.user_id = p.id))
    into r
    from public.profiles p join auth.users u on u.id = p.id
   where p.id = p_id;
  if r is null then raise exception 'No such account' using errcode = 'P0002'; end if;
  perform public.staff_note('Opened account', coalesce(r ->> 'rsi_handle', r ->> 'discord_name', p_id::text));
  return r;
end $$;

create or replace function public.admin_set_suspended(p_id uuid, p_on boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare who text;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  if p_id = auth.uid() or exists (select 1 from public.staff where user_id = p_id) then
    raise exception 'Staff accounts can''t be suspended here' using errcode = '42501';
  end if;
  update public.profiles
     set suspended_at = case when p_on then now() end,
         suspended_reason = case when p_on then left(nullif(trim(p_reason), ''), 200) end
   where id = p_id
  returning coalesce(case when rsi_verified_at is not null then rsi_handle end,
                     (select coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name') from auth.users u where u.id = p_id),
                     id::text) into who;
  if who is null then raise exception 'No such account' using errcode = 'P0002'; end if;
  perform public.staff_note(case when p_on then 'Suspended account' else 'Lifted suspension' end,
                            who || coalesce(' · ' || left(nullif(trim(p_reason), ''), 100), ''));
end $$;

create or replace function public.admin_reports(p_status text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(r) order by r.id desc), '[]'::jsonb) from (
    select id, created_at, updated_at, title, status, app_version, channel, handle,
           file_path is not null as has_file, file_size
      from public.bug_reports
     where coalesce(p_status, '') in ('', 'all') or status = p_status
     order by id desc limit 300) r);
end $$;

create or replace function public.admin_report(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  select jsonb_build_object('id', id, 'created_at', created_at, 'updated_at', updated_at, 'title', title,
           'details', details, 'app_version', app_version, 'channel', channel, 'windows', windows,
           'handle', handle, 'user_id', user_id, 'has_file', file_path is not null, 'file_size', file_size,
           'status', status, 'note', staff_note)
    into r from public.bug_reports where id = p_id;
  if r is null then raise exception 'No such report' using errcode = 'P0002'; end if;
  perform public.staff_note('Opened report', '#' || p_id);
  return r;
end $$;

-- Where a report's zip is kept (Bastion then downloads it as the staff member).
create or replace function public.admin_report_file(p_id bigint) returns text
language plpgsql security definer set search_path = '' as $$
declare f text;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  select file_path into f from public.bug_reports where id = p_id;
  if f is null then raise exception 'That report has no zip' using errcode = 'P0002'; end if;
  perform public.staff_note('Downloaded report', '#' || p_id);
  return f;
end $$;

create or replace function public.admin_update_report(p_id bigint, p_status text, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  if p_status not in ('new', 'looking', 'fixed', 'cant_reproduce', 'closed') then
    raise exception 'Unknown status' using errcode = '22023';
  end if;
  update public.bug_reports
     set status = p_status, staff_note = left(nullif(trim(p_note), ''), 500), updated_at = now()
   where id = p_id;
  if not found then raise exception 'No such report' using errcode = 'P0002'; end if;
  perform public.staff_note('Report status', '#' || p_id || ' → ' || p_status);
end $$;

create or replace function public.admin_log(p_limit int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(l) order by l.id desc), '[]'::jsonb) from (
    select id, at, staff_name, action, target from public.staff_log
     order by id desc limit least(greatest(coalesce(p_limit, 100), 1), 500)) l);
end $$;

-- ---------------------------------------------------------------------------
-- Who may call what. Supabase lets everyone run new functions by default, so
-- take that away and give back only what each side needs.
-- ---------------------------------------------------------------------------
revoke all on function
  public.staff_role(), public.is_staff(), public.staff_note(text, text), public.account_seen(text),
  public.checkin(uuid, text, text, text), public.report_status(jsonb),
  public.admin_overview(), public.admin_accounts(text, int, int), public.admin_account(uuid),
  public.admin_set_suspended(uuid, boolean, text), public.admin_reports(text), public.admin_report(bigint),
  public.admin_report_file(bigint), public.admin_update_report(bigint, text, text), public.admin_log(int)
from public, anon, authenticated;

grant execute on function public.checkin(uuid, text, text, text), public.report_status(jsonb) to anon, authenticated;
grant execute on function
  public.staff_role(), public.is_staff(), public.account_seen(text),
  public.admin_overview(), public.admin_accounts(text, int, int), public.admin_account(uuid),
  public.admin_set_suspended(uuid, boolean, text), public.admin_reports(text), public.admin_report(bigint),
  public.admin_report_file(bigint), public.admin_update_report(bigint, text, text), public.admin_log(int)
to authenticated;

-- The bug-report server function works with the server key.
grant select, insert, update, delete on public.bug_reports to service_role;

-- ---------------------------------------------------------------------------
-- Make yourself the owner: your verified RSI handle (change it if yours differs).
-- ---------------------------------------------------------------------------
insert into public.staff (user_id, role)
select id, 'owner' from public.profiles
 where lower(rsi_handle) = lower('GameplayPatriot') and rsi_verified_at is not null
on conflict (user_id) do update set role = 'owner';

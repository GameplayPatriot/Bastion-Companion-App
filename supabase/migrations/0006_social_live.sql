-- Bastion: the live social tabs (Crew, member profiles, Fleet, Stats, Friends, Org directory).
--   * member_share: what each player chose to share, and the shared data itself.
--                   Everything starts off; nothing is shared until the player turns it on.
--   * friends:      friend requests and friends (by verified RSI handle).
--   * orgs:         gains directory fields (listed, blurb, recruiting, play times).
-- Who sees what:
--   status, place and ship   → your orgs' members, if you share it (fresh for 10 minutes)
--   online / offline         → your orgs' members and friends, if you share your status
--   ships                    → your orgs' members and friends, if you share your ships
--   stats                    → your orgs' members, if you share stats; aUEC only if you also share amounts
-- aUEC balances are never shared. Players can't read these tables directly.

create table if not exists public.member_share (
  user_id   uuid primary key references auth.users(id) on delete cascade,
  presence  boolean not null default false,
  fleet     boolean not null default false,
  stats     boolean not null default false,
  amounts   boolean not null default false,
  status    text check (status in ('game', 'app')),
  place     text check (char_length(place) <= 80),
  ship      text check (char_length(ship) <= 80),
  activity  text check (char_length(activity) <= 40),
  seen_at   timestamptz,
  ships     jsonb not null default '[]'::jsonb,
  ships_at  timestamptz,
  stats_data jsonb not null default '{}'::jsonb,
  stats_at  timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.friends (
  a          uuid not null references auth.users(id) on delete cascade,
  b          uuid not null references auth.users(id) on delete cascade,
  asked_by   uuid not null references auth.users(id) on delete cascade,
  accepted   boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (a, b),
  check (a < b)
);

alter table public.orgs
  add column if not exists listed     boolean not null default false,
  add column if not exists blurb      text not null default '' check (char_length(blurb) <= 300),
  add column if not exists recruiting boolean not null default false,
  add column if not exists playtimes  text not null default '' check (char_length(playtimes) <= 60),
  add column if not exists focus      text not null default '' check (char_length(focus) <= 60);

alter table public.member_share enable row level security;
alter table public.friends enable row level security;
revoke all on public.member_share, public.friends from anon, authenticated;

-- Helpers -------------------------------------------------------------------

create or replace function public.shares_org(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.org_members a join public.org_members b on a.sid = b.sid join public.orgs o on o.sid = a.sid
                  where a.user_id = auth.uid() and b.user_id = p_user and o.active);
$$;

create or replace function public.is_friend(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.friends where accepted and a = least(auth.uid(), p_user) and b = greatest(auth.uid(), p_user));
$$;

-- What someone shows to the player asking.
create or replace function public.share_view(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_user, 'name', public.player_name(p_user), 'me', p_user = auth.uid(),
    'verified', exists (select 1 from public.profiles where id = p_user and rsi_verified_at is not null),
    'online', case when s.presence and s.seen_at > now() - interval '10 minutes' then s.status end,
    'seen_at', case when s.presence then s.seen_at end,
    'place', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.place end,
    'ship', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.ship end,
    'activity', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.activity end)
  from (select 1) x left join public.member_share s on s.user_id = p_user;
$$;

-- Your sharing -----------------------------------------------------------------

create or replace function public.share_settings() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.member_share;
begin
  perform public.player_check();
  insert into public.member_share (user_id) values (auth.uid()) on conflict do nothing;
  select * into r from public.member_share where user_id = auth.uid();
  return jsonb_build_object('presence', r.presence, 'fleet', r.fleet, 'stats', r.stats, 'amounts', r.amounts);
end $$;

create or replace function public.share_settings_set(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  insert into public.member_share (user_id) values (auth.uid()) on conflict do nothing;
  update public.member_share set
    presence = coalesce((p ->> 'presence')::boolean, presence),
    fleet    = coalesce((p ->> 'fleet')::boolean, fleet),
    stats    = coalesce((p ->> 'stats')::boolean, stats),
    amounts  = coalesce((p ->> 'amounts')::boolean, amounts),
    updated_at = now()
  where user_id = auth.uid();
  -- Turning something off removes what was shared.
  update public.member_share set status = null, place = null, ship = null, activity = null, seen_at = null where user_id = auth.uid() and not presence;
  update public.member_share set ships = '[]'::jsonb, ships_at = null where user_id = auth.uid() and not fleet;
  update public.member_share set stats_data = '{}'::jsonb, stats_at = null where user_id = auth.uid() and not stats;
  return public.share_settings();
end $$;

-- Sent by Bastion about once a minute while sharing is on.
create or replace function public.presence_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  update public.member_share set
    status = case when p ->> 'status' in ('game', 'app') then p ->> 'status' else 'app' end,
    place = left(nullif(trim(coalesce(p ->> 'place', '')), ''), 80),
    ship = left(nullif(trim(coalesce(p ->> 'ship', '')), ''), 80),
    activity = left(nullif(trim(coalesce(p ->> 'activity', '')), ''), 40),
    seen_at = now()
  where user_id = auth.uid() and presence and (seen_at is null or seen_at < now() - interval '20 seconds');
end $$;

create or replace function public.fleet_update(p_ships jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  update public.member_share set
    ships = (select coalesce(jsonb_agg(left(trim(v), 80)), '[]'::jsonb) from (
               select v from jsonb_array_elements_text(case when jsonb_typeof(p_ships) = 'array' then p_ships else '[]'::jsonb end) v
                where trim(v) <> '' limit 200) x),
    ships_at = now()
  where user_id = auth.uid() and fleet;
end $$;

-- Stats for the last 7 days: earned (aUEC in), missions, kills, deaths.
create or replace function public.stats_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  update public.member_share set
    stats_data = jsonb_build_object(
      'earned', greatest(0, least(coalesce((p ->> 'earned')::bigint, 0), 1000000000000)),
      'missions', greatest(0, least(coalesce((p ->> 'missions')::int, 0), 100000)),
      'kills', greatest(0, least(coalesce((p ->> 'kills')::int, 0), 100000)),
      'deaths', greatest(0, least(coalesce((p ->> 'deaths')::int, 0), 100000)),
      'hours', greatest(0, least(coalesce((p ->> 'hours')::numeric, 0), 168))),
    stats_at = now()
  where user_id = auth.uid() and stats;
end $$;

-- Org tabs ---------------------------------------------------------------------

create or replace function public.org_member_check(p_sid text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.player_check();
  if not exists (select 1 from public.org_members m join public.orgs o on o.sid = m.sid where m.user_id = auth.uid() and m.sid = upper(p_sid) and o.active) then
    raise exception 'You''re not in this org in Bastion' using errcode = '42501';
  end if;
end $$;

create or replace function public.org_crew(p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.org_member_check(s);
  return (select coalesce(jsonb_agg(public.share_view(m.user_id) || jsonb_build_object('rank', m.rank, 'role', m.role)
            order by (m.user_id = auth.uid()) desc, public.player_name(m.user_id)), '[]'::jsonb)
          from public.org_members m where m.sid = s);
end $$;

create or replace function public.org_fleet(p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.org_member_check(s);
  return jsonb_build_object(
    'members', (select count(*) from public.org_members where sid = s),
    'sharing', (select count(*) from public.org_members m join public.member_share x on x.user_id = m.user_id where m.sid = s and x.fleet),
    'owners', (select coalesce(jsonb_agg(jsonb_build_object('name', public.player_name(m.user_id), 'id', m.user_id, 'ships', x.ships,
                  'flying', case when x.presence and x.status = 'game' and x.seen_at > now() - interval '10 minutes' then x.ship end)), '[]'::jsonb)
               from public.org_members m join public.member_share x on x.user_id = m.user_id where m.sid = s and x.fleet));
end $$;

create or replace function public.org_stats(p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.org_member_check(s);
  return jsonb_build_object(
    'members', (select count(*) from public.org_members where sid = s),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('name', public.player_name(r.user_id), 'id', r.user_id, 'me', r.user_id = auth.uid(),
                -- aUEC only for those who share amounts; everyone else gets just their place in the order.
                'earned', case when r.amounts then r.earned end, 'earned_pos', r.earned_pos,
                'missions', r.missions, 'kills', r.kills, 'deaths', r.deaths, 'hours', r.hours, 'at', r.stats_at)), '[]'::jsonb)
             from (select m.user_id, x.amounts, x.stats_at,
                          (x.stats_data ->> 'earned')::bigint as earned,
                          rank() over (order by coalesce((x.stats_data ->> 'earned')::bigint, 0) desc) as earned_pos,
                          (x.stats_data ->> 'missions')::int as missions, (x.stats_data ->> 'kills')::int as kills,
                          (x.stats_data ->> 'deaths')::int as deaths, (x.stats_data ->> 'hours')::numeric as hours
                     from public.org_members m join public.member_share x on x.user_id = m.user_id
                    where m.sid = s and x.stats and x.stats_at > now() - interval '8 days') r));
end $$;

-- A member's profile: for org-mates and friends.
create or replace function public.member_profile(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x public.member_share; p public.profiles; org boolean; fr boolean;
begin
  perform public.player_check();
  org := public.shares_org(p_user); fr := public.is_friend(p_user);
  if not (org or fr or p_user = auth.uid()) then raise exception 'You can see profiles of people in your orgs and your friends' using errcode = '42501'; end if;
  select * into x from public.member_share where user_id = p_user;
  select * into p from public.profiles where id = p_user;
  return public.share_view(p_user) || jsonb_build_object(
    'bio', p.bio, 'joined', (select created_at from auth.users where id = p_user), 'friend', fr,
    'orgs', (select coalesce(jsonb_agg(jsonb_build_object('sid', o.sid, 'name', o.name, 'rank', m.rank, 'role', m.role) order by m.is_main desc), '[]'::jsonb)
               from public.org_members m join public.orgs o on o.sid = m.sid where m.user_id = p_user and o.active),
    'ships', case when x.fleet then x.ships end,
    'stats', case when x.stats and (org or p_user = auth.uid()) then x.stats_data - case when x.amounts then '' else 'earned' end end,
    'events', case when org or p_user = auth.uid() then (select count(*) from public.event_rsvps r where r.user_id = p_user and r.answer = 'going') end,
    'posts', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'item', t.item, 'price', t.price, 'unit', t.unit) order by t.created_at desc), '[]'::jsonb)
                from public.trade_posts t where t.user_id = p_user and t.status = 'open' and t.org_sid is null));
end $$;

-- Friends ----------------------------------------------------------------------

create or replace function public.friend_request(p_handle text) returns void
language plpgsql security definer set search_path = '' as $$
declare who uuid;
begin
  perform public.player_verified_check();
  select id into who from public.profiles where lower(rsi_handle) = lower(trim(coalesce(p_handle, ''))) and rsi_verified_at is not null;
  if who is null then raise exception 'No Bastion player with that verified RSI handle' using errcode = 'P0002'; end if;
  if who = auth.uid() then raise exception 'That''s you' using errcode = '22023'; end if;
  if public.blocked_between(auth.uid(), who) then raise exception 'You can''t add this player' using errcode = '42501'; end if;
  if (select count(*) from public.friends where asked_by = auth.uid() and created_at > now() - interval '1 day') >= 30 then
    raise exception 'That''s a lot of requests today. Try again tomorrow' using errcode = '54000';
  end if;
  insert into public.friends (a, b, asked_by) values (least(auth.uid(), who), greatest(auth.uid(), who), auth.uid())
  on conflict (a, b) do update set accepted = public.friends.accepted or public.friends.asked_by <> auth.uid();
end $$;

create or replace function public.friend_answer(p_user uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  if p_accept then
    update public.friends set accepted = true where a = least(auth.uid(), p_user) and b = greatest(auth.uid(), p_user) and asked_by = p_user;
  else
    delete from public.friends where a = least(auth.uid(), p_user) and b = greatest(auth.uid(), p_user);
  end if;
end $$;

create or replace function public.friends_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  return jsonb_build_object(
    'friends', (select coalesce(jsonb_agg(public.share_view(case when f.a = auth.uid() then f.b else f.a end) order by f.created_at), '[]'::jsonb)
                  from public.friends f where f.accepted and auth.uid() in (f.a, f.b)),
    'incoming', (select coalesce(jsonb_agg(jsonb_build_object('id', f.asked_by, 'name', public.player_name(f.asked_by), 'at', f.created_at)), '[]'::jsonb)
                  from public.friends f where not f.accepted and auth.uid() in (f.a, f.b) and f.asked_by <> auth.uid()),
    'outgoing', (select coalesce(jsonb_agg(jsonb_build_object('id', case when f.a = auth.uid() then f.b else f.a end, 'name', public.player_name(case when f.a = auth.uid() then f.b else f.a end), 'at', f.created_at)), '[]'::jsonb)
                  from public.friends f where not f.accepted and f.asked_by = auth.uid()));
end $$;

-- Org directory ----------------------------------------------------------------

create or replace function public.org_directory(p_q text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare q text := lower(trim(coalesce(p_q, '')));
begin
  perform public.player_check();
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'sid', o.sid, 'name', o.name, 'blurb', o.blurb, 'recruiting', o.recruiting, 'playtimes', o.playtimes, 'focus', o.focus,
      'members', (select count(*) from public.org_members m where m.sid = o.sid),
      'mine', exists (select 1 from public.org_members m where m.sid = o.sid and m.user_id = auth.uid()),
      'asked', exists (select 1 from public.org_requests r where r.sid = o.sid and r.user_id = auth.uid() and r.kind = 'join' and r.status = 'pending'))
      order by o.recruiting desc, o.name), '[]'::jsonb)
    from public.orgs o where o.active and o.listed
      and (q = '' or position(q in lower(o.name || ' ' || o.sid || ' ' || o.blurb || ' ' || o.focus)) > 0));
end $$;

create or replace function public.org_listing(p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orgs;
begin
  perform public.player_check();
  if not public.is_org_admin(p_sid) then raise exception 'Org admins only' using errcode = '42501'; end if;
  select * into o from public.orgs where sid = upper(p_sid);
  return jsonb_build_object('sid', o.sid, 'name', o.name, 'listed', o.listed, 'blurb', o.blurb, 'recruiting', o.recruiting, 'playtimes', o.playtimes, 'focus', o.focus);
end $$;

create or replace function public.org_listing_set(p_sid text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  if not public.is_org_admin(p_sid) then raise exception 'Org admins only' using errcode = '42501'; end if;
  update public.orgs set
    listed = coalesce((p ->> 'listed')::boolean, listed), recruiting = coalesce((p ->> 'recruiting')::boolean, recruiting),
    blurb = left(trim(coalesce(p ->> 'blurb', blurb)), 300), playtimes = left(trim(coalesce(p ->> 'playtimes', playtimes)), 60),
    focus = left(trim(coalesce(p ->> 'focus', focus)), 60)
  where sid = upper(p_sid);
  return public.org_listing(p_sid);
end $$;

-- Who may call what ------------------------------------------------------------
revoke all on function
  public.shares_org(uuid), public.is_friend(uuid), public.share_view(uuid), public.share_settings(), public.share_settings_set(jsonb),
  public.presence_update(jsonb), public.fleet_update(jsonb), public.stats_update(jsonb), public.org_member_check(text),
  public.org_crew(text), public.org_fleet(text), public.org_stats(text), public.member_profile(uuid),
  public.friend_request(text), public.friend_answer(uuid, boolean), public.friends_list(),
  public.org_directory(text), public.org_listing(text), public.org_listing_set(text, jsonb)
from public, anon, authenticated;

grant execute on function
  public.share_settings(), public.share_settings_set(jsonb), public.presence_update(jsonb), public.fleet_update(jsonb), public.stats_update(jsonb),
  public.org_crew(text), public.org_fleet(text), public.org_stats(text), public.member_profile(uuid),
  public.friend_request(text), public.friend_answer(uuid, boolean), public.friends_list(),
  public.org_directory(text), public.org_listing(text), public.org_listing_set(text, jsonb)
to authenticated;

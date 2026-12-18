-- Bastion: share which server (shard) you're on, for "same shard" on Crew.
-- Newer game versions send the shard name in telemetry when "Game Telemetry
-- Debug Info" is on. It follows the same rules as your place: only your
-- org-mates see it, only while you're in game, and only if you share your status.

alter table public.member_share add column if not exists shard text;

create or replace function public.presence_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  update public.member_share set
    status = case when p ->> 'status' in ('game', 'app') then p ->> 'status' else 'app' end,
    place = left(nullif(trim(coalesce(p ->> 'place', '')), ''), 80),
    ship = left(nullif(trim(coalesce(p ->> 'ship', '')), ''), 80),
    activity = left(nullif(trim(coalesce(p ->> 'activity', '')), ''), 40),
    shard = left(nullif(trim(coalesce(p ->> 'shard', '')), ''), 60),
    seen_at = now()
  where user_id = auth.uid() and presence and (seen_at is null or seen_at < now() - interval '20 seconds');
end $$;

-- Turning status sharing off already clears place and ship; clear the shard too.
create or replace function public.share_view(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_user, 'name', public.player_name(p_user), 'me', p_user = auth.uid(),
    'avatar', public.player_avatar(p_user), 'color', public.player_color(p_user),
    'verified', exists (select 1 from public.profiles where id = p_user and rsi_verified_at is not null),
    'online', case when s.presence and s.seen_at > now() - interval '10 minutes' then s.status end,
    'seen_at', case when s.presence then s.seen_at end,
    'place', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.place end,
    'ship', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.ship end,
    'activity', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.activity end,
    'shard', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.shard end)
  from (select 1) x left join public.member_share s on s.user_id = p_user;
$$;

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
  update public.member_share set status = null, place = null, ship = null, activity = null, shard = null, seen_at = null where user_id = auth.uid() and not presence;
  update public.member_share set ships = '[]'::jsonb, ships_at = null where user_id = auth.uid() and not fleet;
  update public.member_share set stats_data = '{}'::jsonb, stats_at = null where user_id = auth.uid() and not stats;
  return public.share_settings();
end $$;

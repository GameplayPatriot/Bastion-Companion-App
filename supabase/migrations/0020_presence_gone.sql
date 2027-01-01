-- Bastion: show friends and org-mates as offline the moment they close
-- Bastion, and tell "not sharing status" apart from "offline".
--
-- Closing Bastion sends status "off". Until now the server stored that as
-- "Bastion open" with a fresh time, so people looked online for 10 more
-- minutes. Now "off" moves their last "online" time back past the 10-minute
-- window (so every check of it sees them as gone at once), clears what they
-- were doing, and keeps the real time they left in left_at for "last seen".
--
-- share_view also says whether someone shares their status at all
-- (shares_status), and its seen_at is the later of the two times. Older
-- Bastion versions ignore the new key and keep working.

alter table public.member_share add column if not exists left_at timestamptz;

create or replace function public.presence_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  if p ->> 'status' = 'off' then
    update public.member_share set
      place = null, ship = null, activity = null, shard = null,
      left_at = now(),
      seen_at = now() - interval '11 minutes'
    where user_id = auth.uid() and presence;
    return;
  end if;
  update public.member_share set
    status = case when p ->> 'status' in ('game', 'app') then p ->> 'status' else 'app' end,
    place = left(nullif(trim(coalesce(p ->> 'place', '')), ''), 80),
    ship = left(nullif(trim(coalesce(p ->> 'ship', '')), ''), 80),
    activity = left(nullif(trim(coalesce(p ->> 'activity', '')), ''), 40),
    shard = left(nullif(trim(coalesce(p ->> 'shard', '')), ''), 60),
    left_at = null,
    seen_at = now()
  where user_id = auth.uid() and presence and (seen_at is null or seen_at < now() - interval '20 seconds');
end $$;

create or replace function public.share_view(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_user, 'name', public.player_name(p_user), 'me', p_user = auth.uid(),
    'avatar', public.player_avatar(p_user), 'color', public.player_color(p_user),
    'verified', exists (select 1 from public.profiles where id = p_user and rsi_verified_at is not null),
    'shares_status', coalesce(s.presence, false),
    'online', case when s.presence and s.seen_at > now() - interval '10 minutes' then s.status end,
    'seen_at', case when s.presence then greatest(s.seen_at, s.left_at) end,
    'place', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.place end,
    'ship', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.ship end,
    'activity', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.activity end,
    'shard', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.shard end)
  from (select 1) x left join public.member_share s on s.user_id = p_user;
$$;

-- As in 0009, and turning status sharing off clears left_at too.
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
  update public.member_share set status = null, place = null, ship = null, activity = null, shard = null, seen_at = null, left_at = null where user_id = auth.uid() and not presence;
  update public.member_share set ships = '[]'::jsonb, ships_at = null where user_id = auth.uid() and not fleet;
  update public.member_share set stats_data = '{}'::jsonb, stats_at = null where user_id = auth.uid() and not stats;
  return public.share_settings();
end $$;

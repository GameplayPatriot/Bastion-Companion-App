-- Bastion 0.4.3: shared stats carry nothing about aUEC.
--
-- "Earned this week" was the total of the player's balance increases, which
-- come from the game's telemetry. CIG's Star Citizen Developer Terms keep
-- telemetry on the player's own PC and don't allow pooling it across players,
-- so earnings are no longer stored, shown or ranked, even if an older copy of
-- Bastion still sends them. Missions, kills, deaths and hours come from
-- Game.log and stay. The "amounts" switch no longer does anything.

update public.member_share set stats_data = stats_data - 'earned' where stats_data ? 'earned';
update public.member_share set amounts = false where amounts;

-- Stats for the last 7 days: missions, kills, deaths, hours (all from Game.log).
create or replace function public.stats_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  update public.member_share set
    stats_data = jsonb_build_object(
      'missions', greatest(0, least(coalesce((p ->> 'missions')::int, 0), 100000)),
      'kills', greatest(0, least(coalesce((p ->> 'kills')::int, 0), 100000)),
      'deaths', greatest(0, least(coalesce((p ->> 'deaths')::int, 0), 100000)),
      'hours', greatest(0, least(coalesce((p ->> 'hours')::numeric, 0), 168))),
    stats_at = now()
  where user_id = auth.uid() and stats;
end $$;

create or replace function public.org_stats(p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.org_member_check(s);
  return jsonb_build_object(
    'members', (select count(*) from public.org_members where sid = s),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('name', public.player_name(r.user_id), 'id', r.user_id, 'me', r.user_id = auth.uid(),
                'avatar', public.player_avatar(r.user_id), 'color', public.player_color(r.user_id),
                'missions', r.missions, 'kills', r.kills, 'deaths', r.deaths, 'hours', r.hours, 'at', r.stats_at)), '[]'::jsonb)
             from (select m.user_id, x.stats_at,
                          (x.stats_data ->> 'missions')::int as missions, (x.stats_data ->> 'kills')::int as kills,
                          (x.stats_data ->> 'deaths')::int as deaths, (x.stats_data ->> 'hours')::numeric as hours
                     from public.org_members m join public.member_share x on x.user_id = m.user_id
                    where m.sid = s and x.stats and x.stats_at > now() - interval '8 days') r));
end $$;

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
    'stats', case when x.stats and (org or p_user = auth.uid()) then x.stats_data - 'earned' end,
    'events', case when org or p_user = auth.uid() then (select count(*) from public.event_rsvps r where r.user_id = p_user and r.answer = 'going') end,
    'posts', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'item', t.item, 'price', t.price, 'unit', t.unit) order by t.created_at desc), '[]'::jsonb)
                from public.trade_posts t where t.user_id = p_user and t.status = 'open' and t.org_sid is null));
end $$;

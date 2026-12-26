-- Bastion 0.4.4: you drop to offline 3 minutes after Bastion last checked in,
-- instead of 10. Bastion now checks in every minute (also when minimised or in
-- the tray) and says goodbye when it closes (0014), so this only matters when
-- it crashes or the PC loses its connection. Same functions as before, with
-- the window shortened from 10 minutes to 3; nothing else changes.

-- From 0009_shard.sql
create or replace function public.share_view(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_user, 'name', public.player_name(p_user), 'me', p_user = auth.uid(),
    'avatar', public.player_avatar(p_user), 'color', public.player_color(p_user),
    'verified', exists (select 1 from public.profiles where id = p_user and rsi_verified_at is not null),
    'online', case when s.presence and s.seen_at > now() - interval '3 minutes' then s.status end,
    'seen_at', case when s.presence then s.seen_at end,
    'place', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '3 minutes' and s.status = 'game' then s.place end,
    'ship', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '3 minutes' and s.status = 'game' then s.ship end,
    'activity', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '3 minutes' and s.status = 'game' then s.activity end,
    'shard', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '3 minutes' and s.status = 'game' then s.shard end)
  from (select 1) x left join public.member_share s on s.user_id = p_user;
$$;

-- From 0006_social_live.sql
create or replace function public.org_fleet(p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.org_member_check(s);
  return jsonb_build_object(
    'members', (select count(*) from public.org_members where sid = s),
    'sharing', (select count(*) from public.org_members m join public.member_share x on x.user_id = m.user_id where m.sid = s and x.fleet),
    'owners', (select coalesce(jsonb_agg(jsonb_build_object('name', public.player_name(m.user_id), 'id', m.user_id, 'ships', x.ships,
                  'flying', case when x.presence and x.status = 'game' and x.seen_at > now() - interval '3 minutes' then x.ship end)), '[]'::jsonb)
               from public.org_members m join public.member_share x on x.user_id = m.user_id where m.sid = s and x.fleet));
end $$;

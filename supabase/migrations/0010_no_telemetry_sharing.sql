-- Bastion 0.4.2: status sharing no longer carries anything from the game's
-- telemetry. CIG's Star Citizen Developer Terms keep telemetry on the player's
-- own PC, so ship, activity and shard (all telemetry) are no longer stored or
-- shown, even if an older copy of Bastion still sends them. Place is still
-- shared; Bastion 0.4.2 sends only the place it read from Game.log.

update public.member_share set ship = null, activity = null, shard = null;

create or replace function public.presence_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  update public.member_share set
    status = case when p ->> 'status' in ('game', 'app') then p ->> 'status' else 'app' end,
    place = left(nullif(trim(coalesce(p ->> 'place', '')), ''), 80),
    ship = null,
    activity = null,
    shard = null,
    seen_at = now()
  where user_id = auth.uid() and presence and (seen_at is null or seen_at < now() - interval '20 seconds');
end $$;

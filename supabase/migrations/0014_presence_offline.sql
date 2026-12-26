-- Bastion 0.4.4: going offline shows at once.
-- When Bastion closes it sends status 'off': your status and place are cleared
-- straight away, so friends and org members stop seeing you online, instead of
-- for the next 10 minutes. 'off' isn't held back by the 20-second limit.
-- Status sharing stays opt-in: nothing is stored unless you share your status.

create or replace function public.presence_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  if p ->> 'status' = 'off' then
    update public.member_share set place = null, ship = null, activity = null, shard = null, seen_at = null
    where user_id = auth.uid() and presence;
    return;
  end if;
  update public.member_share set
    status = case when p ->> 'status' in ('game', 'app') then p ->> 'status' else 'app' end,
    place = left(nullif(trim(coalesce(p ->> 'place', '')), ''), 80),
    ship = null,
    activity = null,
    shard = null,
    seen_at = now()
  where user_id = auth.uid() and presence and (seen_at is null or seen_at < now() - interval '20 seconds');
end $$;

-- Bastion Social Tools: fix for the two-step rule.
-- Signed-in players can't read auth.mfa_factors on this project, so the rule
-- in 0001 failed with "permission denied for table mfa_factors". This function
-- does the check with the server's permission and only answers yes or no
-- about the player asking.

create or replace function public.two_step_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
      or not exists (
        select 1 from auth.mfa_factors
        where user_id = auth.uid() and status = 'verified'
      );
$$;
revoke all on function public.two_step_ok() from public, anon;
grant execute on function public.two_step_ok() to authenticated;

drop policy if exists "two-step when turned on" on public.profiles;
create policy "two-step when turned on" on public.profiles
  as restrictive to authenticated
  using ((select public.two_step_ok()));

-- The server function runs with the server key (service_role). Newer projects
-- don't give it access to new tables automatically, so "Get my code" failed
-- with "Couldn't start the check".
grant select, insert, update, delete on public.rsi_claims to service_role;
grant select, insert, update, delete on public.profiles to service_role;

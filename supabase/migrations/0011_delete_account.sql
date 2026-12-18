-- Bastion 0.4.2: players can delete their Social Tools account and data.
--
-- The app calls the "delete-account" Edge Function, which calls
-- account_delete_prepare() as the player (so their sign-in and two-step code
-- are checked here), removes the bug report zips it returns from storage, then
-- deletes the account. Deleting the account removes, through "on delete
-- cascade": profile, RSI claim, org memberships and requests, status sharing,
-- friends, blocks, RSVPs, trade posts (and their chats), chats as a buyer,
-- two-step authenticators and the Discord sign-in. This function removes the
-- rest that would otherwise only lose its link to the player.

create or replace function public.account_delete_prepare() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  files text[];
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.two_step_ok() then raise exception 'Enter your two-step code first' using errcode = '42501'; end if;
  if exists (select 1 from public.staff where user_id = me) then
    raise exception 'Bastion staff can''t delete their account here. Remove your staff role first.' using errcode = '42501';
  end if;
  -- Messages they sent in other players' trade chats.
  delete from public.trade_messages where sender_id = me;
  -- Reports they made about other players.
  delete from public.flags where reporter_id = me;
  -- Bug reports sent with their name, and the zips (removed by the function).
  select coalesce(array_agg(file_path) filter (where file_path is not null), '{}') into files
    from public.bug_reports where user_id = me;
  delete from public.bug_reports where user_id = me;
  return jsonb_build_object('ok', true, 'files', to_jsonb(files));
end $$;
revoke all on function public.account_delete_prepare() from public, anon;
grant execute on function public.account_delete_prepare() to authenticated;

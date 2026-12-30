-- Party requests between friends: "Want to party up?". Bastion only passes
-- the question and the answer; the party itself is made in game (Bastion
-- never invites anyone or presses anything). A request lasts 10 minutes.
-- Only friends can ask each other, never a blocked player. Nothing about
-- where anyone is goes with it: only names and pictures, as on the Friends
-- page.

create table if not exists public.party_requests (
  id          bigint generated always as identity primary key,
  from_id     uuid not null references auth.users(id) on delete cascade,
  to_id       uuid not null references auth.users(id) on delete cascade,
  note        text not null default '' check (char_length(note) <= 80),
  created_at  timestamptz not null default now(),
  answer      text check (answer in ('yes', 'no')),
  answered_at timestamptz,
  check (from_id <> to_id)
);
create index if not exists party_requests_to on public.party_requests (to_id, created_at desc);
create index if not exists party_requests_from on public.party_requests (from_id, created_at desc);
alter table public.party_requests enable row level security;
revoke all on public.party_requests from anon, authenticated;

-- A player as a party request shows them: name and picture only.
create or replace function public.party_who(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p_user, 'name', public.player_name(p_user),
    'avatar', public.player_avatar(p_user), 'color', public.player_color(p_user));
$$;

-- Ask a friend. One open request to the same friend at a time (asking again
-- starts it over); at most 20 requests an hour.
create or replace function public.party_ask(p_user uuid, p_note text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare rid bigint;
begin
  perform public.player_check();
  if p_user is null or p_user = auth.uid() then raise exception 'Pick a friend' using errcode = '22023'; end if;
  if not public.is_friend(p_user) then raise exception 'You can ask your friends to party up' using errcode = '42501'; end if;
  if public.blocked_between(auth.uid(), p_user) then raise exception 'You can''t ask this player' using errcode = '42501'; end if;
  if (select count(*) from public.party_requests where from_id = auth.uid() and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'That''s a lot of party requests. Try again in a bit' using errcode = '54000';
  end if;
  delete from public.party_requests where from_id = auth.uid() and to_id = p_user and answer is null;
  insert into public.party_requests (from_id, to_id, note)
  values (auth.uid(), p_user, left(regexp_replace(trim(coalesce(p_note, '')), '[[:cntrl:]]', '', 'g'), 80))
  returning id into rid;
  return rid;
end $$;

-- Answer a request sent to you (still open, under 10 minutes old).
create or replace function public.party_answer(p_id bigint, p_yes boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  update public.party_requests set answer = case when p_yes then 'yes' else 'no' end, answered_at = now()
  where id = p_id and to_id = auth.uid() and answer is null and created_at > now() - interval '10 minutes';
  if not found then raise exception 'That request has ended' using errcode = 'P0002'; end if;
end $$;

-- Take back a request you sent.
create or replace function public.party_cancel(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  delete from public.party_requests where id = p_id and from_id = auth.uid();
end $$;

-- Your party requests: open ones sent to you, and the ones you sent in the
-- last 10 minutes with their answers. Old ones are cleared out as it goes.
create or replace function public.party_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  delete from public.party_requests where created_at < now() - interval '1 day';
  return jsonb_build_object(
    'incoming', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'from', public.party_who(r.from_id), 'note', r.note, 'at', r.created_at) order by r.created_at desc), '[]'::jsonb)
                 from public.party_requests r
                 where r.to_id = auth.uid() and r.answer is null and r.created_at > now() - interval '10 minutes'
                   and public.is_friend(r.from_id) and not public.blocked_between(auth.uid(), r.from_id)),
    'outgoing', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'to', public.party_who(r.to_id), 'note', r.note, 'at', r.created_at, 'answer', r.answer, 'answered_at', r.answered_at) order by r.created_at desc), '[]'::jsonb)
                 from public.party_requests r
                 where r.from_id = auth.uid() and r.created_at > now() - interval '10 minutes'));
end $$;

revoke all on function public.party_who(uuid), public.party_ask(uuid, text), public.party_answer(bigint, boolean),
  public.party_cancel(bigint), public.party_list() from public, anon, authenticated;
grant execute on function public.party_ask(uuid, text), public.party_answer(bigint, boolean),
  public.party_cancel(bigint), public.party_list() to authenticated;

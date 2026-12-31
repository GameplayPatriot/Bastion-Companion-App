-- A little chat on a party request: the person asking can add a question
-- ("Bounties?"), and both can send a few short lines back and forth while
-- the request is fresh. Only the two people on the request can read or
-- write it, only while they're still friends and neither has blocked the
-- other. Lines are plain text, 120 characters at most, and go with the
-- request: they're deleted with it (requests are cleared after a day).
--
-- party_list() is left as it was, so older Bastion versions keep working;
-- newer ones call party_list_v2(), which adds the chat and keeps answered
-- requests on both sides for 30 minutes so the chat can carry on.

create table if not exists public.party_messages (
  id          bigint generated always as identity primary key,
  request_id  bigint not null references public.party_requests(id) on delete cascade,
  from_id     uuid not null references auth.users(id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 120),
  created_at  timestamptz not null default now()
);
create index if not exists party_messages_request on public.party_messages (request_id, id);
create index if not exists party_messages_from on public.party_messages (from_id, created_at desc);
alter table public.party_messages enable row level security;
revoke all on public.party_messages from anon, authenticated;

-- Send a line on a request you're part of (as the asker or the one asked).
-- Open for 30 minutes after the request; at most 40 lines a request and 30
-- lines in 10 minutes from one player.
create or replace function public.party_say(p_id bigint, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.party_requests; other uuid; msg text;
begin
  perform public.player_check();
  select * into r from public.party_requests where id = p_id;
  if not found or auth.uid() not in (r.from_id, r.to_id) then raise exception 'That request has ended' using errcode = 'P0002'; end if;
  if r.created_at < now() - interval '30 minutes' then raise exception 'That chat has ended. Send a new party request' using errcode = 'P0002'; end if;
  other := case when auth.uid() = r.from_id then r.to_id else r.from_id end;
  if not public.is_friend(other) or public.blocked_between(auth.uid(), other) then raise exception 'You can''t message this player' using errcode = '42501'; end if;
  msg := left(regexp_replace(regexp_replace(trim(coalesce(p_text, '')), '[[:cntrl:]]', '', 'g'), '\s+', ' ', 'g'), 120);
  if msg = '' then raise exception 'Type a message first' using errcode = '22023'; end if;
  if (select count(*) from public.party_messages where request_id = p_id) >= 40 then
    raise exception 'That chat is full. Send a new party request' using errcode = '54000';
  end if;
  if (select count(*) from public.party_messages where from_id = auth.uid() and created_at > now() - interval '10 minutes') >= 30 then
    raise exception 'Slow down a little. Try again in a minute' using errcode = '54000';
  end if;
  insert into public.party_messages (request_id, from_id, body) values (p_id, auth.uid(), msg);
end $$;

-- The lines on a request, oldest first: who sent each (me or them), the text, when.
create or replace function public.party_chat(p_id bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.from_id = auth.uid(), 'text', m.body, 'at', m.created_at) order by m.id), '[]'::jsonb)
  from public.party_messages m where m.request_id = p_id;
$$;

-- Your party requests with their chats: ones sent to you (open for 10
-- minutes to answer; kept 30 minutes for the chat) and ones you sent.
create or replace function public.party_list_v2() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  delete from public.party_requests where created_at < now() - interval '1 day';
  return jsonb_build_object(
    'incoming', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'from', public.party_who(r.from_id), 'note', r.note, 'at', r.created_at,
                    'answer', r.answer, 'answered_at', r.answered_at, 'open', r.answer is null and r.created_at > now() - interval '10 minutes',
                    'chat', public.party_chat(r.id)) order by r.created_at desc), '[]'::jsonb)
                 from public.party_requests r
                 where r.to_id = auth.uid() and r.created_at > now() - interval '30 minutes'
                   and (r.answer is not null or r.created_at > now() - interval '10 minutes')
                   and public.is_friend(r.from_id) and not public.blocked_between(auth.uid(), r.from_id)),
    'outgoing', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'to', public.party_who(r.to_id), 'note', r.note, 'at', r.created_at,
                    'answer', r.answer, 'answered_at', r.answered_at, 'chat', public.party_chat(r.id)) order by r.created_at desc), '[]'::jsonb)
                 from public.party_requests r
                 where r.from_id = auth.uid() and r.created_at > now() - interval '30 minutes'
                   and (r.answer is not null or r.created_at > now() - interval '10 minutes')));
end $$;

revoke all on function public.party_say(bigint, text), public.party_chat(bigint), public.party_list_v2() from public, anon, authenticated;
grant execute on function public.party_say(bigint, text), public.party_list_v2() to authenticated;

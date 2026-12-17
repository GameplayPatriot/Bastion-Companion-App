-- Bastion: the calendar and the trade board.
--   * events:         Star Citizen events (edited by staff) and org events (edited by that org's admins)
--   * event_rsvps:    going / maybe / can't make it, for org events
--   * trade_posts:    WTS / WTB posts, for everyone or for one org
--   * trade_chats:    one private chat per post and buyer (pickup details stay between the two)
--   * trade_messages: the messages in those chats
--   * blocks:         players you've blocked (their posts are hidden, and they can't message you)
--   * flags:          player reports of posts, messages, events or players, for staff
-- Players can't read or change these tables directly: everything goes through the functions below.

-- ---------------------------------------------------------------------------
-- Calendar
-- ---------------------------------------------------------------------------
create table if not exists public.events (
  id          bigint generated always as identity primary key,
  scope       text not null check (scope in ('sc', 'org')),
  sid         text references public.orgs(sid) on delete cascade,
  title       text not null check (char_length(title) between 1 and 100),
  kind        text not null default '' check (char_length(kind) <= 30),
  status      text not null default 'confirmed' check (status in ('confirmed', 'expected', 'moved', 'cancelled')),
  all_day     boolean not null default false,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  was_starts_at timestamptz,
  about       text not null default '' check (char_length(about) <= 600),
  note        text not null default '' check (char_length(note) <= 300),
  rally       text not null default '' check (char_length(rally) <= 80),
  link        text not null default '' check (link = '' or (char_length(link) <= 300 and link ~ '^https://[^\s<>"]{4,}$')),
  created_by  uuid references auth.users(id) on delete set null,
  updated_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check ((scope = 'sc' and sid is null) or (scope = 'org' and sid is not null)),
  check (ends_at >= starts_at)
);
create index if not exists events_when on public.events (starts_at, ends_at);

create table if not exists public.event_rsvps (
  event_id bigint not null references public.events(id) on delete cascade,
  user_id  uuid not null references auth.users(id) on delete cascade,
  answer   text not null check (answer in ('going', 'maybe', 'no')),
  primary key (event_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Trade board
-- ---------------------------------------------------------------------------
create table if not exists public.trade_posts (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  kind       text not null check (kind in ('wts', 'wtb')),
  item       text not null check (char_length(item) between 1 and 80),
  category   text not null check (category in ('Commodity', 'Weapon', 'Armor', 'Ship component', 'Ship', 'Service', 'Misc')),
  qty        integer not null default 1 check (qty between 1 and 1000000),
  unit       text not null default '' check (unit in ('', 'SCU', 'cSCU')),
  price      bigint check (price is null or price between 0 and 100000000000),
  location   text not null default '' check (char_length(location) <= 80),
  note       text not null default '' check (char_length(note) <= 300),
  org_sid    text references public.orgs(sid) on delete cascade,
  status     text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  closed_at  timestamptz
);
create index if not exists trade_posts_open on public.trade_posts (status, created_at desc);

create table if not exists public.trade_chats (
  id           bigint generated always as identity primary key,
  post_id      bigint not null references public.trade_posts(id) on delete cascade,
  buyer_id     uuid not null references auth.users(id) on delete cascade,
  created_at   timestamptz not null default now(),
  last_at      timestamptz not null default now(),
  seller_read  timestamptz not null default now(),
  buyer_read   timestamptz not null default now(),
  unique (post_id, buyer_id)
);

create table if not exists public.trade_messages (
  id         bigint generated always as identity primary key,
  chat_id    bigint not null references public.trade_chats(id) on delete cascade,
  sender_id  uuid references auth.users(id) on delete set null,
  body       text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists trade_messages_chat on public.trade_messages (chat_id, id);
create index if not exists trade_messages_sender on public.trade_messages (sender_id, created_at);

create table if not exists public.blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create table if not exists public.flags (
  id          bigint generated always as identity primary key,
  reporter_id uuid references auth.users(id) on delete set null,
  target_id   uuid references auth.users(id) on delete set null,
  kind        text not null check (kind in ('post', 'message', 'event', 'player')),
  ref_id      bigint,
  snapshot    text not null default '' check (char_length(snapshot) <= 700),
  reason      text not null check (char_length(reason) between 1 and 300),
  status      text not null default 'open' check (status in ('open', 'done')),
  outcome     text check (char_length(outcome) <= 300),
  created_at  timestamptz not null default now(),
  handled_at  timestamptz,
  handled_by  uuid references auth.users(id) on delete set null
);

alter table public.events enable row level security;
alter table public.event_rsvps enable row level security;
alter table public.trade_posts enable row level security;
alter table public.trade_chats enable row level security;
alter table public.trade_messages enable row level security;
alter table public.blocks enable row level security;
alter table public.flags enable row level security;
revoke all on public.events, public.event_rsvps, public.trade_posts, public.trade_chats, public.trade_messages, public.blocks, public.flags
  from anon, authenticated;

-- Helpers ------------------------------------------------------------------

create or replace function public.player_verified_check() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.player_check();
  if not exists (select 1 from public.profiles where id = auth.uid() and rsi_verified_at is not null) then
    raise exception 'Verify your RSI handle first (your profile, RSI handle)' using errcode = '42501';
  end if;
end $$;

create or replace function public.blocked_between(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blocks where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a));
$$;

-- A player's main org, if it's live in Bastion (for badges).
create or replace function public.player_org(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('sid', o.sid, 'name', o.name)
    from public.org_members m join public.orgs o on o.sid = m.sid
   where m.user_id = p_id and o.active order by m.is_main desc, o.name limit 1;
$$;

create or replace function public.event_json(e public.events) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', e.id, 'scope', e.scope, 'sid', e.sid, 'org', (select name from public.orgs where sid = e.sid),
    'title', e.title, 'kind', e.kind, 'status', e.status, 'all_day', e.all_day,
    'starts_at', e.starts_at, 'ends_at', e.ends_at, 'was_starts_at', e.was_starts_at,
    'about', e.about, 'note', e.note, 'rally', e.rally, 'link', e.link,
    'host', case when e.scope = 'org' then public.player_name(e.created_by) end,
    'updated_at', e.updated_at, 'updated_by', case when e.updated_by is not null then public.player_name(e.updated_by) end,
    'going', case when e.scope = 'org' then (select count(*) from public.event_rsvps r where r.event_id = e.id and r.answer = 'going') end,
    'maybe', case when e.scope = 'org' then (select count(*) from public.event_rsvps r where r.event_id = e.id and r.answer = 'maybe') end,
    'mine', (select answer from public.event_rsvps r where r.event_id = e.id and r.user_id = auth.uid()),
    'can_edit', case when e.scope = 'org' then public.is_org_admin(e.sid) else public.is_staff() end);
$$;

-- Calendar: players ----------------------------------------------------------

-- Events between two times: Star Citizen ones for anyone (no account needed),
-- plus your orgs' events when you're signed in.
create or replace function public.events_list(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me boolean := auth.uid() is not null and public.two_step_ok()
          and not exists (select 1 from public.profiles where id = auth.uid() and suspended_at is not null);
begin
  if p_to < p_from or p_to - p_from > interval '400 days' then raise exception 'Pick a shorter range' using errcode = '22023'; end if;
  return (select coalesce(jsonb_agg(public.event_json(e) order by e.starts_at), '[]'::jsonb)
            from public.events e
           where e.ends_at >= p_from and e.starts_at <= p_to
             and (e.scope = 'sc' or (me and exists (select 1 from public.org_members m join public.orgs o on o.sid = m.sid
                                                     where m.user_id = auth.uid() and m.sid = e.sid and o.active))));
end $$;

create or replace function public.event_rsvp(p_id bigint, p_answer text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.events;
begin
  perform public.player_check();
  select * into e from public.events where id = p_id;
  if e.id is null or e.scope <> 'org' or not exists (select 1 from public.org_members where user_id = auth.uid() and sid = e.sid) then
    raise exception 'That event isn''t one of your org''s' using errcode = '42501';
  end if;
  if coalesce(p_answer, '') = '' then
    delete from public.event_rsvps where event_id = p_id and user_id = auth.uid();
  elsif p_answer in ('going', 'maybe', 'no') then
    insert into public.event_rsvps values (p_id, auth.uid(), p_answer)
    on conflict (event_id, user_id) do update set answer = excluded.answer;
  else
    raise exception 'Unknown answer' using errcode = '22023';
  end if;
  return public.event_json(e);
end $$;

-- Saving an event (shared by staff and org admins). p: title, kind, status,
-- all_day, starts_at, ends_at, about, note, rally, link; id to change one.
create or replace function public.event_write(p jsonb, p_scope text, p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.events; s timestamptz; t timestamptz; st text := coalesce(p ->> 'status', 'confirmed');
begin
  s := (p ->> 'starts_at')::timestamptz; t := coalesce((p ->> 'ends_at')::timestamptz, s);
  if s is null then raise exception 'Pick a start time' using errcode = '22023'; end if;
  if t < s then raise exception 'It ends before it starts' using errcode = '22023'; end if;
  if st not in ('confirmed', 'expected', 'moved', 'cancelled') then raise exception 'Unknown status' using errcode = '22023'; end if;
  if coalesce(p ->> 'link', '') <> '' and (char_length(p ->> 'link') > 300 or (p ->> 'link') !~ '^https://[^\s<>"]{4,}$') then
    raise exception 'Links must start with https://' using errcode = '22023';
  end if;
  if trim(coalesce(p ->> 'title', '')) = '' then raise exception 'Give it a title' using errcode = '22023'; end if;
  if (p ->> 'id') is not null then
    select * into e from public.events where id = (p ->> 'id')::bigint and scope = p_scope and sid is not distinct from p_sid;
    if e.id is null then raise exception 'No such event' using errcode = 'P0002'; end if;
    update public.events set
      title = left(trim(p ->> 'title'), 100), kind = left(coalesce(p ->> 'kind', ''), 30), status = st,
      all_day = coalesce((p ->> 'all_day')::boolean, false), starts_at = s, ends_at = t,
      was_starts_at = case when s <> e.starts_at then e.starts_at else e.was_starts_at end,
      about = left(coalesce(p ->> 'about', ''), 600), note = left(coalesce(p ->> 'note', ''), 300),
      rally = left(coalesce(p ->> 'rally', ''), 80), link = coalesce(p ->> 'link', ''),
      updated_by = auth.uid(), updated_at = now()
    where id = e.id returning * into e;
  else
    insert into public.events (scope, sid, title, kind, status, all_day, starts_at, ends_at, about, note, rally, link, created_by, updated_by)
    values (p_scope, p_sid, left(trim(p ->> 'title'), 100), left(coalesce(p ->> 'kind', ''), 30), st,
            coalesce((p ->> 'all_day')::boolean, false), s, t, left(coalesce(p ->> 'about', ''), 600),
            left(coalesce(p ->> 'note', ''), 300), left(coalesce(p ->> 'rally', ''), 80), coalesce(p ->> 'link', ''), auth.uid(), auth.uid())
    returning * into e;
  end if;
  return public.event_json(e);
end $$;

create or replace function public.org_event_save(p_sid text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.player_check();
  if not public.is_org_admin(s) then raise exception 'Org admins only' using errcode = '42501'; end if;
  if (p ->> 'id') is null and (select count(*) from public.events where sid = s and created_at > now() - interval '1 day') >= 20 then
    raise exception 'That''s a lot of events for one day. Try again tomorrow' using errcode = '54000';
  end if;
  return public.event_write(p, 'org', s);
end $$;

create or replace function public.org_event_delete(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  if not exists (select 1 from public.events e where e.id = p_id and e.scope = 'org' and public.is_org_admin(e.sid)) then
    raise exception 'Org admins only' using errcode = '42501';
  end if;
  delete from public.events where id = p_id;
end $$;

-- Calendar: staff ----------------------------------------------------------

create or replace function public.admin_events(p_view text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(public.event_json(e) order by e.starts_at), '[]'::jsonb) from public.events e
           where e.scope = 'sc' and (coalesce(p_view, 'upcoming') = 'all'
              or (p_view = 'past' and e.ends_at < now()) or (coalesce(p_view, 'upcoming') = 'upcoming' and e.ends_at >= now())));
end $$;

create or replace function public.admin_event_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  r := public.event_write(p, 'sc', null);
  perform public.staff_note(case when (p ->> 'id') is null then 'Added event' else 'Changed event' end, r ->> 'title');
  return r;
end $$;

create or replace function public.admin_event_delete(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare t text;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  delete from public.events where id = p_id and scope = 'sc' returning title into t;
  if t is null then raise exception 'No such event' using errcode = 'P0002'; end if;
  perform public.staff_note('Deleted event', t);
end $$;

-- ---------------------------------------------------------------------------
-- Trade board: players
-- ---------------------------------------------------------------------------

-- Closed posts' chats are deleted 7 days later; old posts expire after 7 days.
create or replace function public.trade_tidy() returns void
language sql security definer set search_path = '' as $$
  update public.trade_posts set status = 'closed', closed_at = now() where status = 'open' and expires_at < now();
  delete from public.trade_posts where status = 'closed' and closed_at < now() - interval '7 days';
$$;

create or replace function public.trade_post_json(t public.trade_posts) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', t.id, 'kind', t.kind, 'item', t.item, 'category', t.category, 'qty', t.qty, 'unit', t.unit, 'price', t.price,
    'location', t.location, 'note', t.note, 'org_sid', t.org_sid, 'status', t.status, 'created_at', t.created_at, 'expires_at', t.expires_at,
    'seller', public.player_name(t.user_id), 'seller_id', t.user_id, 'seller_org', public.player_org(t.user_id),
    'verified', exists (select 1 from public.profiles where id = t.user_id and rsi_verified_at is not null),
    'mine', t.user_id = auth.uid(),
    'chats', case when t.user_id = auth.uid() then (select count(*) from public.trade_chats c where c.post_id = t.id) end,
    'my_chat', (select c.id from public.trade_chats c where c.post_id = t.id and c.buyer_id = auth.uid()));
$$;

-- p_scope: 'all' (everyone's and your orgs' posts) or an org SID (that org only); p_kind: '', 'wts', 'wtb'.
create or replace function public.trade_list(p_scope text, p_kind text, p_q text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare q text := lower(trim(coalesce(p_q, ''))); sc text := upper(coalesce(p_scope, 'ALL'));
begin
  perform public.player_check();
  perform public.trade_tidy();
  return (select coalesce(jsonb_agg(public.trade_post_json(t) order by t.created_at desc), '[]'::jsonb) from (
    select t.* from public.trade_posts t
     where t.status = 'open'
       and (t.org_sid is null or exists (select 1 from public.org_members m where m.user_id = auth.uid() and m.sid = t.org_sid))
       and (sc = 'ALL' or t.org_sid = sc)
       and (coalesce(p_kind, '') = '' or t.kind = p_kind)
       and (q = '' or position(q in lower(t.item || ' ' || t.location || ' ' || t.category)) > 0)
       and not exists (select 1 from public.blocks b where b.blocker_id = auth.uid() and b.blocked_id = t.user_id)
     order by t.created_at desc limit 300) t);
end $$;

create or replace function public.trade_mine() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  perform public.trade_tidy();
  return (select coalesce(jsonb_agg(public.trade_post_json(t) order by t.status, t.created_at desc), '[]'::jsonb)
            from public.trade_posts t where t.user_id = auth.uid());
end $$;

create or replace function public.trade_post(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare t public.trade_posts; o text := nullif(upper(trim(coalesce(p ->> 'org_sid', ''))), '');
begin
  perform public.player_verified_check();
  if (select count(*) from public.trade_posts where user_id = auth.uid() and created_at > now() - interval '1 day') >= 5 then
    raise exception 'You can post 5 times a day. Try again tomorrow' using errcode = '54000';
  end if;
  if (select count(*) from public.trade_posts where user_id = auth.uid() and status = 'open') >= 15 then
    raise exception 'You have 15 open posts. Close some first' using errcode = '54000';
  end if;
  if o is not null and not exists (select 1 from public.org_members m join public.orgs g on g.sid = m.sid where m.user_id = auth.uid() and m.sid = o and g.active) then
    raise exception 'You can only post to orgs you''re in' using errcode = '42501';
  end if;
  insert into public.trade_posts (user_id, kind, item, category, qty, unit, price, location, note, org_sid)
  values (auth.uid(), p ->> 'kind', left(trim(p ->> 'item'), 80), p ->> 'category', greatest(1, coalesce((p ->> 'qty')::int, 1)),
          coalesce(p ->> 'unit', ''), (p ->> 'price')::bigint, left(trim(coalesce(p ->> 'location', '')), 80), left(trim(coalesce(p ->> 'note', '')), 300), o)
  returning * into t;
  return public.trade_post_json(t);
end $$;

create or replace function public.trade_close(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  update public.trade_posts set status = 'closed', closed_at = now() where id = p_id and user_id = auth.uid() and status = 'open';
  if not found then raise exception 'That post isn''t yours, or is already closed' using errcode = '42501'; end if;
end $$;

-- Start (or reopen) your private chat with a post's seller.
create or replace function public.trade_open_chat(p_post bigint) returns bigint
language plpgsql security definer set search_path = '' as $$
declare t public.trade_posts; c bigint;
begin
  perform public.player_verified_check();
  select * into t from public.trade_posts where id = p_post;
  if t.id is null or t.status <> 'open' then raise exception 'That post is closed' using errcode = 'P0002'; end if;
  if t.user_id = auth.uid() then raise exception 'That''s your own post' using errcode = '22023'; end if;
  if t.org_sid is not null and not exists (select 1 from public.org_members where user_id = auth.uid() and sid = t.org_sid) then
    raise exception 'That post is for its org only' using errcode = '42501';
  end if;
  if public.blocked_between(auth.uid(), t.user_id) then raise exception 'You can''t message this player' using errcode = '42501'; end if;
  select id into c from public.trade_chats where post_id = p_post and buyer_id = auth.uid();
  if c is not null then return c; end if;
  if (select count(*) from public.trade_chats where buyer_id = auth.uid() and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'You''ve started 10 chats in the last hour. Try again later' using errcode = '54000';
  end if;
  insert into public.trade_chats (post_id, buyer_id) values (p_post, auth.uid()) returning id into c;
  return c;
end $$;

-- Your chats, as buyer or seller.
create or replace function public.trade_chats_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  perform public.trade_tidy();
  return (select coalesce(jsonb_agg(x order by (x ->> 'last_at') desc), '[]'::jsonb) from (
    select jsonb_build_object(
      'id', c.id, 'post_id', t.id, 'item', t.item, 'kind', t.kind, 'post_status', t.status,
      'i_sell', t.user_id = auth.uid(),
      'with', public.player_name(case when t.user_id = auth.uid() then c.buyer_id else t.user_id end),
      'with_id', case when t.user_id = auth.uid() then c.buyer_id else t.user_id end,
      'last_at', c.last_at,
      'last', (select left(m.body, 80) from public.trade_messages m where m.chat_id = c.id order by m.id desc limit 1),
      'unread', c.last_at > case when t.user_id = auth.uid() then c.seller_read else c.buyer_read end
        and coalesce((select m.sender_id from public.trade_messages m where m.chat_id = c.id order by m.id desc limit 1), auth.uid()) <> auth.uid()) as x
    from public.trade_chats c join public.trade_posts t on t.id = c.post_id
    where c.buyer_id = auth.uid() or t.user_id = auth.uid()) s);
end $$;

-- A chat's messages (marks it read).
create or replace function public.trade_messages_list(p_chat bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.trade_chats; t public.trade_posts;
begin
  perform public.player_check();
  select * into c from public.trade_chats where id = p_chat;
  select * into t from public.trade_posts where id = c.post_id;
  if c.id is null or (c.buyer_id <> auth.uid() and t.user_id <> auth.uid()) then raise exception 'That chat isn''t yours' using errcode = '42501'; end if;
  if t.user_id = auth.uid() then update public.trade_chats set seller_read = now() where id = p_chat;
  else update public.trade_chats set buyer_read = now() where id = p_chat; end if;
  return jsonb_build_object(
    'post', public.trade_post_json(t),
    'with', public.player_name(case when t.user_id = auth.uid() then c.buyer_id else t.user_id end),
    'with_id', case when t.user_id = auth.uid() then c.buyer_id else t.user_id end,
    'blocked', public.blocked_between(c.buyer_id, t.user_id),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.sender_id = auth.uid(), 'body', m.body, 'at', m.created_at) order by m.id), '[]'::jsonb)
                   from public.trade_messages m where m.chat_id = p_chat));
end $$;

create or replace function public.trade_send(p_chat bigint, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.trade_chats; t public.trade_posts; b text := trim(coalesce(p_body, ''));
begin
  perform public.player_verified_check();
  select * into c from public.trade_chats where id = p_chat;
  select * into t from public.trade_posts where id = c.post_id;
  if c.id is null or (c.buyer_id <> auth.uid() and t.user_id <> auth.uid()) then raise exception 'That chat isn''t yours' using errcode = '42501'; end if;
  if b = '' then raise exception 'Type a message' using errcode = '22023'; end if;
  if public.blocked_between(c.buyer_id, t.user_id) then raise exception 'You can''t message this player' using errcode = '42501'; end if;
  if (select count(*) from public.trade_messages where sender_id = auth.uid() and created_at > now() - interval '1 hour') >= 60 then
    raise exception 'That''s a lot of messages. Wait a bit' using errcode = '54000';
  end if;
  insert into public.trade_messages (chat_id, sender_id, body) values (p_chat, auth.uid(), left(b, 500));
  update public.trade_chats set last_at = now(),
         seller_read = case when t.user_id = auth.uid() then now() else seller_read end,
         buyer_read = case when c.buyer_id = auth.uid() then now() else buyer_read end
   where id = p_chat;
end $$;

-- Blocking and reporting -----------------------------------------------------

create or replace function public.block_player(p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  if p_user = auth.uid() then raise exception 'That''s you' using errcode = '22023'; end if;
  if p_on then insert into public.blocks (blocker_id, blocked_id) values (auth.uid(), p_user) on conflict do nothing;
  else delete from public.blocks where blocker_id = auth.uid() and blocked_id = p_user; end if;
end $$;

create or replace function public.my_blocks() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.player_check();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', b.blocked_id, 'name', public.player_name(b.blocked_id), 'at', b.created_at) order by b.created_at desc), '[]'::jsonb)
            from public.blocks b where b.blocker_id = auth.uid());
end $$;

-- Report a post, a message, an event or a player. Staff see what was reported
-- (a copy of that one thing), never the rest of a private chat.
create or replace function public.flag_submit(p_kind text, p_ref bigint, p_user uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare who uuid; snap text := ''; r text := left(trim(coalesce(p_reason, '')), 300);
begin
  perform public.player_check();
  if r = '' then raise exception 'Say what''s wrong' using errcode = '22023'; end if;
  if (select count(*) from public.flags where reporter_id = auth.uid() and created_at > now() - interval '1 day') >= 20 then
    raise exception 'You''ve sent a lot of reports today. Try again tomorrow' using errcode = '54000';
  end if;
  if p_kind = 'post' then
    select user_id, kind || ' · ' || item || ' · ' || location || ' · ' || note into who, snap from public.trade_posts where id = p_ref;
  elsif p_kind = 'message' then
    select m.sender_id, m.body into who, snap from public.trade_messages m join public.trade_chats c on c.id = m.chat_id join public.trade_posts t on t.id = c.post_id
     where m.id = p_ref and (c.buyer_id = auth.uid() or t.user_id = auth.uid());
  elsif p_kind = 'event' then
    select created_by, title || ' · ' || about into who, snap from public.events where id = p_ref and scope = 'org'
       and exists (select 1 from public.org_members m where m.user_id = auth.uid() and m.sid = events.sid);
  elsif p_kind = 'player' then
    who := p_user; snap := coalesce(public.player_name(p_user), '');
  else
    raise exception 'Unknown report' using errcode = '22023';
  end if;
  if who is null then raise exception 'Couldn''t find that to report' using errcode = 'P0002'; end if;
  if who = auth.uid() then raise exception 'That''s yours' using errcode = '22023'; end if;
  insert into public.flags (reporter_id, target_id, kind, ref_id, snapshot, reason) values (auth.uid(), who, p_kind, p_ref, left(coalesce(snap, ''), 700), r);
end $$;

-- ---------------------------------------------------------------------------
-- Staff: player reports
-- ---------------------------------------------------------------------------
create or replace function public.admin_flags(p_status text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', f.id, 'kind', f.kind, 'ref_id', f.ref_id, 'snapshot', f.snapshot, 'reason', f.reason, 'status', f.status, 'outcome', f.outcome,
      'created_at', f.created_at, 'reporter', public.player_name(f.reporter_id), 'target', public.player_name(f.target_id), 'target_id', f.target_id,
      'target_reports', (select count(*) from public.flags g where g.target_id = f.target_id),
      'target_suspended', exists (select 1 from public.profiles p where p.id = f.target_id and p.suspended_at is not null),
      'still_there', case f.kind when 'post' then exists (select 1 from public.trade_posts where id = f.ref_id and status = 'open')
                                 when 'message' then exists (select 1 from public.trade_messages where id = f.ref_id)
                                 when 'event' then exists (select 1 from public.events where id = f.ref_id) else null end)
      order by f.id desc), '[]'::jsonb)
    from public.flags f where coalesce(p_status, 'open') = 'all' or f.status = coalesce(p_status, 'open'));
end $$;

-- Close a report; optionally remove what was reported.
create or replace function public.admin_flag_done(p_id bigint, p_remove boolean, p_outcome text) returns void
language plpgsql security definer set search_path = '' as $$
declare f public.flags;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  select * into f from public.flags where id = p_id;
  if f.id is null then raise exception 'No such report' using errcode = 'P0002'; end if;
  if p_remove then
    if f.kind = 'post' then delete from public.trade_posts where id = f.ref_id;
    elsif f.kind = 'message' then delete from public.trade_messages where id = f.ref_id;
    elsif f.kind = 'event' then delete from public.events where id = f.ref_id; end if;
  end if;
  update public.flags set status = 'done', outcome = left(nullif(trim(p_outcome), ''), 300), handled_at = now(), handled_by = auth.uid()
   where id = p_id or (p_remove and kind = f.kind and ref_id = f.ref_id and status = 'open');
  perform public.staff_note(case when p_remove then 'Removed reported ' || f.kind else 'Closed report' end,
                            '#' || p_id || ' · ' || coalesce(public.player_name(f.target_id), '?'));
end $$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------
revoke all on function
  public.player_verified_check(), public.blocked_between(uuid, uuid), public.player_org(uuid), public.event_json(public.events),
  public.events_list(timestamptz, timestamptz), public.event_rsvp(bigint, text), public.event_write(jsonb, text, text),
  public.org_event_save(text, jsonb), public.org_event_delete(bigint),
  public.admin_events(text), public.admin_event_save(jsonb), public.admin_event_delete(bigint),
  public.trade_tidy(), public.trade_post_json(public.trade_posts), public.trade_list(text, text, text), public.trade_mine(),
  public.trade_post(jsonb), public.trade_close(bigint), public.trade_open_chat(bigint), public.trade_chats_list(),
  public.trade_messages_list(bigint), public.trade_send(bigint, text),
  public.block_player(uuid, boolean), public.my_blocks(), public.flag_submit(text, bigint, uuid, text),
  public.admin_flags(text), public.admin_flag_done(bigint, boolean, text)
from public, anon, authenticated;

grant execute on function public.events_list(timestamptz, timestamptz) to anon, authenticated;
grant execute on function
  public.event_rsvp(bigint, text), public.org_event_save(text, jsonb), public.org_event_delete(bigint),
  public.admin_events(text), public.admin_event_save(jsonb), public.admin_event_delete(bigint),
  public.trade_list(text, text, text), public.trade_mine(), public.trade_post(jsonb), public.trade_close(bigint),
  public.trade_open_chat(bigint), public.trade_chats_list(), public.trade_messages_list(bigint), public.trade_send(bigint, text),
  public.block_player(uuid, boolean), public.my_blocks(), public.flag_submit(text, bigint, uuid, text),
  public.admin_flags(text), public.admin_flag_done(bigint, boolean, text)
to authenticated;

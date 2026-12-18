-- Bastion: three things for 0.4.0-beta.13.
--   * app_flags:    Bastion-wide switches set by staff. The first is telemetry_off:
--                   every Bastion stops using the game's telemetry and pauses
--                   what needs it (for when Star Citizen ships without it).
--                   Anyone can read the switches; only staff with two-step can change them.
--   * Pictures:     player rows now carry 'avatar' (the Discord picture, when the
--                   player chose it on their profile) and 'color' (their letter colour).
--                   Only cdn.discordapp.com addresses are ever returned.
--   * Sold to:      the seller marks a trade post sold to one buyer. The post
--                   closes, and the other buyers' chats get a note.

-- ---------------------------------------------------------------------------
-- Bastion-wide switches
-- ---------------------------------------------------------------------------
create table if not exists public.app_flags (
  key        text primary key check (key in ('telemetry_off')),
  value      boolean not null default false,
  note       text not null default '' check (char_length(note) <= 200),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.app_flags enable row level security;
revoke all on public.app_flags from anon, authenticated;
insert into public.app_flags (key) values ('telemetry_off') on conflict (key) do nothing;

-- Every switch, for any Bastion (signed in or not).
create or replace function public.app_flags_get() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(f.key, jsonb_build_object('on', f.value, 'note', f.note, 'at', f.updated_at)), '{}'::jsonb)
    from public.app_flags f;
$$;

create or replace function public.admin_flag_set(p_key text, p_on boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  update public.app_flags set value = coalesce(p_on, false), note = left(trim(coalesce(p_note, '')), 200),
         updated_by = auth.uid(), updated_at = now()
   where key = p_key;
  if not found then raise exception 'Unknown switch' using errcode = '22023'; end if;
  perform public.staff_note(case when p_on then 'Switch on' else 'Switch off' end,
                            p_key || case when trim(coalesce(p_note, '')) <> '' then ': ' || left(trim(p_note), 150) else '' end);
  return public.app_flags_get();
end $$;

-- ---------------------------------------------------------------------------
-- Pictures
-- ---------------------------------------------------------------------------
-- The player's Discord picture if they chose it (the default), else null.
create or replace function public.player_avatar(p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when coalesce(p.picture, 'discord') = 'discord' and a like 'https://cdn.discordapp.com/%' and char_length(a) <= 300 then a end
    from auth.users u left join public.profiles p on p.id = u.id,
         lateral (select coalesce(u.raw_user_meta_data ->> 'avatar_url', u.raw_user_meta_data ->> 'picture') as a) x
   where u.id = p_id;
$$;
create or replace function public.player_color(p_id uuid) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select letter_color::int from public.profiles where id = p_id), 0);
$$;

create or replace function public.share_view(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p_user, 'name', public.player_name(p_user), 'me', p_user = auth.uid(),
    'avatar', public.player_avatar(p_user), 'color', public.player_color(p_user),
    'verified', exists (select 1 from public.profiles where id = p_user and rsi_verified_at is not null),
    'online', case when s.presence and s.seen_at > now() - interval '10 minutes' then s.status end,
    'seen_at', case when s.presence then s.seen_at end,
    'place', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.place end,
    'ship', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.ship end,
    'activity', case when s.presence and public.shares_org(p_user) and s.seen_at > now() - interval '10 minutes' and s.status = 'game' then s.activity end)
  from (select 1) x left join public.member_share s on s.user_id = p_user;
$$;

create or replace function public.org_stats(p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s text := upper(trim(coalesce(p_sid, '')));
begin
  perform public.org_member_check(s);
  return jsonb_build_object(
    'members', (select count(*) from public.org_members where sid = s),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('name', public.player_name(r.user_id), 'id', r.user_id, 'me', r.user_id = auth.uid(),
                'avatar', public.player_avatar(r.user_id), 'color', public.player_color(r.user_id),
                -- aUEC only for those who share amounts; everyone else gets just their place in the order.
                'earned', case when r.amounts then r.earned end, 'earned_pos', r.earned_pos,
                'missions', r.missions, 'kills', r.kills, 'deaths', r.deaths, 'hours', r.hours, 'at', r.stats_at)), '[]'::jsonb)
             from (select m.user_id, x.amounts, x.stats_at,
                          (x.stats_data ->> 'earned')::bigint as earned,
                          rank() over (order by coalesce((x.stats_data ->> 'earned')::bigint, 0) desc) as earned_pos,
                          (x.stats_data ->> 'missions')::int as missions, (x.stats_data ->> 'kills')::int as kills,
                          (x.stats_data ->> 'deaths')::int as deaths, (x.stats_data ->> 'hours')::numeric as hours
                     from public.org_members m join public.member_share x on x.user_id = m.user_id
                    where m.sid = s and x.stats and x.stats_at > now() - interval '8 days') r));
end $$;

create or replace function public.friends_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  return jsonb_build_object(
    'friends', (select coalesce(jsonb_agg(public.share_view(case when f.a = auth.uid() then f.b else f.a end) order by f.created_at), '[]'::jsonb)
                  from public.friends f where f.accepted and auth.uid() in (f.a, f.b)),
    'incoming', (select coalesce(jsonb_agg(jsonb_build_object('id', f.asked_by, 'name', public.player_name(f.asked_by), 'at', f.created_at,
                                                              'avatar', public.player_avatar(f.asked_by), 'color', public.player_color(f.asked_by))), '[]'::jsonb)
                  from public.friends f where not f.accepted and auth.uid() in (f.a, f.b) and f.asked_by <> auth.uid()),
    'outgoing', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', public.player_name(o.id), 'at', o.created_at,
                                                              'avatar', public.player_avatar(o.id), 'color', public.player_color(o.id))), '[]'::jsonb)
                  from (select case when f.a = auth.uid() then f.b else f.a end as id, f.created_at
                          from public.friends f where not f.accepted and f.asked_by = auth.uid()) o));
end $$;

-- ---------------------------------------------------------------------------
-- Trade board: pictures, "Sold to", and notes from Bastion in chats
-- ---------------------------------------------------------------------------
alter table public.trade_posts add column if not exists sold_to uuid references auth.users(id) on delete set null;
alter table public.trade_posts add column if not exists sold_at timestamptz;

create or replace function public.trade_post_json(t public.trade_posts) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', t.id, 'kind', t.kind, 'item', t.item, 'category', t.category, 'qty', t.qty, 'unit', t.unit, 'price', t.price,
    'location', t.location, 'note', t.note, 'org_sid', t.org_sid, 'status', t.status, 'created_at', t.created_at, 'expires_at', t.expires_at,
    'seller', public.player_name(t.user_id), 'seller_id', t.user_id, 'seller_org', public.player_org(t.user_id),
    'seller_avatar', public.player_avatar(t.user_id), 'seller_color', public.player_color(t.user_id),
    'verified', exists (select 1 from public.profiles where id = t.user_id and rsi_verified_at is not null),
    'mine', t.user_id = auth.uid(),
    'chats', case when t.user_id = auth.uid() then (select count(*) from public.trade_chats c where c.post_id = t.id) end,
    'sold_to', case when t.user_id = auth.uid() and t.sold_to is not null then public.player_name(t.sold_to) end,
    'sold_to_me', t.sold_to = auth.uid(),
    'my_chat', (select c.id from public.trade_chats c where c.post_id = t.id and c.buyer_id = auth.uid()));
$$;

-- Your chats, as buyer or seller. A note from Bastion (no sender) counts as unread.
create or replace function public.trade_chats_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.player_check();
  perform public.trade_tidy();
  return (select coalesce(jsonb_agg(x order by (x ->> 'last_at') desc), '[]'::jsonb) from (
    select jsonb_build_object(
      'id', c.id, 'post_id', t.id, 'item', t.item, 'kind', t.kind, 'post_status', t.status,
      'i_sell', t.user_id = auth.uid(),
      'with', public.player_name(w.id), 'with_id', w.id,
      'with_avatar', public.player_avatar(w.id), 'with_color', public.player_color(w.id),
      'sold_here', t.sold_to = c.buyer_id,
      'last_at', c.last_at,
      'last', (select left(m.body, 80) from public.trade_messages m where m.chat_id = c.id order by m.id desc limit 1),
      'unread', c.last_at > case when t.user_id = auth.uid() then c.seller_read else c.buyer_read end
        and exists (select 1 from (select m.sender_id from public.trade_messages m where m.chat_id = c.id order by m.id desc limit 1) l
                     where l.sender_id is distinct from auth.uid())) as x
    from public.trade_chats c join public.trade_posts t on t.id = c.post_id,
         lateral (select case when t.user_id = auth.uid() then c.buyer_id else t.user_id end as id) w
    where c.buyer_id = auth.uid() or t.user_id = auth.uid()) s);
end $$;

-- A chat's messages (marks it read). Notes from Bastion come with 'system': true.
create or replace function public.trade_messages_list(p_chat bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.trade_chats; t public.trade_posts; w uuid;
begin
  perform public.player_check();
  select * into c from public.trade_chats where id = p_chat;
  select * into t from public.trade_posts where id = c.post_id;
  if c.id is null or (c.buyer_id <> auth.uid() and t.user_id <> auth.uid()) then raise exception 'That chat isn''t yours' using errcode = '42501'; end if;
  if t.user_id = auth.uid() then update public.trade_chats set seller_read = now() where id = p_chat;
  else update public.trade_chats set buyer_read = now() where id = p_chat; end if;
  w := case when t.user_id = auth.uid() then c.buyer_id else t.user_id end;
  return jsonb_build_object(
    'post', public.trade_post_json(t),
    'with', public.player_name(w), 'with_id', w,
    'with_avatar', public.player_avatar(w), 'with_color', public.player_color(w),
    'sold_here', t.sold_to = c.buyer_id,
    'blocked', public.blocked_between(c.buyer_id, t.user_id),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.sender_id = auth.uid(), 'system', m.sender_id is null,
                                                               'body', m.body, 'at', m.created_at) order by m.id), '[]'::jsonb)
                   from public.trade_messages m where m.chat_id = p_chat));
end $$;

-- The seller marks the post sold to the buyer in this chat.
create or replace function public.trade_mark_sold(p_chat bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.trade_chats; t public.trade_posts;
begin
  perform public.player_check();
  select * into c from public.trade_chats where id = p_chat;
  select * into t from public.trade_posts where id = c.post_id;
  if c.id is null or t.user_id <> auth.uid() then raise exception 'Only the seller can mark a post sold' using errcode = '42501'; end if;
  if t.status <> 'open' then raise exception 'That post is already closed' using errcode = '22023'; end if;
  update public.trade_posts set status = 'closed', closed_at = now(), sold_to = c.buyer_id, sold_at = now()
   where id = t.id returning * into t;
  -- A note in every chat about this post: "yours" for the buyer, "no longer available" for the rest.
  insert into public.trade_messages (chat_id, sender_id, body)
  select o.id, null,
         case when o.id = p_chat then 'The seller marked this as sold to you. Sort out the handover here.'
              else 'This post is no longer available: the seller sold it to someone else.' end
    from public.trade_chats o where o.post_id = t.id;
  update public.trade_chats set last_at = now(), seller_read = now() where post_id = t.id;
  return public.trade_post_json(t);
end $$;

-- ---------------------------------------------------------------------------
-- Who can run what
-- ---------------------------------------------------------------------------
revoke all on function
  public.app_flags_get(), public.admin_flag_set(text, boolean, text),
  public.player_avatar(uuid), public.player_color(uuid), public.trade_mark_sold(bigint)
from public, anon, authenticated;
grant execute on function public.app_flags_get() to anon, authenticated;
grant execute on function public.admin_flag_set(text, boolean, text), public.trade_mark_sold(bigint) to authenticated;

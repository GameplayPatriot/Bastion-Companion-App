-- Lookup edits: changes the Bastion team makes to ship and item pages (name,
-- description, a note, stats, editions, extra places to get it, a picture),
-- shown to everyone over the Star Citizen Wiki's and UEX's data. Also entries
-- the team adds for things those sources don't have yet ("extra:" keys).
-- Everyone can read them, signed in or not. Only staff (with two-step done)
-- can change them, and every change is kept in a history that can be undone.

create table if not exists public.lookup_edits (
  key        text primary key check (char_length(key) between 6 and 200 and key ~ '^(ship|item|extra):'),
  data       jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 24000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.lookup_edits enable row level security;
revoke all on public.lookup_edits from anon, authenticated;

create table if not exists public.lookup_edit_history (
  id      bigint generated always as identity primary key,
  key     text not null,
  before  jsonb,
  after   jsonb,
  at      timestamptz not null default now(),
  by_user uuid references auth.users(id) on delete set null
);
create index if not exists lookup_edit_history_key on public.lookup_edit_history (key, at desc);
alter table public.lookup_edit_history enable row level security;
revoke all on public.lookup_edit_history from anon, authenticated;

-- Everyone: every edit, key → data.
create or replace function public.lookup_edits_list() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(key, data), '{}'::jsonb) from public.lookup_edits;
$$;

-- Staff: save a page's edits (an empty object or null puts it back to the
-- Wiki's data). Returns the saved data.
create or replace function public.lookup_edit_set(p_key text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text := trim(coalesce(p_key, '')); old jsonb;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  if char_length(k) not between 6 and 200 or k !~ '^(ship|item|extra):' then
    raise exception 'That isn''t a Lookup page' using errcode = '22023';
  end if;
  if p_data is not null and (jsonb_typeof(p_data) <> 'object' or octet_length(p_data::text) > 24000) then
    raise exception 'Too much to save on one page' using errcode = '22023';
  end if;
  select data into old from public.lookup_edits where key = k;
  if p_data is null or p_data = '{}'::jsonb then
    delete from public.lookup_edits where key = k;
  else
    insert into public.lookup_edits (key, data, updated_by) values (k, p_data, auth.uid())
    on conflict (key) do update set data = excluded.data, updated_at = now(), updated_by = auth.uid();
  end if;
  insert into public.lookup_edit_history (key, before, after, by_user) values (k, old, nullif(p_data, '{}'::jsonb), auth.uid());
  perform public.staff_note('lookup edit', k);
  return coalesce(p_data, '{}'::jsonb);
end $$;

-- Staff: a page's changes, newest first (or every page's, with no key).
create or replace function public.lookup_edit_history(p_key text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'key', h.key, 'before', h.before, 'after', h.after,
      'at', h.at, 'by', public.player_name(h.by_user)) order by h.at desc), '[]'::jsonb)
    from (select * from public.lookup_edit_history
          where p_key is null or key = p_key order by at desc limit 60) h);
end $$;

-- Staff: undo one change (the page goes back to what it was before it).
create or replace function public.lookup_edit_undo(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h record;
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  select * into h from public.lookup_edit_history where id = p_id;
  if not found then raise exception 'That change isn''t in the history' using errcode = 'P0002'; end if;
  return public.lookup_edit_set(h.key, h.before);
end $$;

revoke all on function public.lookup_edits_list(), public.lookup_edit_set(text, jsonb),
  public.lookup_edit_history(text), public.lookup_edit_undo(bigint) from public, anon, authenticated;
grant execute on function public.lookup_edits_list() to anon, authenticated;
grant execute on function public.lookup_edit_set(text, jsonb), public.lookup_edit_history(text),
  public.lookup_edit_undo(bigint) to authenticated;

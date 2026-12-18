-- Bastion: calendar events with only a month ("Sometime in January"), that can
-- be narrowed down to a day or a time later.
--   * month_only:     the event is stored as the whole month (all day, UTC dates),
--                     and the calendar shows it as "date to be announced"
--   * was_month_only: the old date was a month, for the "Moved: it was ..." line
-- Narrowing a month-only event to a date inside the same month isn't a move.
-- Moving it to another month is.

alter table public.events add column if not exists month_only boolean not null default false;
alter table public.events add column if not exists was_month_only boolean not null default false;
alter table public.events drop constraint if exists events_month_only_all_day;
alter table public.events add constraint events_month_only_all_day check (not month_only or all_day);

create or replace function public.event_json(e public.events) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', e.id, 'scope', e.scope, 'sid', e.sid, 'org', (select name from public.orgs where sid = e.sid),
    'title', e.title, 'kind', e.kind, 'status', e.status, 'all_day', e.all_day, 'month_only', e.month_only,
    'starts_at', e.starts_at, 'ends_at', e.ends_at, 'was_starts_at', e.was_starts_at, 'was_month_only', e.was_month_only,
    'about', e.about, 'note', e.note, 'rally', e.rally, 'link', e.link,
    'host', case when e.scope = 'org' then public.player_name(e.created_by) end,
    'updated_at', e.updated_at, 'updated_by', case when e.updated_by is not null then public.player_name(e.updated_by) end,
    'going', case when e.scope = 'org' then (select count(*) from public.event_rsvps r where r.event_id = e.id and r.answer = 'going') end,
    'maybe', case when e.scope = 'org' then (select count(*) from public.event_rsvps r where r.event_id = e.id and r.answer = 'maybe') end,
    'mine', (select answer from public.event_rsvps r where r.event_id = e.id and r.user_id = auth.uid()),
    'can_edit', case when e.scope = 'org' then public.is_org_admin(e.sid) else public.is_staff() end);
$$;

-- Saving an event (shared by staff and org admins). p: title, kind, status,
-- all_day, month_only, starts_at, ends_at, about, note, rally, link; id to change one.
-- With month_only, only the month of starts_at counts.
create or replace function public.event_write(p jsonb, p_scope text, p_sid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.events; s timestamptz; t timestamptz; st text := coalesce(p ->> 'status', 'confirmed');
        mo boolean := coalesce((p ->> 'month_only')::boolean, false); moved boolean;
begin
  s := (p ->> 'starts_at')::timestamptz; t := coalesce((p ->> 'ends_at')::timestamptz, s);
  if s is null then raise exception 'Pick a start time' using errcode = '22023'; end if;
  if mo then
    s := date_trunc('month', s at time zone 'UTC') at time zone 'UTC';
    t := s + interval '1 month' - interval '1 second';
  end if;
  if t < s then raise exception 'It ends before it starts' using errcode = '22023'; end if;
  if st not in ('confirmed', 'expected', 'moved', 'cancelled') then raise exception 'Unknown status' using errcode = '22023'; end if;
  if coalesce(p ->> 'link', '') <> '' and (char_length(p ->> 'link') > 300 or (p ->> 'link') !~ '^https://[^\s<>"]{4,}$') then
    raise exception 'Links must start with https://' using errcode = '22023';
  end if;
  if trim(coalesce(p ->> 'title', '')) = '' then raise exception 'Give it a title' using errcode = '22023'; end if;
  if (p ->> 'id') is not null then
    select * into e from public.events where id = (p ->> 'id')::bigint and scope = p_scope and sid is not distinct from p_sid;
    if e.id is null then raise exception 'No such event' using errcode = 'P0002'; end if;
    -- Narrowing a month down to a date in that month isn't a move.
    moved := s <> e.starts_at
             and not (e.month_only and not mo and date_trunc('month', s at time zone 'UTC') at time zone 'UTC' = e.starts_at);
    update public.events set
      title = left(trim(p ->> 'title'), 100), kind = left(coalesce(p ->> 'kind', ''), 30), status = st,
      all_day = mo or coalesce((p ->> 'all_day')::boolean, false), month_only = mo, starts_at = s, ends_at = t,
      was_starts_at = case when moved then e.starts_at else e.was_starts_at end,
      was_month_only = case when moved then e.month_only else e.was_month_only end,
      about = left(coalesce(p ->> 'about', ''), 600), note = left(coalesce(p ->> 'note', ''), 300),
      rally = left(coalesce(p ->> 'rally', ''), 80), link = coalesce(p ->> 'link', ''),
      updated_by = auth.uid(), updated_at = now()
    where id = e.id returning * into e;
  else
    insert into public.events (scope, sid, title, kind, status, all_day, month_only, starts_at, ends_at, about, note, rally, link, created_by, updated_by)
    values (p_scope, p_sid, left(trim(p ->> 'title'), 100), left(coalesce(p ->> 'kind', ''), 30), st,
            mo or coalesce((p ->> 'all_day')::boolean, false), mo, s, t, left(coalesce(p ->> 'about', ''), 600),
            left(coalesce(p ->> 'note', ''), 300), left(coalesce(p ->> 'rally', ''), 80), coalesce(p ->> 'link', ''), auth.uid(), auth.uid())
    returning * into e;
  end if;
  return public.event_json(e);
end $$;

-- Item pictures added by the Bastion team, for items the Star Citizen Wiki has
-- no picture (or a poor one) for. Everyone can see them; only staff (with
-- two-step done) can add, replace or remove them.

-- Public bucket: one WebP per item, named by the item's game id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('item-images', 'item-images', true, 2097152, array['image/webp'])
on conflict (id) do update set public = true, file_size_limit = 2097152, allowed_mime_types = array['image/webp'];

drop policy if exists "staff add item pictures" on storage.objects;
create policy "staff add item pictures" on storage.objects for insert to authenticated
  with check (bucket_id = 'item-images' and (select public.is_staff())
              and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$');
drop policy if exists "staff replace item pictures" on storage.objects;
create policy "staff replace item pictures" on storage.objects for update to authenticated
  using (bucket_id = 'item-images' and (select public.is_staff()))
  with check (bucket_id = 'item-images' and (select public.is_staff()));
drop policy if exists "staff remove item pictures" on storage.objects;
create policy "staff remove item pictures" on storage.objects for delete to authenticated
  using (bucket_id = 'item-images' and (select public.is_staff()));
-- An upsert reads the old object first.
drop policy if exists "staff see item pictures" on storage.objects;
create policy "staff see item pictures" on storage.objects for select to authenticated
  using (bucket_id = 'item-images' and (select public.is_staff()));

-- Which items have one, and a version so Bastion fetches a replaced picture anew.
create table if not exists public.item_pictures (
  uuid       text primary key check (uuid ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  name       text check (char_length(name) <= 120),
  version    integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.item_pictures enable row level security;
revoke all on public.item_pictures from anon, authenticated;

-- Everyone (signed in or not): item id → version.
create or replace function public.item_pictures_list() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(uuid, version), '{}'::jsonb) from public.item_pictures;
$$;

-- Staff: record a picture just uploaded (or replaced). Returns its version.
create or replace function public.item_picture_set(p_uuid text, p_name text) returns integer
language plpgsql security definer set search_path = '' as $$
declare v integer; id text := lower(trim(coalesce(p_uuid, '')));
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  if id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'That isn''t an item id' using errcode = '22023';
  end if;
  insert into public.item_pictures (uuid, name, updated_by) values (id, left(coalesce(p_name, ''), 120), auth.uid())
  on conflict (uuid) do update set version = public.item_pictures.version + 1, name = excluded.name,
    updated_at = now(), updated_by = auth.uid()
  returning version into v;
  perform public.staff_note('item picture', coalesce(nullif(p_name, ''), id));
  return v;
end $$;

-- Staff: forget a picture (Bastion removes the file too).
create or replace function public.item_picture_remove(p_uuid text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff only' using errcode = '42501'; end if;
  delete from public.item_pictures where uuid = lower(trim(coalesce(p_uuid, '')));
  perform public.staff_note('item picture removed', lower(trim(coalesce(p_uuid, ''))));
end $$;

revoke all on function public.item_pictures_list(), public.item_picture_set(text, text), public.item_picture_remove(text) from public;
grant execute on function public.item_pictures_list() to anon, authenticated;
grant execute on function public.item_picture_set(text, text), public.item_picture_remove(text) to authenticated;

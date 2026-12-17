-- Bastion Social Tools, step 1: profiles, the RSI handle check, and two-step rules.
-- Run once in Supabase: SQL Editor › New query › paste › Run.
-- Safe to read: it holds structure and rules only, no secrets.

-- One profile per Bastion account. Players can only change the look of
-- their own profile; the verified RSI handle is written by the server only.
create table if not exists public.profiles (
  id              uuid primary key references auth.users (id) on delete cascade,
  picture         text not null default 'discord' check (picture in ('discord', 'letter')),
  name_choice     text not null default 'rsi' check (name_choice in ('rsi', 'display', 'username')),
  letter_color    smallint not null default 0 check (letter_color between 0 and 7),
  bio             text not null default '' check (char_length(bio) <= 200),
  rsi_handle      text,
  rsi_verified_at timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- One RSI handle can be verified on one Bastion account only.
create unique index if not exists profiles_rsi_handle_once
  on public.profiles (lower(rsi_handle)) where rsi_verified_at is not null;

-- The code a player is asked to put in their RSI bio. Only the server function
-- reads or writes this table (no policies, so players can't see it directly).
create table if not exists public.rsi_claims (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  handle       text not null,
  code         text not null,
  expires_at   timestamptz not null,
  checks       int not null default 0,
  window_start timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.rsi_claims enable row level security;

-- Nothing is allowed unless a rule below says so.
revoke all on public.profiles from anon, authenticated;
revoke all on public.rsi_claims from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (picture, name_choice, letter_color, bio) on public.profiles to authenticated;

-- A player sees and edits only their own profile (for now).
drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "edit own profile" on public.profiles;
create policy "edit own profile" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- Two-step: once a player has an authenticator, their data only opens after
-- they've entered a code this session (Supabase marks that as "aal2").
drop policy if exists "two-step when turned on" on public.profiles;
create policy "two-step when turned on" on public.profiles
  as restrictive to authenticated
  using (
    array[(select auth.jwt() ->> 'aal')] <@ (
      select case when count(id) > 0 then array['aal2'] else array['aal1', 'aal2'] end
      from auth.mfa_factors
      where (select auth.uid()) = user_id and status = 'verified'
    )
  );

-- Keep updated_at current.
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- A profile for every new account, and for accounts made before this script.
create or replace function public.make_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end;
$$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.make_profile();

insert into public.profiles (id) select id from auth.users on conflict do nothing;

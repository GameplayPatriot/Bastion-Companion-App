-- Bastion 0.4.3-beta.10: refinery orders players choose to share.
--
-- Industrial › Refinery timers can share the orders a player logs (numbers they
-- type in from the refinery terminal) so everyone's refinery calculator gets
-- better. Off unless the player turns it on, and only while signed in, so they
-- can remove what they shared. Nothing here comes from the game's telemetry.
--
-- Shared: refinery, method, material, amounts in and out, cost, time, bonus,
-- quality and the date. Never returned to anyone: who shared it.

create table if not exists public.refinery_orders (
  id bigint generated always as identity primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  shared_on date not null default current_date,
  terminal text not null check (length(terminal) between 1 and 80),
  method text not null check (length(method) between 1 and 60),
  material text not null check (length(material) between 1 and 80),
  quantity integer not null check (quantity between 1 and 10000000),
  yield integer not null check (yield >= 0 and yield <= quantity),
  cost integer not null default 0 check (cost between 0 and 100000000),
  minutes real not null check (minutes >= 0 and minutes <= 20000),
  bonus real check (bonus between -100 and 100),
  quality integer check (quality between 0 and 1000)
);
create index if not exists refinery_orders_owner on public.refinery_orders(owner);
create index if not exists refinery_orders_recent on public.refinery_orders(shared_on desc);
alter table public.refinery_orders enable row level security;
-- No direct access: only the functions below.
revoke all on public.refinery_orders from public, anon, authenticated;

-- Share orders (a JSON list). Up to 20 at once and 60 a day per player; rows
-- that don't make sense (yield above the amount in, a kept share over 90%) are
-- left out quietly. Returns how many were saved.
create or replace function public.refinery_share(orders jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  o jsonb;
  today_count integer;
  saved integer := 0;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if jsonb_typeof(orders) <> 'array' then raise exception 'Expected a list of orders'; end if;
  if jsonb_array_length(orders) > 20 then raise exception 'Up to 20 orders at once'; end if;
  select count(*) into today_count from public.refinery_orders where owner = me and shared_on = current_date;
  for o in select * from jsonb_array_elements(orders) loop
    exit when today_count + saved >= 60;
    begin
      if (o->>'quantity')::integer > 0
         and (o->>'yield')::integer >= 0
         and (o->>'yield')::numeric <= (o->>'quantity')::numeric * 0.9 then
        insert into public.refinery_orders (owner, terminal, method, material, quantity, yield, cost, minutes, bonus, quality)
        values (me, left(o->>'terminal', 80), left(o->>'method', 60), left(o->>'material', 80),
                (o->>'quantity')::integer, (o->>'yield')::integer, coalesce((o->>'cost')::integer, 0),
                (o->>'minutes')::real, nullif(o->>'bonus', '')::real, nullif(o->>'quality', '')::integer);
        saved := saved + 1;
      end if;
    exception when others then
      null; -- a row that breaks a rule is left out
    end;
  end loop;
  return saved;
end $$;
revoke all on function public.refinery_share(jsonb) from public, anon;
grant execute on function public.refinery_share(jsonb) to authenticated;

-- Remove everything you shared. Returns how many were removed.
create or replace function public.refinery_unshare() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  n integer;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  delete from public.refinery_orders where owner = me;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.refinery_unshare() from public, anon;
grant execute on function public.refinery_unshare() to authenticated;

-- Shared orders from the last 120 days, newest first, without who shared them.
-- Anyone may read them (signed in or not).
create or replace function public.refinery_shared_list() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'terminal', terminal, 'method', method, 'material', material, 'quantity', quantity,
      'yield', yield, 'cost', cost, 'minutes', minutes, 'bonus', bonus, 'quality', quality,
      'shared_on', shared_on,
      'mine', owner = auth.uid())), '[]'::jsonb)
  from (select * from public.refinery_orders where shared_on >= current_date - 120
        order by shared_on desc, id desc limit 3000) r;
$$;
revoke all on function public.refinery_shared_list() from public;
grant execute on function public.refinery_shared_list() to anon, authenticated;

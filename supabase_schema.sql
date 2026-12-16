-- Run once in Supabase SQL Editor (Project: uspcpkohblqmijsdhokg)
create table if not exists public.fayda_purchases (
  ref text primary key,
  email text not null,
  plan text,
  method text,
  etb numeric default 0,
  conv integer default 0,
  st text default 'pending',
  receipt_url text,
  ts bigint default (extract(epoch from now()) * 1000)::bigint
);

create table if not exists public.fayda_users (
  email text primary key,
  name text,
  password_hash text,
  credits_left integer default 3,
  credits_used integer default 0,
  credits_total integer default 3,
  status text default 'active',
  updated_at timestamptz default now()
);

create table if not exists public.fayda_bridge_state (
  id text primary key,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now()
);

alter table public.fayda_purchases enable row level security;
alter table public.fayda_users enable row level security;
alter table public.fayda_bridge_state enable row level security;

drop policy if exists "public_all_purchases" on public.fayda_purchases;
create policy "public_all_purchases" on public.fayda_purchases for all using (true) with check (true);

drop policy if exists "public_all_users" on public.fayda_users;
create policy "public_all_users" on public.fayda_users for all using (true) with check (true);

drop policy if exists "public_all_bridge" on public.fayda_bridge_state;
create policy "public_all_bridge" on public.fayda_bridge_state for all using (true) with check (true);

-- Drop conflicting 2-arg overload if present so PostgREST resolves public.fayda_api(jsonb) cleanly.
drop function if exists public.fayda_api(text, jsonb);

-- Run once in the Supabase SQL Editor. Removes the public policies and locks every table.
create table if not exists public.fayda_users (email text primary key, name text, status text default 'active', updated_at timestamptz default now());
alter table public.fayda_users
  add column if not exists pass_hash text,
  add column if not exists credits_left numeric default 3,
  add column if not exists credits_used numeric default 0,
  add column if not exists credits_total numeric default 3,
  add column if not exists created_at timestamptz default now();
alter table public.fayda_users alter column credits_left type numeric, alter column credits_used type numeric, alter column credits_total type numeric;
alter table public.fayda_users drop column if exists password_hash;

create table if not exists public.fayda_purchases (ref text primary key, email text not null, plan text, method text, etb numeric default 0, conv numeric default 0, st text default 'pending', ts bigint);
alter table public.fayda_purchases
  add column if not exists account text,
  add column if not exists reason text,
  add column if not exists credited numeric,
  add column if not exists source text;

create table if not exists public.fayda_credits (ref text primary key, amount numeric not null, account text not null, payer text, raw text, source text, created_at timestamptz default now());
create table if not exists public.fayda_config (key text primary key, value jsonb not null);
create table if not exists public.fayda_uses (id bigint generated always as identity primary key, email text, cost numeric, fcn text, file text, ts timestamptz default now());

drop table if exists public.fayda_bridge_state;
drop policy if exists "public_all_purchases" on public.fayda_purchases;
drop policy if exists "public_all_users" on public.fayda_users;
do $$ declare t text; begin
  foreach t in array array['fayda_users','fayda_purchases','fayda_credits','fayda_config','fayda_uses'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

create or replace function public.fayda_approve(p_ref text, p_amount numeric, p_source text) returns boolean language plpgsql as $$
declare r public.fayda_purchases; v_rate numeric := 10; v_add numeric;
begin
  select * into r from public.fayda_purchases where ref = p_ref for update;
  if not found or r.st = 'approved' then return false; end if;
  select coalesce((value #>> '{}')::numeric, 10) into v_rate from public.fayda_config where key = 'rate';
  if v_rate is null or v_rate <= 0 then v_rate := 10; end if;
  v_add := greatest(0, coalesce(p_amount, r.etb, 0));
  if v_add <= 0 then return false; end if;
  update public.fayda_purchases
     set st = 'approved',
         reason = null,
         etb = v_add,
         conv = round(v_add / v_rate, 2),
         credited = v_add,
         source = p_source
   where ref = p_ref;
  update public.fayda_users
     set credits_left = credits_left + v_add,
         credits_total = credits_total + v_add,
         updated_at = now()
   where email = r.email;
  return true;
end $$;

create or replace function public.fayda_adjust(p_email text, p_delta numeric) returns void language sql as $$
  update public.fayda_users set credits_left = greatest(0, credits_left + p_delta), credits_total = credits_total + greatest(0, p_delta), updated_at = now() where email = p_email;
$$;

create or replace function public.fayda_use(p_email text, p_cost numeric) returns boolean language plpgsql as $$
begin
  update public.fayda_users set credits_left = credits_left - p_cost, credits_used = credits_used + p_cost, updated_at = now()
   where email = p_email and credits_left >= p_cost and status = 'active';
  return found;
end $$;

revoke execute on function public.fayda_approve, public.fayda_adjust, public.fayda_use from public, anon, authenticated;
grant execute on function public.fayda_approve, public.fayda_adjust, public.fayda_use to service_role;

insert into public.fayda_config values
 ('plans', '[["Beginner",100,3,["3 ID Conversions","Priority processing","33.33 ETB / ID"]],["Basic",500,16,["16 ID Conversions","Priority processing","31.25 ETB / ID"]],["Standard Plan",1200,40,["40 ID Conversions","Priority processing","30 ETB / ID"],"Most Popular"],["Printing Pro",4000,150,["150 ID Conversions","Fast processing","26.66 ETB / ID"]],["Enterprise Plan",14000,700,["700 ID Conversions","50% Bulk Discount","20 ETB / ID"]]]'),
 ('pay_accounts', '[["Telebirr — Ermias Firew (Primary)","Ermias Firew Mulugeta","0902682361","Pay using Telebirr mobile money"],["Telebirr — Ermias Firew (Secondary)","Ermias Firew Mulugeta","0920889688","Pay using Telebirr mobile money"]]'),
 ('free', '30'),
 ('rate', '10'),
 ('min_deposit', '0')
on conflict (key) do nothing;

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.fayda_messages (
  id bigint generated always as identity primary key,
  email text not null,
  sender text not null check (sender in ('user','admin')),
  body text not null,
  ts bigint not null,
  read boolean not null default false
);
create index if not exists fayda_messages_email_id on public.fayda_messages (email, id);
create index if not exists fayda_messages_unread on public.fayda_messages (sender, read);
alter table public.fayda_messages enable row level security;
revoke all on public.fayda_messages from anon, authenticated;

create table if not exists public.fayda_secrets (key text primary key, value text not null);
alter table public.fayda_secrets enable row level security;
revoke all on public.fayda_secrets from anon, authenticated;
insert into public.fayda_secrets (key, value) values ('token_secret', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;
update public.fayda_secrets set value = encode(extensions.gen_random_bytes(32), 'hex')
 where key = 'token_secret' and value = 'PASTE_YOUR_TOKEN_SECRET_HERE';

insert into public.fayda_secrets (key, value) values ('admin_email', 'ermiasfirew1@gmail.com') on conflict (key) do nothing;
insert into public.fayda_secrets (key, value) values ('admin_hash', extensions.crypt('admin123', extensions.gen_salt('bf', 8))) on conflict (key) do nothing;
insert into public.fayda_secrets (key, value) values ('sms_secret', encode(extensions.gen_random_bytes(24), 'hex')) on conflict (key) do nothing;
insert into public.fayda_secrets (key, value) values ('birrverify_api_key', 'bv_live_itbLUuDJ3Y3l4b4J6Fz0BnyB8RawryDG1deRuuXi') on conflict (key) do update set value = excluded.value;
insert into public.fayda_secrets (key, value) values ('verify_et_api_key', '') on conflict (key) do nothing;
insert into public.fayda_secrets (key, value) values ('veritas_api_key', 'sk_live_51bc82305cc570d18fbe63634abae191b7a7d9feed0b2ee1') on conflict (key) do update set value = excluded.value;

create or replace function public.fayda_auth(p_token text, p_role text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare parts text[]; secret text; payload jsonb;
begin
  parts := string_to_array(coalesce(p_token, ''), '.');
  if array_length(parts, 1) is distinct from 2 then raise exception 'Session expired. Please sign in again.'; end if;
  select value into secret from public.fayda_secrets where key = 'token_secret';
  if secret is null or secret = '' or secret = 'PASTE_YOUR_TOKEN_SECRET_HERE' then
    raise exception 'Messages are not set up yet: save your TOKEN_SECRET in fayda_secrets (see schema.sql)';
  end if;
  if encode(extensions.hmac(convert_to(parts[1], 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'hex') <> parts[2] then
    raise exception 'Session expired. Please sign in again.';
  end if;
  payload := convert_from(decode(parts[1], 'base64'), 'UTF8')::jsonb;
  if payload->>'role' is distinct from p_role or (payload->>'exp')::numeric <= extract(epoch from now()) * 1000 then
    raise exception 'Session expired. Please sign in again.';
  end if;
  return lower(payload->>'sub');
end $$;

create or replace function public.fayda_msg_list(p_token text, p_since bigint default 0, p_open boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_email text; v_status text; v_rows jsonb; v_unread bigint;
begin
  v_email := public.fayda_auth(p_token, 'user');
  select status into v_status from public.fayda_users where email = v_email;
  if v_status is null then raise exception 'Session expired. Please sign in again.'; end if;
  if v_status = 'suspended' then raise exception 'This account has been suspended'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'from', m.sender, 'text', m.body, 't', m.ts, 'read', m.read) order by m.id), '[]'::jsonb) into v_rows
    from (select * from public.fayda_messages where email = v_email and id > coalesce(p_since, 0) order by id limit 500) m;
  if p_open then
    update public.fayda_messages set read = true where email = v_email and sender = 'admin' and not read;
  end if;
  select count(*) into v_unread from public.fayda_messages where email = v_email and sender = 'admin' and not read;
  return jsonb_build_object('messages', v_rows, 'unread', v_unread);
end $$;

create or replace function public.fayda_msg_send(p_token text, p_text text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_email text; v_status text; v_text text; v_row public.fayda_messages;
begin
  v_email := public.fayda_auth(p_token, 'user');
  select status into v_status from public.fayda_users where email = v_email;
  if v_status is null then raise exception 'Session expired. Please sign in again.'; end if;
  if v_status = 'suspended' then raise exception 'This account has been suspended'; end if;
  v_text := btrim(replace(coalesce(p_text, ''), E'\r\n', E'\n'));
  if v_text = '' then raise exception 'Write a message first'; end if;
  if char_length(v_text) > 1000 then raise exception 'Message is too long (max 1000 characters)'; end if;
  if (select count(*) from public.fayda_messages where email = v_email and sender = 'user' and ts >= (extract(epoch from now()) * 1000)::bigint - 60000) >= 10 then
    raise exception 'You are sending too fast. Please wait a moment.';
  end if;
  insert into public.fayda_messages (email, sender, body, ts) values (v_email, 'user', v_text, (extract(epoch from clock_timestamp()) * 1000)::bigint) returning * into v_row;
  return jsonb_build_object('ok', true, 'message', jsonb_build_object('id', v_row.id, 'from', v_row.sender, 'text', v_row.body, 't', v_row.ts, 'read', v_row.read));
end $$;

create or replace function public.fayda_admin_threads(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_threads jsonb; v_unread bigint;
begin
  perform public.fayda_auth(p_token, 'admin');
  select coalesce(jsonb_agg(jsonb_build_object('email', t.email, 'last', t.body, 'from', t.sender, 't', t.ts, 'unread', t.unread) order by t.ts desc), '[]'::jsonb)
    into v_threads
    from (
      select distinct on (m.email) m.email, m.body, m.sender, m.ts,
        (select count(*) from public.fayda_messages u where u.email = m.email and u.sender = 'user' and not u.read) as unread
      from public.fayda_messages m order by m.email, m.id desc
    ) t;
  select count(*) into v_unread from public.fayda_messages where sender = 'user' and not read;
  return jsonb_build_object('threads', v_threads, 'unread', v_unread);
end $$;

create or replace function public.fayda_admin_msg_list(p_token text, p_email text, p_since bigint default 0) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_email text := lower(btrim(coalesce(p_email, ''))); v_rows jsonb;
begin
  perform public.fayda_auth(p_token, 'admin');
  if position('@' in v_email) = 0 then raise exception 'Choose a customer'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'from', m.sender, 'text', m.body, 't', m.ts, 'read', (m.read or m.sender = 'user')) order by m.id), '[]'::jsonb) into v_rows
    from (select * from public.fayda_messages where email = v_email and id > coalesce(p_since, 0) order by id limit 500) m;
  update public.fayda_messages set read = true where email = v_email and sender = 'user' and not read;
  return jsonb_build_object('messages', v_rows);
end $$;

create or replace function public.fayda_admin_msg_send(p_token text, p_email text, p_text text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_email text := lower(btrim(coalesce(p_email, ''))); v_text text; v_row public.fayda_messages;
begin
  perform public.fayda_auth(p_token, 'admin');
  if position('@' in v_email) = 0 then raise exception 'Choose a customer'; end if;
  if not exists (select 1 from public.fayda_users where email = v_email) then raise exception 'No customer with this email'; end if;
  v_text := btrim(replace(coalesce(p_text, ''), E'\r\n', E'\n'));
  if v_text = '' then raise exception 'Write a message first'; end if;
  if char_length(v_text) > 1000 then raise exception 'Message is too long (max 1000 characters)'; end if;
  insert into public.fayda_messages (email, sender, body, ts) values (v_email, 'admin', v_text, (extract(epoch from clock_timestamp()) * 1000)::bigint) returning * into v_row;
  return jsonb_build_object('ok', true, 'message', jsonb_build_object('id', v_row.id, 'from', v_row.sender, 'text', v_row.body, 't', v_row.ts, 'read', v_row.read));
end $$;

drop function if exists public.fayda_threads();
revoke execute on function public.fayda_auth(text, text) from public, anon, authenticated;
revoke execute on function public.fayda_msg_list(text, bigint, boolean), public.fayda_msg_send(text, text),
  public.fayda_admin_threads(text), public.fayda_admin_msg_list(text, text, bigint), public.fayda_admin_msg_send(text, text, text) from public;
grant execute on function public.fayda_msg_list(text, bigint, boolean), public.fayda_msg_send(text, text),
  public.fayda_admin_threads(text), public.fayda_admin_msg_list(text, text, bigint), public.fayda_admin_msg_send(text, text, text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';

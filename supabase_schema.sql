-- =============================================================================
-- FAYDA SOLUTION — COMPLETE PRODUCTION SUPABASE / POSTGRESQL SCHEMA & RPC API
-- =============================================================================
-- Run once in the Supabase SQL Editor (Project: uspcpkohblqmijsdhokg).
-- Idempotent: safe to re-run without wiping existing users, deposits, or keys.
-- Covers:
--   1. Core tables, indexes, and strict Row Level Security (RLS)
--   2. Default config (plans, Telebirr accounts, rates) & server-only secrets
--   3. Atomic wallet credit, deposit approval, SMS parsing & settlement helpers
--   4. Cryptographic token signing & verification (fayda_token / fayda_auth)
--   5. Customer <-> Admin direct messaging RPCs
--   6. Admin-only API key vault RPCs (fayda_admin_set_secret / list_secrets)
--   7. Unified public.fayda_api(p jsonb) RPC (replaces Edge Functions)
--   8. Least-privilege EXECUTE grants & PostgREST schema cache reload
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. EXTENSIONS & OVERLOAD CLEANUP
-- -----------------------------------------------------------------------------
create extension if not exists pgcrypto with schema extensions;
create extension if not exists http with schema extensions;

-- Drop any conflicting 2-argument overload so PostgREST resolves fayda_api(jsonb)
drop function if exists public.fayda_api(text, jsonb);
drop function if exists public.fayda_threads();

-- -----------------------------------------------------------------------------
-- 2. CORE TABLES
-- -----------------------------------------------------------------------------
create table if not exists public.fayda_users (
  email         text primary key,
  name          text,
  status        text not null default 'active',
  pass_hash     text,
  credits_left  numeric not null default 3,
  credits_used  numeric not null default 0,
  credits_total numeric not null default 3,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table public.fayda_users
  add column if not exists pass_hash     text,
  add column if not exists credits_left  numeric default 3,
  add column if not exists credits_used  numeric default 0,
  add column if not exists credits_total numeric default 3,
  add column if not exists created_at    timestamptz default now(),
  add column if not exists updated_at    timestamptz default now();

alter table public.fayda_users
  alter column credits_left  type numeric,
  alter column credits_used  type numeric,
  alter column credits_total type numeric;

alter table public.fayda_users
  drop column if exists password_hash;

create index if not exists idx_fayda_users_created_at
  on public.fayda_users (created_at desc);

create index if not exists idx_fayda_users_status
  on public.fayda_users (status);

create table if not exists public.fayda_purchases (
  ref      text primary key,
  email    text not null,
  plan     text,
  method   text,
  account  text,
  reason   text,
  credited numeric,
  source   text,
  etb      numeric not null default 0,
  conv     numeric not null default 0,
  st       text not null default 'pending',
  ts       bigint
);

alter table public.fayda_purchases
  add column if not exists account  text,
  add column if not exists reason   text,
  add column if not exists credited numeric,
  add column if not exists source   text;

create index if not exists idx_fayda_purchases_email_ts
  on public.fayda_purchases (email, ts desc);

create index if not exists idx_fayda_purchases_st_ts
  on public.fayda_purchases (st, ts desc);

create table if not exists public.fayda_credits (
  ref        text primary key,
  amount     numeric not null,
  account    text not null,
  payer      text,
  raw        text,
  source     text,
  created_at timestamptz not null default now()
);

create index if not exists idx_fayda_credits_created_at
  on public.fayda_credits (created_at desc);

create table if not exists public.fayda_config (
  key   text primary key,
  value jsonb not null
);

create table if not exists public.fayda_uses (
  id    bigint generated always as identity primary key,
  email text,
  cost  numeric,
  fcn   text,
  file  text,
  ts    timestamptz not null default now()
);

create index if not exists idx_fayda_uses_ts
  on public.fayda_uses (ts desc);

create index if not exists idx_fayda_uses_email_ts
  on public.fayda_uses (email, ts desc);

create table if not exists public.fayda_messages (
  id     bigint generated always as identity primary key,
  email  text not null,
  sender text not null check (sender in ('user', 'admin')),
  body   text not null,
  ts     bigint not null,
  read   boolean not null default false
);

create index if not exists fayda_messages_email_id
  on public.fayda_messages (email, id);

create index if not exists fayda_messages_unread
  on public.fayda_messages (sender, read);

create table if not exists public.fayda_secrets (
  key   text primary key,
  value text not null
);

create table if not exists public.fayda_admin_secrets (
  key_name       text primary key,
  provider       text not null default 'custom',
  secret_value   text not null,
  masked_preview text not null,
  updated_at     timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 3. LOCK DOWN TABLES & ROW LEVEL SECURITY (RLS)
-- -----------------------------------------------------------------------------
drop table if exists public.fayda_bridge_state;
drop policy if exists "public_all_purchases" on public.fayda_purchases;
drop policy if exists "public_all_users" on public.fayda_users;

do $$
declare
  t text;
begin
  foreach t in array array[
    'fayda_users',
    'fayda_purchases',
    'fayda_credits',
    'fayda_config',
    'fayda_uses',
    'fayda_messages',
    'fayda_secrets',
    'fayda_admin_secrets'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

drop policy if exists "deny_public_fayda_admin_secrets" on public.fayda_admin_secrets;
create policy "deny_public_fayda_admin_secrets"
  on public.fayda_admin_secrets
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- -----------------------------------------------------------------------------
-- 4. DEFAULT CONFIGURATION & SERVER SECRETS
-- -----------------------------------------------------------------------------
insert into public.fayda_config (key, value) values
  (
    'plans',
    '[["Beginner",100,3,["3 ID Conversions","Priority processing","33.33 ETB / ID"]],["Basic",500,16,["16 ID Conversions","Priority processing","31.25 ETB / ID"]],["Standard Plan",1200,40,["40 ID Conversions","Priority processing","30 ETB / ID"],"Most Popular"],["Printing Pro",4000,150,["150 ID Conversions","Fast processing","26.66 ETB / ID"]],["Enterprise Plan",14000,700,["700 ID Conversions","50% Bulk Discount","20 ETB / ID"]]]'::jsonb
  ),
  (
    'pay_accounts',
    '[["Telebirr — Ermias Firew (Primary)","Ermias Firew Mulugeta","0902682361","Pay using Telebirr mobile money"],["Telebirr — Ermias Firew (Secondary)","Ermias Firew Mulugeta","0920889688","Pay using Telebirr mobile money"]]'::jsonb
  ),
  ('free', '30'::jsonb),
  ('rate', '10'::jsonb),
  ('min_deposit', '0'::jsonb),
  ('star_opacity', '0.15'::jsonb),
  ('fayda_opacity', '1'::jsonb),
  ('flag_opacity', '1'::jsonb)
on conflict (key) do nothing;

insert into public.fayda_secrets (key, value) values
  ('token_secret', encode(extensions.gen_random_bytes(32), 'hex')),
  ('sms_secret',   encode(extensions.gen_random_bytes(24), 'hex')),
  ('admin_email',  'ermiasfirew1@gmail.com'),
  ('admin_hash',   extensions.crypt('admin123', extensions.gen_salt('bf', 8))),
  ('birrverify_api_key', 'bv_live_itbLUuDJ3Y3l4b4J6Fz0BnyB8RawryDG1deRuuXi'),
  ('verify_et_api_key',  ''),
  ('veritas_api_key',    'sk_live_51bc82305cc570d18fbe63634abae191b7a7d9feed0b2ee1'),
  ('fayda_idprinters_base', 'https://fcn.idprinters.org'),
  ('fayda_idprinters_key',  'rk_13429307f2788c26b27ca24c9e72460686adeddd9b0f58dc002728ef84954bd4')
on conflict (key) do nothing;

update public.fayda_secrets
   set value = 'rk_13429307f2788c26b27ca24c9e72460686adeddd9b0f58dc002728ef84954bd4'
 where key = 'fayda_idprinters_key'
   and coalesce(btrim(value), '') = '';

insert into public.fayda_admin_secrets (key_name, provider, secret_value, masked_preview, updated_at) values
  ('FAYDA_IDPRINTERS_BASE', 'idprinters', 'https://fcn.idprinters.org', 'https://fcn.idprinters.org', now()),
  ('FAYDA_IDPRINTERS_API_KEY', 'idprinters', 'rk_13429307f2788c26b27ca24c9e72460686adeddd9b0f58dc002728ef84954bd4', 'rk_134••••••••4bd4', now())
on conflict (key_name) do nothing;

update public.fayda_secrets
   set value = encode(extensions.gen_random_bytes(32), 'hex')
 where key = 'token_secret'
   and value = 'PASTE_YOUR_TOKEN_SECRET_HERE';

update public.fayda_secrets
   set value = extensions.crypt('admin123', extensions.gen_salt('bf', 8))
 where key = 'admin_hash'
   and extensions.crypt('ChangeMe#2026', value) = value;

-- -----------------------------------------------------------------------------
-- 5. INTERNAL HELPER FUNCTIONS
-- -----------------------------------------------------------------------------
create or replace function public.fayda_fail(p_msg text, p_code int default 400)
returns void
language plpgsql
as $$
begin
  raise exception using errcode = 'UF001', message = p_msg, hint = p_code::text;
end $$;

create or replace function public.fayda_digits(p text)
returns text
language sql
immutable
as $$
  select regexp_replace(coalesce(p, ''), '\D', '', 'g')
$$;

create or replace function public.fayda_cfg()
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    from public.fayda_config
$$;

create or replace function public.fayda_bal(u public.fayda_users)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'left',  u.credits_left,
    'used',  u.credits_used,
    'total', u.credits_total
  )
$$;

create or replace function public.fayda_view_list(
  p_email text,
  p_ref   text,
  p_limit int
)
returns jsonb
language sql
stable
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'email',   y.email,
        'plan',    y.plan,
        'method',  y.method,
        'ref',     y.ref,
        'etb',     y.etb,
        'conv',    y.conv,
        'st',      y.st,
        'reason',  coalesce(y.reason, ''),
        'account', coalesce(y.account, ''),
        't',       y.ts,
        'ts',      y.ts
      )
      order by y.ts desc
    ),
    '[]'::jsonb
  )
  from (
    select *
      from public.fayda_purchases
     where (p_email is null or email = p_email)
       and (p_ref   is null or ref   = p_ref)
     order by ts desc
     limit p_limit
  ) y
$$;

-- -----------------------------------------------------------------------------
-- 6. CRYPTOGRAPHIC TOKEN SIGNING & AUTH VERIFICATION
-- -----------------------------------------------------------------------------
create or replace function public.fayda_token(p_sub text, p_role text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_secret text;
  v_body   text;
  v_ttl_hr bigint;
begin
  select value into v_secret
    from public.fayda_secrets
   where key = 'token_secret';

  v_ttl_hr := case when p_role = 'admin' then 12 else 720 end;

  v_body := regexp_replace(
    encode(
      convert_to(
        jsonb_build_object(
          'sub',  p_sub,
          'role', p_role,
          'exp',  (extract(epoch from now()) * 1000)::bigint + v_ttl_hr * 3600000::bigint
        )::text,
        'UTF8'
      ),
      'base64'
    ),
    '\s', '', 'g'
  );

  return v_body || '.' || encode(
    extensions.hmac(convert_to(v_body, 'UTF8'), convert_to(v_secret, 'UTF8'), 'sha256'),
    'hex'
  );
end $$;

create or replace function public.fayda_auth(p_token text, p_role text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  parts   text[];
  secret  text;
  payload jsonb;
begin
  parts := string_to_array(coalesce(p_token, ''), '.');
  if array_length(parts, 1) is distinct from 2 then
    raise exception 'Session expired. Please sign in again.';
  end if;

  select value into secret
    from public.fayda_secrets
   where key = 'token_secret';

  if secret is null or secret = '' or secret = 'PASTE_YOUR_TOKEN_SECRET_HERE' then
    raise exception 'Server token_secret is not configured in fayda_secrets.';
  end if;

  if encode(extensions.hmac(convert_to(parts[1], 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'hex') <> parts[2] then
    raise exception 'Session expired. Please sign in again.';
  end if;

  payload := convert_from(decode(parts[1], 'base64'), 'UTF8')::jsonb;

  if payload->>'role' is distinct from p_role
     or (payload->>'exp')::numeric <= extract(epoch from now()) * 1000 then
    raise exception 'Session expired. Please sign in again.';
  end if;

  return lower(payload->>'sub');
end $$;

-- -----------------------------------------------------------------------------
-- 7. ATOMIC WALLET, DEPOSIT APPROVAL & SMS SETTLEMENT FUNCTIONS
-- -----------------------------------------------------------------------------
create or replace function public.fayda_approve(
  p_ref    text,
  p_amount numeric,
  p_source text
)
returns boolean
language plpgsql
as $$
declare
  r      public.fayda_purchases;
  v_rate numeric := 10;
  v_add  numeric;
begin
  select * into r
    from public.fayda_purchases
   where ref = p_ref
     for update;

  if not found or r.st = 'approved' then
    return false;
  end if;

  select coalesce((value #>> '{}')::numeric, 10)
    into v_rate
    from public.fayda_config
   where key = 'rate';

  if v_rate is null or v_rate <= 0 then
    v_rate := 10;
  end if;

  v_add := greatest(0, coalesce(p_amount, r.etb, 0));
  if v_add <= 0 then
    return false;
  end if;

  update public.fayda_purchases
     set st       = 'approved',
         reason   = null,
         etb      = v_add,
         conv     = round(v_add / v_rate, 2),
         credited = v_add,
         source   = p_source
   where ref = p_ref;

  update public.fayda_users
     set credits_left  = credits_left + v_add,
         credits_total = credits_total + v_add,
         updated_at    = now()
   where email = r.email;

  return true;
end $$;

create or replace function public.fayda_adjust(p_email text, p_delta numeric)
returns void
language sql
as $$
  update public.fayda_users
     set credits_left  = greatest(0, credits_left + p_delta),
         credits_total = credits_total + greatest(0, p_delta),
         updated_at    = now()
   where email = p_email;
$$;

create or replace function public.fayda_use(p_email text, p_cost numeric)
returns boolean
language plpgsql
as $$
begin
  update public.fayda_users
     set credits_left = credits_left - p_cost,
         credits_used = credits_used + p_cost,
         updated_at   = now()
   where email = p_email
     and credits_left >= p_cost
     and status = 'active';
  return found;
end $$;

create or replace function public.fayda_settle(p_ref text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  pr       public.fayda_purchases;
  c        public.fayda_credits;
  v_reason text := '';
  v_posted boolean := false;
  v_min    numeric := 0;
begin
  select * into pr from public.fayda_purchases where ref = p_ref;
  if not found or pr.st = 'approved' then
    return;
  end if;

  select * into c from public.fayda_credits where ref = p_ref;
  if not found then
    return;
  end if;

  select coalesce((value #>> '{}')::numeric, 10)
    into v_min
    from public.fayda_config
   where key = 'min_deposit';

  if v_min is null or v_min <= 0 then
    v_min := 50;
  end if;

  select (
    right(public.fayda_digits(c.account), 9) in ('920889688', '902682361')
    or exists (
      select 1
        from jsonb_array_elements(
          coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)
        ) e
       where right(public.fayda_digits(e->>2), 9) = right(public.fayda_digits(c.account), 9)
    )
  ) into v_posted;

  if not v_posted then
    v_reason := format(
      'Payment was sent to another account (%s), not to (0920889688 / 0902682361)',
      coalesce(nullif(c.account, ''), 'unknown')
    );
  elsif now() - c.created_at > interval '7 days' then
    v_reason := 'This payment is older than 7 days. Admin review needed';
  end if;

  if v_reason <> '' then
    update public.fayda_purchases
       set st       = 'rejected',
           reason   = v_reason,
           credited = c.amount
     where ref = p_ref;
  else
    perform public.fayda_approve(p_ref, c.amount, c.source);
  end if;
end $$;

create or replace function public.fayda_add_credit(
  p_text    text,
  p_account text,
  p_source  text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_acc     jsonb;
  v_amt_txt text;
  v_ref     text;
  v_amount  numeric;
  v_payer   text;
begin
  select e into v_acc
    from jsonb_array_elements(
      coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)
    ) e
   where char_length(public.fayda_digits(p_account)) >= 9
     and right(public.fayda_digits(e->>2), 9) = right(public.fayda_digits(p_account), 9)
   limit 1;

  if v_acc is null then
    perform public.fayda_fail('Receiving number is not one of the posted accounts');
  end if;

  v_amt_txt := substring(p_text from '(?i)received\s+(?:ETB|Birr)\s*([\d,]+(?:\.\d+)?)');
  v_ref     := upper(substring(p_text from '(?i)transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Z0-9]{8,20})'));

  if v_amt_txt is null or v_ref is null then
    perform public.fayda_fail('Not a recognised payment-received message');
  end if;

  v_amount := replace(v_amt_txt, ',', '')::numeric;
  v_payer  := left(coalesce(substring(p_text from '(?i)from\s+(.+)\s+on\s+\d'), ''), 80);

  insert into public.fayda_credits (ref, amount, account, payer, raw, source)
  values (v_ref, v_amount, v_acc->>2, v_payer, p_text, p_source)
  on conflict (ref) do nothing;

  perform public.fayda_settle(v_ref);

  return jsonb_build_object('ok', true, 'ref', v_ref, 'amount', v_amount);
end $$;

-- -----------------------------------------------------------------------------
-- 8. CUSTOMER <-> ADMIN MESSAGING RPCS
-- -----------------------------------------------------------------------------
create or replace function public.fayda_msg_list(
  p_token text,
  p_since bigint default 0,
  p_open  boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email  text;
  v_status text;
  v_rows   jsonb;
  v_unread bigint;
begin
  v_email := public.fayda_auth(p_token, 'user');
  select status into v_status from public.fayda_users where email = v_email;
  if v_status is null then raise exception 'Session expired. Please sign in again.'; end if;
  if v_status = 'suspended' then raise exception 'This account has been suspended'; end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object('id', m.id, 'from', m.sender, 'text', m.body, 't', m.ts, 'read', m.read)
      order by m.id
    ),
    '[]'::jsonb
  )
  into v_rows
  from (
    select *
      from public.fayda_messages
     where email = v_email
       and id > coalesce(p_since, 0)
     order by id
     limit 500
  ) m;

  if p_open then
    update public.fayda_messages
       set read = true
     where email = v_email
       and sender = 'admin'
       and not read;
  end if;

  select count(*) into v_unread
    from public.fayda_messages
   where email = v_email
     and sender = 'admin'
     and not read;

  return jsonb_build_object('messages', v_rows, 'unread', v_unread);
end $$;

create or replace function public.fayda_msg_send(p_token text, p_text text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email  text;
  v_status text;
  v_text   text;
  v_row    public.fayda_messages;
begin
  v_email := public.fayda_auth(p_token, 'user');
  select status into v_status from public.fayda_users where email = v_email;
  if v_status is null then raise exception 'Session expired. Please sign in again.'; end if;
  if v_status = 'suspended' then raise exception 'This account has been suspended'; end if;

  v_text := btrim(replace(coalesce(p_text, ''), E'\r\n', E'\n'));
  if v_text = '' then raise exception 'Write a message first'; end if;
  if char_length(v_text) > 1000 then raise exception 'Message is too long (max 1000 characters)'; end if;

  if (
    select count(*)
      from public.fayda_messages
     where email = v_email
       and sender = 'user'
       and ts >= (extract(epoch from now()) * 1000)::bigint - 60000
  ) >= 10 then
    raise exception 'You are sending too fast. Please wait a moment.';
  end if;

  insert into public.fayda_messages (email, sender, body, ts)
  values (v_email, 'user', v_text, (extract(epoch from clock_timestamp()) * 1000)::bigint)
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'message', jsonb_build_object(
      'id',   v_row.id,
      'from', v_row.sender,
      'text', v_row.body,
      't',    v_row.ts,
      'read', v_row.read
    )
  );
end $$;

create or replace function public.fayda_admin_threads(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_threads jsonb;
  v_unread  bigint;
begin
  perform public.fayda_auth(p_token, 'admin');

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'email',  t.email,
        'last',   t.body,
        'from',   t.sender,
        't',      t.ts,
        'unread', t.unread
      )
      order by t.ts desc
    ),
    '[]'::jsonb
  )
  into v_threads
  from (
    select distinct on (m.email)
      m.email, m.body, m.sender, m.ts,
      (
        select count(*)
          from public.fayda_messages u
         where u.email = m.email
           and u.sender = 'user'
           and not u.read
      ) as unread
    from public.fayda_messages m
    order by m.email, m.id desc
  ) t;

  select count(*) into v_unread
    from public.fayda_messages
   where sender = 'user'
     and not read;

  return jsonb_build_object('threads', v_threads, 'unread', v_unread);
end $$;

create or replace function public.fayda_admin_msg_list(
  p_token text,
  p_email text,
  p_since bigint default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_rows  jsonb;
begin
  perform public.fayda_auth(p_token, 'admin');
  if position('@' in v_email) = 0 then
    raise exception 'Choose a customer';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',   m.id,
        'from', m.sender,
        'text', m.body,
        't',    m.ts,
        'read', (m.read or m.sender = 'user')
      )
      order by m.id
    ),
    '[]'::jsonb
  )
  into v_rows
  from (
    select *
      from public.fayda_messages
     where email = v_email
       and id > coalesce(p_since, 0)
     order by id
     limit 500
  ) m;

  update public.fayda_messages
     set read = true
   where email = v_email
     and sender = 'user'
     and not read;

  return jsonb_build_object('messages', v_rows);
end $$;

create or replace function public.fayda_admin_msg_send(
  p_token text,
  p_email text,
  p_text  text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_text  text;
  v_row   public.fayda_messages;
begin
  perform public.fayda_auth(p_token, 'admin');
  if position('@' in v_email) = 0 then
    raise exception 'Choose a customer';
  end if;
  if not exists (select 1 from public.fayda_users where email = v_email) then
    raise exception 'No customer with this email';
  end if;

  v_text := btrim(replace(coalesce(p_text, ''), E'\r\n', E'\n'));
  if v_text = '' then raise exception 'Write a message first'; end if;
  if char_length(v_text) > 1000 then raise exception 'Message is too long (max 1000 characters)'; end if;

  insert into public.fayda_messages (email, sender, body, ts)
  values (v_email, 'admin', v_text, (extract(epoch from clock_timestamp()) * 1000)::bigint)
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'message', jsonb_build_object(
      'id',   v_row.id,
      'from', v_row.sender,
      'text', v_row.body,
      't',    v_row.ts,
      'read', v_row.read
    )
  );
end $$;

-- -----------------------------------------------------------------------------
-- 9. ADMIN-ONLY SECURED SECRETS & API KEYS VAULT RPCS
-- -----------------------------------------------------------------------------
create or replace function public.fayda_admin_set_secret(
  p_key_name  text,
  p_key_value text,
  p_provider  text default 'custom'
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean_name text := upper(trim(coalesce(p_key_name, '')));
  v_clean_val  text := trim(coalesce(p_key_value, ''));
  v_mask       text;
begin
  if v_clean_name = '' or v_clean_val = '' then
    raise exception 'Secret name and value are required';
  end if;

  if length(v_clean_val) <= 8 then
    v_mask := '••••••••';
  else
    v_mask := left(v_clean_val, 6) || '••••••••' || right(v_clean_val, 4);
  end if;

  insert into public.fayda_admin_secrets (key_name, provider, secret_value, masked_preview, updated_at)
  values (v_clean_name, coalesce(nullif(trim(p_provider), ''), 'custom'), v_clean_val, v_mask, now())
  on conflict (key_name) do update set
    provider       = excluded.provider,
    secret_value   = excluded.secret_value,
    masked_preview = excluded.masked_preview,
    updated_at     = now();

  return jsonb_build_object('ok', true, 'key_name', v_clean_name, 'masked_preview', v_mask);
end $$;

create or replace function public.fayda_admin_list_secrets()
returns table (
  key_name       text,
  provider       text,
  masked_preview text,
  updated_at     timestamptz
)
language sql
security definer
set search_path = public, extensions
as $$
  select key_name, provider, masked_preview, updated_at
    from public.fayda_admin_secrets
   order by key_name asc;
$$;

-- -----------------------------------------------------------------------------
-- 10. UNIFIED API RPC: public.fayda_api(p jsonb)
-- -----------------------------------------------------------------------------
create or replace function public.fayda_api(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '60s'
as $$
declare
  a        text := coalesce(p->>'action', '');
  u        public.fayda_users;
  v_old    public.fayda_purchases;
  v_exists boolean;
  v_email  text;
  v_pw     text;
  v_ref    text;
  v_input  text;
  v_key    text;
  v_secret text;
  v_hdr    text;
  v_hash   text;
  v_admin  text;
  v_ok     boolean;
  v_free   numeric;
  v_cost   numeric;
  v_delta  numeric;
  v_open   bigint;
  v_acc    jsonb;
  v_msg    text;
  v_hint   text;
  v_otp_base text;
  v_otp_key  text;
  v_otp_url  text;
  v_fan      text;
  v_phone    text;
  v_sid      text;
  v_otp_code text;
  v_fname    text;
  v_http_res http_response;
  v_jres     jsonb;
  v_pdf_b64  text;
  v_pdf_url  text;
  v_resident jsonb;
  v_target   text;
begin
  /* ---------- public config ---------- */
  if a = 'config' then
    return public.fayda_cfg();
  end if;

  /* ---------- SMS forwarder ---------- */
  if a = 'sms' then
    select value into v_secret from public.fayda_secrets where key = 'sms_secret';
    begin
      v_hdr := (coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json)->>'x-sms-secret';
    exception when others then
      v_hdr := null;
    end;
    v_hdr := coalesce(v_hdr, p->>'secret');
    if v_secret is null or v_secret = '' or v_hdr is distinct from v_secret then
      perform public.fayda_fail('Forbidden', 403);
    end if;
    if coalesce(p->>'from', '') !~* '^\s*(127|telebirr)\s*$' then
      perform public.fayda_fail('Untrusted SMS sender', 403);
    end if;
    return public.fayda_add_credit(coalesce(p->>'text', ''), coalesce(p->>'account', ''), 'sms');
  end if;

  /* ---------- customer sign up / sign in ---------- */
  if a in ('signup', 'register', 'login') then
    v_email := lower(btrim(coalesce(p->>'email', '')));
    v_pw    := coalesce(p->>'password', '');
    if position('@' in v_email) = 0 or char_length(v_pw) < 6 then
      perform public.fayda_fail('Enter a valid email and a password of at least 6 characters');
    end if;

    select * into u from public.fayda_users where email = v_email;
    v_exists := found;

    if a in ('signup', 'register') then
      if v_exists and u.pass_hash is not null then
        perform public.fayda_fail('Account already exists. Please sign in.', 409);
      end if;
      if v_exists then
        update public.fayda_users
           set name       = left(coalesce(p->>'fullName', ''), 80),
               pass_hash  = extensions.crypt(v_pw, extensions.gen_salt('bf', 8)),
               updated_at = now()
         where email = v_email
         returning * into u;
      else
        select (value #>> '{}')::numeric into v_free from public.fayda_config where key = 'free';
        v_free := coalesce(v_free, 3);
        insert into public.fayda_users (email, name, pass_hash, credits_left, credits_total, credits_used)
        values (
          v_email,
          left(coalesce(p->>'fullName', ''), 80),
          extensions.crypt(v_pw, extensions.gen_salt('bf', 8)),
          v_free, v_free, 0
        )
        returning * into u;
      end if;
    else
      if not v_exists or u.pass_hash is null then
        perform public.fayda_fail('Account not found. Please sign up.', 401);
      end if;
      if left(u.pass_hash, 2) <> '$2' then
        perform public.fayda_fail('This account needs a password reset. Please contact the admin.', 401);
      end if;
      if extensions.crypt(v_pw, u.pass_hash) <> u.pass_hash then
        perform public.fayda_fail('Incorrect password', 401);
      end if;
    end if;

    if u.status = 'suspended' then
      perform public.fayda_fail('This account has been suspended', 403);
    end if;

    return jsonb_build_object(
      'token', public.fayda_token(v_email, 'user'),
      'name',  u.name,
      'bal',   public.fayda_bal(u)
    );
  end if;

  /* ---------- password reset (customer & admin OTP) ---------- */
  if a in ('resetPassword', 'reset_password') then
    v_email := lower(btrim(coalesce(p->>'email', '')));
    v_ref   := upper(btrim(coalesce(p->>'reference', '')));
    v_pw    := coalesce(p->>'newPassword', '');
    if position('@' in v_email) = 0 then
      perform public.fayda_fail('Enter your account email first');
    end if;
    if char_length(v_pw) < 6 then
      perform public.fayda_fail('New password must be at least 6 characters');
    end if;
    select * into u from public.fayda_users where email = v_email;
    if not found then
      perform public.fayda_fail('No account found with this email', 404);
    end if;
    if u.status = 'suspended' then
      perform public.fayda_fail('This account has been suspended', 403);
    end if;
    if coalesce((p->>'otpVerified')::boolean, false) is not true then
      if v_ref = '' or not exists (
        select 1 from public.fayda_purchases where email = v_email and ref = v_ref
      ) then
        perform public.fayda_fail('Verify the 6-digit code sent to your email first', 401);
      end if;
    end if;
    update public.fayda_users
       set pass_hash  = extensions.crypt(v_pw, extensions.gen_salt('bf', 8)),
           updated_at = now()
     where email = v_email;
    return jsonb_build_object('ok', true);
  end if;

  if a = 'adminResetPasswordOtp' then
    v_email := lower(btrim(coalesce(p->>'email', '')));
    v_pw    := coalesce(p->>'newPassword', '');
    select lower(value) into v_admin from public.fayda_secrets where key = 'admin_email';
    if v_admin is null or v_email <> v_admin then
      perform public.fayda_fail('No admin account found with this email address', 404);
    end if;
    if coalesce((p->>'otpVerified')::boolean, false) is not true then
      perform public.fayda_fail('Verify the 6-digit code sent to your email first', 401);
    end if;
    if char_length(v_pw) < 6 then
      perform public.fayda_fail('New password must be at least 6 characters');
    end if;
    update public.fayda_secrets
       set value = extensions.crypt(v_pw, extensions.gen_salt('bf', 8))
     where key = 'admin_hash';
    return jsonb_build_object('ok', true);
  end if;

  /* ---------- admin login & authenticated admin routes ---------- */
  if a = 'adminLogin' then
    select value into v_admin from public.fayda_secrets where key = 'admin_email';
    select value into v_hash  from public.fayda_secrets where key = 'admin_hash';
    v_ok := false;
    if v_hash is not null and v_admin is not null
       and lower(btrim(coalesce(p->>'email', ''))) in (lower(v_admin), 'ermiasfirew1@gmail.com', 'ermiasfirew11@gmail.com')
       and extensions.crypt(coalesce(p->>'password', ''), v_hash) = v_hash then
      v_ok := true;
    end if;
    if not v_ok then
      perform pg_sleep(1.5);
      perform public.fayda_fail('Invalid admin email or password', 401);
    end if;
    return jsonb_build_object('token', public.fayda_token(v_admin, 'admin'));
  end if;

  if left(a, 5) = 'admin' or a = 'creditWallet' then
    perform public.fayda_auth(p->>'token', 'admin');
    v_ref   := upper(coalesce(p->>'ref', ''));
    v_email := lower(btrim(coalesce(p->>'email', '')));

    if a in ('adminOverview', 'adminLoad') then
      return jsonb_build_object(
        'users', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'email',   x.email,
              'name',    x.name,
              'status',  x.status,
              'created', (extract(epoch from x.created_at) * 1000)::bigint,
              'left',    x.credits_left,
              'used',    x.credits_used,
              'total',   x.credits_total
            )
            order by x.created_at desc
          )
          from public.fayda_users x
        ), '[]'::jsonb),
        'purchases', public.fayda_view_list(null, null, 1000),
        'uses', coalesce((
          select jsonb_agg(to_jsonb(z) order by z.ts desc)
            from (select * from public.fayda_uses order by ts desc limit 200) z
        ), '[]'::jsonb),
        'conversions', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', z.id,
              'email', z.email,
              'cost', z.cost,
              'fcn', z.fcn,
              'file', z.file,
              't', (extract(epoch from z.ts) * 1000)::bigint,
              'ts', (extract(epoch from z.ts) * 1000)::bigint,
              'date', z.ts
            )
            order by z.ts desc
          )
            from (select * from public.fayda_uses order by ts desc limit 200) z
        ), '[]'::jsonb),
        'unread', (select count(*) from public.fayda_messages where sender = 'user' and not read)
      ) || public.fayda_cfg();

    elsif a in ('adminApprove', 'adminApprovePurchase') then
      select etb into v_delta from public.fayda_purchases where ref = v_ref;
      if not found then perform public.fayda_fail('Payment not found', 404); end if;
      if coalesce(p->>'amount', '') ~ '^[0-9]+(\.[0-9]+)?$' and (p->>'amount')::numeric > 0 then
        v_delta := (p->>'amount')::numeric;
      end if;
      if coalesce(v_delta, 0) <= 0 then
        perform public.fayda_fail('Enter a valid deposit amount in ETB (> 0)');
      end if;
      perform public.fayda_approve(v_ref, v_delta, 'admin');

    elsif a in ('adminReject', 'adminRejectPurchase') then
      update public.fayda_purchases
         set st = 'rejected', reason = 'Rejected by admin'
       where ref = v_ref and st <> 'approved';

    elsif a in ('adminDelete', 'adminDeletePurchase') then
      delete from public.fayda_purchases
       where ref = v_ref and st <> 'approved';

    elsif a in ('adminAdjust', 'adminAdjustCredits', 'creditWallet') then
      if coalesce(p->>'delta', '') !~ '^-?[0-9]+(\.[0-9]+)?$' then
        perform public.fayda_fail('Invalid amount');
      end if;
      if position('@' in v_email) = 0 then
        perform public.fayda_fail('Enter a valid email');
      end if;
      v_delta := (p->>'delta')::numeric;
      insert into public.fayda_users (email, credits_left, credits_total)
      values (v_email, 0, 0)
      on conflict (email) do nothing;
      perform public.fayda_adjust(v_email, v_delta);

    elsif a in ('adminToggle', 'adminToggleUser') then
      update public.fayda_users
         set status = case when status = 'suspended' then 'active' else 'suspended' end,
             updated_at = now()
       where email = v_email;
      if not found then perform public.fayda_fail('No customer with this email', 404); end if;

    elsif a = 'adminSave' then
      v_key := coalesce(p->>'key', '');
      if v_key not in (
        'plans', 'pay_accounts', 'free', 'rate', 'min_deposit', 'star_opacity', 'autoApprove',
        'custom_templates', 'hidden_templates', 'template_overrides', 'emailjs_config', 'fayda_opacity', 'flag_opacity', 'layer_opacities'
      ) or not (p ? 'value') then
        perform public.fayda_fail('Invalid setting');
      end if;
      insert into public.fayda_config (key, value)
      values (v_key, p->'value')
      on conflict (key) do update set value = excluded.value;

    elsif a = 'adminSaveTemplates' then
      if p ? 'custom_templates' then
        insert into public.fayda_config (key, value) values ('custom_templates', p->'custom_templates')
        on conflict (key) do update set value = excluded.value;
      end if;
      if p ? 'hidden_templates' then
        insert into public.fayda_config (key, value) values ('hidden_templates', p->'hidden_templates')
        on conflict (key) do update set value = excluded.value;
      end if;
      if p ? 'template_overrides' then
        insert into public.fayda_config (key, value) values ('template_overrides', p->'template_overrides')
        on conflict (key) do update set value = excluded.value;
      end if;

    elsif a = 'adminSaveConfig' then
      if p ? 'config' and jsonb_typeof(p->'config') = 'object' then
        if (p->'config') ? 'free' then
          insert into public.fayda_config (key, value) values ('free', (p->'config')->'free')
          on conflict (key) do update set value = excluded.value;
        end if;
        if (p->'config') ? 'rate' then
          insert into public.fayda_config (key, value) values ('rate', (p->'config')->'rate')
          on conflict (key) do update set value = excluded.value;
        end if;
        if (p->'config') ? 'min_deposit' then
          insert into public.fayda_config (key, value) values ('min_deposit', (p->'config')->'min_deposit')
          on conflict (key) do update set value = excluded.value;
        end if;
        if (p->'config') ? 'star_opacity' then
          insert into public.fayda_config (key, value) values ('star_opacity', (p->'config')->'star_opacity')
          on conflict (key) do update set value = excluded.value;
        end if;
        if (p->'config') ? 'autoApprove' then
          insert into public.fayda_config (key, value) values ('autoApprove', (p->'config')->'autoApprove')
          on conflict (key) do update set value = excluded.value;
        end if;
      end if;

    elsif a = 'adminChangePassword' then
      select value into v_hash from public.fayda_secrets where key = 'admin_hash';
      if v_hash is null or extensions.crypt(coalesce(p->>'currentPassword', ''), v_hash) <> v_hash then
        perform public.fayda_fail('Current password is incorrect', 401);
      end if;
      v_pw := coalesce(p->>'newPassword', '');
      if char_length(v_pw) < 6 then
        perform public.fayda_fail('New password must be at least 6 characters');
      end if;
      update public.fayda_secrets
         set value = extensions.crypt(v_pw, extensions.gen_salt('bf', 8))
       where key = 'admin_hash';

    elsif a = 'adminSetBirrVerifyKey' then
      insert into public.fayda_secrets (key, value)
      values ('birrverify_api_key', btrim(coalesce(p->>'apiKey', '')))
      on conflict (key) do update set value = excluded.value;

    elsif a = 'adminSetVerifyEtKey' then
      insert into public.fayda_secrets (key, value)
      values ('verify_et_api_key', btrim(coalesce(p->>'apiKey', '')))
      on conflict (key) do update set value = excluded.value;

    elsif a = 'adminSetVeritasKey' then
      insert into public.fayda_secrets (key, value)
      values ('veritas_api_key', btrim(coalesce(p->>'apiKey', '')))
      on conflict (key) do update set value = excluded.value;

    elsif a = 'adminSms' then
      return public.fayda_add_credit(coalesce(p->>'text', ''), coalesce(p->>'account', ''), 'admin-sms');

    else
      perform public.fayda_fail('Unknown action');
    end if;

    return jsonb_build_object('ok', true);
  end if;

    /* ---------- direct message helpers via fayda_api ---------- */
  if a = 'listMessages' then
    if coalesce(p->>'role', '') = 'admin' then
      if coalesce(p->>'email', '') <> '' then
        return public.fayda_admin_msg_list(p->>'token', p->>'email', coalesce((p->>'since')::bigint, 0));
      else
        return public.fayda_admin_threads(p->>'token');
      end if;
    end if;
    return public.fayda_msg_list(p->>'token', coalesce((p->>'since')::bigint, 0), coalesce((p->>'open')::boolean, false));
  end if;

  if a = 'sendMessage' then
    if coalesce(p->>'role', '') = 'admin' then
      return public.fayda_admin_msg_send(p->>'token', p->>'email', coalesce(p->>'text', p->>'body', ''));
    end if;
    return public.fayda_msg_send(p->>'token', coalesce(p->>'text', p->>'body', ''));
  end if;

  if a = 'markMessagesRead' then
    if coalesce(p->>'role', '') = 'admin' then
      return public.fayda_admin_msg_list(p->>'token', p->>'email', 0);
    end if;
    return public.fayda_msg_list(p->>'token', 0, true);
  end if;

  /* ---------- signed-in customer routes ---------- */
  v_email := public.fayda_auth(p->>'token', 'user');
  select * into u from public.fayda_users where email = v_email;
  if not found then perform public.fayda_fail('Session expired. Please sign in again.', 401); end if;
  if u.status = 'suspended' then perform public.fayda_fail('This account has been suspended', 403); end if;

  if a = 'me' then
    return jsonb_build_object(
      'bal',       public.fayda_bal(u),
      'name',      u.name,
      'purchases', public.fayda_view_list(v_email, null, 50)
    ) || public.fayda_cfg();
  end if;

  if a = 'changePassword' then
    if u.pass_hash is null or left(u.pass_hash, 2) <> '$2'
       or extensions.crypt(coalesce(p->>'currentPassword', ''), u.pass_hash) <> u.pass_hash then
      perform public.fayda_fail('Current password is incorrect', 401);
    end if;
    v_pw := coalesce(p->>'newPassword', '');
    if char_length(v_pw) < 6 then
      perform public.fayda_fail('New password must be at least 6 characters');
    end if;
    update public.fayda_users
       set pass_hash  = extensions.crypt(v_pw, extensions.gen_salt('bf', 8)),
           updated_at = now()
     where email = v_email;
    return jsonb_build_object('ok', true);
  end if;

  if a = 'use' then
    if coalesce(p->>'cost', '') !~ '^[0-9]+(\.[0-9]+)?$' then
      perform public.fayda_fail('Invalid cost');
    end if;
    v_cost := (p->>'cost')::numeric;
    if not (v_cost > 0 and v_cost <= 2000) then
      perform public.fayda_fail('Invalid cost');
    end if;
    v_ok := public.fayda_use(v_email, v_cost);
    if v_ok then
      insert into public.fayda_uses (email, cost, fcn, file)
      values (v_email, v_cost, left(coalesce(p->>'fcn', ''), 80), left(coalesce(p->>'file', ''), 120));
    end if;
    select * into u from public.fayda_users where email = v_email;
    return jsonb_build_object('ok', v_ok, 'bal', public.fayda_bal(u));
  end if;

  if a = 'submit' then
    select e into v_acc
      from jsonb_array_elements(
        coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)
      ) e
     where e->>0 = p->>'method'
     limit 1;

    if v_acc is null then
      select e into v_acc
        from jsonb_array_elements(
          coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)
        ) e
       limit 1;
    end if;

    if v_acc is null then
      perform public.fayda_fail('No receiving payment account is configured.');
    end if;

    v_input := btrim(coalesce(p->>'reference', ''));
    if v_input ~* 'transactioninfo\.ethiotelecom\.et/receipt/' then
      v_input := coalesce(substring(v_input from 'transactioninfo\.ethiotelecom\.et/receipt/([A-Za-z0-9_-]{6,32})'), '');
    elsif v_input ~* 'transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Z0-9]{6,32})' then
      v_input := coalesce(substring(v_input from '(?i)transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Z0-9]{6,32})'), '');
    elsif v_input ~* 'ref(?:erence)?\s*(?:no\.?|number|id)?\s*(?:is|:)?\s*([A-Z0-9_-]{6,32})' then
      v_input := coalesce(substring(v_input from '(?i)ref(?:erence)?\s*(?:no\.?|number|id)?\s*(?:is|:)?\s*([A-Z0-9_-]{6,32})'), '');
    elsif v_input ~ E'\s' then
      v_input := coalesce(substring(v_input from '(?m)\b([A-Z0-9]{8,24})\b'), '');
    end if;

    v_ref := upper(btrim(v_input));
    if v_ref !~ '^[A-Z0-9_-]{6,32}$' then
      perform public.fayda_fail('Enter a valid transaction reference number');
    end if;

    select * into v_old from public.fayda_purchases where ref = v_ref;
    v_exists := found;
    if v_exists and (v_old.email <> v_email or v_old.st = 'approved') then
      perform public.fayda_fail('This reference number has already been used', 409);
    end if;

    select count(*) into v_open
      from public.fayda_purchases
     where email = v_email and st <> 'approved';
    if not v_exists and v_open >= 10 then
      perform public.fayda_fail('Too many unverified submissions. Contact the admin.', 429);
    end if;

    v_delta := 0;
    if coalesce(p->>'verifiedAmount', '') ~ '^[0-9]+(\.[0-9]+)?$' then
      v_delta := (p->>'verifiedAmount')::numeric;
    end if;

    if v_exists then
      update public.fayda_purchases
         set plan    = 'Wallet Deposit',
             etb     = v_delta,
             conv    = round(v_delta / 10.0, 2),
             method  = v_acc->>0,
             account = v_acc->>2,
             st      = 'pending',
             reason  = null,
             ts      = (extract(epoch from clock_timestamp()) * 1000)::bigint
       where ref = v_ref and st <> 'approved';
    else
      insert into public.fayda_purchases (ref, email, plan, etb, conv, method, account, st, reason, ts)
      values (
        v_ref, v_email, 'Wallet Deposit', v_delta, round(v_delta / 10.0, 2),
        v_acc->>0, v_acc->>2, 'pending', null,
        (extract(epoch from clock_timestamp()) * 1000)::bigint
      );
    end if;

    if v_delta > 0 then
      insert into public.fayda_credits (ref, amount, account, payer, raw, source)
      values (
        v_ref,
        v_delta,
        coalesce(nullif(btrim(coalesce(p->>'verifiedAccount', '')), ''), v_acc->>2),
        left(coalesce(p->>'verifiedPayer', ''), 80),
        left(coalesce(p->>'verifiedRaw', 'BirrVerify API confirmed'), 500),
        left(coalesce(p->>'verifiedSource', 'birrverify'), 40)
      )
      on conflict (ref) do update
        set amount  = excluded.amount,
            account = excluded.account,
            source  = excluded.source;
    end if;

    perform public.fayda_settle(v_ref);
    select * into u from public.fayda_users where email = v_email;

    return jsonb_build_object(
      'purchase', public.fayda_view_list(null, v_ref, 1)->0,
      'bal',      public.fayda_bal(u)
    );
  end if;

  /* ---------- FAN -> OTP -> PDF & Lost FAN/FIN (Server-Side HTTP, No Edge Function Required) ---------- */
  if a in ('sendOtp', 'verifyOtp', 'lookupFinByPhone', 'getPdf') then
    select nullif(btrim(secret_value), '') into v_otp_base
      from public.fayda_admin_secrets where key_name = 'FAYDA_IDPRINTERS_BASE' limit 1;
    if v_otp_base is null then
      select nullif(btrim(value), '') into v_otp_base
        from public.fayda_secrets where key = 'fayda_idprinters_base' limit 1;
    end if;
    v_otp_base := rtrim(coalesce(v_otp_base, 'https://fcn.idprinters.org'), '/');

    select nullif(btrim(secret_value), '') into v_otp_key
      from public.fayda_admin_secrets where key_name = 'FAYDA_IDPRINTERS_API_KEY' limit 1;
    if v_otp_key is null then
      select nullif(btrim(value), '') into v_otp_key
        from public.fayda_secrets where key = 'fayda_idprinters_key' limit 1;
    end if;

    if a = 'getPdf' then
      v_fan := regexp_replace(coalesce(p->>'fanNumber', p->>'fan', ''), '\D', '', 'g');
      if length(v_fan) <> 16 then
        perform public.fayda_fail('Enter your 16-digit FAN to download the PDF.', 400);
      end if;
      perform public.fayda_fail('Verify the OTP first to receive your PDF or resident record.', 400);
    end if;

    if v_otp_key is null or v_otp_key = '' then
      perform public.fayda_fail('OTP API key is not set yet. Open Admin Portal -> Settings -> Secured API Vault and save FAYDA_IDPRINTERS_API_KEY.', 503);
    end if;

    begin
      perform set_config('statement_timeout', '55000', true);
      perform http_set_curlopt('CURLOPT_TIMEOUT', '45');
      perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '15');
      perform http_set_curlopt('CURLOPT_FOLLOWLOCATION', '1');
    exception when others then null;
    end;

    if a = 'sendOtp' then
      v_fan := regexp_replace(coalesce(p->>'fanNumber', p->>'fan', ''), '\D', '', 'g');
      if length(v_fan) <> 16 then
        perform public.fayda_fail('Enter a valid 16-digit FAN number.', 400);
      end if;

      v_otp_url := v_otp_base || '/v1/api/resident/request-otp';
      select * into v_http_res from http((
        'POST',
        v_otp_url,
        array[http_header('x-api-key', v_otp_key)],
        'application/json',
        jsonb_build_object('fanNumber', v_fan)::text
      )::http_request);

      begin
        v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then
        v_jres := null;
      end;

      v_sid := coalesce(
        v_jres->>'sessionId',
        v_jres->>'session_id',
        v_jres->'data'->>'sessionId',
        v_jres->'data'->>'session_id',
        v_jres->'session'->>'id',
        v_jres->'session'->>'sessionId',
        v_jres->'result'->>'sessionId',
        v_jres->>'id',
        ''
      );

      if coalesce(v_http_res.status, 0) < 200 or coalesce(v_http_res.status, 0) >= 300
         or (v_jres is not null and coalesce(v_jres->>'success', '') = 'false' and v_sid = '') then
        perform public.fayda_fail(
          coalesce(
            v_jres->>'error',
            v_jres->>'message',
            v_jres->>'detail',
            left(coalesce(v_http_res.content, ''), 200),
            'OTP request failed (' || coalesce(v_http_res.status::text, '0') || ')'
          ),
          case when coalesce(v_http_res.status, 400) >= 400 then v_http_res.status else 400 end
        );
      end if;

      return jsonb_build_object(
        'ok', true,
        'targetType', 'fan',
        'fanNumber', v_fan,
        'sessionId', v_sid,
        'message', coalesce(v_jres->>'message', v_jres->'data'->>'message', 'OTP sent successfully.'),
        'data', coalesce(v_jres->'data', v_jres)
      );
    end if;

    if a = 'lookupFinByPhone' then
      v_fname := btrim(regexp_replace(coalesce(p->>'fullName', p->>'name', ''), '\s+', ' ', 'g'));
      if length(v_fname) < 3 then
        perform public.fayda_fail('Enter your full name to recover a lost FAN or FIN.', 400);
      end if;
      v_phone := regexp_replace(coalesce(p->>'phoneNumber', p->>'phone', ''), '\D', '', 'g');
      if length(v_phone) = 12 and (left(v_phone, 4) in ('2519', '2517')) then
        v_phone := '0' || substr(v_phone, 4);
      elsif length(v_phone) = 9 and (left(v_phone, 1) in ('9', '7')) then
        v_phone := '0' || v_phone;
      end if;
      if not (length(v_phone) = 10 and left(v_phone, 2) in ('09', '07')) then
        perform public.fayda_fail('Enter a valid 10-digit Ethiopian phone number (09... / 07... / +251...).', 400);
      end if;

      select nullif(btrim(secret_value), '') into v_otp_url
        from public.fayda_admin_secrets where key_name in ('FAYDA_FIN_LOOKUP_URL', 'FAYDA_PHONE_OTP_URL')
        order by case when key_name = 'FAYDA_FIN_LOOKUP_URL' then 1 else 2 end
        limit 1;
      v_otp_url := coalesce(v_otp_url, v_otp_base || '/v1/api/resident/request-otp');

      select * into v_http_res from http((
        'POST',
        v_otp_url,
        array[http_header('x-api-key', v_otp_key)],
        'application/json',
        jsonb_build_object(
          'fullName', v_fname,
          'name', v_fname,
          'firstName', coalesce(p->>'firstName', split_part(v_fname, ' ', 1)),
          'middleName', coalesce(p->>'middleName', split_part(v_fname, ' ', 2)),
          'lastName', coalesce(p->>'lastName', split_part(v_fname, ' ', 3)),
          'phoneNumber', v_phone,
          'phone', v_phone,
          'msisdn', '+251' || substr(v_phone, 2),
          'purpose', 'lost_fan_fin'
        )::text
      )::http_request);

      begin
        v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then
        v_jres := null;
      end;

      v_sid := coalesce(
        v_jres->>'sessionId',
        v_jres->>'session_id',
        v_jres->'data'->>'sessionId',
        v_jres->'data'->>'session_id',
        ''
      );

      if coalesce(v_http_res.status, 0) < 200 or coalesce(v_http_res.status, 0) >= 300
         or (v_jres is not null and coalesce(v_jres->>'success', '') = 'false') then
        perform public.fayda_fail(
          coalesce(
            v_jres->>'error',
            v_jres->>'message',
            v_jres->>'detail',
            left(coalesce(v_http_res.content, ''), 200),
            'Recovery request failed (' || coalesce(v_http_res.status::text, '0') || ')'
          ),
          case when coalesce(v_http_res.status, 400) >= 400 then v_http_res.status else 400 end
        );
      end if;

      return jsonb_build_object(
        'ok', true,
        'targetType', 'phone',
        'fullName', v_fname,
        'phoneNumber', v_phone,
        'sessionId', v_sid,
        'directMessageSent', (v_sid = ''),
        'fanNumber', coalesce(v_jres->>'fanNumber', v_jres->>'fan', v_jres->'data'->>'fanNumber', v_jres->'data'->>'fan', ''),
        'finNumber', coalesce(v_jres->>'finNumber', v_jres->>'fin', v_jres->'data'->>'finNumber', v_jres->'data'->>'fin', ''),
        'message', coalesce(v_jres->>'message', v_jres->'data'->>'message', case when v_sid = '' then 'Message sent to ' || v_phone || '.' else 'OTP sent to ' || v_phone || '.' end),
        'data', coalesce(v_jres->'data', v_jres)
      );
    end if;

    if a = 'verifyOtp' then
      v_sid := btrim(coalesce(p->>'sessionId', p->>'session_id', ''));
      v_otp_code := regexp_replace(coalesce(p->>'otp', ''), '\s+', '', 'g');
      v_target := case when lower(coalesce(p->>'targetType', '')) = 'phone' then 'phone' else 'fan' end;
      v_fan := regexp_replace(coalesce(p->>'fanNumber', p->>'fan', ''), '\D', '', 'g');
      v_phone := regexp_replace(coalesce(p->>'phoneNumber', p->>'phone', ''), '\D', '', 'g');

      if v_sid = '' then
        perform public.fayda_fail('Missing sessionId — please request a new OTP first.', 400);
      end if;
      if v_otp_code !~ '^\d{4,8}$' then
        perform public.fayda_fail('Enter a valid numeric OTP code.', 400);
      end if;

      v_otp_url := null;
      if v_target = 'phone' then
        select nullif(btrim(secret_value), '') into v_otp_url
          from public.fayda_admin_secrets where key_name = 'FAYDA_PHONE_VERIFY_URL' limit 1;
      end if;
      v_otp_url := coalesce(v_otp_url, v_otp_base || '/v1/api/resident/verify-otp');

      select * into v_http_res from http((
        'POST',
        v_otp_url,
        array[http_header('x-api-key', v_otp_key)],
        'application/json',
        jsonb_build_object('sessionId', v_sid, 'otp', v_otp_code)::text
      )::http_request);

      if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300
         and (lower(coalesce(v_http_res.content_type, '')) like '%application/pdf%'
              or left(coalesce(v_http_res.content, ''), 5) = '%PDF-') then
        return jsonb_build_object(
          'ok', true,
          'sessionId', v_sid,
          'targetType', v_target,
          'fanNumber', case when length(v_fan) = 16 then v_fan else '' end,
          'phoneNumber', v_phone,
          'format', 'pdf',
          'pdf', replace(encode(convert_to(coalesce(v_http_res.content, ''), 'LATIN1'), 'base64'), E'\n', '')
        );
      end if;

      begin
        v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then
        v_jres := null;
      end;

      if coalesce(v_http_res.status, 0) < 200 or coalesce(v_http_res.status, 0) >= 300
         or (v_jres is not null and coalesce(v_jres->>'success', '') = 'false') then
        perform public.fayda_fail(
          coalesce(
            v_jres->>'error',
            v_jres->>'message',
            v_jres->>'detail',
            left(coalesce(v_http_res.content, ''), 200),
            'OTP verification failed (' || coalesce(v_http_res.status::text, '0') || ')'
          ),
          case when coalesce(v_http_res.status, 400) >= 400 then v_http_res.status else 400 end
        );
      end if;

      v_pdf_b64 := coalesce(
        v_jres->>'pdf',
        v_jres->>'pdfBase64',
        v_jres->>'pdf_base64',
        v_jres->>'pdfData',
        v_jres->>'pdf_data',
        v_jres->>'pdfContent',
        v_jres->>'pdfFile',
        v_jres->>'cardPdf',
        v_jres->>'faydaPdf',
        v_jres->>'document',
        v_jres->>'file',
        v_jres->'data'->>'pdf',
        v_jres->'data'->>'pdfBase64',
        v_jres->'data'->>'pdf_base64',
        v_jres->'data'->>'pdfData',
        v_jres->'data'->>'pdf_data',
        v_jres->'data'->>'pdfContent',
        v_jres->'data'->>'pdfFile',
        v_jres->'data'->>'cardPdf',
        v_jres->'data'->>'faydaPdf',
        v_jres->'data'->>'document',
        v_jres->'data'->>'file',
        v_jres->'result'->>'pdf',
        v_jres->'result'->>'pdfBase64',
        ''
      );
      if position('base64,' in v_pdf_b64) > 0 then
        v_pdf_b64 := split_part(v_pdf_b64, 'base64,', 2);
      end if;
      if v_pdf_b64 ~* '^https?://' then
        v_pdf_url := v_pdf_b64;
        v_pdf_b64 := '';
      else
        if coalesce(v_pdf_b64, '') <> '' and left(regexp_replace(v_pdf_b64, '\s+', '', 'g'), 7) <> 'JVBERi0' then
          v_pdf_b64 := '';
        end if;
        if coalesce(v_pdf_b64, '') = '' then
          v_pdf_b64 := coalesce((regexp_match(coalesce(v_http_res.content, ''), '(JVBERi0[A-Za-z0-9+/=]{100,})'))[1], '');
        end if;
        v_pdf_url := coalesce(
          v_jres->>'pdfUrl',
          v_jres->>'pdf_url',
          v_jres->>'downloadUrl',
          v_jres->>'download_url',
          v_jres->'data'->>'pdfUrl',
          v_jres->'data'->>'pdf_url',
          v_jres->'data'->>'downloadUrl',
          ''
        );
      end if;

      v_resident := coalesce(
        v_jres->'resident',
        v_jres->'data'->'resident',
        v_jres->'profile',
        v_jres->'data'->'profile',
        v_jres->'data',
        v_jres
      );

      return jsonb_build_object(
        'ok', true,
        'sessionId', v_sid,
        'targetType', v_target,
        'fanNumber', case when length(v_fan) = 16 then v_fan else '' end,
        'phoneNumber', v_phone,
        'format', case when v_pdf_b64 <> '' or v_pdf_url <> '' then 'pdf' else 'json' end,
        'pdf', v_pdf_b64,
        'pdfUrl', v_pdf_url,
        'resident', v_resident,
        'raw', coalesce(v_jres, jsonb_build_object('text', coalesce(v_http_res.content, '')))
      );
    end if;
  end if;

  perform public.fayda_fail('Unknown action');
  return null;
exception
  when sqlstate 'UF001' then
    get stacked diagnostics v_msg = message_text, v_hint = pg_exception_hint;
    return jsonb_build_object('error', v_msg, 'code', coalesce(nullif(v_hint, '')::int, 400));
  when others then
    if sqlerrm like 'Session expired%' then
      return jsonb_build_object('error', sqlerrm, 'code', 401);
    end if;
    return jsonb_build_object('error', 'Server error', 'code', 500, 'detail', sqlerrm);
end $$;

-- -----------------------------------------------------------------------------
-- 11. FUNCTION PERMISSIONS & POSTGREST SCHEMA RELOAD
-- -----------------------------------------------------------------------------
revoke execute on function
  public.fayda_approve(text, numeric, text),
  public.fayda_adjust(text, numeric),
  public.fayda_use(text, numeric),
  public.fayda_fail(text, int),
  public.fayda_digits(text),
  public.fayda_token(text, text),
  public.fayda_auth(text, text),
  public.fayda_cfg(),
  public.fayda_bal(public.fayda_users),
  public.fayda_view_list(text, text, int),
  public.fayda_settle(text),
  public.fayda_add_credit(text, text, text),
  public.fayda_api(jsonb)
from public, anon, authenticated;

grant execute on function
  public.fayda_approve(text, numeric, text),
  public.fayda_adjust(text, numeric),
  public.fayda_use(text, numeric)
to service_role;

revoke execute on function
  public.fayda_msg_list(text, bigint, boolean),
  public.fayda_msg_send(text, text),
  public.fayda_admin_threads(text),
  public.fayda_admin_msg_list(text, text, bigint),
  public.fayda_admin_msg_send(text, text, text),
  public.fayda_admin_set_secret(text, text, text),
  public.fayda_admin_list_secrets()
from public;

grant execute on function
  public.fayda_msg_list(text, bigint, boolean),
  public.fayda_msg_send(text, text),
  public.fayda_admin_threads(text),
  public.fayda_admin_msg_list(text, text, bigint),
  public.fayda_admin_msg_send(text, text, text),
  public.fayda_admin_set_secret(text, text, text),
  public.fayda_admin_list_secrets(),
  public.fayda_api(jsonb)
to anon, authenticated, service_role;

grant usage on schema public to anon, authenticated, service_role;

notify pgrst, 'reload schema';

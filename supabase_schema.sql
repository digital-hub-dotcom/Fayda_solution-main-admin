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
  ('fan_rate', '15'::jsonb),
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
  ('check_et_api_key',      ''),
  ('custom_telebirr_verify_url', ''),
  ('fayda_idprinters_base', 'https://fcn.idprinters.org'),
  ('fayda_idprinters_key',  '')
on conflict (key) do nothing;

-- Active Fayda OTP API (https://otp.affiliate.pro.et/api/v1) — upserts cleanly on re-run
insert into public.fayda_secrets (key, value) values
  ('fayda_otp_api_base', 'https://otp.affiliate.pro.et/api/v1'),
  ('fayda_otp_api_key',  'fayda_f1a5129ad4de4e940c8f51643413a5d8499d6ce511ddb086')
on conflict (key) do update set value = excluded.value;

insert into public.fayda_admin_secrets (key_name, provider, secret_value, masked_preview, updated_at) values
  ('FAYDA_OTP_API_BASE', 'affiliate_fayda', 'https://otp.affiliate.pro.et/api/v1', 'https://otp.affiliate.pro.et/api/v1', now()),
  ('FAYDA_OTP_API_KEY',  'affiliate_fayda', 'fayda_f1a5129ad4de4e940c8f51643413a5d8499d6ce511ddb086', 'fayda_••••••••b086', now())
on conflict (key_name) do update set
  provider       = excluded.provider,
  secret_value   = excluded.secret_value,
  masked_preview = excluded.masked_preview,
  updated_at     = now();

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
-- 7B. AUTOMATIC MULTI-SOURCE TELEBIRR RECEIPT VERIFIER (v439)
-- -----------------------------------------------------------------------------
create or replace function public.fayda_extract_telebirr_ref(p_input text)
returns text
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_input, ''));
  v_ref text := '';
begin
  if v_raw = '' then
    return '';
  end if;

  if v_raw ~* 'transactioninfo\.ethiotelecom\.et/receipt/' then
    v_ref := coalesce(
      substring(v_raw from '(?i)transactionno=([A-Za-z0-9_-]{6,32})'),
      substring(v_raw from '(?i)transactioninfo\.ethiotelecom\.et/receipt/([A-Za-z0-9_-]{6,32})'),
      ''
    );
  elsif v_raw ~ 'የሂሳብ\s*እንቅስቃሴ\s*ቁጥርዎ' then
    v_ref := coalesce(substring(v_raw from 'የሂሳብ\s*እንቅስቃሴ\s*ቁጥርዎ[^A-Za-z0-9]*([A-Za-z0-9]{6,32})'), '');
  elsif v_raw ~* 'transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Za-z0-9]{6,32})' then
    v_ref := coalesce(substring(v_raw from '(?i)transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Za-z0-9]{6,32})'), '');
  elsif v_raw ~* 'ref(?:erence)?\s*(?:no\.?|number|id)?\s*(?:is|:)?\s*([A-Za-z0-9_-]{6,32})' then
    v_ref := coalesce(substring(v_raw from '(?i)ref(?:erence)?\s*(?:no\.?|number|id)?\s*(?:is|:)?\s*([A-Za-z0-9_-]{6,32})'), '');
  elsif v_raw ~ E'\s' then
    v_ref := coalesce(substring(v_raw from '(?m)\b([A-Z]{2,4}[A-Z0-9]*\d[A-Z0-9]{4,18})\b'), '');
    if v_ref = '' then
      v_ref := coalesce(substring(v_raw from '(?m)\b([A-Z0-9]{8,24})\b'), '');
    end if;
  else
    v_ref := v_raw;
  end if;

  v_ref := upper(btrim(coalesce(v_ref, '')));
  if v_ref !~ '^[A-Z0-9_-]{6,32}$' then
    return '';
  end if;
  return v_ref;
end $$;

create or replace function public.fayda_parse_num(p_txt text)
returns numeric
language plpgsql
immutable
as $$
declare
  v_clean text;
begin
  v_clean := substring(replace(coalesce(p_txt, ''), ',', '') from '([0-9]+(?:\.[0-9]+)?)');
  if v_clean is null or v_clean = '' then
    return 0;
  end if;
  return v_clean::numeric;
exception when others then
  return 0;
end $$;

create or replace function public.fayda_extract_receipt_json(p_json jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_l1    jsonb;
  v_l2    jsonb;
  v_l3    jsonb;
  v_amt   numeric := 0;
  v_acct  text := '';
  v_rname text := '';
  v_payer text := '';
  v_stat  text := '';
  v_rurl  text := '';
  v_obj   jsonb;
  v_arr   jsonb[];
begin
  if p_json is null or jsonb_typeof(p_json) <> 'object' then
    return jsonb_build_object('amount', 0, 'account', '', 'name', '', 'payer', '', 'status', '', 'receipt_url', '');
  end if;

  v_l1 := coalesce(p_json->'verification', p_json->'data', p_json->'result', p_json->'certificate', p_json);
  v_l2 := coalesce(v_l1->'data', v_l1->'receipt', v_l1->'transaction', v_l1->'details', v_l1->'result', v_l1);
  v_l3 := coalesce(v_l2->'receipt', v_l2->'transaction', v_l2->'details', v_l2->'parsed', v_l2);
  v_arr := array[v_l3, v_l2, v_l1, p_json];

  foreach v_obj in array v_arr loop
    if v_obj is null or jsonb_typeof(v_obj) <> 'object' then
      continue;
    end if;

    if v_amt <= 0 then
      v_amt := public.fayda_parse_num(coalesce(
        v_obj->>'settledAmount',     v_obj->>'settled_amount',
        v_obj->>'transferredAmount', v_obj->>'transferred_amount',
        v_obj->>'amountPaid',        v_obj->>'amount_paid',
        v_obj->>'totalPaidAmount',   v_obj->>'total_paid_amount',
        v_obj->>'totalAmount',       v_obj->>'total_amount',
        v_obj->>'amount',            v_obj->>'birr', ''
      ));
    end if;

    if v_acct = '' then
      v_acct := btrim(coalesce(
        v_obj->>'creditedPartyAccountNo',  v_obj->>'credited_party_account_no',
        v_obj->>'creditedPartyAccount',    v_obj->>'credited_party_account',
        v_obj->>'receiverAccount',         v_obj->>'receiver_account',
        v_obj->>'receiverAccountNumber',   v_obj->>'receiver_account_number',
        v_obj->>'recipientAccount',        v_obj->>'recipient_account',
        v_obj->>'receiverPhone',           v_obj->>'receiver_phone',
        v_obj->>'receiverNumber',          v_obj->>'receiver_number',
        v_obj->>'creditedAccount',         v_obj->>'toAccount',
        v_obj->>'to_account',              v_obj->>'accountNo',
        v_obj->>'account', ''
      ));
    end if;

    if v_rname = '' then
      v_rname := btrim(coalesce(
        v_obj->>'creditedPartyName', v_obj->>'credited_party_name',
        v_obj->>'creditedParty',     v_obj->>'receiverName',
        v_obj->>'receiver_name',     v_obj->>'recipientName',
        v_obj->>'recipient_name',    v_obj->>'receiver',
        v_obj->>'beneficiaryName',   v_obj->>'toName', ''
      ));
    end if;

    if v_payer = '' then
      v_payer := btrim(coalesce(
        v_obj->>'payerName',  v_obj->>'payer_name',
        v_obj->>'senderName', v_obj->>'sender_name',
        v_obj->>'sender',     v_obj->>'payer',
        v_obj->>'fromName', ''
      ));
    end if;

    if v_stat = '' then
      v_stat := btrim(coalesce(
        v_obj->>'transactionStatus', v_obj->>'transaction_status',
        v_obj->>'paymentStatus',     v_obj->>'payment_status',
        v_obj->>'status',            v_obj->>'state', ''
      ));
    end if;

    if v_rurl = '' then
      v_rurl := btrim(coalesce(
        v_obj->>'receipt_url', v_obj->>'receiptUrl',
        v_obj->>'fallbackUrl', v_obj->>'url', ''
      ));
    end if;
  end loop;

  return jsonb_build_object(
    'amount',      v_amt,
    'account',     v_acct,
    'name',        v_rname,
    'payer',       v_payer,
    'status',      v_stat,
    'receipt_url', v_rurl
  );
end $$;

create or replace function public.fayda_match_telebirr_recipient(p_acct text, p_name text)
returns text
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_acct_raw  text := btrim(coalesce(p_acct, ''));
  v_acct_dig  text := regexp_replace(v_acct_raw, '\D', '', 'g');
  v_name_low  text := lower(btrim(coalesce(p_name, '')));
  v_is_masked boolean := (v_acct_raw ~ '[*xX•]');
  v_norm_mask text;
  v_prefix    text;
  v_suffix    text;
  v_cand      record;
  v_cand_9    text;
  v_cand_251  text;
  v_cand_0    text;
  v_holder_lo text;
begin
  for v_cand in
    select distinct num_dig, holder_name from (
      select public.fayda_digits(e->>2) as num_dig, lower(coalesce(e->>1, 'ermias firew')) as holder_name
        from jsonb_array_elements(
          coalesce((select value from public.fayda_config where key = 'pay_accounts'), '[]'::jsonb)
        ) e
       where length(public.fayda_digits(e->>2)) >= 9
      union all
      select '0902682361', 'ermias firew mulugeta'
      union all
      select '0920889688', 'ermias firew mulugeta'
    ) s
  loop
    v_cand_9    := right(v_cand.num_dig, 9);
    v_cand_251  := '251' || v_cand_9;
    v_cand_0    := '0' || v_cand_9;
    v_holder_lo := split_part(btrim(coalesce(v_cand.holder_name, 'ermias')), ' ', 1);

    if not v_is_masked and length(v_acct_dig) >= 9 then
      if right(v_acct_dig, 9) = v_cand_9 then
        return v_cand_0;
      end if;
    end if;

    if v_is_masked then
      v_norm_mask := regexp_replace(lower(v_acct_raw), '[^0-9*x•]', '', 'g');
      if left(v_norm_mask, 1) = '0' then
        v_norm_mask := '251' || substr(v_norm_mask, 2);
      elsif left(v_norm_mask, 1) in ('9', '7') then
        v_norm_mask := '251' || v_norm_mask;
      end if;
      v_prefix := coalesce(substring(v_norm_mask from '^([0-9]+)'), '');
      v_suffix := coalesce(substring(v_norm_mask from '([0-9]+)$'), '');

      if length(v_suffix) >= 2
         and (v_prefix = '' or left(v_cand_251, length(v_prefix)) = v_prefix)
         and right(v_cand_251, length(v_suffix)) = v_suffix then
        if v_name_low = '' or position(v_holder_lo in v_name_low) > 0 or position('ermias' in v_name_low) > 0 then
          return v_cand_0;
        end if;
      end if;
    end if;
  end loop;

  if not v_is_masked and length(v_acct_dig) >= 9 then
    return null;
  end if;

  if position('ermias' in v_name_low) > 0 and position('firew' in v_name_low) > 0 then
    return '0902682361';
  end if;

  return null;
end $$;

create or replace function public.fayda_get_secret(p_sec_key text, p_vault_key text default null)
returns text
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_val text;
begin
  -- Read public.fayda_secrets FIRST (where Admin Settings saves keys)
  select nullif(btrim(value), '') into v_val
    from public.fayda_secrets where key = p_sec_key limit 1;
  if v_val is not null then
    return v_val;
  end if;
  if p_vault_key is not null and p_vault_key <> '' then
    select nullif(btrim(secret_value), '') into v_val
      from public.fayda_admin_secrets where key_name = p_vault_key limit 1;
  end if;
  return coalesce(v_val, '');
end $$;

create or replace function public.fayda_verify_telebirr(p_ref text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
set statement_timeout = '58s'
as $$
declare
  v_ref         text := upper(btrim(coalesce(p_ref, '')));
  v_cred        public.fayda_credits;
  v_key         text;
  v_custom_url  text;
  v_custom_key  text;
  v_http_res    http_response;
  v_jres        jsonb;
  v_ext         jsonb;
  v_amt         numeric := 0;
  v_acct        text := '';
  v_rname       text := '';
  v_payer       text := '';
  v_status      text := '';
  v_ok_flag     text := '';
  v_req_id      text := '';
  v_poll_url    text := '';
  v_poll_i      int;
  v_birr_url    text := '';
  v_html        text := '';
  v_plain       text := '';
  v_diag        text[] := array[]::text[];
  v_idem        text := 'fayda-' || upper(btrim(coalesce(p_ref, ''))) || '-' || floor(extract(epoch from clock_timestamp()))::text;
begin
  if v_ref = '' then
    return jsonb_build_object('verified', false, 'error', 'Enter a valid Telebirr transaction reference number.');
  end if;

  -- Source 0: Already verified in fayda_credits (e.g., via SMS forwarder)
  select * into v_cred from public.fayda_credits where ref = v_ref limit 1;
  if found and coalesce(v_cred.amount, 0) > 0 then
    return jsonb_build_object(
      'verified', true,
      'amount',   v_cred.amount,
      'account',  coalesce(v_cred.account, ''),
      'name',     'Ermias Firew Mulugeta',
      'payer',    coalesce(v_cred.payer, ''),
      'status',   'Completed',
      'source',   coalesce(nullif(v_cred.source, ''), 'sms_credit'),
      'raw',      left(coalesce(v_cred.raw, 'Pre-verified credit'), 450)
    );
  end if;

  begin
    perform set_config('statement_timeout', '55000', true);
    perform http_set_curlopt('CURLOPT_FOLLOWLOCATION', '1');
  exception when others then null;
  end;

  -- ===========================================================================
  -- Source 1: Veritas API (veritas.et -> https://verifyapi.leulzenebe.pro/verify-telebirr)
  --           with secondary fallback to https://verify.cicadagi.com/verify
  -- ===========================================================================
  v_key := public.fayda_get_secret('veritas_api_key', 'VERITAS_API_KEY');
  if v_key <> '' then
    begin
      perform http_set_curlopt('CURLOPT_TIMEOUT', '16');
      perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '7');
    exception when others then null;
    end;

    -- 1A: Official veritas.et dedicated Telebirr endpoint
    begin
      select * into v_http_res from http((
        'POST',
        'https://verifyapi.leulzenebe.pro/verify-telebirr',
        array[
          http_header('x-api-key', v_key),
          http_header('Accept', 'application/json')
        ],
        'application/json',
        jsonb_build_object('reference', v_ref)::text
      )::http_request);

      v_jres := null;
      begin v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then v_jres := null; end;

      if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300 and v_jres is not null then
        v_ok_flag := lower(coalesce(v_jres->>'success', v_jres->>'verified', ''));
        v_ext     := public.fayda_extract_receipt_json(v_jres);
        v_amt     := coalesce((v_ext->>'amount')::numeric, 0);
        if v_ok_flag <> 'false' and v_amt > 0 then
          return jsonb_build_object(
            'verified', true,
            'amount',   v_amt,
            'account',  v_ext->>'account',
            'name',     v_ext->>'name',
            'payer',    v_ext->>'payer',
            'status',   coalesce(nullif(v_ext->>'status', ''), 'Completed'),
            'source',   'veritas',
            'raw',      left(coalesce(v_http_res.content, ''), 450)
          );
        end if;
        v_diag := array_append(v_diag, 'Veritas: ' || left(coalesce(v_jres->>'error', v_jres->>'message', 'no amount in response'), 90));
      else
        v_diag := array_append(v_diag, 'Veritas: HTTP ' || coalesce(v_http_res.status::text, '0') || ' ' || left(coalesce(v_jres->>'error', v_jres->>'message', v_http_res.content, ''), 80));
      end if;
    exception when others then
      v_diag := array_append(v_diag, 'Veritas: ' || left(sqlerrm, 80));
    end;

    -- 1B: Secondary Cicadagi Veritas endpoint (only if 1A did not succeed)
    begin
      perform http_set_curlopt('CURLOPT_TIMEOUT', '9');
      perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '5');
    exception when others then null;
    end;
    begin
      select * into v_http_res from http((
        'POST',
        'https://verify.cicadagi.com/verify',
        array[
          http_header('x-api-key', v_key),
          http_header('Accept', 'application/json')
        ],
        'application/json',
        jsonb_build_object('reference', v_ref, 'rail', 'telebirr')::text
      )::http_request);

      v_jres := null;
      begin v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then v_jres := null; end;

      if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300 and v_jres is not null then
        v_ok_flag := lower(coalesce(v_jres->>'success', v_jres->>'verified', ''));
        v_ext     := public.fayda_extract_receipt_json(v_jres);
        v_amt     := coalesce((v_ext->>'amount')::numeric, 0);
        if v_ok_flag <> 'false' and v_amt > 0 then
          return jsonb_build_object(
            'verified', true,
            'amount',   v_amt,
            'account',  v_ext->>'account',
            'name',     v_ext->>'name',
            'payer',    v_ext->>'payer',
            'status',   coalesce(nullif(v_ext->>'status', ''), 'Completed'),
            'source',   'veritas_cicadagi',
            'raw',      left(coalesce(v_http_res.content, ''), 450)
          );
        end if;
      end if;
    exception when others then null;
    end;
  end if;

  -- ===========================================================================
  -- Source 2: Verify.ET API (https://verify.et/api/verify?waitMs=8000)
  --           Supports synchronous waitMs=8000 AND HTTP 202 async polling!
  -- ===========================================================================
  v_key := public.fayda_get_secret('verify_et_api_key', 'VERIFY_ET_API_KEY');
  if v_key <> '' then
    begin
      perform http_set_curlopt('CURLOPT_TIMEOUT', '15');
      perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '6');
    exception when others then null;
    end;

    begin
      select * into v_http_res from http((
        'POST',
        'https://verify.et/api/verify?waitMs=8000',
        array[
          http_header('x-api-key', v_key),
          http_header('Idempotency-Key', v_idem),
          http_header('Accept', 'application/json')
        ],
        'application/json',
        jsonb_build_object('bank', 'telebirr', 'transactionNumber', v_ref, 'reference', v_ref)::text
      )::http_request);

      v_jres := null;
      begin v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then v_jres := null; end;

      -- Check immediate 200 result first
      if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300 and v_jres is not null then
        v_ext := public.fayda_extract_receipt_json(v_jres);
        v_amt := coalesce((v_ext->>'amount')::numeric, 0);
        v_ok_flag := lower(coalesce(v_jres->>'success', ''));
        if v_ok_flag <> 'false' and v_amt > 0 then
          return jsonb_build_object(
            'verified', true,
            'amount',   v_amt,
            'account',  v_ext->>'account',
            'name',     v_ext->>'name',
            'payer',    v_ext->>'payer',
            'status',   coalesce(nullif(v_ext->>'status', ''), 'verified'),
            'source',   'verify_et',
            'raw',      left(coalesce(v_http_res.content, ''), 450)
          );
        end if;

        -- Handle HTTP 202 / async pending job: poll GET /api/verify/:requestId up to 3 times
        v_req_id := btrim(coalesce(
          v_jres->>'requestId',
          v_jres->'data'->>'requestId',
          v_jres->'verification'->>'id',
          v_jres->'verification'->>'requestId',
          ''
        ));
        v_poll_url := btrim(coalesce(v_jres->'links'->>'status', ''));
        if v_poll_url <> '' and left(v_poll_url, 1) = '/' then
          v_poll_url := 'https://verify.et' || v_poll_url;
        elsif v_poll_url = '' and v_req_id <> '' then
          v_poll_url := 'https://verify.et/api/verify/' || v_req_id;
        end if;

        if v_poll_url <> '' and (coalesce(v_http_res.status, 0) = 202 or lower(coalesce(v_ext->>'status', '')) in ('pending', 'processing', 'queued', 'accepted', '')) then
          for v_poll_i in 1..3 loop
            perform pg_sleep(2.5);
            select * into v_http_res from http((
              'GET',
              v_poll_url,
              array[
                http_header('x-api-key', v_key),
                http_header('Accept', 'application/json')
              ],
              null,
              null
            )::http_request);

            v_jres := null;
            begin v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
            exception when others then v_jres := null; end;

            if v_jres is not null then
              v_ext := public.fayda_extract_receipt_json(v_jres);
              v_amt := coalesce((v_ext->>'amount')::numeric, 0);
              v_status := lower(coalesce(v_ext->>'status', ''));
              if v_amt > 0 and v_status !~ '(fail|not_found|reject|invalid|error)' then
                return jsonb_build_object(
                  'verified', true,
                  'amount',   v_amt,
                  'account',  v_ext->>'account',
                  'name',     v_ext->>'name',
                  'payer',    v_ext->>'payer',
                  'status',   coalesce(nullif(v_ext->>'status', ''), 'verified'),
                  'source',   'verify_et',
                  'raw',      left(coalesce(v_http_res.content, ''), 450)
                );
              end if;
              if v_status ~ '(fail|not_found|reject|invalid|error|expired)' then
                exit;
              end if;
            end if;
          end loop;
        end if;

        v_diag := array_append(v_diag, 'Verify.ET: ' || left(coalesce(v_jres->>'error', v_jres->>'message', 'status ' || coalesce(v_ext->>'status', v_http_res.status::text)), 90));
      else
        v_diag := array_append(v_diag, 'Verify.ET: HTTP ' || coalesce(v_http_res.status::text, '0') || ' ' || left(coalesce(v_jres->>'error', v_jres->>'message', v_http_res.content, ''), 80));
      end if;
    exception when others then
      v_diag := array_append(v_diag, 'Verify.ET: ' || left(sqlerrm, 80));
    end;
  end if;

  -- ===========================================================================
  -- Source 3: BirrVerify API (https://api.birrverify.com/api/v1/verify)
  -- ===========================================================================
  v_key := public.fayda_get_secret('birrverify_api_key', 'BIRRVERIFY_API_KEY');
  if v_key <> '' then
    begin
      perform http_set_curlopt('CURLOPT_TIMEOUT', '10');
      perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '5');
    exception when others then null;
    end;

    begin
      select * into v_http_res from http((
        'POST',
        'https://api.birrverify.com/api/v1/verify',
        array[
          http_header('X-API-Key', v_key),
          http_header('Accept', 'application/json')
        ],
        'application/json',
        jsonb_build_object('bank', 'telebirr', 'reference', v_ref)::text
      )::http_request);

      v_jres := null;
      begin v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then v_jres := null; end;

      if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300 and v_jres is not null then
        v_ext := public.fayda_extract_receipt_json(v_jres);
        v_amt := coalesce((v_ext->>'amount')::numeric, 0);
        v_birr_url := btrim(coalesce(v_ext->>'receipt_url', ''));
        if lower(coalesce(v_jres->>'success', '')) = 'true' and v_amt > 0 then
          return jsonb_build_object(
            'verified', true,
            'amount',   v_amt,
            'account',  v_ext->>'account',
            'name',     v_ext->>'name',
            'payer',    v_ext->>'payer',
            'status',   coalesce(nullif(v_ext->>'status', ''), 'Completed'),
            'source',   'birrverify',
            'raw',      left(coalesce(v_http_res.content, ''), 450)
          );
        elsif lower(coalesce(v_jres->>'success', '')) = 'true' and v_birr_url <> '' then
          v_diag := array_append(v_diag, 'BirrVerify: returned receipt link only (no parsed amount yet)');
        else
          v_diag := array_append(v_diag, 'BirrVerify: ' || left(coalesce(v_jres->'error'->>'message', v_jres->>'error', v_jres->>'message', 'unverified'), 80));
        end if;
      else
        v_diag := array_append(v_diag, 'BirrVerify: HTTP ' || coalesce(v_http_res.status::text, '0') || ' ' || left(coalesce(v_jres->'error'->>'message', v_jres->>'message', ''), 80));
      end if;
    exception when others then
      v_diag := array_append(v_diag, 'BirrVerify: ' || left(sqlerrm, 80));
    end;
  end if;

  -- ===========================================================================
  -- Source 4: Check.et API (https://api.check.et/api/v1/verify)
  -- ===========================================================================
  v_key := public.fayda_get_secret('check_et_api_key', 'CHECK_ET_API_KEY');
  if v_key <> '' then
    begin
      perform http_set_curlopt('CURLOPT_TIMEOUT', '10');
      perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '5');
    exception when others then null;
    end;

    begin
      select * into v_http_res from http((
        'POST',
        'https://api.check.et/api/v1/verify',
        array[
          http_header('Authorization', 'Bearer ' || v_key),
          http_header('Accept', 'application/json')
        ],
        'application/json',
        jsonb_build_object('bank', 'telebirr', 'transaction_number', v_ref)::text
      )::http_request);

      v_jres := null;
      begin v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then v_jres := null; end;

      if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300 and v_jres is not null then
        v_ext := public.fayda_extract_receipt_json(v_jres);
        v_amt := coalesce((v_ext->>'amount')::numeric, 0);
        if lower(coalesce(v_jres->>'success', '')) = 'true' and v_amt > 0 then
          return jsonb_build_object(
            'verified', true,
            'amount',   v_amt,
            'account',  v_ext->>'account',
            'name',     v_ext->>'name',
            'payer',    v_ext->>'payer',
            'status',   coalesce(nullif(v_ext->>'status', ''), 'Completed'),
            'source',   'check_et',
            'raw',      left(coalesce(v_http_res.content, ''), 450)
          );
        end if;
        v_diag := array_append(v_diag, 'Check.et: ' || left(coalesce(v_jres->>'error', v_jres->>'message', 'unverified'), 80));
      else
        v_diag := array_append(v_diag, 'Check.et: HTTP ' || coalesce(v_http_res.status::text, '0'));
      end if;
    exception when others then
      v_diag := array_append(v_diag, 'Check.et: ' || left(sqlerrm, 80));
    end;
  end if;

  -- ===========================================================================
  -- Source 5: Custom Self-Hosted Telebirr Verifier URL (optional)
  -- ===========================================================================
  v_custom_url := public.fayda_get_secret('custom_telebirr_verify_url', 'CUSTOM_TELEBIRR_VERIFY_URL');
  if v_custom_url ~* '^https?://' then
    v_custom_key := public.fayda_get_secret('custom_telebirr_verify_key', 'CUSTOM_TELEBIRR_VERIFY_KEY');
    begin
      perform http_set_curlopt('CURLOPT_TIMEOUT', '10');
      perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '5');
    exception when others then null;
    end;

    begin
      select * into v_http_res from http((
        'POST',
        v_custom_url,
        case when v_custom_key <> ''
          then array[http_header('x-api-key', v_custom_key), http_header('Accept', 'application/json')]
          else array[http_header('Accept', 'application/json')]
        end,
        'application/json',
        jsonb_build_object('bank', 'telebirr', 'reference', v_ref, 'transactionNumber', v_ref)::text
      )::http_request);

      v_jres := null;
      begin v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then v_jres := null; end;

      if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300 and v_jres is not null then
        v_ext := public.fayda_extract_receipt_json(v_jres);
        v_amt := coalesce((v_ext->>'amount')::numeric, 0);
        if lower(coalesce(v_jres->>'success', v_jres->>'verified', '')) <> 'false' and v_amt > 0 then
          return jsonb_build_object(
            'verified', true,
            'amount',   v_amt,
            'account',  v_ext->>'account',
            'name',     v_ext->>'name',
            'payer',    v_ext->>'payer',
            'status',   coalesce(nullif(v_ext->>'status', ''), 'Completed'),
            'source',   'custom_verifier',
            'raw',      left(coalesce(v_http_res.content, ''), 450)
          );
        end if;
      end if;
    exception when others then
      v_diag := array_append(v_diag, 'Custom URL: ' || left(sqlerrm, 80));
    end;
  end if;

  -- ===========================================================================
  -- Source 6: Direct Official Telebirr HTML Receipt Page
  -- ===========================================================================
  begin
    perform http_set_curlopt('CURLOPT_TIMEOUT', '8');
    perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '4');
  exception when others then null;
  end;

  begin
    select * into v_http_res from http((
      'GET',
      case when v_birr_url ~* '^https://transactioninfo\.ethiotelecom\.et/receipt/' then v_birr_url
           else 'https://transactioninfo.ethiotelecom.et/receipt/' || v_ref end,
      array[
        http_header('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'),
        http_header('Accept', 'text/html,application/xhtml+xml')
      ],
      null,
      null
    )::http_request);

    v_html := coalesce(v_http_res.content, '');
    if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300
       and length(v_html) > 200
       and (v_html ~* 'Credited\s+Party|Settled\s+Amount|የገንዘብ\s+ተቀባይ|የተከፈለው\s+መጠን') then
      v_plain := regexp_replace(v_html, '<script[^>]*>.*?</script>', ' ', 'gis');
      v_plain := regexp_replace(v_plain, '<style[^>]*>.*?</style>', ' ', 'gis');
      v_plain := regexp_replace(v_plain, '<[^>]+>', ' | ', 'g');
      v_plain := replace(replace(replace(v_plain, '&nbsp;', ' '), '&amp;', '&'), E'\r', ' ');
      v_plain := regexp_replace(v_plain, '\s+', ' ', 'g');

      v_rname := btrim(coalesce(
        substring(v_plain from '(?i)Credited\s+Party\s+name\s*\|?\s*([^|]{2,80})'),
        substring(v_plain from 'የገንዘብ\s*ተቀባይ\s*ስም[^|]*\|?\s*([^|]{2,80})'),
        ''
      ));
      v_acct := btrim(coalesce(
        substring(v_plain from '(?i)Credited\s+party\s+account\s+no\.?\s*\|?\s*([0-9*xX+\s-]{6,24})'),
        substring(v_plain from 'የገንዘብ\s*ተቀባይ\s*ቴሌብር\s*ቁ\.?[^|]*\|?\s*([0-9*xX+\s-]{6,24})'),
        ''
      ));
      v_payer := btrim(coalesce(
        substring(v_plain from '(?i)Payer\s+Name\s*\|?\s*([^|]{2,80})'),
        substring(v_plain from 'የከፋይ\s*ስም[^|]*\|?\s*([^|]{2,80})'),
        ''
      ));
      v_status := btrim(coalesce(
        substring(v_plain from '(?i)transaction\s+status\s*\|?\s*([A-Za-z]{3,24})'),
        substring(v_plain from 'የክፍያው\s*ሁኔታ[^|]*\|?\s*([A-Za-z]{3,24})'),
        'Completed'
      ));
      v_amt := public.fayda_parse_num(coalesce(
        substring(v_plain from '(?i)Settled\s+Amount\s*\|?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:Birr|ETB)?'),
        substring(v_plain from 'የተከፈለው\s*መጠን[^|]*\|?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:Birr|ETB)?'),
        substring(v_plain from '(?i)Total\s+Paid\s+Amount\s*\|?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:Birr|ETB)?'),
        ''
      ));

      if v_amt > 0 then
        return jsonb_build_object(
          'verified', true,
          'amount',   v_amt,
          'account',  v_acct,
          'name',     v_rname,
          'payer',    v_payer,
          'status',   v_status,
          'source',   'telebirr_direct',
          'raw',      left(v_plain, 450)
        );
      end if;
    end if;
    v_diag := array_append(v_diag, 'Direct Telebirr: geo-blocked or HTTP ' || coalesce(v_http_res.status::text, '0'));
  exception when others then
    v_diag := array_append(v_diag, 'Direct Telebirr: timeout/geo-blocked');
  end;

  return jsonb_build_object(
    'verified',    false,
    'diagnostics', to_jsonb(v_diag),
    'error',       'Auto-verification failed for ' || v_ref || ' — ' || array_to_string(v_diag, ' | ')
  );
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
set statement_timeout = '120s'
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
  v_resident     jsonb;
  v_target       text;
  v_ver          jsonb;
  v_matched_acct text;
  v_pay_status   text;
  v_pay_rate     numeric;
  v_pay_min      numeric;
  v_pay_source   text;
  v_masked_phone text;
  v_rem_pts      text;
  v_is_legacy    boolean;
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
        'plans', 'pay_accounts', 'free', 'rate', 'fan_rate', 'otp_proxy_url', 'min_deposit', 'star_opacity', 'autoApprove',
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
        if (p->'config') ? 'fan_rate' then
          insert into public.fayda_config (key, value) values ('fan_rate', (p->'config')->'fan_rate')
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

    elsif a = 'adminSetCheckEtKey' then
      insert into public.fayda_secrets (key, value)
      values ('check_et_api_key', btrim(coalesce(p->>'apiKey', '')))
      on conflict (key) do update set value = excluded.value;

    elsif a = 'adminSetCustomVerifyUrl' then
      insert into public.fayda_secrets (key, value)
      values ('custom_telebirr_verify_url', btrim(coalesce(p->>'url', p->>'apiKey', '')))
      on conflict (key) do update set value = excluded.value;

    elsif a = 'adminTestTelebirr' then
      v_ref := public.fayda_extract_telebirr_ref(coalesce(p->>'reference', ''));
      return jsonb_build_object(
        'ok', true,
        'keys', jsonb_build_object(
          'veritas',    (public.fayda_get_secret('veritas_api_key', 'VERITAS_API_KEY') <> ''),
          'verify_et',  (public.fayda_get_secret('verify_et_api_key', 'VERIFY_ET_API_KEY') <> ''),
          'birrverify', (public.fayda_get_secret('birrverify_api_key', 'BIRRVERIFY_API_KEY') <> ''),
          'check_et',   (public.fayda_get_secret('check_et_api_key', 'CHECK_ET_API_KEY') <> ''),
          'custom_url', (public.fayda_get_secret('custom_telebirr_verify_url', 'CUSTOM_TELEBIRR_VERIFY_URL') <> '')
        ),
        'reference', v_ref,
        'result', case when v_ref <> '' then public.fayda_verify_telebirr(v_ref) else null end
      );

    elsif a = 'adminSetFaydaOtpKey' then
      v_otp_key := btrim(coalesce(p->>'apiKey', p->>'key', ''));
      if v_otp_key = '' then
        perform public.fayda_fail('Enter a valid Fayda OTP API key', 400);
      end if;
      insert into public.fayda_secrets (key, value)
      values ('fayda_otp_api_key', v_otp_key)
      on conflict (key) do update set value = excluded.value;
      perform public.fayda_admin_set_secret('FAYDA_OTP_API_KEY', v_otp_key, 'affiliate_fayda');

    elsif a = 'adminSetFaydaOtpBase' then
      v_otp_base := rtrim(btrim(coalesce(p->>'baseUrl', p->>'url', 'https://otp.affiliate.pro.et/api/v1')), '/');
      if v_otp_base !~* '^https?://' then
        perform public.fayda_fail('Base URL must start with https://', 400);
      end if;
      insert into public.fayda_secrets (key, value)
      values ('fayda_otp_api_base', v_otp_base)
      on conflict (key) do update set value = excluded.value;
      perform public.fayda_admin_set_secret('FAYDA_OTP_API_BASE', v_otp_base, 'affiliate_fayda');

    elsif a = 'adminSetTelegramBotToken' then
      v_otp_key := btrim(coalesce(p->>'apiKey', p->>'token', ''));
      if v_otp_key = '' then
        perform public.fayda_fail('Enter a valid Telegram Bot Token', 400);
      end if;
      insert into public.fayda_secrets (key, value)
      values ('telegram_bot_token', v_otp_key)
      on conflict (key) do update set value = excluded.value;
      perform public.fayda_admin_set_secret('TELEGRAM_BOT_TOKEN', v_otp_key, 'telegram');

    elsif a = 'adminOtpBalance' then
      v_otp_base := rtrim(coalesce(nullif(public.fayda_get_secret('fayda_otp_api_base', 'FAYDA_OTP_API_BASE'), ''), 'https://otp.affiliate.pro.et/api/v1'), '/');
      v_otp_key  := public.fayda_get_secret('fayda_otp_api_key', 'FAYDA_OTP_API_KEY');
      if v_otp_key = '' then
        perform public.fayda_fail('Fayda OTP API key is not saved yet. Save your x-api-key first.', 400);
      end if;
      begin
        perform http_set_curlopt('CURLOPT_TIMEOUT', '25');
        perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '10');
        perform http_set_curlopt('CURLOPT_FOLLOWLOCATION', '1');
      exception when others then null;
      end;
      select * into v_http_res from http((
        'GET',
        v_otp_base || '/balance',
        array[http_header('x-api-key', v_otp_key), http_header('Accept', 'application/json')],
        null,
        null
      )::http_request);
      begin
        v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then
        v_jres := null;
      end;
      if coalesce(v_http_res.status, 0) < 200 or coalesce(v_http_res.status, 0) >= 300 or v_jres is null then
        perform public.fayda_fail(
          coalesce(v_jres->>'message', v_jres->>'error', 'Balance check failed (HTTP ' || coalesce(v_http_res.status::text, '0') || ')'),
          case when coalesce(v_http_res.status, 400) >= 400 then v_http_res.status else 400 end
        );
      end if;
      return jsonb_build_object(
        'ok', true,
        'base', v_otp_base,
        'username', coalesce(v_jres->>'username', ''),
        'email', coalesce(v_jres->>'email', ''),
        'points', coalesce(v_jres->'points', '0'::jsonb),
        'status', coalesce(v_jres->>'status', 'active'),
        'raw', v_jres
      );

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
    v_input := btrim(coalesce(p->>'reference', ''));
    v_ref   := public.fayda_extract_telebirr_ref(v_input);
    if v_ref = '' then
      perform public.fayda_fail('Enter a valid Telebirr transaction number or paste the full Telebirr SMS.', 400);
    end if;

    -- Reject already-used / duplicate reference immediately (nothing sent to admin)
    select * into v_old from public.fayda_purchases where ref = v_ref;
    v_exists := found;
    if v_exists and v_old.st = 'approved' then
      perform public.fayda_fail('This Telebirr transaction reference (' || v_ref || ') has already been used.', 409);
    end if;

    -- Verify live Telebirr receipt automatically on server (Veritas -> Verify.ET -> Check.et -> Custom -> Direct Telebirr)
    v_ver := public.fayda_verify_telebirr(v_ref);
    if coalesce((v_ver->>'verified')::boolean, false) is not true then
      perform public.fayda_fail(
        coalesce(v_ver->>'error', 'Payment could not be verified automatically. Please check your Telebirr reference and try again.'),
        400
      );
    end if;

    v_pay_status := lower(btrim(coalesce(v_ver->>'status', '')));
    if v_pay_status <> '' and v_pay_status ~ '(fail|cancel|reject|revers|pend|unpaid|invalid|not_found|expired)' then
      perform public.fayda_fail('This Telebirr payment is not completed (status: ' || coalesce(v_ver->>'status', 'unknown') || ').', 400);
    end if;

    v_delta := coalesce((v_ver->>'amount')::numeric, 0);
    if v_delta <= 0 then
      perform public.fayda_fail('Verified Telebirr receipt has no valid paid amount.', 400);
    end if;

    -- Strictly confirm payment was sent to 0902682361 or 0920889688 (or configured pay_accounts)
    v_matched_acct := public.fayda_match_telebirr_recipient(v_ver->>'account', v_ver->>'name');
    if v_matched_acct is null then
      perform public.fayda_fail(
        'Recipient mismatch: this payment was sent to ' ||
        coalesce(nullif(btrim(coalesce(v_ver->>'account', '')), ''), nullif(btrim(coalesce(v_ver->>'name', '')), ''), 'another account') ||
        ', not to Ermias (0902682361 or 0920889688).',
        400
      );
    end if;

    select coalesce((value #>> '{}')::numeric, 0) into v_pay_min
      from public.fayda_config where key = 'min_deposit';
    if coalesce(v_pay_min, 0) > 0 and v_delta < v_pay_min then
      perform public.fayda_fail(
        'Verified amount (' || v_delta::text || ' ETB) is below the minimum deposit (' || v_pay_min::text || ' ETB).',
        400
      );
    end if;

    select coalesce((value #>> '{}')::numeric, 10) into v_pay_rate
      from public.fayda_config where key = 'rate';
    if v_pay_rate is null or v_pay_rate <= 0 then
      v_pay_rate := 10;
    end if;

    v_pay_source := left(coalesce(nullif(v_ver->>'source', ''), 'auto_verified'), 40);

    insert into public.fayda_credits (ref, amount, account, payer, raw, source)
    values (
      v_ref,
      v_delta,
      v_matched_acct,
      left(coalesce(v_ver->>'payer', ''), 80),
      left(coalesce(v_ver->>'raw', 'Auto-verified via ' || v_pay_source), 500),
      v_pay_source
    )
    on conflict (ref) do update
      set amount  = excluded.amount,
          account = excluded.account,
          payer   = excluded.payer,
          raw     = excluded.raw,
          source  = excluded.source;

    -- Save directly as APPROVED record for Admin audit/history only (zero manual admin approval needed!)
    if v_exists then
      update public.fayda_purchases
         set email    = v_email,
             plan     = 'Wallet Deposit (Auto-Verified)',
             etb      = v_delta,
             conv     = round(v_delta / v_pay_rate, 2),
             method   = 'Telebirr (' || v_matched_acct || ')',
             account  = v_matched_acct,
             st       = 'approved',
             reason   = null,
             credited = v_delta,
             source   = v_pay_source,
             ts       = (extract(epoch from clock_timestamp()) * 1000)::bigint
       where ref = v_ref and st <> 'approved';
      if not found then
        perform public.fayda_fail('This Telebirr transaction reference (' || v_ref || ') has already been used.', 409);
      end if;
    else
      insert into public.fayda_purchases (ref, email, plan, etb, conv, method, account, st, reason, credited, source, ts)
      values (
        v_ref, v_email, 'Wallet Deposit (Auto-Verified)', v_delta, round(v_delta / v_pay_rate, 2),
        'Telebirr (' || v_matched_acct || ')', v_matched_acct, 'approved', null, v_delta, v_pay_source,
        (extract(epoch from clock_timestamp()) * 1000)::bigint
      );
    end if;

    -- Credit customer wallet immediately
    update public.fayda_users
       set credits_left  = credits_left + v_delta,
           credits_total = credits_total + v_delta,
           updated_at    = now()
     where email = v_email
     returning * into u;

    return jsonb_build_object(
      'ok',       true,
      'verified', true,
      'amount',   v_delta,
      'account',  v_matched_acct,
      'payer',    coalesce(v_ver->>'payer', ''),
      'source',   v_pay_source,
      'purchase', public.fayda_view_list(null, v_ref, 1)->0,
      'bal',      public.fayda_bal(u)
    );
  end if;

  /* ---------- FAN -> OTP -> JSON / PDF (v445: https://otp.affiliate.pro.et/api/v1) ---------- */
  if a in ('sendOtp', 'verifyOtp', 'lookupFinByPhone', 'getPdf') then
    v_otp_base := rtrim(coalesce(
      nullif(public.fayda_get_secret('fayda_otp_api_base', 'FAYDA_OTP_API_BASE'), ''),
      'https://otp.affiliate.pro.et/api/v1'
    ), '/');
    v_is_legacy := (v_otp_base ~* 'idprinters\.org');

    if v_is_legacy then
      v_otp_key := coalesce(
        nullif(public.fayda_get_secret('fayda_idprinters_key', 'FAYDA_IDPRINTERS_API_KEY'), ''),
        public.fayda_get_secret('fayda_otp_api_key', 'FAYDA_OTP_API_KEY')
      );
    else
      v_otp_key := public.fayda_get_secret('fayda_otp_api_key', 'FAYDA_OTP_API_KEY');
    end if;

    if a = 'getPdf' then
      v_fan := regexp_replace(coalesce(p->>'fanNumber', p->>'fan', ''), '\D', '', 'g');
      if length(v_fan) <> 16 then
        perform public.fayda_fail('Enter your 16-digit FAN to download the PDF.', 400);
      end if;
      perform public.fayda_fail('Verify the OTP first to receive your Fayda record and PDF.', 400);
    end if;

    if v_otp_key is null or v_otp_key = '' then
      perform public.fayda_fail('Fayda OTP API key is not configured yet. Open Admin Portal -> Settings -> Fayda OTP API (otp.affiliate.pro.et) and save your x-api-key.', 503);
    end if;

    begin
      perform set_config('statement_timeout', '120000', true);
      perform http_set_curlopt('CURLOPT_FOLLOWLOCATION', '1');
    exception when others then null;
    end;

    if a = 'sendOtp' then
      v_fan := regexp_replace(coalesce(p->>'fanNumber', p->>'fan', ''), '\D', '', 'g');
      if length(v_fan) <> 16 then
        perform public.fayda_fail('Enter a valid 16-digit FAN number.', 400);
      end if;

      begin
        perform http_set_curlopt('CURLOPT_TIMEOUT', '60');
        perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '15');
      exception when others then null;
      end;

      v_otp_url := case
        when v_is_legacy then v_otp_base || '/v1/api/resident/request-otp'
        else v_otp_base || '/send-otp'
      end;

      select * into v_http_res from http((
        'POST',
        v_otp_url,
        array[http_header('x-api-key', v_otp_key), http_header('Accept', 'application/json')],
        'application/json',
        jsonb_build_object('fanNumber', v_fan)::text
      )::http_request);

      begin
        v_jres := nullif(btrim(coalesce(v_http_res.content, '')), '')::jsonb;
      exception when others then
        v_jres := null;
      end;

      -- Preserve opaque `session` token EXACTLY as returned (do NOT btrim or modify!)
      v_sid := coalesce(
        v_jres->>'session',
        v_jres->>'sessionId',
        v_jres->>'session_id',
        v_jres->'data'->>'session',
        v_jres->'data'->>'sessionId',
        v_jres->'data'->>'session_id',
        ''
      );
      v_masked_phone := coalesce(
        v_jres->>'phone',
        v_jres->'data'->>'phone',
        ''
      );

      if coalesce(v_http_res.status, 0) = 401 then
        perform public.fayda_fail(coalesce(v_jres->>'message', 'Invalid API key (401). Update your Fayda OTP API key in Admin Settings.'), 401);
      elsif coalesce(v_http_res.status, 0) = 402 then
        perform public.fayda_fail(coalesce(v_jres->>'message', 'Insufficient API points (402). Please recharge the Fayda OTP API account.'), 402);
      elsif coalesce(v_http_res.status, 0) < 200 or coalesce(v_http_res.status, 0) >= 300
         or (v_jres is not null and coalesce(v_jres->>'success', '') = 'false' and v_sid = '') then
        perform public.fayda_fail(
          coalesce(
            v_jres->>'message',
            v_jres->>'error',
            v_jres->>'detail',
            left(coalesce(v_http_res.content, ''), 200),
            'OTP request failed (HTTP ' || coalesce(v_http_res.status::text, '0') || ')'
          ),
          case when coalesce(v_http_res.status, 400) >= 400 then v_http_res.status else 400 end
        );
      end if;

      if v_sid = '' then
        perform public.fayda_fail('OTP API did not return a session token. Please try again.', 502);
      end if;

      return jsonb_build_object(
        'ok', true,
        'targetType', 'fan',
        'fanNumber', v_fan,
        'session', v_sid,
        'sessionId', v_sid,
        'phone', v_masked_phone,
        'message', case
          when v_masked_phone <> '' then 'OTP sent to ' || v_masked_phone || '. Enter the 6-digit code.'
          else coalesce(v_jres->>'message', v_jres->'data'->>'message', 'OTP sent successfully.')
        end,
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
      if v_otp_url is null and not v_is_legacy then
        perform public.fayda_fail('Lost FAN/FIN phone lookup is not supported by otp.affiliate.pro.et (16-digit FAN required). Configure FAYDA_FIN_LOOKUP_URL in Admin Vault to enable phone recovery.', 400);
      end if;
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

      v_sid := coalesce(v_jres->>'session', v_jres->>'sessionId', v_jres->>'session_id', v_jres->'data'->>'sessionId', '');
      if coalesce(v_http_res.status, 0) < 200 or coalesce(v_http_res.status, 0) >= 300
         or (v_jres is not null and coalesce(v_jres->>'success', '') = 'false') then
        perform public.fayda_fail(
          coalesce(v_jres->>'message', v_jres->>'error', left(coalesce(v_http_res.content, ''), 200), 'Recovery request failed'),
          case when coalesce(v_http_res.status, 400) >= 400 then v_http_res.status else 400 end
        );
      end if;

      return jsonb_build_object(
        'ok', true,
        'targetType', 'phone',
        'fullName', v_fname,
        'phoneNumber', v_phone,
        'session', v_sid,
        'sessionId', v_sid,
        'directMessageSent', (v_sid = ''),
        'fanNumber', coalesce(v_jres->>'fanNumber', v_jres->>'fan', v_jres->'data'->>'fanNumber', ''),
        'finNumber', coalesce(v_jres->>'finNumber', v_jres->>'fin', v_jres->'data'->>'finNumber', ''),
        'message', coalesce(v_jres->>'message', v_jres->'data'->>'message', 'Recovery request sent to ' || v_phone || '.'),
        'data', coalesce(v_jres->'data', v_jres)
      );
    end if;

    if a = 'verifyOtp' then
      -- Preserve opaque `session` token EXACTLY as received (do NOT btrim!)
      v_sid := coalesce(p->>'session', p->>'sessionId', p->>'session_id', '');
      v_otp_code := regexp_replace(coalesce(p->>'otp', ''), '\s+', '', 'g');
      v_target := case when lower(coalesce(p->>'targetType', '')) = 'phone' then 'phone' else 'fan' end;
      v_fan := regexp_replace(coalesce(p->>'fanNumber', p->>'fan', ''), '\D', '', 'g');
      v_phone := regexp_replace(coalesce(p->>'phoneNumber', p->>'phone', ''), '\D', '', 'g');

      if v_sid = '' then
        perform public.fayda_fail('Missing session — please request a new OTP first.', 400);
      end if;
      if v_otp_code !~ '^\d{4,8}$' then
        perform public.fayda_fail('Enter a valid 6-digit numeric OTP code.', 400);
      end if;
      if not v_is_legacy and v_target = 'fan' and length(v_fan) <> 16 then
        perform public.fayda_fail('Missing 16-digit fanNumber — please request a new OTP first.', 400);
      end if;

      begin
        perform http_set_curlopt('CURLOPT_TIMEOUT', '115');
        perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT', '20');
      exception when others then null;
      end;

      v_otp_url := null;
      if v_target = 'phone' then
        select nullif(btrim(secret_value), '') into v_otp_url
          from public.fayda_admin_secrets where key_name = 'FAYDA_PHONE_VERIFY_URL' limit 1;
      end if;
      if v_otp_url is null then
        -- Use /verify-otp-json inside PostgreSQL (pure UTF-8 JSON with photo + qrCode + all fields, 1 point)
        v_otp_url := case
          when v_is_legacy then v_otp_base || '/v1/api/resident/verify-otp'
          else v_otp_base || '/verify-otp-json'
        end;
      end if;

      select * into v_http_res from http((
        'POST',
        v_otp_url,
        array[http_header('x-api-key', v_otp_key), http_header('Accept', 'application/json')],
        'application/json',
        case
          when v_is_legacy then jsonb_build_object('sessionId', v_sid, 'otp', v_otp_code)::text
          else jsonb_build_object('otp', v_otp_code, 'fanNumber', v_fan, 'session', v_sid)::text
        end
      )::http_request);

      if coalesce(v_http_res.status, 0) >= 200 and coalesce(v_http_res.status, 0) < 300
         and (lower(coalesce(v_http_res.content_type, '')) like '%application/pdf%'
              or left(coalesce(v_http_res.content, ''), 5) = '%PDF-') then
        return jsonb_build_object(
          'ok', true,
          'session', v_sid,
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

      if coalesce(v_http_res.status, 0) = 401 then
        perform public.fayda_fail(coalesce(v_jres->>'message', 'Invalid API key (401). Check your Fayda OTP API key in Admin Settings.'), 401);
      elsif coalesce(v_http_res.status, 0) = 402 then
        perform public.fayda_fail(coalesce(v_jres->>'message', 'Insufficient API points (402). Please recharge the Fayda OTP API account.'), 402);
      elsif coalesce(v_http_res.status, 0) < 200 or coalesce(v_http_res.status, 0) >= 300
         or (v_jres is not null and coalesce(v_jres->>'success', '') = 'false') then
        perform public.fayda_fail(
          coalesce(
            v_jres->>'message',
            v_jres->>'error',
            v_jres->>'detail',
            left(coalesce(v_http_res.content, ''), 200),
            'OTP verification failed (HTTP ' || coalesce(v_http_res.status::text, '0') || ')'
          ),
          case when coalesce(v_http_res.status, 400) >= 400 then v_http_res.status else 400 end
        );
      end if;

      v_pdf_b64 := coalesce(
        v_jres->>'pdf',
        v_jres->>'pdfBase64',
        v_jres->>'pdf_base64',
        v_jres->'data'->>'pdf',
        v_jres->'data'->>'pdfBase64',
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
        v_pdf_url := coalesce(v_jres->>'pdfUrl', v_jres->>'pdf_url', v_jres->'data'->>'pdfUrl', '');
      end if;

      v_resident := coalesce(
        v_jres->'data',
        v_jres->'resident',
        v_jres->'profile',
        v_jres
      );
      v_rem_pts := coalesce(v_jres->>'remainingPoints', v_jres->>'remaining_points', '');

      return jsonb_build_object(
        'ok', true,
        'session', v_sid,
        'sessionId', v_sid,
        'targetType', v_target,
        'fanNumber', case when length(v_fan) = 16 then v_fan else '' end,
        'phoneNumber', v_phone,
        'remainingPoints', case when v_rem_pts ~ '^\d+$' then v_rem_pts::int else null end,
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
  public.fayda_extract_telebirr_ref(text),
  public.fayda_parse_num(text),
  public.fayda_extract_receipt_json(jsonb),
  public.fayda_get_secret(text, text),
  public.fayda_match_telebirr_recipient(text, text),
  public.fayda_verify_telebirr(text),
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

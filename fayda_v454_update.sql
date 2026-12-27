-- =============================================================================
-- FAYDA SOLUTION — v454 UPDATE (OTP Binary PDF Proxy Config + Telegram Bot Token)
-- Safe to re-run in Supabase SQL Editor. Preserves all users, balances & keys.
-- =============================================================================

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

grant execute on function public.fayda_api(jsonb) to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

notify pgrst, 'reload schema';

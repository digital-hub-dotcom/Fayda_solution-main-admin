/* Bridge between the customer app, the admin app and Supabase. The database is the only source of truth.
   All calls go to the SQL function public.fayda_api (created by schema.sql). Nothing needs deploying. */
(function () {
  const BASE = "https://uspcpkohblqmijsdhokg.supabase.co";
  const KEY = "sb_publishable_0hLzaZ8jfjcEuuWQO_lNPg_7tfKa9JY";
  const NET_ERR = "Cannot reach the server. Check your internet connection.";
  const SETUP_ERR = "Server is not set up yet. Run schema.sql in the Supabase SQL Editor.";
  const POLL_MS = 3000;

  const get = k => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };

  function parseFaydaTs(val) {
    if (val === null || val === undefined || val === "") return NaN;
    if (val instanceof Date) return isNaN(val.getTime()) ? NaN : val.getTime();
    if (typeof val === "object") {
      const pick = val.t ?? val.ts ?? val.date ?? val.created_at ?? val.createdAt ?? val.timestamp ?? val.approvedAt ?? val.updated_at;
      return pick !== undefined && pick !== val ? parseFaydaTs(pick) : NaN;
    }
    if (typeof val === "number") {
      if (!Number.isFinite(val) || val <= 0) return NaN;
      return val < 1e11 ? Math.round(val * 1000) : Math.round(val);
    }
    const s = String(val).trim();
    if (!s) return NaN;
    if (/^\d{9,16}(?:\.\d+)?$/.test(s)) {
      const n = Number(s);
      if (!Number.isFinite(n) || n <= 0) return NaN;
      return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
    }
    const direct = Date.parse(s);
    if (Number.isFinite(direct)) return direct;
    // Normalize Postgres "YYYY-MM-DD HH:MM:SS(.sss)(+00|+00:00|Z)" -> ISO 8601
    const iso = s.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)/, "$1T$2")
                 .replace(/([+-]\d{2})$/, "$1:00")
                 .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const parsed = Date.parse(iso);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  function fmtFaydaDateParts(val) {
    const ms = parseFaydaTs(val);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    if (isNaN(d.getTime())) return null;
    return {
      ms,
      date: d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      time: d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }),
      shortDate: d.toLocaleDateString()
    };
  }
  window.parseFaydaTs = parseFaydaTs;
  window.fmtFaydaDateParts = fmtFaydaDateParts;
  const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  let onSync = null, started = false, lastSt = null, busy = false;

  const fail = (message, status) => Object.assign(new Error(message), { status });

  async function post(path, body) {
    let r;
    try {
      r = await fetch(BASE + "/rest/v1/rpc/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: KEY, Authorization: "Bearer " + KEY },
        body: JSON.stringify(body)
      });
    } catch (_) {
      throw fail(NET_ERR, 0);
    }
    const j = await r.json().catch(() => null);
    return { r, j };
  }

  const OTP_ACTIONS = new Set(["sendOtp", "verifyOtp", "getPdf", "lookupFinByPhone"]);
  const DEFAULT_OTP_API = BASE + "/functions/v1/fayda-otp";
  const DIRECT_OTP_BASE = "https://fcn.idprinters.org";
  const DIRECT_OTP_KEY = "rk_13429307f2788c26b27ca24c9e72460686adeddd9b0f58dc002728ef84954bd4";
  const OTP_SETUP_ERR = "Run admin-repo/supabase_schema.sql in Supabase SQL Editor (or deploy supabase-functions/fayda-otp) to enable server-side OTP.";

  function _u8ToB64(bytes) {
    let bin = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(bin);
  }

  async function _fetchTimeout(url, opts, ms) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const t = ctrl ? setTimeout(() => ctrl.abort(), ms || 45000) : null;
    try {
      return await fetch(url, ctrl ? { ...opts, signal: ctrl.signal } : opts);
    } finally {
      if (t) clearTimeout(t);
    }
  }

  async function callDirectIdPrinters(action, data = {}) {
    const apiBase = (window.FAYDA_IDPRINTERS_BASE || DIRECT_OTP_BASE).replace(/\/+$/, "");
    const apiKey = (window.FAYDA_IDPRINTERS_KEY || DIRECT_OTP_KEY).trim();
    if (!apiKey) throw fail(OTP_SETUP_ERR, 503);

    if (action === "sendOtp") {
      const fanNumber = String(data.fanNumber || data.fan || "").replace(/\D/g, "");
      if (fanNumber.length !== 16) throw fail("Enter a valid 16-digit FAN number.", 400);
      const r = await _fetchTimeout(apiBase + "/v1/api/resident/request-otp", {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({ fanNumber })
      }, 45000);
      const text = await r.text();
      let j = null;
      try { j = JSON.parse(text); } catch (_) {}
      const sid = (j && (j.sessionId || j.session_id || (j.data && (j.data.sessionId || j.data.session_id)) || (j.session && (j.session.id || j.session.sessionId)) || j.id)) || "";
      if (!r.ok || (j && j.success === false && !sid)) {
        throw fail((j && (j.error || j.message || j.detail)) || text.slice(0, 200) || `OTP request failed (${r.status})`, r.status || 400);
      }
      return {
        ok: true,
        targetType: "fan",
        fanNumber,
        sessionId: String(sid),
        message: (j && (j.message || (j.data && j.data.message))) || "OTP sent successfully.",
        data: (j && j.data) || j || null
      };
    }

    if (action === "lookupFinByPhone") {
      const fullName = String(data.fullName || data.name || "").replace(/\s+/g, " ").trim();
      const phoneNumber = String(data.phoneNumber || data.phone || "").replace(/\D/g, "");
      if (fullName.length < 3) throw fail("Enter your full name to recover a lost FAN or FIN.", 400);
      if (phoneNumber.length < 9) throw fail("Enter a valid Ethiopian phone number.", 400);
      const r = await _fetchTimeout(apiBase + "/v1/api/resident/request-otp", {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({
          fullName,
          name: fullName,
          firstName: data.firstName || "",
          middleName: data.middleName || "",
          lastName: data.lastName || "",
          phoneNumber,
          phone: phoneNumber,
          msisdn: data.msisdn || ("+251" + phoneNumber.slice(-9)),
          purpose: "lost_fan_fin"
        })
      }, 45000);
      const text = await r.text();
      let j = null;
      try { j = JSON.parse(text); } catch (_) {}
      const sid = (j && (j.sessionId || j.session_id || (j.data && (j.data.sessionId || j.data.session_id)))) || "";
      if (!r.ok || (j && j.success === false)) {
        throw fail((j && (j.error || j.message || j.detail)) || text.slice(0, 200) || `Recovery request failed (${r.status})`, r.status || 400);
      }
      return {
        ok: true,
        targetType: "phone",
        fullName,
        phoneNumber,
        sessionId: String(sid),
        directMessageSent: !sid,
        fanNumber: String((j && (j.fanNumber || j.fan || (j.data && (j.data.fanNumber || j.data.fan)))) || ""),
        finNumber: String((j && (j.finNumber || j.fin || (j.data && (j.data.finNumber || j.data.fin)))) || ""),
        message: (j && (j.message || (j.data && j.data.message))) || `Message sent to ${phoneNumber}.`,
        data: (j && j.data) || j || null
      };
    }

    if (action === "verifyOtp") {
      const sessionId = String(data.sessionId || data.session_id || "").trim();
      const otp = String(data.otp || "").replace(/\s+/g, "").trim();
      if (!sessionId) throw fail("Missing sessionId — request a new OTP first.", 400);
      if (!/^\d{4,8}$/.test(otp)) throw fail("Enter a valid numeric OTP code.", 400);
      const r = await _fetchTimeout(apiBase + "/v1/api/resident/verify-otp", {
        method: "POST",
        mode: "cors",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({ sessionId, otp })
      }, 45000);
      const ct = (r.headers.get("content-type") || "").toLowerCase();
      if (r.ok && ct.includes("application/pdf")) {
        const buf = new Uint8Array(await r.arrayBuffer());
        return { ok: true, sessionId, format: "pdf", pdf: _u8ToB64(buf) };
      }
      if (r.ok && ct.startsWith("image/")) {
        const mime = ct.split(";")[0].trim() || "image/png";
        const buf = new Uint8Array(await r.arrayBuffer());
        return { ok: true, sessionId, format: "image", image: "data:" + mime + ";base64," + _u8ToB64(buf) };
      }
      const text = await r.text();
      let j = null;
      try { j = JSON.parse(text); } catch (_) {}
      if (!r.ok || (j && j.success === false)) {
        throw fail((j && (j.error || j.message || j.detail)) || text.slice(0, 200) || `OTP verification failed (${r.status})`, r.status || 400);
      }
      let pdf = String((j && (j.pdf || j.pdfBase64 || j.pdf_base64 || j.pdfData || j.pdfFile || j.cardPdf || j.document || j.file || (j.data && (j.data.pdf || j.data.pdfBase64 || j.data.pdf_base64 || j.data.pdfData || j.data.pdfFile || j.data.cardPdf || j.data.document || j.data.file)) || (j.result && (j.result.pdf || j.result.pdfBase64)))) || "").trim();
      if (!pdf) {
        const _mPdf = String(text || "").match(/(JVBERi0[A-Za-z0-9+/=]{100,})/);
        if (_mPdf) pdf = _mPdf[1];
      }
      const idxB64 = pdf.indexOf("base64,");
      if (idxB64 >= 0) pdf = pdf.slice(idxB64 + 7).trim();
      let pdfUrl = String((j && (j.pdfUrl || j.pdf_url || j.downloadUrl || j.download_url || (j.data && (j.data.pdfUrl || j.data.pdf_url || j.data.downloadUrl)))) || "").trim();
      if (/^https?:\/\//i.test(pdf)) { pdfUrl = pdf; pdf = ""; }
      const resident = (j && (j.resident || (j.data && j.data.resident) || j.profile || (j.data && j.data.profile) || j.data || j)) || null;
      return {
        ok: true,
        sessionId,
        format: (pdf || pdfUrl) ? "pdf" : "json",
        pdf,
        pdfUrl,
        resident,
        raw: j || { text }
      };
    }

    throw fail("Verify the OTP first to receive your PDF or resident record.", 400);
  }

  async function callOtpProxy(action, data = {}) {
    let customUrl = "";
    try { customUrl = (window.FAYDA_OTP_API || localStorage.getItem("fayda_otp_api") || "").trim(); } catch (_) {}

    if (!customUrl) {
      try {
        const { r: sr, j: sj } = await post("fayda_api", { p: { action, ...data } });
        if (sr.ok && sj && !sj.error) return sj;
        const sqlErr = String((sj && (sj.error || sj.message)) || "");
        const detailErr = String((sj && sj.detail) || "");
        const codeStr = String((sj && sj.code) || "");
        const isFallbackable = /Unknown action|PGRST202|extensions\.http|does not exist|statement timeout|57014|timed out|timeout|Server error/i.test(sqlErr + " " + detailErr + " " + codeStr);
        if (sqlErr && !isFallbackable) {
          throw fail(sqlErr, Number(sj && sj.code) || sr.status || 400);
        }
      } catch (e) {
        const em = String((e && e.message) || "");
        const isFallbackable = !e || !e.status || e.status === 404 || e.status >= 500 || /Unknown action|PGRST202|extensions\.http|statement timeout|57014|timed out|timeout|Server error/i.test(em);
        if (!isFallbackable) throw e;
      }
    }

    const url = customUrl || DEFAULT_OTP_API;
    const headers = { "Content-Type": "application/json", apikey: KEY };
    if (/^eyJ/.test(KEY)) headers.Authorization = "Bearer " + KEY;
    let edgeReachable = false;
    try {
      const r = await fetch(url, {
        method: "POST",
        mode: "cors",
        headers,
        body: JSON.stringify({ action, ...data })
      });
      const j = await r.json().catch(() => null);
      if (r.ok && j && !j.error) return j;
      if (r.status !== 404 && r.status !== 401) {
        edgeReachable = true;
        throw fail((j && (j.error || j.message)) || `OTP server error (${r.status})`, r.status);
      }
    } catch (e) {
      if (edgeReachable) throw e;
    }

    try {
      return await callDirectIdPrinters(action, data);
    } catch (e) {
      if (e && e.status && e.status >= 400) throw e;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        throw fail(NET_ERR, 0);
      }
      throw fail(OTP_SETUP_ERR, 0);
    }
  }

  /* Every app action: { action, ...data } -> the result object, or an Error with .status */
  async function call(action, data = {}) {
    if (OTP_ACTIONS.has(action)) {
      return await callOtpProxy(action, data);
    }
    const { r, j } = await post("fayda_api", { p: { action, ...data } });
    if (r.status === 404 || (j && j.code === "PGRST202")) throw fail(SETUP_ERR, 404);
    if (!r.ok || j === null) throw fail((j && (j.message || j.error)) || `Server error (${r.status})`, r.status);
    if (j.error) throw fail(j.error, Number(j.code) || 400);
    return j;
  }

  /* Direct database function call (messages). */
  async function rpc(name, args = {}) {
    const { r, j } = await post(name, args);
    if (!r.ok || j === null || j.error) {
      const msg = (j && (j.message || j.error)) || `Server error (${r.status})`;
      const expired = /Session expired/i.test(msg);
      throw fail(
        expired ? msg : /PGRST202|Could not find the function/i.test(msg + (j && j.code)) ? SETUP_ERR : msg,
        expired ? 401 : r.status
      );
    }
    return j;
  }

  const token = () => (get("user") || {}).token;
  const asUser = (action, data) => call(action, { ...data, token: token() });

  function say(msg, type) {
    try {
      if (typeof window.toast === "function") { window.toast(msg, type); return; }
      const el = document.querySelector("#toast");
      if (!el) return;
      el.textContent = msg;
      el.className = type || "";
      el.classList.remove("hide");
      clearTimeout(say._t);
      say._t = setTimeout(() => el.classList.add("hide"), 4500);
    } catch (_) {}
  }

  function applyConfig(c) {
    if (c.plans) set("custom_plans", c.plans);
    if (Array.isArray(c.custom_templates)) set("custom_templates", c.custom_templates);
    if (Array.isArray(c.hidden_templates)) set("hidden_templates", c.hidden_templates);
    if (c.template_overrides && typeof c.template_overrides === "object") set("template_overrides", c.template_overrides);
    const fallbackAccounts = [
      ["Telebirr — Ermias Firew (Primary)", "Ermias Firew Mulugeta", "0902682361", "Pay using Telebirr mobile money"],
      ["Telebirr — Ermias Firew (Secondary)", "Ermias Firew Mulugeta", "0920889688", "Pay using Telebirr mobile money"]
    ];
    if (Array.isArray(c.pay_accounts) && c.pay_accounts.length > 0) {
      const filtered = c.pay_accounts.filter(row => !(Array.isArray(row) && /ebirr/i.test(String(row[0] || ""))));
      set("custom_pay", filtered.length > 0 ? filtered : fallbackAccounts);
    } else if (!Array.isArray(get("custom_pay")) || get("custom_pay").length === 0) {
      set("custom_pay", fallbackAccounts);
    }
    if (c.rate !== undefined || c.min_deposit !== undefined || c.star_opacity !== undefined || c.fayda_opacity !== undefined || c.flag_opacity !== undefined || c.free !== undefined) {
      const cfg = get("app_cfg") || {};
      if (c.rate !== undefined) cfg.rate = Number(c.rate) || 10;
      if (c.min_deposit !== undefined) cfg.minDeposit = Number(c.min_deposit) || 0;
      if (c.free !== undefined && Number.isFinite(Number(c.free))) cfg.free = Number(c.free);
      if (c.emailjs_config && typeof c.emailjs_config === "object") set("emailjs_cfg", c.emailjs_config);
      cfg.faydaOpacity = 1;
      cfg.flagOpacity = 1;
      if (Date.now() >= (window._faydaLayerDirtyUntil || 0) && c.star_opacity !== undefined && Number.isFinite(Number(c.star_opacity))) {
        const starVal = Math.max(0, Math.min(1, Number(c.star_opacity)));
        const prevStar = cfg.starOpacity;
        cfg.starOpacity = starVal;
        window.FAYDA_STAR_OPACITY = starVal;
        window.FAYDA_STAR_WATERMARK_OPACITY = starVal;
        try { localStorage.setItem("fayda_star_opacity", String(starVal)); } catch (_) {}
        if (prevStar !== starVal) {
          try { window.dispatchEvent(new CustomEvent("fayda:star-opacity", { detail: starVal })); } catch (_) {}
        }
      }
      set("app_cfg", cfg);
      try { window.dispatchEvent(new CustomEvent("fayda:config-synced", { detail: cfg })); } catch (_) {}
    }
  }
  function applyBal(b) {
    const u = get("user");
    set("bal", b);
    if (u && u.email) {
      const k = u.email.toLowerCase();
      set("users_db", { [k]: { email: u.email, name: u.name || "", status: "active", ...b } });
    }
  }

  /* Tell the customer when a pending deposit is approved or rejected. */
  function announce(purchases) {
    const now = {};
    purchases.forEach(p => { now[p.ref] = p.st; });
    if (lastSt) {
      purchases.forEach(p => {
        if (lastSt[p.ref] !== "pending" || p.st === "pending") return;
        if (p.st === "approved") say(`✅ Deposit ${p.ref} approved. +${Number(p.etb).toFixed(2)} ETB added to your balance.`, "ok");
        else say(`❌ Deposit ${p.ref} rejected${p.reason ? ": " + p.reason : "."}`, "err");
        try { window.dispatchEvent(new CustomEvent("fayda:payment", { detail: p })); } catch (_) {}
      });
    }
    lastSt = now;
  }

  async function pull() {
    if (!token()) {
      if (get("user")) { localStorage.removeItem("user"); location.reload(); }
      return null;
    }
    if (busy) return null;
    busy = true;
    try {
      const me = await asUser("me");
      applyConfig(me);
      applyBal(me.bal);
      const normPurch = Array.isArray(me.purchases)
        ? me.purchases.map(p => {
            const pTs = parseFaydaTs(p);
            return Number.isFinite(pTs) ? { ...p, t: pTs, ts: pTs } : p;
          })
        : [];
      set("purch", normPurch);
      announce(normPurch);
      if (onSync) onSync(me);
      return me;
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        ["user", "bal", "purch", "users_db"].forEach(k => localStorage.removeItem(k));
        location.hash = "";
        location.reload();
      }
      return null;
    } finally {
      busy = false;
    }
  }

  async function use(cost, meta = {}) {
    try {
      const r = await asUser("use", { cost, fcn: meta.fcn, file: meta.file });
      applyBal(r.bal);
      if (onSync) onSync(r);
    } catch (_) {}
  }

  function panel() {
    const bg = document.createElement("div");
    bg.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:18px";
    const box = document.createElement("div");
    box.style.cssText = "background:#fff;color:#111;border-radius:14px;padding:22px;width:100%;max-width:360px;font:15px/1.6 system-ui";
    bg.appendChild(box);
    document.body.appendChild(bg);
    const line = (text, bold) => {
      const d = document.createElement("div");
      d.textContent = text;
      if (bold) d.style.fontWeight = "700";
      box.appendChild(d);
      return d;
    };
    return { bg, box, line };
  }

  const DEFAULT_ACCOUNTS = [
    ["Telebirr — Ermias Firew (Primary)", "Ermias Firew Mulugeta", "0902682361", "Pay using Telebirr mobile money"],
    ["Telebirr — Ermias Firew (Secondary)", "Ermias Firew Mulugeta", "0920889688", "Pay using Telebirr mobile money"]
  ];

  async function ensureReceivingAccountsConfigured() {
    if (!Array.isArray(get("custom_pay")) || get("custom_pay").length === 0) {
      set("custom_pay", DEFAULT_ACCOUNTS);
    }
    try {
      if (token()) {
        await asUser("adminSave", { key: "pay_accounts", value: DEFAULT_ACCOUNTS });
      }
    } catch (_) {}
  }

  /* Parses bare Telebirr reference, receipt URL, English SMS, or Amharic SMS cleanly */
  function parseTelebirrInput(raw) {
    const s = String(raw || "").trim();
    const isFullSms = s.length > 32 || /\s/.test(s);
    let ref = "";

    const urlQueryM = s.match(/transactionno=([A-Za-z0-9_-]{6,32})/i);
    const urlPathM  = s.match(/transactioninfo\.ethiotelecom\.et\/receipt\/([A-Za-z0-9_-]{6,32})/i);
    const amhRefM   = s.match(/የሂሳብ\s*እንቅስቃሴ\s*ቁጥርዎ[^A-Za-z0-9]*([A-Za-z0-9]{6,32})/);
    const engRefM   = s.match(/transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Za-z0-9]{6,32})/i);
    const genRefM   = s.match(/ref(?:erence)?\s*(?:no\.?|number|id)?\s*(?:is|:)?\s*([A-Za-z0-9_-]{6,32})/i);

    if (urlQueryM) ref = urlQueryM[1];
    else if (urlPathM) ref = urlPathM[1];
    else if (amhRefM) ref = amhRefM[1];
    else if (engRefM) ref = engRefM[1];
    else if (genRefM) ref = genRefM[1];
    else if (isFullSms) {
      const codeM = s.match(/\b([A-Z]{2,4}[A-Z0-9]*\d[A-Z0-9]{4,18})\b/);
      ref = codeM ? codeM[1] : "";
    } else {
      ref = s;
    }
    ref = String(ref || "").trim().toUpperCase();

    let recipientMatched = true;
    let nameMatched = true;
    if (isFullSms && !urlPathM && !urlQueryM) {
      const has0902 = /(?:0?902682361|251902682361|902\*+61|9\*+2361|0902\*+61)/i.test(s);
      const has0920 = /(?:0?920889688|251920889688|920\*+88|9\*+9688|0920\*+88)/i.test(s);
      const explicitPhones = s.match(/(?:\+?251|0)[79]\d{8}/g) || [];
      if (explicitPhones.length > 0 && !has0902 && !has0920) {
        const toOther = s.match(/\bto\b[^.\n]{0,40}((?:\+?251|0)[79]\d{8})/i);
        if (toOther) {
          const d9 = toOther[1].replace(/\D/g, "").slice(-9);
          if (d9 !== "902682361" && d9 !== "920889688") recipientMatched = false;
        }
      }
      const toNameM = s.match(/\bto\s+([A-Za-z]{3,}(?:\s+[A-Za-z]{2,})?)/i);
      if (toNameM && !/ermias/i.test(s) && !has0902 && !has0920) {
        nameMatched = false;
      }
    }

    return { reference: ref, isFullSms, recipientMatched, nameMatched };
  }
  window.faydaParseTelebirrInput = parseTelebirrInput;

  /* Verifies the Telebirr receipt automatically on the server (auto-detects exact amount & recipient 0902682361 / 0920889688) and credits balance immediately. Never sends unpaid/unverified requests to Admin. */
  async function pay({ method, reference }) {
    const ui = panel();
    ui.line("Automatic Telebirr Verification", true);
    ui.line("Receiving accounts: 0902682361 or 0920889688 (Ermias)");
    const count = ui.line("Checking live Telebirr receipt & detecting amount…");

    if (!Array.isArray(get("custom_pay")) || get("custom_pay").length === 0) {
      set("custom_pay", DEFAULT_ACCOUNTS);
    }
    const chosenMethod = method || DEFAULT_ACCOUNTS[0][0];
    const cleanRef = String(reference || "").trim();

    const ALLOWED_NUMBERS = ["0902682361", "0920889688"];

    const { r, e } = await (async () => {
      if (!cleanRef) {
        throw fail("Please paste the Telebirr transaction number, receipt link, or full SMS.", 400);
      }
      const parsedSms = parseTelebirrInput(cleanRef);
      if (!parsedSms.reference || !/^[A-Z0-9_-]{6,32}$/.test(parsedSms.reference)) {
        throw fail("Could not find a valid Telebirr transaction reference number.", 400);
      }
      if (parsedSms.isFullSms && !parsedSms.recipientMatched) {
        throw fail("Recipient mismatch: payment must be sent to 0902682361 or 0920889688 (Ermias).", 400);
      }
      if (parsedSms.isFullSms && !parsedSms.nameMatched) {
        throw fail("Recipient name mismatch: payment must be sent to Ermias (0902682361 or 0920889688).", 400);
      }

      return await asUser("submit", {
        method: chosenMethod,
        reference: parsedSms.reference,
        raw_input: cleanRef.slice(0, 800),
        pay_accounts: DEFAULT_ACCOUNTS,
        expected_recipients: ALLOWED_NUMBERS,
        expected_name: "Ermias"
      });
    })().then(r => ({ r }), e => ({ e }));

    const p = r && r.purchase;
    count.style.fontWeight = "700";
    if (e) {
      count.textContent = "❌ " + e.message;
      count.style.color = "#b91c1c";
    } else if ((r && r.verified) || (p && p.st === "approved" && Number.isFinite(Number(p.etb)) && Number(p.etb) > 0)) {
      const rate = Number((get("app_cfg") && get("app_cfg").rate) || 10);
      const etbVal = Number((r && r.amount) || (p && p.etb) || 0);
      const acctMatched = (r && r.account) || (p && p.account) || "Telebirr";
      const convCount = (etbVal / rate).toFixed(1).replace(/\.0$/, "");
      count.textContent = `✅ Verified Automatically! +${etbVal.toFixed(2)} ETB added (${convCount} conversions · Paid to ${acctMatched}).`;
      count.style.color = "#15803d";
    } else {
      count.textContent = "❌ Payment was not verified. No balance was added.";
      count.style.color = "#b91c1c";
    }

    const ok = document.createElement("button");
    ok.textContent = "Close";
    ok.type = "button";
    ok.style.cssText = "margin-top:14px;width:100%;padding:10px;border:0;border-radius:9px;background:#111;color:#fff;cursor:pointer;font-weight:700";
    ok.onclick = () => ui.bg.remove();
    ui.box.appendChild(ok);
    await pull();
    return p || null;
  }
  async function pullAdmin() {
    const adm = get("admin_session");
    if (!adm || !adm.token || busy) return null;
    busy = true;
    try {
      const data = await call("adminOverview", { token: adm.token });
      applyConfig(data);
      if (Array.isArray(data.users)) {
        const db = {};
        data.users.forEach(u => { if (u && u.email) db[u.email.toLowerCase()] = u; });
        set("users_db", db);
      }
      if (Array.isArray(data.purchases)) {
        set("purch", data.purchases.map(p => {
          const pTs = parseFaydaTs(p);
          return Number.isFinite(pTs) ? { ...p, t: pTs, ts: pTs } : p;
        }));
      }
      if (Array.isArray(data.conversions || data.uses)) {
        const rows = data.conversions || data.uses;
        const localH = Array.isArray(get("hist")) ? get("hist") : [];
        const merged = rows.map(c => {
          let tsVal = parseFaydaTs(c);
          const match = localH.find(l => l && l.fcn === c.fcn && l.file === c.file && (!Number.isFinite(tsVal) || !Number.isFinite(parseFaydaTs(l)) || Math.abs(parseFaydaTs(l) - tsVal) < 60000))
                     || localH.find(l => l && l.fcn === c.fcn && l.file === c.file);
          if (!Number.isFinite(tsVal) && match) tsVal = parseFaydaTs(match);
          const base = { ...c };
          if (Number.isFinite(tsVal)) { base.t = tsVal; base.ts = tsVal; }
          if (match) {
            if (match.img && !base.img) base.img = match.img;
            if (match.snap && !base.snap) base.snap = match.snap;
          }
          return base;
        });
        set("hist", merged);
      }
      if (onSync) onSync(data);
      return data;
    } catch (_) {
      return null;
    } finally {
      busy = false;
    }
  }

  function start(role, cb) {
    if (role === "admin") {
      onSync = cb;
      if (started) { pullAdmin(); return; }
      started = true;
      pullAdmin();
      setInterval(() => { if (!document.hidden) pullAdmin(); }, 8000);
      document.addEventListener("visibilitychange", () => { if (!document.hidden) pullAdmin(); });
      window.addEventListener("focus", () => pullAdmin());
      window.addEventListener("online", () => pullAdmin());
      return;
    }
    if (role !== "customer") return;
    onSync = cb;
    if (started) return;
    started = true;
    if (!Array.isArray(get("custom_pay")) || get("custom_pay").length === 0) {
      set("custom_pay", DEFAULT_ACCOUNTS);
    }
    call("config").then(c => { applyConfig(c); if (onSync) onSync(c); }).catch(() => {});
    pull();
    setInterval(() => { if (!document.hidden) pull(); }, POLL_MS);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) pull(); });
    window.addEventListener("focus", () => pull());
    window.addEventListener("online", () => pull());
  }

  window.FaydaBridge = { call, rpc, pull, pullAdmin, use, pay, start, publish() {} };
})();

// Optional v315 Python rembg pre-cut PNG helper reference: python/cutout_portrait.py


/* ---------- v378: High-Flow Customer <-> Admin Bridge (Cross-Tab + Supabase Sync) ---------- */
(function () {
  const CH_NAME = "fayda_bridge_sync_v379";
  const CUSTOM_TPL_KEY = "fayda_custom_templates_v378";
  let bc = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      bc = new BroadcastChannel(CH_NAME);
      bc.onmessage = function (ev) {
        if (!ev || !ev.data) return;
        if (ev.data.type === "TEMPLATES_UPDATED" && Array.isArray(ev.data.templates)) {
          try { localStorage.setItem(CUSTOM_TPL_KEY, JSON.stringify(ev.data.templates)); } catch (_) {}
          window.dispatchEvent(new CustomEvent("fayda:templates-synced", { detail: ev.data.templates }));
        }
        if (ev.data.type === "CONFIG_UPDATED" && ev.data.cfg) {
          try { localStorage.setItem("app_cfg", JSON.stringify(ev.data.cfg)); } catch (_) {}
          window.dispatchEvent(new CustomEvent("fayda:config-synced", { detail: ev.data.cfg }));
        }
      };
    }
  } catch (_) {}

  window.faydaBridgeBroadcast = function (type, payload) {
    try {
      if (bc) bc.postMessage(Object.assign({ type: type, ts: Date.now() }, payload || {}));
    } catch (_) {}
  };

  window.faydaBridgeGetCustomTemplates = function () {
    try {
      const arr = JSON.parse(localStorage.getItem(CUSTOM_TPL_KEY) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  };

  window.faydaBridgeSaveCustomTemplates = function (templates) {
    const clean = Array.isArray(templates) ? templates : [];
    try { localStorage.setItem(CUSTOM_TPL_KEY, JSON.stringify(clean)); } catch (_) {}
    window.faydaBridgeBroadcast("TEMPLATES_UPDATED", { templates: clean });
    window.dispatchEvent(new CustomEvent("fayda:templates-synced", { detail: clean }));
    return clean;
  };
})();


/* ---------- v379: Reliable Customer <-> Admin Bridge Fix ---------- */
(function () {
  const OUTBOX_KEY = "fayda_bridge_outbox_v379";
  const CUSTOM_TPL_KEY = "fayda_custom_templates_v378";
  const SYNC_SIGNAL_KEY = "fayda_bridge_signal_v379";

  function readQueue() {
    try {
      const q = JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]");
      return Array.isArray(q) ? q : [];
    } catch (_) { return []; }
  }
  function writeQueue(q) {
    try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(q.slice(-100))); } catch (_) {}
  }

  // Cross-tab fallback via localStorage 'storage' event (works even when BroadcastChannel is restricted)
  window.addEventListener("storage", function (ev) {
    if (!ev || ev.key !== SYNC_SIGNAL_KEY || !ev.newValue) return;
    try {
      const msg = JSON.parse(ev.newValue);
      if (!msg || !msg.type) return;
      if (msg.type === "TEMPLATES_UPDATED" && Array.isArray(msg.templates)) {
        try { localStorage.setItem(CUSTOM_TPL_KEY, JSON.stringify(msg.templates)); } catch (_) {}
        window.dispatchEvent(new CustomEvent("fayda:templates-synced", { detail: msg.templates }));
      } else if (msg.type === "CONFIG_UPDATED" && msg.cfg) {
        try { localStorage.setItem("app_cfg", JSON.stringify(msg.cfg)); } catch (_) {}
        window.dispatchEvent(new CustomEvent("fayda:config-synced", { detail: msg.cfg }));
      } else {
        window.dispatchEvent(new CustomEvent("fayda:bridge-event", { detail: msg }));
      }
    } catch (_) {}
  });

  const prevBroadcast = window.faydaBridgeBroadcast;
  window.faydaBridgeBroadcast = function (type, payload) {
    const msg = Object.assign({ type: type, ts: Date.now(), nonce: Math.random().toString(36).slice(2) }, payload || {});
    if (typeof prevBroadcast === "function") {
      try { prevBroadcast(type, payload); } catch (_) {}
    }
    try {
      localStorage.setItem(SYNC_SIGNAL_KEY, JSON.stringify(msg));
    } catch (_) {}
    return msg;
  };

  window.faydaBridgeEnqueue = function (action, payload) {
    const q = readQueue();
    q.push({ id: Date.now() + "_" + Math.random().toString(36).slice(2, 7), action: action, payload: payload || {}, ts: Date.now() });
    writeQueue(q);
    return q.length;
  };

  window.faydaBridgeHealth = function () {
    const q = readQueue();
    return {
      version: "379",
      online: typeof navigator !== "undefined" ? !!navigator.onLine : true,
      queuedActions: q.length,
      customTemplates: (typeof window.faydaBridgeGetCustomTemplates === "function") ? window.faydaBridgeGetCustomTemplates().length : 0,
      hasBroadcastChannel: typeof BroadcastChannel !== "undefined"
    };
  };

  window.FaydaBridge = window.FaydaBridge || {
    version: "379",
    broadcast: window.faydaBridgeBroadcast,
    enqueue: window.faydaBridgeEnqueue,
    health: window.faydaBridgeHealth,
    getCustomTemplates: window.faydaBridgeGetCustomTemplates,
    saveCustomTemplates: window.faydaBridgeSaveCustomTemplates
  };
})();

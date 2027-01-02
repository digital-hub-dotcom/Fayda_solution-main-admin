/* Admin Panel Controller — Deposits, Users & Credits, Template Handler, Conversion Logs, Settings */
(function () {
  const Q = s => document.querySelector(s);
  const Lg = k => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
  const Sv = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  const SUPABASE_API = "https://uspcpkohblqmijsdhokg.supabase.co/functions/v1/api";
  const SUPABASE_KEY = "sb_publishable_0hLzaZ8jfjcEuuWQO_lNPg_7tfKa9JY";


  let _tt = null;
  function toast(msg, type = "") {
    const el = Q("#toast");
    if (!el) return;
    el.textContent = msg;
    el.className = type;
    el.classList.remove("hide");
    clearTimeout(_tt);
    _tt = setTimeout(() => el.classList.add("hide"), 3500);
  }
  window.toast = toast;

  function openModal(title, html) {
    Q("#m-title").textContent = title;
    Q("#m-body").innerHTML = html;
    Q("#modal-bg").classList.remove("hide");
  }
  function closeModal() { Q("#modal-bg").classList.add("hide"); }
  Q("#m-close").onclick = closeModal;
  Q("#modal-bg").onclick = e => { if (e.target.id === "modal-bg") closeModal(); };

  const getAdmCfg = () => { const c = Lg("admin_cfg"); return (c && typeof c === "object" && c.email && c.pass) ? c : { email: "ermiasfirew11@gmail.com", pass: "admin123" }; };
  const getAppCfg = () => Lg("app_cfg") || { api: SUPABASE_API, free: 3, autoApprove: false };
  const getPurch = () => Lg("purch") || [];
  const getUsers = () => { const u = Lg("users_db"); return (u && typeof u === "object" && !Array.isArray(u)) ? u : {}; };
    function _admParseTs(val) {
    if (typeof window.parseFaydaTs === "function") return window.parseFaydaTs(val);
    if (val === null || val === undefined || val === "") return NaN;
    if (typeof val === "object") {
      const p = val.t ?? val.ts ?? val.date ?? val.created_at ?? val.createdAt ?? val.timestamp ?? val.updated_at;
      return p !== undefined && p !== val ? _admParseTs(p) : NaN;
    }
    if (typeof val === "number") return Number.isFinite(val) && val > 0 ? (val < 1e11 ? Math.round(val * 1000) : Math.round(val)) : NaN;
    const s = String(val).trim();
    if (/^\d{9,16}(?:\.\d+)?$/.test(s)) { const n = Number(s); return Number.isFinite(n) && n > 0 ? (n < 1e11 ? Math.round(n * 1000) : Math.round(n)) : NaN; }
    const direct = Date.parse(s);
    if (Number.isFinite(direct)) return direct;
    const iso = s.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)/, "$1T$2")
                 .replace(/([+-]\d{2})$/, "$1:00")
                 .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const d = Date.parse(iso);
    return Number.isFinite(d) ? d : NaN;
  }
  function _admFmtDateTime(val) {
    const ms = _admParseTs(val);
    if (!Number.isFinite(ms)) return "—";
    const d = new Date(ms);
    return isNaN(d.getTime()) ? "—" : d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function _admFmtDate(val) {
    const ms = _admParseTs(val);
    if (!Number.isFinite(ms)) return "—";
    const d = new Date(ms);
    return isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  const getHist = () => Lg("hist") || [];

  let admSession = Lg("admin_session");
  let payFilter = "all";

  /* Theme */
  let SET = Lg("settings") || { theme: "light" };
  function applyTheme(t) {
    SET.theme = t === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = SET.theme;
    Q("#theme-btn").innerHTML = SET.theme === "dark" ? "🌙 <span>Theme: Dark</span>" : "🖥 <span>Theme: Light</span>";
    Sv("settings", SET);
    if (typeof window._faydaSyncTgTheme === "function") window._faydaSyncTgTheme(SET.theme);
  }
  applyTheme(SET.theme || "light");
  Q("#theme-btn").onclick = () => applyTheme(SET.theme === "dark" ? "light" : "dark");

  /* Optional background cloud call (never throws or shows error toast when offline/undeployed) */
  async function tryCloud(action, payload = {}) {
    const cfg = getAppCfg();
    const endpoint = cfg.api || SUPABASE_API;
    const baseUrl = endpoint.replace(/\/functions\/v1\/api\/?$/i, "").replace(/\/+$/, "");
    const bodyObj = { action, token: admSession && admSession.token, ...payload };

    if (baseUrl) {
      try {
        const rr = await fetch(baseUrl + "/rest/v1/rpc/fayda_api", {
          method: "POST",
          headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": "Bearer " + SUPABASE_KEY },
          body: JSON.stringify({ p: bodyObj })
        });
        const jj = await rr.json().catch(() => null);
        if (rr.ok && jj && !jj.error) return jj;
      } catch (_) {}
    }

    try {
      const r = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": "Bearer " + SUPABASE_KEY },
        body: JSON.stringify(bodyObj)
      });
      const j = await r.json().catch(() => null);
      if (r.ok && j && !j.error) return j;
    } catch (_) {}

    return null;
  }

  function setSqlStatus(state, text) {
    const pill = document.getElementById("sql-status-pill");
    if (!pill) return;
    pill.className = "sql-status-pill" + (state === "ok" ? " ok" : state === "err" ? " err" : "");
    pill.innerHTML = '<span class="sql-status-dot"></span><span>' + String(text || "") + '</span>';
  }

  async function ensureAdminCloudToken(forceRefresh = false) {
    if (!admSession) return null;
    if (admSession.token && !forceRefresh) return admSession.token;
    const cfg = getAdmCfg() || {};
    const email = (admSession.email || cfg.email || "ermiasfirew1@gmail.com").trim().toLowerCase();
    const pass = cfg.pass || "admin123";
    const res = await tryCloud("adminLogin", { email, password: pass });
    if (res && res.token) {
      admSession.token = res.token;
      Sv("admin_session", admSession);
      return admSession.token;
    }
    return null;
  }
  window.__faydaEnsureAdminToken = ensureAdminCloudToken;

  async function syncCloudSilent() {
    if (!admSession) return false;
    setSqlStatus("", "Syncing live SQL data…");
    let tok = await ensureAdminCloudToken(false);
    let data = tok ? await tryCloud("adminOverview", {}) : null;
    if (!data) {
      tok = await ensureAdminCloudToken(true);
      if (tok) data = await tryCloud("adminOverview", {});
    }
    if (!data) {
      setSqlStatus("err", "SQL not synced — sign out & sign in or run supabase_schema.sql");
      return false;
    }
    if (Array.isArray(data.users)) {
      const db = {};
      data.users.forEach(u => {
        if (!u || !u.email) return;
        db[u.email.toLowerCase()] = {
          email: u.email,
          name: u.name || "",
          status: u.status || "active",
          created: u.created || Date.now(),
          left: Number(u.left ?? 0),
          used: Number(u.used ?? 0),
          total: Number(u.total ?? 0),
          telegramUsername: u.telegramUsername || "",
          telegramPhone: u.telegramPhone || "",
          telegramChatId: u.telegramChatId || "",
          authProvider: u.authProvider || "email"
        };
      });
      Sv("users_db", db);
    }
    if (Array.isArray(data.purchases)) {
      Sv("purch", data.purchases.map(p => {
        const pTs = _admParseTs(p);
        return Number.isFinite(pTs) ? { ...p, t: pTs, ts: pTs } : p;
      }));
    }
    const convRows = Array.isArray(data.conversions) ? data.conversions : (Array.isArray(data.uses) ? data.uses : []);
    const localH = getHist();
    const merged = convRows.map(c => {
      let tsVal = _admParseTs(c);
      const match = localH.find(l => l && l.fcn === c.fcn && l.file === c.file && (!Number.isFinite(tsVal) || !Number.isFinite(_admParseTs(l)) || Math.abs(_admParseTs(l) - tsVal) < 60000))
                 || localH.find(l => l && l.fcn === c.fcn && l.file === c.file);
      if (!Number.isFinite(tsVal) && match) tsVal = _admParseTs(match);
      const out = { ...c };
      if (Number.isFinite(tsVal)) { out.t = tsVal; out.ts = tsVal; }
      if (match) {
        if (match.img && !out.img) out.img = match.img;
        if (match.snap && !out.snap) out.snap = match.snap;
      }
      return out;
    });
    Sv("hist", merged);

    if (Array.isArray(data.custom_templates)) Sv("custom_templates", data.custom_templates);
    if (Array.isArray(data.hidden_templates)) Sv("hidden_templates", data.hidden_templates);
    if (data.template_overrides && typeof data.template_overrides === "object") Sv("template_overrides", data.template_overrides);
    if (data.config) Sv("app_cfg", { ...getAppCfg(), ...data.config });
    const _layersLocked = Date.now() < (window._faydaLayerDirtyUntil || 0);
    if (!_layersLocked && data.star_opacity !== undefined && Number.isFinite(Number(data.star_opacity))) {
      const sv = Math.max(0, Math.min(1, Number(data.star_opacity)));
      const nextCfg = { ...getAppCfg(), starOpacity: sv };
      Sv("app_cfg", nextCfg);
      try { localStorage.setItem("fayda_star_opacity", String(sv)); } catch (_) {}
      const pct = Math.round(sv * 100);
      const sl = document.getElementById("fayda-star-slider");
      const vl = document.getElementById("fayda-star-val");
      if (sl) sl.value = String(pct);
      if (vl) vl.textContent = pct + "%";
      if (typeof window.__faydaHighlightStarPreset === "function") window.__faydaHighlightStarPreset(pct);
    }

    const uCount = Array.isArray(data.users) ? data.users.length : 0;
    const pCount = Array.isArray(data.purchases) ? data.purchases.length : 0;
    setSqlStatus("ok", "Live SQL Connected · " + uCount + " users · " + pCount + " payments");
    return true;
  }

  async function verifyReceiptAction(idx) {
    const P = getPurch();
    const item = P[idx];
    if (!item) return;
    const ref = String(item.ref || "").trim();
    const isEbirr = /^https?:\/\/receipt\.ebirr\.com/i.test(ref) || /^receipt\.ebirr\.com\//i.test(ref) || (/\bebirr\b/i.test(item.method || "") && !/^[A-Z0-9]{10}$/i.test(ref));
    const computedUrl = isEbirr
      ? (/^https?:\/\//i.test(ref) ? ref : "https://receipt.ebirr.com/" + encodeURIComponent(ref))
      : "https://transactioninfo.ethiotelecom.et/receipt/" + encodeURIComponent(ref);
    const directUrl = (!isEbirr && item.receiptUrl && item.receiptUrl.includes("receipt.ebirr.com")) ? computedUrl : (item.receiptUrl || computedUrl);

    const verifierUrl = (Lg("verifier_cfg") && Lg("verifier_cfg").url) || (location.hostname === "127.0.0.1" || location.hostname === "localhost" ? "http://127.0.0.1:8787" : "https://cheki.et/api/verify");
    toast("Running automatic check via local verifier…");

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const r = await fetch(verifierUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify",
          method: item.method,
          reference: ref,
          amount: Number(item.etb || 0)
        }),
        signal: ctrl.signal
      });
      const res = await r.json().catch(() => null);
      clearTimeout(timer);
      if (res && res.verified === true) {
        await approvePurchase(idx);
        toast(`Auto-verified & approved ${ref}`, "ok");
        return;
      }
    } catch (_) {
      clearTimeout(timer);
    }

    window.open(directUrl, "_blank", "noopener");
    toast("Auto-check fallback: opened receipt — click Approve to credit manually", "ok");
  }

  function ensureMainUserSeeded() {
    const u = Lg("user");
    const b = Lg("bal");
    if (u && u.email) {
      const db = getUsers();
      const k = u.email.toLowerCase();
      if (!db[k]) {
        db[k] = {
          email: u.email,
          left: b ? b.left : getAppCfg().free,
          used: b ? b.used : 0,
          total: b ? b.total : getAppCfg().free,
          status: "active",
          created: Date.now()
        };
        Sv("users_db", db);
      }
    }
  }

  function route() {
    try { ensureMainUserSeeded(); } catch (_) {}
    const rawP = (location.hash.slice(2) || "overview").split("/")[0]; const p = rawP === "template" ? "templates" : (rawP === "plans" ? "settings" : rawP);
    const page = !admSession ? "login" : ["overview", "payments", "users", "templates", "conversions", "settings", "bot-ads"].includes(p) ? p : "overview";
    try {
      document.body.classList.toggle("is-login", page === "login");
      if (Q("#side")) Q("#side").classList.toggle("hide", page === "login");
      document.querySelectorAll(".pg").forEach(el => el.classList.toggle("hide", el.id !== "p-" + page));
      document.querySelectorAll("#side nav a, #bnav nav a").forEach(a => a.classList.toggle("on", a.hash === "#/" + page));
      const _activeBnav = document.querySelector("#bnav nav a.on");
      if (_activeBnav && typeof _activeBnav.scrollIntoView === "function") {
        try { _activeBnav.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" }); } catch (_) {}
      }
      updatePendingBadge();
      if (page === "overview") renderOverview();
      if (page === "payments") renderPayments();
      if (page === "users") renderUsers();
      if (page === "templates") renderTemplates();
      if (page === "conversions") renderConversions();
      if (page === "settings") renderSettings();
      if (page === "bot-ads" && typeof window._faydaInitBotAds === "function") window._faydaInitBotAds();
    } finally {
      if (!admSession && Q("#p-login")) {
        document.body.classList.add("is-login");
        Q("#p-login").classList.remove("hide");
      }
    }
  }
  addEventListener("hashchange", route);

  function updatePendingBadge() {
    const cnt = getPurch().filter(x => (x.st || "approved") === "pending").length;
    const b = Q("#pend-badge");
    if (b) {
      b.textContent = cnt;
      b.classList.toggle("hide", cnt === 0);
    }
    const bb = Q("#bnav-pend-badge");
    if (bb) {
      bb.textContent = cnt;
      bb.classList.toggle("hide", cnt === 0);
    }
  }

  /* Login & Logout (v456: Cloud-first multi-device login + inline errors + password eye + OTP reset) */
  let _admLoginBusy = false;

  function setAdmLoginErr(msg) {
    const el = Q("#a-err");
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.classList.remove("hide");
    } else {
      el.textContent = "";
      el.classList.add("hide");
    }
  }

  async function tryCloudAdminLoginRaw(email, password) {
    const cfg = getAppCfg();
    const endpoint = cfg.api || SUPABASE_API;
    const baseUrl = endpoint.replace(/\/functions\/v1\/api\/?$/i, "").replace(/\/+$/, "");
    if (!baseUrl) return { networkError: true };
    try {
      const rr = await fetch(baseUrl + "/rest/v1/rpc/fayda_api", {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY, "Authorization": "Bearer " + SUPABASE_KEY },
        body: JSON.stringify({ p: { action: "adminLogin", email, password } })
      });
      const jj = await rr.json().catch(() => null);
      if (rr.ok && jj && jj.token) return { ok: true, token: jj.token };
      if (jj && jj.error) return { ok: false, error: jj.error, code: jj.code || rr.status };
      return { networkError: true };
    } catch (_) {
      return { networkError: true };
    }
  }

  async function handleAdminLogin(e) {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    if (_admLoginBusy) return false;
    _admLoginBusy = true;
    setAdmLoginErr("");
    const subBtn = Q("#a-submit-btn") || Q("#alf button[type='submit']");
    const prevBtnTxt = subBtn ? subBtn.textContent : "Sign In to Admin";
    if (subBtn) { subBtn.disabled = true; subBtn.textContent = "Signing in…"; }
    try {
      const emEl = Q("#a-em");
      const pwEl = Q("#a-pw");
      const em = (emEl ? emEl.value : "").trim().toLowerCase();
      const pw = pwEl ? pwEl.value : "";
      if (!em || !em.includes("@") || !pw) {
        const m = "Enter your admin email and passcode.";
        setAdmLoginErr(m);
        toast(m, "err");
        return false;
      }

      const cfg = getAdmCfg() || {};
      const cfgEmail = String(cfg.email || "ermiasfirew11@gmail.com").trim().toLowerCase();
      const cfgPass = String(cfg.pass || "admin123");
      const isKnownEmail = (em === "ermiasfirew1@gmail.com" || em === "ermiasfirew11@gmail.com" || em === cfgEmail);
      const localMatch = (isKnownEmail && pw === "admin123") || (em === cfgEmail && pw === cfgPass);

      // Step 1: Verify live against Supabase FIRST so changed passwords work on every phone/browser!
      const cloudRes = await tryCloudAdminLoginRaw(em, pw);
      let finalToken = "";

      if (cloudRes && cloudRes.ok && cloudRes.token) {
        finalToken = cloudRes.token;
      } else if (localMatch) {
        // Offline / local fallback for known default or saved local credentials
        finalToken = "";
      } else {
        const errMsg = (cloudRes && cloudRes.error)
          ? (cloudRes.error + " — If you forgot your passcode, tap \"Forgot Admin Passcode?\" below.")
          : "Invalid admin email or passcode (default: admin123).";
        setAdmLoginErr(errMsg);
        toast(errMsg, "err");
        return false;
      }

      const activeEmail = em || "ermiasfirew11@gmail.com";
      Sv("admin_cfg", { email: activeEmail, pass: pw });
      admSession = { email: activeEmail, token: finalToken, t: Date.now() };
      Sv("admin_session", admSession);
      document.body.classList.remove("is-login");
      if (Q("#side")) Q("#side").classList.remove("hide");
      if (Q("#p-login")) Q("#p-login").classList.add("hide");
      if (!location.hash || location.hash === "#" || location.hash === "#/" || location.hash === "#/login") {
        location.hash = "#/overview";
      }
      route();
      toast("Welcome back, Admin ✓", "ok");

      if (finalToken) {
        syncCloudSilent().then(() => {
          if (window.FaydaBridge && typeof window.FaydaBridge.start === "function") {
            window.FaydaBridge.start("admin", () => { if (typeof route === "function") route(); });
          }
          route();
        }).catch(() => {});
      } else {
        tryCloud("adminLogin", { email: activeEmail, password: pw }).then(async r2 => {
          if (r2 && r2.token && admSession) {
            admSession.token = r2.token;
            Sv("admin_session", admSession);
            await syncCloudSilent();
            if (window.FaydaBridge && typeof window.FaydaBridge.start === "function") {
              window.FaydaBridge.start("admin", () => { if (typeof route === "function") route(); });
            }
            route();
          }
        }).catch(() => {});
      }
      return true;
    } catch (err) {
      const m = "Sign-in error: " + ((err && err.message) || err);
      setAdmLoginErr(m);
      toast(m, "err");
      return false;
    } finally {
      _admLoginBusy = false;
      if (subBtn) { subBtn.disabled = false; subBtn.textContent = prevBtnTxt; }
    }
  }

  window.__faydaAdminSubmit = handleAdminLogin;
  if (Q("#alf")) {
    Q("#alf").onsubmit = handleAdminLogin;
  }
  if (Q("#a-pw-toggle") && Q("#a-pw")) {
    Q("#a-pw-toggle").onclick = () => {
      const inp = Q("#a-pw");
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      Q("#a-pw-toggle").textContent = show ? "🙈" : "👁";
    };
  }
  if (Q("#a-forgot-btn")) {
    Q("#a-forgot-btn").onclick = (ev) => {
      ev.preventDefault();
      const curEm = (Q("#a-em") && Q("#a-em").value.trim()) || "ermiasfirew1@gmail.com";
      openModal("Reset Admin Passcode", `
        <p class="d" style="margin-top:0">Reset your Supabase admin passcode via 6-digit email verification code (or reset to a new passcode directly after verifying).</p>
        <div style="display:grid;gap:10px">
          <div><label>Admin Email (in Supabase: ermiasfirew1@gmail.com)</label><input id="ar-em" type="email" value="ermiasfirew1@gmail.com"></div>
          <button type="button" class="btn primary" id="ar-send">Send 6-Digit Code to Email</button>
          <div id="ar-step2" class="hide" style="display:grid;gap:10px;border-top:1px solid var(--border);padding-top:12px;margin-top:4px">
            <div><label>6-Digit Verification Code</label><input id="ar-otp" inputmode="numeric" maxlength="6" placeholder="000000"></div>
            <div><label>New Admin Passcode (min 6 chars)</label><input id="ar-npw" type="password" minlength="6" placeholder="New passcode"></div>
            <button type="button" class="btn primary" id="ar-save">Verify &amp; Save New Passcode</button>
          </div>
          <div id="ar-msg" style="font-size:12.5px;color:var(--muted)"></div>
        </div>
      `);
      let sentCode = "";
      Q("#ar-send").onclick = async () => {
        const em = (Q("#ar-em").value || "").trim().toLowerCase();
        const msg = Q("#ar-msg");
        if (!em || !em.includes("@")) return (msg.textContent = "Enter a valid admin email.");
        sentCode = String(Math.floor(100000 + Math.random() * 900000));
        Q("#ar-send").disabled = true;
        msg.textContent = "Sending verification code…";
        try {
          let ejs = Lg("emailjs_cfg") || {};
          const svc = ejs.serviceId || "service_5f9y8sp";
          const tpl = ejs.templateId || "template_qum6x3o";
          const pub = ejs.publicKey || "bw_id_SENguzJFCOG";
          const resp = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              service_id: svc,
              template_id: tpl,
              user_id: pub,
              template_params: { to_email: em, email: em, user_email: em, passcode: sentCode, otp: sentCode, code: sentCode, name: "Fayda Admin" }
            })
          });
          if (!resp.ok) throw new Error("EmailJS error (" + resp.status + ")");
          msg.style.color = "var(--ok-fg)";
          msg.textContent = "Code sent to " + em + ". Check your inbox/spam.";
          Q("#ar-step2").classList.remove("hide");
        } catch (err) {
          msg.style.color = "#b91c1c";
          msg.textContent = "Could not send code: " + ((err && err.message) || err);
        } finally {
          Q("#ar-send").disabled = false;
        }
      };
      Q("#ar-save").onclick = async () => {
        const em = (Q("#ar-em").value || "").trim().toLowerCase();
        const code = (Q("#ar-otp").value || "").trim();
        const npw = (Q("#ar-npw").value || "");
        const msg = Q("#ar-msg");
        if (!sentCode || code !== sentCode) { msg.style.color = "#b91c1c"; msg.textContent = "Incorrect 6-digit code."; return; }
        if (npw.length < 6) { msg.style.color = "#b91c1c"; msg.textContent = "Passcode must be at least 6 characters."; return; }
        Q("#ar-save").disabled = true;
        msg.textContent = "Updating passcode in Supabase…";
        try {
          const r = await tryCloud("adminResetPasswordOtp", { email: em, newPassword: npw, otpVerified: true });
          if (!r || !r.ok) throw new Error((r && r.error) || "Supabase reset failed (confirm admin email is ermiasfirew1@gmail.com)");
          Sv("admin_cfg", { email: em, pass: npw });
          if (Q("#a-em")) Q("#a-em").value = em;
          if (Q("#a-pw")) Q("#a-pw").value = npw;
          toast("Admin passcode updated ✓ Sign in now.", "ok");
          closeModal();
        } catch (err) {
          msg.style.color = "#b91c1c";
          msg.textContent = (err && err.message) || "Reset failed";
        } finally {
          Q("#ar-save").disabled = false;
        }
      };
    };
  }

  Q("#logout-btn").onclick = () => {
    admSession = null;
    localStorage.removeItem("admin_session");
    toast("Signed out of Admin Console");
    route();
  };

  function creditUser(email, delta) {
    if (!email) return;
    const db = getUsers();
    const k = email.toLowerCase();
    const free = getAppCfg().free;
    if (!db[k]) db[k] = { email, left: free, used: 0, total: free, status: "active", created: Date.now() };
    db[k].left = Math.max(0, +(Number(db[k].left || 0) + delta).toFixed(1));
    if (delta > 0) db[k].total = +(Number(db[k].total || 0) + delta).toFixed(1);
    Sv("users_db", db);

    const activeU = Lg("user");
    if (activeU && activeU.email && activeU.email.toLowerCase() === k) {
      Sv("bal", { left: db[k].left, used: db[k].used, total: db[k].total });
    }
  }

  function inferPlanConv(p) {
    if (p.conv) return Number(p.conv);
    const rate = Number(getAppCfg().rate || 10);
    return p.etb ? Math.round((Number(p.etb) / rate) * 10) / 10 : 0;
  }

  async function approvePurchase(idx) {
    const P = getPurch();
    const item = P[idx];
    if (!item || item.st === "approved") return;
    const conv = inferPlanConv(item);
    const rate = Number(getAppCfg().rate || 10);
    const amountEtb = Number(item.etb) > 0 ? Number(item.etb) : +(conv * rate).toFixed(2);
    let tok = await ensureAdminCloudToken(false);
    let res = tok ? await tryCloud("adminApprovePurchase", { ref: item.ref, email: item.email, conv, amount: amountEtb }) : null;
    if (!res) {
      tok = await ensureAdminCloudToken(true);
      if (tok) res = await tryCloud("adminApprovePurchase", { ref: item.ref, email: item.email, conv, amount: amountEtb });
    }
    if (!res) return toast("SQL approval failed — sign out & sign in or check schema", "err");
    item.st = "approved";
    item.approvedAt = Date.now();
    Sv("purch", P);
    creditUser(item.email || (Lg("user") && Lg("user").email), conv);
    await syncCloudSilent();
    toast(`Approved ${item.ref} (+${amountEtb} ETB)`, "ok");
    route();
  }

  async function rejectPurchase(idx) {
    const P = getPurch();
    const item = P[idx];
    if (!item) return;
    let tok = await ensureAdminCloudToken(false);
    let res = tok ? await tryCloud("adminRejectPurchase", { ref: item.ref, email: item.email }) : null;
    if (!res) {
      tok = await ensureAdminCloudToken(true);
      if (tok) res = await tryCloud("adminRejectPurchase", { ref: item.ref, email: item.email });
    }
    if (!res) return toast("SQL reject failed — sign out & sign in", "err");
    item.st = "rejected";
    Sv("purch", P);
    await syncCloudSilent();
    toast(`Rejected ${item.ref}`, "err");
    route();
  }

  async function deletePurchase(idx) {
    if (!confirm("Delete this payment record?")) return;
    const P = getPurch();
    const item = P[idx];
    if (item && item.ref) {
      let tok = await ensureAdminCloudToken(false);
      let res = tok ? await tryCloud("adminDeletePurchase", { ref: item.ref }) : null;
      if (!res) {
        tok = await ensureAdminCloudToken(true);
        if (tok) res = await tryCloud("adminDeletePurchase", { ref: item.ref });
      }
      if (!res) return toast("SQL delete failed — sign out & sign in", "err");
    }
    P.splice(idx, 1);
    Sv("purch", P);
    await syncCloudSilent();
    toast("Record deleted", "ok");
    route();
  }

  /* 1. Overview */
  function renderOverview() {
    const P = getPurch();
    const users = Object.values(getUsers() || {});
    const H = getHist();
    const approved = P.filter(x => (x.st || "approved") === "approved");
    const pending = P.filter(x => x.st === "pending");
    const revenue = approved.reduce((s, x) => s + Number(x.etb || 0), 0);
    const totalLeft = users.reduce((s, u) => s + Number(u.left || 0), 0);

    Q("#kpi-grid").innerHTML = `
      <div class="kpi"><small>Approved Revenue</small><b>${revenue.toLocaleString()} ETB</b><span class="sub">${approved.length} approved orders</span></div>
      <div class="kpi"><small>Pending Payments</small><b style="color:${pending.length ? '#d97706' : 'var(--fg)'}">${pending.length}</b><span class="sub">Awaiting verification</span></div>
      <div class="kpi"><small>Registered Users</small><b>${users.length}</b><span class="sub">${totalLeft.toFixed(1)} total credits active</span></div>
      <div class="kpi"><small>Total Conversions</small><b>${H.length}</b><span class="sub">ID cards generated</span></div>
    `;

    const tb = Q("#ov-pending");
    if (!pending.length) {
      tb.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:26px">No pending payments right now.</td></tr>`;
      return;
    }
    tb.innerHTML = P.map((x, idx) => ({ x, idx })).filter(o => o.x.st === "pending").slice(0, 8).map(({ x, idx }) => `
      <tr>
        <td><b>${x.email || "—"}</b></td>
        <td>${x.plan}<br><small>+${inferPlanConv(x)} credits</small></td>
        <td><small>${x.method || "Telebirr / Ebirr"}</small></td>
        <td><code><b>${x.ref || "—"}</b></code></td>
        <td><b>${Number(x.etb || 0).toLocaleString()} ETB</b></td>
        <td class="acts">
          <button class="btn o" data-ver="${idx}" type="button" style="padding:6px 10px;font-size:12.5px">🔍 Receipt</button>
          <button class="btn ok-b" data-app="${idx}" type="button">✓ Approve</button>
          <button class="btn err-b" data-rej="${idx}" type="button">✕ Reject</button>
        </td>
      </tr>
    `).join("");
  }

  Q("#ov-pending").onclick = e => {
    const v = e.target.closest("[data-ver]"), a = e.target.closest("[data-app]"), r = e.target.closest("[data-rej]");
    if (v) verifyReceiptAction(+v.dataset.ver);
    if (a) approvePurchase(+a.dataset.app);
    if (r) rejectPurchase(+r.dataset.rej);
  };
  Q("#refresh-all").onclick = async () => {
    await syncCloudSilent();
    route();
    toast("Data refreshed", "ok");
  };
  if (!window._faydaAdminPollTimer) {
    window._faydaAdminPollTimer = setInterval(async () => {
      if (document.hidden || !admSession || !admSession.token) return;
      const ok = await syncCloudSilent();
      if (ok && typeof route === "function") route();
    }, 15000);
  }

  /* 2. Payments */
  function renderPayments() {
    const q = (Q("#pay-q").value || "").trim().toLowerCase();
    const P = getPurch();
    const rows = P.map((x, idx) => ({ x, idx })).filter(({ x }) => {
      const st = x.st || "approved";
      if (payFilter !== "all" && st !== payFilter) return false;
      if (!q) return true;
      return `${x.ref || ""} ${x.email || ""} ${x.plan || ""} ${x.method || ""}`.toLowerCase().includes(q);
    });

    Q("#pay-tb").innerHTML = rows.length ? rows.map(({ x, idx }) => {
      const st = x.st || "approved";
      return `<tr>
        <td><b>${x.email || "—"}</b></td>
        <td><b>${x.plan}</b><br><small>${inferPlanConv(x)} conversions</small></td>
        <td><small>${x.method || "—"}</small></td>
        <td><code><b>${x.ref || "—"}</b></code></td>
        <td><b>${Number(x.etb || 0).toLocaleString()} ETB</b></td>
        <td><small>${_admFmtDateTime(x)}</small></td>
        <td><span class="st ${st}">${st}</span></td>
        <td class="acts">
          <button class="btn o" data-ver="${idx}" type="button" style="padding:6px 10px;font-size:12.5px">🔍 Receipt</button>
          ${st !== "approved" ? `<button class="btn ok-b" data-app="${idx}" type="button">Approve</button>` : ""}
          ${st === "pending" ? `<button class="btn err-b" data-rej="${idx}" type="button">Reject</button>` : ""}
          <button class="btn o" data-del="${idx}" type="button" style="padding:6px 10px;font-size:12px">🗑</button>
        </td>
      </tr>`;
    }).join("") : `<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:28px">No matching payment records.</td></tr>`;
  }

  Q("#pay-filters").onclick = e => {
    const b = e.target.closest("[data-st]");
    if (!b) return;
    payFilter = b.dataset.st;
    Q("#pay-filters").querySelectorAll(".chip").forEach(c => c.classList.toggle("on", c === b));
    renderPayments();
  };
  Q("#pay-q").oninput = renderPayments;
  Q("#pay-tb").onclick = e => {
    const v = e.target.closest("[data-ver]"), a = e.target.closest("[data-app]"), r = e.target.closest("[data-rej]"), d = e.target.closest("[data-del]");
    if (v) verifyReceiptAction(+v.dataset.ver);
    if (a) approvePurchase(+a.dataset.app);
    if (r) rejectPurchase(+r.dataset.rej);
    if (d) deletePurchase(+d.dataset.del);
  };

  /* 3. Users & Credits */
  function renderUsers() {
    const q = (Q("#usr-q").value || "").trim().toLowerCase();
    const list = Object.values(getUsers() || {})
      .filter(u => !q || (u.email || "").toLowerCase().includes(q) || (u.telegramUsername || "").toLowerCase().includes(q) || (u.telegramPhone || "").toLowerCase().includes(q))
      .sort((a, b) => (b.created || 0) - (a.created || 0));

    Q("#usr-tb").innerHTML = list.length ? list.map(u => {
      const st = u.status || "active";
      return `<tr>
        <td><b>${(u.authProvider === "telegram" && (u.telegramUsername || u.telegramPhone)) ? (u.telegramUsername || u.telegramPhone) : u.email}</b>${(u.telegramUsername || u.telegramPhone) ? `<br><small style="color:var(--muted)">${u.authProvider === "telegram" ? ("Telegram" + (u.telegramUsername && u.telegramPhone ? " · " + u.telegramPhone : "")) : ("TG: " + [u.telegramUsername, u.telegramPhone].filter(Boolean).join(" · "))}</small>` : ""}${u.referralCode ? `<br><small style="color:#0f766e">Ref: <b>${u.referralCode}</b>${u.referralCount ? ` · ${u.referralCount} invited` : ""}${Number(u.affiliateEarnedTotal || 0) > 0 ? ` · +${Number(u.affiliateEarnedTotal).toFixed(0)} ETB` : ""}</small>` : ""}</td>
        <td><b style="color:var(--brand);font-size:16px">${u.left}</b></td>
        <td>${u.used} / ${u.total}</td>
        <td><span class="st ${st}">${st}</span></td>
        <td><small>${_admFmtDate(u.created)}</small></td>
        <td class="acts">
          <button class="btn o" data-topup="${u.email}" type="button">+ Credits</button>
          <button class="btn o" data-toggle="${u.email}" type="button">${st === "suspended" ? "Activate" : "Suspend"}</button>
        </td>
      </tr>`;
    }).join("") : `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:28px">No users found.</td></tr>`;
  }

  Q("#usr-q").oninput = renderUsers;
  Q("#add-usr-btn").onclick = () => {
    openModal("Add User / Manual Top-Up", `
      <div style="display:grid;gap:12px">
        <div><label>User Email</label><input id="mu-em" type="email" placeholder="customer@example.com"></div>
        <div><label>Credits to Add</label><input id="mu-cr" type="number" step="0.5" value="10"></div>
        <button class="btn primary" id="mu-go" type="button" style="width:100%">Apply Credits</button>
      </div>
    `);
    Q("#mu-go").onclick = async () => {
      const em = Q("#mu-em").value.trim().toLowerCase();
      const cr = Number(Q("#mu-cr").value);
      if (!em.includes("@") || isNaN(cr) || cr === 0) return toast("Enter valid email and non-zero amount", "err");
      const btn = Q("#mu-go");
      if (btn) { btn.disabled = true; btn.textContent = "Saving to SQL..."; }
      let tok = await ensureAdminCloudToken(false);
      let res = tok ? await tryCloud("adminAdjust", { email: em, delta: cr }) : null;
      if (!res) {
        tok = await ensureAdminCloudToken(true);
        if (tok) res = await tryCloud("adminAdjust", { email: em, delta: cr });
      }
      if (!res) {
        if (btn) { btn.disabled = false; btn.textContent = "Apply Credits"; }
        return toast("SQL save failed — sign out & sign in or check Supabase schema", "err");
      }
      creditUser(em, cr);
      await syncCloudSilent();
      toast(`Saved to SQL: ${em} (${cr >= 0 ? "+" : ""}${cr})`, "ok");
      closeModal();
      route();
    };
  };

  Q("#usr-tb").onclick = e => {
    const t = e.target.closest("[data-topup]"), s = e.target.closest("[data-toggle]");
    if (t) {
      const em = t.dataset.topup;
      openModal("Adjust Credits", `
        <p class="d" style="margin-top:0">Account: <b>${em}</b></p>
        <label>Add or Deduct Credits (use negative to deduct)</label>
        <input id="adj-n" type="number" step="0.5" value="10">
        <button class="btn primary" id="adj-go" type="button" style="width:100%;margin-top:14px">Save Adjustment</button>
      `);
      Q("#adj-go").onclick = async () => {
        const n = Number(Q("#adj-n").value);
        if (isNaN(n) || n === 0) return toast("Enter a non-zero number", "err");
        const btn = Q("#adj-go");
        if (btn) { btn.disabled = true; btn.textContent = "Saving to SQL..."; }
        let tok = await ensureAdminCloudToken(false);
        let res = tok ? await tryCloud("adminAdjust", { email: em, delta: n }) : null;
        if (!res) {
          tok = await ensureAdminCloudToken(true);
          if (tok) res = await tryCloud("adminAdjust", { email: em, delta: n });
        }
        if (!res) {
          if (btn) { btn.disabled = false; btn.textContent = "Save Adjustment"; }
          return toast("SQL save failed — sign out & sign in or check Supabase schema", "err");
        }
        creditUser(em, n);
        await syncCloudSilent();
        toast(`Saved to SQL: ${em} (${n > 0 ? "+" : ""}${n})`, "ok");
        closeModal();
        route();
      };
    }
    if (s) {
      const db = getUsers();
      const k = s.dataset.toggle.toLowerCase();
      if (!db[k]) return;
      const targetEmail = db[k].email;
      s.disabled = true;
      (async () => {
        let tok = await ensureAdminCloudToken(false);
        let res = tok ? await tryCloud("adminToggle", { email: targetEmail }) : null;
        if (!res) {
          tok = await ensureAdminCloudToken(true);
          if (tok) res = await tryCloud("adminToggle", { email: targetEmail });
        }
        if (!res) {
          s.disabled = false;
          return toast("SQL suspend/activate failed — sign out & sign in", "err");
        }
        await syncCloudSilent();
        const fresh = getUsers()[k];
        toast(`${targetEmail} is now ${(fresh && fresh.status) || "updated"}`, "ok");
        route();
      })();
    }
  };

  
  /* ---------- Banknote & ID-Card Security Graphic Engine (Front & Back 1024x644 Side-by-Side) ---------- */
  const DEFAULT_SECURITY_CFG = {
    panelW: 1024,
    panelH: 644,
    gutter: 20,
    baseColor: "#ffffff",
    strokeLeft: "#72bba3",
    strokeMid: "#d9c8a5",
    strokeRight: "#7b9987",
    ribbonLeft: "#8b7f96",
    ribbonRight: "#a66c7a",
    tealMesh: "#2a9d96",
    sageRipple: "#9db8a6",
    dustyRose: "#ad7380",
    oliveCorner: "#8f9a6b",
    latticeDensity: 28,
    latticeAlpha: 0.24,
    waveAmplitude: 1.0,
    showUpperWave: true,
    showRibbonBand: true,
    showTealMesh: true,
    showSageRipple: true,
    showDustyRose: true,
    showOliveCorner: true,
    starX: 0.72,
    starY: 0.55,
    starScale: 1.0,
    sunburstRays: 72,
    showBottomMask: false,
    matrixSeed: "FAYDA-ET-2026-SEC",
    matrixCells: 37
  };

  function mergeSecurityCfg(raw) {
    return Object.assign({}, DEFAULT_SECURITY_CFG, (raw && typeof raw.securityCfg === "object") ? raw.securityCfg : (raw || {}));
  }

  function renderSecurityCardSheet(targetCanvas, rawCfg, bgColors) {
    const cfg = mergeSecurityCfg(rawCfg);
    const pw = Number(cfg.panelW) || 1024;
    const ph = Number(cfg.panelH) || 644;
    const gap = Math.max(0, Number(cfg.gutter) || 0);
    targetCanvas.width = pw * 2 + gap;
    targetCanvas.height = ph;
    const ctx = targetCanvas.getContext("2d");

    ctx.fillStyle = cfg.baseColor || "#ffffff";
    ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

    const drawCardPanel = (ox, isBack) => {
      ctx.save();
      ctx.translate(ox, 0);
      ctx.beginPath();
      ctx.rect(0, 0, pw, ph);
      ctx.clip();

      // Base tint gradient
      const pal = Array.isArray(bgColors) && bgColors.length >= 4 ? bgColors : ["#cdece1", "#e3f5ec", "#e6f3d8", "#cae8df"];
      const baseGrad = ctx.createLinearGradient(0, 0, pw, ph);
      baseGrad.addColorStop(0, pal[0]);
      baseGrad.addColorStop(0.48, pal[1]);
      baseGrad.addColorStop(0.78, pal[2]);
      baseGrad.addColorStop(1, pal[3]);
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, pw, ph);

      // Smooth horizontal stroke color-shift gradient (mint/seafoam -> warm pale cream/tan -> muted sage/gray-green)
      const strokeGrad = ctx.createLinearGradient(0, 0, pw, 0);
      strokeGrad.addColorStop(0, cfg.strokeLeft);
      strokeGrad.addColorStop(0.5, cfg.strokeMid);
      strokeGrad.addColorStop(1, cfg.strokeRight);

      const amp = Number(cfg.waveAmplitude) || 1.0;

      // 1. Full-background interlocking elliptical/oval loop guilloche lattice
      ctx.save();
      ctx.strokeStyle = strokeGrad;
      ctx.globalAlpha = Number(cfg.latticeAlpha) || 0.24;
      ctx.lineWidth = 0.9;
      const rows = Math.max(12, Math.round(Number(cfg.latticeDensity) || 28));
      const stepY = ph / rows;
      for (let r = -2; r <= rows + 2; r++) {
        const y0 = r * stepY;
        ctx.beginPath();
        for (let x = 0; x <= pw; x += 8) {
          const y = y0
            + Math.sin(x * 0.022 + r * 0.55) * (13 * amp)
            + Math.cos(x * 0.044 - r * 0.35) * (5 * amp);
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();

        ctx.beginPath();
        for (let x = 0; x <= pw; x += 8) {
          const y = y0 + stepY * 0.5
            - Math.sin(x * 0.022 + r * 0.55) * (13 * amp)
            - Math.cos(x * 0.044 - r * 0.35) * (5 * amp);
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.restore();

      // 2. Upper-most left wave edge (fine mint-green/sage undulating lines arching down & back up)
      if (cfg.showUpperWave) {
        ctx.save();
        ctx.strokeStyle = cfg.strokeLeft;
        ctx.globalAlpha = 0.34;
        ctx.lineWidth = 0.95;
        for (let k = 0; k < 14; k++) {
          ctx.beginPath();
          for (let x = 0; x <= pw * 0.72; x += 8) {
            const t = x / (pw * 0.72);
            const arch = Math.sin(t * Math.PI) * (54 * amp) - t * 28;
            const y = 14 + k * 4.4 + arch + Math.sin(x * 0.03 + k * 0.3) * 3.5;
            if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. Upper-mid ribbon band (closely spaced tilted parallel rib/wave strokes transitioning slate/mauve -> dusty rose)
      if (cfg.showRibbonBand) {
        ctx.save();
        const ribGrad = ctx.createLinearGradient(0, 0, pw, 0);
        ribGrad.addColorStop(0, cfg.ribbonLeft);
        ribGrad.addColorStop(1, cfg.ribbonRight);
        ctx.strokeStyle = ribGrad;
        ctx.globalAlpha = 0.32;
        ctx.lineWidth = 1.05;
        const centerCurve = x => ph * (0.20 + 0.14 * Math.sin((x / pw) * Math.PI * 1.15) + 0.18 * (x / pw));
        for (let x = 0; x <= pw; x += 5.5) {
          const yc = centerCurve(x);
          const halfBand = 16 * amp;
          ctx.beginPath();
          ctx.moveTo(x - 6, yc - halfBand);
          ctx.quadraticCurveTo(x + 2, yc, x + 7, yc + halfBand);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 4. Wide Teal/Turquoise open diamond/node guilloche mesh band
      if (cfg.showTealMesh) {
        ctx.save();
        ctx.strokeStyle = cfg.tealMesh;
        ctx.globalAlpha = 0.24;
        ctx.lineWidth = 0.95;
        const bandY = x => ph * (0.36 + 0.20 * (x / pw) + 0.08 * Math.sin((x / pw) * Math.PI * 1.4));
        for (let s = -5; s <= 5; s++) {
          ctx.beginPath();
          for (let x = 0; x <= pw; x += 8) {
            const y = bandY(x) + s * 7.5 + Math.sin(x * 0.042 + s * 0.75) * (12 * amp);
            if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();

          ctx.beginPath();
          for (let x = 0; x <= pw; x += 8) {
            const y = bandY(x) + s * 7.5 - Math.sin(x * 0.042 + s * 0.75) * (12 * amp);
            if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // 5. Pale sage parallel ripple band on lower-left
      if (cfg.showSageRipple) {
        ctx.save();
        ctx.strokeStyle = cfg.sageRipple;
        ctx.globalAlpha = 0.36;
        ctx.lineWidth = 1.0;
        for (let k = 0; k < 16; k++) {
          ctx.beginPath();
          for (let x = 0; x <= pw * 0.62; x += 8) {
            const t = x / (pw * 0.62);
            const y = ph * 0.56 + k * 4.2 + Math.sin(t * Math.PI * 1.5) * (24 * amp) + t * 55;
            if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // 6. Bottom-left dusty rose oval/zigzag arc
      if (cfg.showDustyRose) {
        ctx.save();
        ctx.strokeStyle = cfg.dustyRose;
        ctx.globalAlpha = 0.28;
        ctx.lineWidth = 0.95;
        for (let k = 0; k < 8; k++) {
          ctx.beginPath();
          for (let x = 0; x <= pw * 0.54; x += 6) {
            const t = x / (pw * 0.54);
            const baseArc = ph * (0.76 + 0.18 * t - 0.07 * Math.sin(t * Math.PI));
            const zig = ((Math.floor(x / 6) + k) % 2 === 0 ? -1 : 1) * (4.2 * amp);
            const y = baseArc + k * 4.5 + zig;
            if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // 7. Bottom-right olive/tan-green wave lattice
      if (cfg.showOliveCorner) {
        ctx.save();
        ctx.strokeStyle = cfg.oliveCorner;
        ctx.globalAlpha = 0.28;
        ctx.lineWidth = 0.95;
        for (let k = 0; k < 12; k++) {
          ctx.beginPath();
          for (let x = pw * 0.52; x <= pw; x += 8) {
            const t = (x - pw * 0.52) / (pw * 0.48);
            const y = ph * (0.94 - 0.26 * t) + k * 5.2 + Math.sin(x * 0.035 + k * 0.6) * (7 * amp);
            if (x === pw * 0.52) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      if (!isBack) {
        // FRONT PANEL FOCAL ELEMENTS
        // Top-left Ethiopian Flag
        const fx = pw * 0.060, fy = ph * 0.031, fw = pw * 0.140, fh = ph * 0.121;
        ctx.save();
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(fx - 2, fy - 2, fw + 4, fh + 4);
        ctx.fillStyle = "#009a44"; ctx.fillRect(fx, fy, fw, fh / 3);
        ctx.fillStyle = "#fedd00"; ctx.fillRect(fx, fy + fh / 3, fw, fh / 3);
        ctx.fillStyle = "#da291c"; ctx.fillRect(fx, fy + (fh * 2) / 3, fw, fh / 3);
        const fcx = fx + fw / 2, fcy = fy + fh / 2, fr = fh * 0.34;
        ctx.beginPath(); ctx.arc(fcx, fcy, fr, 0, Math.PI * 2);
        ctx.fillStyle = "#0f47af"; ctx.fill();
        ctx.strokeStyle = "#fedd00"; ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i <= 5; i++) {
          const a = ((i * 144) - 90) * Math.PI / 180;
          const px = fcx + Math.cos(a) * (fr * 0.78), py = fcy + Math.sin(a) * (fr * 0.78);
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
        for (let i = 0; i < 5; i++) {
          const a = ((i * 72) - 54) * Math.PI / 180;
          ctx.beginPath();
          ctx.moveTo(fcx + Math.cos(a) * (fr * 0.32), fcy + Math.sin(a) * (fr * 0.32));
          ctx.lineTo(fcx + Math.cos(a) * (fr * 0.88), fcy + Math.sin(a) * (fr * 0.88));
          ctx.stroke();
        }
        ctx.restore();

        // Top-right National ID circular emblem
        const ex = pw * 0.764, ey = ph * 0.090, er = pw * 0.037;
        ctx.save();
        ctx.beginPath(); ctx.arc(ex, ey, er + 3, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,255,255,0.75)"; ctx.fill();
        ctx.beginPath(); ctx.arc(ex, ey, er, 0, Math.PI * 2);
        ctx.fillStyle = "#0b5c77"; ctx.fill();
        ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.5;
        for (let i = 0; i < 5; i++) {
          const a = (i * 72 - 90) * Math.PI / 180;
          ctx.beginPath();
          ctx.arc(ex + Math.cos(a) * (er * 0.56), ey + Math.sin(a) * (er * 0.56), er * 0.16, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(ex, ey, er * 0.22, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,255,255,0.85)"; ctx.fill();
        ctx.restore();

        // Right-side Large Interlaced Five-Pointed Star + Segmented Sunburst Micro-Lines
        const scx = pw * (Number(cfg.starX) || 0.72);
        const scy = ph * (Number(cfg.starY) || 0.55);
        const sr = pw * 0.175 * (Number(cfg.starScale) || 1.0);
        ctx.save();
        ctx.translate(scx, scy);

        // Segmented/dashed radial sunburst micro-lines fanning outward
        const rayCount = Math.max(24, Math.min(144, Number(cfg.sunburstRays) || 72));
        ctx.strokeStyle = "rgba(86, 134, 112, 0.26)";
        ctx.lineWidth = 0.85;
        ctx.setLineDash([4, 4, 9, 4]);
        for (let i = 0; i < rayCount; i++) {
          const a = (i / rayCount) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * (sr * 0.22), Math.sin(a) * (sr * 0.22));
          ctx.lineTo(Math.cos(a) * (sr * 1.18), Math.sin(a) * (sr * 1.18));
          ctx.stroke();
        }
        ctx.setLineDash([]);

        // Interlaced 5-pointed star with hatched/lined ribbon arms & thin light anti-bleed outlines
        const pts = [];
        for (let i = 0; i < 5; i++) {
          const a = ((i * 144) - 90) * Math.PI / 180;
          pts.push([Math.cos(a) * sr, Math.sin(a) * sr]);
        }
        const traceStar = () => {
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i <= 5; i++) ctx.lineTo(pts[i % 5][0], pts[i % 5][1]);
          ctx.closePath();
        };
        ctx.lineJoin = "miter";
        ctx.miterLimit = 6;
        // Template background-matched star ribbon (no shadow, no separate hard-coded color)
        const starGrad = ctx.createLinearGradient(-sr, -sr, sr, sr);
        starGrad.addColorStop(0, pal[0]);
        starGrad.addColorStop(0.5, pal[1] || pal[0]);
        starGrad.addColorStop(1, pal[3] || pal[2] || pal[0]);
        ctx.save();
        ctx.globalAlpha = 0.82;
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;
        traceStar();
        ctx.lineWidth = 9.5;
        ctx.strokeStyle = starGrad;
        ctx.stroke();
        ctx.restore();
        // Inner fine hatched centerline
        traceStar();
        ctx.lineWidth = 2.2;
        ctx.setLineDash([2.5, 2.5]);
        ctx.strokeStyle = "rgba(255,255,255,0.78)";
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // Optional toggleable white rectangular mask box near lower-center/right
        if (cfg.showBottomMask) {
          ctx.save();
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.roundRect(pw * 0.50, ph * 0.83, pw * 0.28, ph * 0.10, 8);
          ctx.fill();
          ctx.restore();
        }
      } else {
        // BACK PANEL: Rounded-corner white container + high-density 2D square matrix / Aztec-style data grid
        const bx = pw * 0.455, by = ph * 0.06, bw = pw * 0.500, bh = ph * 0.82;
        ctx.save();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 9);
        ctx.fill();

        const qPad = Math.round(Math.min(bw, bh) * 0.045);
        const gx = bx + qPad, gy = by + qPad;
        const gw = bw - qPad * 2, gh = bh - qPad * 2;
        const N = Math.max(25, Math.min(57, Number(cfg.matrixCells) || 37));
        const cwCell = gw / N, chCell = gh / N;

        // Deterministic PRNG seeded from matrixSeed
        let seed = 2166136261;
        const sStr = String(cfg.matrixSeed || "FAYDA-ET-2026-SEC");
        for (let i = 0; i < sStr.length; i++) {
          seed ^= sStr.charCodeAt(i);
          seed = Math.imul(seed, 16777619);
        }
        const nextBit = () => {
          seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
          return ((seed >>> 0) & 1) === 1;
        };

        const isFinder = (r, c) => {
          const in7 = (r0, c0) => r >= r0 && r < r0 + 7 && c >= c0 && c < c0 + 7;
          const finderVal = (r0, c0) => {
            const dr = r - r0, dc = c - c0;
            if (dr === 0 || dr === 6 || dc === 0 || dc === 6) return true;
            if (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) return true;
            return false;
          };
          if (in7(0, 0)) return finderVal(0, 0);
          if (in7(0, N - 7)) return finderVal(0, N - 7);
          if (in7(N - 7, 0)) return finderVal(N - 7, 0);
          return null;
        };

        ctx.fillStyle = "#0f172a";
        const mid = Math.floor(N / 2);
        for (let r = 0; r < N; r++) {
          for (let c = 0; c < N; c++) {
            const fVal = isFinder(r, c);
            let dark = false;
            if (fVal !== null) {
              dark = fVal;
            } else if (Math.abs(r - mid) <= 2 && Math.abs(c - mid) <= 2) {
              dark = (Math.max(Math.abs(r - mid), Math.abs(c - mid)) % 2 === 0);
            } else if (r === 6 || c === 6) {
              dark = ((r + c) % 2 === 0);
            } else {
              dark = nextBit();
            }
            if (dark) {
              ctx.fillRect(gx + c * cwCell, gy + r * chCell, Math.ceil(cwCell), Math.ceil(chCell));
            }
          }
        }
        ctx.restore();
      }
      ctx.restore();
    };

    drawCardPanel(0, false);
    drawCardPanel(pw + gap, true);
    return targetCanvas;
  }

  function exportSecuritySheetSVG(rawCfg, bgColors) {
    const tmp = document.createElement("canvas");
    renderSecurityCardSheet(tmp, rawCfg, bgColors);
    const pngUri = tmp.toDataURL("image/png");
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${tmp.width}" height="${tmp.height}" viewBox="0 0 ${tmp.width} ${tmp.height}">\n  <image href="${pngUri}" x="0" y="0" width="${tmp.width}" height="${tmp.height}"/>\n</svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

/* 4. Template Handler */
  const getBaseTpls = () => Array.isArray(window.DEFAULT_FAYDA_TPLS) ? window.DEFAULT_FAYDA_TPLS : [];
  const getCustomTpls = () => Array.isArray(Lg("custom_templates")) ? Lg("custom_templates") : [];
  const getHiddenTpls = () => Array.isArray(Lg("hidden_templates")) ? Lg("hidden_templates").map(Number) : [];
  const getTplOverrides = () => (Lg("template_overrides") && typeof Lg("template_overrides") === "object") ? Lg("template_overrides") : {};

  function syncTemplatesCloud() {
    const payload = {
      custom_templates: getCustomTpls(),
      hidden_templates: getHiddenTpls(),
      template_overrides: getTplOverrides()
    };
    tryCloud("adminSaveTemplates", payload);
    tryCloud("adminSave", { key: "custom_templates", value: payload.custom_templates });
    tryCloud("adminSave", { key: "hidden_templates", value: payload.hidden_templates });
    tryCloud("adminSave", { key: "template_overrides", value: payload.template_overrides });
  }

  function loadAdmImg(src) {
    return new Promise(res => {
      if (!src) return res(null);
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => res(null);
      im.src = src;
    });
  }

  function makeTemplateThumb(bgColors, bgDataUrl, halo, securityCfg) {
    return new Promise(async resolve => {
      const master = window.FAYDA_MASTER_SECURITY_ART || {};
      const outCv = document.createElement("canvas");
      outCv.width = 520;
      outCv.height = 162;
      const ctx = outCv.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, outCv.width, outCv.height);

      if (master.front && master.back && !securityCfg) {
        const [fIm, bIm] = await Promise.all([loadAdmImg(master.front), loadAdmImg(master.back)]);
        if (fIm && bIm) {
          const pw = 256, ph = 162, gap = 8;
          ctx.drawImage(fIm, 0, 0, pw, ph);
          ctx.drawImage(bIm, pw + gap, 0, pw, ph);
          const pal = Array.isArray(bgColors) && bgColors.length >= 4 ? bgColors : ["#cdece1", "#e3f5ec", "#e6f3d8", "#cae8df"];
          [0, pw + gap].forEach(ox => {
            const g = ctx.createLinearGradient(ox, 0, ox + pw, ph);
            g.addColorStop(0, pal[0]);
            g.addColorStop(0.5, pal[1]);
            g.addColorStop(1, pal[3]);
            ctx.save();
            ctx.globalCompositeOperation = "multiply";
            ctx.globalAlpha = 0.72;
            ctx.fillStyle = g;
            ctx.fillRect(ox, 0, pw, ph);
            ctx.globalCompositeOperation = "screen";
            ctx.globalAlpha = 0.28;
            ctx.fillStyle = g;
            ctx.fillRect(ox, 0, pw, ph);
            ctx.restore();
          });
          return resolve(outCv.toDataURL("image/jpeg", 0.90));
        }
      }

      const fullCv = document.createElement("canvas");
      renderSecurityCardSheet(fullCv, securityCfg || DEFAULT_SECURITY_CFG, bgColors);
      ctx.drawImage(fullCv, 0, 0, outCv.width, outCv.height);
      resolve(outCv.toDataURL("image/jpeg", 0.88));
    });
  }

  function renderTemplates() {
    const q = (Q("#tpl-q") ? Q("#tpl-q").value : "").trim().toLowerCase();
    const hiddenSet = new Set(getHiddenTpls());
    const overrides = getTplOverrides();
    const _stripAdmHalo = (s) => String(s || "")
      .replace(/\s*\((?:No\s+White\s+Halo|White\s+Halo|Clean\s+Cutout)\)/gi, "")
      .replace(/\s*[·•|\-]\s*(?:Clean\s+cutout|White\s+photo\s+halo|No\s+White\s+Halo|White\s+Halo|Content-free\s*#?\d*)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    const baseList = getBaseTpls().map(t => {
      const ov = overrides[t.id];
      const useOvThumb = Boolean(ov && ov.v540Clean && ov.bgImage && ov.thumb);
      const merged = ov
        ? {
            ...t,
            ...ov,
            id: t.id,
            halo: 0,
            name: _stripAdmHalo(ov.name || t.name) || t.name,
            tag: _stripAdmHalo(ov.tag || t.tag) || t.tag,
            thumb: useOvThumb ? ov.thumb : t.thumb
          }
        : t;
      return { ...merged, isCustom: false, hidden: hiddenSet.has(Number(t.id)) };
    });
    const customList = getCustomTpls().map(t => ({
      ...t,
      isCustom: true,
      hidden: hiddenSet.has(Number(t.id))
    }));
    const all = [...baseList, ...customList].filter(t => {
      if (!q) return true;
      return `${t.id} ${t.name || ""} ${t.tag || ""}`.toLowerCase().includes(q);
    });

    if (Q("#tpl-count")) Q("#tpl-count").textContent = String(all.filter(x => !x.hidden).length) + " active / " + all.length + " total";
    const grid = Q("#tpl-grid");
    if (!grid) return;

    if (!all.length) {
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--muted);padding:28px">No matching templates found.</div>`;
      return;
    }

    grid.innerHTML = all.map(t => {
      const bgGrad = Array.isArray(t.bg) && t.bg.length >= 3
        ? `linear-gradient(135deg, ${t.bg[0]} 0%, ${t.bg[1]} 50%, ${t.bg[2]} 100%)`
        : "var(--subtle)";
      return `
        <div class="card" style="margin:0;padding:14px;display:flex;flex-direction:column;gap:10px;opacity:${t.hidden ? "0.58" : "1"};border:1px solid ${t.hidden ? "var(--border)" : "var(--border-strong)"}">
          <div style="background:${bgGrad};padding:8px;border-radius:12px;border:1px solid var(--border)">
            <img src="${t.thumb}" alt="${t.name}" style="width:100%;height:auto;border-radius:8px;display:block">
          </div>
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
            <div>
              <b style="font-size:14.5px;display:block">#${t.id} · ${t.name}</b>
              <small style="color:var(--muted);display:block;margin-top:2px">${t.tag || ""}</small>
            </div>
            <span class="st ${t.hidden ? "rejected" : "approved"}">${t.hidden ? "Hidden" : (t.isCustom ? "Custom" : "Active")}</span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:6px;border-top:1px solid var(--border)">
            <button class="btn o" data-tpl-edit="${t.id}" data-tpl-custom="${t.isCustom ? 1 : 0}" type="button" style="padding:6px 10px;font-size:12.5px;flex:1">✎ Edit</button>
            <button class="btn o" data-tpl-vis="${t.id}" type="button" style="padding:6px 10px;font-size:12.5px;flex:1">${t.hidden ? "👁 Show" : "🙈 Hide"}</button>
            <button class="btn err-b" data-tpl-del="${t.id}" data-tpl-custom="${t.isCustom ? 1 : 0}" type="button" style="padding:6px 10px;font-size:12.5px">🗑 Delete</button>
          </div>
        </div>
      `;
    }).join("");
  }

  if (Q("#tpl-q")) Q("#tpl-q").oninput = renderTemplates;

  if (Q("#new-tpl-btn")) {
    Q("#new-tpl-btn").onclick = () => {
      openModal("Add Custom Card Template", `
        <div style="display:grid;gap:12px">
          <div><label>Template Name</label><input id="nt-name" placeholder="e.g. Royal Emerald Gold"></div>
          <div><label>Description / Tag</label><input id="nt-tag" placeholder="e.g. Custom background · Clean cutout"></div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
            <div><label>Start Color</label><input id="nt-c1" type="color" value="#cdece1" style="height:40px;padding:4px"></div>
            <div><label>Mid Color</label><input id="nt-c2" type="color" value="#e3f5ec" style="height:40px;padding:4px"></div>
            <div><label>End Color</label><input id="nt-c3" type="color" value="#cae8df" style="height:40px;padding:4px"></div>
          </div>
          <div>
            <label>Optional Background Overlay Image (JPG/PNG)</label>
            <input id="nt-img" type="file" accept="image/*">
          </div>
          <div>
            <label>Photo Backdrop Style</label>
            <select id="nt-halo">
              <option value="0">Clean Cutout (No White Halo)</option>
              <option value="1">Soft White Photo Halo</option>
            </select>
          </div>
          <div>
            <label>CSS Color Filter</label>
            <input id="nt-filter" value="contrast(1.04) saturate(1.10)">
          </div>
          <button class="btn primary" id="nt-save" type="button" style="width:100%">Save &amp; Publish Template</button>
        </div>
      `);

      Q("#nt-save").onclick = async () => {
        const name = Q("#nt-name").value.trim();
        if (!name) return toast("Enter a template name", "err");
        const tag = Q("#nt-tag").value.trim() || "Custom admin template";
        const c1 = Q("#nt-c1").value || "#cdece1";
        const c2 = Q("#nt-c2").value || "#e3f5ec";
        const c3 = Q("#nt-c3").value || "#cae8df";
        const bg = [c1, c2, c2, c3];
        const halo = Number(Q("#nt-halo").value) ? 1 : 0;
        const filter = Q("#nt-filter").value.trim() || "contrast(1.04) saturate(1.10)";

        let bgDataUrl = "";
        const fileEl = Q("#nt-img");
        if (fileEl && fileEl.files && fileEl.files[0]) {
          bgDataUrl = await new Promise(res => {
            const r = new FileReader();
            r.onload = () => res(String(r.result || ""));
            r.onerror = () => res("");
            r.readAsDataURL(fileEl.files[0]);
          });
        }

        const thumb = await makeTemplateThumb(bg, bgDataUrl, halo);
        const existing = getCustomTpls();
        const maxId = Math.max(11, ...getBaseTpls().map(x => Number(x.id)), ...existing.map(x => Number(x.id)));
        const nextItem = {
          id: maxId + 1,
          name,
          tag,
          filter,
          halo,
          bg,
          finStyle: "space",
          fanStyle: "space",
          thumb,
          bgImage: bgDataUrl || ""
        };
        existing.push(nextItem);
        Sv("custom_templates", existing);
        syncTemplatesCloud();
        closeModal();
        renderTemplates();
        toast(`Added template "${name}"`, "ok");
      };
    };
  }

  if (Q("#reset-tpls")) {
    Q("#reset-tpls").onclick = () => {
      if (!confirm("Restore all default templates and clear custom template overrides?")) return;
      localStorage.removeItem("custom_templates");
      localStorage.removeItem("hidden_templates");
      localStorage.removeItem("template_overrides");
      syncTemplatesCloud();
      renderTemplates();
      toast("Templates reset to defaults", "ok");
    };
  }

  if (Q("#tpl-grid")) {
    Q("#tpl-grid").onclick = e => {
      const visBtn = e.target.closest("[data-tpl-vis]");
      const delBtn = e.target.closest("[data-tpl-del]");
      const editBtn = e.target.closest("[data-tpl-edit]");

      if (visBtn) {
        const id = Number(visBtn.dataset.tplVis);
        const hidden = new Set(getHiddenTpls());
        if (hidden.has(id)) hidden.delete(id);
        else hidden.add(id);
        Sv("hidden_templates", [...hidden]);
        syncTemplatesCloud();
        renderTemplates();
        toast(hidden.has(id) ? `Template #${id} hidden from customers` : `Template #${id} visible to customers`, "ok");
        return;
      }

      if (delBtn) {
        const id = Number(delBtn.dataset.tplDel);
        const isCustom = delBtn.dataset.tplCustom === "1";
        if (!confirm(isCustom ? `Delete custom template #${id}?` : `Delete/remove template #${id} from active templates?`)) return;
        if (isCustom) {
          const next = getCustomTpls().filter(t => Number(t.id) !== id);
          Sv("custom_templates", next);
          Sv("hidden_templates", getHiddenTpls().filter(x => Number(x) !== id));
          const ov = getTplOverrides();
          if (ov && Object.prototype.hasOwnProperty.call(ov, id)) {
            delete ov[id];
            Sv("template_overrides", ov);
          }
          toast(`Deleted custom template #${id}`, "ok");
        } else {
          const hidden = new Set(getHiddenTpls());
          hidden.add(id);
          Sv("hidden_templates", [...hidden]);
          const ov = getTplOverrides();
          if (ov && Object.prototype.hasOwnProperty.call(ov, id)) {
            delete ov[id];
            Sv("template_overrides", ov);
          }
          toast(`Deleted template #${id} (can be restored via Reset Defaults)`, "ok");
        }
        syncTemplatesCloud();
        renderTemplates();
        return;
      }

      if (editBtn) {
        const id = Number(editBtn.dataset.tplEdit);
        const isCustom = editBtn.dataset.tplCustom === "1";
        const overrides = getTplOverrides();
        const baseObj = getBaseTpls().find(t => Number(t.id) === id) || {};
        const raw = isCustom
          ? getCustomTpls().find(t => Number(t.id) === id)
          : { ...baseObj, ...(overrides[id] || {}) };
        if (!raw || !raw.name) return toast("Template data not ready — reload page", "err");
        const bg = Array.isArray(raw.bg) && raw.bg.length >= 4 ? raw.bg : ["#cdece1", "#e3f5ec", "#e6f3d8", "#cae8df"];
        const sc = mergeSecurityCfg(raw.securityCfg);

        openModal(`Security Template Designer #${id}`, `
          <div style="display:grid;gap:12px;max-height:78vh;overflow:auto;padding-right:4px">
            <div style="background:#f8fafc;border:1px solid var(--border);border-radius:12px;padding:8px">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <small style="font-weight:700">Live Side-by-Side Security Sheet (Front &amp; Back 1024×644)</small>
                <div style="display:flex;gap:6px">
                  <button class="btn o" id="et-exp-png" type="button" style="padding:4px 9px;font-size:11.5px">⬇ PNG</button>
                  <button class="btn o" id="et-exp-svg" type="button" style="padding:4px 9px;font-size:11.5px">⬇ SVG</button>
                </div>
              </div>
              <canvas id="et-live-cv" style="width:100%;height:auto;border-radius:8px;display:block;border:1px solid #e2e8f0"></canvas>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <div><label>Template Name</label><input id="et-name" value="${String(raw.name || "").replace(/"/g, "&quot;")}"></div>
              <div><label>Tag / Subtitle</label><input id="et-tag" value="${String(raw.tag || "").replace(/"/g, "&quot;")}"></div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
              <div><label>Base Mint/Left</label><input id="et-c1" type="color" value="${bg[0]}" style="height:36px;padding:3px"></div>
              <div><label>Base Cream/Mid</label><input id="et-c2" type="color" value="${bg[1]}" style="height:36px;padding:3px"></div>
              <div><label>Base Sage/Right</label><input id="et-c3" type="color" value="${bg[3]}" style="height:36px;padding:3px"></div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
              <div><label>Guilloché Stroke L</label><input id="et-sl" type="color" value="${sc.strokeLeft}" style="height:36px;padding:3px"></div>
              <div><label>Guilloché Stroke M</label><input id="et-sm" type="color" value="${sc.strokeMid}" style="height:36px;padding:3px"></div>
              <div><label>Guilloché Stroke R</label><input id="et-sr" type="color" value="${sc.strokeRight}" style="height:36px;padding:3px"></div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
              <div><label>Ribbon Mauve/Rose</label><input id="et-rib" type="color" value="${sc.ribbonRight}" style="height:36px;padding:3px"></div>
              <div><label>Teal Open Mesh</label><input id="et-teal" type="color" value="${sc.tealMesh}" style="height:36px;padding:3px"></div>
              <div><label>Dusty Rose / Olive</label><input id="et-rose" type="color" value="${sc.dustyRose}" style="height:36px;padding:3px"></div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
              <div><label>Star X (0.1–0.95)</label><input id="et-star-x" type="number" step="0.01" min="0.1" max="0.95" value="${sc.starX ?? 0.72}"></div>
              <div><label>Star Y (0.1–0.90)</label><input id="et-star-y" type="number" step="0.01" min="0.1" max="0.90" value="${sc.starY ?? 0.55}"></div>
              <div><label>Star Scale</label><input id="et-star-s" type="number" step="0.05" min="0.4" max="2.0" value="${sc.starScale ?? 1.0}"></div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
              <div><label>Center Gutter (px)</label><input id="et-gap" type="number" min="0" max="80" value="${sc.gutter}"></div>
              <div><label>Lattice Density</label><input id="et-dens" type="number" min="14" max="54" value="${sc.latticeDensity}"></div>
              <div><label>Sunburst Rays</label><input id="et-rays" type="number" min="24" max="144" value="${sc.sunburstRays}"></div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
              <div><label>Lattice Alpha</label><input id="et-lat-a" type="number" step="0.02" min="0.04" max="0.9" value="${sc.latticeAlpha ?? 0.24}"></div>
              <div><label>Wave Amplitude</label><input id="et-wave-amp" type="number" step="0.05" min="0.2" max="2.5" value="${sc.waveAmplitude ?? 1.0}"></div>
              <div><label>Sage Ripple Color</label><input id="et-sage" type="color" value="${sc.sageRipple || "#9db8a6"}" style="height:36px;padding:3px"></div>
            </div>

            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;background:#f8fafc;border:1px solid var(--border);border-radius:10px;padding:8px">
              <label style="display:flex;align-items:center;gap:6px;margin:0;font-size:12px;cursor:pointer"><input id="et-show-wave" type="checkbox" ${sc.showUpperWave !== false ? "checked" : ""} style="width:auto;margin:0"> Upper Wave</label>
              <label style="display:flex;align-items:center;gap:6px;margin:0;font-size:12px;cursor:pointer"><input id="et-show-rib" type="checkbox" ${sc.showRibbonBand !== false ? "checked" : ""} style="width:auto;margin:0"> Ribbon Band</label>
              <label style="display:flex;align-items:center;gap:6px;margin:0;font-size:12px;cursor:pointer"><input id="et-show-teal" type="checkbox" ${sc.showTealMesh !== false ? "checked" : ""} style="width:auto;margin:0"> Teal Mesh</label>
              <label style="display:flex;align-items:center;gap:6px;margin:0;font-size:12px;cursor:pointer"><input id="et-show-sage" type="checkbox" ${sc.showSageRipple !== false ? "checked" : ""} style="width:auto;margin:0"> Sage Ripple</label>
              <label style="display:flex;align-items:center;gap:6px;margin:0;font-size:12px;cursor:pointer"><input id="et-show-rose" type="checkbox" ${sc.showDustyRose !== false ? "checked" : ""} style="width:auto;margin:0"> Dusty Rose</label>
              <label style="display:flex;align-items:center;gap:6px;margin:0;font-size:12px;cursor:pointer"><input id="et-show-olive" type="checkbox" ${sc.showOliveCorner !== false ? "checked" : ""} style="width:auto;margin:0"> Olive Corner</label>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <div><label>2D Matrix Payload / Seed</label><input id="et-seed" value="${String(sc.matrixSeed || "").replace(/"/g, "&quot;")}"></div>
              <div>
                <label>Lower Front White Mask</label>
                <select id="et-mask">
                  <option value="0" ${!sc.showBottomMask ? "selected" : ""}>Hidden (Standard Card)</option>
                  <option value="1" ${sc.showBottomMask ? "selected" : ""}>Show Lower Mask Box</option>
                </select>
              </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <div>
                <label>Photo Backdrop Style</label>
                <select id="et-halo">
                  <option value="0" ${!raw.halo ? "selected" : ""}>Clean Cutout (No Halo)</option>
                  <option value="1" ${raw.halo ? "selected" : ""}>Soft White Photo Halo</option>
                </select>
              </div>
              <div><label>CSS Color Filter</label><input id="et-filter" value="${String(raw.filter || "contrast(1.02) saturate(1.05)").replace(/"/g, "&quot;")}"></div>
            </div>

            <div>
              <label>Optional Background Overlay Image (JPG/PNG)</label>
              <input id="et-img" type="file" accept="image/*">
            </div>

            <button class="btn primary" id="et-save" type="button" style="width:100%">Save &amp; Publish Security Template</button>
          </div>
        `);

        const readModalCfg = () => {
          const nextBg = [Q("#et-c1").value, Q("#et-c2").value, Q("#et-c2").value, Q("#et-c3").value];
          const nextSc = mergeSecurityCfg({
            gutter: Number(Q("#et-gap").value) || 0,
            strokeLeft: Q("#et-sl").value,
            strokeMid: Q("#et-sm").value,
            strokeRight: Q("#et-sr").value,
            ribbonRight: Q("#et-rib").value,
            tealMesh: Q("#et-teal").value,
            sageRipple: Q("#et-sage") ? Q("#et-sage").value : sc.sageRipple,
            dustyRose: Q("#et-rose").value,
            latticeDensity: Number(Q("#et-dens").value) || 28,
            latticeAlpha: Q("#et-lat-a") ? (Number(Q("#et-lat-a").value) || 0.24) : sc.latticeAlpha,
            waveAmplitude: Q("#et-wave-amp") ? (Number(Q("#et-wave-amp").value) || 1.0) : sc.waveAmplitude,
            starX: Q("#et-star-x") ? (Number(Q("#et-star-x").value) || 0.72) : sc.starX,
            starY: Q("#et-star-y") ? (Number(Q("#et-star-y").value) || 0.55) : sc.starY,
            starScale: Q("#et-star-s") ? (Number(Q("#et-star-s").value) || 1.0) : sc.starScale,
            sunburstRays: Number(Q("#et-rays").value) || 72,
            showUpperWave: Q("#et-show-wave") ? Boolean(Q("#et-show-wave").checked) : true,
            showRibbonBand: Q("#et-show-rib") ? Boolean(Q("#et-show-rib").checked) : true,
            showTealMesh: Q("#et-show-teal") ? Boolean(Q("#et-show-teal").checked) : true,
            showSageRipple: Q("#et-show-sage") ? Boolean(Q("#et-show-sage").checked) : true,
            showDustyRose: Q("#et-show-rose") ? Boolean(Q("#et-show-rose").checked) : true,
            showOliveCorner: Q("#et-show-olive") ? Boolean(Q("#et-show-olive").checked) : true,
            matrixSeed: Q("#et-seed").value.trim() || "FAYDA-ET-2026-SEC",
            showBottomMask: Number(Q("#et-mask").value) === 1
          });
          return { nextBg, nextSc };
        };

        const refreshLivePreview = () => {
          const cv = Q("#et-live-cv");
          if (!cv) return;
          const { nextBg, nextSc } = readModalCfg();
          renderSecurityCardSheet(cv, nextSc, nextBg);
        };

        ["#et-c1", "#et-c2", "#et-c3", "#et-sl", "#et-sm", "#et-sr", "#et-rib", "#et-teal", "#et-sage", "#et-rose", "#et-star-x", "#et-star-y", "#et-star-s", "#et-gap", "#et-dens", "#et-lat-a", "#et-wave-amp", "#et-rays", "#et-show-wave", "#et-show-rib", "#et-show-teal", "#et-show-sage", "#et-show-rose", "#et-show-olive", "#et-seed", "#et-mask"].forEach(sel => {
          if (Q(sel)) {
            Q(sel).oninput = refreshLivePreview;
            Q(sel).onchange = refreshLivePreview;
          }
        });
        refreshLivePreview();

        if (Q("#et-exp-png")) {
          Q("#et-exp-png").onclick = () => {
            const { nextBg, nextSc } = readModalCfg();
            const expCv = document.createElement("canvas");
            renderSecurityCardSheet(expCv, nextSc, nextBg);
            const a = document.createElement("a");
            a.href = expCv.toDataURL("image/png");
            a.download = `fayda_security_template_${id}.png`;
            a.click();
          };
        }
        if (Q("#et-exp-svg")) {
          Q("#et-exp-svg").onclick = () => {
            const { nextBg, nextSc } = readModalCfg();
            const a = document.createElement("a");
            a.href = exportSecuritySheetSVG(nextSc, nextBg);
            a.download = `fayda_security_template_${id}.svg`;
            a.click();
          };
        }

        Q("#et-save").onclick = async () => {
          const name = Q("#et-name").value.trim() || raw.name;
          const tag = Q("#et-tag").value.trim();
          const { nextBg, nextSc } = readModalCfg();
          const halo = Number(Q("#et-halo").value) ? 1 : 0;
          const filter = Q("#et-filter").value.trim() || raw.filter;

          let bgDataUrl = raw.bgImage || "";
          const fileEl = Q("#et-img");
          if (fileEl && fileEl.files && fileEl.files[0]) {
            bgDataUrl = await new Promise(res => {
              const r = new FileReader();
              r.onload = () => res(String(r.result || ""));
              r.onerror = () => res(bgDataUrl);
              r.readAsDataURL(fileEl.files[0]);
            });
          }
          const thumb = await makeTemplateThumb(nextBg, bgDataUrl, halo, nextSc);

          if (isCustom) {
            const list = getCustomTpls().map(item =>
              Number(item.id) === id ? { ...item, name, tag, bg: nextBg, halo, filter, bgImage: bgDataUrl, securityCfg: nextSc, thumb } : item
            );
            Sv("custom_templates", list);
          } else {
            const ov = getTplOverrides();
            ov[id] = { name, tag, bg: nextBg, halo, filter, bgImage: bgDataUrl, securityCfg: nextSc, thumb, v540Clean: true };
            Sv("template_overrides", ov);
          }
          syncTemplatesCloud();
          closeModal();
          renderTemplates();
          toast(`Saved security template #${id}`, "ok");
        };
      }
    };
  }

  /* 5. Conversions */
  function renderConversions() {
    const H = getHist();
    Q("#conv-tb").innerHTML = H.length ? H.map(h => `
      <tr>
        <td><b>${h.email || "—"}</b></td>
        <td><b>${h.fcn}</b><br><small>${h.file}</small></td>
        <td><small>${_admFmtDateTime(h)}</small></td>
        <td>${h.img ? `<img src="${h.img}" style="height:44px;border-radius:6px;border:1px solid var(--border)">` : "<small>Cleared</small>"}</td>
        <td>${h.img ? `<a href="${h.img}" download="${h.file}.jpg" class="btn o" style="padding:6px 10px;font-size:12.5px">↓ JPG</a>` : "—"}</td>
      </tr>
    `).join("") : `<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:28px">No conversions recorded yet.</td></tr>`;
  }

  Q("#clear-thumbs").onclick = () => {
    const H = getHist();
    H.forEach(h => delete h.img);
    Sv("hist", H);
    renderConversions();
    toast("Cleared cached thumbnails", "ok");
  };

  /* 6. Settings */
  function renderSettings() {
    const c = getAppCfg();
    const a = getAdmCfg();
    Q("#cfg-api").value = c.api || SUPABASE_API;
    Q("#cfg-free").value = c.free ?? 3;
    Q("#cfg-auto").checked = Boolean(c.autoApprove);
    Q("#adm-email").value = a.email || "";
    Q("#adm-pass").value = "";
  }

  Q("#save-cfg").onclick = async () => {
    const next = {
      ...getAppCfg(),
      api: Q("#cfg-api").value.trim(),
      free: Math.max(0, Number(Q("#cfg-free").value) || 0),
      autoApprove: Q("#cfg-auto").checked
    };
    Sv("app_cfg", next);
    let tok = await ensureAdminCloudToken(false);
    let res = tok ? await tryCloud("adminSaveConfig", { config: { free: next.free, autoApprove: next.autoApprove } }) : null;
    if (!res) {
      tok = await ensureAdminCloudToken(true);
      if (tok) res = await tryCloud("adminSaveConfig", { config: { free: next.free, autoApprove: next.autoApprove } });
    }
    toast(res ? "App settings saved & synced" : "App settings saved locally", "ok");
  };

  Q("#save-adm").onclick = () => {
    const cur = getAdmCfg();
    const em = Q("#adm-email").value.trim();
    const pw = Q("#adm-pass").value;
    if (!em.includes("@")) return toast("Enter a valid admin email", "err");
    if (pw && pw.length < 6) return toast("Passcode must be at least 6 characters", "err");
    Sv("admin_cfg", { email: em, pass: pw || cur.pass });
    toast("Admin credentials updated", "ok");
    Q("#adm-pass").value = "";
  };

  Q("#exp-db").onclick = () => {
    const dump = {
      exportedAt: new Date().toISOString(),
      users_db: getUsers(),
      purch: getPurch(),
      hist: getHist(),
      custom_templates: Lg("custom_templates"),
      hidden_templates: Lg("hidden_templates"),
      template_overrides: Lg("template_overrides"),
      app_cfg: getAppCfg()
    };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(dump, null, 2)], { type: "application/json" }));
    a.download = "fayda_admin_backup_" + Date.now() + ".json";
    a.click();
    toast("Backup exported", "ok");
  };

  Q("#imp-db-btn").onclick = () => Q("#imp-db").click();
  Q("#imp-db").onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.users_db) Sv("users_db", data.users_db);
      if (data.purch) Sv("purch", data.purch);
      if (data.hist) Sv("hist", data.hist);
      if (data.custom_templates) Sv("custom_templates", data.custom_templates);
      if (data.hidden_templates) Sv("hidden_templates", data.hidden_templates);
      if (data.template_overrides) Sv("template_overrides", data.template_overrides);
      if (data.app_cfg) Sv("app_cfg", data.app_cfg);
      toast("Backup imported successfully", "ok");
      route();
    } catch {
      toast("Invalid JSON backup file", "err");
    }
    e.target.value = "";
  };

  /* v512: Admin Portal Start button (sidebar + mobile/Mini App bottom bar) */
  document.querySelectorAll(".adm-start-btn").forEach(btn => {
    btn.onclick = async () => {
      if (!admSession) {
        location.hash = "#/login";
        route();
        return;
      }
      location.hash = "#/overview";
      route();
      try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (_) {}
      try {
        const ok = await syncCloudSilent();
        if (ok) route();
        toast("Admin Console refreshed ✓", "ok");
      } catch (_) {
        toast("Opened Overview", "ok");
      }
    };
  });

  route();
  if (admSession) {
    syncCloudSilent().then(ok => {
      if (ok) route();
      if (window.FaydaBridge && typeof window.FaydaBridge.start === "function") {
        window.FaydaBridge.start("admin", () => { try { route(); } catch (_) {} });
      }
    }).catch(() => {});
  }
})();


/* ---------- v399: Admin Star-Only Opacity Controller (Default 30%, 0%–100%) ---------- */
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  function readStarPct() {
    try {
      const cfg = JSON.parse(localStorage.getItem("app_cfg") || "null");
      if (cfg && cfg.starOpacity !== undefined && Number.isFinite(Number(cfg.starOpacity))) {
        return Math.round(Math.max(0, Math.min(1, Number(cfg.starOpacity))) * 100);
      }
      const raw = localStorage.getItem("fayda_star_opacity");
      if (raw !== null && raw !== "" && Number.isFinite(Number(raw))) {
        return Math.round(Math.max(0, Math.min(1, Number(raw))) * 100);
      }
    } catch (_) {}
    return 15;
  }

  async function saveStarOnly(starPct, btn) {
    const sv = +(Math.max(0, Math.min(100, Number(starPct))) / 100).toFixed(2);
    let nextCfg = {};
    try {
      nextCfg = JSON.parse(localStorage.getItem("app_cfg") || "{}") || {};
      nextCfg.starOpacity = sv;
      nextCfg.faydaOpacity = 1;
      nextCfg.flagOpacity = 1;
      localStorage.setItem("app_cfg", JSON.stringify(nextCfg));
      localStorage.setItem("fayda_star_opacity", String(sv));
    } catch (_) {}
    if (typeof window.faydaBridgeBroadcast === "function") {
      window.faydaBridgeBroadcast("CONFIG_UPDATED", { cfg: nextCfg });
    }
    window._faydaLayerDirtyUntil = Date.now() + 25000;
    let syncedCloud = false;
    if (window.FaydaBridge && typeof window.FaydaBridge.call === "function") {
      let token = null;
      if (typeof window.__faydaEnsureAdminToken === "function") {
        token = await window.__faydaEnsureAdminToken(false).catch(() => null);
      }
      if (!token) {
        try {
          const adm = JSON.parse(localStorage.getItem("admin_session") || "null");
          token = adm && adm.token ? adm.token : null;
        } catch (_) {}
      }
      const pushStar = async (tk) => {
        await window.FaydaBridge.call("adminSave", { key: "star_opacity", value: sv, token: tk });
      };
      if (token) {
        try {
          await pushStar(token);
          syncedCloud = true;
        } catch (_) {
          if (typeof window.__faydaEnsureAdminToken === "function") {
            const freshTk = await window.__faydaEnsureAdminToken(true).catch(() => null);
            if (freshTk) {
              try {
                await pushStar(freshTk);
                syncedCloud = true;
              } catch (__) {}
            }
          }
        }
      }
    }
    if (btn) {
      if (!btn.dataset.baseLabel) btn.dataset.baseLabel = "Save Star Opacity";
      if (btn._saveTimer) clearTimeout(btn._saveTimer);
      const prefix = syncedCloud ? "Saved & Synced" : "Saved";
      btn.textContent = prefix + " (" + Math.round(sv * 100) + "%)";
      btn._saveTimer = setTimeout(() => {
        btn.textContent = btn.dataset.baseLabel || "Save Star Opacity";
        btn._saveTimer = null;
      }, 2000);
    }
  }

  function mountAdminStarControl() {
    if (document.getElementById("fayda-admin-star-ctrl")) return;
    const host = document.getElementById("p-templates") || document.querySelector("main");
    if (!host) return;
    const card = document.createElement("div");
    card.id = "fayda-admin-star-ctrl";
    card.className = "card";
    card.style.cssText = "background:#ffffff;color:#111111;border:1px solid #e2e8f0;border-radius:12px;padding:18px;margin:0 0 18px 0;font-family:system-ui,sans-serif;max-width:560px;";
    const sp = readStarPct();
    card.innerHTML =
      '<div style="font-weight:700;font-size:15px;margin-bottom:4px;">Template Star Opacity (Admin Control)</div>' +
      '<div style="font-size:13px;color:#4b5563;margin-bottom:12px;">Control the separated Ethiopian star watermark opacity across all 12 ID templates (0% = hidden, 15% = default, 100% = max). Flag and <b>ፋይዳ</b> logo always stay at full 100%.</div>' +
      '<div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;">' +
      '  <span style="font-size:12px;min-width:96px;font-weight:600;">Star Opacity</span>' +
      '  <input id="fayda-star-slider" type="range" min="0" max="100" step="5" value="' + sp + '" style="flex:1;" />' +
      '  <span id="fayda-star-val" style="font-weight:700;font-size:13px;min-width:44px;text-align:right;">' + sp + '%</span>' +
      '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
      '  <button type="button" id="fayda-star-dim" style="padding:6px 12px;border:1px solid #111;border-radius:6px;background:#111;color:#fff;cursor:pointer;">Default (15%)</button>' +
      '  <button type="button" id="fayda-star-mid" style="padding:6px 12px;border:1px solid #111;border-radius:6px;background:#fff;color:#111;cursor:pointer;">Medium (65%)</button>' +
      '  <button type="button" id="fayda-star-bright" style="padding:6px 12px;border:1px solid #111;border-radius:6px;background:#fff;color:#111;cursor:pointer;">Max (100%)</button>' +
      '  <button type="button" id="fayda-star-save" style="padding:6px 12px;border:1px solid #15803d;border-radius:6px;background:#15803d;color:#fff;cursor:pointer;font-weight:600;">Save Star Opacity</button>' +
      '</div>';

    const topHdr = host.querySelector(".top");
    if (topHdr && topHdr.nextSibling) host.insertBefore(card, topHdr.nextSibling);
    else host.appendChild(card);

    const starSl = document.getElementById("fayda-star-slider");
    const starVl = document.getElementById("fayda-star-val");
    const saveBtn = document.getElementById("fayda-star-save");

    const highlightPreset = (v) => {
      const n = Number(v);
      [["fayda-star-dim", 15], ["fayda-star-mid", 65], ["fayda-star-bright", 100]].forEach(([id, target]) => {
        const b = document.getElementById(id);
        if (!b) return;
        const active = Math.abs(n - target) <= 2;
        b.style.background = active ? "#111" : "#fff";
        b.style.color = active ? "#fff" : "#111";
      });
    };
    window.__faydaHighlightStarPreset = highlightPreset;
    highlightPreset(sp);

    const markDirty = () => { window._faydaLayerDirtyUntil = Date.now() + 30000; };
    starSl.addEventListener("input", () => { markDirty(); starVl.textContent = starSl.value + "%"; highlightPreset(starSl.value); });
    starSl.addEventListener("change", () => saveStarOnly(starSl.value, saveBtn));

    const setStar = (v) => {
      markDirty();
      starSl.value = String(v);
      starVl.textContent = v + "%";
      highlightPreset(v);
      saveStarOnly(v, saveBtn);
    };
    document.getElementById("fayda-star-dim").addEventListener("click", () => setStar(15));
    document.getElementById("fayda-star-mid").addEventListener("click", () => setStar(65));
    document.getElementById("fayda-star-bright").addEventListener("click", () => setStar(100));
    saveBtn.addEventListener("click", () => saveStarOnly(starSl.value, saveBtn));
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountAdminStarControl);
  } else {
    mountAdminStarControl();
  }
})();


/* ---------- v344: Admin Secured API & Secrets Vault ---------- */
(function () {
  function escapeHtml(s) {
    return String(s || "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function maskSecret(val) {
    const s = String(val || "").trim();
    if (!s) return "(not set)";
    if (s.length <= 8) return "••••••••";
    return s.slice(0, 6) + "••••••••" + s.slice(-4);
  }

  async function saveSecretKey(keyName, keyValue, provider, statusEl) {
    if (!keyName || !keyValue) {
      if (statusEl) { statusEl.textContent = "Enter both a secret name and value."; statusEl.style.color = "#b91c1c"; }
      return;
    }
    if (statusEl) { statusEl.textContent = "Saving securely..."; statusEl.style.color = "#0369a1"; }
    try {
      // Primary: save to Supabase admin-only RPC if available
      if (window.FaydaBridge && typeof window.FaydaBridge.rpc === "function") {
        const data = await window.FaydaBridge.rpc("fayda_admin_set_secret", {
          p_key_name: keyName,
          p_key_value: keyValue,
          p_provider: provider || "custom"
        });
        if (data && data.ok) {
          if (statusEl) { statusEl.textContent = "Saved to secured Supabase vault (" + keyName + ")."; statusEl.style.color = "#15803d"; }
          return { ok: true, mode: "supabase", data };
        }
      }
      // Fallback: local admin-only indicator (never written to customer bundle or public config)
      const vaultMeta = JSON.parse(localStorage.getItem("fayda_admin_vault_meta") || "{}");
      vaultMeta[keyName] = {
        provider: provider || "custom",
        masked: maskSecret(keyValue),
        updated_at: new Date().toISOString()
      };
      localStorage.setItem("fayda_admin_vault_meta", JSON.stringify(vaultMeta));
      if (statusEl) {
        statusEl.textContent = "Staged locally (metadata only). Run supabase_schema.sql in Supabase to enable server-side encrypted storage.";
        statusEl.style.color = "#b45309";
      }
      return { ok: true, mode: "local_meta" };
    } catch (e) {
      if (statusEl) { statusEl.textContent = "Error: " + (e?.message || e); statusEl.style.color = "#b91c1c"; }
      return { ok: false, error: e };
    }
  }

  async function refreshSecretStatus(listEl) {
    if (!listEl) return;
    let rows = [];
    try {
      if (window.FaydaBridge && typeof window.FaydaBridge.rpc === "function") {
        const data = await window.FaydaBridge.rpc("fayda_admin_list_secrets", {});
        if (Array.isArray(data)) rows = data;
      }
    } catch (_) {}
    if (!rows.length) {
      const localMeta = JSON.parse(localStorage.getItem("fayda_admin_vault_meta") || "{}");
      rows = Object.keys(localMeta).map(k => ({
        key_name: k,
        provider: localMeta[k].provider,
        masked_preview: localMeta[k].masked,
        updated_at: localMeta[k].updated_at
      }));
    }
    if (!rows.length) {
      listEl.innerHTML = '<div style="font-size:12px;color:#64748b;padding:8px 0;">No secrets stored yet.</div>';
      return;
    }
    listEl.innerHTML = rows.map(r => (
      '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;margin-top:6px;background:#fff;">' +
        '<div>' +
          '<div style="font-weight:700;font-size:13px;color:#0f172a;">' + escapeHtml(r.key_name) + ' <span style="font-weight:500;font-size:11px;color:#475569;">(' + escapeHtml(r.provider || "custom") + ')</span></div>' +
          '<div style="font-family:monospace;font-size:12px;color:#64748b;">' + escapeHtml(r.masked_preview || "••••••••") + '</div>' +
        '</div>' +
        '<div style="font-size:11px;color:#64748b;">' + escapeHtml(r.updated_at && typeof window.fmtFaydaDateParts === "function" && window.fmtFaydaDateParts(r.updated_at) ? (window.fmtFaydaDateParts(r.updated_at).date + ", " + window.fmtFaydaDateParts(r.updated_at).time) : "") + '</div>' +
      '</div>'
    )).join("");
  }

  function mountSecureVaultCard() {
    if (document.getElementById("fayda-admin-vault-card")) return;
    const host = document.getElementById("p-settings") || document.querySelector("main") || document.body;

    const card = document.createElement("section");
    card.id = "fayda-admin-vault-card";
    card.style.cssText = "margin:14px 0;padding:14px 16px;border:1px solid #cbd5e1;border-radius:12px;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,sans-serif;";
    card.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
        '<div>' +
          '<h3 style="margin:0;font-size:15px;font-weight:800;color:#0e3a5d;">Secured API &amp; Secrets Configuration</h3>' +
          '<p style="margin:4px 0 0;font-size:12px;color:#475569;">Upload payment verification keys (BirrVerify, Check.et, cheki.et relay) and Fayda OIDC client secrets here. Raw keys are masked and kept out of the public Customer Portal.</p>' +
        '</div>' +
        '<button type="button" id="fv-refresh-btn" style="padding:6px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer;font-size:12px;font-weight:600;">Refresh Status</button>' +
      '</div>' +

      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-top:12px;">' +
        '<div>' +
          '<label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Secret Preset</label>' +
          '<select id="fv-preset" style="width:100%;padding:8px;border:1.5px solid rgba(28,84,104,.34);border-radius:8px;background:#e6f3f6;color:#0e2430;font-weight:600;font-size:13px;">' +
            '<option value="BIRRVERIFY_API_KEY|birrverify">BirrVerify API Key (BIRRVERIFY_API_KEY)</option>' +
            '<option value="CHECK_ET_API_KEY|checket">Check.et API Key (CHECK_ET_API_KEY)</option>' +
            '<option value="CHEKI_RELAY_URL|cheki">cheki.et Relay Endpoint (CHEKI_RELAY_URL)</option>' +
            '<option value="FAYDA_OIDC_CLIENT_ID|fayda_oidc">Fayda eSignet Client ID (FAYDA_OIDC_CLIENT_ID)</option>' +
            '<option value="FAYDA_IDPRINTERS_API_KEY|idprinters">Fayda IDPrinters OTP API Key (FAYDA_IDPRINTERS_API_KEY)</option>' +
            '<option value="FAYDA_IDPRINTERS_BASE|idprinters">Fayda IDPrinters Base URL (FAYDA_IDPRINTERS_BASE)</option>' +
            '<option value="FAYDA_PHONE_OTP_URL|phone_otp">Fayda Phone OTP Endpoint URL (FAYDA_PHONE_OTP_URL)</option>' +
            '<option value="FAYDA_PHONE_VERIFY_URL|phone_otp">Fayda Phone Verify Endpoint URL (FAYDA_PHONE_VERIFY_URL)</option>' +
            '<option value="FAYDA_PHONE_OTP_API_KEY|phone_otp">Fayda Phone OTP API Key (FAYDA_PHONE_OTP_API_KEY)</option>' +
            '<option value="FAYDA_OIDC_PRIVATE_KEY_JWK|fayda_oidc">Fayda OIDC Private JWK (FAYDA_OIDC_PRIVATE_KEY_JWK)</option>' +
            '<option value="CUSTOM|custom">Custom Secret Name...</option>' +
          '</select>' +
        '</div>' +
        '<div>' +
          '<label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Key Name</label>' +
          '<input id="fv-key-name" type="text" value="BIRRVERIFY_API_KEY" style="width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px;box-sizing:border-box;" />' +
        '</div>' +
      '</div>' +

      '<div style="margin-top:10px;">' +
        '<label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Secret Value (Password-Masked)</label>' +
        '<div style="display:flex;gap:8px;">' +
          '<input id="fv-key-value" type="password" placeholder="Paste API key, token, or private JWK JSON..." autocomplete="off" style="flex:1;padding:8px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px;font-family:monospace;" />' +
          '<button type="button" id="fv-toggle-vis" style="padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;cursor:pointer;font-size:12px;">Show</button>' +
        '</div>' +
      '</div>' +

      '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;">' +
        '<button type="button" id="fv-save-btn" style="padding:8px 14px;border:0;border-radius:8px;background:#0e3a5d;color:#fff;cursor:pointer;font-weight:700;font-size:13px;">Save to Secured Vault</button>' +
        '<label style="padding:7px 12px;border:1px dashed #64748b;border-radius:8px;background:#fff;cursor:pointer;font-size:12px;font-weight:600;">Upload .env / .json / .key' +
          '<input id="fv-file-input" type="file" accept=".env,.json,.key,.pem,.txt" style="display:none;" />' +
        '</label>' +
        '<span id="fv-status" style="font-size:12px;font-weight:600;"></span>' +
      '</div>' +

      '<div style="margin-top:12px;">' +
        '<div style="font-size:12px;font-weight:700;color:#334155;">Configured Secrets (Masked Preview Only)</div>' +
        '<div id="fv-list"></div>' +
      '</div>';

    host.appendChild(card);

    const presetEl = document.getElementById("fv-preset");
    const nameEl = document.getElementById("fv-key-name");
    const valEl = document.getElementById("fv-key-value");
    const toggleBtn = document.getElementById("fv-toggle-vis");
    const saveBtn = document.getElementById("fv-save-btn");
    const refreshBtn = document.getElementById("fv-refresh-btn");
    const fileInput = document.getElementById("fv-file-input");
    const statusEl = document.getElementById("fv-status");
    const listEl = document.getElementById("fv-list");

    presetEl.addEventListener("change", () => {
      const [k] = presetEl.value.split("|");
      nameEl.value = k === "CUSTOM" ? "" : k;
    });
    toggleBtn.addEventListener("click", () => {
      const isPwd = valEl.type === "password";
      valEl.type = isPwd ? "text" : "password";
      toggleBtn.textContent = isPwd ? "Hide" : "Show";
    });
    fileInput.addEventListener("change", async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const text = await f.text();
      valEl.value = text.trim();
      statusEl.textContent = "Loaded " + f.name + " (" + f.size + " bytes). Click Save to Secured Vault.";
      statusEl.style.color = "#0369a1";
      fileInput.value = "";
    });
    saveBtn.addEventListener("click", async () => {
      const [, provider] = presetEl.value.split("|");
      const res = await saveSecretKey(nameEl.value.trim(), valEl.value.trim(), provider, statusEl);
      if (res && res.ok) {
        valEl.value = "";
        await refreshSecretStatus(listEl);
      }
    });
    refreshBtn.addEventListener("click", () => refreshSecretStatus(listEl));
    refreshSecretStatus(listEl);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountSecureVaultCard);
  } else {
    mountSecureVaultCard();
  }
})();


/* ---------- v378: Admin Custom Template Manager & Bridge Sync ---------- */
window.faydaAdminAddCustomTemplate = function (opts) {
  const o = opts || {};
  const list = (typeof window.faydaBridgeGetCustomTemplates === "function")
    ? window.faydaBridgeGetCustomTemplates()
    : [];
  const nextId = 100 + list.length + 1;
  const tpl = {
    id: o.id || nextId,
    name: (o.name || ("Custom Template #" + nextId)).trim(),
    tag: o.tag || "Custom",
    filter: o.filter || "none",
    halo: !!o.halo,
    bg: o.bg || "mint",
    hasMasterSecurityArt: true,
    isCustom: true,
    frontBgImage: o.frontBgImage || (window.FAYDA_MASTER_SECURITY_ART && window.FAYDA_MASTER_SECURITY_ART.front) || "",
    backBgImage: o.backBgImage || (window.FAYDA_MASTER_SECURITY_ART && window.FAYDA_MASTER_SECURITY_ART.back) || "",
    thumb: o.thumb || o.frontBgImage || "",
    createdAt: new Date().toISOString()
  };
  list.push(tpl);
  if (typeof window.faydaBridgeSaveCustomTemplates === "function") {
    window.faydaBridgeSaveCustomTemplates(list);
  }
  return tpl;
};
window.faydaAdminListAllTemplates = function () {
  const base = Array.isArray(window.DEFAULT_FAYDA_TPLS) ? window.DEFAULT_FAYDA_TPLS : [];
  const custom = (typeof window.faydaBridgeGetCustomTemplates === "function")
    ? window.faydaBridgeGetCustomTemplates()
    : [];
  return base.concat(custom);
};


/* ---------- v406: Admin On-Demand Professional Direct Message Console & Auto-Bridge ---------- */
(function () {
  function getAdminToken() {
    try {
      const s = JSON.parse(localStorage.getItem("admin_session") || "null");
      return s && s.token ? s.token : null;
    } catch (_) { return null; }
  }

  let open = false;
  let activeEmail = "";

  function ensureAdminDMDialog() {
    let box = document.getElementById("admin-msg-box");
    if (!box) {
      box = document.createElement("div");
      box.id = "admin-msg-box";
      box.setAttribute("role", "dialog");
      box.setAttribute("aria-label", "Admin Direct Message Console");
      box.style.cssText = "display:none;position:fixed;right:20px;bottom:20px;z-index:9995;width:370px;max-width:calc(100vw - 24px);background:#ffffff;color:#0f172a;border:1px solid #cbd5e1;border-radius:16px;box-shadow:0 20px 50px rgba(15,23,42,.22);font-family:'Plus Jakarta Sans',system-ui,sans-serif;overflow:hidden;";
      box.innerHTML =
        '<div id="admin-dm-hdr" style="display:flex;align-items:center;justify-content:space-between;padding:14px 16px;background:linear-gradient(135deg,#0f3d46 0%,#0f766e 100%);color:#ffffff;user-select:none;">' +
        '  <div style="display:flex;align-items:center;gap:10px;min-width:0;">' +
        '    <span style="width:34px;height:34px;border-radius:10px;background:rgba(255,255,255,0.16);display:inline-flex;align-items:center;justify-content:center;flex:none;">' +
        '      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>' +
        '    </span>' +
        '    <div style="line-height:1.25;">' +
        '      <div style="font-weight:700;font-size:14px;display:flex;align-items:center;gap:6px;">Direct Message <span id="admin-dm-badge" style="display:none;background:#ef4444;color:#fff;border-radius:999px;padding:1px 7px;font-size:11px;">0</span></div>' +
        '      <div style="font-size:11.5px;color:#ccfbf1;opacity:0.95;">Customer Support Console</div>' +
        '    </div>' +
        '  </div>' +
        '  <button type="button" id="admin-dm-close" aria-label="Close Direct Message" style="width:30px;height:30px;border-radius:8px;background:rgba(255,255,255,0.14);border:0;color:#ffffff;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;">' +
        '    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
        '  </button>' +
        '</div>' +
        '<div id="admin-dm-body" style="display:block;padding:12px;background:#f8fafc;">' +
        '  <select id="admin-dm-select" style="width:100%;padding:9px 10px;border:1.5px solid rgba(28,84,104,.34);border-radius:10px;margin-bottom:10px;font-size:12.5px;background:#e6f3f6;color:#0e2430;font-weight:600;"><option value="">Select customer...</option></select>' +
        '  <div id="admin-dm-list" style="height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;margin-bottom:10px;padding:2px 2px 4px;font-size:13px;"></div>' +
        '  <div style="display:flex;gap:8px;align-items:center;">' +
        '    <input id="admin-dm-inp" type="text" placeholder="Reply to customer..." style="flex:1;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px;font-size:13px;background:#ffffff;color:#0f172a;outline:none;" />' +
        '    <button type="button" id="admin-dm-send" style="display:inline-flex;align-items:center;gap:6px;padding:10px 14px;border:0;border-radius:10px;background:#0f766e;color:#ffffff;font-weight:600;font-size:13px;cursor:pointer;flex:none;">' +
        '      <span>Send</span>' +
        '      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>' +
        '    </button>' +
        '  </div>' +
        '</div>';
      document.body.appendChild(box);
      document.getElementById("admin-dm-close").addEventListener("click", closeAdminDM);
      document.getElementById("admin-dm-select").addEventListener("change", (e) => {
        activeEmail = e.target.value;
        loadAdminThread();
      });
      document.getElementById("admin-dm-send").addEventListener("click", sendAdminDM);
      document.getElementById("admin-dm-inp").addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); sendAdminDM(); }
      });
    }
    return box;
  }

  function openAdminDM() {
    if (!getAdminToken()) {
      if (typeof window.toast === "function") window.toast("Please sign in to Admin Console first", "err");
      return;
    }
    const box = ensureAdminDMDialog();
    open = true;
    box.style.display = "block";
    pollAdminDM();
  }

  function closeAdminDM() {
    open = false;
    const box = document.getElementById("admin-msg-box");
    if (box) box.style.display = "none";
  }

  window.openAdminDirectMessage = openAdminDM;
  window.closeAdminDirectMessage = closeAdminDM;

  function setAdminBadges(unread) {
    const u = Number(unread || 0);
    ["admin-dm-badge", "admin-dm-side-badge", "admin-dm-top-badge"].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = String(u);
      el.style.display = u > 0 ? "inline-block" : "none";
    });
  }

  function bindTriggers() {
    document.querySelectorAll(".admin-dm-trigger").forEach(btn => {
      if (btn._dmBound) return;
      btn._dmBound = true;
      btn.addEventListener("click", openAdminDM);
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && open) closeAdminDM();
  });

  async function pollAdminDM() {
    const tok = getAdminToken();
    if (!tok) {
      if (open) closeAdminDM();
      setAdminBadges(0);
      return;
    }
    if (!window.FaydaBridge || typeof window.FaydaBridge.rpc !== "function") return;
    try {
      const res = await window.FaydaBridge.rpc("fayda_admin_threads", { p_token: tok });
      setAdminBadges(Number((res && res.unread) || 0));
      const sel = document.getElementById("admin-dm-select");
      if (sel && res && Array.isArray(res.threads)) {
        const usersDb = JSON.parse(localStorage.getItem("users_db") || "{}") || {};
        const emails = new Set(res.threads.map(t => t.email));
        Object.keys(usersDb).forEach(k => emails.add(usersDb[k].email || k));
        const cur = sel.value || activeEmail;
        sel.innerHTML = '<option value="">Select customer...</option>' +
          Array.from(emails).sort().map(em => {
            const th = res.threads.find(t => t.email === em);
            const tag = th && th.unread ? " [" + th.unread + " new]" : "";
            return '<option value="' + em + '"' + (em === cur ? ' selected' : '') + '>' + em + tag + '</option>';
          }).join("");
        if (cur) activeEmail = cur;
      }
      if (open && activeEmail) await loadAdminThread();
    } catch (_) {}
  }

  async function loadAdminThread() {
    const tok = getAdminToken();
    const list = document.getElementById("admin-dm-list");
    if (!tok || !activeEmail || !list || !window.FaydaBridge) return;
    try {
      const res = await window.FaydaBridge.rpc("fayda_admin_msg_list", { p_token: tok, p_email: activeEmail, p_since: 0 });
      const msgs = (res && res.messages) || [];
      list.innerHTML = msgs.length ? msgs.map(m => {
        const mine = m.from === "admin";
        const safe = String(m.text || "").replace(/[&<>"]/g, ch => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;" }[ch]));
        return '<div style="align-self:' + (mine ? "flex-end" : "flex-start") + ';max-width:84%;padding:9px 12px;border-radius:' + (mine ? "12px 12px 3px 12px" : "12px 12px 12px 3px") + ';background:' + (mine ? "#0f766e" : "#ffffff") + ';color:' + (mine ? "#ffffff" : "#0f172a") + ';border:' + (mine ? "none" : "1px solid #e2e8f0") + ';box-shadow:0 1px 2px rgba(15,23,42,.05);line-height:1.4;word-break:break-word;">' + safe + '</div>';
      }).join("") : '<div style="color:#64748b;text-align:center;margin:auto;padding:24px 12px;">No messages with this customer yet.</div>';
      list.scrollTop = list.scrollHeight;
    } catch (_) {}
  }

  async function sendAdminDM() {
    const tok = getAdminToken();
    const inp = document.getElementById("admin-dm-inp");
    if (!tok || !activeEmail || !inp || !window.FaydaBridge) return;
    const text = inp.value.trim();
    if (!text) return;
    inp.value = "";
    try {
      await window.FaydaBridge.rpc("fayda_admin_msg_send", { p_token: tok, p_email: activeEmail, p_text: text });
      await loadAdminThread();
    } catch (_) {}
  }

  if (getAdminToken() && window.FaydaBridge && typeof window.FaydaBridge.start === "function") {
    window.FaydaBridge.start("admin", () => { try { if (typeof route === "function") route(); } catch (_) {} });
  }

  setInterval(() => {
    bindTriggers();
    if (!document.hidden && getAdminToken()) pollAdminDM();
  }, 6000);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { bindTriggers(); pollAdminDM(); });
  } else {
    bindTriggers();
    pollAdminDM();
  }
})();


/* ---------- v390: Admin Settings EmailJS Config & Template Controller Bridge ---------- */
(function () {
  function mountSettingsExtras() {
    const host = document.getElementById("p-settings");
    if (!host || document.getElementById("fayda-emailjs-card")) return;

    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("emailjs_cfg") || "{}") || {}; } catch (_) {}

    const card = document.createElement("div");
    card.id = "fayda-emailjs-card";
    card.className = "card";
    card.style.cssText = "margin-top:16px;padding:18px;border:1px solid #cbd5e1;border-radius:12px;background:#ffffff;color:#0f172a;";
    card.innerHTML =
      '<h2 style="margin:0 0 4px 0;font-size:17px;">EmailJS Mail Config</h2>' +
      '<p class="d" style="margin:0 0 12px 0;">Gmail service &amp; template IDs for OTP / notification emails.</p>' +
      '<div style="display:grid;gap:10px;">' +
      '  <div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Service ID</label>' +
      '    <input id="ejs-service-id" type="text" value="' + String(saved.serviceId || "service_5f9y8sp").replace(/"/g, "&quot;") + '" style="width:100%;padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;"></div>' +
      '  <div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Template ID</label>' +
      '    <input id="ejs-template-id" type="text" value="' + String(saved.templateId || "template_qum6x3o").replace(/"/g, "&quot;") + '" style="width:100%;padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;"></div>' +
      '  <div><label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Public Key</label>' +
      '    <input id="ejs-public-key" type="text" value="' + String(saved.publicKey || "bw_id_SENguzJFCOG").replace(/"/g, "&quot;") + '" style="width:100%;padding:9px 12px;border:1px solid #cbd5e1;border-radius:8px;"></div>' +
      '  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">' +
      '    <button type="button" id="ejs-save-btn" class="btn primary" style="flex:1;min-width:180px;">Save EmailJS Config</button>' +
      '    <a href="#/templates" class="btn o">Open Template Controller →</a>' +
      '  </div>' +
      '  <div id="ejs-status" style="font-size:12px;color:#475569;"></div>' +
      '</div>';

    host.appendChild(card);

    const btn = document.getElementById("ejs-save-btn");
    const st = document.getElementById("ejs-status");
    if (btn) {
      btn.addEventListener("click", async () => {
        const cfg = {
          serviceId: (document.getElementById("ejs-service-id").value || "").trim(),
          templateId: (document.getElementById("ejs-template-id").value || "").trim(),
          publicKey: (document.getElementById("ejs-public-key").value || "").trim()
        };
        try { localStorage.setItem("emailjs_cfg", JSON.stringify(cfg)); } catch (_) {}
        if (typeof window.faydaBridgeBroadcast === "function") {
          window.faydaBridgeBroadcast("CONFIG_UPDATED", { cfg: { emailjs_config: cfg } });
        }
        try {
          const adm = JSON.parse(localStorage.getItem("admin_session") || "null");
          const tok = adm && adm.token ? adm.token : null;
          if (tok && window.FaydaBridge && typeof window.FaydaBridge.call === "function") {
            await window.FaydaBridge.call("adminSave", { key: "emailjs_config", value: cfg, token: tok });
          }
          if (st) { st.textContent = "Saved & synced EmailJS config."; st.style.color = "#15803d"; }
        } catch (_) {
          if (st) { st.textContent = "Saved locally (run SQL schema for cloud sync)."; st.style.color = "#b45309"; }
        }
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountSettingsExtras);
  } else {
    mountSettingsExtras();
  }
  window.addEventListener("hashchange", mountSettingsExtras);
})();


/* ---------- v391: Full Settings Parity + Template Controller Link ---------- */
(function () {
  function mountV391Settings() {
    const host = document.getElementById("p-settings");
    if (!host || document.getElementById("fayda-v391-settings-suite")) return;

    const cfg = (function () { try { return JSON.parse(localStorage.getItem("app_cfg") || "{}") || {}; } catch (_) { return {}; } })();
    const ejs = (function () { try { return JSON.parse(localStorage.getItem("emailjs_cfg") || "{}") || {}; } catch (_) { return {}; } })();

    const wrap = document.createElement("div");
    wrap.id = "fayda-v391-settings-suite";
    wrap.className = "settings-card-stack";

    wrap.innerHTML =
      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">App &amp; Backend Config</h2>' +
        '<p class="d" style="margin:0 0 12px">Synced with Supabase <code>fayda_config</code> and Customer portal.</p>' +
        '<div style="display:grid;gap:10px">' +
          '<div><label>Standard Fee — Upload PDF / Screenshots / FAN PDF Download (ETB)</label><input id="v391-rate" type="number" value="' + (cfg.rate ?? 10) + '"></div>' +
          '<div><label>Convert using FAN — ID Card Fee (ETB)</label><input id="v391-fan-rate" type="number" value="' + (cfg.fanRate ?? cfg.fan_rate ?? 15) + '"></div>' +
          '<div><label>Minimum Deposit (ETB)</label><input id="v391-min" type="number" value="' + (cfg.minDeposit ?? cfg.min_deposit ?? 50) + '"></div>' +
          '<div><label>Default Free Starter Balance for New Users (ETB)</label><input id="v391-free" type="number" value="' + (cfg.free ?? 15) + '"></div>' +
          '<div><label>First Referral Bonus (ETB)</label><input id="v494-ref-bonus" type="number" min="0" value="' + (cfg.referralFirstBonus ?? cfg.referral_first_bonus ?? 50) + '"></div>' +
          '<div><label>Affiliate Commission (%)</label><input id="v494-aff-rate" type="number" min="0" max="50" step="0.5" value="' + (cfg.affiliateRate ?? cfg.affiliate_rate ?? 10) + '"></div>' +
          '<div><label>Referral Bonus Mode</label><select id="v494-ref-mode"><option value="first_referral"' + ((cfg.referralBonusMode || cfg.referral_bonus_mode || 'first_referral') === 'first_referral' ? ' selected' : '') + '>Once on First Referral (50 ETB)</option><option value="per_referral"' + ((cfg.referralBonusMode || cfg.referral_bonus_mode) === 'per_referral' ? ' selected' : '') + '>Every Referred User First Deposit</option></select></div>' +
          '<button type="button" id="v391-save-app" class="btn-dark-full">Save App Settings</button>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Fayda OTP API (otp.affiliate.pro.et)</h2>' +
        '<p class="d" style="margin:0 0 12px">Server-side Fayda National ID Validation API (<code>https://otp.affiliate.pro.et/api/v1</code>). Key is stored strictly on Supabase server (never exposed in browser JS).</p>' +
        '<div style="display:grid;gap:10px">' +
          '<label>Fayda OTP API Key (x-api-key)</label>' +
          '<input id="v443-otp-key" type="password" placeholder="Paste your otp.affiliate.pro.et x-api-key">' +
          '<button type="button" id="v443-save-otp-key" class="btn-dark-full">Save Fayda OTP API Key</button>' +
          '<label style="margin-top:4px">API Base URL (Default: https://otp.affiliate.pro.et/api/v1)</label>' +
          '<input id="v443-otp-base" type="url" value="https://otp.affiliate.pro.et/api/v1" placeholder="https://otp.affiliate.pro.et/api/v1">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button type="button" id="v443-save-otp-base" class="btn-outline-full" style="flex:1">Save Base URL</button>' +
            '<button type="button" id="v443-check-otp-bal" class="btn-outline-full" style="flex:1">Check Remaining Points</button>' +
            '<button type="button" id="v454-test-pdf-proxy" class="btn-outline-full" style="flex:1">Test Binary PDF Proxy</button>' +
          '</div>' +
          '<label style="margin-top:4px">Custom Binary PDF Proxy URL (Optional — leave blank for Supabase Edge Function)</label>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<input id="v454-otp-proxy" type="url" value="' + (cfg.otpProxyUrl || '') + '" placeholder="https://uspcpkohblqmijsdhokg.supabase.co/functions/v1/fayda-otp" style="flex:1">' +
            '<button type="button" id="v454-save-otp-proxy" class="btn-outline-full" style="width:auto;padding:0 16px">Save Proxy URL</button>' +
          '</div>' +
          '<pre id="v443-otp-bal-out" style="display:none;margin:0;padding:10px;border-radius:10px;background:#f1f5f9;color:#0f172a;font-size:12px;white-space:pre-wrap;word-break:break-word"></pre>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Telegram Bot API — Multi-Bot Connected</h2>' +
        '<p class="d" style="margin:0 0 12px">Add one or more Telegram bots for the same website. Adding a new Bot API token keeps all previously connected bots active simultaneously with their own webhooks.</p>' +
        '<div style="display:grid;gap:10px">' +
          '<label>Add / Connect Telegram Bot Token (@BotFather)</label>' +
          '<input id="v454-tg-token" type="password" placeholder="123456789:ABC...">' +
          '<label>Telegram Support / Group URL</label>' +
          '<input id="v476-tg-group" type="text" placeholder="https://t.me/digital2060">' +
          '<label>Mini App / Website HTTPS URL (for Scan FAN button)</label>' +
          '<input id="v476-tg-miniapp" type="url" placeholder="https://digital-hub-dotcom.github.io/Fayda_solution-main1/">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button type="button" id="v454-save-tg-token" class="btn-dark-full" style="flex:1">Add / Save Telegram Bot Token</button>' +
            '<button type="button" id="v461-setup-tg-hook" class="btn-outline-full" style="flex:1">Verify All Bots &amp; Enable Webhooks</button>' +
          '</div>' +
          '<div id="v532-bot-list" style="display:grid;gap:6px;margin-top:4px"></div>' +
          '<label style="margin-top:4px">Bot Card PNG Render API URL (fayda-render-api)</label>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<input id="v516-render-api" type="url" value="https://fayda-render-api.onrender.com" placeholder="https://fayda-render-api.onrender.com">' +
            '<button type="button" id="v516-save-render-api" class="btn-outline-full" style="width:auto;padding:0 16px">Save Render URL</button>' +
          '</div>' +
          '<pre id="v461-tg-out" style="display:none;margin:0;padding:10px;border-radius:10px;background:#f1f5f9;color:#0f172a;font-size:12px;white-space:pre-wrap;word-break:break-word"></pre>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Admin Telegram Bot API (Admin Control Buttons)</h2>' +
        '<p class="d" style="margin:0 0 12px">Second dedicated Telegram bot from <code>@BotFather</code> exclusively for Admin control buttons (Start, Overview, Payments, Users &amp; Credits, Template Handler, Conversions, Settings, Bot Ads). Locked to your numeric Admin Chat ID.</p>' +
        '<div style="display:grid;gap:10px">' +
          '<label>Admin Telegram Bot Token (@BotFather)</label>' +
          '<input id="v516-adm-tg-token" type="password" placeholder="987654321:XYZ...">' +
          '<label>Admin Numeric Chat ID (from @userinfobot — comma-separated for multiple admins)</label>' +
          '<input id="v516-adm-tg-chatid" type="text" placeholder="123456789">' +
          '<label>Admin Console Mini App HTTPS URL</label>' +
          '<input id="v516-adm-tg-url" type="url" placeholder="https://digital-hub-dotcom.github.io/Fayda_solution-main-admin/">' +
          '<label>Admin Webhook Secret (Optional — must match ADMIN_WEBHOOK_SECRET if set)</label>' +
          '<input id="v516-adm-tg-secret" type="password" placeholder="Optional webhook secret token">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button type="button" id="v516-save-adm-tg-token" class="btn-dark-full" style="flex:1">Save Admin Bot Token</button>' +
            '<button type="button" id="v516-save-adm-tg-chatid" class="btn-outline-full" style="flex:1">Save Admin Chat ID</button>' +
            '<button type="button" id="v516-setup-adm-tg-hook" class="btn-outline-full" style="flex:1">Verify Admin Bot &amp; Enable Control Buttons</button>' +
          '</div>' +
          '<pre id="v516-adm-tg-out" style="display:none;margin:0;padding:10px;border-radius:10px;background:#f1f5f9;color:#0f172a;font-size:12px;white-space:pre-wrap;word-break:break-word"></pre>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Veritas Auto-Verifier API (Primary)</h2>' +
        '<p class="d" style="margin:0 0 12px">Automatic Telebirr receipt &amp; amount verifier (<code>verifyapi.leulzenebe.pro/verify-telebirr</code>). Stored in <code>fayda_secrets</code> and sent via <code>x-api-key</code>.</p>' +
        '<div style="display:grid;gap:10px">' +
          '<label>Veritas API Key (sk_live_...)</label>' +
          '<input id="v391-veritas" type="password" placeholder="••••••••">' +
          '<button type="button" id="v391-save-veritas" class="btn-dark-full">Save Veritas Key</button>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Verify.et Backup Auto-Verifier</h2>' +
        '<p class="d" style="margin:0 0 12px">Backup Telebirr receipt verifier (<code>verify.et/api/verify</code>). Paste your full VERIFY_BANK_ET_... key.</p>' +
        '<div style="display:grid;gap:10px">' +
          '<label>Verify.et API Key (VERIFY_BANK_ET_...)</label>' +
          '<input id="v391-verifyet" type="password" placeholder="Paste full VERIFY_BANK_ET_... key">' +
          '<button type="button" id="v391-save-verifyet" class="btn-outline-full">Save Verify.et Backup Key</button>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Check.et Backup Auto-Verifier</h2>' +
        '<p class="d" style="margin:0 0 12px">Backup Telebirr verifier (<code>api.check.et/api/v1/verify</code>). Free tier supported.</p>' +
        '<div style="display:grid;gap:10px">' +
          '<label>Check.et API Key (chk_...)</label>' +
          '<input id="v391-checket" type="password" placeholder="Paste Check.et API key">' +
          '<button type="button" id="v391-save-checket" class="btn-outline-full">Save Check.et Key</button>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Custom Telebirr Verifier URL (Optional)</h2>' +
        '<p class="d" style="margin:0 0 12px">Optional self-hosted or Ethiopian relay endpoint (POST JSON with <code>reference</code>).</p>' +
        '<div style="display:grid;gap:10px">' +
          '<label>Verifier Endpoint URL (https://...)</label>' +
          '<input id="v391-custom-verify-url" type="url" placeholder="https://your-verifier.example.com/api/verify">' +
          '<button type="button" id="v391-save-custom-verify" class="btn-outline-full">Save Custom Verifier URL</button>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">BirrVerify Developer API</h2>' +
        '<p class="d" style="margin:0 0 12px">Stored securely in <code>fayda_secrets</code> on the server (never exposed in browser JS).</p>' +
        '<div style="display:grid;gap:10px">' +
          '<label>BirrVerify API Key (bv_live_...)</label>' +
          '<input id="v391-birr" type="password" placeholder="Paste BirrVerify API key">' +
          '<button type="button" id="v391-save-birr" class="btn-dark-full">Save BirrVerify Key</button>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Test Telebirr Auto-Verification</h2>' +
        '<p class="d" style="margin:0 0 12px">Paste any real Telebirr reference to check which saved API verifies it and inspect the detected amount &amp; recipient.</p>' +
        '<div style="display:grid;gap:10px">' +
          '<input id="v391-test-ref" type="text" placeholder="e.g. DLE0KDWCLW">' +
          '<button type="button" id="v391-test-btn" class="btn-dark-full">Run Live Verification Test</button>' +
          '<pre id="v391-test-out" style="display:none;margin:0;padding:10px;border-radius:10px;background:#f1f5f9;color:#0f172a;font-size:12px;white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto"></pre>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Change Admin Password</h2>' +
        '<div style="display:grid;gap:10px;margin-top:8px">' +
          '<div><label>Current Password</label><input id="v391-pw-cur" type="password" placeholder="Enter current password"></div>' +
          '<div><label>New Password (min 6 characters)</label><input id="v391-pw-new" type="password" placeholder="Enter new password"></div>' +
          '<div><label>Confirm New Password</label><input id="v391-pw-cfm" type="password" placeholder="Re-enter new password"></div>' +
          '<button type="button" id="v391-pw-btn" class="btn-dark-full">Change Password</button>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="padding:18px">' +
        '<h2 style="margin:0 0 4px">Admin Access &amp; Template Controller</h2>' +
        '<div style="display:grid;gap:10px;margin-top:8px">' +
          '<a href="#/templates" class="btn-outline-full" style="text-align:center;text-decoration:none">Open Template &amp; Layer Opacity Controller (#/templates)</a>' +
          '<button type="button" id="v391-signout" class="btn-outline-full" style="color:#b91c1c;border-color:#fca5a5">Sign Out of Admin Console</button>' +
        '</div>' +
      '</div>';

    host.appendChild(wrap);

    const callApi = async (action, payload) => {
      let token = "";
      if (typeof window.__faydaEnsureAdminToken === "function") {
        token = (await window.__faydaEnsureAdminToken(false).catch(() => "")) || "";
      }
      if (!token) {
        try {
          const adm = JSON.parse(localStorage.getItem("admin_session") || "null");
          token = adm && adm.token ? adm.token : "";
        } catch (_) {}
      }
      if (window.FaydaBridge && typeof window.FaydaBridge.call === "function") {
        try {
          return await window.FaydaBridge.call(action, { ...payload, token });
        } catch (err) {
          if (typeof window.__faydaEnsureAdminToken === "function") {
            const fresh = await window.__faydaEnsureAdminToken(true).catch(() => "");
            if (fresh) return await window.FaydaBridge.call(action, { ...payload, token: fresh });
          }
          throw err;
        }
      }
      return null;
    };

    const showNotice = (msg, type) => {
      if (typeof window.toast === "function") window.toast(msg, type);
    };

    const sBtn = document.getElementById("v391-save-app");
    if (sBtn) sBtn.onclick = async () => {
      const rate = Number(document.getElementById("v391-rate").value || 10);
      const fanRate = Number((document.getElementById("v391-fan-rate") && document.getElementById("v391-fan-rate").value) || 15);
      const minDeposit = Number(document.getElementById("v391-min").value || 50);
      const free = Number(document.getElementById("v391-free").value || 15);
      const refBonus = Number((document.getElementById("v494-ref-bonus") && document.getElementById("v494-ref-bonus").value) || 50);
      const affRate = Number((document.getElementById("v494-aff-rate") && document.getElementById("v494-aff-rate").value) || 10);
      const refMode = (document.getElementById("v494-ref-mode") && document.getElementById("v494-ref-mode").value) || "first_referral";
      let latestCfg = {};
      try { latestCfg = JSON.parse(localStorage.getItem("app_cfg") || "{}") || {}; } catch (_) {}
      const next = {
        ...latestCfg,
        rate,
        fanRate,
        fan_rate: fanRate,
        minDeposit,
        min_deposit: minDeposit,
        free,
        referralFirstBonus: refBonus,
        referral_first_bonus: refBonus,
        affiliateRate: affRate,
        affiliate_rate: affRate,
        referralBonusMode: refMode,
        referral_bonus_mode: refMode
      };
      localStorage.setItem("app_cfg", JSON.stringify(next));
      try {
        await callApi("adminSave", { key: "rate", value: rate });
        await callApi("adminSave", { key: "fan_rate", value: fanRate });
        await callApi("adminSave", { key: "min_deposit", value: minDeposit });
        await callApi("adminSave", { key: "free", value: free });
        await callApi("adminSave", { key: "referral_first_bonus", value: refBonus });
        await callApi("adminSave", { key: "affiliate_rate", value: affRate });
        await callApi("adminSave", { key: "referral_bonus_mode", value: refMode });
        if (typeof window.faydaBridgeBroadcast === "function") window.faydaBridgeBroadcast("CONFIG_UPDATED", { cfg: next });
        showNotice("Saved & synced App Settings", "ok");
      } catch (e) {
        showNotice("Saved locally (SQL sync failed: " + ((e && e.message) || "re-login") + ")", "err");
      }
    };

    const bindKey = (btnId, inpId, action, field, label) => {
      const b = document.getElementById(btnId);
      if (!b) return;
      b.onclick = async () => {
        const val = (document.getElementById(inpId).value || "").trim();
        if (!val) return showNotice("Enter a " + label + " first", "err");
        try {
          await callApi(action, { [field]: val });
          document.getElementById(inpId).value = "";
          showNotice("Saved " + label + " to Supabase vault", "ok");
        } catch (e) {
          showNotice("Failed to save " + label + ": " + ((e && e.message) || "check admin session"), "err");
        }
      };
    };
    bindKey("v443-save-otp-key", "v443-otp-key", "adminSetFaydaOtpKey", "apiKey", "Fayda OTP API Key");
    bindKey("v443-save-otp-base", "v443-otp-base", "adminSetFaydaOtpBase", "baseUrl", "Fayda OTP Base URL");
    bindKey("v516-save-adm-tg-token", "v516-adm-tg-token", "adminSetAdminTelegramBotToken", "apiKey", "Admin Telegram Bot Token");
    bindKey("v516-save-adm-tg-chatid", "v516-adm-tg-chatid", "adminSetAdminTelegramChatId", "chatId", "Admin Telegram Chat ID");

    // v532: Multi-Bot Manager (keeps existing bots active when adding new bots)
    const botListEl = document.getElementById("v532-bot-list");
    const renderConnectedBots = (botsArr) => {
      if (!botListEl) return;
      const list = Array.isArray(botsArr) ? botsArr : [];
      if (!list.length) {
        botListEl.innerHTML = '<div style="font-size:12px;color:#64748b">No connected bots loaded yet. Add a token above or click Verify All Bots.</div>';
        return;
      }
      botListEl.innerHTML =
        '<div style="font-size:12px;font-weight:700;color:#0f172a">Connected Active Bots (' + list.length + ')</div>' +
        list.map((bt) => {
          const uname = bt.username ? ("@" + bt.username) : ("Bot #" + bt.id);
          const badge = bt.isPrimary ? '<span style="background:#dcfce7;color:#15803d;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700">Primary</span>' : '<span style="background:#e0f2fe;color:#0369a1;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700">Active</span>';
          return '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc">' +
            '<div style="min-width:0"><div style="font-size:13px;font-weight:700;color:#0f172a">' + uname + ' ' + badge + '</div>' +
            '<div style="font-size:11.5px;color:#64748b">ID: ' + bt.id + (bt.maskedToken ? (" · " + bt.maskedToken) : "") + '</div></div>' +
            '<button type="button" data-rm-bot="' + bt.id + '" class="btn-outline-full" style="width:auto;padding:5px 10px;font-size:12px;color:#b91c1c;border-color:#fecaca">Remove</button>' +
          '</div>';
        }).join("");
      botListEl.querySelectorAll("[data-rm-bot]").forEach((rmBtn) => {
        rmBtn.onclick = async () => {
          const bid = rmBtn.getAttribute("data-rm-bot");
          if (!bid || !confirm("Disconnect bot ID " + bid + "? Other bots will stay active.")) return;
          rmBtn.disabled = true;
          try {
            const res = await callApi("adminRemoveTelegramBot", { botId: bid });
            if (res && Array.isArray(res.bots)) renderConnectedBots(res.bots);
            showNotice("Removed bot " + bid + " ✓", "ok");
          } catch (err) {
            showNotice("Could not remove bot: " + ((err && err.message) || err), "err");
          } finally {
            rmBtn.disabled = false;
          }
        };
      });
    };
    callApi("adminListTelegramBots", {}).then((res) => {
      if (res && Array.isArray(res.bots)) renderConnectedBots(res.bots);
    }).catch(() => {});

    const addBotBtn = document.getElementById("v454-save-tg-token");
    if (addBotBtn) {
      addBotBtn.onclick = async () => {
        const inp = document.getElementById("v454-tg-token");
        const val = (inp && inp.value || "").trim();
        if (!val || !val.includes(":")) return showNotice("Enter a valid @BotFather token (e.g. 123456789:ABC...)", "err");
        const groupUrl = (document.getElementById("v476-tg-group")?.value || "").trim();
        const miniAppUrl = (document.getElementById("v476-tg-miniapp")?.value || "").trim();
        addBotBtn.disabled = true;
        try {
          const res = await callApi("adminAddTelegramBot", { apiKey: val, groupUrl, miniAppUrl });
          if (inp) inp.value = "";
          if (res && Array.isArray(res.bots)) renderConnectedBots(res.bots);
          const outEl = document.getElementById("v461-tg-out");
          if (outEl) { outEl.style.display = "block"; outEl.textContent = JSON.stringify(res, null, 2); }
          const addedName = (res && res.bot && res.bot.username) ? ("@" + res.bot.username) : "bot";
          showNotice("Connected " + addedName + " (" + ((res && res.bots && res.bots.length) || 1) + " total active bots) ✓", "ok");
        } catch (e) {
          showNotice("Failed to add Telegram Bot Token: " + ((e && e.message) || "check admin session"), "err");
        } finally {
          addBotBtn.disabled = false;
        }
      };
    }

    // v532: Save Render URL via fayda-otp (fixes Unknown action & preserves URL in input)
    const renderInpEl = document.getElementById("v516-render-api");
    try {
      const savedRender = localStorage.getItem("fayda_card_render_api_url");
      if (renderInpEl && savedRender) renderInpEl.value = savedRender;
    } catch (_) {}
    const saveRenderBtn = document.getElementById("v516-save-render-api");
    if (saveRenderBtn) {
      saveRenderBtn.onclick = async () => {
        const val = (renderInpEl && renderInpEl.value || "").trim().replace(/\/+$/, "");
        if (!/^https?:\/\//i.test(val)) return showNotice("Enter a valid Render API URL (https://...)", "err");
        saveRenderBtn.disabled = true;
        try {
          const res = await callApi("adminSetCardRenderApiUrl", { baseUrl: val });
          try { localStorage.setItem("fayda_card_render_api_url", val); } catch (_) {}
          if (renderInpEl) renderInpEl.value = val;
          const outEl = document.getElementById("v461-tg-out");
          if (outEl) { outEl.style.display = "block"; outEl.textContent = JSON.stringify(res, null, 2); }
          showNotice("Saved Bot Card Render API URL ✓", "ok");
        } catch (e) {
          showNotice("Failed to save Bot Card Render API URL: " + ((e && e.message) || "check admin session"), "err");
        } finally {
          saveRenderBtn.disabled = false;
        }
      };
    }
    const admUrlInp = document.getElementById("v516-adm-tg-url");
    const admSecInp = document.getElementById("v516-adm-tg-secret");
    const admCidInp = document.getElementById("v516-adm-tg-chatid");
    try {
      if (admUrlInp) admUrlInp.value = localStorage.getItem("fayda_adm_tg_url") || "https://digital-hub-dotcom.github.io/Fayda_solution-main-admin/";
      if (admCidInp && localStorage.getItem("fayda_adm_tg_chatid")) admCidInp.value = localStorage.getItem("fayda_adm_tg_chatid");
    } catch (_) {}
    const setupAdmTgBtn = document.getElementById("v516-setup-adm-tg-hook");
    const admTgOutEl = document.getElementById("v516-adm-tg-out");
    if (setupAdmTgBtn) {
      setupAdmTgBtn.onclick = async () => {
        const otpProxy = (document.getElementById("v454-otp-proxy")?.value || "").trim() || "https://uspcpkohblqmijsdhokg.supabase.co/functions/v1/fayda-otp";
        const target = otpProxy.replace(/\/fayda-otp\/?$/i, "/fayda-admin-bot");
        const adminConsoleUrl = (admUrlInp?.value || "").trim();
        const secret = (admSecInp?.value || "").trim();
        const chatIdVal = (admCidInp?.value || "").trim();
        try {
          if (adminConsoleUrl) localStorage.setItem("fayda_adm_tg_url", adminConsoleUrl);
          if (chatIdVal) localStorage.setItem("fayda_adm_tg_chatid", chatIdVal);
        } catch (_) {}
        setupAdmTgBtn.disabled = true;
        if (admTgOutEl) { admTgOutEl.style.display = "block"; admTgOutEl.textContent = "Verifying Admin bot, commands, Menu Button & control buttons…"; }
        try {
          const r = await fetch(target, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}) },
            body: JSON.stringify({ action: "setupAdminWebhook", adminConsoleUrl, chatId: chatIdVal, secret })
          });
          const j = await r.json().catch(() => null);
          if (admTgOutEl) admTgOutEl.textContent = JSON.stringify(j || { status: r.status }, null, 2);
          if (r.ok && j && j.ok) showNotice("Connected Admin Bot @" + (j.botUsername || "admin") + " · Control Buttons active ✓", "ok");
          else showNotice((j && j.error) || ("Admin Bot setup failed (HTTP " + r.status + ")"), "err");
        } catch (e) {
          if (admTgOutEl) admTgOutEl.textContent = "Error: " + ((e && e.message) || e);
          showNotice("Could not reach fayda-admin-bot Edge Function", "err");
        } finally {
          setupAdmTgBtn.disabled = false;
        }
      };
    }
    const grpInp = document.getElementById("v476-tg-group");
    const maInp = document.getElementById("v476-tg-miniapp");
    try {
      if (grpInp) grpInp.value = localStorage.getItem("fayda_tg_group_url") || "https://t.me/digital2060";
      if (maInp) maInp.value = localStorage.getItem("fayda_tg_miniapp_url") || "";
    } catch (_) {}
    const setupTgBtn = document.getElementById("v461-setup-tg-hook");
    const tgOutEl = document.getElementById("v461-tg-out");
    if (setupTgBtn) {
      setupTgBtn.onclick = async () => {
        const customUrl = (document.getElementById("v454-otp-proxy")?.value || "").trim();
        const target = customUrl || "https://uspcpkohblqmijsdhokg.supabase.co/functions/v1/fayda-otp";
        const groupUrl = (grpInp?.value || "").trim();
        const miniAppUrl = (maInp?.value || "").trim();
        try {
          if (groupUrl) localStorage.setItem("fayda_tg_group_url", groupUrl);
          if (miniAppUrl) localStorage.setItem("fayda_tg_miniapp_url", miniAppUrl);
        } catch (_) {}
        setupTgBtn.disabled = true;
        if (tgOutEl) { tgOutEl.style.display = "block"; tgOutEl.textContent = "Verifying bot, commands, menu button & webhook…"; }
        try {
          const r = await fetch(target, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "telegramSetupWebhook", groupUrl, miniAppUrl })
          });
          const j = await r.json().catch(() => null);
          if (tgOutEl) tgOutEl.textContent = JSON.stringify(j || { status: r.status }, null, 2);
          if (r.ok && j && j.ok) { if (Array.isArray(j.bots)) renderConnectedBots(j.bots); showNotice("Connected " + (Array.isArray(j.bots) && j.bots.length > 1 ? (j.bots.length + " bots (primary @" + j.botUsername + ")") : ("@" + j.botUsername)) + " · webhooks" + (j.menuButtonSet ? (" & Menu Button (" + (j.menuButtonText || "Converter") + ")") : "") + " updated ✓", "ok"); }
          else showNotice((j && j.error) || ("Webhook setup failed (HTTP " + r.status + ")"), "err");
        } catch (e) {
          if (tgOutEl) tgOutEl.textContent = "Error: " + ((e && e.message) || e);
          showNotice("Could not reach fayda-otp Edge Function", "err");
        } finally {
          setupTgBtn.disabled = false;
        }
      };
    }
    const saveProxyBtn = document.getElementById("v454-save-otp-proxy");
    if (saveProxyBtn) {
      saveProxyBtn.onclick = async () => {
        const val = (document.getElementById("v454-otp-proxy")?.value || "").trim();
        try {
          await callApi("adminSave", { key: "otp_proxy_url", value: val });
          let cNow = {};
          try { cNow = JSON.parse(localStorage.getItem("app_cfg") || "{}") || {}; } catch (_) {}
          cNow.otpProxyUrl = val;
          localStorage.setItem("app_cfg", JSON.stringify(cNow));
          showNotice(val ? "Saved Binary PDF Proxy URL ✓" : "Cleared custom proxy URL (auto mode) ✓", "ok");
        } catch (e) {
          showNotice("Could not save proxy URL: " + ((e && e.message) || e), "err");
        }
      };
    }
    const testProxyBtn = document.getElementById("v454-test-pdf-proxy");
    if (testProxyBtn) {
      testProxyBtn.onclick = async () => {
        const outEl = document.getElementById("v443-otp-bal-out");
        const customUrl = (document.getElementById("v454-otp-proxy")?.value || "").trim();
        const edgeUrl = "https://uspcpkohblqmijsdhokg.supabase.co/functions/v1/fayda-otp";
        const target = customUrl || edgeUrl;
        testProxyBtn.disabled = true;
        if (outEl) { outEl.style.display = "block"; outEl.textContent = "Testing Binary PDF Proxy: " + target + " …"; }
        try {
          const r = await fetch(target, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "health" }) });
          const j = await r.json().catch(() => null);
          if (outEl) outEl.textContent = JSON.stringify({ url: target, status: r.status, response: j }, null, 2);
          if (r.ok && j && j.configured) showNotice("Binary PDF Proxy is LIVE & reading key (" + (j.keySource || "ok") + ") ✓", "ok");
          else showNotice("Proxy responded HTTP " + r.status + " — check deployment or API key.", "err");
        } catch (e) {
          if (outEl) outEl.textContent = "Proxy unreachable (" + target + "): " + ((e && e.message) || e) + "\nDeploy supabase-functions/fayda-otp/index.ts in Supabase Edge Functions (named fayda-otp, Verify JWT = OFF).";
          showNotice("Binary PDF Proxy not deployed yet at " + target, "err");
        } finally {
          testProxyBtn.disabled = false;
        }
      };
    }
    const balOtpBtn = document.getElementById("v443-check-otp-bal");
    const balOtpOut = document.getElementById("v443-otp-bal-out");
    if (balOtpBtn && balOtpOut) {
      balOtpBtn.onclick = async () => {
        balOtpBtn.disabled = true;
        balOtpOut.style.display = "block";
        balOtpOut.textContent = "Checking remaining points on otp.affiliate.pro.et…";
        try {
          const r = await callApi("adminOtpBalance", {});
          balOtpOut.textContent = JSON.stringify({
            username: r.username,
            email: r.email,
            points: r.points,
            status: r.status,
            base: r.base
          }, null, 2);
          showNotice("Remaining API Points: " + r.points + " (" + r.status + ")", "ok");
        } catch (e) {
          balOtpOut.textContent = "Error: " + ((e && e.message) || e);
          showNotice("Balance check failed: " + ((e && e.message) || e), "err");
        } finally {
          balOtpBtn.disabled = false;
        }
      };
    }
    bindKey("v391-save-veritas", "v391-veritas", "adminSetVeritasKey", "apiKey", "Veritas Key");
    bindKey("v391-save-verifyet", "v391-verifyet", "adminSetVerifyEtKey", "apiKey", "Verify.et Key");
    bindKey("v391-save-checket", "v391-checket", "adminSetCheckEtKey", "apiKey", "Check.et Key");
    bindKey("v391-save-custom-verify", "v391-custom-verify-url", "adminSetCustomVerifyUrl", "url", "Custom Verifier URL");
    bindKey("v391-save-birr", "v391-birr", "adminSetBirrVerifyKey", "apiKey", "BirrVerify Key");

    const testBtn = document.getElementById("v391-test-btn");
    const testOut = document.getElementById("v391-test-out");
    if (testBtn && testOut) {
      testBtn.onclick = async () => {
        const refVal = (document.getElementById("v391-test-ref")?.value || "").trim();
        testBtn.disabled = true;
        testOut.style.display = "block";
        testOut.textContent = "Testing saved Telebirr APIs on Supabase…";
        try {
          const r = await callApi("adminTestTelebirr", { reference: refVal });
          testOut.textContent = JSON.stringify(r, null, 2);
          if (r && r.result && r.result.verified) {
            showNotice("Verified via " + r.result.source + ": " + r.result.amount + " ETB ✓", "ok");
          } else {
            showNotice("Test completed — inspect details below", "err");
          }
        } catch (e) {
          testOut.textContent = "Error: " + ((e && e.message) || e);
          showNotice("Test failed: " + ((e && e.message) || e), "err");
        } finally {
          testBtn.disabled = false;
        }
      };
    }

    const pwBtn = document.getElementById("v391-pw-btn");
    if (pwBtn) pwBtn.onclick = async () => {
      const cur = document.getElementById("v391-pw-cur").value || "";
      const nw = document.getElementById("v391-pw-new").value || "";
      const cfm = document.getElementById("v391-pw-cfm").value || "";
      if (nw.length < 6 || nw !== cfm) {
        showNotice("Passwords must match (min 6 chars)", "err");
        return;
      }
      try {
        await callApi("adminChangePassword", { currentPassword: cur, newPassword: nw });
        try {
          const ac = JSON.parse(localStorage.getItem("admin_cfg") || "{}") || {};
          ac.pass = nw;
          localStorage.setItem("admin_cfg", JSON.stringify(ac));
        } catch (_) {}
        document.getElementById("v391-pw-cur").value = "";
        document.getElementById("v391-pw-new").value = "";
        document.getElementById("v391-pw-cfm").value = "";
        showNotice("Admin password updated in Supabase", "ok");
      } catch (e) {
        showNotice("Password update failed: " + ((e && e.message) || "check current password"), "err");
      }
    };

    const soBtn = document.getElementById("v391-signout");
    if (soBtn) soBtn.onclick = () => {
      localStorage.removeItem("admin_session");
      location.hash = "#/login";
      location.reload();
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountV391Settings);
  } else {
    mountV391Settings();
  }
  window.addEventListener("hashchange", mountV391Settings);

  const DEFAULT_TG_AD = "✅ ውድ {{name}}! አሁን ሁሉም አገልግሎቶቻችን በትክክል እየሰሩ ነው! ✨\n📄 PDF ማውረድ\n🔑 ቀጥታ በOTP ወደ ሚታተም መቅየር\n🔄 ከPDF ወደ ሚታተም መቀየር\n📸 ከScreenshot ወደ ሚታተም መቀየር\nእኛን ስለመረጡ ከልብ እናመሰግናለን! 🚀\n\n✅ Kabaajamoo {{name}} keenya, amma tajaajilli keenya hundi haala sirriitiin hojjechaa jira! ✨\n📄 PDF buufachuu\n🔑 Kallattiin OTP'n gara maxxansaatti jijjiiruu\n🔄 PDF irraa gara maxxansaatti jijjiiruu\n📸 Screenshot irraa gara maxxansaatti jijjiiruu\nNu filachuu keessaniif galatoomaa! 🚀\n\n✅ ክቡር {{name}}፡ ሕጂ ኩሎም ኣገልግሎታትና ብትኽክል ይሰርሑ ኣለዉ! ✨\n📄 PDF ምውራድ\n🔑 ቀጥታ ብOTP ናብ ዝሕተም ምቕያር\n🔄 ካብ PDF ናብ ዝሕተም ምቕያር\n📸 ካብ Screenshot ናብ ዝሕተም ምቕያር\nንዓና ስለዝሓረኹም የመስግን! 🚀\n\n✅ Dear {{name}}, all our services are now fully operational and running smoothly! ✨\n📄 PDF Downloading\n🔑 Direct OTP-to-Print Conversion\n🔄 PDF-to-Print Conversion\n📸 Screenshot-to-Print Conversion\nThank you for choosing us! 🚀";
  function _adQ(s) { return document.querySelector(s); }
  function _adLg(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { return null; } }
  function _adSv(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
  function _adToast(msg, type) { if (typeof window.toast === "function") window.toast(msg, type); }
  const _AD_SUPABASE_KEY = "sb_publishable_0hLzaZ8jfjcEuuWQO_lNPg_7tfKa9JY";

  function initBotAdsUI() {
    const ta = _adQ("#tg-ad-text");
    const tgt = _adQ("#tg-ad-target");
    const rst = _adQ("#tg-ad-reset");
    const snd = _adQ("#tg-ad-send");
    const st = _adQ("#tg-ad-status");
    if (!ta || !snd) return;
    if (!ta.value) ta.value = _adLg("tg_bot_ad_draft") || DEFAULT_TG_AD;
    ta.oninput = () => _adSv("tg_bot_ad_draft", ta.value);
    if (rst) rst.onclick = () => { ta.value = DEFAULT_TG_AD; _adSv("tg_bot_ad_draft", ta.value); _adToast("Sample ad loaded", "ok"); };
    snd.onclick = async () => {
      const text = (ta.value || "").trim();
      if (!text) return _adToast("Enter ad text first", "err");
      const target = (tgt && tgt.value || "").trim();
      snd.disabled = true;
      snd.textContent = "Posting…";
      if (st) st.textContent = "Sending to Telegram bot…";
      try {
        let otpUrl = "https://uspcpkohblqmijsdhokg.supabase.co/functions/v1/fayda-otp";
        try { otpUrl = (localStorage.getItem("fayda_otp_api") || otpUrl).trim(); } catch (_) {}
        const bcUrl = otpUrl.replace(/\/fayda-otp\/?$/i, "/fayda-broadcast");
        const hdrs = { "Content-Type": "application/json", apikey: _AD_SUPABASE_KEY, Authorization: "Bearer " + _AD_SUPABASE_KEY };
        let resp, j;
        if (target) {
          resp = await fetch(otpUrl, {
            method: "POST",
            headers: hdrs,
            body: JSON.stringify({ action: "telegramMessage", target, username: target, text, parseMode: "" })
          });
          j = await resp.json().catch(() => null);
        } else {
          // Call multi-bot fayda-otp first so ALL registered bots are tried per user
          try {
            resp = await fetch(otpUrl, {
              method: "POST",
              headers: hdrs,
              body: JSON.stringify({ action: "telegramBroadcast", text, parseMode: "" })
            });
            j = await resp.json().catch(() => null);
          } catch (_) {
            resp = null; j = null;
          }
          if (!resp || (resp.status === 404 && (!j || !/no linked/i.test(String(j.error || ""))))) {
            resp = await fetch(bcUrl, {
              method: "POST",
              headers: hdrs,
              body: JSON.stringify({ text, parseMode: "" })
            });
            j = await resp.json().catch(() => null);
          }
        }
        if (!resp || !resp.ok || !j || !j.ok) throw new Error((j && j.error) || ("HTTP " + (resp ? resp.status : "network")));
        const _escAd = (v) => String(v || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
        const sentN = Number(j.sent || 0);
        const totalN = Number(j.total || 0);
        const failN = Number(j.failed || 0);
        const botsN = Number(j.botsCount || 0);
        const msg = target
          ? ("Sent ad to " + (j.sentTo || target) + " ✓")
          : ("Broadcast complete: " + sentN + "/" + totalN + " sent" + (failN ? (", " + failN + " failed") : "") + (botsN > 1 ? (" (across " + botsN + " bots)") : "") + (failN && !sentN ? "" : " ✓"));
        if (st) {
          let detailHtml = _escAd(msg);
          if (!target && failN > 0) {
            const bd = (j.errorBreakdown && typeof j.errorBreakdown === "object") ? Object.entries(j.errorBreakdown) : [];
            if (bd.length) {
              detailHtml += "<br><span style=\"color:#b91c1c;font-size:12.5px\"><b>Failure reasons:</b> " + bd.map(([k, v]) => _escAd(k) + " (" + v + ")").join(" · ") + "</span>";
            } else if (Array.isArray(j.errors) && j.errors.length) {
              detailHtml += "<br><span style=\"color:#b91c1c;font-size:12.5px\">" + j.errors.slice(0, 5).map((e) => _escAd(e)).join("<br>") + "</span>";
            }
          }
          st.innerHTML = detailHtml;
        }
        _adToast(msg, (!target && sentN === 0 && failN > 0) ? "err" : "ok");
      } catch (err) {
        const errMsg = "Ad post failed: " + ((err && err.message) || "error");
        if (st) st.textContent = errMsg;
        _adToast(errMsg, "err");
      } finally {
        snd.disabled = false;
        snd.textContent = "✈ Post Ad to Bot Users";
      }
    };
  }
  window._faydaInitBotAds = initBotAdsUI;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initBotAdsUI);
  } else {
    initBotAdsUI();
  }
  window.addEventListener("hashchange", () => { if ((location.hash || "").includes("bot-ads")) initBotAdsUI(); });
})();


/* ---------- v510: Telegram Mini App integration for Admin Console ---------- */
(function initAdminMiniApp() {
  const ALLOWED_PAGES = ["overview", "payments", "users", "templates", "conversions", "settings", "bot-ads"];
  function syncTgTheme(theme) {
    try {
      const tg = window.Telegram && window.Telegram.WebApp;
      if (!tg) return;
      const t = theme || document.documentElement.dataset.theme || "light";
      const bg = t === "dark" ? "#0f172a" : "#f7f9fc";
      if (typeof tg.setHeaderColor === "function") tg.setHeaderColor(bg);
      if (typeof tg.setBackgroundColor === "function") tg.setBackgroundColor(bg);
    } catch (_) {}
  }
  window._faydaSyncTgTheme = syncTgTheme;

  try {
    const tg = window.Telegram && window.Telegram.WebApp;
    if (!tg) return;
    const hasSession = Boolean(tg.initData || (tg.initDataUnsafe && tg.initDataUnsafe.user));
    if (!hasSession) return;
    try { tg.ready(); } catch (_) {}
    try { tg.expand(); } catch (_) {}
    try { if (typeof tg.disableVerticalSwipes === "function") tg.disableVerticalSwipes(); } catch (_) {}
    try { document.body.classList.add("is-tg-miniapp"); } catch (_) {}
    syncTgTheme();

    // Respect optional deep link via start_param or ?page=
    const sp = String((tg.initDataUnsafe && tg.initDataUnsafe.start_param) || "").trim().toLowerCase();
    const qp = String(new URLSearchParams(location.search).get("page") || "").trim().toLowerCase();
    const target = ALLOWED_PAGES.includes(sp) ? sp : (ALLOWED_PAGES.includes(qp) ? qp : "");
    if (target && (!location.hash || location.hash === "#/" || location.hash === "#/overview")) {
      location.hash = "#/" + target;
    }
  } catch (_) {}
})();

// ==================== FaydaPass v528 Admin Defaults ====================
(function () {
  window.DEFAULT_CARD_RENDER_API_URL = "https://fayda-render-api.onrender.com";
  window.FAYDA_V522_TEMPLATE2 = {
    id: 2,
    name: "Cool Mint Clean (Template #2)",
    labels: "#787b2e",
    wordmark: "#8A8649",
    nationalId: "#0F5F6B",
    starVisible: true,
    cleanCutout: true,
    backAddressFontSize: 27.5
  };
})();

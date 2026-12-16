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

  function openModal(title, html) {
    Q("#m-title").textContent = title;
    Q("#m-body").innerHTML = html;
    Q("#modal-bg").classList.remove("hide");
  }
  function closeModal() { Q("#modal-bg").classList.add("hide"); }
  Q("#m-close").onclick = closeModal;
  Q("#modal-bg").onclick = e => { if (e.target.id === "modal-bg") closeModal(); };

  const getAdmCfg = () => Lg("admin_cfg") || { email: "ermiasfirew1@gmail.com", pass: "admin123" };
  const getAppCfg = () => Lg("app_cfg") || { api: SUPABASE_API, free: 3, autoApprove: false };
  const getPurch = () => Lg("purch") || [];
  const getUsers = () => Lg("users_db") || {};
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
  }
  applyTheme(SET.theme || "light");
  Q("#theme-btn").onclick = () => applyTheme(SET.theme === "dark" ? "light" : "dark");

  /* Optional background cloud call (never throws or shows error toast when offline/undeployed) */
  async function tryCloud(action, payload = {}) {
    const cfg = getAppCfg();
    const endpoint = cfg.api || SUPABASE_API;
    try {
      const r = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_KEY },
        body: JSON.stringify({ action, token: admSession && admSession.token, ...payload })
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || j.error) return null;
      return j;
    } catch (_) {
      return null;
    }
  }

  async function syncCloudSilent() {
    if (!admSession || !admSession.token) return false;
    const data = await tryCloud("adminOverview", {});
    if (!data) return false;
    if (Array.isArray(data.users)) {
      const db = {};
      data.users.forEach(u => { db[u.email.toLowerCase()] = u; });
      Sv("users_db", db);
    }
    if (Array.isArray(data.purchases)) Sv("purch", data.purchases);
    if (Array.isArray(data.conversions)) {
      const localH = getHist();
      const merged = data.conversions.map(c => {
        const match = localH.find(l => l.fcn === c.fcn && l.file === c.file);
        return match ? { ...c, img: match.img } : c;
      });
      Sv("hist", merged);
    }
    if (Array.isArray(data.custom_templates)) Sv("custom_templates", data.custom_templates);
    if (Array.isArray(data.hidden_templates)) Sv("hidden_templates", data.hidden_templates);
    if (data.template_overrides && typeof data.template_overrides === "object") Sv("template_overrides", data.template_overrides);
    if (data.config) Sv("app_cfg", { ...getAppCfg(), ...data.config });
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
    ensureMainUserSeeded();
    const p = (location.hash.slice(2) || "overview").split("/")[0];
    const page = !admSession ? "login" : ["overview", "payments", "users", "templates", "conversions", "settings"].includes(p) ? p : "overview";
    document.body.classList.toggle("is-login", page === "login");
    Q("#side").classList.toggle("hide", page === "login");
    document.querySelectorAll(".pg").forEach(el => el.classList.toggle("hide", el.id !== "p-" + page));
    document.querySelectorAll("#side nav a, #bnav nav a").forEach(a => a.classList.toggle("on", a.hash === "#/" + page));

    updatePendingBadge();
    if (page === "overview") renderOverview();
    if (page === "payments") renderPayments();
    if (page === "users") renderUsers();
    if (page === "templates") renderTemplates();
    if (page === "conversions") renderConversions();
    if (page === "settings") renderSettings();
  }
  addEventListener("hashchange", route);

  function updatePendingBadge() {
    const cnt = getPurch().filter(x => (x.st || "approved") === "pending").length;
    const b = Q("#pend-badge");
    b.textContent = cnt;
    b.classList.toggle("hide", cnt === 0);
  }

  /* Login & Logout */
  Q("#alf").onsubmit = async e => {
    e.preventDefault();
    const em = Q("#a-em").value.trim().toLowerCase();
    const pw = Q("#a-pw").value;
    const cfg = getAdmCfg();
    if (em !== cfg.email.toLowerCase() || pw !== cfg.pass) {
      return toast("Invalid admin email or passcode (default: admin123)", "err");
    }

    let token = "";
    const cloudRes = await tryCloud("login", { email: em, password: pw });
    if (cloudRes && cloudRes.token) token = cloudRes.token;

    admSession = { email: cfg.email, token, t: Date.now() };
    Sv("admin_session", admSession);
    if (token) await syncCloudSilent();
    location.hash = "#/overview";
    route();
    toast("Welcome back, Admin", "ok");
  };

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
    item.st = "approved";
    item.approvedAt = Date.now();
    Sv("purch", P);
    creditUser(item.email || (Lg("user") && Lg("user").email), conv);
    await tryCloud("adminApprovePurchase", { ref: item.ref, email: item.email, conv });
    toast(`Approved ${item.ref} (+${conv} credits)`, "ok");
    route();
  }

  async function rejectPurchase(idx) {
    const P = getPurch();
    const item = P[idx];
    if (!item) return;
    item.st = "rejected";
    Sv("purch", P);
    await tryCloud("adminRejectPurchase", { ref: item.ref, email: item.email });
    toast(`Rejected ${item.ref}`, "err");
    route();
  }

  function deletePurchase(idx) {
    if (!confirm("Delete this payment record?")) return;
    const P = getPurch();
    const item = P[idx];
    P.splice(idx, 1);
    Sv("purch", P);
    if (item && item.ref) tryCloud("adminDeletePurchase", { ref: item.ref });
    toast("Record deleted");
    route();
  }

  /* 1. Overview */
  function renderOverview() {
    const P = getPurch();
    const users = Object.values(getUsers());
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
        <td><small>${new Date(x.t).toLocaleString()}</small></td>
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
    const list = Object.values(getUsers())
      .filter(u => !q || (u.email || "").toLowerCase().includes(q))
      .sort((a, b) => (b.created || 0) - (a.created || 0));

    Q("#usr-tb").innerHTML = list.length ? list.map(u => {
      const st = u.status || "active";
      return `<tr>
        <td><b>${u.email}</b></td>
        <td><b style="color:var(--brand);font-size:16px">${u.left}</b></td>
        <td>${u.used} / ${u.total}</td>
        <td><span class="st ${st}">${st}</span></td>
        <td><small>${u.created ? new Date(u.created).toLocaleDateString() : "—"}</small></td>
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
    Q("#mu-go").onclick = () => {
      const em = Q("#mu-em").value.trim();
      const cr = Number(Q("#mu-cr").value);
      if (!em.includes("@") || isNaN(cr)) return toast("Enter valid email and number", "err");
      creditUser(em, cr);
      tryCloud("adminAdjustCredits", { email: em, delta: cr });
      toast(`Updated ${em} (${cr >= 0 ? "+" : ""}${cr} credits)`, "ok");
      closeModal();
      renderUsers();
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
      Q("#adj-go").onclick = () => {
        const n = Number(Q("#adj-n").value);
        if (isNaN(n) || n === 0) return toast("Enter a non-zero number", "err");
        creditUser(em, n);
        tryCloud("adminAdjustCredits", { email: em, delta: n });
        toast(`Adjusted ${em} by ${n > 0 ? "+" : ""}${n}`, "ok");
        closeModal();
        renderUsers();
      };
    }
    if (s) {
      const db = getUsers();
      const k = s.dataset.toggle.toLowerCase();
      if (!db[k]) return;
      db[k].status = db[k].status === "suspended" ? "active" : "suspended";
      Sv("users_db", db);
      tryCloud("adminToggleUser", { email: db[k].email });
      toast(`${db[k].email} is now ${db[k].status}`, "ok");
      renderUsers();
    }
  };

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

  function makeTemplateThumb(bgColors, bgDataUrl, halo) {
    return new Promise(resolve => {
      const c = document.createElement("canvas");
      c.width = 480;
      c.height = 150;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);

      const drawHalf = (ox, isBack) => {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(ox, 4, 228, 142, 8);
        ctx.clip();
        const g = ctx.createLinearGradient(ox, 4, ox + 228, 146);
        g.addColorStop(0, bgColors[0] || "#cdece1");
        g.addColorStop(0.5, bgColors[1] || "#e3f5ec");
        g.addColorStop(1, bgColors[3] || "#cae8df");
        ctx.fillStyle = g;
        ctx.fillRect(ox, 4, 228, 142);
        if (!isBack && bgImgObj) {
          ctx.globalAlpha = 0.28;
          ctx.drawImage(bgImgObj, ox, 4, 228, 142);
          ctx.globalAlpha = 1;
        }
        if (!isBack && halo) {
          const rg = ctx.createRadialGradient(ox + 52, 82, 6, ox + 52, 82, 42);
          rg.addColorStop(0, "rgba(255,255,255,0.95)");
          rg.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.arc(ox + 52, 82, 42, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "rgba(15,23,42,0.16)";
        if (!isBack) {
          ctx.fillRect(ox + 26, 46, 48, 68);
          ctx.fillRect(ox + 88, 44, 96, 10);
          ctx.fillRect(ox + 88, 64, 76, 8);
          ctx.fillRect(ox + 88, 82, 64, 8);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(ox + 96, 108, 66, 26);
        } else {
          ctx.fillRect(ox + 16, 22, 68, 8);
          ctx.fillRect(ox + 16, 40, 78, 8);
          ctx.fillRect(ox + 16, 62, 64, 8);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(ox + 108, 14, 106, 106);
        }
        ctx.restore();
      };

      let bgImgObj = null;
      if (!bgDataUrl) {
        drawHalf(4, false);
        drawHalf(248, true);
        return resolve(c.toDataURL("image/jpeg", 0.86));
      }
      const im = new Image();
      im.onload = () => {
        bgImgObj = im;
        drawHalf(4, false);
        drawHalf(248, true);
        resolve(c.toDataURL("image/jpeg", 0.86));
      };
      im.onerror = () => {
        drawHalf(4, false);
        drawHalf(248, true);
        resolve(c.toDataURL("image/jpeg", 0.86));
      };
      im.src = bgDataUrl;
    });
  }

  function renderTemplates() {
    const q = (Q("#tpl-q") ? Q("#tpl-q").value : "").trim().toLowerCase();
    const hiddenSet = new Set(getHiddenTpls());
    const overrides = getTplOverrides();
    const baseList = getBaseTpls().map(t => {
      const ov = overrides[t.id];
      return { ...(ov ? { ...t, ...ov, id: t.id } : t), isCustom: false, hidden: hiddenSet.has(Number(t.id)) };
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

        openModal(`Edit Template #${id}`, `
          <div style="display:grid;gap:12px">
            <div><label>Template Name</label><input id="et-name" value="${String(raw.name || "").replace(/"/g, "&quot;")}"></div>
            <div><label>Tag / Subtitle</label><input id="et-tag" value="${String(raw.tag || "").replace(/"/g, "&quot;")}"></div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
              <div><label>Start Color</label><input id="et-c1" type="color" value="${bg[0]}" style="height:40px;padding:4px"></div>
              <div><label>Mid Color</label><input id="et-c2" type="color" value="${bg[1]}" style="height:40px;padding:4px"></div>
              <div><label>End Color</label><input id="et-c3" type="color" value="${bg[3]}" style="height:40px;padding:4px"></div>
            </div>
            <div>
              <label>Replace Background Image (Optional JPG/PNG)</label>
              <input id="et-img" type="file" accept="image/*">
            </div>
            <div>
              <label>Photo Backdrop Style</label>
              <select id="et-halo">
                <option value="0" ${!raw.halo ? "selected" : ""}>Clean Cutout (No White Halo)</option>
                <option value="1" ${raw.halo ? "selected" : ""}>Soft White Photo Halo</option>
              </select>
            </div>
            <div><label>CSS Color Filter</label><input id="et-filter" value="${String(raw.filter || "contrast(1.02) saturate(1.05)").replace(/"/g, "&quot;")}"></div>
            <button class="btn primary" id="et-save" type="button" style="width:100%">Save Template Changes</button>
          </div>
        `);

        Q("#et-save").onclick = async () => {
          const name = Q("#et-name").value.trim() || raw.name;
          const tag = Q("#et-tag").value.trim();
          const c1 = Q("#et-c1").value;
          const c2 = Q("#et-c2").value;
          const c3 = Q("#et-c3").value;
          const nextBg = [c1, c2, c2, c3];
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
          const thumb = await makeTemplateThumb(nextBg, bgDataUrl, halo);

          if (isCustom) {
            const list = getCustomTpls().map(item =>
              Number(item.id) === id ? { ...item, name, tag, bg: nextBg, halo, filter, bgImage: bgDataUrl, thumb } : item
            );
            Sv("custom_templates", list);
          } else {
            const ov = getTplOverrides();
            ov[id] = { name, tag, bg: nextBg, halo, filter, bgImage: bgDataUrl, thumb };
            Sv("template_overrides", ov);
          }
          syncTemplatesCloud();
          closeModal();
          renderTemplates();
          toast(`Saved changes to template #${id}`, "ok");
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
        <td><small>${new Date(h.t).toLocaleString()}</small></td>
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

  Q("#save-cfg").onclick = () => {
    const next = {
      api: Q("#cfg-api").value.trim(),
      free: Math.max(0, Number(Q("#cfg-free").value) || 0),
      autoApprove: Q("#cfg-auto").checked
    };
    Sv("app_cfg", next);
    tryCloud("adminSaveConfig", { config: { free: next.free, autoApprove: next.autoApprove } });
    toast("App settings saved", "ok");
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

  route();
})();

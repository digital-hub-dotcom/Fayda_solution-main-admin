/* Admin Panel Controller — Payment Verification, Users & Credits, Plans/Accounts, Conversion Logs, Settings */
(function () {
  const Q = s => document.querySelector(s);
  const Lg = k => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
  const Sv = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  const SUPABASE_API = "https://uspcpkohblqmijsdhokg.supabase.co/functions/v1/api";
  const SUPABASE_KEY = "sb_publishable_0hLzaZ8jfjcEuuWQO_lNPg_7tfKa9JY";

  const DEFAULT_PLANS = [
    ["Beginner", 100, 3, ["3 ID Conversions", "Priority processing", "33.33 ETB / ID"]],
    ["Basic", 500, 16, ["16 ID Conversions", "Priority processing", "31.25 ETB / ID"]],
    ["Standard Plan", 1200, 40, ["40 ID Conversions", "Priority processing", "30 ETB / ID"], "Most Popular"],
    ["Printing Pro", 4000, 150, ["150 ID Conversions", "Fast processing", "26.66 ETB / ID"]],
    ["Enterprise Plan", 14000, 700, ["700 ID Conversions", "50% Bulk Discount", "20 ETB / ID"]]
  ];

  const DEFAULT_PAY = [
    ["Telebirr — Ermias Firew (Primary)", "Ermias Firew Mulugeta", "0902682361", "Pay using Telebirr mobile money"],
    ["Telebirr — Ermias Firew (Secondary)", "Ermias Firew Mulugeta", "0920889688", "Pay using Telebirr mobile money"],
    ["Ebirr — Ermias Firew", "Ermias Firew Mulugeta", "0902682361", "Pay using Ebirr mobile money"]
  ];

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
  const getPlans = () => (Lg("custom_plans") && Lg("custom_plans").length) ? Lg("custom_plans") : DEFAULT_PLANS.map(p => [...p]);
  const getPay = () => (Lg("custom_pay") && Lg("custom_pay").length) ? Lg("custom_pay") : DEFAULT_PAY.map(p => [...p]);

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
    if (Array.isArray(data.plans) && data.plans.length) Sv("custom_plans", data.plans);
    if (Array.isArray(data.pay_accounts) && data.pay_accounts.length) Sv("custom_pay", data.pay_accounts);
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
    const page = !admSession ? "login" : ["overview", "payments", "users", "plans", "conversions", "settings"].includes(p) ? p : "overview";
    document.body.classList.toggle("is-login", page === "login");
    Q("#side").classList.toggle("hide", page === "login");
    document.querySelectorAll(".pg").forEach(el => el.classList.toggle("hide", el.id !== "p-" + page));
    document.querySelectorAll("#side nav a, #bnav nav a").forEach(a => a.classList.toggle("on", a.hash === "#/" + page));

    updatePendingBadge();
    if (page === "overview") renderOverview();
    if (page === "payments") renderPayments();
    if (page === "users") renderUsers();
    if (page === "plans") renderPlansAndPay();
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
    const found = getPlans().find(pl => pl[0] === p.plan);
    return found ? Number(found[2]) : 0;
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

  /* 4. Plans & Payment Accounts */
  function renderPlansAndPay() {
    const plans = getPlans();
    Q("#plans-editor").innerHTML = plans.map((p, i) => `
      <div class="edit-row" data-pi="${i}">
        <div><label>Plan Name</label><input class="pe-name" value="${p[0]}"></div>
        <div><label>Price (ETB)</label><input class="pe-etb" type="number" value="${p[1]}"></div>
        <div><label>Conversions</label><input class="pe-conv" type="number" value="${p[2]}"></div>
        <div><label>Badge</label><input class="pe-badge" value="${p[4] || ""}" placeholder="Optional"></div>
      </div>
    `).join("");

    const pays = getPay();
    Q("#pay-editor").innerHTML = pays.map((m, i) => `
      <div class="pay-row" data-mi="${i}">
        <div><label>Method Label</label><input class="pm-lbl" value="${m[0]}"></div>
        <div><label>Account Name</label><input class="pm-name" value="${m[1]}"></div>
        <div><label>Phone Number</label><input class="pm-num" value="${m[2]}"></div>
      </div>
    `).join("");
  }

  Q("#save-plans").onclick = () => {
    const rows = [...document.querySelectorAll("#plans-editor .edit-row")];
    const next = rows.map(r => {
      const name = r.querySelector(".pe-name").value.trim() || "Plan";
      const etb = Math.max(0, Number(r.querySelector(".pe-etb").value) || 0);
      const conv = Math.max(1, Number(r.querySelector(".pe-conv").value) || 1);
      const badge = r.querySelector(".pe-badge").value.trim();
      const unit = (etb / conv).toFixed(2);
      const item = [name, etb, conv, [`${conv} ID Conversions`, "Priority processing", `${unit} ETB / ID`]];
      if (badge) item.push(badge);
      return item;
    });
    Sv("custom_plans", next);
    tryCloud("adminSavePlans", { plans: next });
    toast("Pricing plans saved", "ok");
  };
  Q("#reset-plans").onclick = () => { localStorage.removeItem("custom_plans"); renderPlansAndPay(); toast("Plans reset to defaults"); };

  Q("#save-pay").onclick = () => {
    const rows = [...document.querySelectorAll("#pay-editor .pay-row")];
    const next = rows.map(r => {
      const lbl = r.querySelector(".pm-lbl").value.trim() || "Mobile Money";
      const name = r.querySelector(".pm-name").value.trim();
      const num = r.querySelector(".pm-num").value.trim();
      const desc = /ebirr/i.test(lbl) ? "Pay using Ebirr mobile money" : "Pay using Telebirr mobile money";
      return [lbl, name, num, desc];
    });
    Sv("custom_pay", next);
    tryCloud("adminSavePay", { pay_accounts: next });
    toast("Payment accounts saved", "ok");
  };
  Q("#reset-pay").onclick = () => { localStorage.removeItem("custom_pay"); renderPlansAndPay(); toast("Payment accounts reset"); };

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
      custom_plans: Lg("custom_plans"),
      custom_pay: Lg("custom_pay"),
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
      if (data.custom_plans) Sv("custom_plans", data.custom_plans);
      if (data.custom_pay) Sv("custom_pay", data.custom_pay);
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

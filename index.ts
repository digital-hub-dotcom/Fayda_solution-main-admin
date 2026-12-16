// supabase functions deploy api --no-verify-jwt
// Secrets: supabase secrets set TOKEN_SECRET=<long random> ADMIN_EMAIL=<you@mail> ADMIN_PASSWORD=<strong> \
//   [TELEGRAM_BOT_TOKEN=...] [VERIFIER_URL=https://your-verifier/verify] [FAYDA_PROXY_URL=https://your-proxy]
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const E = (k: string) => Deno.env.get(k) || "";
const H = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info", "Content-Type": "application/json" };
const out = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H });
const fail = (m: string, s = 400) => out({ error: m }, s);
const enc = new TextEncoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const eq = (a: string, b: string) => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
const DEFAULT_PLANS = [["Beginner", 100, 3, ["3 ID Conversions", "Priority processing", "33.33 ETB / ID"]], ["Basic", 500, 16, ["16 ID Conversions", "Priority processing", "31.25 ETB / ID"]], ["Standard Plan", 1200, 40, ["40 ID Conversions", "Priority processing", "30 ETB / ID"], "Most Popular"], ["Printing Pro", 4000, 150, ["150 ID Conversions", "Fast processing", "26.66 ETB / ID"]], ["Enterprise Plan", 14000, 700, ["700 ID Conversions", "50% Bulk Discount", "20 ETB / ID"]]];
const DEFAULT_PAY = [["Telebirr — Ermias Firew (Primary)", "Ermias Firew Mulugeta", "0902682361", "Pay using Telebirr mobile money"], ["Telebirr — Ermias Firew (Secondary)", "Ermias Firew Mulugeta", "0920889688", "Pay using Telebirr mobile money"], ["Ebirr — Ermias Firew", "Ermias Firew Mulugeta", "0902682361", "Pay using Ebirr mobile money"]];

async function hmac(d: string) { const k = await crypto.subtle.importKey("raw", enc.encode(E("TOKEN_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(d)))); }
async function mk(email: string, role: string) { const p = btoa(JSON.stringify({ email, role, exp: Date.now() + 30 * 864e5 })); return p + "." + await hmac(p); }
async function chk(t: string) { const [p, s] = (t || "").split("."); if (!p || !s || !eq(s, await hmac(p))) return null; const o = JSON.parse(atob(p)); return o.exp > Date.now() ? o : null; }
async function pbk(pw: string, salt: Uint8Array) { const k = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]); return b64(new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, k, 256))); }
const bal = (r: any) => ({ left: +r.left_c, used: +r.used, total: +r.total });
const rb = (r: any) => (r ? { left: +r.o_left, used: +r.o_used, total: +r.o_total } : null);
const pub = (u: any) => ({ email: u.email, name: u.name, left: +u.left_c, used: +u.used, total: +u.total, status: u.status, created: +u.created });
const pur = (p: any) => ({ id: p.id, email: p.email, plan: p.plan, etb: +p.etb, conv: +p.conv, method: p.method, ref: p.ref, t: +p.t, st: p.st, mode: p.mode, receiptUrl: p.receipt_url });
async function conf(key: string, d: any) { const { data } = await db.from("app_config").select("value").eq("key", key).maybeSingle(); return data ? data.value : d; }
const save = (key: string, value: unknown) => db.from("app_config").upsert({ key, value });
const getUser = async (email: string) => (await db.from("users").select("*").eq("email", email).maybeSingle()).data;

async function route(a: string, b: any): Promise<Response> {
  const email = String(b.email || "").trim().toLowerCase();
  if (a === "signup") {
    const pw = String(b.password || "");
    if (!email.includes("@") || pw.length < 6) return fail("Enter a valid email and 6+ character password");
    if (await getUser(email)) return fail("Email already registered");
    const free = Number((await conf("config", {})).free ?? 3), salt = crypto.getRandomValues(new Uint8Array(16));
    const name = String(b.fullName || "").trim().slice(0, 80);
    const { data, error } = await db.from("users").insert({ email, name, salt: b64(salt), pass_hash: await pbk(pw, salt), left_c: free, total: free }).select().single();
    if (error) return fail("Signup failed");
    return out({ token: await mk(email, "user"), role: "user", bal: bal(data) });
  }
  if (a === "login") {
    const pw = String(b.password || "");
    if (E("ADMIN_EMAIL") && E("ADMIN_PASSWORD") && email === E("ADMIN_EMAIL").toLowerCase() && eq(pw, E("ADMIN_PASSWORD")))
      return out({ token: await mk(email, "admin"), role: "admin", bal: { left: 0, used: 0, total: 0 } });
    const u = await getUser(email);
    if (!u || !eq(await pbk(pw, unb64(u.salt)), u.pass_hash)) return fail("Invalid email or password", 401);
    if (u.status === "suspended") return fail("This account has been suspended by an administrator", 403);
    return out({ token: await mk(email, u.role), role: u.role, bal: bal(u) });
  }
  const t = await chk(b.token);
  if (!t) return fail("Unauthorised", 401);
  if (a.startsWith("admin")) return t.role === "admin" ? admin(a, b) : fail("Forbidden", 403);
  const me = await getUser(t.email);
  if (!me) return fail("Unauthorised", 401);
  if (me.status === "suspended") return fail("This account has been suspended by an administrator", 403);

  if (a === "me") {
    const { data } = await db.from("purchases").select("*").eq("email", me.email).order("t", { ascending: false });
    return out({ bal: bal(me), plans: await conf("plans", DEFAULT_PLANS), pay_accounts: await conf("pay_accounts", DEFAULT_PAY), config: await conf("config", {}), purchases: (data || []).map(pur) });
  }
  if (a === "spend") {
    const cost = Number(b.cost);
    if (!(cost > 0 && cost <= 10)) return fail("Invalid cost");
    const { data } = await db.rpc("spend_credits", { p_email: me.email, p_cost: cost });
    if (!data || !data[0]) return fail("Not enough credits");
    await db.from("conversions").insert({ email: me.email, fcn: String(b.fcn || "—"), file: String(b.file || ""), kind: String(b.kind || "card"), cost, t: Date.now() });
    return out({ bal: rb(data[0]) });
  }
  if (a === "purchase") {
    const plan = (await conf("plans", DEFAULT_PLANS)).find((p: any) => p[0] === b.plan);
    const ref = String(b.ref || "").trim().toUpperCase().slice(0, 120), method = String(b.method || "");
    if (!plan) return fail("Unknown plan");
    if (!ref) return fail("Reference required");
    const isE = /ebirr/i.test(method);
    const receipt = isE ? (/^https?:/i.test(ref) ? ref : "https://receipt.ebirr.com/" + encodeURIComponent(ref)) : "https://transactioninfo.ethiotelecom.et/receipt/" + encodeURIComponent(ref);
    const rec = { id: "TX-" + Date.now(), ref, email: me.email, plan: plan[0], etb: plan[1], conv: plan[2], method, st: "pending", mode: "pending_admin_fallback", receipt_url: receipt, t: Date.now() };
    const ins = await db.from("purchases").insert(rec);
    if (ins.error) return fail("This reference was already submitted");
    let approved = false;
    if (E("VERIFIER_URL")) {
      try {
        const r = await fetch(E("VERIFIER_URL"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "verify", method, reference: ref, amount: plan[1] }), signal: AbortSignal.timeout(8000) });
        const j = r.ok ? await r.json() : null;
        if (j && j.verified === true) {
          const u = await db.from("purchases").update({ st: "approved", mode: "auto" }).eq("ref", ref).eq("st", "pending").select().maybeSingle();
          if (u.data) { await db.rpc("add_credits", { p_email: me.email, p_delta: plan[2] }); approved = true; }
        }
      } catch (_) { /* stays pending for admin */ }
    }
    return out({ approved, bal: bal(await getUser(me.email)) });
  }
  if (a === "sendOtp" || a === "verifyOtp" || a === "getPdf") {
    if (!E("FAYDA_PROXY_URL")) return fail("Fayda OTP service is not configured");
    const r = await fetch(E("FAYDA_PROXY_URL"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: a, fan: b.fan, otp: b.otp }) });
    return out(await r.json().catch(() => ({ error: "Upstream error" })), r.ok ? 200 : 502);
  }
  if (a === "telegramBackup" || a === "transferTelegram") {
    const tok = E("TELEGRAM_BOT_TOKEN"), chat = String(b.chatId || "").trim();
    if (!tok) return fail("Telegram is not configured");
    if (!/^-?\d{4,20}$/.test(chat)) return fail("Invalid Chat ID");
    const api = (m: string, body: BodyInit, h?: HeadersInit) => fetch(`https://api.telegram.org/bot${tok}/${m}`, { method: "POST", body, headers: h });
    let r: Response;
    if (a === "telegramBackup") r = await api("sendMessage", JSON.stringify({ chat_id: chat, text: `Backup\nAccount: ${me.email}\nConversions: ${Number(b.count) || 0}\nCredits left: ${me.left_c}` }), { "Content-Type": "application/json" });
    else {
      const m = /^data:image\/(\w+);base64,(.+)$/.exec(String(b.img || ""));
      if (!m) return fail("No image to transfer");
      const f = new FormData(); f.append("chat_id", chat); f.append("caption", `${b.fcn || ""} ${b.file || ""}`.trim());
      f.append("document", new Blob([unb64(m[2])], { type: "image/" + m[1] }), (b.file || "fayda") + "." + (m[1] === "jpeg" ? "jpg" : m[1]));
      r = await api("sendDocument", f);
    }
    const j = await r.json().catch(() => null);
    return j && j.ok ? out({ ok: true }) : fail((j && j.description) || "Telegram error", 502);
  }
  return fail("Unknown action");
}

async function admin(a: string, b: any): Promise<Response> {
  const em = String(b.email || "").trim().toLowerCase();
  if (a === "adminOverview") {
    const [u, p, c] = await Promise.all([db.from("users").select("*").order("created", { ascending: false }), db.from("purchases").select("*").order("t", { ascending: false }), db.from("conversions").select("*").order("t", { ascending: false }).limit(1000)]);
    return out({ users: (u.data || []).map(pub), purchases: (p.data || []).map(pur), conversions: (c.data || []).map((x: any) => ({ fcn: x.fcn, file: x.file, kind: x.kind, email: x.email, cost: +x.cost, t: +x.t, status: "Completed" })), plans: await conf("plans", DEFAULT_PLANS), pay_accounts: await conf("pay_accounts", DEFAULT_PAY), config: await conf("config", {}) });
  }
  if (a === "adminApprovePurchase") {
    const u = await db.from("purchases").update({ st: "approved", mode: "admin" }).eq("ref", b.ref).eq("st", "pending").select().maybeSingle();
    if (!u.data) return fail("Purchase not pending");
    await db.rpc("add_credits", { p_email: u.data.email, p_delta: +u.data.conv });
    return out({ ok: true });
  }
  if (a === "adminRejectPurchase") { await db.from("purchases").update({ st: "rejected" }).eq("ref", b.ref).eq("st", "pending"); return out({ ok: true }); }
  if (a === "adminDeletePurchase") { await db.from("purchases").delete().eq("ref", b.ref); return out({ ok: true }); }
  if (a === "adminAdjustCredits") {
    const d = Number(b.delta);
    if (!em || !Number.isFinite(d)) return fail("Invalid input");
    const { data } = await db.rpc("add_credits", { p_email: em, p_delta: d });
    return data && data[0] ? out({ ok: true, bal: rb(data[0]) }) : fail("User not found");
  }
  if (a === "adminToggleUser") {
    const u = await getUser(em); if (!u) return fail("User not found");
    const status = u.status === "suspended" ? "active" : "suspended";
    await db.from("users").update({ status }).eq("email", em);
    return out({ ok: true, status });
  }
  if (a === "adminSavePlans") { if (!Array.isArray(b.plans)) return fail("Invalid plans"); await save("plans", b.plans); return out({ ok: true }); }
  if (a === "adminSavePay") { if (!Array.isArray(b.pay_accounts)) return fail("Invalid accounts"); await save("pay_accounts", b.pay_accounts); return out({ ok: true }); }
  if (a === "adminSaveConfig") { await save("config", b.config || {}); return out({ ok: true }); }
  return fail("Unknown action");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: H });
  let b: any; try { b = await req.json(); } catch { return fail("Bad JSON"); }
  try { return await route(String(b.action || ""), b); } catch (e) { console.error(e); return fail("Server error", 500); }
});

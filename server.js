// node server.js  (Node 18+)  — payment receipt verifier used by the app and admin panel: POST {action:"verify",method,reference,amount}
// Env: PORT=8787  RECEIVER_HINTS="0902682361,Ermias Firew"  (at least one must appear on the receipt)
const http = require("http");
const PORT = +process.env.PORT || 8787;
const HINTS = (process.env.RECEIVER_HINTS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST,OPTIONS", "Content-Type": "application/json" };
const text = h => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").toLowerCase();
const url = (m, ref) => /ebirr/i.test(m) || /receipt\.ebirr\.com/i.test(ref)
  ? (/^https?:\/\//i.test(ref) ? ref : "https://receipt.ebirr.com/" + encodeURIComponent(ref))
  : "https://transactioninfo.ethiotelecom.et/receipt/" + encodeURIComponent(ref);
async function verify({ method = "", reference = "", amount = 0 }) {
  const ref = String(reference).trim();
  if (!ref) return { verified: false, reason: "missing reference" };
  const receiptUrl = url(method, ref);
  if (!/^https:\/\/(transactioninfo\.ethiotelecom\.et|receipt\.ebirr\.com)\//i.test(receiptUrl)) return { verified: false, reason: "untrusted receipt host" };
  const r = await fetch(receiptUrl, { signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) return { verified: false, receiptUrl, reason: "receipt not found" };
  const t = text(await r.text());
  const id = ref.replace(/^.*\//, "").toLowerCase();
  const nums = (t.match(/\d[\d,]*(?:\.\d+)?/g) || []).map(n => parseFloat(n.replace(/,/g, "")));
  const okRef = t.includes(id), okAmt = nums.some(n => Math.abs(n - Number(amount)) < 0.01);
  const okTo = !HINTS.length || HINTS.some(h => t.includes(h));
  return { verified: okRef && okAmt && okTo, receiptUrl, reason: okRef ? okAmt ? okTo ? "ok" : "receiver mismatch" : "amount mismatch" : "reference not on receipt" };
}
http.createServer((q, s) => {
  if (q.method === "OPTIONS") { s.writeHead(204, CORS); return s.end(); }
  if (q.method !== "POST") { s.writeHead(405, CORS); return s.end("{}"); }
  let b = ""; q.on("data", c => { b += c; if (b.length > 1e5) q.destroy(); });
  q.on("end", async () => {
    try { const j = JSON.parse(b || "{}"); const out = j.action === "verify" ? await verify(j) : { verified: false, reason: "bad action" }; s.writeHead(200, CORS); s.end(JSON.stringify(out)); }
    catch (e) { s.writeHead(200, CORS); s.end(JSON.stringify({ verified: false, reason: "verifier error" })); }
  });
}).listen(PORT, () => console.log("Verifier on :" + PORT));

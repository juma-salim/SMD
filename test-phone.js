"use strict";
process.env.ALLOW_OTHER_SHOPS = "1"; /* these tests order from typed shop names; test-listed.js checks the default (listed shops only) */
/* Tests for phone-number sign up, login and password reset by SMS (fake SMS server). Run: node test-phone.js */
const {spawn} = require("node:child_process"), http = require("node:http"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smd-phone-")), procs = [], texts = [];
let pass = 0, failN = 0;
const ok = (c, name) => { if (c) { pass++; console.log("  ✓ " + name); } else { failN++; console.log("  ✗ FAIL: " + name); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(base, method, url, body) { const r = await fetch(base + url, {method, headers: {"content-type": "application/json"}, body: method === "GET" ? undefined : JSON.stringify(body || {})}); let j = {}; try { j = await r.json(); } catch (e) {} return {s: r.status, j, c: r.headers.getSetCookie()}; }
const lastCode = async (to) => { await sleep(200); const m = texts.filter((t) => t.to === to).pop(); const x = m && /: ([A-Z0-9]{6,8})\./.exec(m.message); return x && x[1]; };
(async () => {
  const sms = http.createServer((req, res) => { let b = ""; req.on("data", (d) => b += d); req.on("end", () => { const p = new URLSearchParams(b); texts.push({to: p.get("to"), message: p.get("message"), key: req.headers.apikey, user: p.get("username")}); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({SMSMessageData: {Recipients: [{status: "Success"}]}})); }); });
  await new Promise((r) => sms.listen(0, "127.0.0.1", r));
  const port = 3900 + Math.floor(Math.random() * 900), base = "http://127.0.0.1:" + port, out = [];
  const p = spawn(process.execPath, ["server.js"], {env: {...process.env, PORT: port, DB_PATH: path.join(dir, "p.db"), AUTH_RATE_LIMIT: "500", API_RATE_LIMIT: "5000", ADMIN_EMAIL: "admin@x.co", NODE_ENV: "test", AT_USERNAME: "smdtest", AT_API_KEY: "k123", AT_URL: "http://127.0.0.1:" + sms.address().port, SMS_DAILY_LIMIT: "8"}});
  p.stdout.on("data", (d) => out.push(String(d))); p.stderr.on("data", (d) => out.push(String(d))); procs.push(p);
  for (let i = 0; i < 60; i++) { try { await fetch(base + "/api/config"); break; } catch (e) { await sleep(150); } }
  const body = {name: "Juma Salim", phone: "0712 345 678", password: "correct-horse-9", role: "sender", consent: true};
  console.log("Phone sign up");
  let r = await call(base, "POST", "/api/auth/signup", {...body, email: "", phone: "0712 34"}); ok(r.s === 400, "bad phone refused");
  r = await call(base, "POST", "/api/auth/signup", body);
  ok(r.s === 201 && r.j.needsVerify && r.j.via === "sms" && r.j.shown === "0712345678", "phone sign up asks for an SMS code");
  await sleep(250);
  ok(texts.length === 1 && texts[0].to === "+254712345678" && texts[0].key === "k123" && texts[0].user === "smdtest", "SMS went to +254712345678 with the provider keys");
  r = await call(base, "POST", "/api/auth/login", {email: "0712 345 678", password: "correct-horse-9"});
  ok(r.s === 403 && r.j.needsVerify && r.j.via === "sms", "login before verifying asks for the code");
  r = await call(base, "POST", "/api/auth/verify", {email: "0712 345 678", code: "000000"}); ok(r.s === 400, "wrong code refused");
  await sleep(61000 > 0 ? 100 : 0);
  const code = await lastCode("+254712345678");
  r = await call(base, "POST", "/api/auth/verify", {email: "0712345678", code});
  ok(r.s === 200 && r.j.user && r.j.user.email === "" && r.j.user.phone === "0712 345 678", "correct code logs in; no fake email is shown");
  for (const id of ["0712 345 678", "+254712345678", "254712345678", "0712345678"]) { r = await call(base, "POST", "/api/auth/login", {email: id, password: "correct-horse-9"}); ok(r.s === 200, "login with " + id); }
  r = await call(base, "POST", "/api/auth/login", {email: "0712 345 678", password: "wrong-password"}); ok(r.s === 401, "wrong password refused");
  r = await call(base, "POST", "/api/auth/signup", body); ok(r.s === 409, "same phone cannot register twice");
  console.log("Reset by SMS");
  const before = texts.length; r = await call(base, "POST", "/api/auth/forgot", {email: "0712 345 678"}); ok(r.s === 200, "forgot accepted");
  await sleep(300); ok(texts.length === before + 1 && /reset code/.test(texts[texts.length - 1].message), "reset code was texted");
  const rc = await lastCode("+254712345678");
  r = await call(base, "POST", "/api/auth/reset", {email: "0712345678", code: rc, password: "new-password-77"}); ok(r.s === 200, "reset works");
  r = await call(base, "POST", "/api/auth/login", {email: "0712345678", password: "new-password-77"}); ok(r.s === 200, "login with new password");
  console.log("Email still works, mixed accounts");
  r = await call(base, "POST", "/api/auth/signup", {...body, email: "a@x.co", phone: "0712 345 678"}); ok(r.s === 201 && r.j.via === "email", "email sign up still uses email");
  const n = texts.length; await sleep(300); ok(texts.length === n, "no SMS sent for an email account");
  r = await call(base, "POST", "/api/auth/signup", {...body, email: "07xx", phone: "0711 000 111"}); ok(r.s === 400, "a phone typed in the email box (not valid email) is refused on sign up");
  console.log("Daily SMS cap");
  let blocked = 0; for (let i = 0; i < 10; i++) { await call(base, "POST", "/api/auth/signup", {...body, phone: "07" + (20000000 + i)}); }
  await sleep(500); ok(texts.length <= 8, "no more than SMS_DAILY_LIMIT texts were sent (" + texts.length + ")");
  procs.forEach((x) => x.kill()); sms.close();
  console.log("\n" + pass + " passed, " + failN + " failed"); process.exit(failN ? 1 : 0);
})().catch((e) => { console.error(e); procs.forEach((x) => x.kill()); process.exit(1); });

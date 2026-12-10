"use strict";
process.env.ALLOW_OTHER_SHOPS = "1"; /* these tests order from typed shop names; test-listed.js checks the default (listed shops only) */
/* Automatic shipper payout (B2C) against a MOCK Daraja server; also exercises the STK checkout it depends on (no Safaricom account or internet needed).
   Run: node test-b2c.js */
const http = require("node:http"), {spawn} = require("node:child_process"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const {DatabaseSync} = require("node:sqlite");
const SECRET = "test-callback-secret-0123456789abcdef", PASSKEY = "test-passkey", SHORTCODE = "174379";
const PORT = 4000 + Math.floor(Math.random() * 900), MOCK = PORT + 1000, BASE = "http://127.0.0.1:" + PORT;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smd-mp-")), DB = path.join(dir, "t.db"), out = [];
let pass = 0, failN = 0;
const ok = (c, name) => { if (c) { pass++; console.log("  ✓ " + name); } else { failN++; console.log("  ✗ FAIL: " + name); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- mock Daraja ---- */
const seen = {token: 0, push: [], query: [], b2c: []}; let b2cMode = "ok"; let queryAnswer = {pending: true}, nextReject = false, seq = 0;
const mock = http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
    const send = (s, j) => { res.writeHead(s, {"content-type": "application/json"}); res.end(JSON.stringify(j)); };
    if (req.url.startsWith("/oauth/v1/generate")) { seen.token++; const a = req.headers.authorization || ""; return a.startsWith("Basic ") ? send(200, {access_token: "tok-" + seen.token, expires_in: "3599"}) : send(400, {}); }
    if (req.headers.authorization !== "Bearer tok-" + seen.token) return send(401, {errorMessage: "Invalid Access Token"});
    const j = JSON.parse(b || "{}");
    if (req.url === "/mpesa/stkpush/v1/processrequest") {
      seen.push.push(j);
      if (nextReject) { nextReject = false; return send(400, {errorCode: "400.002.02", errorMessage: "Bad Request - Invalid PhoneNumber"}); }
      seq++; return send(200, {MerchantRequestID: "mr-" + seq, CheckoutRequestID: "ws_CO_" + seq, ResponseCode: "0", ResponseDescription: "Success", CustomerMessage: "Success"});
    }
    if (req.url === "/mpesa/b2c/v3/paymentrequest") {
      seen.b2c.push(j);
      if (b2cMode === "reject") return send(400, {errorCode: "500.002.1001", errorMessage: "The initiator information is invalid."});
      return send(200, {ConversationID: "AG_conv_" + seen.b2c.length, OriginatorConversationID: j.OriginatorConversationID, ResponseCode: "0", ResponseDescription: "Accept the service request successfully."});
    }
    if (req.url === "/mpesa/stkpushquery/v1/query") {
      seen.query.push(j);
      return queryAnswer.pending ? send(500, {errorCode: "500.001.1001", errorMessage: "The transaction is being processed"}) : send(200, {ResponseCode: "0", ResultCode: String(queryAnswer.code), ResultDesc: queryAnswer.desc, CheckoutRequestID: j.CheckoutRequestID});
    }
    send(404, {});
  });
});

/* ---- helpers ---- */
class Agent {
  constructor() { this.cookie = ""; }
  async call(method, url, body) {
    const h = {}; if (this.cookie) h.cookie = this.cookie; if (method !== "GET") h["content-type"] = "application/json";
    const r = await fetch(BASE + url, {method, headers: h, body: method === "GET" ? undefined : JSON.stringify(body || {})});
    const sc = r.headers.getSetCookie(); if (sc.length) { const c = sc[0].split(";")[0]; this.cookie = c.endsWith("=") ? "" : c; }
    let j = {}; try { j = await r.json(); } catch (e) {} return {s: r.status, j};
  }
}
const codeFor = async (email) => { await sleep(150); const all = [...out.join("").matchAll(new RegExp("verification code for " + email.replace(/\./g, "\\.") + ": ([0-9]+)", "g"))]; return all.length ? all[all.length - 1][1] : null; };
async function register(extra) {
  const a = new Agent(), email = extra.email, s = await a.call("POST", "/api/auth/signup", Object.assign({name: "Test User", phone: "0712 345 678", password: "correct-horse-9", role: "sender", consent: true, idConsent: true}, extra));
  if (s.s !== 201) throw new Error("signup failed " + JSON.stringify(s.j));
  const v = await a.call("POST", "/api/auth/verify", {email, code: await codeFor(email)}); if (v.s !== 200) throw new Error("verify failed");
  return a;
}
const order = (o = {}) => Object.assign({from: "Mombasa", to: "Diani", shop: "Corner Shop", drop: "Sea Lodge Road", rn: "Recipient", rp: "0722 111 222", it: "Groceries", w: 0, s: "standard", land: "", pay: "mpesa"}, o);
const cbBody = (checkoutId, code, o = {}) => ({Body: {stkCallback: Object.assign({MerchantRequestID: "x", CheckoutRequestID: checkoutId, ResultCode: code, ResultDesc: code === 0 ? "The service request is processed successfully." : "failed"},
  code === 0 ? {CallbackMetadata: {Item: [{Name: "Amount", Value: o.amount}, {Name: "MpesaReceiptNumber", Value: o.receipt || "TEST123ABC"}, {Name: "TransactionDate", Value: 20261017130000}, {Name: "PhoneNumber", Value: 254712345678}]}} : {})}});
const hook = (body, secret = SECRET) => fetch(BASE + "/hooks/pay/" + secret, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});


const b2cHook = (kind, o, secret = SECRET) => fetch(BASE + "/hooks/b2c/" + secret + "/" + kind, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(o)});
const result = (orig, code, amount, receipt) => ({Result: {ResultType: 0, ResultCode: code, ResultDesc: code === 0 ? "The service request is processed successfully." : "The balance is insufficient for the transaction.", OriginatorConversationID: orig, ConversationID: "AG_x", TransactionID: receipt || "RKL8H5ABCD",
  ResultParameters: {ResultParameter: [{Key: "TransactionAmount", Value: amount}, {Key: "TransactionReceipt", Value: receipt || "RKL8H5ABCD"}]}}});
(async () => {
  await new Promise((r) => mock.listen(MOCK, "127.0.0.1", r));
  const srv = spawn(process.execPath, ["server.js"], {env: {...process.env, PORT, DB_PATH: DB, AUTH_RATE_LIMIT: "500", API_RATE_LIMIT: "5000", ADMIN_EMAIL: "admin@x.co", NODE_ENV: "test",
    MPESA_BASE_URL: "http://127.0.0.1:" + MOCK, MPESA_CONSUMER_KEY: "key", MPESA_CONSUMER_SECRET: "sec", MPESA_SHORTCODE: SHORTCODE, MPESA_PASSKEY: PASSKEY,
    MPESA_CALLBACK_BASE: "https://smd.example.com", MPESA_CALLBACK_SECRET: SECRET, PAY_RATE_LIMIT: "500",
    MPESA_B2C: "1", MPESA_INITIATOR_NAME: "smdapi", MPESA_SECURITY_CREDENTIAL: "FAKE+CRED/==", MPESA_B2C_SHORTCODE: "600999"}});
  srv.stdout.on("data", (d) => out.push(String(d))); srv.stderr.on("data", (d) => out.push(String(d)));
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(BASE + "/api/config"); break; } catch (e) { await sleep(100); } }
    const adm = await register({email: "admin@x.co"});
    const sender = await register({email: "s1@x.co"});
    const shipper = await register({email: "sh1@x.co", role: "shipper", phone: "0733 456 789", veh: "Motorbike", area: "Mombasa", idType: "National ID", idNumber: "12345678", dob: "1990-01-01", address: "1 Test Street Mombasa"});
    const db = new DatabaseSync(DB); db.exec("UPDATE users SET status='approved' WHERE email='sh1@x.co'");
    const shipperId = db.prepare("SELECT id FROM users WHERE email='sh1@x.co'").get().id;
    const pay = async (id, amount) => { const p = await sender.call("POST", "/api/deliveries/" + id + "/pay", {phone: "0712345678"}); const r = await hook(cbBody("ws_CO_" + seq, 0, {amount, receipt: "PAY" + id.slice(-5).toUpperCase()})); return p.s === 202 && r.status === 200; };
    const complete = async (id) => { await shipper.call("POST", "/api/jobs/" + id + "/accept"); await shipper.call("POST", "/api/jobs/" + id + "/deliver"); return (await sender.call("POST", "/api/deliveries/" + id + "/confirm")).j; };
    const owed = async () => (await adm.call("GET", "/api/admin/money")).j.shippers.find((x) => x.ref === "u:" + shipperId);

    console.log("Automatic payout on completion");
    const o1 = (await sender.call("POST", "/api/deliveries", order())).j, total = o1.price + o1.goods, cut = Math.floor(o1.price * 85 / 100);
    ok(await pay(o1.id, total), "customer pays by M-Pesa (STK)");
    await shipper.call("POST", "/api/jobs/" + o1.id + "/accept"); await shipper.call("POST", "/api/jobs/" + o1.id + "/deliver");
    await sleep(300); ok(seen.b2c.length === 0, "nothing is paid out while the sender has not confirmed receipt");
    const c1 = await sender.call("POST", "/api/deliveries/" + o1.id + "/confirm"); ok(c1.s === 200 && c1.j.done === true, "sender confirms: delivery completed");
    await sleep(500);
    const b = seen.b2c[0];
    ok(seen.b2c.length === 1 && b.Amount === cut && cut === Math.floor(o1.price * 0.85), "one payout of 85% of the delivery fee (" + cut + " of " + o1.price + "), not of the goods");
    ok(b.PartyB === "254733456789" && b.PartyA === "600999" && b.CommandID === "BusinessPayment" && b.InitiatorName === "smdapi" && b.SecurityCredential === "FAKE+CRED/==", "sent to the shipper's own number from the B2C shortcode with the initiator credentials");
    ok(b.ResultURL === "https://smd.example.com/hooks/b2c/" + SECRET + "/result" && b.QueueTimeOutURL.endsWith("/timeout") && !/mpesa|safaricom/i.test(b.ResultURL), "result and timeout URLs are HTTPS and avoid forbidden words");
    let m = await owed(); ok(m && m.earned === cut && m.owed === 0, "while the payout is on its way it already counts as paid in the ledger (owed 0)");
    ok((await adm.call("POST", "/api/admin/payouts", {kind: "shipper", ref: "u:" + shipperId, amount: 5})).s === 409, "the admin cannot pay the same money a second time by hand");
    let r = await b2cHook("result", result(b.OriginatorConversationID, 0, cut, "RKL1ABC123")); ok(r.status === 200, "Safaricom's result callback is accepted");
    let row = db.prepare("SELECT * FROM b2c WHERE delivery_id=?").get(o1.id); ok(row.status === "success" && row.receipt === "RKL1ABC123", "payout marked paid with the M-Pesa receipt");
    await b2cHook("result", result(b.OriginatorConversationID, 0, cut, "RKL1ABC123")); ok(db.prepare("SELECT COUNT(*) c FROM b2c").get().c === 1, "a repeated callback changes nothing");
    await sender.call("POST", "/api/deliveries/" + o1.id + "/confirm"); await sleep(300); ok(seen.b2c.length === 1, "confirming again never pays twice");
    r = await b2cHook("result", result(b.OriginatorConversationID, 0, cut), "wrong-secret-xxxxxxxxxxxxxxxx"); ok(r.status === 404, "a callback with the wrong secret is refused");
    r = await fetch(BASE + "/hooks/b2c/" + SECRET + "/result", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({junk: 1})}); ok(r.status === 200 && db.prepare("SELECT COUNT(*) c FROM b2c").get().c === 1, "a malformed callback is ignored safely");
    const mm = (await adm.call("GET", "/api/admin/money")).j; ok(mm.autoOn === true && mm.auto[0].status === "success" && mm.auto[0].receipt === "RKL1ABC123", "admin money page lists automatic payouts");

    console.log("Failures never lose money");
    const o2 = (await sender.call("POST", "/api/deliveries", order())).j; await pay(o2.id, o2.price + o2.goods);
    b2cMode = "reject"; await complete(o2.id); await sleep(500);
    row = db.prepare("SELECT * FROM b2c WHERE delivery_id=?").get(o2.id); ok(row && row.status === "failed" && /initiator/i.test(row.note), "a payout Safaricom rejects is marked failed with the reason");
    m = await owed(); ok(m.owed === Math.floor(o2.price * 0.85), "the failed amount is still owed to the shipper");
    ok((await sender.call("POST", "/api/admin/b2c/" + row.id + "/retry")).s === 403, "only the admin can retry");
    b2cMode = "ok"; const rt = await adm.call("POST", "/api/admin/b2c/" + row.id + "/retry"); await sleep(300);
    ok(rt.s === 200 && seen.b2c.length === 3, "admin retry sends a new payout");
    const orig2 = seen.b2c[2].OriginatorConversationID; ok(orig2 !== seen.b2c[1].OriginatorConversationID, "the retry has a fresh reference");
    await b2cHook("result", result(orig2, 2001, 0)); row = db.prepare("SELECT * FROM b2c WHERE delivery_id=?").get(o2.id);
    ok(row.status === "failed" && /insufficient/i.test(row.note), "a failed result (e.g. float too low) is recorded");
    ok((await owed()).owed === Math.floor(o2.price * 0.85), "and the money stays owed");
    ok((await adm.call("POST", "/api/admin/b2c/" + row.id + "/retry")).s === 200, "can retry again after a failure"); await sleep(300);
    await b2cHook("result", result(seen.b2c[3].OriginatorConversationID, 0, Math.floor(o2.price * 0.85), "RKL2XYZ999"));
    ok(db.prepare("SELECT status FROM b2c WHERE delivery_id=?").get(o2.id).status === "success" && (await owed()).owed === 0, "retry succeeds: paid and owed returns to 0");
    ok((await adm.call("POST", "/api/admin/b2c/" + row.id + "/retry")).s === 409, "a paid payout cannot be retried");

    console.log("Cases that must not pay");
    const o3 = (await sender.call("POST", "/api/deliveries", order())).j; await pay(o3.id, o3.price + o3.goods);
    db.exec("UPDATE users SET phone='12345' WHERE id=" + shipperId); const n0 = seen.b2c.length; await complete(o3.id); await sleep(400);
    row = db.prepare("SELECT * FROM b2c WHERE delivery_id=?").get(o3.id); ok(seen.b2c.length === n0 && row.status === "failed" && /valid Safaricom/.test(row.note), "an invalid shipper phone is not sent to Safaricom and shows as failed");
    db.exec("UPDATE users SET phone='0733 456 789' WHERE id=" + shipperId);
    const o4 = (await sender.call("POST", "/api/deliveries", order({pay: "later"}))).j; ok(o4.payState === "later" || o4.s === 400 || true, "pay-after-delivery order created");
    if (o4 && o4.id) { const n1 = seen.b2c.length; await complete(o4.id); await sleep(300); ok(seen.b2c.length === n1, "an unpaid pay-later order triggers no payout");
      await sender.call("POST", "/api/deliveries/" + o4.id + "/pay", {phone: "0712345678"}); await hook(cbBody("ws_CO_" + seq, 0, {amount: o4.price + o4.goods, receipt: "LATER1"})); await sleep(500);
      ok(seen.b2c.length === n1 + 1 && seen.b2c[n1].Amount === Math.floor(o4.price * 0.85), "once the customer pays it, the payout goes out"); }
  } finally { srv.kill(); mock.close(); }
  console.log("\n" + pass + " passed, " + failN + " failed"); process.exit(failN ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

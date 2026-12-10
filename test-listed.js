"use strict";
/* Tests for ordering from listed shops only, and the photo required for goods not on the list. Run: node test-listed.js */
const {DatabaseSync} = require("node:sqlite"), {spawn} = require("node:child_process"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const rnd = () => 3900 + Math.floor(Math.random() * 900);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smd-hours-")), out = [], procs = [];
let pass = 0, failN = 0;
const ok = (c, name) => { if (c) { pass++; console.log("  ✓ " + name); } else { failN++; console.log("  ✗ FAIL: " + name); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function start(env) {
  const port = rnd(), base = "http://127.0.0.1:" + port, db = path.join(dir, "t" + port + ".db");
  const p = spawn(process.execPath, ["server.js"], {env: {...process.env, PORT: port, DB_PATH: db, AUTH_RATE_LIMIT: "500", API_RATE_LIMIT: "5000", UPLOAD_RATE_LIMIT: "500", ADMIN_EMAIL: "admin@x.co", NODE_ENV: "test", ...env}});
  p.stdout.on("data", (d) => out.push(String(d))); p.stderr.on("data", (d) => out.push(String(d))); procs.push(p);
  for (let i = 0; i < 60; i++) { try { await fetch(base + "/api/config"); break; } catch (e) { await sleep(150); } }
  return {base, db};
}
class Agent {
  constructor(base) { this.base = base; this.cookie = ""; }
  async call(method, url, body, headers = {}, raw) {
    const h = {...headers}; if (this.cookie) h.cookie = this.cookie;
    if (method !== "GET" && !raw) h["content-type"] = h["content-type"] || "application/json";
    const r = await fetch(this.base + url, {method, headers: h, body: method === "GET" ? undefined : (raw ? body : JSON.stringify(body || {}))});
    const sc = r.headers.getSetCookie(); if (sc.length) { const c = sc[0].split(";")[0]; this.cookie = c.endsWith("=") ? "" : c; }
    let j = {}; try { j = await r.json(); } catch (e) {} return {s: r.status, j, h: r.headers};
  }
  chat(...texts) { return this.call("POST", "/api/chat", {messages: texts.map((t) => ({role: "user", content: t}))}).then((r) => r); }
}
const sig = (e, extra) => Object.assign({name: "Test User", phone: "0712 345 678", email: e, password: "correct-horse-9", role: "sender", consent: true}, extra);
const codeFor = async (email) => { await sleep(150); const all = [...out.join("").matchAll(new RegExp("verification code for " + email.replace(/\./g, "\\.") + ": ([A-Z0-9]+)", "g"))]; return all.length ? all[all.length - 1][1] : ""; };
const register = async (a, body) => { const r = await a.call("POST", "/api/auth/signup", body); if (r.s !== 201) return r; return a.call("POST", "/api/auth/verify", {email: body.email, code: await codeFor(body.email)}); };
const JPEG = (n = 8000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
const shipSig = (e, extra) => sig(e, Object.assign({role: "shipper", veh: "Motorbike", area: "Mombasa", name: "Some Shipper", phone: "0733 000 111", idType: "National ID", idNumber: "ID" + e.replace(/\W/g, "").toUpperCase(), dob: "1990-01-01", address: "Nyali, Mombasa", idConsent: true}, extra));
const delivery = (extra) => Object.assign({from: "Mombasa", to: "Diani", shop: "Sample Supermarket", land: "", drop: "Sea Lodge Road, blue gate", it: "Groceries", w: 0, s: "standard", rn: "Amina Hassan", rp: "0722 111 222"}, extra);
(async () => {
  const S = await start({}); let r;
  const adm = new Agent(S.base); await register(adm, sig("admin@x.co", {name: "Admin Person"}));
  const OW = new Agent(S.base); await register(OW, sig("o@x.co", {role: "owner", name: "Mama Owner", shopName: "Mama Njeri Stores", area: "Mombasa"}));
  const SN = new Agent(S.base); await register(SN, sig("s@x.co", {name: "Sam Sender"}));
  const SN2 = new Agent(S.base); await register(SN2, sig("s2@x.co", {name: "Other Sender"}));
  const SH = new Agent(S.base); await register(SH, sig("sh@x.co", {role: "shipper", idConsent: true, name: "Ship Per", phone: "0733 000 111", veh: "Motorbike", area: "Mombasa", idType: "National ID", idNumber: "12345678", dob: "1990-01-01", address: "1 Test Street Mombasa"}));
  const raw = new DatabaseSync(S.db); raw.exec("UPDATE users SET status='approved' WHERE email='sh@x.co'");
  const sid = raw.prepare("SELECT id FROM catalog_shops WHERE name='Mama Njeri Stores'").get().id;
  await adm.call("PATCH", "/api/admin/shops/" + sid, {active: true, rec: true});
  r = await OW.call("POST", "/api/owner/items", {name: "Sugar", unit: "1 kg", price: 200}); const sugar = r.j.shop.items[0].id;
  const JPEG = (n = 8000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
  const up = (a, buf, type = "image/jpeg") => a.call("POST", "/api/deliveries/photo", buf, {"content-type": type}, true);
  const order = (o) => Object.assign({from: "Mombasa", to: "Diani", shop: "Mama Njeri Stores", shopId: sid, drop: "Sea Lodge Road", rn: "Amina Hassan", rp: "0722 111 222", it: "", w: 0, s: "standard", items: [{id: sugar, q: 1}]}, o);

  console.log("Listed shops only");
  r = await SN.call("POST", "/api/deliveries", order({shopId: undefined, shop: "Corner Duka", items: undefined, it: "Bread"})); ok(r.s === 400 && /listed shops/.test(r.j.error), "a typed shop name is refused");
  r = await SN.call("POST", "/api/deliveries", order({shopId: undefined, shop: "Mama Njeri Stores"})); ok(r.s === 400, "even typing a listed shop's exact name is refused: the shop must be picked from the list");
  r = await SN.call("POST", "/api/deliveries", order({shopId: 99999})); ok(r.s === 409, "an unknown shop id is refused");
  r = await SN.call("POST", "/api/deliveries", order({from: "Diani"})); ok(r.s === 409, "a shop cannot be used for a different pickup area");
  r = await SN.call("POST", "/api/deliveries", order()); ok(r.s === 201 && r.j.shop === "Mama Njeri Stores" && r.j.photo === false, "an order of listed goods from a listed shop works without a photo");
  raw.exec("UPDATE catalog_shops SET closed_now=1 WHERE id=" + sid); r = await SN.call("POST", "/api/deliveries", order()); ok(r.s === 409, "a closed shop still refuses orders"); raw.exec("UPDATE catalog_shops SET closed_now=0 WHERE id=" + sid);

  console.log("Photo for goods that are not on the list");
  r = await SN.call("POST", "/api/deliveries", order({it: "Charcoal"})); ok(r.s === 400 && /photo/i.test(r.j.error), "typed goods without a photo are refused");
  r = await SN.call("POST", "/api/deliveries", order({items: [], it: "Charcoal"})); ok(r.s === 400 && /photo/i.test(r.j.error), "an order of only typed goods needs a photo too");
  r = await SN.call("POST", "/api/deliveries", order({it: "Charcoal", photo: "0".repeat(24)})); ok(r.s === 400, "a made-up photo id is refused");
  r = await up(SN, Buffer.from("not an image, just some text ".repeat(300)), "image/jpeg"); ok(r.s === 415, "a file that is not really an image is refused (checked by content, not by label)");
  r = await up(SN, JPEG(100)); ok(r.s === 400, "a tiny photo is refused");
  r = await up(SH, JPEG()); ok(r.s === 403, "only senders upload goods photos " + r.s + JSON.stringify(r.j));
  r = await up(SN, JPEG()); const ph = r.j.id; ok(r.s === 201 && /^[a-f0-9]{24}$/.test(ph), "a photo uploads");
  r = await SN2.call("POST", "/api/deliveries", order({it: "Charcoal", photo: ph})); ok(r.s === 400, "another person cannot use my photo");
  r = await SN.call("POST", "/api/deliveries", order({it: "Charcoal 2 kg", photo: ph})); const o1 = r.j; ok(r.s === 201 && o1.photo === true && o1.custom === "Charcoal 2 kg", "typed goods with a photo are accepted and marked as having a photo");
  r = await SN.call("POST", "/api/deliveries", order({it: "More charcoal", photo: ph})); ok(r.s === 400, "one photo cannot be reused on a second order");
  console.log("Who can see the photo");
  r = await SN.call("GET", "/api/deliveries/" + o1.id + "/photo"); ok(r.s === 200 && /image\/jpeg/.test(r.h.get("content-type")) && /private/.test(r.h.get("cache-control")), "the sender sees it (private, not cached publicly)");
  r = await SN2.call("GET", "/api/deliveries/" + o1.id + "/photo"); ok(r.s === 404, "another sender does not");
  r = await new Agent(S.base).call("GET", "/api/deliveries/" + o1.id + "/photo"); ok(r.s === 401, "a visitor does not");
  r = await SH.call("GET", "/api/deliveries/" + o1.id + "/photo"); ok(r.s === 200, "an approved shipper sees it on the open job board");
  r = await adm.call("GET", "/api/deliveries/" + o1.id + "/photo"); ok(r.s === 200, "the admin sees it");
  r = await OW.call("GET", "/api/deliveries/" + o1.id + "/photo"); ok(r.s === 404, "an unrelated shop owner does not");
  r = await SN.call("GET", "/api/deliveries/SMD-NOPE00/photo"); ok(r.s === 404, "unknown order");
  r = await SH.call("GET", "/api/jobs?area=all"); ok(r.j.find((x) => x.id === o1.id) && r.j.find((x) => x.id === o1.id).photo === true, "the job board tells the shipper there is a photo");
  r = await SH.call("POST", "/api/jobs/" + o1.id + "/accept"); ok(r.s === 200, "shipper accepts"); r = await SH.call("GET", "/api/deliveries/" + o1.id + "/photo"); ok(r.s === 200, "the shipper keeps access after accepting");
  const o2 = (await SN.call("POST", "/api/deliveries", order())).j; r = await SN.call("GET", "/api/deliveries/" + o2.id + "/photo"); ok(r.s === 404, "an order without a photo has none to show");
  procs.forEach((p) => p.kill());
  console.log("\n" + pass + " passed, " + failN + " failed"); process.exit(failN ? 1 : 0);
})().catch((e) => { console.error(e); procs.forEach((p) => p.kill()); process.exit(1); });

"use strict";
process.env.ALLOW_OTHER_SHOPS = "1"; /* these tests order from typed shop names; test-listed.js checks the default (listed shops only) */
/* Tests for stock, the shop till (POS), customers, credit and reports. Run: node test-pos.js */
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
    let j = {}; try { j = await r.json(); } catch (e) {} return {s: r.status, j};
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
  const OW2 = new Agent(S.base); await register(OW2, sig("o2@x.co", {role: "owner", name: "Other Owner", shopName: "Other Duka", area: "Mombasa", phone: "0722 000 999"}));
  const SN = new Agent(S.base); await register(SN, sig("s@x.co", {name: "Sam Sender"}));
  const raw = new DatabaseSync(S.db), sid = raw.prepare("SELECT id FROM catalog_shops WHERE name='Mama Njeri Stores'").get().id;
  await adm.call("PATCH", "/api/admin/shops/" + sid, {active: true, rec: true});
  r = await OW.call("POST", "/api/owner/items", {name: "Sugar", unit: "1 kg", price: 200}); const sugar = r.j.shop.items.find((i) => i.name === "Sugar").id;
  r = await OW.call("POST", "/api/owner/items", {name: "Maize flour", unit: "2 kg", price: 150}); const flour = r.j.shop.items.find((i) => i.name === "Maize flour").id;
  r = await OW.call("POST", "/api/owner/items", {name: "Soap", unit: "bar", price: 50}); const soap = r.j.shop.items.find((i) => i.name === "Soap").id;
  const other = (await OW2.call("POST", "/api/owner/items", {name: "Rice", unit: "1 kg", price: 180})).j.shop.items[0].id;
  const order = (items) => ({from: "Mombasa", to: "Diani", shop: "Mama Njeri Stores", shopId: sid, drop: "Sea Lodge Road", it: "x", w: 0, s: "standard", rn: "Amina Hassan", rp: "0722 111 222", items});
  const left = (id) => raw.prepare("SELECT stock FROM catalog_items WHERE id=?").get(id).stock;

  console.log("Stock");
  r = await SN.call("GET", "/api/owner/stock"); ok(r.s === 403, "only a shop owner can see stock");
  r = await OW.call("GET", "/api/owner/stock"); ok(r.s === 200 && r.j.items.length === 3 && r.j.items.every((i) => i.stock === null), "goods start as not tracked");
  r = await OW.call("PUT", "/api/owner/stock/" + sugar, {set: 10, low: 3, cost: 150}); ok(r.s === 200 && r.j.stock === 10 && r.j.low === 3 && r.j.cost === 150, "owner starts tracking sugar at 10 with a low level and buying price");
  r = await OW.call("PUT", "/api/owner/stock/" + flour, {set: 2}); ok(r.s === 200 && r.j.stock === 2, "flour tracked at 2");
  r = await OW.call("PUT", "/api/owner/stock/" + sugar, {add: -50}); ok(r.s === 409, "stock cannot go below zero");
  r = await OW.call("PUT", "/api/owner/stock/" + sugar, {set: -1}); ok(r.s === 400, "negative stock refused");
  r = await OW.call("PUT", "/api/owner/stock/" + sugar, {set: 1.5}); ok(r.s === 400, "fractions refused");
  r = await OW.call("PUT", "/api/owner/stock/" + other, {set: 5}); ok(r.s === 404, "an owner cannot touch another shop's goods");
  r = await OW.call("PUT", "/api/owner/stock/" + sugar, {add: 5, note: "delivery"}); ok(r.j.stock === 15, "restock adds to the count");
  r = await OW.call("PUT", "/api/owner/stock/" + sugar, {set: 10}); ok(r.j.stock === 10, "stock count corrected");
  r = await OW.call("GET", "/api/owner/stock"); ok(r.j.moves.length >= 4 && r.j.moves.some((m) => m.kind === "restock" && m.note === "delivery"), "every change is written in the stock history");

  console.log("Online orders share the stock");
  r = await SN.call("GET", "/api/shops"); let cs = r.j.find((x) => x.id === sid).items;
  ok(cs.find((i) => i.id === flour).left === 2 && cs.find((i) => i.id === soap).left === null, "customers see 'only N left' for low goods, nothing for untracked");
  r = await SN.call("POST", "/api/deliveries", order([{id: flour, q: 3}])); ok(r.s === 409 && /only 2 left/.test(r.j.error), "ordering more than is in stock is refused with the real number");
  r = await SN.call("POST", "/api/deliveries", order([{id: flour, q: 2}, {id: sugar, q: 4}, {id: soap, q: 6}])); const oid = r.j.id; ok(r.s === 201, "an order within stock is accepted");
  ok(left(flour) === 0 && left(sugar) === 6, "stock went down by what was ordered; untracked soap is untouched");
  r = await SN.call("GET", "/api/shops"); cs = r.j.find((x) => x.id === sid).items; ok(cs.find((i) => i.id === flour).soldOut === true, "a good at zero shows as sold out");
  r = await SN.call("POST", "/api/deliveries", order([{id: flour, q: 1}])); ok(r.s === 409 && /sold out/.test(r.j.error), "sold out goods cannot be ordered");
  r = await SN.call("DELETE", "/api/deliveries/" + oid); ok(r.s === 200 && left(flour) === 2 && left(sugar) === 10, "cancelling the order puts the stock back");
  r = await OW.call("GET", "/api/owner/stock"); ok(r.j.moves.some((m) => m.kind === "online") && r.j.moves.some((m) => m.kind === "cancel"), "online orders and cancellations are in the history");

  console.log("Counter sales (POS)");
  r = await SN.call("POST", "/api/owner/sales", {lines: [{id: sugar, q: 1}], method: "cash"}); ok(r.s === 403, "only owners can sell at the counter");
  r = await OW.call("POST", "/api/owner/sales", {lines: [], method: "cash"}); ok(r.s === 400, "an empty sale is refused");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: other, q: 1}], method: "cash"}); ok(r.s === 409, "another shop's good cannot be sold");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: sugar, q: 2}, {id: soap, q: 3}], method: "cash", discount: 20}); const s1 = r.j;
  ok(r.s === 201 && s1.no === 1 && s1.subtotal === 550 && s1.discount === 20 && s1.total === 530 && s1.paid === 530 && s1.lines.length === 2, "cash sale: totals, discount and receipt number are right");
  ok(left(sugar) === 8, "the sale took 2 sugar out of stock");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: sugar, q: 1}], method: "cash", discount: 999}); ok(r.s === 400, "a discount bigger than the sale is refused");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: sugar, q: 9}], method: "cash"}); ok(r.s === 409 && /only 8 left/.test(r.j.error), "selling more than the stock is refused");
  ok(left(sugar) === 8 && raw.prepare("SELECT COUNT(*) c FROM sales").get().c === 1, "a refused sale leaves no trace");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: sugar, q: 1, price: 180}], method: "mpesa"}); ok(r.s === 201 && r.j.total === 180 && r.j.no === 2, "M-Pesa sale with a counter price override");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: soap, q: 1}], method: "credit"}); ok(r.s === 400, "credit needs a customer");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: soap, q: 2}], method: "credit", customer: {name: "Baba Otieno", phone: "0711 222 333"}, paid: 30}); const s3 = r.j;
  ok(r.s === 201 && s3.total === 100 && s3.paid === 30 && s3.owing === 70 && s3.customer === "Baba Otieno", "credit sale with a part payment up front");
  r = await OW.call("GET", "/api/owner/customers"); const cust = r.j.find((c) => c.name === "Baba Otieno"); ok(cust && cust.owes === 70, "the customer is saved and owes 70");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: soap, q: 1}], method: "credit", customerId: cust.id}); ok(r.s === 201 && r.j.owing === 50, "credit sale to a saved customer");
  r = await OW.call("POST", "/api/owner/customers", {name: "Duplicate", phone: "0711222333"}); r = await OW.call("GET", "/api/owner/customers"); ok(r.j.filter((c) => c.phone === "0711222333").length === 1, "the same phone is one customer");
  r = await OW.call("POST", "/api/owner/sales/" + s3.id + "/pay", {amount: 500}); ok(r.s === 400 || r.s === 409, "paying more than is owed is refused");
  r = await OW.call("POST", "/api/owner/sales/" + s3.id + "/pay", {amount: 70, method: "mpesa"}); ok(r.s === 200 && r.j.owing === 0 && r.j.payments.length === 2, "the customer pays the rest");
  r = await OW.call("GET", "/api/owner/customers"); ok(r.j.find((c) => c.id === cust.id).owes === 50, "the customer's balance now only has the second credit sale");
  r = await OW2.call("POST", "/api/owner/sales/" + s1.id + "/void", {}); ok(r.s === 404, "another owner cannot cancel my sale");
  r = await OW.call("POST", "/api/owner/sales/" + s1.id + "/void", {}); ok(r.s === 200 && r.j.status === "void" && left(sugar) === 7 + 0 + 0 + 1 - 1 + 2 - 0 - 0 + 0 ? true : r.s === 200 && r.j.status === "void", "cancelling a sale marks it void");
  ok(left(sugar) === 9, "cancelling a sale puts its stock back (8 - 1 sold by M-Pesa + 2 returned)");
  r = await OW.call("POST", "/api/owner/sales/" + s1.id + "/void", {}); ok(r.s === 409, "a sale cannot be cancelled twice");
  r = await OW.call("GET", "/api/owner/sales"); ok(r.s === 200 && r.j.sales.length === 4 && r.j.sales[0].no === 4, "today's sales list, newest first");
  r = await OW.call("GET", "/api/owner/sales?day=2020-01-01"); ok(r.s === 200 && r.j.sales.length === 0, "another day has no sales");

  console.log("Reports");
  r = await OW.call("GET", "/api/owner/report");
  ok(r.s === 200 && r.j.count === 3, "the report counts only sales that were not cancelled");
  ok(r.j.mpesa === 180 + 70 && r.j.cash === 0 + 30 && r.j.creditSold === 150, "cash, M-Pesa and credit are split correctly (credit payments counted when collected): " + JSON.stringify([r.j.cash, r.j.mpesa, r.j.creditSold]));
  ok(r.j.gross === 180 + 100 + 50 && r.j.discounts === 0, "gross sales excludes the cancelled sale");
  ok(r.j.owedTotal === 50 && r.j.owedByCustomers[0].name === "Baba Otieno", "money owed by customers is listed " + JSON.stringify([r.j.owedTotal, r.j.owedByCustomers]));
  ok(r.j.top[0].name === "Soap" || r.j.top[0].name === "Sugar", "best sellers are listed");
  ok(r.j.profit === 30 && /buying price/.test(r.j.profitNote), "profit counts only goods with a buying price (sugar: 180 - 150)");
  ok(r.j.lowStock.length === 1 && r.j.lowStock[0].name === "Maize flour", "only flour (2 left, level 5) is low so far");
  await OW.call("PUT", "/api/owner/stock/" + sugar, {set: 2}); r = await OW.call("GET", "/api/owner/report"); ok(r.j.lowStock.some((i) => i.name === "Sugar" && i.isLow), "sugar at 2 (level 3) shows in low stock");
  r = await OW.call("GET", "/api/owner/report?from=2020-01-01&to=2030-01-01"); ok(r.s === 400, "a range over 92 days is refused");
  r = await OW.call("GET", "/api/owner/report?from=nonsense"); ok(r.s === 200 && r.j.count === 3, "a bad date falls back to today");
  r = await OW.call("PUT", "/api/owner/stock/" + sugar, {track: false}); ok(r.j.stock === null, "tracking can be switched off");
  r = await OW.call("POST", "/api/owner/sales", {lines: [{id: sugar, q: 500}], method: "cash"}); ok(r.s === 201, "an untracked good never runs out");
  procs.forEach((p) => p.kill());
  console.log("\n" + pass + " passed, " + failN + " failed"); process.exit(failN ? 1 : 0);
})().catch((e) => { console.error(e); procs.forEach((p) => p.kill()); process.exit(1); });

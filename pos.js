"use strict";
/* Shop stock and point of sale. A shop owner can track how many of each good is in stock, sell over the counter (cash, M-Pesa to their own till, or on credit),
   keep customers, and see daily reports. Online delivery orders and counter sales share the same stock count. Stock is only tracked for goods the owner switches on
   (stock = NULL means "not tracked": the good is always available). All money is whole Kenya shillings. */
const EAT = 3 * 3600e3;
const dayStart = (ms) => Math.floor((ms + EAT) / 864e5) * 864e5 - EAT;           /* 00:00 East Africa Time of the day containing ms */
const dayKey = (ms) => new Date(ms + EAT).toISOString().slice(0, 10);
const parseDay = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); if (!m) return null; const t = Date.UTC(+m[1], +m[2] - 1, +m[3]) - EAT; return Number.isFinite(t) && dayKey(t) === s ? t : null; };

async function init(q, addCol, db) {
  await addCol("catalog_items", "stock", "INTEGER");                          /* NULL = not tracked */
  await addCol("catalog_items", "low_at", "INTEGER NOT NULL DEFAULT 5");     /* warn when stock is at or below this */
  await addCol("catalog_items", "cost", "INTEGER");                           /* buying price, optional, only used for profit */
  await db.executeMultiple(`
CREATE TABLE IF NOT EXISTS stock_moves(id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL, item_id INTEGER, item TEXT NOT NULL, delta INTEGER NOT NULL, after_q INTEGER, kind TEXT NOT NULL, ref TEXT, note TEXT, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sm_shop ON stock_moves(shop_id, created);
CREATE TABLE IF NOT EXISTS customers(id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL, name TEXT NOT NULL, phone TEXT, created INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS cu_phone ON customers(shop_id, phone) WHERE phone IS NOT NULL AND phone<>'';
CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL, no INTEGER NOT NULL, cust_id INTEGER, cust_name TEXT, subtotal INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL,
  method TEXT NOT NULL, paid INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'done', note TEXT, uid INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS sa_no ON sales(shop_id, no);
CREATE INDEX IF NOT EXISTS sa_time ON sales(shop_id, created);
CREATE TABLE IF NOT EXISTS sale_lines(id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL, item_id INTEGER, name TEXT NOT NULL, unit TEXT, qty INTEGER NOT NULL, price INTEGER NOT NULL, cost INTEGER);
CREATE INDEX IF NOT EXISTS sl_sale ON sale_lines(sale_id);
CREATE TABLE IF NOT EXISTS sale_payments(id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL, amount INTEGER NOT NULL, method TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sp_sale ON sale_payments(sale_id);`);
}

/* ---- stock used by online orders (called from server.js) ---- */
async function log(q, shop_id, item_id, item, delta, after, kind, ref, note) {
  await q("INSERT INTO stock_moves(shop_id,item_id,item,delta,after_q,kind,ref,note,created) VALUES(?,?,?,?,?,?,?,?,?)").run(shop_id, item_id, item, delta, after, kind, ref || null, note || null, Date.now());
}
/* Take stock for goods. lines: [{i: item id, n: name, q: qty}]. Returns null, or a message when something is short (and nothing is taken). */
async function take(q, shopId, lines, kind, ref) {
  const done = [];
  for (const l of lines) {
    if (!l.i) continue;
    const it = await q("SELECT stock FROM catalog_items WHERE id=? AND shop_id=?").get(l.i, shopId);
    if (!it || it.stock == null) continue;                                                             /* not tracked */
    const r = await q("UPDATE catalog_items SET stock=stock-? WHERE id=? AND shop_id=? AND stock>=?").run(l.q, l.i, shopId, l.q);
    if (!r.changes) {
      for (const d of done) await q("UPDATE catalog_items SET stock=stock+? WHERE id=?").run(d.q, d.i);
      const now = (await q("SELECT stock FROM catalog_items WHERE id=?").get(l.i)).stock;
      return now > 0 ? l.n + ": only " + now + " left." : l.n + " is sold out.";
    }
    done.push(l);
  }
  for (const d of done) { const a = (await q("SELECT stock FROM catalog_items WHERE id=?").get(d.i)).stock; await log(q, shopId, d.i, d.n, -d.q, a, kind, ref); }
  return null;
}
async function give(q, shopId, lines, kind, ref) { /* put stock back (cancelled order, voided sale) */
  for (const l of lines) {
    if (!l.i) continue;
    const r = await q("UPDATE catalog_items SET stock=stock+? WHERE id=? AND shop_id=? AND stock IS NOT NULL").run(l.q, l.i, shopId);
    if (r.changes) { const a = (await q("SELECT stock FROM catalog_items WHERE id=?").get(l.i)).stock; await log(q, shopId, l.i, l.n, l.q, a, kind, ref); }
  }
}

function install(api, d) {
  const {q, need, wrap, bad, idp, myShop} = d, owner = need("owner");
  const int = (v, min, max, label) => (Number.isInteger(v) && v >= min && v <= max) ? v : bad(label + " must be a whole number from " + min + " to " + max + ".");
  const phoneOut = (p) => p ? String(p).replace(/[\s\-()]/g, "") : "";
  const view = (i) => ({id: i.id, name: i.name, unit: i.unit, price: i.price, active: !!i.active, stock: i.stock == null ? null : i.stock, low: i.low_at, cost: i.cost == null ? null : i.cost, isLow: i.stock != null && i.stock <= i.low_at});

  /* ----- stock ----- */
  api.get("/owner/stock", owner, wrap(async (req, res) => {
    const sh = await myShop(req);
    const items = (await q("SELECT * FROM catalog_items WHERE shop_id=? ORDER BY name COLLATE NOCASE, unit").all(sh.id)).map(view);
    const moves = await q("SELECT item,delta,after_q,kind,ref,note,created FROM stock_moves WHERE shop_id=? ORDER BY id DESC LIMIT 40").all(sh.id);
    res.json({items, moves});
  }));
  /* body: {track: bool, set: n | add: n, low: n, cost: n|null, note} */
  api.put("/owner/stock/:id", owner, wrap(async (req, res) => {
    const sh = await myShop(req), id = idp(req.params.id), b = req.body || {};
    const it = await q("SELECT * FROM catalog_items WHERE id=? AND shop_id=?").get(id, sh.id); if (!it) bad("Not found.", 404);
    if (b.low !== undefined) await q("UPDATE catalog_items SET low_at=? WHERE id=?").run(int(b.low, 0, 100000, "Low stock level"), id);
    if (b.cost !== undefined) await q("UPDATE catalog_items SET cost=? WHERE id=?").run(b.cost === null || b.cost === "" ? null : int(b.cost, 0, 10000000, "Buying price"), id);
    if (b.track === false) { await q("UPDATE catalog_items SET stock=NULL WHERE id=?").run(id); await log(q, sh.id, id, it.name, 0, null, "untrack", null, "Stock tracking switched off"); }
    else if (b.set !== undefined || b.add !== undefined || b.track === true) {
      const note = typeof b.note === "string" ? b.note.slice(0, 80) : null;
      if (b.set !== undefined) {
        const n = int(b.set, 0, 1000000, "Stock"); await q("UPDATE catalog_items SET stock=? WHERE id=?").run(n, id);
        await log(q, sh.id, id, it.name, it.stock == null ? n : n - it.stock, n, it.stock == null ? "start" : "adjust", null, note);
      } else if (b.add !== undefined) {
        const n = int(b.add, -1000000, 1000000, "Amount");
        if (it.stock == null) { if (n < 0) bad("Start tracking first by setting how many you have."); await q("UPDATE catalog_items SET stock=? WHERE id=?").run(n, id); await log(q, sh.id, id, it.name, n, n, "start", null, note); }
        else {
          const r = await q("UPDATE catalog_items SET stock=stock+? WHERE id=? AND stock+?>=0").run(n, id, n); if (!r.changes) bad("Stock cannot go below zero.", 409);
          await log(q, sh.id, id, it.name, n, (await q("SELECT stock FROM catalog_items WHERE id=?").get(id)).stock, n >= 0 ? "restock" : "adjust", null, note);
        }
      } else if (it.stock == null) { await q("UPDATE catalog_items SET stock=0 WHERE id=?").run(id); await log(q, sh.id, id, it.name, 0, 0, "start", null, null); }
    }
    res.json(view(await q("SELECT * FROM catalog_items WHERE id=?").get(id)));
  }));

  /* ----- customers ----- */
  const balances = async (shopId) => { const m = new Map(); for (const r of await q("SELECT cust_id, SUM(total-paid) b FROM sales WHERE shop_id=? AND status='done' AND cust_id IS NOT NULL GROUP BY cust_id").all(shopId)) m.set(r.cust_id, r.b); return m; };
  api.get("/owner/customers", owner, wrap(async (req, res) => {
    const sh = await myShop(req), bal = await balances(sh.id);
    res.json((await q("SELECT id,name,phone FROM customers WHERE shop_id=? ORDER BY name COLLATE NOCASE LIMIT 500").all(sh.id)).map((c) => ({...c, owes: bal.get(c.id) || 0})));
  }));
  async function saveCustomer(shopId, name, phone) {
    name = String(name || "").trim().replace(/[\u0000-\u001f]/g, "").slice(0, 60); if (name.length < 2) bad("Enter the customer's name.");
    phone = phoneOut(phone); if (phone && !/^(\+?254|0)[17]\d{8}$/.test(phone)) bad("Customer phone looks like 0712 345 678.");
    if (phone) { const ex = await q("SELECT id FROM customers WHERE shop_id=? AND phone=?").get(shopId, phone); if (ex) return ex.id; }
    if ((await q("SELECT COUNT(*) c FROM customers WHERE shop_id=?").get(shopId)).c >= 2000) bad("Customer list is full.", 429);
    return Number((await q("INSERT INTO customers(shop_id,name,phone,created) VALUES(?,?,?,?)").run(shopId, name, phone || null, Date.now())).lastInsertRowid);
  }
  api.post("/owner/customers", owner, wrap(async (req, res) => { const sh = await myShop(req); res.status(201).json({id: await saveCustomer(sh.id, req.body.name, req.body.phone)}); }));

  /* ----- sales ----- */
  const saleView = async (s) => {
    const lines = await q("SELECT item_id,name,unit,qty,price FROM sale_lines WHERE sale_id=?").all(s.id), pays = await q("SELECT amount,method,created FROM sale_payments WHERE sale_id=? ORDER BY id").all(s.id);
    return {id: s.id, no: s.no, customer: s.cust_name || "", customerId: s.cust_id, subtotal: s.subtotal, discount: s.discount, total: s.total, method: s.method, paid: s.paid, owing: s.status === "void" ? 0 : s.total - s.paid, status: s.status, note: s.note || "", created: s.created, lines, payments: pays};
  };
  api.post("/owner/sales", owner, wrap(async (req, res) => {
    const sh = await myShop(req), b = req.body || {};
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 40) bad("Add 1 to 40 items to the sale.");
    if (!["cash", "mpesa", "credit"].includes(b.method)) bad("Choose cash, M-Pesa or credit.");
    const lines = [], seen = new Set();
    for (const l of b.lines) {
      const id = l && l.id, qty = l && l.q;
      if (!Number.isInteger(id) || seen.has(id)) bad("Check the items in the sale."); seen.add(id); int(qty, 1, 10000, "Quantity");
      const it = await q("SELECT * FROM catalog_items WHERE id=? AND shop_id=?").get(id, sh.id); if (!it) bad("An item in the sale is no longer on your list.", 409);
      const price = l.price === undefined || l.price === null ? it.price : int(l.price, 0, 10000000, "Price"); /* the owner may sell below or above list price at the counter */
      lines.push({i: id, n: it.name, u: it.unit, q: qty, p: price, c: it.cost});
    }
    const subtotal = lines.reduce((t, l) => t + l.p * l.q, 0), discount = b.discount === undefined ? 0 : int(b.discount, 0, subtotal, "Discount"), total = subtotal - discount;
    let custId = null, custName = "";
    if (b.customerId != null) { const c = await q("SELECT * FROM customers WHERE id=? AND shop_id=?").get(b.customerId, sh.id); if (!c) bad("Customer not found.", 404); custId = c.id; custName = c.name; }
    else if (b.customer && (b.customer.name || b.customer.phone)) { custId = await saveCustomer(sh.id, b.customer.name, b.customer.phone); custName = (await q("SELECT name FROM customers WHERE id=?").get(custId)).name; }
    if (b.method === "credit" && !custId) bad("Credit sales need a customer. Pick or add one.");
    let paid = b.method === "credit" ? (b.paid === undefined ? 0 : int(b.paid, 0, total, "Amount paid now")) : total;
    let sid = null, no = null;
    for (let i = 0; i < 6 && !sid; i++) {
      no = ((await q("SELECT MAX(no) m FROM sales WHERE shop_id=?").get(sh.id)).m || 0) + 1;
      try { sid = Number((await q("INSERT INTO sales(shop_id,no,cust_id,cust_name,subtotal,discount,total,method,paid,status,note,uid,created) VALUES(?,?,?,?,?,?,?,?,?,'done',?,?,?)").run(sh.id, no, custId, custName || (typeof b.customerName === "string" ? b.customerName.slice(0, 60) : null), subtotal, discount, total, b.method, paid, typeof b.note === "string" ? b.note.slice(0, 120) : null, req.user.id, Date.now())).lastInsertRowid); } catch (e) { sid = null; }
    }
    if (!sid) bad("Could not save the sale. Try again.", 500);
    const short = await take(q, sh.id, lines, "sale", "S" + no); if (short) { await q("DELETE FROM sales WHERE id=?").run(sid); bad(short, 409); }
    for (const l of lines) await q("INSERT INTO sale_lines(sale_id,item_id,name,unit,qty,price,cost) VALUES(?,?,?,?,?,?,?)").run(sid, l.i, l.n, l.u, l.q, l.p, l.c == null ? null : l.c);
    if (paid > 0 && b.method === "credit") await q("INSERT INTO sale_payments(sale_id,amount,method,created) VALUES(?,?,?,?)").run(sid, paid, b.payMethod === "mpesa" ? "mpesa" : "cash", Date.now());
    res.status(201).json(await saleView(await q("SELECT * FROM sales WHERE id=?").get(sid)));
  }));
  api.get("/owner/sales", owner, wrap(async (req, res) => {
    const sh = await myShop(req), from = parseDay(req.query.day) ?? dayStart(Date.now()), rows = await q("SELECT * FROM sales WHERE shop_id=? AND created>=? AND created<? ORDER BY id DESC LIMIT 200").all(sh.id, from, from + 864e5);
    const out = []; for (const s of rows) out.push(await saleView(s)); res.json({day: dayKey(from), sales: out});
  }));
  api.get("/owner/sales/:id", owner, wrap(async (req, res) => { const sh = await myShop(req), s = await q("SELECT * FROM sales WHERE id=? AND shop_id=?").get(idp(req.params.id), sh.id); if (!s) bad("Not found.", 404); res.json(await saleView(s)); }));
  api.post("/owner/sales/:id/pay", owner, wrap(async (req, res) => { /* a customer pays off credit */
    const sh = await myShop(req), s = await q("SELECT * FROM sales WHERE id=? AND shop_id=?").get(idp(req.params.id), sh.id); if (!s) bad("Not found.", 404);
    if (s.status !== "done" || s.method !== "credit") bad("Only open credit sales can take a payment.", 409);
    const amount = int(req.body.amount, 1, s.total - s.paid, "Amount");
    const r = await q("UPDATE sales SET paid=paid+? WHERE id=? AND status='done' AND paid+?<=total").run(amount, s.id, amount); if (!r.changes) bad("That payment is more than what is owed.", 409);
    await q("INSERT INTO sale_payments(sale_id,amount,method,created) VALUES(?,?,?,?)").run(s.id, amount, req.body.method === "mpesa" ? "mpesa" : "cash", Date.now());
    res.json(await saleView(await q("SELECT * FROM sales WHERE id=?").get(s.id)));
  }));
  api.post("/owner/sales/:id/void", owner, wrap(async (req, res) => {
    const sh = await myShop(req), s = await q("SELECT * FROM sales WHERE id=? AND shop_id=?").get(idp(req.params.id), sh.id); if (!s) bad("Not found.", 404);
    const r = await q("UPDATE sales SET status='void' WHERE id=? AND status='done'").run(s.id); if (!r.changes) bad("This sale is already cancelled.", 409);
    const lines = (await q("SELECT item_id,name,qty FROM sale_lines WHERE sale_id=?").all(s.id)).map((l) => ({i: l.item_id, n: l.name, q: l.qty}));
    await give(q, sh.id, lines, "void", "S" + s.no);
    res.json(await saleView(await q("SELECT * FROM sales WHERE id=?").get(s.id)));
  }));

  /* ----- report: one day (or a range) ----- */
  api.get("/owner/report", owner, wrap(async (req, res) => {
    const sh = await myShop(req), a = parseDay(req.query.from) ?? dayStart(Date.now()), bDay = parseDay(req.query.to) ?? a;
    if (bDay < a || bDay - a > 92 * 864e5) bad("Choose a date range of up to 92 days.");
    const to = bDay + 864e5, sales = await q("SELECT * FROM sales WHERE shop_id=? AND created>=? AND created<? AND status='done'").all(sh.id, a, to);
    const rep = {from: dayKey(a), to: dayKey(bDay), count: sales.length, gross: 0, discounts: 0, cash: 0, mpesa: 0, creditSold: 0, creditCollected: 0, profit: null};
    for (const s of sales) { rep.gross += s.total; rep.discounts += s.discount; if (s.method === "cash") rep.cash += s.total; else if (s.method === "mpesa") rep.mpesa += s.total; else rep.creditSold += s.total; }
    for (const p of await q("SELECT p.amount,p.method,p.sale_id FROM sale_payments p JOIN sales s ON s.id=p.sale_id WHERE s.shop_id=? AND p.created>=? AND p.created<? AND s.status='done'").all(sh.id, a, to)) { rep.creditCollected += p.amount; if (p.method === "mpesa") rep.mpesa += p.amount; else rep.cash += p.amount; }
    const lines = sales.length ? await q("SELECT l.name,l.unit,l.qty,l.price,l.cost FROM sale_lines l JOIN sales s ON s.id=l.sale_id WHERE s.shop_id=? AND s.created>=? AND s.created<? AND s.status='done'").all(sh.id, a, to) : [];
    const top = new Map(); let profit = 0, known = 0, unknown = 0;
    for (const l of lines) { const k = l.name + "|" + (l.unit || ""), t = top.get(k) || {name: l.name, unit: l.unit || "", qty: 0, revenue: 0}; t.qty += l.qty; t.revenue += l.qty * l.price; top.set(k, t); if (l.cost == null) unknown += l.qty * l.price; else { profit += l.qty * (l.price - l.cost); known += l.qty * l.price; } }
    rep.top = [...top.values()].sort((x, y) => y.revenue - x.revenue).slice(0, 10);
    if (known) { rep.profit = profit; rep.profitNote = unknown ? "Profit counts only items with a buying price set." : ""; }
    const owed = await q("SELECT c.name,c.phone,SUM(s.total-s.paid) owes FROM sales s JOIN customers c ON c.id=s.cust_id WHERE s.shop_id=? AND s.status='done' GROUP BY c.id HAVING owes>0 ORDER BY owes DESC LIMIT 50").all(sh.id);
    rep.owedByCustomers = owed; rep.owedTotal = owed.reduce((t, r) => t + r.owes, 0);
    rep.lowStock = (await q("SELECT * FROM catalog_items WHERE shop_id=? AND stock IS NOT NULL AND stock<=low_at ORDER BY stock, name COLLATE NOCASE LIMIT 100").all(sh.id)).map(view);
    const on = await q("SELECT COUNT(*) c, COALESCE(SUM(goods),0) g FROM deliveries WHERE shop_id=? AND at>=? AND at<?").get(sh.id, a, to); rep.online = {orders: on.c, goods: on.g};
    res.json(rep);
  }));
}
module.exports = {init, install, take, give, dayStart, dayKey, parseDay};

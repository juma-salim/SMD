"use strict";
/* Safaricom Daraja (M-Pesa Express / STK Push) client. No dependencies: uses Node's built-in fetch.
   Configuration comes from environment variables (see .env.example). Nothing here ever logs secrets or tokens. */

const SANDBOX = "https://sandbox.safaricom.co.ke", LIVE = "https://api.safaricom.co.ke";

const cfg = () => {
  const env = process.env.MPESA_ENV === "production" ? "production" : "sandbox";
  return {
    env,
    base: process.env.MPESA_BASE_URL || (env === "production" ? LIVE : SANDBOX), /* MPESA_BASE_URL is for tests only */
    key: process.env.MPESA_CONSUMER_KEY || "", secret: process.env.MPESA_CONSUMER_SECRET || "",
    shortcode: process.env.MPESA_SHORTCODE || "", passkey: process.env.MPESA_PASSKEY || "",
    /* CustomerPayBillOnline for a Paybill, CustomerBuyGoodsOnline for a Till (Buy Goods) number */
    type: process.env.MPESA_TXN_TYPE === "CustomerBuyGoodsOnline" ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline",
    /* For a Till, PartyB is the till number; for a Paybill it equals the shortcode. */
    partyB: process.env.MPESA_PARTY_B || process.env.MPESA_SHORTCODE || "",
    callbackBase: (process.env.MPESA_CALLBACK_BASE || "").replace(/\/+$/, ""), /* public HTTPS origin, e.g. https://smd.example.com */
    callbackSecret: process.env.MPESA_CALLBACK_SECRET || ""
  };
};
const enabled = () => { const c = cfg(); return !!(c.key && c.secret && c.shortcode && c.passkey && c.partyB && /^https:\/\//.test(c.callbackBase) && c.callbackSecret.length >= 24) || (!!process.env.MPESA_BASE_URL && !!(c.key && c.secret)); };
const callbackUrl = () => { const c = cfg(); return c.callbackBase + "/hooks/pay/" + c.callbackSecret; }; /* path deliberately avoids the word "mpesa": Daraja rejects such callback URLs */

/* 07XX / 01XX / +2547XX / 2547XX  ->  2547XXXXXXXX (the only format Daraja accepts) */
function toMsisdn(p) {
  const n = String(p || "").replace(/[\s\-()]/g, "").replace(/^\+/, "");
  const m = /^(?:254|0)([17]\d{8})$/.exec(n);
  return m ? "254" + m[1] : null;
}

/* Daraja timestamp: YYYYMMDDHHmmss in East Africa Time (UTC+3, no DST) */
function timestamp(d = new Date()) {
  const e = new Date(d.getTime() + 3 * 3600e3), p = (n) => String(n).padStart(2, "0");
  return e.getUTCFullYear() + p(e.getUTCMonth() + 1) + p(e.getUTCDate()) + p(e.getUTCHours()) + p(e.getUTCMinutes()) + p(e.getUTCSeconds());
}

class MpesaError extends Error {
  constructor(msg, extra) { super(msg); Object.assign(this, extra); }
}

/* OAuth token: valid ~1 hour, cached in memory and refreshed a minute early. Concurrent callers share one request. */
let tok = {v: "", exp: 0}, tokP = null;
async function token() {
  if (tok.v && Date.now() < tok.exp) return tok.v;
  if (tokP) return tokP;
  const c = cfg();
  tokP = (async () => {
    const r = await fetch(c.base + "/oauth/v1/generate?grant_type=client_credentials", {
      headers: {Authorization: "Basic " + Buffer.from(c.key + ":" + c.secret).toString("base64")}, signal: AbortSignal.timeout(10000)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new MpesaError("M-Pesa authentication failed (check consumer key/secret and MPESA_ENV).", {status: r.status});
    tok = {v: j.access_token, exp: Date.now() + Math.max(60, (+j.expires_in || 3599) - 60) * 1000};
    return tok.v;
  })().finally(() => { tokP = null; });
  return tokP;
}

async function call(path, body, retry = true) {
  const c = cfg(), t = await token();
  const r = await fetch(c.base + path, {method: "POST", headers: {Authorization: "Bearer " + t, "Content-Type": "application/json"}, body: JSON.stringify(body), signal: AbortSignal.timeout(20000)});
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && retry) { tok = {v: "", exp: 0}; return call(path, body, false); } /* token revoked/expired early */
  return {ok: r.ok, status: r.status, j};
}

/* Ask the customer's phone for payment. Returns {merchantRequestId, checkoutRequestId} when Safaricom ACCEPTED the request
   (this is NOT payment: the result arrives later via the callback or a status query). */
async function stkPush({phone, amount, ref, desc}) {
  const c = cfg(), msisdn = toMsisdn(phone);
  if (!msisdn) throw new MpesaError("Enter a valid Safaricom number, e.g. 0712 345 678.", {user: true});
  if (!Number.isInteger(amount) || amount < 1 || amount > 250000) throw new MpesaError("Invalid amount.", {user: true});
  const ts = timestamp();
  const {ok, j} = await call("/mpesa/stkpush/v1/processrequest", {
    BusinessShortCode: c.shortcode, Password: Buffer.from(c.shortcode + c.passkey + ts).toString("base64"), Timestamp: ts,
    TransactionType: c.type, Amount: amount, PartyA: msisdn, PartyB: c.partyB, PhoneNumber: msisdn,
    CallBackURL: callbackUrl(), AccountReference: String(ref).slice(0, 12), TransactionDesc: String(desc || "Delivery").slice(0, 13)
  });
  if (!ok || String(j.ResponseCode) !== "0") {
    console.error("[mpesa] stkpush rejected:", j.errorCode || j.ResponseCode, j.errorMessage || j.ResponseDescription || "");
    throw new MpesaError("M-Pesa could not start the payment. Please try again in a moment.", {code: j.errorCode || j.ResponseCode});
  }
  return {merchantRequestId: j.MerchantRequestID, checkoutRequestId: j.CheckoutRequestID, msisdn};
}

/* Ask Safaricom what happened to a request (used when a callback is late or lost). */
async function stkQuery(checkoutRequestId) {
  const c = cfg(), ts = timestamp();
  const {ok, j} = await call("/mpesa/stkpushquery/v1/query", {
    BusinessShortCode: c.shortcode, Password: Buffer.from(c.shortcode + c.passkey + ts).toString("base64"), Timestamp: ts, CheckoutRequestID: checkoutRequestId
  });
  /* While the customer is still deciding Daraja answers HTTP 500 with errorCode 500.001.1001 ("being processed"): that means "still pending". */
  if (!ok) return {pending: true};
  if (j.ResultCode === undefined) return {pending: true};
  return {pending: false, code: Number(j.ResultCode), desc: String(j.ResultDesc || "")};
}

/* Parse the body Safaricom POSTs to our callback URL. Returns null when the shape is wrong. */
function parseCallback(body) {
  const cb = body && body.Body && body.Body.stkCallback;
  if (!cb || typeof cb.CheckoutRequestID !== "string") return null;
  const meta = {};
  for (const it of (cb.CallbackMetadata && Array.isArray(cb.CallbackMetadata.Item) ? cb.CallbackMetadata.Item : [])) if (it && it.Name) meta[it.Name] = it.Value;
  return {
    merchantRequestId: String(cb.MerchantRequestID || ""), checkoutRequestId: cb.CheckoutRequestID, code: Number(cb.ResultCode), desc: String(cb.ResultDesc || "").slice(0, 200),
    amount: meta.Amount === undefined ? null : Number(meta.Amount), receipt: meta.MpesaReceiptNumber ? String(meta.MpesaReceiptNumber).slice(0, 20) : null,
    phone: meta.PhoneNumber ? String(meta.PhoneNumber) : null
  };
}

/* Friendly text for the result codes customers actually hit */
function explain(code) {
  return {[-1]: "We did not get a response from your phone. Please try again.", 1: "Insufficient M-Pesa balance.", 1032: "You cancelled the payment request.", 1037: "The request timed out: no PIN was entered on your phone.", 2001: "Wrong M-Pesa PIN entered.",
    1001: "Another M-Pesa transaction is in progress on this number. Try again shortly.", 1019: "The payment request expired.", 1025: "Could not send the request to your phone. Try again."}[code] || "The payment was not completed.";
}

/* ---- Business to Customer (B2C): pay a shipper's phone straight from our M-Pesa business account ----
   Needs B2C enabled on your shortcode by Safaricom (a Paybill with the Business Payment feature, funded in its utility account) plus an API operator
   (initiator). Set MPESA_B2C=1, MPESA_INITIATOR_NAME and either MPESA_SECURITY_CREDENTIAL (ready made) or MPESA_INITIATOR_PASSWORD + the Safaricom
   certificate (MPESA_CERT_PEM, or MPESA_CERT_PATH to the .cer file). MPESA_B2C_SHORTCODE overrides the shortcode for payouts. */
const crypto = require("node:crypto"), fs = require("node:fs");
function securityCredential() {
  if (process.env.MPESA_SECURITY_CREDENTIAL) return process.env.MPESA_SECURITY_CREDENTIAL.trim();
  const pw = process.env.MPESA_INITIATOR_PASSWORD; let pem = (process.env.MPESA_CERT_PEM || "").replace(/\\n/g, "\n");
  if (!pem && process.env.MPESA_CERT_PATH) { try { pem = fs.readFileSync(process.env.MPESA_CERT_PATH, "utf8"); } catch (e) { return ""; } }
  if (!pw || !pem) return "";
  try { return crypto.publicEncrypt({key: pem, padding: crypto.constants.RSA_PKCS1_PADDING}, Buffer.from(pw)).toString("base64"); } catch (e) { return ""; }
}
const b2cEnabled = () => { const c = cfg(); return process.env.MPESA_B2C === "1" && enabled() && !!process.env.MPESA_INITIATOR_NAME && !!securityCredential() && c.callbackSecret.length >= 24 && (/^https:\/\//.test(c.callbackBase) || !!process.env.MPESA_BASE_URL); };
const b2cUrl = (kind) => { const c = cfg(); return c.callbackBase + "/hooks/b2c/" + c.callbackSecret + "/" + kind; };
/* Returns {accepted, conversationId, code, desc}. Throws only when we could not reach Safaricom at all (outcome unknown). */
async function b2c({phone, amount, originatorId, remarks}) {
  const msisdn = toMsisdn(phone);
  if (!msisdn) return {accepted: false, code: "bad-phone", desc: "The shipper's phone number is not a valid Safaricom number."};
  if (!Number.isInteger(amount) || amount < 10 || amount > 250000) return {accepted: false, code: "bad-amount", desc: "Amount must be between 10 and 250000."};
  const {j} = await call("/mpesa/b2c/v3/paymentrequest", {
    OriginatorConversationID: originatorId, InitiatorName: process.env.MPESA_INITIATOR_NAME, SecurityCredential: securityCredential(), CommandID: "BusinessPayment",
    Amount: amount, PartyA: process.env.MPESA_B2C_SHORTCODE || cfg().shortcode, PartyB: msisdn, Remarks: String(remarks || "SMD delivery earnings").slice(0, 100),
    QueueTimeOutURL: b2cUrl("timeout"), ResultURL: b2cUrl("result"), Occasion: "Delivery"
  });
  if (String(j.ResponseCode) === "0") return {accepted: true, conversationId: String(j.ConversationID || "")};
  console.error("[mpesa] b2c rejected:", j.errorCode || j.ResponseCode, j.errorMessage || j.ResponseDescription || "");
  return {accepted: false, code: String(j.errorCode || j.ResponseCode || "error"), desc: String(j.errorMessage || j.ResponseDescription || "Safaricom rejected the payout").slice(0, 200)};
}
/* The result Safaricom POSTs to ResultURL */
function parseB2C(body) {
  const r = body && body.Result; if (!r || typeof r.OriginatorConversationID !== "string") return null;
  const meta = {}; for (const it of (r.ResultParameters && Array.isArray(r.ResultParameters.ResultParameter) ? r.ResultParameters.ResultParameter : [])) if (it && it.Key) meta[it.Key] = it.Value;
  return {originatorId: r.OriginatorConversationID, conversationId: String(r.ConversationID || ""), code: Number(r.ResultCode), desc: String(r.ResultDesc || "").slice(0, 200),
    receipt: r.TransactionID ? String(r.TransactionID).slice(0, 20) : null, amount: meta.TransactionAmount === undefined ? null : Number(meta.TransactionAmount)};
}

module.exports = {enabled, toMsisdn, timestamp, stkPush, stkQuery, parseCallback, explain, cfg, callbackUrl, b2cEnabled, b2c, parseB2C};

"use strict";
/* SMS through Africa's Talking. Set AT_USERNAME and AT_API_KEY (and optionally AT_SENDER_ID). AT_SANDBOX=1 uses their test system.
   SMS_DAILY_LIMIT caps how many texts one server sends per day, so a bot cannot run up the bill. */
let day = "", n = 0;
const enabled = () => !!(process.env.AT_USERNAME && process.env.AT_API_KEY);
const base = () => process.env.AT_URL || (process.env.AT_SANDBOX === "1" ? "https://api.sandbox.africastalking.com" : "https://api.africastalking.com");
const intl = (p) => "+254" + String(p).replace(/[\s\-()]/g, "").slice(-9);
async function send(phone, text) {
  const today = new Date().toISOString().slice(0, 10); if (day !== today) { day = today; n = 0; }
  if (n >= (+process.env.SMS_DAILY_LIMIT || 500)) throw new Error("daily SMS limit reached");
  n++;
  const body = new URLSearchParams({username: process.env.AT_USERNAME, to: intl(phone), message: String(text).slice(0, 300)});
  if (process.env.AT_SENDER_ID) body.set("from", process.env.AT_SENDER_ID);
  const r = await fetch(base() + "/version1/messaging", {method: "POST", headers: {apiKey: process.env.AT_API_KEY, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded"}, body, signal: AbortSignal.timeout(8000)});
  if (!r.ok) throw new Error("SMS provider answered " + r.status);
  const j = await r.json().catch(() => ({})), rec = j.SMSMessageData && j.SMSMessageData.Recipients && j.SMSMessageData.Recipients[0];
  if (rec && rec.status && rec.status !== "Success") throw new Error("SMS not accepted: " + rec.status);
}
module.exports = {enabled, send, intl};

# Send Me Deliveries (SMD)

Multi-user delivery app: real accounts, server-side auth, and jobs shared between senders and shippers.
Node + Express + SQLite-compatible database: Turso (libSQL) in production, a local file in development. The UI is your original design.

## Run it

    npm install
    npm start            # http://localhost:3000
    npm test             # 160 end-to-end checks against a throw-away database

Requires Node 22.13 or newer. `npm start` automatically reads a `.env` file in this folder if one exists (copy `.env.example` to `.env` and fill it in). Without Turso settings, data lives in the local file `smd.db` (set `DB_PATH` to move it); back that file up. In production use Turso (below): the data then lives outside your server and survives every deploy.

## Configuration (environment variables)

| Variable | Purpose |
|---|---|
| `NODE_ENV=production` | Secure cookies, HSTS, upgrade-insecure-requests. **Set this when deployed.** |
| `PORT` | Listen port (default 3000). |
| `TRUST_PROXY` | Set to `1` when behind one reverse proxy (nginx, Caddy, a PaaS) so rate limits see real client IPs. |
| `APP_SECRET` | Long random string; signs short-lived Google sign-up tokens. |
| `GOOGLE_CLIENT_ID` | Enables "Continue with Google" (OAuth Web client; add your site URL as an authorised origin). |
| `ADMIN_EMAIL` | **Required to review shippers.** Email(s) (comma-separated) of the admin account(s). Create the account in the app with that email and verify it; it then becomes an admin. Nobody can become admin from inside the app. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | **Required in production.** Sends verification codes, password-reset codes and approval emails. Port 587 (STARTTLS) by default; set `SMTP_SECURE=1` or port 465 for implicit TLS. Gmail: use an *app password*. |
| `MAIL_WEBHOOK_URL` | Alternative to SMTP: the server POSTs `{email, to, subject, text, kind, code}` here (`RESET_WEBHOOK_URL` still works). |
| `API_RATE_LIMIT`, `UPLOAD_RATE_LIMIT` | API requests per IP per minute (default 300) and ID-photo uploads per IP per minute (default 30). |

With no mail provider configured, codes are printed to the server console **in development only**. In production nobody can verify an email until SMTP or the webhook is set.
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | **Production database.** `libsql://your-db-your-org.turso.io` and a database token. When set, the app uses Turso and ignores `DB_PATH`. |
| `DB_PATH` | Local SQLite file (development and tests only; used when `TURSO_DATABASE_URL` is not set). |
| `AUTH_RATE_LIMIT` | Auth requests per IP per minute (default 20). |

Serve it over HTTPS (Caddy/nginx/your host). Cookies are `Secure` in production and will not work over plain HTTP.

## What the server enforces (nothing is trusted from the browser)

- Passwords: scrypt (N=32768) with a per-user salt; minimum 8 characters; constant-time comparison; equalised timing for unknown emails.
- Sessions: random 256-bit token in an HttpOnly, SameSite=Strict cookie; only its SHA-256 is stored; revoked on logout and on password reset; 14-day expiry.
- Brute force: persistent lockout (5 failures → 60 s) plus per-IP rate limiting on all auth routes and a global API limit.
- Email verification: new accounts cannot log in until they enter a 6-digit code emailed to them (hashed at rest, 10-minute expiry, 5 tries, one email per minute, guess lockout). Logging in before verifying re-sends a code and shows the code screen. A sign-up that never verified cannot block or hijack the real owner of that email (it is replaced; a Google login for the same email wins).
- Shipper approval: shippers register with ID type, ID number, date of birth (18+) and address, then upload ID front/back (a passport needs only the photo page) and a selfie holding the ID. Status: `draft` -> `pending` -> `approved` | `rejected`. Until `approved`, every job route returns 403. Admins review in the app (Review tab), approve or reject with a reason, and the shipper is emailed. Rejected shippers fix and resubmit; admins can also revoke an approval later.
- ID data: one ID number can back only one account; photos are checked by file signature (JPEG/PNG, max 4 MB), stored privately in the database (never in a public folder, never cached) and served only to the owner and admins; name is locked once an ID is submitted.
- Shops and goods: the admin keeps a catalog of recommended shops per area (Shops tab), each with goods priced per unit (e.g. Sugar, 1 kg, KES 220). Recommended shops are listed first for senders. Goods prices are whole shillings; the server looks every price up in its own catalog, so a client cannot change them. An order stores a copy of the goods and prices at the time it was made, so later price edits or deleted shops never change old orders. Total = delivery fee + goods; anything a sender types in themselves is kept as text and is not priced.
- Password reset: single-use 8-character code, 15-minute expiry, 5 tries, one per minute, hashed at rest; identical reply whether or not the email exists; resetting revokes all sessions.
- Google sign-in: ID token verified server-side (RS256 signature against Google's keys, audience, issuer, expiry, verified email).
- CSRF: SameSite=Strict + JSON-only writes + Origin / Sec-Fetch-Site checks.
- Headers: strict CSP (no inline scripts, no framing), nosniff, HSTS (production), COOP, no `X-Powered-By`.
- Authorisation: role checks on every route; senders see only their own deliveries; shippers see only open jobs, then only jobs they accepted.
- Privacy: the public job board hides sender/recipient identity and the exact drop-off address/pin until a shipper accepts.
- Integrity: price always computed server-side; every field validated (types, lengths, areas, weights, service-area pins); accept / deliver / cancel are single atomic SQL updates, so two shippers cannot take the same job and a job cannot be cancelled after acceptance.
- All user text is rendered with `textContent` (no HTML injection).

## API

    GET  /api/config                     POST /api/auth/signup | login | logout | forgot | reset
    POST /api/auth/verify | resend       (email code; signup no longer logs in by itself)
    GET  /api/me   PATCH /api/me         POST /api/auth/google | google/complete
    PUT  /api/me/id-docs/:front|back|selfie   GET /api/me/id-docs/:kind   POST /api/me/verification   (shipper)
    GET  /api/admin/shippers?status=pending|approved|rejected   GET /api/admin/shippers/:id/docs/:kind
    POST /api/admin/shippers/:id/approve | reject {reason}      (admin)
    GET  /api/shops (sender)             POST /api/deliveries {shopId, items:[{id,q}], it, ...}
    GET  /api/deliveries (sender)        DELETE /api/deliveries/:id
    GET/POST /api/admin/shops   PATCH/DELETE /api/admin/shops/:id   POST /api/admin/shops/:id/items   PATCH/DELETE /api/admin/items/:id   (admin)
    GET  /api/jobs?area= (shipper)       POST /api/jobs/:id/accept | deliver     GET /api/jobs/mine

## Known limits / next steps

- No payment processing (cash/M-Pesa on delivery, as in the original).
- Single server + SQLite: ideal for one instance; move to Postgres if you need several.
- Existing accounts from before this update are grandfathered: their email counts as verified and existing shippers as approved (the admin can still reject them). New sign-ups go through the full checks.
- ID numbers and photos are stored unencrypted inside `smd.db`. Protect and back up that file like any sensitive data, and consider deleting ID photos after approval if you do not need to keep them.
- The admin panel covers shipper approval and the shop catalog only (no user search/suspension yet).
- The first start creates sample shops and goods (from `config.js` `SHOPS`) so the app is usable straight away; replace them in the Shops tab. They are only created once, so deleting them is permanent.
- Payment handling for goods is not decided yet: the app shows goods + delivery as a total, and the shipper pays the shop / collects money exactly as before.
- The login lockout is per email, so someone could briefly annoy a known address; this is the usual trade-off against distributed guessing.

## Service areas and map order

Areas are defined in `config.js`. `pos` is the distance in km from Mombasa: it sets the price **and** the order of stops on the
map, in the dropdowns and in the header (currently Mombasa, Likoni, Kombani, Tiwi, Ukunda, Diani). Routes on the map pass through every stop in between.
To reorder or add an area, change `pos` and the `x,y` map position, then restart the server.

## Database: Turso (free tier) for hosting on Render

Render's free disk is wiped on every deploy, so the database lives on Turso instead. The app creates all tables and the sample shops itself on first start.
1. Create a free account and a database at turso.tech (pick a region close to your Render region).
2. Copy the database URL (`libsql://...`) and create a database token (read and write).
3. In Render > Environment add `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, then save (Render redeploys).
Everything stays the same for local work: with no Turso variables, `npm start` and `npm test` use a local file. Every database call is asynchronous (`await q(sql).get/all/run`).

## M-Pesa (STK Push)
Set the `MPESA_*` variables from `.env.example` (in Render → Environment). Until they are all set, the app shows no M-Pesa option and works exactly as before (pay on delivery). Test with `npm test` (includes `test-mpesa.js`, a mock Daraja server: no Safaricom account needed).

### Delivery fees and pay-after-delivery
- **Fees:** the admin sets the fee for any pair of places in the Fees tab. A fee set there replaces the automatic one (ferry included); weight surcharge and express extra still apply on top. "Use automatic" removes it.
- **Pay after delivery:** with M-Pesa configured, every order is paid through M-Pesa. Orders from listed shops with goods above `DEFER_MIN_GOODS` (default 999) can be paid after delivery: the request goes to shippers at once, and the sender pays by STK Push after confirming receipt. Such an order is Completed only when the shipper has signed off, the sender has confirmed, and the payment has arrived. Without M-Pesa configured the app stays cash on delivery.

## Shop owners, ratings, job alerts
- **Shop owners** sign up as "Shop owner" (shop name + area). They manage their goods under *My shop*. Their shop stays hidden until an admin approves it in the Shops tab (button "Approve shop"); the admin can still edit those goods and decides if the shop is recommended.
- **Near you** (sender home): recommended shops in the chosen area and available shippers with their star rating. Senders rate a shipper (1-5 stars) once, after a delivery is completed.
- **Job alerts**: shippers turn on *Job alerts* in Settings. Needs `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (run `npm run vapid`). Works in Chrome / the installed web app on Android; not inside the Android WebView app. Alerts go only to logged-in, approved shippers based near the pickup area.

## Money screen (admin)
Admin > Money shows what you owe each shipper and shop, lets you record payouts ("Mark paid"), and lists payments to refund (paid twice, wrong amount, order deleted). Only orders paid through M-Pesa and completed are counted. You keep `PLATFORM_FEE_PCT` percent (default 15) of each delivery fee; the shipper gets the rest; a shop gets the goods amount. The app records payouts but does not send the money: you send it from your M-Pesa account, then mark it paid. Refunds work the same way.

## New areas and sub-admins
- **Mariakani** and **Mtwapa** are now service areas (listed in `config.js`, so more can be added the same way: a name, a distance in km from Mombasa, and a spot on the map). The Likoni ferry charge applies only when a trip crosses the Likoni channel. Fees between any two places can still be set in Admin > Fees.
- **Sub-admins** (Admin > Team): the person first signs up as a normal Sender; you type their email and tick the areas they look after. They then see only the shippers and shop owners based in those areas (Review tab), can view their ID photos, approve or reject them, and approve owner shops there. They get an email when someone in their area applies. They cannot see anything else (money, fees, other areas). You (the main admin, set with `ADMIN_EMAIL`) see and decide everything. Removing a sub-admin turns them back into a normal Sender at once.

## Terms of Use and Privacy Policy
One combined page, `legal/terms.html`, is served at `/terms` (and `/privacy`, `/privacy-policy`, `/terms-and-privacy`, so your Play Store privacy link keeps working). Sign-up requires ticking the agreement; shippers must also tick a separate consent for ID verification. The date and version accepted are saved. When you change the legal text in a way that matters, raise `CONSENT_VER` in `server.js`: everyone is then asked to accept again before using the app. Set `SUPPORT_EMAIL` so the contact line shows your address. Have a Kenyan lawyer review the text before launch.


## SMD assistant (chat)

A chat button (💬 Help) appears in the app when `GROQ_API_KEY` is set on the server (free key from console.groq.com, no card). It answers in English or Kiswahili.
Anthropic works too: set `ANTHROPIC_API_KEY` instead (if both are set, Groq is used; `CHAT_PROVIDER=anthropic` forces the other).

- **Visitors**: general questions and fee quotes. No account data.
- **Senders**: also their own orders and tracking, shop search, and **order drafts**. The assistant never places or pays for an order: it fills in the normal order screen and the person taps Send there.
- **Shippers**: open jobs (no personal details), their own jobs, earnings, rating, and verification status.
- **Shop owners**: their own shop, goods and amounts owed.

Safety: every tool runs on the server for the signed-in person only, returns no phone numbers, emails or ID details, and chat messages are not stored (only a per-day message count). Limits per minute, per person per day, and a global daily cap (`CHAT_GLOBAL_DAILY`) keep usage under control.
Free-tier note: Groq limits tokens per minute and per day for each model. `CHAT_MODEL` takes a comma-separated list; when one model is rate-limited the next answers. If all are limited, people see "busy, try again". Check Groq's current limits and data terms in your console.
Test: `node test-chat.js` (uses a fake model, no key).

## Opening hours
Shop owners set weekly opening hours (East Africa Time) under My shop. Customers can only order from open shops; shops with no hours set count as always open. "Closed for now" pauses a shop. Tests: `node test-hours.js`.

## Staying awake (Render)
`/healthz` returns `ok`. On the free Render plan the server sleeps after ~15 minutes idle and the first visit takes up to a minute. Use a paid always-on instance, or ping `/healthz` every 5 minutes with a free uptime monitor.

## Phone sign-up (SMS)
People can sign up and log in with a phone number instead of an email: leave the email box empty at sign-up. A 6-digit code is texted through Africa's Talking (set `AT_USERNAME`, `AT_API_KEY`, optional `AT_SENDER_ID` on Render; `SMS_DAILY_LIMIT` caps cost). The phone is stored internally as `2547…@phone.smd.invalid`; such accounts get codes by SMS and no emails. Tests: `node test-phone.js`.

## Shop stock, till (POS) and reports
Owners get Sell, Stock and Reports tabs under My shop. Stock is tracked per good (switch on by entering a count); online orders and counter sales share the count, sold-out goods are shown to customers, and cancelled orders or sales put stock back. The till supports cash, M-Pesa (to the owner's own till, recorded by hand), and credit with saved customers and part payments. Reports cover daily sales, best sellers, money owed, low stock and (when buying prices are set) profit. Tests: `node test-pos.js`.

## Automatic shipper payouts (M-Pesa B2C)
When a delivery is completed (shipper marked delivered, sender confirmed, M-Pesa payment received) the shipper's share (100 − `PLATFORM_FEE_PCT`, default 85%) of the *delivery fee* is sent to their phone through Daraja B2C. One payout per order. If B2C is not configured, or a payout fails, the money stays "owed" and the admin can retry (Admin → Money → Automatic shipper payouts) or pay by hand. Cash orders never pass through us, so they have no payout. To switch on: ask Safaricom to enable B2C on your Paybill and fund it, create an API operator, set the `MPESA_B2C*` variables from `.env.example` on Render, and test in the sandbox first. Tests: `node test-b2c.js`.

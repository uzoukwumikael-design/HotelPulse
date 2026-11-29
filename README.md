# HotelPulse (prototype v5)

Offline-first front desk for independent hotels in Nigeria. Requires Node 22+.

## Run
```
npm install
npm test                 # 85 unit and API tests (rules, permissions, Paystack, tax, calendars, WhatsApp, push, activity log, daily summary, backup/restore, PIN reset, incident clock)
npm start                # builds the client, serves app + API on :8787
```
Open the app. First visit shows "Set up your hotel": you become the owner. Then Owner > Hotel setup: add rooms, season rates, staff.
Browser tests (need `playwright` and its Chromium, after `npm run build`): `npm run e2e` (full flows), `npm run e2e:recovery` (server power cut, app restart, exactly-once delivery) and `npm run e2e:devices` (iPad and small-Android emulation, slow-network, axe accessibility scan, touch-target and offline-reload checks).
Going live: see **DEPLOY.md** (Docker + Caddy https, backups, Paystack, SMS, WhatsApp, push, calendars, device test list).

## Server environment
| Variable | Purpose |
|---|---|
| PORT, DB_FILE | port (8787) and SQLite file (hotelpulse.db) |
| PUBLIC_URL | public https address; used in Paystack return links. Guests must be able to reach it |
| PAYSTACK_SECRET | `sk_...` key. Enables payment links and the webhook at `/api/paystack/webhook` |
| PAYSTACK_BASE, PAY_EMAIL_DOMAIN | testing override; domain for the placeholder guest email Paystack requires |
| TERMII_API_KEY, TERMII_BASE_URL, TERMII_CHANNEL, SMS_SENDER_ID | SMS. Without these, SMS is only logged |
| WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_TEMPLATES (+ WHATSAPP_PARAM_FORMAT, WHATSAPP_API_VERSION, WHATSAPP_API_BASE) | official WhatsApp Cloud API template sending (paid per message) |
| PUSH_SUBJECT (or PUBLIC_URL starting https://) | enables web push; VAPID keys are generated and stored in the database |
| TRUST_PROXY=1 | read the client address from `X-Forwarded-For` (set when behind Caddy/nginx) |
| ICAL_ALLOW_PRIVATE=1 | testing only: lets calendar feeds point at local addresses |

Put it behind HTTPS (a VPS or any host with a certificate). Plain http on a hotel LAN works for staff, but guests cannot reach it, there is no offline PIN lock (WebCrypto needs https or localhost), and install-to-home-screen will not work.

## What it does
- **Sign-in and roles** (server-enforced): owner, manager, front desk, housekeeping. PINs hashed with scrypt, 6 tries per 10 minutes, sessions 30 days, disabling a user ends their session at once. Front desk cannot change prices or edit past payments. Housekeeping receives only rooms and the staff chat, never guest details or money.
- **Offline**: all writes saved on the device first and queued; sync on start, reconnect, returning to the app, every 20 s. A signed-in device unlocks with its PIN offline.
- **Rooms and prices, season rates** (highest overlapping % wins, priced night by night).
- **Booking, folio, cash/transfer/card/online payments, shift cash count, owner view, double-booking detection.**
- **Housekeeping screen** (Clean tab).
- **Messaging**: free WhatsApp link, SMS, copy text, and in-app chat: a staff channel plus a private guest page at `/g/<token>` where the guest sees room, dates and balance, chats with staff and can pay online. No install, no login. Replies reach the guest while their page is open (it checks every 10 s). Staff get push notifications for guest messages and online payments (turn on per device).
- **Paystack**: payment links from staff or the guest page. The webhook signature is checked (HMAC-SHA512 of the raw body, `x-paystack-signature`), then the payment is verified with Paystack and the amount compared before the bill is credited, once only.
- **Activity log** (server-side, owner/manager read-only): payments, edits to payments, check-ins/outs, cancellations, price and room changes, cash counts, staff changes, blocked attempts, failed sign-ins. Times are server receipt time; the device's own time is stored too.
- **Daily owner summary** by push, SMS or official WhatsApp; **setup checklist**; `node deploy/setup.mjs` writes `.env` interactively.
- **Operator tools** (`deploy/`): tested backup and restore, owner-PIN reset from the server, fleet health check, interactive setup. In the app: Support info (copyable diagnostics), data-incident record with the 72-hour clock, request for persistent storage.
- **Guest register CSV** for the police, consent tick at booking, remove guest details after N months (payment records stay), per-guest data download, full backup.

## Not built or not verified
- **Police e-manifest (NTEM)**: no public format or API found. The CSV is a stopgap. Ask the Police / Travel Mobile Limited.
- **Paystack newer signature scheme** (`Paystack-Signature` with timestamp): not implemented because its header format was not verified. The verify-with-Paystack step protects against forged webhooks either way.
- **VAT and service charge** (built): per-hotel setting (off / prices include tax / prices exclude tax), printable invoice, optional posting of tax lines to the folio. The arithmetic is tested; whether service charge attracts VAT and whether your hotel must charge VAT at all are tax questions for your accountant (VAT is 7.5%; the Nigeria Tax Act 2025 exempts small businesses under the turnover threshold from registering; state hotel/consumption taxes are contested).
- **Calendars** (built, iCal only): per-room export and feed import, blocks count as taken, removed events free the room. iCal carries blocked dates only and OTAs refresh slowly, so double bookings remain possible. A real channel manager (rates, availability, reservations) needs a Booking.com connectivity partnership/certification and was **not** built; use a third-party channel manager later.
- **WhatsApp Cloud API** (built, untested against Meta): payload and request format follow Meta's documentation and are tested against a fake server only. Needs an approved business account and templates (DEPLOY.md).
- **Web push** (built, untested end-to-end): registration, VAPID keys, sending and expired-subscription cleanup follow the web-push library; nothing was delivered to a real browser. iOS only supports it for installed Home Screen apps.
- **SMS** follows Termii's documented send format but was never sent with a real key. **Paystack** was tested against a fake Paystack only; use test keys first.
- **Devices**: checked only with Chromium emulation of an iPad and a 320px Android phone (4x CPU slowdown, slow 3G, offline reload). No real iPad, Safari or low-end Android hardware was available.
- **Docker files** were written but the image could not be built here (no Docker daemon). Build and run it once before relying on it. The backup script was run against a live database.
- Not built: PIN reset by SMS (owners reset staff PINs in the app; a forgotten owner PIN is reset with the server command), a central screen for many hotels (use `deploy/fleet.mjs`), Paystack's newer signature header.
- Staff chat and guest threads sync to every device that can read them; very long chat histories are not paged yet.

# HotelPulse — One-hotel deploy + pilot checklist

Use this before charging or opening a pilot hotel. Tick each item only after it actually ran; several checks need real accounts, real devices or Docker access that automated tests here did not have.

Status from the local build (2026-12-22):
- `npm test` — 105 tests passed (rules, roles, setup code + concurrent setup race + rate limit, sync validation, idempotent retry, duplicate queued message, Paystack webhook against a fake Paystack, iCal, WhatsApp against a fake Graph API, push registration, backup/restore, PIN reset, incident clock).
- `npm run build` — passed.
- Browser e2e scripts (`e2e/e2e.cjs`, `e2e/recovery.cjs`, `e2e/devices.cjs`) — require `playwright` + Chromium (not bundled in `package.json`) and a built `dist/`; run here with Playwright 1.65.1 against installed Chrome via `CHROME_PATH`, all passed. Emulated devices only.
- **Never verified live here:** Paystack sandbox/live, Termii SMS, Meta WhatsApp Cloud API, web push delivery, Docker image build/run, Caddy certificate on a real domain, real iPad/Safari/low-end Android hardware. Treat every one below as a required pilot task, not a formality.

## 0. Local pre-flight
- [ ] `npm install` then `npm test` passes with exit code 0.
- [ ] `npm run build` passes.
- [ ] Install Playwright + Chromium (not bundled in `package.json`; `CHROME_PATH=/path/to/chrome` uses an installed Chrome), then run `npm run e2e`, `npm run e2e:recovery`, `npm run e2e:devices` against the built app.
- [ ] Confirm `git status` has no `.env` or database files staged.

## 1. Server, domain and first-run setup
- [ ] Linux VPS (1 CPU / 1 GB is the target; pick a region close to the hotel), Docker installed, ports 80/443 open.
- [ ] DNS A record for `hotel.yourdomain.ng` points at the server; `ping` shows the server IP.
- [ ] Upload/clone the repo, run `node deploy/setup.mjs`, answer questions.
- [ ] `.env` contains a `SETUP_TOKEN` of 8–64 characters with no spaces (generated or chosen); `.env` is `chmod 600`, not committed.
- [ ] Set `HEALTH_KEY` if using `deploy/fleet.mjs`.
- [ ] `docker compose up -d --build` succeeds and both `app` and `caddy` stay up. (Docker build was **not** run in the local environment — do this once and fix any build issue before the pilot.)
- [ ] `https://hotel.yourdomain.ng/api/health` returns `{ ok: true, ... }` over a valid certificate.
- [ ] Open the site, enter the setup code, create the owner. Confirm a second setup attempt is refused (409) and a wrong setup code is refused (403) before the owner exists. The `setup` action appears in Owner > Activity log.
- [ ] Add rooms, prices, season rates and staff; use the Owner > Setup checklist to clear missing items.
- [ ] Confirm first-run code logging: if `SETUP_TOKEN` was empty, `docker compose logs app` printed a generated code at boot; after setup it is no longer usable.

## 2. Integrations (verify each with the real provider; local tests used fakes)
- [ ] **Paystack:** add secret key; webhook URL `https://hotel.yourdomain.ng/api/paystack/webhook`; use the **test** key first. Create a booking, send a payment link, pay with a Paystack test card; confirm exactly one "Online payment" folio line and that a forged webhook (invalid signature) is rejected. Switch to the live key only after this works, then run one small live payment and refund/reconcile it.
- [ ] **Termii SMS:** key, base URL and approved sender ID in `.env`; send a booking confirmation SMS to a real Nigerian number and receive it. Confirm no-key mode only logs to server output.
- [ ] **WhatsApp Cloud API (optional, paid):** Meta business + WhatsApp Business account, permanent System User token, phone number ID, one approved template per message type (or edit `WHATSAPP_TEMPLATES`). Send a real test template and check Meta billing/status. Free "WhatsApp (free link)" works without any of this.
- [ ] **Web push:** on a real Android phone and a real iPhone/iPad (installed to Home Screen on iOS), turn on notifications and receive a guest-message and online-payment notification. Confirm expired subscriptions are cleaned up.
- [ ] **Calendars:** copy one room's iCal address into Booking.com/Airbnb (or a test calendar), import an outside iCal feed, confirm blocked dates count as taken and removal frees the room. Remember iCal blocks only dates.

## 3. Backups and restore drill (day one)
- [ ] Run `docker compose exec app node deploy/backup.mjs /data/hotelpulse.db /data/backups 14` and confirm a backup file is created.
- [ ] Copy backups off the server (another machine or object storage with `rclone`) and confirm the copy is non-empty.
- [ ] Add the daily cron entry from DEPLOY.md and confirm it runs once.
- [ ] Restore drill: stop app, run `docker compose run --rm app node deploy/restore.mjs /data/backups/<file>.db /data/hotelpulse.db`, start app, sign in and confirm records are present. Confirm the old database was kept beside it (`*.before-restore-*`).
- [ ] Test Owner > **Download full backup** on a staff device.
- [ ] Test forgotten-owner-PIN reset command on a copy first: `docker compose exec app node deploy/reset-owner-pin.mjs /data/hotelpulse.db "Owner Name" <new PIN>`; confirm old sessions are signed out and the reset is in the activity log.

## 4. Real-device and offline smoke tests
Run on the hotel's actual iPad and cheapest Android phone over the hotel's actual internet, not only emulation:
- [ ] Open https address, sign in, Add to Home Screen, reopen from the icon.
- [ ] Aeroplane mode: take a booking and a cash payment, switch back online, confirm the other device shows both within a minute.
- [ ] Guest page link opens in an outside browser; guest sees room, dates, balance, can chat and pay. Guest ID number is not shown.
- [ ] Housekeeping device sees only Clean and Chats, never guest details or money.
- [ ] Print an invoice (Folio > Invoice) from the real device.
- [ ] Power-cut drill: unplug the hotel router for ~10 minutes while two staff keep working, reconnect, check nothing was lost and payments are not duplicated.
- [ ] `node deploy/fleet.mjs hotels.txt` with `HEALTH_KEY` shows the hotel as UP with counts.

## 5. Data protection and operations
- [ ] Set guest retention months; run **Remove old guest details** and confirm payment records remain.
- [ ] Record consent practice at check-in; staff know where the privacy notice/terms are in the app.
- [ ] Review NDPA duties with a lawyer (controller/processor role, breach notification timing). Practice recording an incident with the 72-hour clock (owner/manager only).
- [ ] Staff training: roles/PINs, offline behaviour, guest chat, cash count, daily summary, support info copy, no shared PINs.
- [ ] Confirm only necessary staff have owner/manager roles; front desk cannot change prices or edit past payments.

## 6. Billing for the pilot (there is no in-app subscription billing)
The app cannot charge the hotel a subscription. Use a manual monthly process for the pilot and be explicit with the hotel:
- [ ] Agree the pilot price in writing. The brief suggests testing ₦20k–₦50k/month per hotel; that is a hypothesis to validate with the hotel, not an established price. Record the agreed amount, currency, billing date, pilot length and renewal/cancel terms.
- [ ] Choose the collection method:
  - **Paystack payment page or plan (created in the Paystack dashboard outside the app):** hotel pays by card/transfer via a Paystack-hosted page or recurring plan; you reconcile in the Paystack dashboard. This is not built into HotelPulse, so do not promise in-app billing/receipts/suspension.
  - **Monthly invoice + bank transfer:** send an invoice from your accounting tool on the agreed date; record payment manually. This is the lowest-setup option.
- [ ] Issue the first invoice/payment request on the agreed date and confirm funds received.
- [ ] Keep a simple ledger per hotel: invoice date, amount, method, Paystack reference or transfer reference, paid date, next renewal date.
- [ ] Decide in advance what happens if payment is late (manual follow-up; there is no automatic lockout in the app) and what data export/hand-over the hotel gets if the pilot ends.
- [ ] Track pilot outcomes to judge renewal: front-desk time saved, cash reconciliation differences caught, guest payments collected, staff adoption (daily usage), support issues.

## 7. Go / no-go gate
Do not start the paid pilot until:
- [ ] Deploy is reachable over https and the owner can sign in; setup code is not exposed.
- [ ] Backup + restore drill passed; daily cron and off-server copy configured.
- [ ] At least one Paystack test payment and (if used) one real Termii/WhatsApp message verified; if any provider is deferred, the hotel knows which channel is not live.
- [ ] Real iPad and Android device tests passed, including offline booking/payment sync and power-cut drill.
- [ ] Pilot price, collection method and first billing date are agreed.
- [ ] Known limits are disclosed: single-tenant one server per hotel, in-memory rate limits reset on restart, no subscription billing/hosted provisioning, iCal-only calendars, police e-manifest CSV is a stopgap, "accepted by WhatsApp" is not delivery confirmation, and push notifications are best-effort.

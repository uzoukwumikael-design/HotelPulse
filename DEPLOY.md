# Putting HotelPulse on the internet

You need: a small Linux server (1 CPU and 1 GB memory is enough for one hotel), a domain name, and about an hour.
Pick a server region close to Owerri, because every sync call travels there. Run `ping` or open the app from the hotel's own connection on two or three providers' trial servers and keep the fastest.

## 1. Server and domain
1. Rent the server and install Docker (`curl -fsSL https://get.docker.com | sh`).
2. In your domain's DNS settings add an **A record** for e.g. `hotel.yourdomain.ng` pointing to the server's IP address. Wait until `ping hotel.yourdomain.ng` shows that IP.
3. Open ports 80 and 443 in the provider's firewall.

## 2. Start it
```
git clone <your copy> hotelpulse && cd hotelpulse      # or upload the folder
node deploy/setup.mjs                                  # asks plain questions and writes .env (needs Node 22+; or: cp deploy/env.example .env and edit)
docker compose up -d --build
```
One server per hotel is the simplest and keeps each hotel's data separate: repeat this in a new folder on a new server (or a new folder with its own domain and ports if you know Docker).
Caddy fetches the https certificate by itself. `deploy/setup.mjs` generates a setup code (`SETUP_TOKEN`) and writes it to `.env`; if you left it empty, the server logs a generated first-run code at first boot (`docker compose logs app`). Open `https://hotel.yourdomain.ng`, enter that code in **Setup code**, create the hotel (you become the owner), then add rooms and staff under **Owner**. After the first owner exists the setup route always answers 409, so the code cannot be used again; keep `.env` private anyway. The setup route allows 10 tries per IP per 10 minutes.

Data lives in the Docker volume `hotel-data` (one SQLite file). Updating later: `git pull && docker compose up -d --build`. Staff devices pick up the new version the next time they open the app online.

## 3. Backups (do this on day one)
A copy on the same server is not a backup if the server dies. Make a daily copy and move it elsewhere.
```
docker compose exec app node deploy/backup.mjs /data/hotelpulse.db /data/backups 14
```
Put that line in `crontab -e` (e.g. `30 3 * * * cd /path/to/hotelpulse && docker compose exec -T app node ...`), then copy `/data/backups` off the machine (another computer, or cloud storage with `rclone`). Restore (tested): `docker compose stop app`, then `docker compose run --rm app node deploy/restore.mjs /data/backups/<file>.db /data/hotelpulse.db`, then `docker compose start app`. It checks the backup first and keeps the old database beside it, so a wrong restore can be undone. Anything entered after the backup is lost, but devices still holding unsent work will send it again when they reconnect. Practise this once before go-live. The **Download full backup** button under Owner also saves a copy of what one device holds.

## 4. Online payments (Paystack)
1. Paystack dashboard, Settings, API Keys: copy the **secret key** into `PAYSTACK_SECRET` in `.env`. Use the *test* key first.
2. Same page: set the **Webhook URL** to `https://hotel.yourdomain.ng/api/paystack/webhook`.
3. `docker compose up -d`. Make a test booking, press **Message guest > Online payment link**, pay with a Paystack test card, and watch the folio show an "Online payment" line.
4. Switch to the live key only after that works. A payment is credited only after the server asks Paystack to confirm it and the amount matches.

## 5. SMS (Termii)
Put your Termii key, the base address from your Termii dashboard, and your approved sender ID in `.env`. Messages to numbers that have switched on Do-Not-Disturb need the `dnd` route (the default). Without keys, SMS messages are only written to the server log, never sent.

## 6. Official WhatsApp (optional, paid)
The free "WhatsApp (free link)" button needs none of this. Use the official API only if you want messages to go out without a person tapping Send.
1. Create a Meta business account and WhatsApp Business account, add a phone number, and create a permanent access token (a System User token).
2. In WhatsApp Manager create one **Utility** template per message type, using named variables that match `WHATSAPP_TEMPLATES` in `.env` (for the receipt: `{{guest}}`, `{{hotel}}`, `{{paid}}`, `{{balance}}`). Wait for approval.
3. Fill `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID` (the phone number's ID, not the number) and `WHATSAPP_TEMPLATES`. If you create templates with numbered variables ({{1}}, {{2}}) instead, add `WHATSAPP_PARAM_FORMAT=positional`.
4. Meta bills per delivered template message in US dollars, so keep an eye on cost. The app shows "accepted by WhatsApp", which is not the same as delivered.

## 7. Notifications
They need the https address and `ADMIN_EMAIL` (already set by the compose file). On Owner > Notifications and WhatsApp press **Turn on** on each device. iPhones and iPads only allow them for apps added to the Home Screen (Share, Add to Home Screen) on a recent iOS, and only while the device is online.

## 8. Activity log and daily summary
Owner > **Activity log** lists who recorded or changed payments, bookings, prices, cash counts and staff, plus blocked attempts and failed sign-ins, kept on the server where staff cannot edit it. Owner > **Daily summary** sends you occupancy, money collected, who owes, cash difference and double bookings at a time you choose, by app notification (free), SMS or official WhatsApp. SMS text deliberately writes "N" instead of the naira sign, because the sign forces shorter, costlier SMS. The **Setup checklist** at the top of the Owner tab shows what is still missing.

## 9. Running it for many hotels (operator tools)
- **Forgotten owner PIN:** `docker compose exec app node deploy/reset-owner-pin.mjs /data/hotelpulse.db "Owner Name" 123456`. Only someone with server access can do this; it signs that person out everywhere and is written to the activity log. Staff PINs are reset by the owner or manager in the app.
- **Check every hotel at once:** put one address per line in `hotels.txt` (`https://hotel1.ng Imo Grand`), set the same `HEALTH_KEY` in each hotel's `.env`, then run `HEALTH_KEY=... node deploy/fleet.mjs hotels.txt`. It shows up/down, response time, staff count, records and hours since the last entry, so you notice a hotel that has gone quiet.
- **When a hotel calls for help:** ask them to open Owner > Support info > Copy and send it to you. It shows version, waiting-to-send count, last sync, errors and whether the phone protects offline data. It holds no guest or money details.
- **Data breach:** Owner > Data incidents keeps the breach record and the 72-hour clock. This follows law-firm summaries of NDPA 2023 s.40; have a lawyer confirm the exact duties, who is the controller in your arrangement with each hotel, and whether you must tell the hotel (and how fast) when *you* discover a problem.

## 10. Booking.com, Airbnb and other calendars
Owner > Booking.com and other calendars shows one secret address per room. Paste it into the site's "import calendar" setting, and paste the site's calendar address into HotelPulse. This shares blocked dates only. Prices and availability changes still need the site's own extranet. A real two-way channel manager needs a Booking.com connectivity partnership; until then, check the red double-booking warning each morning.

## 11. Security checklist
- Use long, unshared PINs; remove staff who leave (Owner > Staff).
- Keep `.env` private (never commit it). Rotate Paystack and WhatsApp keys if anyone who knew them leaves.
- Only ports 80 and 443 should be open. Keep the server updated (`apt upgrade`).
- Guest ID numbers are personal data: set the retention period and use **Remove old guest details** regularly.
- The server validates every synced record and ledger line before storing it, and treats equal/older `updatedAt` pushes as stale (see README "Security model, limits and single-tenant design"). Rate limits are held in memory per process: they reset on restart and assume one server process per hotel. Do not scale a hotel across multiple app containers without replacing them with shared storage.
- Run one server/database per hotel; there is no in-app subscription billing or hosted multi-tenant provisioning. Bill pilots manually (see `PILOT_CHECKLIST.md`).

## 12. Test on real devices before go-live
Automated checks here used emulated devices only. Before opening the doors, work through **PILOT_CHECKLIST.md** and, on the hotel's actual iPad and cheapest Android phone, over the hotel's actual internet:
1. Open the https address, sign in, **Add to Home Screen**, open from the icon.
2. Switch on aeroplane mode, take a booking and a cash payment, switch it off, and confirm the other device shows them within a minute.
3. Turn on notifications and have a guest message arrive from a test guest link.
4. Pull the power on the hotel's router for ten minutes while two staff keep working; check nothing is lost afterwards.
5. Print an invoice (Folio > Invoice) from the device you will really use.

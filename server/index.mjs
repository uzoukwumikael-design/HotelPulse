// HotelPulse server: Node 22+, no dependencies (built-in SQLite).
// Env: PORT, DB_FILE, PUBLIC_URL, SMS: TERMII_API_KEY TERMII_BASE_URL TERMII_CHANNEL SMS_SENDER_ID,
//      Paystack: PAYSTACK_SECRET (sk_...), PAYSTACK_BASE (default https://api.paystack.co), PAY_EMAIL_DOMAIN
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
// getBuiltinModule keeps bundlers and test runners from trying to resolve node:sqlite
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
import { ROLES, TABLES, balanceOf, canRead, canWrite, checkPin, hashPin, lagosDay, makeLimiter, newToken, paystackSignatureOk, sha256, validPin } from './lib.mjs';
import { validateRecord } from './validate.mjs';
import { guestPageHtml } from './guestpage.mjs';
import { describeOp } from './audit.mjs';
import { buildSummary, incidentDeadlines, pushText, smsText, summaryDue } from './summary.mjs';
import { buildIcal, parseIcal, safeFetchIcal } from './ical.mjs';
import { initPush, pushEnabled, sendPush, sendWhatsappTemplate, whatsappConfigured } from './channels.mjs';

const PORT = Number(process.env.PORT || 8787);
const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const PS_BASE = () => (process.env.PAYSTACK_BASE || 'https://api.paystack.co').replace(/\/$/, '');
const SESSION_MS = 30 * 24 * 3600 * 1000;

const db = new DatabaseSync(process.env.DB_FILE || 'hotelpulse.db');
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS records (tbl TEXT, id TEXT, json TEXT, updated_at INTEGER, PRIMARY KEY (tbl, id));
  CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT, id TEXT, json TEXT);
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE COLLATE NOCASE, role TEXT, salt TEXT, hash TEXT, active INTEGER DEFAULT 1);
  CREATE TABLE IF NOT EXISTS sessions (th TEXT PRIMARY KEY, user_id INTEGER, expires INTEGER);
  CREATE TABLE IF NOT EXISTS paylinks (reference TEXT PRIMARY KEY, booking_id TEXT, amount INTEGER, status TEXT, created INTEGER);
  CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS incidents (id TEXT PRIMARY KEY, json TEXT, created INTEGER);
  CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, user TEXT, role TEXT, action TEXT, text TEXT, device_time INTEGER);
  CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id INTEGER, sub TEXT);
`);
const q = (sql) => db.prepare(sql);
const getRec = q('SELECT json FROM records WHERE tbl = ? AND id = ?');
const putRec = q('INSERT OR REPLACE INTO records (tbl, id, json, updated_at) VALUES (?, ?, ?, ?)');
const addChange = q('INSERT INTO changes (tbl, id, json) VALUES (?, ?, ?)');
const pullStmt = q('SELECT seq, tbl, json FROM changes WHERE seq > ? ORDER BY seq LIMIT 500');
const kvGet = (k) => q('SELECT v FROM kv WHERE k = ?').get(k)?.v;
const kvSet = (k, v) => q('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').run(k, v);
const hotelName = () => kvGet('hotel') || 'Hotel';
const trustProxy = () => process.env.TRUST_PROXY === '1';
const clientIp = (req) => (trustProxy() && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;

/* ---------------- First-run setup code ----------------
 * Creating the first owner is gated by a code that is either set in .env
 * (SETUP_TOKEN) or generated once at boot and printed to the server console.
 * Only the configured value or its hash is compared, in constant time. */
const envSetupToken = String(process.env.SETUP_TOKEN || '').trim();
const bootSetupToken = envSetupToken.length >= 8 ? null : crypto.randomBytes(6).toString('hex');
const setupTokenValue = envSetupToken.length >= 8 ? envSetupToken : bootSetupToken;
function setupTokenOk(input) {
  const a = crypto.createHash('sha256').update(String(input ?? '').trim()).digest();
  const b = crypto.createHash('sha256').update(setupTokenValue).digest();
  return crypto.timingSafeEqual(a, b);
}

/* ---------------- Web push ---------------- */
const pushSubject = () => process.env.PUSH_SUBJECT || (process.env.PUBLIC_URL?.startsWith('https://') ? process.env.PUBLIC_URL : '');
let vapidPublic = null;
export const startPush = () => { vapidPublic = initPush({ kvGet, kvSet, subject: pushSubject() }); return vapidPublic; };
startPush();

/** Tells signed-in front-of-house staff (never housekeeping) about something needing attention. */
async function notifyStaff(title, body, tag, roles = ['owner', 'manager', 'frontdesk']) {
  if (!pushEnabled()) return;
  const rows = q(`SELECT p.endpoint, p.sub FROM push_subs p JOIN users u ON u.id = p.user_id WHERE u.active = 1 AND u.role IN (${roles.map(() => '?').join(',')})`).all(...roles);
  if (!rows.length) return;
  const gone = await sendPush(rows.map((r) => JSON.parse(r.sub)), { title, body, tag });
  for (const e of gone) q('DELETE FROM push_subs WHERE endpoint = ?').run(e);
}

/* ---------------- Calendar feeds (iCal) ---------------- */
const feedsGet = () => { try { return JSON.parse(kvGet('ical_feeds') || '[]'); } catch { return []; } };
const icalToken = () => { let t = kvGet('ical_token'); if (!t) { t = newToken().slice(0, 32); kvSet('ical_token', t); } return t; };

/** Pulls each feed and mirrors it as 'block' records in config. Events that disappear from a feed are retired, so a cancelled OTA booking frees the room. */
export async function syncFeeds() {
  const out = [];
  for (const f of feedsGet()) {
    try {
      const text = await safeFetchIcal(f.url, { allowPrivate: process.env.ICAL_ALLOW_PRIVATE === '1' });
      const events = parseIcal(text).filter((e) => e.status !== 'CANCELLED');
      const seen = new Set();
      let changed = 0;
      for (const e of events) {
        const id = `block-${f.id}-${sha256(e.uid).slice(0, 16)}`;
        seen.add(id);
        const old = existing('config', id);
        if (old && old.start === e.start && old.end === e.end && !old.retired) continue;
        store('config', { id, kind: 'block', feedId: f.id, roomId: f.roomId, source: f.name, start: e.start, end: e.end, summary: e.summary || 'Blocked', updatedAt: Date.now() });
        changed++;
      }
      for (const r of listBy('config', 'feedId', f.id)) {
        if (!r.retired && !seen.has(r.id)) { store('config', { ...r, retired: true, updatedAt: Date.now() }); changed++; }
      }
      out.push({ id: f.id, ok: true, events: events.length, changed });
    } catch (e) {
      out.push({ id: f.id, ok: false, error: String(e.message || e) });
    }
  }
  kvSet('ical_last', JSON.stringify({ at: Date.now(), out }));
  return out;
}

function store(tbl, rec) {
  db.exec('BEGIN');
  try {
    putRec.run(tbl, rec.id, JSON.stringify(rec), rec.updatedAt);
    addChange.run(tbl, rec.id, JSON.stringify(rec));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
const existing = (tbl, id) => {
  const r = getRec.get(tbl, id);
  return r ? JSON.parse(r.json) : undefined;
};

/* ---------------- Activity log ---------------- */
const insAudit = q('INSERT INTO audit (at, user, role, action, text, device_time) VALUES (?, ?, ?, ?, ?, ?)');
const audit = (user, action, text, deviceTime = null) => insAudit.run(Date.now(), user?.name ?? 'system', user?.role ?? '', action, String(text).slice(0, 400), deviceTime);
const auditCtx = {
  roomOfRoom: (id) => existing('rooms', id)?.number ?? '?',
  roomOf: (bookingId) => { const b = existing('bookings', bookingId); return b ? (existing('rooms', b.roomId)?.number ?? '?') : '?'; },
};

/** Last writer wins per record, after schema validation and the role check. Returns 'applied' | 'stale' | 'denied' | 'invalid'. Notable changes are written to the activity log. */
function applyOp(user, { tbl, rec } = {}) {
  if (!TABLES.includes(tbl)) return 'invalid';
  const exists = (t, id) => !!getRec.get(t, id);
  const valid = validateRecord(tbl, rec, { exists });
  if (!valid) return 'invalid';
  const old = existing(tbl, valid.id);
  if (!canWrite(user.role, tbl, valid, old)) {
    const d = describeOp({ user, tbl, rec: valid, old, denied: true }, auditCtx);
    if (d) audit(user, d.action, d.text, valid.updatedAt);
    return 'denied';
  }
  // Equal timestamps are an idempotent retry of the same op (or a conflict
  // resolved in favour of the stored record), never a second write.
  if (old && old.updatedAt >= valid.updatedAt) return 'stale';
  const d = describeOp({ user, tbl, rec: valid, old }, auditCtx);
  store(tbl, valid);
  if (d) audit(user, d.action, d.text, valid.updatedAt);
  return 'applied';
}

/* ---------------- SMS ---------------- */
async function dispatchSms(msg) {
  const key = process.env.TERMII_API_KEY;
  const base = process.env.TERMII_BASE_URL;
  if (!key || !base) {
    console.log(`[sms:dev] to=${msg.to} body=${JSON.stringify(msg.body)}`);
    return { status: 'sent-dev', detail: 'No SMS provider configured; logged only.' };
  }
  try {
    const r = await fetch(`${base.replace(/\/$/, '')}/api/sms/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ api_key: key, to: msg.to, from: process.env.SMS_SENDER_ID || 'HotelPulse', sms: msg.body, type: 'plain', channel: process.env.TERMII_CHANNEL || 'dnd' }),
    });
    const text = await r.text();
    return r.ok ? { status: 'sent', detail: text.slice(0, 200) } : { status: 'failed', detail: `${r.status} ${text.slice(0, 200)}` };
  } catch (e) {
    return { status: 'failed', detail: String(e) };
  }
}

/* ---------------- Paystack ---------------- */
const payEnabled = () => !!process.env.PAYSTACK_SECRET;
const publicUrl = (req) => process.env.PUBLIC_URL || `http://${req.headers.host}`;

async function paystack(pathname, init) {
  const r = await fetch(PS_BASE() + pathname, {
    ...init,
    headers: { authorization: `Bearer ${process.env.PAYSTACK_SECRET}`, 'content-type': 'application/json', ...(init?.headers || {}) },
  });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok && body.status !== false, body };
}

async function createPayLink(req, bookingId, amount, guestName) {
  const reference = `hp_${bookingId.slice(0, 8)}_${crypto.randomBytes(5).toString('hex')}`;
  const domain = process.env.PAY_EMAIL_DOMAIN || 'guest.hotelpulse.ng';
  const { ok, body } = await paystack('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({
      email: `${bookingId.slice(0, 8)}@${domain}`,
      amount: String(amount), // kobo; Paystack's docs describe amount as a string in the currency subunit
      currency: 'NGN',
      reference,
      callback_url: `${publicUrl(req)}/`,
      metadata: { bookingId, guestName, hotel: hotelName() },
    }),
  });
  const url = body?.data?.authorization_url;
  if (!ok || !url) return { error: body?.message || 'Paystack did not return a payment link.' };
  q('INSERT INTO paylinks (reference, booking_id, amount, status, created) VALUES (?, ?, ?, ?, ?)').run(reference, bookingId, amount, 'pending', Date.now());
  return { url, reference };
}

/** Called after the signature check. We still ask Paystack to confirm the payment before crediting it. */
async function handleChargeSuccess(event) {
  const reference = event?.data?.reference;
  const link = reference && q('SELECT * FROM paylinks WHERE reference = ?').get(reference);
  if (!link || link.status === 'paid') return 'ignored';
  const { ok, body } = await paystack(`/transaction/verify/${encodeURIComponent(reference)}`);
  const d = body?.data;
  if (!ok || !d || d.status !== 'success' || d.amount !== link.amount) {
    console.warn('[paystack] verify mismatch for', reference);
    return 'mismatch';
  }
  q('UPDATE paylinks SET status = ? WHERE reference = ?').run('paid', reference);
  store('entries', {
    id: `pay-${reference}`, bookingId: link.booking_id, kind: 'payment', label: 'Online payment (Paystack)', method: 'online',
    amount: link.amount, ref: reference, by: 'Paystack', day: lagosDay(), updatedAt: Date.now(),
  });
  audit(null, 'payment', `Online payment ${(link.amount / 100).toLocaleString('en-NG')} NGN received via Paystack (ref ${reference}) for room ${auditCtx.roomOf(link.booking_id)}.`);
  notifyStaff('Online payment received', `₦${(link.amount / 100).toLocaleString('en-NG')} paid by card or transfer.`, 'pay').catch(() => {});
  return 'credited';
}

const dispatchingMessages = new Set();
/** Sends a queued SMS / WhatsApp template once. Duplicate pushes are ignored while in flight. */
async function dispatchQueuedMessage(rec) {
  if (!rec || rec.status !== 'queued') return;
  if (rec.channel !== 'sms' && rec.channel !== 'wa-api') return;
  if (dispatchingMessages.has(rec.id)) return;
  dispatchingMessages.add(rec.id);
  try {
    const result = rec.channel === 'sms'
      ? await dispatchSms(rec)
      : await sendWhatsappTemplate({ to: rec.to, kind: rec.kind, params: rec.params });
    const latest = existing('messages', rec.id);
    if (latest && latest.status === 'queued' && latest.updatedAt === rec.updatedAt) {
      store('messages', { ...latest, ...result, updatedAt: Math.max(Date.now(), rec.updatedAt + 1) });
    }
  } finally {
    dispatchingMessages.delete(rec.id);
  }
}

/* ---------------- Auth ---------------- */
const loginLimit = makeLimiter(6, 10 * 60 * 1000);
const setupLimit = makeLimiter(10, 10 * 60 * 1000);
const guestLimit = makeLimiter(40, 60 * 1000);
const ipLimit = makeLimiter(30, 10 * 60 * 1000);

function userFromReq(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  const s = q('SELECT user_id, expires FROM sessions WHERE th = ?').get(sha256(h.slice(7)));
  if (!s || s.expires < Date.now()) return null;
  const u = q('SELECT id, name, role, active FROM users WHERE id = ?').get(s.user_id);
  return u && u.active ? u : null;
}
function openSession(userId) {
  const token = newToken();
  q('INSERT INTO sessions (th, user_id, expires) VALUES (?, ?, ?)').run(sha256(token), userId, Date.now() + SESSION_MS);
  return token;
}

/* ---------------- Guest page API ---------------- */
function bookingByToken(token) {
  if (!/^[a-f0-9]{16,64}$/.test(token)) return null;
  const row = q("SELECT json FROM records WHERE tbl = 'bookings' AND json_extract(json, '$.guestToken') = ?").get(token);
  return row ? JSON.parse(row.json) : null;
}
const listBy = (tbl, field, value) =>
  q(`SELECT json FROM records WHERE tbl = ? AND json_extract(json, '$.${field}') = ?`).all(tbl, value).map((r) => JSON.parse(r.json));

/* ---------------- Daily owner summary ---------------- */
const all = (tbl) => q('SELECT json FROM records WHERE tbl = ?').all(tbl).map((r) => JSON.parse(r.json));
const summaryCfg = () => { try { return { enabled: false, via: 'push', phone: '', at: '21:00', ...JSON.parse(kvGet('summary_cfg') || '{}') }; } catch { return { enabled: false, via: 'push', phone: '', at: '21:00' }; } };
const lagosHHMM = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());

export async function sendSummary(day = lagosDay()) {
  const cfg = summaryCfg();
  const s = buildSummary({ day, rooms: all('rooms'), bookings: all('bookings'), entries: all('entries'), shifts: all('shifts') });
  const hotel = hotelName();
  let result;
  if (cfg.via === 'sms') result = cfg.phone ? await dispatchSms({ to: cfg.phone.replace(/\D/g, ''), body: smsText(hotel, s) }) : { status: 'failed', detail: 'No owner phone number set.' };
  else if (cfg.via === 'wa-api') {
    result = cfg.phone ? await sendWhatsappTemplate({ to: cfg.phone, kind: 'summary', params: { hotel, date: day, rooms: `${s.occupied}/${s.usable}`, collected: smsText(hotel, s).split(', ')[1] ?? '', note: pushText(s) } }) : { status: 'failed', detail: 'No owner phone number set.' };
  } else { await notifyStaff(`${hotel} · ${day}`, pushText(s), 'summary', ['owner']); result = { status: pushEnabled() ? 'sent' : 'failed', detail: pushEnabled() ? 'Push sent to owner devices.' : 'Push is not enabled on the server.' }; }
  audit(null, 'summary', `Daily summary for ${day} via ${cfg.via}: ${result.status}.`);
  return { summary: s, text: smsText(hotel, s), result };
}
const summaryTick = async () => {
  const cfg = summaryCfg();
  const day = lagosDay();
  if (!cfg.enabled || !summaryDue({ nowHHMM: lagosHHMM(), sendAt: cfg.at, lastSentDay: kvGet('summary_last'), day })) return;
  kvSet('summary_last', day); // set first so a slow send is never repeated
  await sendSummary(day).catch((e) => console.warn('[summary]', e.message));
};

/* ---------------- HTTP helpers ---------------- */
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const gzipCache = new Map(); // file -> gzipped buffer, keyed by mtime/size
function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
const SECURE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...SECURE });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const json = async (req) => { try { return JSON.parse((await readBody(req)) || '{}'); } catch { return null; } };

async function api(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  if (p === '/api/health') {
    // Anyone may ask "is it up". Counts and times need HEALTH_KEY, for the operator's fleet check.
    const base = { ok: true, version: VERSION };
    if (process.env.HEALTH_KEY && url.searchParams.get('key') === process.env.HEALTH_KEY) {
      return send(res, 200, { ...base, staff: q('SELECT COUNT(*) n FROM users WHERE active = 1').get().n, records: q('SELECT COUNT(*) n FROM records').get().n, lastWriteAt: q('SELECT MAX(updated_at) m FROM records').get().m });
    }
    return send(res, 200, base);
  }

  /* public: setup and login */
  if (p === '/api/status') return send(res, 200, { needsSetup: q('SELECT COUNT(*) AS n FROM users').get().n === 0, hotel: hotelName(), payments: payEnabled() });
  if (p === '/api/setup' && m === 'POST') {
    if (!setupLimit(`setup:${clientIp(req)}`)) return send(res, 429, { error: 'Too many tries. Wait 10 minutes.' });
    const b = await json(req);
    // From here to COMMIT there is no await: Node runs it as one atomic step,
    // so two concurrent setup requests can never both create an owner.
    if (q('SELECT COUNT(*) AS n FROM users').get().n > 0) return send(res, 409, { error: 'Already set up.' });
    if (!setupTokenOk(b?.setupToken)) return send(res, 403, { error: 'Enter the setup code from your installer or server console.' });
    const name = typeof b?.name === 'string' ? b.name.trim() : '';
    const hotel = typeof b?.hotel === 'string' ? b.hotel.trim().slice(0, 80) : '';
    if (!name || name.length > 60 || !validPin(b?.pin)) return send(res, 400, { error: 'Enter a name and a 4 to 8 digit PIN.' });
    const { salt, hash } = hashPin(b.pin);
    let userId;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (q('SELECT COUNT(*) AS n FROM users').get().n > 0) {
        db.exec('ROLLBACK');
        return send(res, 409, { error: 'Already set up.' });
      }
      if (hotel) kvSet('hotel', hotel);
      const r = q('INSERT INTO users (name, role, salt, hash) VALUES (?, ?, ?, ?)').run(name, 'owner', salt, hash);
      userId = Number(r.lastInsertRowid);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    audit({ name, role: 'owner' }, 'setup', `${name} created the hotel "${hotelName()}" and became its owner.`);
    return send(res, 200, { token: openSession(userId), user: { name, role: 'owner' }, hotel: hotelName() });
  }
  if (p === '/api/login' && m === 'POST') {
    const b = await json(req);
    const name = String(b?.name || '').trim();
    if (!loginLimit(`login:${name.toLowerCase()}`) || !ipLimit(`ip:${clientIp(req)}`)) return send(res, 429, { error: 'Too many tries. Wait 10 minutes.' });
    const u = q('SELECT * FROM users WHERE name = ?').get(name);
    if (!u || !u.active || !checkPin(b?.pin, u.salt, u.hash)) { audit({ name, role: '' }, 'login-failed', `Failed sign-in for "${name.slice(0, 40)}" from ${clientIp(req)}.`); return send(res, 401, { error: 'Wrong name or PIN.' }); }
    return send(res, 200, { token: openSession(u.id), user: { name: u.name, role: u.role }, hotel: hotelName() });
  }
  if (p === '/api/paystack/webhook' && m === 'POST') {
    const raw = await readBody(req);
    if (!paystackSignatureOk(process.env.PAYSTACK_SECRET, raw, req.headers['x-paystack-signature'])) return send(res, 401, { error: 'bad signature' });
    let event; try { event = JSON.parse(raw); } catch { return send(res, 400, {}); }
    const result = event.event === 'charge.success' ? await handleChargeSuccess(event) : 'ignored';
    return send(res, 200, { result }); // always 200 for a valid signature so Paystack stops retrying
  }

  /* public: guest page, protected only by an unguessable token */
  const g = p.match(/^\/api\/guest\/([a-f0-9]+)(\/message|\/pay)?$/);
  if (g) {
    if (!guestLimit(`g:${clientIp(req)}:${g[1].slice(0, 8)}`)) return send(res, 429, { error: 'Slow down.' });
    const booking = bookingByToken(g[1]);
    if (!booking) return send(res, 404, { error: 'not found' });
    const guest = existing('guests', booking.guestId);
    const room = existing('rooms', booking.roomId);
    const balance = balanceOf(listBy('entries', 'bookingId', booking.id));
    if (!g[2] && m === 'GET') {
      const messages = listBy('messages', 'bookingId', booking.id).filter((x) => x.channel === 'app').sort((a, b) => a.updatedAt - b.updatedAt).map(({ direction, body, updatedAt }) => ({ direction, body, updatedAt }));
      return send(res, 200, { hotel: hotelName(), name: (guest?.name || 'guest').split(' ')[0], room: room?.number ?? '', checkIn: booking.checkIn, checkOut: booking.checkOut, balance, canPay: payEnabled(), messages });
    }
    if (g[2] === '/message' && m === 'POST') {
      const b = await json(req);
      const body = String(b?.body || '').trim().slice(0, 1000);
      if (!body) return send(res, 400, { error: 'empty' });
      store('messages', { id: crypto.randomUUID(), bookingId: booking.id, channel: 'app', direction: 'in', author: guest?.name || 'Guest', to: '', body, status: 'sent', updatedAt: Date.now() });
      notifyStaff(`Message from ${guest?.name || 'a guest'}`, body.slice(0, 100), 'guest-' + booking.id).catch(() => {});
      return send(res, 200, { ok: true });
    }
    if (g[2] === '/pay' && m === 'POST') {
      if (!payEnabled()) return send(res, 503, { error: 'Online payment is not set up.' });
      if (balance <= 0) return send(res, 400, { error: 'Nothing to pay.' });
      const r = await createPayLink(req, booking.id, balance, guest?.name || 'Guest');
      return r.error ? send(res, 502, { error: r.error }) : send(res, 200, { url: r.url });
    }
    return send(res, 405, { error: 'method' });
  }

  /* everything below needs a signed-in user */
  const user = userFromReq(req);
  if (!user) return send(res, 401, { error: 'sign in' });
  const full = user.role === 'owner' || user.role === 'manager';

  if (p === '/api/me') return send(res, 200, { user: { name: user.name, role: user.role }, hotel: hotelName(), payments: payEnabled(), whatsappApi: whatsappConfigured(), push: pushEnabled(), sms: !!(process.env.TERMII_API_KEY && process.env.TERMII_BASE_URL) });
  if (p === '/api/logout' && m === 'POST') {
    q('DELETE FROM sessions WHERE th = ?').run(sha256(req.headers.authorization.slice(7)));
    return send(res, 200, { ok: true });
  }
  if (p === '/api/users' && m === 'GET') {
    if (!full) return send(res, 403, { error: 'not allowed' });
    return send(res, 200, { users: q('SELECT name, role, active FROM users ORDER BY name').all() });
  }
  if (p === '/api/users' && m === 'POST') {
    if (!full) return send(res, 403, { error: 'not allowed' });
    const b = await json(req);
    if (!b?.name?.trim() || !ROLES.includes(b.role) || !validPin(b.pin)) return send(res, 400, { error: 'Name, role and a 4 to 8 digit PIN are required.' });
    if (b.role === 'owner' && user.role !== 'owner') return send(res, 403, { error: 'Only an owner can add an owner.' });
    const { salt, hash } = hashPin(b.pin);
    const row = q('SELECT id, role FROM users WHERE name = ?').get(b.name.trim());
    if (row) {
      if (row.role === 'owner' && user.role !== 'owner') return send(res, 403, { error: 'Only an owner can change an owner.' });
      q('UPDATE users SET role = ?, salt = ?, hash = ?, active = ? WHERE id = ?').run(b.role, salt, hash, b.active === false ? 0 : 1, row.id);
      if (b.active === false) q('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    } else q('INSERT INTO users (name, role, salt, hash) VALUES (?, ?, ?, ?)').run(b.name.trim(), b.role, salt, hash);
    audit(user, 'staff', `${user.name} ${row ? 'changed the role/PIN of' : 'added'} staff member ${b.name.trim()} (${b.role}).`);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/users/disable' && m === 'POST') {
    if (!full) return send(res, 403, { error: 'not allowed' });
    const b = await json(req);
    const row = q('SELECT id, role FROM users WHERE name = ?').get(String(b?.name || ''));
    if (!row) return send(res, 404, { error: 'no such user' });
    if (row.role === 'owner' && user.role !== 'owner') return send(res, 403, { error: 'Only an owner can disable an owner.' });
    if (row.id === user.id) return send(res, 400, { error: 'You cannot disable yourself.' });
    q('UPDATE users SET active = 0 WHERE id = ?').run(row.id);
    q('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    audit(user, 'staff', `${user.name} disabled staff member ${String(b.name).slice(0, 40)}.`);
    return send(res, 200, { ok: true });
  }

  /* activity log and daily summary (owner and manager) */
  if (p === '/api/audit' && m === 'GET') {
    if (!full) return send(res, 403, { error: 'not allowed' });
    const limit = Math.min(Number(url.searchParams.get('limit') || 100), 500);
    const before = Number(url.searchParams.get('before') || 9e15);
    const action = url.searchParams.get('action');
    const rows = (action ? q('SELECT * FROM audit WHERE id < ? AND action = ? ORDER BY id DESC LIMIT ?').all(before, action, limit) : q('SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT ?').all(before, limit));
    return send(res, 200, { rows });
  }
  if (p === '/api/summary' && m === 'GET') {
    if (user.role !== 'owner') return send(res, 403, { error: 'Only the owner can see this.' });
    return send(res, 200, { ...summaryCfg(), last: kvGet('summary_last') || null });
  }
  if (p === '/api/summary' && m === 'POST') {
    if (user.role !== 'owner') return send(res, 403, { error: 'Only the owner can change this.' });
    const b = await json(req);
    const via = ['push', 'sms', 'wa-api'].includes(b?.via) ? b.via : 'push';
    const at = /^([01]\d|2[0-3]):[0-5]\d$/.test(b?.at) ? b.at : '21:00';
    const phone = String(b?.phone || '').replace(/[^\d+]/g, '').slice(0, 16);
    if (b?.enabled && via !== 'push' && !/^\+?\d{10,15}$/.test(phone)) return send(res, 400, { error: 'Enter the owner phone number, e.g. 2348031234567.' });
    kvSet('summary_cfg', JSON.stringify({ enabled: !!b?.enabled, via, phone, at }));
    audit(user, 'setup', `${user.name} ${b?.enabled ? 'turned on' : 'turned off'} the daily summary (${via}, ${at}).`);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/summary/test' && m === 'POST') {
    if (user.role !== 'owner') return send(res, 403, { error: 'Only the owner can do this.' });
    return send(res, 200, await sendSummary());
  }

  /* data-breach record (owner and manager). The law asks controllers to keep a record of every breach. */
  if (p === '/api/incidents' && m === 'GET') {
    if (!full) return send(res, 403, { error: 'not allowed' });
    return send(res, 200, { incidents: q('SELECT json FROM incidents ORDER BY created DESC').all().map((r) => { const i = JSON.parse(r.json); return { ...i, clock: incidentDeadlines(i) }; }) });
  }
  if (p === '/api/incidents' && m === 'POST') {
    if (!full) return send(res, 403, { error: 'not allowed' });
    const b = await json(req);
    const str = (v, n) => String(v ?? '').trim().slice(0, n);
    if (!str(b?.what, 2000) || !Number.isFinite(Number(b?.detectedAt))) return send(res, 400, { error: 'Describe what happened and when you found out.' });
    const id = /^[\w-]{6,40}$/.test(b.id || '') ? b.id : crypto.randomUUID();
    const old = q('SELECT json FROM incidents WHERE id = ?').get(id);
    const prev = old ? JSON.parse(old.json) : null;
    const rec = {
      id, detectedAt: Number(b.detectedAt), what: str(b.what, 2000), data: str(b.data, 500), affected: str(b.affected, 100),
      risk: ['unknown', 'low', 'likely', 'high'].includes(b.risk) ? b.risk : 'unknown',
      actions: str(b.actions, 2000),
      commissionNotifiedAt: b.commissionNotifiedAt ? Number(b.commissionNotifiedAt) : null,
      guestsNotifiedAt: b.guestsNotifiedAt ? Number(b.guestsNotifiedAt) : null,
      closed: !!b.closed, createdBy: prev?.createdBy ?? user.name, updatedBy: user.name, updatedAt: Date.now(),
    };
    q('INSERT OR REPLACE INTO incidents (id, json, created) VALUES (?, ?, ?)').run(id, JSON.stringify(rec), prev ? (q('SELECT created FROM incidents WHERE id = ?').get(id).created) : Date.now());
    audit(user, 'incident', `${user.name} ${prev ? 'updated' : 'recorded'} a data incident (risk: ${rec.risk}).`);
    return send(res, 200, { ok: true, id });
  }

  /* web push */
  if (p === '/api/push/key' && m === 'GET') return send(res, 200, { enabled: pushEnabled(), key: pushEnabled() ? vapidPublic : null });
  if (p === '/api/push/subscribe' && m === 'POST') {
    const b = await json(req);
    const ok = b && typeof b.endpoint === 'string' && b.endpoint.startsWith('https://') && b.keys?.p256dh && b.keys?.auth;
    if (!ok || !pushEnabled()) return send(res, 400, { error: 'Push is not available.' });
    if (user.role === 'housekeeping') return send(res, 403, { error: 'not allowed' });
    q('INSERT OR REPLACE INTO push_subs (endpoint, user_id, sub) VALUES (?, ?, ?)').run(b.endpoint, user.id, JSON.stringify({ endpoint: b.endpoint, keys: { p256dh: b.keys.p256dh, auth: b.keys.auth } }));
    return send(res, 200, { ok: true });
  }
  if (p === '/api/push/unsubscribe' && m === 'POST') {
    const b = await json(req);
    q('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').run(String(b?.endpoint || ''), user.id);
    return send(res, 200, { ok: true });
  }

  /* calendar feeds (owner and manager) */
  if (p.startsWith('/api/ical')) {
    if (!full) return send(res, 403, { error: 'not allowed' });
    if (p === '/api/ical' && m === 'GET') return send(res, 200, { token: icalToken(), feeds: feedsGet(), last: JSON.parse(kvGet('ical_last') || 'null') });
    if (p === '/api/ical/feeds' && m === 'POST') {
      const b = await json(req);
      const name = String(b?.name || '').trim().slice(0, 40);
      let ok = false;
      try { const pr = new URL(b.url).protocol; ok = pr === 'https:' || (pr === 'http:' && process.env.ICAL_ALLOW_PRIVATE === '1'); } catch { /* invalid */ }
      if (!name || !b?.roomId || !ok) return send(res, 400, { error: 'Give the feed a name, a room and an https:// calendar address.' });
      const feeds = feedsGet();
      feeds.push({ id: crypto.randomBytes(4).toString('hex'), name, roomId: String(b.roomId), url: String(b.url) });
      kvSet('ical_feeds', JSON.stringify(feeds));
      audit(user, 'setup', `${user.name} added calendar feed "${name}".`);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/ical/feeds/remove' && m === 'POST') {
      const b = await json(req);
      kvSet('ical_feeds', JSON.stringify(feedsGet().filter((f) => f.id !== b?.id)));
      for (const r of listBy('config', 'feedId', b?.id)) if (!r.retired) store('config', { ...r, retired: true, updatedAt: Date.now() });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/ical/sync' && m === 'POST') return send(res, 200, { results: await syncFeeds() });
    return send(res, 404, { error: 'not found' });
  }

  if (p === '/api/sync/push' && m === 'POST') {
    const b = await json(req);
    if (!b || !Array.isArray(b.ops)) return send(res, 400, { error: 'ops required' });
    const counts = { applied: 0, stale: 0, denied: 0, invalid: 0 };
    for (const op of b.ops) {
      const r = applyOp(user, op);
      counts[r]++;
      if (op && op.tbl === 'messages' && op.rec && typeof op.rec.id === 'string') {
        const stored = existing('messages', op.rec.id);
        // A retry of a still-queued message (e.g. server restarted before it
        // was sent) is allowed to dispatch; a message already sent is not.
        if ((r === 'applied' || r === 'stale') && stored && stored.status === 'queued'
          && stored.updatedAt === op.rec.updatedAt && ['sms', 'wa-api'].includes(stored.channel)) {
          await dispatchQueuedMessage(stored);
        }
      }
    }
    return send(res, 200, counts);
  }
  if (p === '/api/sync/pull' && m === 'GET') {
    const since = Number(url.searchParams.get('since') || 0);
    const rows = pullStmt.all(since);
    const changes = rows.filter((r) => { const rec = JSON.parse(r.json); return canRead(user.role, r.tbl, rec); }).map((r) => ({ tbl: r.tbl, rec: JSON.parse(r.json) }));
    return send(res, 200, { changes, cursor: rows.length ? rows[rows.length - 1].seq : since });
  }
  if (p === '/api/pay/link' && m === 'POST') {
    if (user.role === 'housekeeping') return send(res, 403, { error: 'not allowed' });
    if (!payEnabled()) return send(res, 503, { error: 'Online payment is not set up on this server.' });
    const b = await json(req);
    const booking = b?.bookingId && existing('bookings', b.bookingId);
    const amount = Number(b?.amount);
    if (!booking || !Number.isInteger(amount) || amount < 10000) return send(res, 400, { error: 'Booking and an amount of at least ₦100 are required.' });
    const guest = existing('guests', booking.guestId);
    const r = await createPayLink(req, booking.id, amount, guest?.name || 'Guest');
    return r.error ? send(res, 502, { error: r.error }) : send(res, 200, { url: r.url });
  }
  return send(res, 404, { error: 'not found' });
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const ic = url.pathname.match(/^\/ical\/([a-f0-9]+)\/([\w-]+)\.ics$/);
    if (ic) {
      if (ic[1] !== icalToken()) return send(res, 404, 'not found', 'text/plain');
      const room = existing('rooms', ic[2]);
      if (!room) return send(res, 404, 'not found', 'text/plain');
      const evs = listBy('bookings', 'roomId', room.id).filter((b) => b.status === 'reserved' || b.status === 'in')
        .map((b) => ({ uid: `${b.id}@hotelpulse`, start: b.checkIn, end: b.checkOut, summary: 'Reserved' }));
      res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store', ...SECURE });
      return res.end(buildIcal(`${hotelName()} room ${room.number}`, evs));
    }
    if (/^\/g\/[a-f0-9]+$/.test(url.pathname)) return send(res, 200, guestPageHtml(), 'text/html; charset=utf-8');
    let file = path.join(DIST, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    if (!fs.existsSync(file)) return send(res, 404, 'Build the client first: npm run build', 'text/plain');
    const ext = path.extname(file);
    const type = MIME[ext] || 'application/octet-stream';
    const stat = fs.statSync(file);
    const compressible = /^(text\/|application\/(json|manifest\+json)|image\/svg\+xml)/.test(type);
    const headers = {
      'content-type': type, ...SECURE,
      'cache-control': /\/(sw|workbox)[^/]*\.js$|index\.html$|\.webmanifest$/.test(file) ? 'no-cache' : 'public, max-age=3600',
      vary: 'Accept-Encoding',
    };
    if (compressible && stat.size > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      const cached = gzipCache.get(file);
      let buf;
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) buf = cached.buf;
      else {
        buf = gzipSync(fs.readFileSync(file));
        gzipCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, buf });
      }
      res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': buf.length });
      return res.end(buf);
    }
    res.writeHead(200, { ...headers, 'content-length': stat.size });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server error' });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => {
    console.log(`HotelPulse server on http://localhost:${PORT}`);
    if (q('SELECT COUNT(*) AS n FROM users').get().n === 0) {
      if (bootSetupToken) {
        if (envSetupToken) console.log('[setup] SETUP_TOKEN is shorter than 8 characters; using a generated one-time code instead.');
        console.log(`[setup] First-run setup code: ${bootSetupToken} (set SETUP_TOKEN in .env to choose your own)`);
      } else {
        console.log('[setup] First-run setup code is the SETUP_TOKEN value in .env.');
      }
    }
  });
  setInterval(() => { void summaryTick(); }, 60 * 1000).unref();
  setInterval(() => { if (feedsGet().length) syncFeeds().catch((e) => console.warn('[ical]', e.message)); }, 30 * 60 * 1000).unref();
}

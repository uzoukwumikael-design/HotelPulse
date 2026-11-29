// Pure server rules, kept separate so they can be unit tested.
import crypto from 'node:crypto';

export const TABLES = ['rooms', 'guests', 'bookings', 'entries', 'shifts', 'messages', 'rules', 'config'];
export const ROLES = ['owner', 'manager', 'frontdesk', 'housekeeping'];
const FULL = new Set(['owner', 'manager']);

const sameRoomExceptStatus = (a, b) =>
  a.number === b.number && a.type === b.type && a.rate === b.rate && !!a.retired === !!b.retired;

/**
 * Who may write what. Checked on the server, so a modified app cannot bypass it.
 * `existing` is the stored version of the record, or undefined for a new record.
 */
export function canWrite(role, tbl, rec, existing) {
  if (!TABLES.includes(tbl)) return false;
  if (FULL.has(role)) return true;
  // payments and charges are append-only for everyone except owner and manager
  if (tbl === 'entries' && existing) return false;
  if (role === 'frontdesk') {
    if (['guests', 'bookings', 'entries', 'shifts'].includes(tbl)) return true;
    if (tbl === 'messages') return rec.channel !== 'app' || rec.direction === 'out';
    if (tbl === 'rooms') return !!existing && sameRoomExceptStatus(existing, rec);
    return false;
  }
  if (role === 'housekeeping') {
    if (tbl === 'messages') return rec.channel === 'staff';
    if (tbl === 'rooms') {
      return !!existing && sameRoomExceptStatus(existing, rec) && ['clean', 'dirty'].includes(rec.status) && ['clean', 'dirty'].includes(existing.status);
    }
    return false;
  }
  return false;
}

/** Housekeeping staff only receive rooms and the staff chat, never guest details or money. */
export function canRead(role, tbl, rec) {
  if (role !== 'housekeeping') return true;
  return tbl === 'rooms' || (tbl === 'messages' && rec.channel === 'staff');
}

export function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(pin), salt, 32).toString('hex') };
}
export function checkPin(pin, salt, hash) {
  const h = Buffer.from(crypto.scryptSync(String(pin), salt, 32).toString('hex'), 'hex');
  const want = Buffer.from(hash, 'hex');
  return h.length === want.length && crypto.timingSafeEqual(h, want);
}
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('hex');

export function validPin(pin) {
  return /^\d{4,8}$/.test(String(pin));
}

/**
 * Paystack's documented webhook check: HMAC-SHA512 of the raw request body, keyed with your secret key,
 * compared with the x-paystack-signature header. Always compare the raw bytes, never re-serialised JSON.
 */
export function paystackSignatureOk(secret, rawBody, header) {
  if (!secret || !header) return false;
  const want = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
  const a = Buffer.from(want, 'utf8');
  const b = Buffer.from(String(header), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function balanceOf(entries) {
  return entries.reduce((s, e) => s + (e.kind === 'charge' ? e.amount : -e.amount), 0);
}

export function lagosDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(d);
}

/** Simple fixed-window limiter. */
export function makeLimiter(max, windowMs) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const h = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (h.length >= max) {
      hits.set(key, h);
      return false;
    }
    h.push(now);
    hits.set(key, h);
    return true;
  };
}

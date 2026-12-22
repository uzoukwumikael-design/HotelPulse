// Pure record validation for the offline sync endpoint.
// Every record pushed from a device is checked against the schema of its table
// and against the money/reference invariants below. Returns a sanitised copy
// (unknown fields dropped) or null when the record is malformed.

export const MAX_MONEY_KOBO = 1_000_000_000_000; // 10 billion naira per line item

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const PHONE_RE = /^\+?\d{10,15}$/;
const TOKEN_RE = /^[a-f0-9]{16,64}$/;

export const ROOM_STATUSES = ['clean', 'dirty', 'occupied', 'ooo'];
export const BOOKING_STATUSES = ['reserved', 'in', 'out', 'cancelled'];
export const BOOKING_SOURCES = ['walkin', 'phone', 'whatsapp', 'web'];
export const PAY_METHODS = ['cash', 'transfer', 'card', 'online'];
export const GUEST_ID_TYPES = ['NIN', 'Passport', 'Driver licence', 'Voter card', 'Other'];
export const MESSAGE_CHANNELS = ['wa-link', 'sms', 'wa-api', 'copy', 'app', 'staff'];
export const MESSAGE_STATUSES = ['queued', 'sent', 'sent-dev', 'failed', 'opened'];
export const MESSAGE_DIRECTIONS = ['in', 'out'];
export const TAX_MODES = ['off', 'inclusive', 'exclusive'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;
const isText = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.length <= max;
const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export function validDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function copyOptionalBool(out, rec, key) {
  if (rec[key] === undefined) return true;
  if (typeof rec[key] !== 'boolean') return false;
  out[key] = rec[key];
  return true;
}

function copyOptionalStr(out, rec, key, max) {
  if (rec[key] === undefined) return true;
  if (!isStr(rec[key], 0, max)) return false;
  out[key] = rec[key];
  return true;
}

function validateRooms(rec) {
  if (!isText(rec.number, 1, 20) || !isText(rec.type, 1, 40)) return null;
  if (!isInt(rec.rate, 0, MAX_MONEY_KOBO)) return null;
  if (!ROOM_STATUSES.includes(rec.status)) return null;
  const out = { id: rec.id, updatedAt: rec.updatedAt, number: rec.number, type: rec.type, rate: rec.rate, status: rec.status };
  if (!copyOptionalBool(out, rec, 'retired')) return null;
  return out;
}

function validateRules(rec) {
  if (!isText(rec.name, 1, 60)) return null;
  if (!validDate(rec.start) || !validDate(rec.end) || rec.end < rec.start) return null;
  if (!isNum(rec.pct, -90, 300)) return null;
  const out = { id: rec.id, updatedAt: rec.updatedAt, name: rec.name, start: rec.start, end: rec.end, pct: rec.pct };
  if (!copyOptionalBool(out, rec, 'retired')) return null;
  return out;
}

function validateGuests(rec) {
  if (!isText(rec.name, 1, 200)) return null;
  if (!isStr(rec.phone, 0, 30)) return null;
  if (!GUEST_ID_TYPES.includes(rec.idType)) return null;
  if (!isStr(rec.idNumber, 0, 60)) return null;
  const out = { id: rec.id, updatedAt: rec.updatedAt, name: rec.name, phone: rec.phone, idType: rec.idType, idNumber: rec.idNumber };
  for (const key of ['consentAt', 'anonymisedAt']) {
    if (rec[key] === undefined) continue;
    if (!isInt(rec[key], 0, Number.MAX_SAFE_INTEGER)) return null;
    out[key] = rec[key];
  }
  return out;
}

function validateBookings(rec, exists) {
  if (!isStr(rec.roomId, 1, 120) || !isStr(rec.guestId, 1, 120)) return null;
  if (!validDate(rec.checkIn) || !validDate(rec.checkOut) || rec.checkOut <= rec.checkIn) return null;
  if (!isInt(rec.rate, 0, MAX_MONEY_KOBO)) return null;
  if (!isInt(rec.guests, 1, 200)) return null;
  if (!BOOKING_STATUSES.includes(rec.status) || !BOOKING_SOURCES.includes(rec.source)) return null;
  if (rec.guestToken !== undefined && (typeof rec.guestToken !== 'string' || !TOKEN_RE.test(rec.guestToken))) return null;
  if (!exists('rooms', rec.roomId) || !exists('guests', rec.guestId)) return null;
  const out = {
    id: rec.id, updatedAt: rec.updatedAt, roomId: rec.roomId, guestId: rec.guestId,
    checkIn: rec.checkIn, checkOut: rec.checkOut, rate: rec.rate, guests: rec.guests,
    status: rec.status, source: rec.source,
  };
  if (rec.guestToken !== undefined) out.guestToken = rec.guestToken;
  if (!copyOptionalBool(out, rec, 'rateOverride')) return null;
  return out;
}

function validateEntries(rec, exists) {
  if (!isStr(rec.bookingId, 1, 120) || !exists('bookings', rec.bookingId)) return null;
  if (!['charge', 'payment'].includes(rec.kind)) return null;
  if (!isText(rec.label, 1, 120)) return null;
  // All money is integer kobo, strictly positive on a ledger line.
  if (!isInt(rec.amount, 1, MAX_MONEY_KOBO)) return null;
  if (!isText(rec.by, 1, 80)) return null;
  if (!validDate(rec.day)) return null;
  if (rec.kind === 'payment') {
    if (!PAY_METHODS.includes(rec.method)) return null;
  } else if (rec.method !== undefined) {
    return null;
  }
  const out = {
    id: rec.id, updatedAt: rec.updatedAt, bookingId: rec.bookingId, kind: rec.kind,
    label: rec.label, amount: rec.amount, by: rec.by, day: rec.day,
  };
  if (rec.kind === 'payment') out.method = rec.method;
  if (rec.ref !== undefined) {
    if (!isStr(rec.ref, 0, 80)) return null;
    out.ref = rec.ref;
  }
  return out;
}

function validateShifts(rec) {
  if (!validDate(rec.day)) return null;
  if (rec.id !== `shift-${rec.day}`) return null;
  if (!isInt(rec.openingFloat, 0, MAX_MONEY_KOBO)) return null;
  if (rec.counted !== undefined && !isInt(rec.counted, 0, MAX_MONEY_KOBO)) return null;
  const out = { id: rec.id, updatedAt: rec.updatedAt, day: rec.day, openingFloat: rec.openingFloat };
  if (rec.counted !== undefined) out.counted = rec.counted;
  return out;
}

function validateMessages(rec, exists) {
  if (!isStr(rec.bookingId, 1, 120)) return null;
  if (!MESSAGE_CHANNELS.includes(rec.channel)) return null;
  if (rec.channel === 'staff' ? rec.bookingId !== 'staff' : !exists('bookings', rec.bookingId)) return null;
  if (!isStr(rec.to, 0, 40)) return null;
  if (['sms', 'wa-api'].includes(rec.channel) && !PHONE_RE.test(rec.to)) return null;
  if (!isText(rec.body, 1, 2000)) return null;
  if (!MESSAGE_STATUSES.includes(rec.status)) return null;
  if (rec.direction !== undefined && !MESSAGE_DIRECTIONS.includes(rec.direction)) return null;
  const out = {
    id: rec.id, updatedAt: rec.updatedAt, bookingId: rec.bookingId, channel: rec.channel,
    to: rec.to, body: rec.body, status: rec.status,
  };
  if (rec.direction !== undefined) out.direction = rec.direction;
  if (!copyOptionalStr(out, rec, 'author', 100)) return null;
  if (!copyOptionalStr(out, rec, 'detail', 400)) return null;
  if (!copyOptionalStr(out, rec, 'kind', 40)) return null;
  if (rec.params !== undefined) {
    if (!isObject(rec.params)) return null;
    const keys = Object.keys(rec.params);
    if (keys.length > 20) return null;
    const params = {};
    for (const k of keys) {
      if (!isStr(k, 1, 40) || !isStr(rec.params[k], 0, 500)) return null;
      params[k] = rec.params[k];
    }
    out.params = params;
  }
  return out;
}

function validateConfig(rec) {
  if (rec.id !== 'tax') return null; // calendar blocks are server-managed
  if (!TAX_MODES.includes(rec.mode)) return null;
  if (!isNum(rec.vatPct, 0, 100) || !isNum(rec.servicePct, 0, 100)) return null;
  if (!isStr(rec.tin, 0, 40)) return null;
  return {
    id: rec.id, updatedAt: rec.updatedAt, mode: rec.mode,
    vatPct: rec.vatPct, servicePct: rec.servicePct, tin: rec.tin,
  };
}

/**
 * Validates one synced record. `exists(tbl, id)` is used to check references
 * against records already stored (or stored earlier in the same push).
 */
export function validateRecord(tbl, rec, { exists = () => true } = {}) {
  if (!isObject(rec) || typeof rec.id !== 'string' || !ID_RE.test(rec.id)) return null;
  if (!isInt(rec.updatedAt, 0, Number.MAX_SAFE_INTEGER)) return null;
  switch (tbl) {
    case 'rooms': return validateRooms(rec);
    case 'rules': return validateRules(rec);
    case 'guests': return validateGuests(rec);
    case 'bookings': return validateBookings(rec, exists);
    case 'entries': return validateEntries(rec, exists);
    case 'shifts': return validateShifts(rec);
    case 'messages': return validateMessages(rec, exists);
    case 'config': return validateConfig(rec);
    default: return null;
  }
}

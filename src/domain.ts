// Pure business rules. No browser or database access, so they are easy to test.
// All money is integer kobo (1 naira = 100 kobo) to avoid floating-point errors.

export type RoomStatus = 'clean' | 'dirty' | 'occupied' | 'ooo';
export type BookingStatus = 'reserved' | 'in' | 'out' | 'cancelled';
export type PayMethod = 'cash' | 'transfer' | 'card' | 'online';
export type Role = 'owner' | 'manager' | 'frontdesk' | 'housekeeping';
export type EntryKind = 'charge' | 'payment';

export interface Room {
  id: string;
  number: string;
  type: string;
  rate: number; // kobo per night
  status: RoomStatus;
  retired?: boolean;
  updatedAt: number;
}
export interface Rule {
  id: string;
  name: string;
  start: string; // YYYY-MM-DD, inclusive
  end: string; // inclusive
  pct: number; // +30 means 30% dearer, -10 means 10% cheaper
  retired?: boolean;
  updatedAt: number;
}
export interface Guest {
  id: string;
  name: string;
  phone: string;
  idType: 'NIN' | 'Passport' | 'Driver licence' | 'Voter card' | 'Other';
  idNumber: string;
  consentAt?: number;
  anonymisedAt?: number;
  updatedAt: number;
}
export interface Booking {
  id: string;
  roomId: string;
  guestId: string;
  checkIn: string; // YYYY-MM-DD, local date
  checkOut: string;
  rate: number;
  guests: number;
  status: BookingStatus;
  source: 'walkin' | 'phone' | 'whatsapp' | 'web';
  guestToken?: string; // private link for the guest stay page
  rateOverride?: boolean;
  updatedAt: number;
}
export interface Entry {
  id: string;
  bookingId: string;
  kind: EntryKind;
  label: string;
  method?: PayMethod;
  amount: number; // kobo, always positive
  ref?: string; // transfer reference or card receipt
  by: string;
  day: string; // YYYY-MM-DD the entry was recorded
  updatedAt: number;
}
export interface Shift {
  id: string; // shift-YYYY-MM-DD
  day: string;
  openingFloat: number;
  counted?: number;
  updatedAt: number;
}
export interface Message {
  id: string;
  bookingId: string;
  channel: 'wa-link' | 'sms' | 'wa-api' | 'copy' | 'app' | 'staff';
  direction?: 'in' | 'out'; // app chat: in = from guest
  author?: string;
  to: string;
  body: string;
  status: 'queued' | 'sent' | 'sent-dev' | 'failed' | 'opened';
  detail?: string;
  kind?: string; // wa-api: which approved template to use
  params?: Record<string, string>; // wa-api: template variables
  updatedAt: number;
}

/** A date range another channel (Booking.com, Airbnb, ...) has told us is taken, imported by the server from a calendar feed. */
export interface Block {
  id: string;
  kind: 'block';
  roomId: string;
  start: string;
  end: string;
  source: string;
  summary: string;
  retired?: boolean;
  updatedAt: number;
}
export type TaxMode = 'off' | 'inclusive' | 'exclusive';
export interface TaxConfig {
  id: 'tax';
  mode: TaxMode;
  vatPct: number; // e.g. 7.5
  servicePct: number; // service charge, e.g. 5
  tin: string; // tax identification number printed on invoices
  updatedAt: number;
}

const DAY_MS = 86_400_000;

export function today(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function toUTC(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function addDays(date: string, n: number): string {
  return new Date(toUTC(date) + n * DAY_MS).toISOString().slice(0, 10);
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  return Math.round((toUTC(checkOut) - toUTC(checkIn)) / DAY_MS);
}

/** Stays are half-open: a guest leaving on the 5th does not clash with one arriving on the 5th. */
export function overlaps(aIn: string, aOut: string, bIn: string, bOut: string): boolean {
  return aIn < bOut && bIn < aOut;
}

const ACTIVE: BookingStatus[] = ['reserved', 'in'];

export function isRoomFree(
  bookings: Booking[],
  roomId: string,
  checkIn: string,
  checkOut: string,
  ignoreBookingId?: string,
): boolean {
  return !bookings.some(
    (b) =>
      b.roomId === roomId &&
      b.id !== ignoreBookingId &&
      ACTIVE.includes(b.status) &&
      overlaps(b.checkIn, b.checkOut, checkIn, checkOut),
  );
}

/** Finds double bookings, which can arise when two devices book the same room while offline. */
export function findConflicts(bookings: Booking[]): [Booking, Booking][] {
  const active = bookings.filter((b) => ACTIVE.includes(b.status));
  const out: [Booking, Booking][] = [];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      if (a.roomId === b.roomId && overlaps(a.checkIn, a.checkOut, b.checkIn, b.checkOut)) {
        out.push([a, b]);
      }
    }
  }
  return out;
}

export function balance(entries: Entry[]): number {
  return entries.reduce((sum, e) => sum + (e.kind === 'charge' ? e.amount : -e.amount), 0);
}

export function paidTotal(entries: Entry[]): number {
  return entries.filter((e) => e.kind === 'payment').reduce((s, e) => s + e.amount, 0);
}

export function paymentsByMethod(entries: Entry[], day: string): Record<PayMethod, number> {
  const out: Record<PayMethod, number> = { cash: 0, transfer: 0, card: 0, online: 0 };
  for (const e of entries) {
    if (e.kind === 'payment' && e.day === day && e.method) out[e.method] += e.amount;
  }
  return out;
}

export function expectedCash(entries: Entry[], day: string, openingFloat: number): number {
  return openingFloat + paymentsByMethod(entries, day).cash;
}

export function discrepancy(expected: number, counted: number): number {
  return counted - expected; // negative = cash is short
}

export function occupancyPct(rooms: Room[], bookings: Booking[]): number {
  const usable = rooms.filter((r) => !r.retired && r.status !== 'ooo').length;
  if (usable === 0) return 0;
  const occupied = bookings.filter((b) => b.status === 'in').length;
  return Math.round((occupied / usable) * 100);
}

/** Naira with thousands separators. Input is kobo. */
export function naira(kobo: number): string {
  const sign = kobo < 0 ? '-' : '';
  const whole = Math.floor(Math.abs(kobo) / 100);
  const frac = Math.abs(kobo) % 100;
  const s = whole.toLocaleString('en-NG');
  return `${sign}₦${s}${frac ? '.' + String(frac).padStart(2, '0') : ''}`;
}

export function toKobo(nairaText: string): number {
  const n = Number(nairaText.replace(/[,\s₦]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

/** Turns 0803 123 4567, +234 803 123 4567 or 2348031234567 into 2348031234567. Returns null if not a Nigerian mobile. */
export function normalizeNgPhone(input: string): string | null {
  let d = input.replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('234')) d = d.slice(3);
  else if (d.startsWith('0')) d = d.slice(1);
  // Nigerian mobile numbers are 10 digits after the country code, starting 7, 8 or 9.
  if (!/^[789]\d{9}$/.test(d)) return null;
  return '234' + d;
}

/** Free click-to-chat link. The sender still taps Send; nothing is automated. */
export function waLink(phone: string, text: string): string | null {
  const n = normalizeNgPhone(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
}

export const ROOM_STATUS_LABEL: Record<RoomStatus, string> = {
  clean: 'Clean',
  dirty: 'Dirty',
  occupied: 'Occupied',
  ooo: 'Out of order',
};

export function templates(hotel: string) {
  return {
    confirmation: (g: string, room: string, cin: string, cout: string) =>
      `Hello ${g}, your booking at ${hotel} is confirmed: room ${room}, ${cin} to ${cout}. Reply here if you need anything.`,
    receipt: (g: string, paid: number, bal: number) =>
      `Hello ${g}, we received ${naira(paid)} at ${hotel}. Balance: ${naira(bal)}. Thank you.`,
    link: (g: string, url: string) =>
      `Hello ${g}, here is your stay page at ${hotel}. You can message us and see your bill: ${url}`,
    payLink: (g: string, amount: number, url: string) =>
      `Hello ${g}, you can pay ${naira(amount)} to ${hotel} securely here: ${url}`,
    arrival: (g: string, cin: string) =>
      `Hello ${g}, we look forward to welcoming you on ${cin} at ${hotel}. Please bring a valid ID (NIN slip, passport or driver licence).`,
  };
}

/** Walk-in or phone booking needs these before a room can be assigned. */
export function validateGuest(g: { name: string; phone: string; idNumber: string }): string[] {
  const errs: string[] = [];
  if (g.name.trim().length < 2) errs.push('Enter the guest name.');
  if (!normalizeNgPhone(g.phone) && g.phone.replace(/\D/g, '').length < 7) errs.push('Enter a valid phone number.');
  if (g.idNumber.trim().length < 5) errs.push('Enter an ID number (NIN, passport, licence).');
  return errs;
}

/* ---------- Season rates ---------- */

/** The highest matching percentage wins, so a peak week is not cancelled by a discount that overlaps it. */
export function rulePct(date: string, rules: Rule[]): number {
  const hits = rules.filter((r) => !r.retired && r.start <= date && date <= r.end).map((r) => r.pct);
  return hits.length ? Math.max(...hits) : 0;
}
/** Price for one night, rounded to the nearest whole naira. Input and output are kobo. */
export function nightRate(base: number, date: string, rules: Rule[]): number {
  return Math.round((base * (100 + rulePct(date, rules))) / 100 / 100) * 100;
}
export function stayTotal(base: number, checkIn: string, nights: number, rules: Rule[]): number {
  let t = 0;
  for (let i = 0; i < nights; i++) t += nightRate(base, addDays(checkIn, i), rules);
  return t;
}

/* ---------- Guest register and data protection ---------- */

const csvCell = (v: unknown): string => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stops spreadsheet formula injection from a guest-typed name
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

export function registerCsv(bookings: Booking[], guests: Guest[], rooms: Room[], from: string, to: string): string {
  const head = ['Arrival', 'Departure', 'Room', 'Guest name', 'Phone', 'ID type', 'ID number', 'Number of guests', 'Status'];
  const rows = bookings
    .filter((b) => b.status !== 'cancelled' && b.checkIn <= to && b.checkOut >= from)
    .sort((a, b) => a.checkIn.localeCompare(b.checkIn))
    .map((b) => {
      const g = guests.find((x) => x.id === b.guestId);
      const r = rooms.find((x) => x.id === b.roomId);
      return [b.checkIn, b.checkOut, r?.number ?? '', g?.name ?? '', g?.phone ?? '', g?.idType ?? '', g?.idNumber ?? '', b.guests, b.status];
    });
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

/** Guests whose every stay ended more than `months` ago. Money records stay; personal details are removed. */
export function guestsDueForRemoval(guests: Guest[], bookings: Booking[], day: string, months: number): Guest[] {
  const [y, m, d] = day.split('-').map(Number);
  const cutoff = today(new Date(y, m - 1 - months, d));
  return guests.filter((g) => {
    if (g.anonymisedAt) return false;
    const stays = bookings.filter((b) => b.guestId === g.id);
    return stays.length > 0 && stays.every((b) => (b.status === 'out' || b.status === 'cancelled') && b.checkOut < cutoff);
  });
}
export const anonymised = (g: Guest): Guest => ({ ...g, name: '[removed]', phone: '', idType: 'Other', idNumber: '', anonymisedAt: Date.now() });

export function randomToken(): string {
  const a = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && 'getRandomValues' in crypto) crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return [...a].map((x) => x.toString(16).padStart(2, '0')).join('');
}


/* ---------- Calendar blocks ---------- */

/** Turns imported blocks into booking-shaped records so the same availability and double-booking checks cover them. */
export function blocksAsBookings(blocks: Block[]): Booking[] {
  return blocks
    .filter((b) => b.kind === 'block' && !b.retired)
    .map((b) => ({ id: b.id, roomId: b.roomId, guestId: '', checkIn: b.start, checkOut: b.end, rate: 0, guests: 0, status: 'reserved' as const, source: 'web' as const, updatedAt: b.updatedAt }));
}

/* ---------- VAT and service charge ---------- */

export const DEFAULT_TAX: Omit<TaxConfig, 'updatedAt'> = { id: 'tax', mode: 'off', vatPct: 7.5, servicePct: 0, tin: '' };

export interface TaxBreakdown { base: number; service: number; vat: number; total: number }

/**
 * `amount` is the sum of room and extra charges in kobo.
 * exclusive: prices are before tax, so service charge and VAT are added on top (VAT is charged on room plus service charge).
 * inclusive: prices already contain them, so they are shown but the total does not change.
 * Whether service charge is itself subject to VAT is a tax question: confirm with the hotel's accountant and change vatPct/servicePct to suit.
 */
export function taxBreakdown(amount: number, cfg: Pick<TaxConfig, 'mode' | 'vatPct' | 'servicePct'>): TaxBreakdown {
  if (cfg.mode === 'off') return { base: amount, service: 0, vat: 0, total: amount };
  const s = Math.max(0, cfg.servicePct) / 100;
  const v = Math.max(0, cfg.vatPct) / 100;
  if (cfg.mode === 'exclusive') {
    const service = Math.round(amount * s);
    const vat = Math.round((amount + service) * v);
    return { base: amount, service, vat, total: amount + service + vat };
  }
  const base = Math.round(amount / ((1 + s) * (1 + v)));
  const service = Math.round(base * s);
  return { base, service, vat: amount - base - service, total: amount };
}

/** Charges that count towards tax: everything except tax lines already posted to the folio. */
export const isTaxEntry = (e: Pick<Entry, 'id'>) => e.id.startsWith('tax-');
export const taxableTotal = (entries: Entry[]) => entries.filter((e) => e.kind === 'charge' && !isTaxEntry(e)).reduce((s, e) => s + e.amount, 0);

/* ---------- Approved WhatsApp templates ---------- */

/** Variables for the official WhatsApp API. Names must match the {{variables}} of the templates approved in Meta Business Manager. */
export function waTemplateParams(kind: string, v: { guest: string; hotel: string; room: string; checkIn: string; checkOut: string; paid: number; balance: number; link: string }): Record<string, string> {
  const first = v.guest.split(' ')[0];
  switch (kind) {
    case 'confirmation': return { guest: first, hotel: v.hotel, room: v.room, checkin: v.checkIn, checkout: v.checkOut };
    case 'receipt': return { guest: first, hotel: v.hotel, paid: naira(v.paid), balance: naira(v.balance) };
    case 'arrival': return { guest: first, hotel: v.hotel, checkin: v.checkIn };
    case 'link': return { guest: first, hotel: v.hotel, link: v.link };
    case 'paylink': return { guest: first, hotel: v.hotel, amount: naira(v.balance), link: v.link };
    default: return {};
  }
}

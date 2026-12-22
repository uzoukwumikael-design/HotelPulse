// Pure tests for sync record validation (server/validate.mjs).
import { describe, expect, it } from 'vitest';
import { MAX_MONEY_KOBO, validDate, validateRecord } from './validate.mjs';

const exists = (tbl, id) => (
  (tbl === 'rooms' && id === 'r1')
  || (tbl === 'guests' && id === 'g1')
  || (tbl === 'bookings' && id === 'bk1')
);

const room = { id: 'r1', number: '101', type: 'Std', rate: 2_500_000, status: 'clean', updatedAt: 1 };
const rule = { id: 'season-1', name: 'Christmas', start: '2026-12-20', end: '2026-12-31', pct: 30, updatedAt: 1 };
const guest = { id: 'g1', name: 'Ada Obi', phone: '08031234567', idType: 'NIN', idNumber: '12345678901', updatedAt: 1 };
const booking = { id: 'bk1', roomId: 'r1', guestId: 'g1', checkIn: '2026-12-20', checkOut: '2026-12-22', rate: 2_500_000, guests: 2, status: 'reserved', source: 'phone', updatedAt: 1 };
const charge = { id: 'e1', bookingId: 'bk1', kind: 'charge', label: 'Room 101', amount: 5_000_000, by: 'Chioma', day: '2026-12-20', updatedAt: 1 };
const payment = { id: 'e2', bookingId: 'bk1', kind: 'payment', label: 'Deposit', method: 'transfer', amount: 1_000_000, ref: 'TRF-1', by: 'Chioma', day: '2026-12-20', updatedAt: 1 };
const shift = { id: 'shift-2026-12-20', day: '2026-12-20', openingFloat: 20_000, counted: 120_000, updatedAt: 1 };
const message = { id: 'm1', bookingId: 'bk1', channel: 'wa-api', direction: 'out', kind: 'receipt', params: { guest: 'Ada', amount: '₦25,000' }, author: 'Chioma', to: '2348031234567', body: 'receipt', status: 'queued', updatedAt: 1 };
const staffMessage = { id: 'm2', bookingId: 'staff', channel: 'staff', direction: 'out', author: 'Chioma', to: '', body: 'Room 101 is ready', status: 'sent', updatedAt: 1 };
const tax = { id: 'tax', mode: 'inclusive', vatPct: 7.5, servicePct: 5, tin: 'TIN-1', updatedAt: 1 };

describe('validDate', () => {
  it('accepts real calendar dates in YYYY-MM-DD form only', () => {
    expect(validDate('2026-02-28')).toBe(true);
    expect(validDate('2028-02-29')).toBe(true);
    expect(validDate('2026-02-29')).toBe(false);
    expect(validDate('2026-02-30')).toBe(false);
    expect(validDate('2026-13-01')).toBe(false);
    expect(validDate('2026-2-01')).toBe(false);
    expect(validDate('2026-12-01T00:00:00Z')).toBe(false);
    expect(validDate(20261201)).toBe(false);
  });
});

describe('validateRecord accepts well-formed records', () => {
  it('rooms, rules, guests, bookings', () => {
    expect(validateRecord('rooms', room)).toEqual(room);
    expect(validateRecord('rules', rule)).toEqual(rule);
    expect(validateRecord('guests', { ...guest, consentAt: 1000, anonymisedAt: 2000 })).toEqual({ ...guest, consentAt: 1000, anonymisedAt: 2000 });
    expect(validateRecord('bookings', { ...booking, guestToken: 'abcdef0123456789', rateOverride: true }, { exists }))
      .toEqual({ ...booking, guestToken: 'abcdef0123456789', rateOverride: true });
  });

  it('entries, shifts, messages, tax config', () => {
    expect(validateRecord('entries', charge, { exists })).toEqual(charge);
    expect(validateRecord('entries', payment, { exists })).toEqual(payment);
    expect(validateRecord('shifts', shift)).toEqual(shift);
    expect(validateRecord('shifts', { ...shift, counted: undefined })).toEqual({ id: shift.id, updatedAt: 1, day: shift.day, openingFloat: shift.openingFloat });
    expect(validateRecord('messages', message, { exists })).toEqual(message);
    expect(validateRecord('messages', staffMessage, { exists })).toEqual(staffMessage);
    expect(validateRecord('messages', { ...message, channel: 'sms', kind: undefined, params: undefined }, { exists }).channel).toBe('sms');
    expect(validateRecord('config', tax)).toEqual(tax);
  });

  it('drops unknown fields instead of storing them', () => {
    expect(validateRecord('rooms', { ...room, junk: 'x', role: 'owner' })).not.toHaveProperty('junk');
    expect(validateRecord('guests', { ...guest, admin: true })).not.toHaveProperty('admin');
    expect(validateRecord('entries', { ...charge, extra: 1 }, { exists })).not.toHaveProperty('extra');
    expect(validateRecord('messages', { ...message, injected: 'x' }, { exists })).not.toHaveProperty('injected');
  });
});

describe('validateRecord rejects malformed records', () => {
  it('rejects bad ids and timestamps for every table', () => {
    for (const [tbl, rec] of Object.entries({ rooms: room, rules: rule, guests: guest, bookings: booking, entries: charge, shifts: shift, messages: message, config: tax })) {
      expect(validateRecord(tbl, null)).toBeNull();
      expect(validateRecord(tbl, [])).toBeNull();
      expect(validateRecord(tbl, { ...rec, id: '../etc/passwd' })).toBeNull();
      expect(validateRecord(tbl, { ...rec, id: '' })).toBeNull();
      expect(validateRecord(tbl, { ...rec, id: 'a'.repeat(121) })).toBeNull();
      expect(validateRecord(tbl, { ...rec, updatedAt: -1 })).toBeNull();
      expect(validateRecord(tbl, { ...rec, updatedAt: 1.5 })).toBeNull();
      expect(validateRecord(tbl, { ...rec, updatedAt: Number.MAX_SAFE_INTEGER + 1 })).toBeNull();
      expect(validateRecord(tbl, { ...rec, updatedAt: '10' })).toBeNull();
      expect(validateRecord('unknown', rec)).toBeNull();
    }
  });

  it('enforces room invariants', () => {
    expect(validateRecord('rooms', { ...room, number: '  ' })).toBeNull();
    expect(validateRecord('rooms', { ...room, rate: -1 })).toBeNull();
    expect(validateRecord('rooms', { ...room, rate: 1.5 })).toBeNull();
    expect(validateRecord('rooms', { ...room, rate: MAX_MONEY_KOBO + 1 })).toBeNull();
    expect(validateRecord('rooms', { ...room, status: 'lost' })).toBeNull();
    expect(validateRecord('rooms', { ...room, retired: 'yes' })).toBeNull();
  });

  it('enforces rule date range and percentage bounds', () => {
    expect(validateRecord('rules', { ...rule, end: '2026-12-19' })).toBeNull();
    expect(validateRecord('rules', { ...rule, start: '2026-02-30' })).toBeNull();
    expect(validateRecord('rules', { ...rule, pct: -91 })).toBeNull();
    expect(validateRecord('rules', { ...rule, pct: 301 })).toBeNull();
    expect(validateRecord('rules', { ...rule, pct: NaN })).toBeNull();
    expect(validateRecord('rules', { ...rule, pct: -90 })).not.toBeNull();
    expect(validateRecord('rules', { ...rule, pct: 300 })).not.toBeNull();
  });

  it('enforces guest fields', () => {
    expect(validateRecord('guests', { ...guest, name: '' })).toBeNull();
    expect(validateRecord('guests', { ...guest, idType: 'Bribe' })).toBeNull();
    expect(validateRecord('guests', { ...guest, phone: 8031234567 })).toBeNull();
    expect(validateRecord('guests', { ...guest, consentAt: -5 })).toBeNull();
  });

  it('enforces booking dates, counts and references', () => {
    expect(validateRecord('bookings', { ...booking, checkOut: booking.checkIn }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, checkIn: '2026-02-29' }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, guests: 0 }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, guests: 1.5 }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, status: 'vip' }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, source: 'telepathy' }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, rate: -1 }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, guestToken: 'short' }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, roomId: 'missing' }, { exists })).toBeNull();
    expect(validateRecord('bookings', { ...booking, guestId: 'missing' }, { exists })).toBeNull();
  });

  it('enforces ledger money and payment rules', () => {
    expect(validateRecord('entries', { ...charge, amount: 0 }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, amount: -100 }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, amount: 10.5 }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, amount: MAX_MONEY_KOBO + 1 }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, kind: 'refund' }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, method: 'cash' }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...payment, method: 'barter' }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...payment, method: undefined }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, bookingId: 'missing' }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, day: '2026-02-30' }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, label: '   ' }, { exists })).toBeNull();
    expect(validateRecord('entries', { ...charge, by: '' }, { exists })).toBeNull();
  });

  it('enforces shift day, id and non-negative integer cash', () => {
    expect(validateRecord('shifts', { ...shift, id: 'shift-2026-12-21' })).toBeNull();
    expect(validateRecord('shifts', { ...shift, openingFloat: -1 })).toBeNull();
    expect(validateRecord('shifts', { ...shift, openingFloat: 1.5 })).toBeNull();
    expect(validateRecord('shifts', { ...shift, counted: -1 })).toBeNull();
    expect(validateRecord('shifts', { ...shift, day: '2026-13-01' })).toBeNull();
  });

  it('enforces message channels, recipients and params', () => {
    expect(validateRecord('messages', { ...message, channel: 'pigeon' }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, to: '12345' }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, to: 'not-a-phone' }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, status: 'queued-ish' }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, direction: 'sideways' }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, bookingId: 'missing' }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...staffMessage, bookingId: 'bk1' }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, params: { a: 1 } }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, params: [] }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, body: '' }, { exists })).toBeNull();
    expect(validateRecord('messages', { ...message, author: 'x'.repeat(101) }, { exists })).toBeNull();
  });

  it('accepts only the tax config document, never client-authored calendar blocks', () => {
    expect(validateRecord('config', { ...tax, id: 'block-1' })).toBeNull();
    expect(validateRecord('config', { ...tax, mode: 'magic' })).toBeNull();
    expect(validateRecord('config', { ...tax, vatPct: -1 })).toBeNull();
    expect(validateRecord('config', { ...tax, vatPct: 101 })).toBeNull();
    expect(validateRecord('config', { ...tax, servicePct: 10.5 })).not.toBeNull();
    expect(validateRecord('config', { ...tax, tin: 12345 })).toBeNull();
  });
});

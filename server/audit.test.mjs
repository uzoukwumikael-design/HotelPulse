import { describe, expect, it } from 'vitest';
import { describeOp, nairaText } from './audit.mjs';
import { buildSummary, incidentDeadlines, pushText, smsText, summaryDue } from './summary.mjs';

const ctx = { roomOf: () => '101', roomOfRoom: (id) => (id === 'r2' ? '102' : '101') };
const user = { name: 'Emeka', role: 'frontdesk' };
const pay = { id: 'e1', bookingId: 'b', kind: 'payment', method: 'cash', amount: 2500000, label: 'Payment', day: 'd', by: 'x', updatedAt: 1 };

describe('activity log wording', () => {
  it('records new payments and charges', () => {
    expect(describeOp({ user, tbl: 'entries', rec: pay }, ctx).text).toBe('Emeka recorded cash payment ₦25,000 for room 101.');
    expect(describeOp({ user, tbl: 'entries', rec: { ...pay, kind: 'charge', label: 'Bar' } }, ctx).text).toContain('charged ₦25,000 (Bar)');
  });
  it('flags a changed payment with both amounts, and ignores no-op saves', () => {
    const r = describeOp({ user: { name: 'Chioma', role: 'owner' }, tbl: 'entries', rec: { ...pay, amount: 100000 }, old: pay }, ctx);
    expect(r.action).toBe('edit');
    expect(r.text).toContain('from ₦25,000');
    expect(r.text).toContain('to ₦1,000');
    expect(describeOp({ user, tbl: 'entries', rec: { ...pay, updatedAt: 5 }, old: pay }, ctx)).toBeNull();
  });
  it('records stay changes and cancellations but not routine cleaning', () => {
    const b = { id: 'b', roomId: 'r1', checkIn: 'a', checkOut: 'b', rate: 1, status: 'reserved' };
    expect(describeOp({ user, tbl: 'bookings', rec: { ...b, status: 'in' }, old: b }, ctx).text).toContain('checked in');
    expect(describeOp({ user, tbl: 'bookings', rec: { ...b, status: 'cancelled' }, old: b }, ctx).action).toBe('cancel');
    const room = { id: 'r1', number: '101', type: 'S', rate: 1, status: 'dirty' };
    expect(describeOp({ user, tbl: 'rooms', rec: { ...room, status: 'clean' }, old: room }, ctx)).toBeNull();
    expect(describeOp({ user, tbl: 'rooms', rec: { ...room, rate: 200 }, old: room }, ctx).action).toBe('price');
  });
  it('records blocked attempts on sensitive tables only', () => {
    expect(describeOp({ user, tbl: 'rooms', rec: {}, denied: true }, ctx).action).toBe('blocked');
    expect(describeOp({ user, tbl: 'messages', rec: {}, denied: true }, ctx)).toBeNull();
  });
  it('formats naira', () => expect(nairaText(123450)).toBe('₦1,234.5'));
});

describe('daily summary', () => {
  const rooms = [{ id: 'r1', status: 'occupied' }, { id: 'r2', status: 'clean' }, { id: 'r3', status: 'ooo' }, { id: 'r4', status: 'clean', retired: true }];
  const bookings = [
    { id: 'b1', roomId: 'r1', status: 'in', checkIn: '2026-11-27', checkOut: '2026-11-29' },
    { id: 'b2', roomId: 'r2', status: 'reserved', checkIn: '2026-11-28', checkOut: '2026-11-30' },
    { id: 'b3', roomId: 'r2', status: 'reserved', checkIn: '2026-11-29', checkOut: '2026-12-01' },
  ];
  const e = (id, bookingId, kind, amount, day, method) => ({ id, bookingId, kind, amount, day, method });
  const entries = [e('1', 'b1', 'charge', 5000000, '2026-11-27'), e('2', 'b1', 'payment', 2000000, '2026-11-28', 'cash'), e('3', 'b1', 'payment', 500000, '2026-11-28', 'transfer'), e('4', 'b1', 'charge', 100000, '2026-11-28')];
  const s = buildSummary({ day: '2026-11-28', rooms, bookings, entries, shifts: [{ day: '2026-11-28', openingFloat: 1000000, counted: 2900000 }] });
  it('counts rooms, arrivals, money and debts', () => {
    expect(s).toMatchObject({ occupied: 1, usable: 2, occupancyPct: 50, arrivals: 1, collected: 2500000, charged: 100000, owingCount: 1, owingTotal: 2600000 });
    expect(s.byMethod).toEqual({ cash: 2000000, transfer: 500000 });
  });
  it('finds double bookings and cash differences', () => {
    expect(s.clashes).toBe(1);
    expect(s.cash).toEqual({ expected: 3000000, counted: 2900000, diff: -100000 });
  });
  it('writes a short SMS without the ₦ sign', () => {
    const t = smsText('Imo Grand', s);
    expect(t).not.toContain('₦');
    expect(t).toContain('CASH SHORT N1,000');
    expect(t.length).toBeLessThan(160);
    expect(pushText(s)).toContain('₦25,000 collected');
  });
  it('sends once a day after the set time', () => {
    expect(summaryDue({ nowHHMM: '20:59', sendAt: '21:00', lastSentDay: '2026-11-27', day: '2026-11-28' })).toBe(false);
    expect(summaryDue({ nowHHMM: '21:00', sendAt: '21:00', lastSentDay: '2026-11-27', day: '2026-11-28' })).toBe(true);
    expect(summaryDue({ nowHHMM: '23:30', sendAt: '21:00', lastSentDay: '2026-11-28', day: '2026-11-28' })).toBe(false);
  });
});

describe('data incident clock', () => {
  const t0 = Date.parse('2026-11-28T10:00:00Z');
  const H = 3600000;
  it('gives 72 hours from when the hotel found out', () => {
    const d = incidentDeadlines({ detectedAt: t0, risk: 'likely' }, t0 + 10 * H);
    expect(d.commissionBy).toBe(t0 + 72 * H);
    expect(d.commissionStatus).toBe('open');
    expect(d.hoursLeft).toBe(62);
    expect(incidentDeadlines({ detectedAt: t0, risk: 'likely' }, t0 + 60 * H).commissionStatus).toBe('URGENT');
    expect(incidentDeadlines({ detectedAt: t0, risk: 'likely' }, t0 + 80 * H).commissionStatus).toBe('OVERDUE');
  });
  it('treats unknown risk as needing notice, low risk as not, and high risk as telling guests too', () => {
    expect(incidentDeadlines({ detectedAt: t0, risk: 'unknown' }, t0).needsCommission).toBe(true);
    expect(incidentDeadlines({ detectedAt: t0, risk: 'low' }, t0).needsCommission).toBe(false);
    expect(incidentDeadlines({ detectedAt: t0, risk: 'high' }, t0).needsGuests).toBe(true);
    expect(incidentDeadlines({ detectedAt: t0, risk: 'high', commissionNotifiedAt: t0 + H }, t0 + 99 * H).commissionStatus).toBe('done');
  });
});

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TAX,
  blocksAsBookings,
  taxBreakdown,
  taxableTotal,
  isTaxEntry,
  waTemplateParams,
  addDays,
  balance,
  discrepancy,
  expectedCash,
  findConflicts,
  isRoomFree,
  naira,
  nightsBetween,
  normalizeNgPhone,
  overlaps,
  toKobo,
  waLink,
  nightRate,
  stayTotal,
  registerCsv,
  guestsDueForRemoval,
  randomToken,
  type Booking,
  type Guest,
  type Room,
  type Rule,
  type Entry,
} from './domain';

const b = (id: string, roomId: string, checkIn: string, checkOut: string, status: Booking['status'] = 'reserved'): Booking => ({
  id, roomId, guestId: 'g', checkIn, checkOut, rate: 1, guests: 1, status, source: 'walkin', updatedAt: 1,
});
const e = (kind: Entry['kind'], amount: number, method?: Entry['method'], day = '2026-12-01'): Entry => ({
  id: Math.random().toString(), bookingId: 'x', kind, label: '', amount, method, by: 't', day, updatedAt: 1,
});

describe('dates', () => {
  it('counts nights and adds days across month ends', () => {
    expect(nightsBetween('2026-12-24', '2026-12-27')).toBe(3);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('treats same-day turnover as no overlap', () => {
    expect(overlaps('2026-12-01', '2026-12-05', '2026-12-05', '2026-12-08')).toBe(false);
    expect(overlaps('2026-12-01', '2026-12-05', '2026-12-04', '2026-12-08')).toBe(true);
  });
});

describe('availability', () => {
  const list = [b('1', 'r1', '2026-12-01', '2026-12-05'), b('2', 'r1', '2026-12-10', '2026-12-12', 'cancelled')];
  it('blocks overlapping stays but ignores cancelled ones', () => {
    expect(isRoomFree(list, 'r1', '2026-12-03', '2026-12-06')).toBe(false);
    expect(isRoomFree(list, 'r1', '2026-12-10', '2026-12-11')).toBe(true);
    expect(isRoomFree(list, 'r2', '2026-12-03', '2026-12-06')).toBe(true);
  });
  it('can ignore the booking being edited', () => {
    expect(isRoomFree(list, 'r1', '2026-12-02', '2026-12-04', '1')).toBe(true);
  });
  it('detects double bookings made on two offline devices', () => {
    const dup = [b('a', 'r1', '2026-12-24', '2026-12-28'), b('b', 'r1', '2026-12-26', '2026-12-30'), b('c', 'r2', '2026-12-26', '2026-12-30')];
    const c = findConflicts(dup);
    expect(c).toHaveLength(1);
    expect(c[0].map((x) => x.id).sort()).toEqual(['a', 'b']);
  });
});

describe('money', () => {
  it('computes a folio balance in kobo', () => {
    expect(balance([e('charge', 5_000_000), e('charge', 250_000), e('payment', 3_000_000, 'cash')])).toBe(2_250_000);
  });
  it('reconciles the cash drawer and flags a shortage', () => {
    const entries = [e('payment', 1_000_000, 'cash'), e('payment', 4_000_000, 'transfer'), e('payment', 500_000, 'cash', '2026-11-30')];
    const exp = expectedCash(entries, '2026-12-01', 2_000_000);
    expect(exp).toBe(3_000_000);
    expect(discrepancy(exp, 2_950_000)).toBe(-50_000);
  });
  it('formats and parses naira', () => {
    expect(naira(1_250_000)).toBe('₦12,500');
    expect(naira(150)).toBe('₦1.50');
    expect(toKobo('₦25,000')).toBe(2_500_000);
    expect(toKobo('abc')).toBeNaN();
  });
});

describe('phones and WhatsApp links', () => {
  it('normalises common Nigerian formats', () => {
    for (const p of ['08031234567', '+234 803 123 4567', '2348031234567', '803-123-4567']) {
      expect(normalizeNgPhone(p)).toBe('2348031234567');
    }
    expect(normalizeNgPhone('12345')).toBeNull();
    expect(normalizeNgPhone('0203123456')).toBeNull();
  });
  it('builds an encoded wa.me link', () => {
    expect(waLink('08031234567', 'Hi & welcome')).toBe('https://wa.me/2348031234567?text=Hi%20%26%20welcome');
    expect(waLink('bad', 'x')).toBeNull();
  });
});

describe('season rates', () => {
  const rules: Rule[] = [
    { id: '1', name: 'Christmas', start: '2026-12-20', end: '2027-01-02', pct: 40, updatedAt: 1 },
    { id: '2', name: 'Midweek deal', start: '2026-12-01', end: '2026-12-31', pct: -10, updatedAt: 1 },
    { id: '3', name: 'Old', start: '2026-12-24', end: '2026-12-26', pct: 100, retired: true, updatedAt: 1 },
  ];
  it('applies the highest matching rule and ignores retired ones', () => {
    expect(nightRate(2500000, '2026-11-30', rules)).toBe(2500000);
    expect(nightRate(2500000, '2026-12-10', rules)).toBe(2250000);
    expect(nightRate(2500000, '2026-12-25', rules)).toBe(3500000);
  });
  it('totals a stay night by night across a season boundary', () => {
    // 19 Dec -10%, 20 Dec +40%
    expect(stayTotal(2500000, '2026-12-19', 2, rules)).toBe(2250000 + 3500000);
  });
});

describe('register export and data removal', () => {
  const rooms = [{ id: 'r1', number: '101' } as Room];
  const g = (id: string, name: string): Guest => ({ id, name, phone: '0803', idType: 'NIN', idNumber: '123456', updatedAt: 1 });
  it('exports csv, quoting commas and neutralising formulas', () => {
    const csv = registerCsv([b('1', 'r1', '2026-12-01', '2026-12-03', 'in')].map((x) => ({ ...x, guestId: 'g1' })), [g('g1', '=HYPERLINK("x"), Ada')], rooms, '2026-12-01', '2026-12-31');
    const [head, row] = csv.split('\r\n');
    expect(head.startsWith('Arrival,Departure,Room')).toBe(true);
    expect(row).toContain('"\'=HYPERLINK(""x""), Ada"');
    expect(row.startsWith('2026-12-01,2026-12-03,101,')).toBe(true);
  });
  it('removes only guests whose stays all ended before the retention cutoff', () => {
    const bookings = [
      { ...b('1', 'r1', '2024-01-01', '2024-01-03', 'out'), guestId: 'old' },
      { ...b('2', 'r1', '2024-01-01', '2024-01-03', 'out'), guestId: 'returning' },
      { ...b('3', 'r1', '2026-11-20', '2026-11-22', 'in'), guestId: 'returning' },
      { ...b('4', 'r1', '2026-11-01', '2026-11-03', 'out'), guestId: 'recent' },
    ];
    const due = guestsDueForRemoval([g('old', 'A'), g('returning', 'B'), g('recent', 'C')], bookings, '2026-11-27', 24);
    expect(due.map((x) => x.id)).toEqual(['old']);
  });
  it('makes 32-char hex tokens', () => {
    expect(randomToken()).toMatch(/^[a-f0-9]{32}$/);
    expect(randomToken()).not.toBe(randomToken());
  });
});


describe('tax', () => {
  it('adds service charge then VAT on top when prices exclude tax', () => {
    // ₦100,000 + 5% service = 105,000; VAT 7.5% of that = 7,875
    expect(taxBreakdown(10_000_000, { mode: 'exclusive', vatPct: 7.5, servicePct: 5 })).toEqual({ base: 10_000_000, service: 500_000, vat: 787_500, total: 11_287_500 });
  });
  it('splits an inclusive price without changing the total', () => {
    const b = taxBreakdown(10_750_000, { mode: 'inclusive', vatPct: 7.5, servicePct: 0 });
    expect(b).toEqual({ base: 10_000_000, service: 0, vat: 750_000, total: 10_750_000 });
    const c = taxBreakdown(12_345_678, { mode: 'inclusive', vatPct: 7.5, servicePct: 10 });
    expect(c.base + c.service + c.vat).toBe(12_345_678);
  });
  it('does nothing when off, and ignores negative rates', () => {
    expect(taxBreakdown(500, { mode: 'off', vatPct: 7.5, servicePct: 5 }).total).toBe(500);
    expect(taxBreakdown(1000, { mode: 'exclusive', vatPct: -5, servicePct: -5 }).total).toBe(1000);
  });
  it('leaves tax lines out of the taxable total', () => {
    const e = (id: string, kind: 'charge' | 'payment', amount: number) => ({ id, bookingId: 'b', kind, label: '', amount, by: '', day: '', updatedAt: 0 });
    const list = [e('a', 'charge', 1000), e('tax-b-vat', 'charge', 75), e('p', 'payment', 500)];
    expect(taxableTotal(list)).toBe(1000);
    expect(isTaxEntry(list[1])).toBe(true);
    expect(DEFAULT_TAX.mode).toBe('off');
  });
});

describe('imported blocks', () => {
  const blk = { id: 'block-f-1', kind: 'block' as const, roomId: 'r1', start: '2026-12-20', end: '2026-12-22', source: 'Booking.com', summary: 'x', updatedAt: 1 };
  it('make a room unavailable until the block is retired', () => {
    expect(isRoomFree(blocksAsBookings([blk]), 'r1', '2026-12-21', '2026-12-23')).toBe(false);
    expect(isRoomFree(blocksAsBookings([blk]), 'r1', '2026-12-22', '2026-12-23')).toBe(true);
    expect(isRoomFree(blocksAsBookings([{ ...blk, retired: true }]), 'r1', '2026-12-21', '2026-12-23')).toBe(true);
  });
});

describe('WhatsApp template variables', () => {
  it('uses first name and formatted naira', () => {
    const v = { guest: 'Ada Obi', hotel: 'Hotel X', room: '101', checkIn: '2026-12-01', checkOut: '2026-12-03', paid: 2_500_000, balance: 100_000, link: 'https://h/g/1' };
    expect(waTemplateParams('receipt', v)).toEqual({ guest: 'Ada', hotel: 'Hotel X', paid: naira(2_500_000), balance: naira(100_000) });
    expect(waTemplateParams('nope', v)).toEqual({});
  });
});

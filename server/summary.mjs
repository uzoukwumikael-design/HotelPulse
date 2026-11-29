// Daily summary for the owner: occupancy, money in, who still owes, cash count, double bookings.
import { nairaText } from './audit.mjs';

const sum = (a) => a.reduce((s, x) => s + x, 0);
const overlaps = (aIn, aOut, bIn, bOut) => aIn < bOut && bIn < aOut;

export function buildSummary({ day, rooms, bookings, entries, shifts }) {
  const usable = rooms.filter((r) => !r.retired && r.status !== 'ooo');
  const inHouse = bookings.filter((b) => b.status === 'in');
  const today = entries.filter((e) => e.day === day);
  const pays = today.filter((e) => e.kind === 'payment');
  const byMethod = {};
  for (const p of pays) byMethod[p.method ?? 'other'] = (byMethod[p.method ?? 'other'] ?? 0) + p.amount;
  const balOf = (id) => sum(entries.filter((e) => e.bookingId === id).map((e) => (e.kind === 'charge' ? e.amount : -e.amount)));
  const owing = inHouse.map((b) => ({ roomId: b.roomId, bal: balOf(b.id) })).filter((x) => x.bal > 0);
  const active = bookings.filter((b) => b.status === 'reserved' || b.status === 'in');
  let clashes = 0;
  for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) {
    if (active[i].roomId === active[j].roomId && overlaps(active[i].checkIn, active[i].checkOut, active[j].checkIn, active[j].checkOut)) clashes++;
  }
  const shift = shifts.find((s) => s.day === day);
  let cash = null;
  if (shift) {
    const expected = shift.openingFloat + (byMethod.cash ?? 0);
    cash = { expected, counted: shift.counted ?? null, diff: shift.counted == null ? null : shift.counted - expected };
  }
  return {
    day,
    occupied: inHouse.length,
    usable: usable.length,
    occupancyPct: usable.length ? Math.round((inHouse.length / usable.length) * 100) : 0,
    arrivals: bookings.filter((b) => b.status === 'reserved' && b.checkIn === day).length,
    departures: inHouse.filter((b) => b.checkOut <= day).length,
    collected: sum(pays.map((p) => p.amount)),
    byMethod,
    charged: sum(today.filter((e) => e.kind === 'charge').map((e) => e.amount)),
    owingCount: owing.length,
    owingTotal: sum(owing.map((x) => x.bal)),
    clashes,
    cash,
  };
}

/** SMS text avoids the ₦ sign: it forces the Unicode alphabet, which cuts each SMS from 160 to 70 characters and costs more. */
export function smsText(hotel, s) {
  const n = (k) => 'N' + Math.round(k / 100).toLocaleString('en-NG');
  const parts = [`${hotel} ${s.day}: ${s.occupied}/${s.usable} rooms (${s.occupancyPct}%)`, `in ${n(s.collected)}`];
  if (s.owingCount) parts.push(`owed ${n(s.owingTotal)} by ${s.owingCount}`);
  if (s.cash?.diff != null && s.cash.diff !== 0) parts.push(`CASH ${s.cash.diff > 0 ? 'over' : 'SHORT'} ${n(Math.abs(s.cash.diff))}`);
  if (s.clashes) parts.push(`${s.clashes} DOUBLE BOOKING`);
  return parts.join(', ') + '.';
}

export function pushText(s) {
  const bits = [`${s.occupied}/${s.usable} rooms · ${nairaText(s.collected)} collected`];
  if (s.owingCount) bits.push(`${nairaText(s.owingTotal)} owed`);
  if (s.cash?.diff) bits.push(`cash ${s.cash.diff > 0 ? 'over' : 'short'} ${nairaText(Math.abs(s.cash.diff))}`);
  if (s.clashes) bits.push(`${s.clashes} double booking(s)`);
  return bits.join(' · ');
}

/** True once today's send time has passed and nothing has gone out yet today. */
export function summaryDue({ nowHHMM, sendAt, lastSentDay, day }) {
  return lastSentDay !== day && nowHHMM >= sendAt;
}

/**
 * Data-breach clock. The hotel is the "controller" for its guests' data. Under NDPA 2023 s.40 (as summarised by law-firm articles; confirm with a lawyer):
 * tell the Commission within 72 hours of becoming aware if the breach is likely to risk people's rights, tell affected people immediately if the risk is high,
 * and keep a record of every breach.
 */
export function incidentDeadlines(inc, now = Date.now()) {
  const commissionBy = inc.detectedAt + 72 * 3600 * 1000;
  const needsCommission = inc.risk === 'likely' || inc.risk === 'high' || inc.risk === 'unknown';
  const hoursLeft = Math.round(((commissionBy - now) / 3600000) * 10) / 10;
  return {
    commissionBy,
    needsCommission,
    needsGuests: inc.risk === 'high',
    commissionStatus: !needsCommission ? 'not required if risk is low (record why)' : inc.commissionNotifiedAt ? 'done' : hoursLeft < 0 ? 'OVERDUE' : hoursLeft <= 24 ? 'URGENT' : 'open',
    hoursLeft,
  };
}

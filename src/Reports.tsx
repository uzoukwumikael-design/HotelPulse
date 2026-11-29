import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getMeta, save } from './db';
import { AdminSections } from './Admin';
import {
  balance, blocksAsBookings, discrepancy, expectedCash, findConflicts, naira, occupancyPct, paymentsByMethod, today, toKobo,
} from './domain';
import { Field, SyncPill, ago, useBlocks, useSettings, useSync } from './ui';

export function CashTab() {
  const day = today();
  const entries = useLiveQuery(() => db.entries.where('day').equals(day).toArray(), [day]) ?? [];
  const shift = useLiveQuery(() => db.shifts.get(`shift-${day}`), [day]);
  const { hotel, staff } = useSettings();
  const [opening, setOpening] = useState('');
  const [counted, setCounted] = useState('');
  const by = paymentsByMethod(entries, day);
  const float = shift?.openingFloat ?? 0;
  const expected = expectedCash(entries, day, float);
  const diff = shift?.counted !== undefined ? discrepancy(expected, shift.counted) : null;

  const saveShift = (patch: { openingFloat?: number; counted?: number }) =>
    save('shifts', { id: `shift-${day}`, day, openingFloat: float, ...shift, ...patch, updatedAt: 0 });

  const report = () =>
    [
      `${hotel} cash report ${day} (${staff})`,
      `Opening float: ${naira(float)}`,
      `Cash taken: ${naira(by.cash)}`,
      `Transfers: ${naira(by.transfer)}`,
      `Card/POS: ${naira(by.card)}`,
      `Online: ${naira(by.online)}`,
      `Expected in drawer: ${naira(expected)}`,
      shift?.counted !== undefined ? `Counted: ${naira(shift.counted)} (${diff === 0 ? 'balanced' : diff! < 0 ? 'SHORT ' + naira(-diff!) : 'OVER ' + naira(diff!)})` : 'Not counted yet',
    ].join('\n');

  return (
    <section className="stack">
      <h2>Cash for {day}</h2>
      <div className="stats">
        <div className="stat"><span>Cash</span><b>{naira(by.cash)}</b></div>
        <div className="stat"><span>Transfers</span><b>{naira(by.transfer)}</b></div>
        <div className="stat"><span>Card / POS</span><b>{naira(by.card)}</b></div>
        <div className="stat"><span>Online (Paystack)</span><b>{naira(by.online)}</b></div>
      </div>
      <div className="card stack">
        <Field label="Opening float in drawer (₦)" hint={`Currently ${naira(float)}`}>
          <input inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} />
        </Field>
        <button className="btn" onClick={() => { const k = toKobo(opening); if (Number.isFinite(k)) { void saveShift({ openingFloat: k }); setOpening(''); } }}>Set float</button>
        <p>Expected cash in drawer: <strong>{naira(expected)}</strong></p>
        <Field label="Counted cash now (₦)"><input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
        <button className="btn primary" onClick={() => { const k = toKobo(counted); if (Number.isFinite(k)) { void saveShift({ counted: k }); setCounted(''); } }}>Record count</button>
        {diff !== null && (
          <p role="status" className={diff === 0 ? 'pos' : 'neg'}>
            {diff === 0 ? 'Drawer balances.' : diff < 0 ? `Short by ${naira(-diff)}.` : `Over by ${naira(diff)}.`}
          </p>
        )}
      </div>
      <a className="btn block" target="_blank" rel="noopener" href={`https://wa.me/?text=${encodeURIComponent(report())}`}>Send report on WhatsApp</a>
      <pre className="report">{report()}</pre>
    </section>
  );
}

export function OwnerTab() {
  const day = today();
  const rooms = useLiveQuery(() => db.rooms.toArray(), []) ?? [];
  const bookings = useLiveQuery(() => db.bookings.toArray(), []) ?? [];
  const entries = useLiveQuery(() => db.entries.toArray(), []) ?? [];
  const sync = useSync();
  const { role } = useSettings();

  const inHouse = bookings.filter((b) => b.status === 'in');
  const outstanding = inHouse.reduce((sum, b) => sum + Math.max(0, balance(entries.filter((e) => e.bookingId === b.id))), 0);
  const revenue = entries.filter((e) => e.kind === 'payment' && e.day === day).reduce((x, e) => x + e.amount, 0);
  const arrivals = bookings.filter((b) => b.status === 'reserved' && b.checkIn === day).length;
  const departures = inHouse.filter((b) => b.checkOut <= day).length;
  const dirty = rooms.filter((r) => r.status === 'dirty').length;
  const conflicts = findConflicts([...bookings, ...blocksAsBookings(useBlocks())]).length;

  return (
    <section className="stack">
      <h2>Owner view</h2>
      <p className="muted">Figures come from this device's copy. Last synced {ago(sync.lastSync)}{sync.online ? '' : ' (offline)'}.</p>
      <div className="stats">
        <div className="stat"><span>Occupancy</span><b>{occupancyPct(rooms, bookings)}%</b></div>
        <div className="stat"><span>Collected today</span><b>{naira(revenue)}</b></div>
        <div className="stat"><span>Owed by guests</span><b>{naira(outstanding)}</b></div>
        <div className="stat"><span>Arriving</span><b>{arrivals}</b></div>
        <div className="stat"><span>Due out</span><b>{departures}</b></div>
        <div className="stat"><span>Rooms to clean</span><b>{dirty}</b></div>
      </div>
      {conflicts > 0 && <p className="errors" role="alert">{conflicts} double booking{conflicts > 1 ? 's' : ''} found. Open the Board to fix.</p>}
      <SyncPill />
      {(role === 'owner' || role === 'manager') && <AdminSections />}
    </section>
  );
}

export { getMeta };

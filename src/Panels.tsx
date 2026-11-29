import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, save, uid } from './db';
import {
  ROOM_STATUS_LABEL, addDays, balance, blocksAsBookings, isRoomFree, isTaxEntry, naira, nightRate, paidTotal, randomToken, rulePct, stayTotal, taxBreakdown, taxableTotal, templates, today, toKobo, validateGuest, waTemplateParams,
  type Booking, type Entry, type Guest, type PayMethod, type Room, type RoomStatus, type TaxConfig,
} from './domain';
import { CHANNELS, sendMessage, type ChannelId } from './messaging';
import { Field, Modal, useBlocks, useCaps, useSettings, useTax } from './ui';

/* ---------- New booking / walk-in check-in ---------- */
export function BookingForm({ roomId, onClose }: { roomId?: string; onClose: (bookingId?: string) => void }) {
  const rooms = (useLiveQuery(() => db.rooms.orderBy('number').toArray(), []) ?? []).filter((r) => !r.retired);
  const realBookings = useLiveQuery(() => db.bookings.toArray(), []) ?? [];
  const bookings = [...realBookings, ...blocksAsBookings(useBlocks())]; // other channels' blocks count as taken
  const guests = useLiveQuery(() => db.guests.toArray(), []) ?? [];
  const rules = useLiveQuery(() => db.rules.toArray(), []) ?? [];
  const { staff } = useSettings();
  const [consent, setConsent] = useState(false);
  const [f, setF] = useState({
    name: '', phone: '', idType: 'NIN' as Guest['idType'], idNumber: '', guests: '1',
    roomId: roomId ?? '', checkIn: today(), nights: '1', rate: '', source: 'walkin' as Booking['source'],
    deposit: '', method: 'cash' as PayMethod, ref: '',
  });
  const [errs, setErrs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));

  const nights = Math.max(1, Number(f.nights) || 1);
  const checkOut = addDays(f.checkIn, nights);
  const free = rooms.filter((r) => r.status !== 'ooo' && isRoomFree(bookings, r.id, f.checkIn, checkOut));
  const room = rooms.find((r) => r.id === f.roomId);
  const override = f.rate.trim() !== '';
  const rateKobo = override ? toKobo(f.rate) : room ? nightRate(room.rate, f.checkIn, rules) : 0;
  const totalKobo = override ? rateKobo * nights : room ? stayTotal(room.rate, f.checkIn, nights, rules) : 0;
  const seasonPct = room ? rulePct(f.checkIn, rules) : 0;
  const existing = f.phone.length >= 7 ? guests.find((g) => g.phone === f.phone) : undefined;

  async function submit() {
    const e = validateGuest(f);
    if (!room) e.push('Choose a room.');
    else if (!isRoomFree(bookings, room.id, f.checkIn, checkOut)) e.push('That room is taken for these dates.');
    if (!Number.isFinite(rateKobo) || rateKobo <= 0) e.push('Enter a valid room rate.');
    const dep = f.deposit ? toKobo(f.deposit) : 0;
    if (!Number.isFinite(dep) || dep < 0) e.push('Deposit amount is not valid.');
    if (f.method === 'transfer' && dep > 0 && !f.ref.trim()) e.push('Enter the transfer reference or sender name.');
    if (!consent) e.push('Confirm the guest has been told how their ID and phone number are used.');
    setErrs(e);
    if (e.length || !room) return;
    setBusy(true);
    const guest = await save('guests', {
      id: existing?.id ?? uid(), name: f.name.trim(), phone: f.phone.trim(), idType: f.idType, idNumber: f.idNumber.trim(), consentAt: existing?.consentAt ?? Date.now(), updatedAt: 0,
    } as Guest);
    const arrivingNow = f.checkIn <= today();
    const booking = await save('bookings', {
      id: uid(), roomId: room.id, guestId: guest.id, checkIn: f.checkIn, checkOut, rate: rateKobo,
      guests: Number(f.guests) || 1, status: arrivingNow ? 'in' : 'reserved', source: f.source, guestToken: randomToken(), rateOverride: override, updatedAt: 0,
    } as Booking);
    const mkEntry = (p: Partial<Entry>) => ({ id: uid(), bookingId: booking.id, by: staff, day: today(), updatedAt: 0, ...p }) as Entry;
    await save('entries', mkEntry({ kind: 'charge', label: `Room ${room.number} × ${nights} night${nights > 1 ? 's' : ''}`, amount: totalKobo }));
    if (dep > 0) await save('entries', mkEntry({ kind: 'payment', label: 'Deposit', method: f.method, amount: dep, ref: f.ref.trim() || undefined }));
    if (arrivingNow) await save('rooms', { ...room, status: 'occupied' });
    setBusy(false);
    onClose(booking.id);
  }

  return (
    <Modal title="New booking" onClose={() => onClose()}>
      {errs.length > 0 && (
        <ul className="errors" role="alert">{errs.map((x) => <li key={x}>{x}</li>)}</ul>
      )}
      <div className="grid2">
        <Field label="Guest name"><input value={f.name} onChange={(e) => set('name', e.target.value)} autoComplete="name" /></Field>
        <Field label="Phone" hint={existing ? `Returning guest: ${existing.name}` : 'e.g. 0803 123 4567'}>
          <input inputMode="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} autoComplete="tel" />
        </Field>
        <Field label="ID type">
          <select value={f.idType} onChange={(e) => set('idType', e.target.value)}>
            {['NIN', 'Passport', 'Driver licence', 'Voter card', 'Other'].map((t) => <option key={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="ID number" hint="Needed for police guest registration"><input value={f.idNumber} onChange={(e) => set('idNumber', e.target.value)} /></Field>
        <Field label="Check-in date"><input type="date" value={f.checkIn} onChange={(e) => set('checkIn', e.target.value)} /></Field>
        <Field label="Nights" hint={`Leaves ${checkOut}`}><input inputMode="numeric" value={f.nights} onChange={(e) => set('nights', e.target.value)} /></Field>
        <Field label="Room" hint={`${free.length} free for these dates`}>
          <select value={f.roomId} onChange={(e) => set('roomId', e.target.value)}>
            <option value="">Choose…</option>
            {free.map((r) => <option key={r.id} value={r.id}>{r.number} · {r.type} · {naira(r.rate)}{r.status === 'dirty' ? ' (needs cleaning)' : ''}</option>)}
          </select>
        </Field>
        <Field label="Rate per night (₦)" hint={room ? `List price ${naira(room.rate)}${seasonPct ? `, season ${seasonPct > 0 ? '+' : ''}${seasonPct}% applies` : ''}. Type a price only to override.` : undefined}>
          <input inputMode="decimal" value={f.rate} placeholder={room ? String(nightRate(room.rate, f.checkIn, rules) / 100) : ''} onChange={(e) => set('rate', e.target.value)} />
        </Field>
        <Field label="Guests"><input inputMode="numeric" value={f.guests} onChange={(e) => set('guests', e.target.value)} /></Field>
        <Field label="Booked via">
          <select value={f.source} onChange={(e) => set('source', e.target.value)}>
            <option value="walkin">Walk-in</option><option value="phone">Phone</option><option value="whatsapp">WhatsApp</option><option value="web">Website</option>
          </select>
        </Field>
        <Field label="Deposit paid (₦)"><input inputMode="decimal" value={f.deposit} onChange={(e) => set('deposit', e.target.value)} /></Field>
        <Field label="Paid by">
          <select value={f.method} onChange={(e) => set('method', e.target.value)}>
            <option value="cash">Cash</option><option value="transfer">Bank transfer</option><option value="card">Card / POS</option>
          </select>
        </Field>
        {f.method === 'transfer' && <Field label="Transfer reference"><input value={f.ref} onChange={(e) => set('ref', e.target.value)} /></Field>}
      </div>
      <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> The guest has been told we keep their name, phone and ID number for the guest register and their bill.</label>
      <p className="summary">Total {naira(totalKobo)} · {f.checkIn <= today() ? 'checks in now' : 'reserved'}</p>
      <button className="btn primary block" disabled={busy} onClick={submit}>Save booking</button>
    </Modal>
  );
}

/* ---------- Room panel: folio, charges, payments, checkout, messages ---------- */
export function RoomPanel({ room, onClose, onBook }: { room: Room; onClose: () => void; onBook: (roomId: string) => void }) {
  const bookings = useLiveQuery(() => db.bookings.where('roomId').equals(room.id).toArray(), [room.id]) ?? [];
  const current = bookings.find((b) => b.status === 'in') ?? bookings.filter((b) => b.status === 'reserved' && b.checkIn <= today()).sort((a, b) => a.checkIn.localeCompare(b.checkIn))[0];
  const upcoming = bookings.filter((b) => b.status === 'reserved' && b.checkIn > today()).sort((a, b) => a.checkIn.localeCompare(b.checkIn));

  const blocks = useBlocks().filter((b) => b.roomId === room.id && !b.retired && b.end > today()).sort((a, b) => a.start.localeCompare(b.start));
  const setStatus = (status: RoomStatus) => save('rooms', { ...room, status });

  return (
    <Modal title={`Room ${room.number} · ${room.type}`} onClose={onClose}>
      <p className="muted">Status: <strong>{ROOM_STATUS_LABEL[room.status]}</strong> · {naira(room.rate)} / night</p>
      {current ? <Folio booking={current} room={room} onDone={onClose} /> : (
        <div className="stack">
          <p>No guest in this room right now.</p>
          <button className="btn primary block" disabled={room.status === 'ooo'} onClick={() => onBook(room.id)}>Book this room</button>
        </div>
      )}
      {upcoming.length > 0 && <p className="muted">Next arrival: {upcoming[0].checkIn}</p>}
      {blocks.length > 0 && <p className="muted">Held by other channels: {blocks.map((b) => `${b.start} to ${b.end} (${b.source})`).join(', ')}</p>}
      <h3>Housekeeping</h3>
      <div className="row">
        <button className="btn" onClick={() => setStatus('clean')} disabled={room.status === 'occupied'}>Mark clean</button>
        <button className="btn" onClick={() => setStatus('dirty')} disabled={room.status === 'occupied'}>Mark dirty</button>
        <button className="btn" onClick={() => setStatus(room.status === 'ooo' ? 'clean' : 'ooo')} disabled={room.status === 'occupied'}>
          {room.status === 'ooo' ? 'Back in service' : 'Out of order'}
        </button>
      </div>
    </Modal>
  );
}

function Folio({ booking, room, onDone }: { booking: Booking; room: Room; onDone: () => void }) {
  const guest = useLiveQuery(() => db.guests.get(booking.guestId), [booking.guestId]);
  const entries = useLiveQuery(() => db.entries.where('bookingId').equals(booking.id).sortBy('updatedAt'), [booking.id]) ?? [];
  const { staff, hotel, publicUrl } = useSettings();
  const rules = useLiveQuery(() => db.rules.toArray(), []) ?? [];
  const tax = useTax();
  const caps = useCaps();
  const bal = balance(entries);
  const [mode, setMode] = useState<'none' | 'charge' | 'pay' | 'msg'>('none');
  const [label, setLabel] = useState('Restaurant');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PayMethod>('cash');
  const [ref, setRef] = useState('');
  const [err, setErr] = useState('');
  const [msgInfo, setMsgInfo] = useState('');
  const [invoice, setInvoice] = useState(false);
  const [channel, setChannel] = useState<ChannelId>('wa-link');
  const [kind, setKind] = useState<'confirmation' | 'receipt' | 'arrival' | 'link' | 'paylink'>('receipt');

  const entry = (p: Partial<Entry>) => ({ id: uid(), bookingId: booking.id, by: staff, day: today(), updatedAt: 0, ...p }) as Entry;
  const k = toKobo(amount);

  async function post() {
    if (!Number.isFinite(k) || k <= 0) return setErr('Enter an amount above zero.');
    if (mode === 'pay' && method === 'transfer' && !ref.trim()) return setErr('Enter the transfer reference or sender name.');
    if (mode === 'charge') await save('entries', entry({ kind: 'charge', label: label.trim() || 'Charge', amount: k }));
    else await save('entries', entry({ kind: 'payment', label: 'Payment', method, amount: k, ref: ref.trim() || undefined }));
    setAmount(''); setRef(''); setErr(''); setMode('none');
  }
  async function checkIn() {
    await save('bookings', { ...booking, status: 'in' });
    await save('rooms', { ...room, status: 'occupied' });
  }
  async function checkOut() {
    if (bal > 0 && !confirm(`${naira(bal)} is still unpaid. Check out anyway?`)) return;
    await save('bookings', { ...booking, status: 'out', checkOut: booking.checkOut > today() ? today() : booking.checkOut });
    await save('rooms', { ...room, status: 'dirty' });
    onDone();
  }
  async function extend() {
    const to = addDays(booking.checkOut, 1);
    await save('bookings', { ...booking, checkOut: to });
    const price = booking.rateOverride ? booking.rate : nightRate(room.rate, booking.checkOut, rules);
    await save('entries', entry({ kind: 'charge', label: `Extra night (to ${to})`, amount: price }));
  }
  async function send() {
    if (!guest) return;
    const t = templates(hotel);
    const first = guest.name.split(' ')[0];
    if ((kind === 'link' || kind === 'paylink') && !booking.guestToken) return setMsgInfo('This booking has no guest link (it was made before links existed).');
    const stayUrl = `${publicUrl}/g/${booking.guestToken}`;
    let payUrl = '';
    if (kind === 'paylink') {
      if (bal <= 0) return setMsgInfo('Nothing is owed.');
      const s = (await db.meta.get('session'))?.v as { token: string } | undefined;
      try {
        const r = await fetch('/api/pay/link', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${s?.token ?? ''}` }, body: JSON.stringify({ bookingId: booking.id, amount: bal }) });
        const j = await r.json();
        if (!r.ok) return setMsgInfo(j.error || 'Could not make a payment link.');
        payUrl = j.url;
      } catch { return setMsgInfo('You are offline. A payment link needs the internet.'); }
    }
    const body = kind === 'confirmation' ? t.confirmation(guest.name, room.number, booking.checkIn, booking.checkOut)
      : kind === 'arrival' ? t.arrival(guest.name, booking.checkIn)
      : kind === 'link' ? t.link(first, stayUrl)
      : kind === 'paylink' ? t.payLink(first, bal, payUrl) : t.receipt(guest.name, paidTotal(entries), bal);
    const template = { kind, params: waTemplateParams(kind, { guest: guest.name, hotel, room: room.number, checkIn: booking.checkIn, checkOut: booking.checkOut, paid: paidTotal(entries), balance: bal, link: kind === 'paylink' ? payUrl : stayUrl }) };
    const r = await sendMessage({ channel, bookingId: booking.id, phone: guest.phone, body, template });
    setMsgInfo(r.message);
  }

  return (
    <div className="stack">
      <div className="card">
        <strong>{guest?.name ?? '…'}</strong>
        <div className="muted">{guest?.phone} · {guest?.idType} {guest?.idNumber}</div>
        <div className="muted">{booking.checkIn} → {booking.checkOut} · {booking.status === 'reserved' ? 'arriving' : 'in house'}</div>
      </div>
      <table className="folio">
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td>{e.label}{e.method ? ` (${e.method}${e.ref ? ` · ${e.ref}` : ''})` : ''}</td>
              <td className={e.kind === 'payment' ? 'pos' : ''}>{e.kind === 'payment' ? '−' : ''}{naira(e.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><th>Balance due</th><th className={bal > 0 ? 'neg' : 'pos'}>{naira(bal)}</th></tr></tfoot>
      </table>

      {mode === 'none' && (
        <div className="row">
          {booking.status === 'reserved' && <button className="btn primary" onClick={checkIn}>Check in</button>}
          <button className="btn" onClick={() => { setMode('pay'); setAmount(bal > 0 ? String(bal / 100) : ''); }}>Take payment</button>
          <button className="btn" onClick={() => setMode('charge')}>Add charge</button>
          <button className="btn" onClick={() => setMode('msg')}>Message guest</button>
          <button className="btn" onClick={() => setInvoice(true)}>Invoice</button>
          {booking.status === 'in' && <button className="btn" onClick={extend}>Extend 1 night</button>}
          {booking.status === 'in' && <button className="btn danger" onClick={checkOut}>Check out</button>}
        </div>
      )}
      {invoice && <InvoiceModal booking={booking} room={room} guestName={guest?.name ?? ''} entries={entries} tax={tax} hotel={hotel} onClose={() => setInvoice(false)} />}
      {(mode === 'charge' || mode === 'pay') && (
        <div className="card stack">
          {err && <p className="errors" role="alert">{err}</p>}
          {mode === 'charge' ? (
            <Field label="What for">
              <select value={label} onChange={(e) => setLabel(e.target.value)}>
                {['Restaurant', 'Bar', 'Laundry', 'Room service', 'Damage', 'Other'].map((x) => <option key={x}>{x}</option>)}
              </select>
            </Field>
          ) : (
            <>
              <Field label="Paid by">
                <select value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>
                  <option value="cash">Cash</option><option value="transfer">Bank transfer</option><option value="card">Card / POS</option>
                </select>
              </Field>
              {method !== 'cash' && <Field label={method === 'transfer' ? 'Transfer reference or sender name' : 'POS receipt number'}><input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
            </>
          )}
          <Field label="Amount (₦)"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
          <div className="row">
            <button className="btn primary" onClick={post}>Save</button>
            <button className="btn ghost" onClick={() => { setMode('none'); setErr(''); }}>Cancel</button>
          </div>
        </div>
      )}
      {mode === 'msg' && (
        <div className="card stack">
          <Field label="Message">
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="receipt">Payment receipt and balance</option><option value="confirmation">Booking confirmation</option><option value="arrival">Pre-arrival note</option><option value="link">Guest stay page (chat and bill)</option><option value="paylink">Online payment link (Paystack)</option>
            </select>
          </Field>
          <Field label="Send by" hint={CHANNELS.find((c) => c.id === channel)?.note}>
            <select value={channel} onChange={(e) => setChannel(e.target.value as ChannelId)}>
              {CHANNELS.filter((c) => c.id !== 'wa-api' || caps.whatsappApi).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </Field>
          {msgInfo && <p role="status">{msgInfo}</p>}
          <div className="row">
            <button className="btn primary" onClick={send}>Send</button>
            <button className="btn ghost" onClick={() => { setMode('none'); setMsgInfo(''); }}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}

function InvoiceModal({ booking, room, guestName, entries, tax, hotel, onClose }: { booking: Booking; room: Room; guestName: string; entries: Entry[]; tax: TaxConfig; hotel: string; onClose: () => void }) {
  const { staff } = useSettings();
  const charges = entries.filter((e) => e.kind === 'charge' && !isTaxEntry(e));
  const b = taxBreakdown(taxableTotal(entries), tax);
  const posted = entries.filter(isTaxEntry);
  const paid = paidTotal(entries);
  const [info, setInfo] = useState('');
  async function addToFolio() {
    if (posted.length > 0) return setInfo('Tax lines are already on this folio.');
    const base = { bookingId: booking.id, kind: 'charge' as const, by: staff, day: today(), updatedAt: 0 };
    if (b.service > 0) await save('entries', { ...base, id: `tax-${booking.id}-svc`, label: `Service charge ${tax.servicePct}%`, amount: b.service });
    if (b.vat > 0) await save('entries', { ...base, id: `tax-${booking.id}-vat`, label: `VAT ${tax.vatPct}%`, amount: b.vat });
    setInfo('Added to the folio.');
  }
  return (
    <Modal title="Invoice" onClose={onClose}>
      <div className="invoice">
        <h3>{hotel}</h3>
        {tax.tin && <div>Tax ID (TIN): {tax.tin}</div>}
        <div>Guest: {guestName} · Room {room.number}</div>
        <div>{booking.checkIn} to {booking.checkOut} · Issued {today()}</div>
        <table className="folio">
          <tbody>
            {charges.map((e) => <tr key={e.id}><td>{e.label}</td><td>{naira(e.amount)}</td></tr>)}
            {posted.map((e) => <tr key={e.id}><td>{e.label}</td><td>{naira(e.amount)}</td></tr>)}
          </tbody>
          <tfoot>
            {tax.mode !== 'off' && posted.length === 0 && (
              <>
                {tax.mode === 'inclusive' ? <tr><td>Prices include:</td><td></td></tr> : <tr><td>Subtotal</td><td>{naira(b.base)}</td></tr>}
                {b.service > 0 && <tr><td>Service charge {tax.servicePct}%</td><td>{naira(b.service)}</td></tr>}
                <tr><td>VAT {tax.vatPct}%</td><td>{naira(b.vat)}</td></tr>
                <tr><th>Total</th><th>{naira(b.total)}</th></tr>
              </>
            )}
            {(tax.mode === 'off' || posted.length > 0) && <tr><th>Total</th><th>{naira(balance(entries) + paid)}</th></tr>}
            <tr><td>Paid</td><td>{naira(paid)}</td></tr>
            <tr><th>Balance due</th><th>{naira(balance(entries))}</th></tr>
          </tfoot>
        </table>
      </div>
      {info && <p role="status">{info}</p>}
      <div className="row noprint">
        <button className="btn primary" onClick={() => window.print()}>Print or save as PDF</button>
        {tax.mode === 'exclusive' && posted.length === 0 && <button className="btn" onClick={() => void addToFolio()}>Add tax to folio</button>}
        <button className="btn ghost" onClick={onClose}>Close</button>
      </div>
      {tax.mode === 'exclusive' && <p className="muted noprint">"Add tax to folio" posts service charge and VAT as charges, once, so the guest pays them. Do it after the last charge.</p>}
    </Modal>
  );
}

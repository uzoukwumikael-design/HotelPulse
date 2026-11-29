import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { addDemoRooms, db, save, setMeta, uid } from './db';
import { DEFAULT_TAX, addDays, anonymised, guestsDueForRemoval, naira, registerCsv, today, toKobo, type Role, type Room, type Rule, type TaxConfig, type TaxMode } from './domain';
import { Field, useCaps, useSettings, useSync, useTax } from './ui';

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function api<T>(path: string, init?: RequestInit): Promise<{ ok: boolean; body: T & { error?: string } }> {
  const s = (await db.meta.get('session'))?.v as { token: string } | undefined;
  try {
    const r = await fetch(path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${s?.token ?? ''}`, ...(init?.headers || {}) } });
    return { ok: r.ok, body: await r.json() };
  } catch {
    return { ok: false, body: { error: 'No connection. This needs the internet.' } as T & { error?: string } };
  }
}

export function AdminSections() {
  const { role } = useSettings();
  return (
    <>
      <SetupChecklist />
      <Details title="Activity log (who did what)"><ActivityAdmin /></Details>
      {role === 'owner' && <Details title="Daily summary for the owner"><SummaryAdmin /></Details>}
      <h3>Hotel setup</h3>
      <Details title="Rooms and prices"><RoomsAdmin /></Details>
      <Details title="Season rates"><RulesAdmin /></Details>
      <Details title="VAT and service charge"><TaxAdmin /></Details>
      <Details title="Booking.com and other calendars"><CalendarAdmin /></Details>
      <Details title="Notifications and WhatsApp"><NotifyAdmin /></Details>
      <Details title="Staff and PINs"><StaffAdmin /></Details>
      <Details title="Guest register and data protection"><DataAdmin /></Details>
      <Details title="Data incidents (breach record)"><IncidentsAdmin /></Details>
      <Details title="Device settings"><DeviceSettings /></Details>
      <Details title="Support info (for the helpline)"><SupportInfo /></Details>
    </>
  );
}

const Details = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <details className="card"><summary>{title}</summary><div className="stack" style={{ marginTop: 12 }}>{children}</div></details>
);

/* ---------- Rooms ---------- */
function RoomsAdmin() {
  const rooms = (useLiveQuery(() => db.rooms.orderBy('number').toArray(), []) ?? []).filter((r) => !r.retired);
  const [f, setF] = useState({ number: '', type: 'Standard', rate: '' });
  const [err, setErr] = useState('');

  async function add() {
    const rate = toKobo(f.rate);
    if (!f.number.trim()) return setErr('Enter a room number.');
    if (!Number.isFinite(rate) || rate <= 0) return setErr('Enter the price per night.');
    if (rooms.some((r) => r.number === f.number.trim())) return setErr('That room number already exists.');
    await save('rooms', { id: `room-${f.number.trim()}`, number: f.number.trim(), type: f.type.trim() || 'Standard', rate, status: 'clean', updatedAt: 0 });
    setF({ number: '', type: f.type, rate: '' }); setErr('');
  }
  async function edit(r: Room) {
    const v = prompt(`New price per night for room ${r.number} (₦)`, String(r.rate / 100));
    if (v === null) return;
    const k = toKobo(v);
    if (!Number.isFinite(k) || k <= 0) return alert('That is not a valid price.');
    await save('rooms', { ...r, rate: k });
  }
  async function retire(r: Room) {
    if (r.status === 'occupied') return alert('Check the guest out first.');
    if (confirm(`Remove room ${r.number} from the board? Past bookings are kept.`)) await save('rooms', { ...r, retired: true });
  }

  return (
    <>
      {rooms.length === 0 && <button className="btn" onClick={() => void addDemoRooms()}>Add 12 demo rooms to try the app</button>}
      <ul className="plain">
        {rooms.map((r) => (
          <li key={r.id} className="listrow">
            <span>{r.number} · {r.type} · {naira(r.rate)}</span>
            <span className="row"><button className="btn" onClick={() => void edit(r)}>Price</button><button className="btn danger" onClick={() => void retire(r)}>Remove</button></span>
          </li>
        ))}
      </ul>
      {err && <p className="errors" role="alert">{err}</p>}
      <div className="grid2">
        <Field label="Room number"><input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
        <Field label="Type"><input value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} /></Field>
        <Field label="Price per night (₦)"><input inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></Field>
      </div>
      <button className="btn primary" onClick={() => void add()}>Add room</button>
    </>
  );
}

/* ---------- Season rates ---------- */
function RulesAdmin() {
  const rules = (useLiveQuery(() => db.rules.toArray(), []) ?? []).filter((r) => !r.retired).sort((a, b) => a.start.localeCompare(b.start));
  const [f, setF] = useState({ name: '', start: today(), end: addDays(today(), 7), pct: '30' });
  const [err, setErr] = useState('');
  async function add() {
    const pct = Number(f.pct);
    if (!f.name.trim()) return setErr('Give the rule a name, e.g. Christmas.');
    if (f.end < f.start) return setErr('The end date is before the start date.');
    if (!Number.isFinite(pct) || pct < -90 || pct > 300) return setErr('Percent must be between -90 and 300.');
    await save('rules', { id: uid(), name: f.name.trim(), start: f.start, end: f.end, pct, updatedAt: 0 } as Rule);
    setF({ ...f, name: '' }); setErr('');
  }
  return (
    <>
      <p className="muted">New bookings use these prices night by night. If dates overlap, the highest percentage wins.</p>
      <ul className="plain">
        {rules.map((r) => (
          <li key={r.id} className="listrow"><span>{r.name} · {r.start} to {r.end} · {r.pct > 0 ? '+' : ''}{r.pct}%</span>
            <button className="btn danger" onClick={() => void save('rules', { ...r, retired: true })}>Remove</button></li>
        ))}
        {rules.length === 0 && <li className="muted">No season rates yet.</li>}
      </ul>
      {err && <p className="errors" role="alert">{err}</p>}
      <div className="grid2">
        <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Christmas" /></Field>
        <Field label="Change (%)" hint="+30 dearer, -10 cheaper"><input inputMode="numeric" value={f.pct} onChange={(e) => setF({ ...f, pct: e.target.value })} /></Field>
        <Field label="From"><input type="date" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
        <Field label="To (last night included)"><input type="date" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
      </div>
      <button className="btn primary" onClick={() => void add()}>Add rule</button>
    </>
  );
}

/* ---------- Staff ---------- */
function StaffAdmin() {
  const { role } = useSettings();
  const [users, setUsers] = useState<{ name: string; role: Role; active: number }[]>([]);
  const [f, setF] = useState({ name: '', role: 'frontdesk' as Role, pin: '' });
  const [msg, setMsg] = useState('');
  const load = async () => {
    const r = await api<{ users: typeof users }>('/api/users');
    if (r.ok) setUsers(r.body.users); else setMsg(r.body.error ?? '');
  };
  useEffect(() => { void load(); }, []);
  async function add() {
    const r = await api('/api/users', { method: 'POST', body: JSON.stringify(f) });
    setMsg(r.ok ? `Saved ${f.name}. Tell them their PIN in person.` : r.body.error ?? 'Failed.');
    if (r.ok) { setF({ name: '', role: 'frontdesk', pin: '' }); void load(); }
  }
  async function disable(name: string) {
    if (!confirm(`Stop ${name} from signing in?`)) return;
    const r = await api('/api/users/disable', { method: 'POST', body: JSON.stringify({ name }) });
    setMsg(r.ok ? `${name} can no longer sign in.` : r.body.error ?? 'Failed.');
    void load();
  }
  return (
    <>
      <p className="muted">Owner and manager: everything. Front desk: bookings, payments, cash; cannot change prices or past payments. Housekeeping: room cleaning and staff chat only, no guest details.</p>
      <ul className="plain">
        {users.map((u) => (
          <li key={u.name} className="listrow"><span>{u.name} · {u.role}{u.active ? '' : ' (disabled)'}</span>
            {u.active ? <button className="btn danger" onClick={() => void disable(u.name)}>Disable</button> : null}</li>
        ))}
      </ul>
      {msg && <p role="status">{msg}</p>}
      <div className="grid2">
        <Field label="Name" hint="An existing name resets that person's PIN"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Role">
          <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
            <option value="frontdesk">Front desk</option><option value="housekeeping">Housekeeping</option><option value="manager">Manager</option>{role === 'owner' && <option value="owner">Owner</option>}
          </select>
        </Field>
        <Field label="PIN (4 to 8 digits)"><input type="password" inputMode="numeric" value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value })} /></Field>
      </div>
      <button className="btn primary" onClick={() => void add()}>Save staff member</button>
    </>
  );
}

/* ---------- Register and data protection ---------- */
function DataAdmin() {
  const { retentionMonths } = useSettings();
  const [from, setFrom] = useState(addDays(today(), -30));
  const [to, setTo] = useState(today());
  const [phone, setPhone] = useState('');
  const [msg, setMsg] = useState('');
  const bookings = useLiveQuery(() => db.bookings.toArray(), []) ?? [];
  const guests = useLiveQuery(() => db.guests.toArray(), []) ?? [];
  const rooms = useLiveQuery(() => db.rooms.toArray(), []) ?? [];
  const due = guestsDueForRemoval(guests, bookings, today(), retentionMonths);

  async function purge() {
    if (!confirm(`Remove names, phones and ID numbers of ${due.length} guest(s) whose last stay ended over ${retentionMonths} months ago? Payment records stay. This cannot be undone.`)) return;
    for (const g of due) await save('guests', anonymised(g));
    setMsg(`${due.length} guest record(s) anonymised.`);
  }
  async function exportGuest() {
    const digits = phone.replace(/\D/g, '').slice(-10);
    const g = guests.filter((x) => digits.length >= 7 && x.phone.replace(/\D/g, '').endsWith(digits));
    if (g.length === 0) return setMsg('No guest found with that phone number.');
    const ids = new Set(g.map((x) => x.id));
    const bs = bookings.filter((b) => ids.has(b.guestId));
    const entries = (await db.entries.toArray()).filter((e) => bs.some((b) => b.id === e.bookingId));
    download(`guest-data-${digits}.json`, JSON.stringify({ guests: g, bookings: bs, entries }, null, 2), 'application/json');
    setMsg('Downloaded. Give this to the guest if they asked for their data.');
  }
  async function backup() {
    const dump: Record<string, unknown> = {};
    for (const t of ['rooms', 'guests', 'bookings', 'entries', 'shifts', 'messages', 'rules', 'config']) dump[t] = await db.table(t).toArray();
    download(`hotelpulse-backup-${today()}.json`, JSON.stringify(dump), 'application/json');
    await setMeta('lastBackup', today());
  }
  return (
    <>
      <h4>Guest register (for the police)</h4>
      <p className="muted">All stays in the dates below with ID details, as a spreadsheet file. The exact format the police e-manifest (NTEM) needs has not been published; ask the Police or Travel Mobile Limited.</p>
      <div className="grid2">
        <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <button className="btn" onClick={() => download(`guest-register-${from}-to-${to}.csv`, registerCsv(bookings, guests, rooms, from, to), 'text/csv')}>Download register (CSV)</button>
      <h4>Data protection</h4>
      <p className="muted">Guest ID numbers are personal data under Nigeria's data protection law. Keep them only as long as you need them.</p>
      <p>{due.length} guest record(s) are past {retentionMonths} months since their last stay.</p>
      <button className="btn danger" disabled={due.length === 0} onClick={() => void purge()}>Remove old guest details</button>
      <Field label="Guest asks for their data: phone number"><input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      <button className="btn" onClick={() => void exportGuest()}>Download that guest's data</button>
      <button className="btn" onClick={() => void backup()}>Download full backup</button>
      {msg && <p role="status">{msg}</p>}
    </>
  );
}

/* ---------- This device ---------- */
function DeviceSettings() {
  const s = useSettings();
  const [f, setF] = useState({ ownerPhone: '', publicUrl: '', retention: '' });
  return (
    <>
      <p className="muted">These apply to this device only.</p>
      <Field label="Owner phone" hint={`Now: ${s.ownerPhone || 'not set'}`}><input inputMode="tel" value={f.ownerPhone} onChange={(e) => setF({ ...f, ownerPhone: e.target.value })} /></Field>
      <Field label="Public web address for guest links" hint={`Now: ${s.publicUrl}. Must be reachable from the internet, not a hotel-only network.`}><input value={f.publicUrl} onChange={(e) => setF({ ...f, publicUrl: e.target.value })} placeholder="https://hotelpulse.example.ng" /></Field>
      <Field label="Keep guest details for (months)" hint={`Now: ${s.retentionMonths}`}><input inputMode="numeric" value={f.retention} onChange={(e) => setF({ ...f, retention: e.target.value })} /></Field>
      <button className="btn primary" onClick={async () => {
        if (f.ownerPhone) await setMeta('ownerPhone', f.ownerPhone);
        if (f.publicUrl) await setMeta('publicUrl', f.publicUrl.trim());
        if (f.retention) await setMeta('retentionMonths', f.retention);
        setF({ ownerPhone: '', publicUrl: '', retention: '' });
      }}>Save</button>
    </>
  );
}

/* ---------- VAT and service charge ---------- */
function TaxAdmin() {
  const t = useTax();
  const [f, setF] = useState<{ mode: TaxMode; vat: string; svc: string; tin: string } | null>(null);
  const v = f ?? { mode: t.mode, vat: String(t.vatPct), svc: String(t.servicePct), tin: t.tin };
  const [msg, setMsg] = useState('');
  async function saveTax() {
    const vat = Number(v.vat), svc = Number(v.svc);
    if (!(vat >= 0 && vat <= 50) || !(svc >= 0 && svc <= 50)) return setMsg('Rates must be between 0 and 50.');
    const rec: TaxConfig = { ...DEFAULT_TAX, id: 'tax', mode: v.mode, vatPct: vat, servicePct: svc, tin: v.tin.trim(), updatedAt: 0 };
    await save('config', rec);
    setF(null); setMsg('Saved.');
  }
  return (
    <>
      <p className="muted">Nigeria's VAT rate is 7.5%. Small businesses under the registration threshold may not have to charge it, and whether the service charge attracts VAT is a question for your accountant. HotelPulse only does the arithmetic you set here.</p>
      <Field label="How are your room prices set?">
        <select value={v.mode} onChange={(e) => setF({ ...v, mode: e.target.value as TaxMode })}>
          <option value="off">No VAT or service charge on invoices</option>
          <option value="inclusive">Prices already include tax (show the split)</option>
          <option value="exclusive">Prices are before tax (add on top)</option>
        </select>
      </Field>
      <div className="grid2">
        <Field label="VAT %"><input inputMode="decimal" value={v.vat} onChange={(e) => setF({ ...v, vat: e.target.value })} /></Field>
        <Field label="Service charge %"><input inputMode="decimal" value={v.svc} onChange={(e) => setF({ ...v, svc: e.target.value })} /></Field>
      </div>
      <Field label="Tax ID (TIN) to print on invoices"><input value={v.tin} onChange={(e) => setF({ ...v, tin: e.target.value })} /></Field>
      <button className="btn primary" onClick={() => void saveTax()}>Save</button>
      {msg && <p role="status">{msg}</p>}
    </>
  );
}

/* ---------- Calendars (iCal) ---------- */
interface IcalInfo { token: string; feeds: { id: string; name: string; roomId: string; url: string }[]; last: { at: number; out: { id: string; ok: boolean; events?: number; error?: string }[] } | null }
function CalendarAdmin() {
  const rooms = (useLiveQuery(() => db.rooms.orderBy('number').toArray(), []) ?? []).filter((r) => !r.retired);
  const [info, setInfo] = useState<IcalInfo | null>(null);
  const [f, setF] = useState({ name: 'Booking.com', roomId: '', url: '' });
  const [msg, setMsg] = useState('');
  const { publicUrl } = useSettings();
  const load = async () => { const r = await api<IcalInfo>('/api/ical'); if (r.ok) setInfo(r.body); else setMsg(r.body.error ?? ''); };
  useEffect(() => { void load(); }, []);
  async function add() {
    const r = await api('/api/ical/feeds', { method: 'POST', body: JSON.stringify(f) });
    setMsg(r.ok ? 'Feed added. Press "Sync now".' : r.body.error ?? 'Failed');
    if (r.ok) { setF({ ...f, url: '' }); void load(); }
  }
  async function sync() {
    setMsg('Syncing…');
    const r = await api<{ results: { ok: boolean; events?: number; error?: string }[] }>('/api/ical/sync', { method: 'POST' });
    setMsg(r.ok ? r.body.results.map((x) => (x.ok ? `${x.events} blocked period(s) read` : `Problem: ${x.error}`)).join('. ') || 'No feeds yet.' : r.body.error ?? 'Failed');
    void load();
  }
  return (
    <>
      <p className="muted">Calendar sharing blocks dates both ways. It carries only "taken" dates, not prices or guest names, and the other site may take hours to notice a change. A booking made at the same moment on two sites can still double-book, so check the board's red warning every morning. It is not a full channel manager.</p>
      <h4>Send your rooms to Booking.com, Airbnb and others</h4>
      <p className="muted">Paste each room's address into that site's "import calendar" setting. Keep these addresses private.</p>
      {info && rooms.map((r) => (
        <Field key={r.id} label={`Room ${r.number}`}><input readOnly value={`${publicUrl}/ical/${info.token}/${r.id}.ics`} onFocus={(e) => e.currentTarget.select()} /></Field>
      ))}
      <h4>Bring their bookings in</h4>
      {info?.feeds.map((x) => (
        <div className="row" key={x.id}>
          <span>{x.name} · room {rooms.find((r) => r.id === x.roomId)?.number ?? '?'}</span>
          <button className="btn ghost" onClick={async () => { await api('/api/ical/feeds/remove', { method: 'POST', body: JSON.stringify({ id: x.id }) }); void load(); }}>Remove</button>
        </div>
      ))}
      <div className="grid2">
        <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Room"><select value={f.roomId} onChange={(e) => setF({ ...f, roomId: e.target.value })}><option value="">Choose…</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.number}</option>)}</select></Field>
      </div>
      <Field label="Their calendar address (https://…)"><input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>
      <div className="row"><button className="btn primary" onClick={() => void add()}>Add feed</button><button className="btn" onClick={() => void sync()}>Sync now</button></div>
      <p className="muted">The server also checks every 30 minutes{info?.last ? `. Last check ${new Date(info.last.at).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}` : ''}.</p>
      {msg && <p role="status">{msg}</p>}
    </>
  );
}

/* ---------- Push notifications and WhatsApp API status ---------- */
const b64ToBytes = (b: string) => Uint8Array.from(atob(b.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
function NotifyAdmin() {
  const caps = useCaps();
  const [msg, setMsg] = useState('');
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  async function enable() {
    try {
      const k = await api<{ enabled: boolean; key: string | null }>('/api/push/key');
      if (!k.ok || !k.body.enabled || !k.body.key) return setMsg('The server has push turned off. It needs a public https address (see DEPLOY.md).');
      if ((await Notification.requestPermission()) !== 'granted') return setMsg('Notifications were not allowed. Allow them in the browser or phone settings.');
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(k.body.key) }));
      const r = await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify(sub.toJSON()) });
      setMsg(r.ok ? 'This device will now get alerts for guest messages and online payments.' : r.body.error ?? 'Failed');
    } catch (e) { setMsg('Could not turn on notifications: ' + (e as Error).message); }
  }
  async function disable() {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }); await sub.unsubscribe(); }
    setMsg('Notifications are off on this device.');
  }
  return (
    <>
      <h4>Alerts on this device</h4>
      <p className="muted">Get a notification when a guest writes or pays online. On an iPhone or iPad, first add HotelPulse to the Home Screen (Share, then Add to Home Screen) and open it from there. Notifications only arrive while the device is online.</p>
      {!supported ? <p>This browser cannot receive notifications.</p> : !caps.push ? <p>The server has notifications switched off.</p> : (
        <div className="row"><button className="btn primary" onClick={() => void enable()}>Turn on</button><button className="btn ghost" onClick={() => void disable()}>Turn off</button></div>
      )}
      <h4>Official WhatsApp (paid)</h4>
      <p>{caps.whatsappApi ? 'Connected on the server. "WhatsApp (official, paid)" now appears when you message a guest. Meta bills each message in US dollars.' : 'Not connected. The free WhatsApp link keeps working. Connecting needs a Meta business account and approved message templates (see DEPLOY.md).'}</p>
      {msg && <p role="status">{msg}</p>}
    </>
  );
}

/* ---------- Setup checklist ---------- */
function SetupChecklist() {
  const caps = useCaps();
  const { role, publicUrl } = useSettings();
  const rooms = useLiveQuery(() => db.rooms.toArray(), []);
  const tax = useLiveQuery(() => db.config.get('tax'), []);
  const lastBackup = useLiveQuery(() => db.meta.get('lastBackup'), []);
  const [staff, setStaff] = useState<number | null>(null);
  const [summaryOn, setSummaryOn] = useState<boolean | null>(null);
  useEffect(() => {
    void api<{ users: unknown[] }>('/api/users').then((r) => r.ok && setStaff(r.body.users.length));
    if (role === 'owner') void api<{ enabled: boolean }>('/api/summary').then((r) => r.ok && setSummaryOn(r.body.enabled));
  }, [role]);
  const items: { done: boolean; label: string; hint: string; must?: boolean }[] = [
    { must: true, done: (rooms ?? []).some((r) => !r.retired), label: 'Add your rooms and prices', hint: 'Hotel setup > Rooms and prices' },
    { must: true, done: (staff ?? 0) > 1, label: 'Add front desk and housekeeping staff', hint: 'Hotel setup > Staff and PINs' },
    { must: true, done: location.protocol === 'https:' || location.hostname === 'localhost', label: 'Use the secure (https) address', hint: 'Needed for guest links, offline PIN lock and installing on the Home Screen. See DEPLOY.md.' },
    { must: true, done: !!tax, label: 'Decide VAT and service charge', hint: 'Hotel setup > VAT and service charge (choose "No VAT" if you do not charge it, then Save)' },
    { done: !!lastBackup?.v, label: 'Download a backup once', hint: 'Guest register and data protection > Download full backup. The server also needs its daily backup (DEPLOY.md).' },
    { done: caps.payments, label: 'Online payments (Paystack)', hint: 'Set on the server (DEPLOY.md section 4). Optional.' },
    { done: caps.sms, label: 'SMS to guests', hint: 'Set on the server (DEPLOY.md section 5). Optional; the free WhatsApp link works without it.' },
    { done: caps.push, label: 'Alerts on the server', hint: 'Needs the https address, then turn on per device. Optional.' },
    ...(role === 'owner' ? [{ done: !!summaryOn, label: 'Daily summary to your phone', hint: 'Open "Daily summary for the owner" above. Optional.' }] : []),
  ];
  const left = items.filter((i) => i.must && !i.done).length;
  return (
    <details className="card" open={left > 0}>
      <summary>{left > 0 ? `Setup checklist: ${left} required step${left > 1 ? 's' : ''} left` : 'Setup checklist: required steps done'}</summary>
      <ul className="plain" style={{ marginTop: 12 }}>
        {items.map((i) => (
          <li key={i.label} className="listrow">
            <span><strong>{i.done ? '✓ ' : i.must ? '○ ' : '– '}{i.label}</strong>{!i.done && <small className="muted" style={{ display: 'block' }}>{i.hint}</small>}</span>
            <span className="muted">{i.done ? 'Done' : i.must ? 'Required' : 'Optional'}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/* ---------- Activity log ---------- */
interface AuditRow { id: number; at: number; user: string; role: string; action: string; text: string; device_time: number | null }
const WATCH = new Set(['edit', 'blocked', 'cancel', 'login-failed', 'cash']);
function ActivityAdmin() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [action, setAction] = useState('');
  const [msg, setMsg] = useState('');
  const [more, setMore] = useState(false);
  async function load(before?: number) {
    const qs = new URLSearchParams({ limit: '50' });
    if (action) qs.set('action', action);
    if (before) qs.set('before', String(before));
    const r = await api<{ rows: AuditRow[] }>('/api/audit?' + qs);
    if (!r.ok) return setMsg(r.body.error ?? 'Could not load.');
    setMsg(''); setMore(r.body.rows.length === 50);
    setRows((p) => (before ? [...p, ...r.body.rows] : r.body.rows));
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [action]);
  const when = (t: number) => new Date(t).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <>
      <p className="muted">Kept on the server where staff cannot change it. Time shown is when the server received it; a device that was offline may have made the change earlier. Highlighted lines deserve a look.</p>
      <Field label="Show">
        <select value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">Everything</option><option value="payment">Payments</option><option value="edit">Changed payments</option><option value="blocked">Blocked attempts</option>
          <option value="cancel">Cancellations</option><option value="cash">Cash counts</option><option value="price">Price changes</option><option value="login-failed">Failed sign-ins</option><option value="staff">Staff changes</option>
        </select>
      </Field>
      {msg && <p role="alert" className="errors">{msg}</p>}
      <ul className="plain">
        {rows.map((r) => (
          <li key={r.id} className="listrow" style={WATCH.has(r.action) ? { borderLeft: '4px solid var(--bad)', paddingLeft: 8 } : undefined}>
            <span>{r.text}</span><small className="muted">{when(r.at)}</small>
          </li>
        ))}
        {rows.length === 0 && !msg && <li className="muted">Nothing recorded yet.</li>}
      </ul>
      {more && <button className="btn" onClick={() => void load(rows[rows.length - 1]?.id)}>Show older</button>}
    </>
  );
}

/* ---------- Daily summary (owner) ---------- */
function SummaryAdmin() {
  const [f, setF] = useState({ enabled: false, via: 'push', phone: '', at: '21:00' });
  const [msg, setMsg] = useState('');
  useEffect(() => { void api<typeof f>('/api/summary').then((r) => r.ok && setF({ enabled: r.body.enabled, via: r.body.via, phone: r.body.phone, at: r.body.at })); }, []);
  async function save2() {
    const r = await api('/api/summary', { method: 'POST', body: JSON.stringify(f) });
    setMsg(r.ok ? 'Saved.' : r.body.error ?? 'Failed');
  }
  async function test() {
    setMsg('Sending…');
    const r = await api<{ text: string; result: { status: string; detail: string } }>('/api/summary/test', { method: 'POST' });
    setMsg(r.ok ? `${r.body.result.status === 'failed' ? 'Failed: ' + r.body.result.detail : 'Sent.'} Message: ${r.body.text}` : r.body.error ?? 'Failed');
  }
  return (
    <>
      <p className="muted">Every day at the time you choose: rooms occupied, money collected, who still owes, any cash difference and any double booking.</p>
      <label className="check"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Send me the daily summary</label>
      <div className="grid2">
        <Field label="Send by">
          <select value={f.via} onChange={(e) => setF({ ...f, via: e.target.value })}>
            <option value="push">App notification (free)</option><option value="sms">SMS</option><option value="wa-api">Official WhatsApp (paid)</option>
          </select>
        </Field>
        <Field label="At (Lagos time)"><input type="time" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></Field>
      </div>
      {f.via !== 'push' && <Field label="Your phone number" hint="With country code, e.g. 2348031234567"><input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>}
      <div className="row"><button className="btn primary" onClick={() => void save2()}>Save</button><button className="btn" onClick={() => void test()}>Send a test now</button></div>
      {f.via === 'wa-api' && <p className="muted">Official WhatsApp needs an approved template named in WHATSAPP_TEMPLATES under "summary" with variables hotel, date, rooms, collected, note.</p>}
      {msg && <p role="status">{msg}</p>}
    </>
  );
}

/* ---------- Support info ---------- */
function SupportInfo() {
  const sync = useSync();
  const s = useSettings();
  const [persisted, setPersisted] = useState<string>('checking…');
  const [msg, setMsg] = useState('');
  const outbox = useLiveQuery(() => db.outbox.count(), []);
  useEffect(() => { void (navigator.storage?.persisted?.().then((p) => setPersisted(p ? 'yes' : 'no (browser may clear data if space runs low)')).catch(() => setPersisted('unknown')) ?? setPersisted('unknown')); }, []);
  const text = [
    `HotelPulse ${__APP_VERSION__}`, `Hotel: ${s.hotel}`, `Signed in: ${s.staff} (${s.role})`, `Online: ${sync.online ? 'yes' : 'no'}`,
    `Waiting to send: ${outbox ?? '?'}`, `Last sync: ${sync.lastSync ? new Date(sync.lastSync).toLocaleString('en-NG') : 'never'}`, `Sync error: ${sync.error ?? 'none'}`,
    `Offline storage protected: ${persisted}`, `Installed as app: ${window.matchMedia('(display-mode: standalone)').matches ? 'yes' : 'no'}`,
    `Secure address: ${location.protocol === 'https:' ? 'yes' : 'no'}`, `Time now: ${new Date().toISOString()}`, `Device: ${navigator.userAgent}`,
  ].join('\n');
  return (
    <>
      <p className="muted">If something is wrong, press Copy and send this to your helpline. It contains no guest or money details.</p>
      <pre className="report">{text}</pre>
      <button className="btn" onClick={async () => { try { await navigator.clipboard.writeText(text); setMsg('Copied.'); } catch { setMsg('Could not copy. Select the text and copy it by hand.'); } }}>Copy</button>
      {msg && <p role="status">{msg}</p>}
    </>
  );
}

/* ---------- Data incidents ---------- */
interface Incident {
  id: string; detectedAt: number; what: string; data: string; affected: string; risk: 'unknown' | 'low' | 'likely' | 'high'; actions: string;
  commissionNotifiedAt: number | null; guestsNotifiedAt: number | null; closed: boolean; createdBy: string;
  clock: { commissionBy: number; needsCommission: boolean; needsGuests: boolean; commissionStatus: string; hoursLeft: number };
}
const dt = (t: number) => new Date(t).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
function IncidentsAdmin() {
  const [list, setList] = useState<Incident[]>([]);
  const [f, setF] = useState({ what: '', data: '', affected: '', risk: 'unknown', actions: '' });
  const [msg, setMsg] = useState('');
  const load = async () => { const r = await api<{ incidents: Incident[] }>('/api/incidents'); if (r.ok) setList(r.body.incidents); else setMsg(r.body.error ?? ''); };
  useEffect(() => { void load(); }, []);
  async function add() {
    const r = await api('/api/incidents', { method: 'POST', body: JSON.stringify({ ...f, detectedAt: Date.now() }) });
    if (!r.ok) return setMsg(r.body.error ?? 'Failed');
    setF({ what: '', data: '', affected: '', risk: 'unknown', actions: '' }); setMsg('Recorded. The 72-hour clock started now.'); void load();
  }
  const update = async (i: Incident, patch: Partial<Incident>) => { await api('/api/incidents', { method: 'POST', body: JSON.stringify({ ...i, ...patch }) }); void load(); };
  return (
    <>
      <p className="muted">A data breach means guest details (names, phones, ID numbers) were lost, stolen or seen by someone who should not have them: a lost or stolen phone, a shared PIN, a hacked account. Record every one, even small ones. Nigeria's data protection law, as summarised by law firms (check with your lawyer), asks the hotel to tell the Data Protection Commission within 72 hours of finding out if guests could be harmed, to tell the guests straight away if the risk is high, and to keep a record of every breach.</p>
      <p className="muted"><strong>If a device was lost or stolen:</strong> go to Staff and PINs and disable that person now, then record it here.</p>
      <h4>Record a new incident (the clock starts now)</h4>
      <Field label="What happened?"><textarea rows={3} value={f.what} onChange={(e) => setF({ ...f, what: e.target.value })} /></Field>
      <Field label="What guest data was involved?"><input value={f.data} onChange={(e) => setF({ ...f, data: e.target.value })} placeholder="e.g. names, phone numbers, NIN" /></Field>
      <div className="grid2">
        <Field label="About how many guests?"><input value={f.affected} onChange={(e) => setF({ ...f, affected: e.target.value })} /></Field>
        <Field label="Could guests be harmed?">
          <select value={f.risk} onChange={(e) => setF({ ...f, risk: e.target.value })}>
            <option value="unknown">Not sure yet</option><option value="low">Unlikely</option><option value="likely">Likely</option><option value="high">Very likely / serious</option>
          </select>
        </Field>
      </div>
      <Field label="What have you done about it?"><textarea rows={2} value={f.actions} onChange={(e) => setF({ ...f, actions: e.target.value })} /></Field>
      <button className="btn primary" onClick={() => void add()}>Record incident</button>
      {msg && <p role="status">{msg}</p>}
      <h4>Recorded incidents</h4>
      {list.length === 0 && <p className="muted">None recorded.</p>}
      {list.map((i) => (
        <div key={i.id} className="card stack" style={i.clock.commissionStatus === 'OVERDUE' || i.clock.commissionStatus === 'URGENT' ? { borderColor: 'var(--bad)' } : undefined}>
          <strong>{dt(i.detectedAt)}: {i.what}</strong>
          <span className="muted">Data: {i.data || '–'} · Guests: {i.affected || '–'} · Risk: {i.risk} · Recorded by {i.createdBy}</span>
          {!i.closed && i.clock.needsCommission && (
            <span role="status"><strong>Commission notice: {i.clock.commissionStatus}</strong> {i.commissionNotifiedAt ? `(sent ${dt(i.commissionNotifiedAt)})` : `· due by ${dt(i.clock.commissionBy)}${i.clock.hoursLeft >= 0 ? ` (${i.clock.hoursLeft} hours left)` : ''}`}</span>
          )}
          {!i.closed && !i.clock.needsCommission && <span className="muted">Commission notice not required while risk is low. Keep this record and the reason.</span>}
          {!i.closed && i.clock.needsGuests && <span role="status"><strong>Tell affected guests now</strong> {i.guestsNotifiedAt ? `(done ${dt(i.guestsNotifiedAt)})` : '– say what happened and what they can do to protect themselves.'}</span>}
          <div className="row">
            {!i.commissionNotifiedAt && i.clock.needsCommission && <button className="btn small" onClick={() => void update(i, { commissionNotifiedAt: Date.now() })}>I told the Commission</button>}
            {!i.guestsNotifiedAt && i.clock.needsGuests && <button className="btn small" onClick={() => void update(i, { guestsNotifiedAt: Date.now() })}>I told the guests</button>}
            <button className="btn small ghost" onClick={() => void update(i, { closed: !i.closed })}>{i.closed ? 'Reopen' : 'Close incident'}</button>
          </div>
        </div>
      ))}
    </>
  );
}

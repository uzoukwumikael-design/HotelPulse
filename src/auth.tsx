import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, setMeta } from './db';
import { syncNow } from './sync';
import type { Role } from './domain';
import { Field } from './ui';

export interface Session {
  token: string;
  user: { name: string; role: Role };
  hotel: string;
  pinCheck?: { salt: string; hash: string }; // lets a device unlock offline without the server
}

/** undefined while loading, null when signed out. */
export function useSession(): Session | null | undefined {
  return useLiveQuery(async () => ((await db.meta.get('session'))?.v as Session | null) ?? null, []);
}

const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
async function pbkdf2(pin: string, saltHex: string): Promise<string> {
  const salt = Uint8Array.from(saltHex.match(/../g)!.map((h) => parseInt(h, 16)));
  const key = await subtle!.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle!.deriveBits({ name: 'PBKDF2', salt, iterations: 120_000, hash: 'SHA-256' }, key, 256);
  return [...new Uint8Array(bits)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function makePinCheck(pin: string): Promise<Session['pinCheck']> {
  if (!subtle) return undefined; // plain-http LAN: no WebCrypto, so no offline lock screen
  const salt = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
  return { salt, hash: await pbkdf2(pin, salt) };
}

const LOCK_KEY = 'hp-unlocked';

/** Sign-in, first-time setup, and the PIN lock for a device that is already signed in. */
export function AuthGate({ session, children }: { session: Session | null | undefined; children: React.ReactNode }) {
  const [, bump] = useState(0);
  const unlocked = sessionStorage.getItem(LOCK_KEY) === '1'; // read each render so a fresh sign-in is not asked for its PIN again
  if (session === undefined) return null;
  if (!session) return <SignIn />;
  if (session.pinCheck && !unlocked) return <Lock session={session} onUnlock={() => { sessionStorage.setItem(LOCK_KEY, '1'); bump((n) => n + 1); }} />;
  return <>{children}</>;
}

function SignIn() {
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [f, setF] = useState({ hotel: '', name: '', pin: '', setupToken: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/status').then((r) => r.json()).then((s) => { setNeedsSetup(s.needsSetup); if (s.hotel && s.hotel !== 'Hotel') setF((p) => ({ ...p, hotel: s.hotel })); })
      .catch(() => setNeedsSetup(null));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      const res = await fetch(needsSetup ? '/api/setup' : '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(f) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Could not sign in.');
      sessionStorage.setItem(LOCK_KEY, '1'); // before the session is saved, so the gate does not flash the PIN lock
      await setMeta('session', { token: body.token, user: body.user, hotel: body.hotel, pinCheck: await makePinCheck(f.pin) } satisfies Session);
      await setMeta('hotel', body.hotel);
      void syncNow();
    } catch (e2) {
      setErr(e2 instanceof TypeError ? 'No connection. You must be online the first time you sign in on a device.' : (e2 as Error).message);
    } finally { setBusy(false); }
  }

  return (
    <form className="app login" onSubmit={submit}>
      <h1 className="brand">HotelPulse</h1>
      {needsSetup === null && <p className="muted">Checking the server…</p>}
      <h2>{needsSetup ? 'Set up your hotel' : 'Sign in'}</h2>
      {err && <p className="errors" role="alert">{err}</p>}
      {needsSetup && <Field label="Hotel name"><input value={f.hotel} onChange={(e) => setF({ ...f, hotel: e.target.value })} /></Field>}
      {needsSetup && <Field label="Setup code" hint="From your installer or the server console."><input value={f.setupToken} onChange={(e) => setF({ ...f, setupToken: e.target.value })} autoComplete="off" /></Field>}
      <Field label={needsSetup ? 'Your name (you will be the owner)' : 'Your name'}><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="username" /></Field>
      <Field label="PIN" hint={needsSetup ? '4 to 8 digits. Do not share it.' : undefined}><input type="password" inputMode="numeric" value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value })} autoComplete="current-password" /></Field>
      <button className="btn primary block" disabled={busy}>{needsSetup ? 'Create hotel' : 'Sign in'}</button>
    </form>
  );
}

function Lock({ session, onUnlock }: { session: Session; onUnlock: () => void }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  async function go(e: React.FormEvent) {
    e.preventDefault();
    const pc = session.pinCheck!;
    if ((await pbkdf2(pin, pc.salt)) === pc.hash) onUnlock();
    else { setErr('Wrong PIN.'); setPin(''); }
  }
  async function signOut() { await setMeta('session', null); sessionStorage.removeItem(LOCK_KEY); }
  return (
    <form className="app login" onSubmit={go}>
      <h1 className="brand">HotelPulse</h1>
      <h2>Welcome back, {session.user.name}</h2>
      {err && <p className="errors" role="alert">{err}</p>}
      <Field label="PIN"><input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} autoFocus autoComplete="current-password" /></Field>
      <button className="btn primary block">Unlock</button>
      <button type="button" className="btn ghost block" onClick={signOut}>Not you? Sign out</button>
    </form>
  );
}

export async function signOut() {
  const s = (await db.meta.get('session'))?.v as Session | undefined;
  if (s) await fetch('/api/logout', { method: 'POST', headers: { authorization: `Bearer ${s.token}` } }).catch(() => {});
  await setMeta('session', null);
  sessionStorage.removeItem(LOCK_KEY);
}

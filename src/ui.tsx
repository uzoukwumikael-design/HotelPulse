import { useEffect, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getMeta, setMeta } from './db';
import { DEFAULT_TAX, type Block, type Role, type TaxConfig } from './domain';
import { getSyncState, subscribeSync, type SyncState } from './sync';

export function useSync(): SyncState {
  const [s, setS] = useState(getSyncState());
  useEffect(() => {
    const off = subscribeSync(setS);
    return () => {
      off();
    };
  }, []);
  return s;
}

export interface Settings {
  hotel: string;
  staff: string;
  role: Role;
  ownerPhone: string;
  publicUrl: string;
  retentionMonths: number;
}
export function useSettings(): Settings {
  const rows = useLiveQuery(() => db.meta.toArray(), []) ?? [];
  const get = (k: string, d: string) => (rows.find((r) => r.k === k)?.v as string) ?? d;
  const sess = rows.find((r) => r.k === 'session')?.v as { user?: { name: string; role: Role }; hotel?: string } | null | undefined;
  return {
    hotel: sess?.hotel ?? get('hotel', 'My Hotel'),
    staff: sess?.user?.name ?? 'Staff',
    role: sess?.user?.role ?? 'frontdesk',
    ownerPhone: get('ownerPhone', ''),
    publicUrl: get('publicUrl', '').replace(/\/$/, '') || location.origin,
    retentionMonths: Number(get('retentionMonths', '24')) || 24,
  };
}

export function useTax(): TaxConfig {
  const row = useLiveQuery(() => db.config.get('tax'), []) as TaxConfig | undefined;
  return row ?? { ...DEFAULT_TAX, updatedAt: 0 };
}
export function useBlocks(): Block[] {
  const rows = useLiveQuery(() => db.config.toArray(), []) ?? [];
  return rows.filter((r): r is Block => (r as Block).kind === 'block');
}

/** What the server can do (WhatsApp API, push). Cached so it is still known offline. */
export interface Caps { whatsappApi: boolean; push: boolean; sms: boolean; payments: boolean }
export function useCaps(): Caps {
  const [caps, setCaps] = useState<Caps>({ whatsappApi: false, push: false, sms: false, payments: false });
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const s = (await db.meta.get('session'))?.v as { token: string } | undefined;
        const r = await fetch('/api/me', { headers: { authorization: `Bearer ${s?.token ?? ''}` } });
        if (!r.ok) throw new Error();
        const j = await r.json();
        const c = { whatsappApi: !!j.whatsappApi, push: !!j.push, sms: !!j.sms, payments: !!j.payments };
        await setMeta('caps', c);
        if (live) setCaps(c);
      } catch {
        const c = await getMeta<Caps>('caps', { whatsappApi: false, push: false, sms: false, payments: false });
        if (live) setCaps(c);
      }
    })();
    return () => { live = false; };
  }, []);
  return caps;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="scrim" role="presentation" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="btn ghost" onClick={onClose} aria-label="Close">Close</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function ago(ts: number | null): string {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(ts).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' });
}

export function SyncPill() {
  const s = useSync();
  const label = !s.online
    ? `Offline · ${s.pending} waiting`
    : s.error
      ? `Sync problem · ${s.pending} waiting`
      : s.syncing
        ? 'Syncing…'
        : s.pending
          ? `${s.pending} waiting`
          : `Synced ${ago(s.lastSync)}`;
  const kind = !s.online ? 'warn' : s.error ? 'bad' : 'ok';
  return (
    <span className={`pill ${kind}`} role="status" aria-live="polite">
      {label}
    </span>
  );
}

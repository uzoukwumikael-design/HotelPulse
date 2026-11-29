import { db, getMeta, onLocalChange, setMeta, type TableName } from './db';

export interface SyncState {
  online: boolean;
  syncing: boolean;
  pending: number;
  lastSync: number | null;
  error: string | null;
}

let state: SyncState = { online: navigator.onLine, syncing: false, pending: 0, lastSync: null, error: null };
const subs = new Set<(s: SyncState) => void>();
const set = (patch: Partial<SyncState>) => {
  state = { ...state, ...patch };
  subs.forEach((f) => f(state));
};
export const getSyncState = () => state;
export const subscribeSync = (f: (s: SyncState) => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

const headers = async () => {
  const session = await getMeta<{ token: string } | null>('session', null);
  return { 'content-type': 'application/json', authorization: `Bearer ${session?.token ?? ''}` };
};

/** A 401 means the session ended (PIN changed, user disabled, or 30 days passed). Send the user back to sign in. */
const checkAuth = async (res: Response) => {
  if (res.status === 401) {
    await setMeta('session', null);
    throw new Error('signed out');
  }
};

let running = false;

/** Push queued changes, then pull everything newer than our cursor. Safe to call any time. */
export async function syncNow(): Promise<void> {
  if (running) return;
  running = true;
  set({ syncing: true, pending: await db.outbox.count() });
  try {
    // 1. push
    for (;;) {
      const batch = await db.outbox.orderBy('n').limit(100).toArray();
      if (batch.length === 0) break;
      const res = await fetch('/api/sync/push', {
        method: 'POST',
        headers: await headers(),
        body: JSON.stringify({ ops: batch.map(({ tbl, rec }) => ({ tbl, rec })) }),
      });
      await checkAuth(res);
      if (!res.ok) throw new Error(`push ${res.status}`);
      await db.outbox.bulkDelete(batch.map((b) => b.n as number));
    }
    // 2. pull (apply without re-queueing)
    for (;;) {
      const since = await getMeta<number>('since', 0);
      const res = await fetch(`/api/sync/pull?since=${since}`, { headers: await headers() });
      await checkAuth(res);
      if (!res.ok) throw new Error(`pull ${res.status}`);
      const { changes, cursor } = (await res.json()) as {
        changes: { tbl: TableName; rec: { id: string; updatedAt: number } }[];
        cursor: number;
      };
      for (const c of changes) {
        const local = await db.table(c.tbl).get(c.rec.id);
        // last writer wins per record; payments and charges are append-only so they never clash
        if (!local || local.updatedAt <= c.rec.updatedAt) await db.table(c.tbl).put(c.rec);
      }
      await setMeta('since', cursor);
      if (changes.length < 500) break;
    }
    set({ lastSync: Date.now(), error: null });
  } catch (e) {
    set({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    running = false;
    set({ syncing: false, pending: await db.outbox.count() });
  }
}

/** Sync on: start, reconnect, return to the app (iOS cannot sync in the background), every 20 s, after each local save. */
export function startSync() {
  const kick = () => void syncNow();
  window.addEventListener('online', () => {
    set({ online: true });
    kick();
  });
  window.addEventListener('offline', () => set({ online: false }));
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && kick());
  setInterval(() => navigator.onLine && kick(), 20_000);
  let t: ReturnType<typeof setTimeout> | undefined;
  onLocalChange(() => {
    void db.outbox.count().then((pending) => set({ pending }));
    clearTimeout(t);
    t = setTimeout(kick, 800);
  });
  kick();
}

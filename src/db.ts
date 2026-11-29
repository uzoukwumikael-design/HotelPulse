import Dexie, { type Table } from 'dexie';
import type { Block, Booking, Entry, Guest, Message, Room, Rule, Shift, TaxConfig } from './domain';

export type TableName = 'rooms' | 'guests' | 'bookings' | 'entries' | 'shifts' | 'messages' | 'rules' | 'config';
export interface OutboxItem {
  n?: number;
  tbl: TableName;
  rec: { id: string; updatedAt: number };
}

class HotelDB extends Dexie {
  rooms!: Table<Room, string>;
  guests!: Table<Guest, string>;
  bookings!: Table<Booking, string>;
  entries!: Table<Entry, string>;
  shifts!: Table<Shift, string>;
  messages!: Table<Message, string>;
  rules!: Table<Rule, string>;
  config!: Table<Block | TaxConfig, string>;
  outbox!: Table<OutboxItem, number>;
  meta!: Table<{ k: string; v: unknown }, string>;

  constructor() {
    super('hotelpulse');
    this.version(1).stores({
      rooms: 'id,number',
      guests: 'id,phone,name',
      bookings: 'id,roomId,status,checkIn,checkOut',
      entries: 'id,bookingId,day',
      shifts: 'id,day',
      messages: 'id,bookingId',
      outbox: '++n',
      meta: 'k',
    });
    this.version(2).stores({ rules: 'id' });
    this.version(3).stores({ config: 'id' });
  }
}

export const db = new HotelDB();

/** crypto.randomUUID only exists on secure origins; a hotel LAN server may be plain http. */
export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

const listeners = new Set<() => void>();
export const onLocalChange = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Every write goes to local storage first and to the outbox in the same transaction, so a power cut cannot lose it. */
export async function save<T extends { id: string; updatedAt: number }>(tbl: TableName, rec: T): Promise<T> {
  const stamped = { ...rec, updatedAt: Date.now() };
  await db.transaction('rw', [db.table(tbl), db.outbox], async () => {
    await db.table(tbl).put(stamped);
    await db.outbox.add({ tbl, rec: stamped });
  });
  listeners.forEach((f) => f());
  return stamped;
}

export async function getMeta<T>(k: string, fallback: T): Promise<T> {
  const row = await db.meta.get(k);
  return (row?.v as T) ?? fallback;
}
export const setMeta = (k: string, v: unknown) => db.meta.put({ k, v });

/** Optional starter rooms for a new hotel. Owner or manager presses a button; they are saved and synced like any room. */
export async function addDemoRooms() {
  const mk = (number: string, type: string, naira: number): Room => ({
    id: `room-${number}`, number, type, rate: naira * 100, status: 'clean', updatedAt: 0,
  });
  for (const r of [
    ...['101', '102', '103', '104', '105'].map((n) => mk(n, 'Standard', 25_000)),
    ...['201', '202', '203', '204'].map((n) => mk(n, 'Deluxe', 35_000)),
    ...['301', '302', '303'].map((n) => mk(n, 'Suite', 60_000)),
  ]) await save('rooms', r);
}

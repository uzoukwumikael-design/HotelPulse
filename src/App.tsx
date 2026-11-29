import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AuthGate, signOut, useSession } from './auth';
import { ChatsTab, useUnread } from './Chats';
import { db, save } from './db';
import { ROOM_STATUS_LABEL, balance, blocksAsBookings, findConflicts, naira, today, type Booking, type Role, type Room } from './domain';
import { BookingForm, RoomPanel } from './Panels';
import { CashTab, OwnerTab } from './Reports';
import { SyncPill, useBlocks, useSettings } from './ui';

type Tab = 'board' | 'today' | 'chats' | 'cash' | 'owner' | 'clean';

const TABS: Record<Role, [Tab, string][]> = {
  owner: [['board', 'Rooms'], ['today', 'Today'], ['chats', 'Chats'], ['cash', 'Cash'], ['owner', 'Owner']],
  manager: [['board', 'Rooms'], ['today', 'Today'], ['chats', 'Chats'], ['cash', 'Cash'], ['owner', 'Owner']],
  frontdesk: [['board', 'Rooms'], ['today', 'Today'], ['chats', 'Chats'], ['cash', 'Cash']],
  housekeeping: [['clean', 'Clean'], ['chats', 'Chats']],
};

export default function App() {
  const session = useSession();
  return (
    <AuthGate session={session}>
      <Shell />
    </AuthGate>
  );
}

function Shell() {
  const { role, hotel, staff } = useSettings();
  const tabs = TABS[role];
  const [tab, setTab] = useState<Tab>(tabs[0][0]);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [booking, setBooking] = useState<{ roomId?: string } | null>(null);
  const rooms = (useLiveQuery(() => db.rooms.orderBy('number').toArray(), []) ?? []).filter((r) => !r.retired);
  const unread = useUnread();
  const room = rooms.find((r) => r.id === roomId);
  const current = tabs.some(([t]) => t === tab) ? tab : tabs[0][0];
  const canBook = role !== 'housekeeping';

  return (
    <div className="app">
      <header>
        <div><strong className="brand">HotelPulse</strong><span className="hotel">{hotel}</span></div>
        <div className="row"><SyncPill /><button className="btn ghost small" onClick={() => void signOut()} aria-label={`Sign out ${staff}`}>Sign out</button></div>
      </header>
      <main>
        {current === 'board' && <Board rooms={rooms} onOpen={setRoomId} />}
        {current === 'today' && <Today rooms={rooms} onOpen={setRoomId} />}
        {current === 'chats' && <ChatsTab hideGuests={role === 'housekeeping'} />}
        {current === 'cash' && <CashTab />}
        {current === 'owner' && <OwnerTab />}
        {current === 'clean' && <Clean rooms={rooms} />}
      </main>
      <nav aria-label="Main">
        {tabs.map(([id, label]) => (
          <button key={id} className={current === id ? 'on' : ''} aria-current={current === id ? 'page' : undefined} onClick={() => setTab(id)}>
            {label}{id === 'chats' && unread > 0 && <span className="badge" aria-label={`${unread} unread`}>{unread}</span>}
          </button>
        ))}
        {canBook && <button className="add" onClick={() => setBooking({})}>+ Booking</button>}
      </nav>
      {room && !booking && canBook && <RoomPanel room={room} onClose={() => setRoomId(null)} onBook={(id) => { setRoomId(null); setBooking({ roomId: id }); }} />}
      {booking && <BookingForm roomId={booking.roomId} onClose={() => setBooking(null)} />}
    </div>
  );
}

function Clean({ rooms }: { rooms: Room[] }) {
  const todo = rooms.filter((r) => r.status === 'dirty');
  const done = rooms.filter((r) => r.status === 'clean');
  return (
    <section>
      <h2>Rooms to clean ({todo.length})</h2>
      {todo.length === 0 && <p className="muted">Nothing to clean right now.</p>}
      <ul className="plain">
        {todo.map((r) => (
          <li key={r.id} className="listrow big">
            <span><strong>Room {r.number}</strong> <span className="muted">{r.type}</span></span>
            <button className="btn primary" onClick={() => void save('rooms', { ...r, status: 'clean' })}>Done, mark clean</button>
          </li>
        ))}
      </ul>
      <h3>Ready ({done.length})</h3>
      <p className="muted">{done.map((r) => r.number).join(', ') || 'None yet'}</p>
    </section>
  );
}

function Board({ rooms, onOpen }: { rooms: Room[]; onOpen: (id: string) => void }) {
  const bookings = useLiveQuery(() => db.bookings.toArray(), []) ?? [];
  const guests = useLiveQuery(() => db.guests.toArray(), []) ?? [];
  const entries = useLiveQuery(() => db.entries.toArray(), []) ?? [];
  const blocks = useBlocks();
  const conflicts = findConflicts([...bookings, ...blocksAsBookings(blocks)]);
  const conflictRooms = new Set(conflicts.map(([a]) => a.roomId));
  return (
    <section>
      {rooms.length === 0 && <p className="card">No rooms yet. The owner can add rooms under Owner &gt; Hotel setup &gt; Rooms and prices.</p>}
      {conflicts.length > 0 && (
        <p className="errors" role="alert">
          Double booking: {conflicts.map(([a, b]) => `${rooms.find((r) => r.id === a.roomId)?.number} (${a.checkIn} and ${b.checkIn})`).join(', ')}. Move one guest to another room.
        </p>
      )}
      <div className="rooms">
        {rooms.map((r) => {
          const b = bookings.find((x) => x.roomId === r.id && x.status === 'in');
          const g = b && guests.find((x) => x.id === b.guestId);
          const bal = b ? balance(entries.filter((e) => e.bookingId === b.id)) : 0;
          return (
            <button key={r.id} className={`room s-${r.status}${conflictRooms.has(r.id) ? ' clash' : ''}`} onClick={() => onOpen(r.id)}
              aria-label={`Room ${r.number}, ${ROOM_STATUS_LABEL[r.status]}${g ? `, ${g.name}` : ''}${bal > 0 ? `, owes ${naira(bal)}` : ''}`}>
              <span className="num">{r.number}</span>
              <span className="st">{ROOM_STATUS_LABEL[r.status]}</span>
              {g && <span className="who">{g.name}</span>}
              {bal > 0 && <span className="owe">{naira(bal)}</span>}
            </button>
          );
        })}
      </div>
      <div className="legend" aria-hidden="true">
        {(['clean', 'dirty', 'occupied', 'ooo'] as const).map((s) => <span key={s} className={`dot s-${s}`}>{ROOM_STATUS_LABEL[s]}</span>)}
      </div>
    </section>
  );
}

function Today({ rooms, onOpen }: { rooms: Room[]; onOpen: (id: string) => void }) {
  const day = today();
  const bookings = useLiveQuery(() => db.bookings.toArray(), []) ?? [];
  const guests = useLiveQuery(() => db.guests.toArray(), []) ?? [];
  const entries = useLiveQuery(() => db.entries.toArray(), []) ?? [];
  const name = (b: Booking) => guests.find((g) => g.id === b.guestId)?.name ?? '…';
  const rn = (b: Booking) => rooms.find((r) => r.id === b.roomId)?.number ?? '?';
  const list = (title: string, items: Booking[], empty: string) => (
    <>
      <h3>{title} ({items.length})</h3>
      {items.length === 0 ? <p className="muted">{empty}</p> : (
        <ul className="plain">
          {items.map((b) => {
            const bal = balance(entries.filter((e) => e.bookingId === b.id));
            return (
              <li key={b.id}>
                <button className="row-btn" onClick={() => onOpen(b.roomId)}>
                  <span>Room {rn(b)} · {name(b)}</span>
                  <span className="muted">{b.checkIn} → {b.checkOut}{bal > 0 ? ` · owes ${naira(bal)}` : ''}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
  return (
    <section>
      {list('Arriving', bookings.filter((b) => b.status === 'reserved' && b.checkIn <= day), 'No arrivals waiting.')}
      {list('Due out', bookings.filter((b) => b.status === 'in' && b.checkOut <= day), 'Nobody due out.')}
      {list('In house', bookings.filter((b) => b.status === 'in' && b.checkOut > day), 'No other guests in house.')}
    </section>
  );
}

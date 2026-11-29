import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getMeta, save, setMeta, uid } from './db';
import type { Message } from './domain';
import { Modal, useSettings } from './ui';

const STAFF = 'staff';
const isChat = (m: Message) => m.channel === 'app' || m.channel === 'staff';
const readKey = (thread: string) => `read:${thread}`;

/** Number of unread messages from guests, for the tab badge. */
export function useUnread(): number {
  return (
    useLiveQuery(async () => {
      const msgs = (await db.messages.toArray()).filter((m) => m.channel === 'app' && m.direction === 'in');
      const reads = new Map((await db.meta.toArray()).filter((r) => r.k.startsWith('read:')).map((r) => [r.k.slice(5), r.v as number]));
      return msgs.filter((m) => m.updatedAt > (reads.get(m.bookingId) ?? 0)).length;
    }, []) ?? 0
  );
}

export function ChatsTab({ hideGuests }: { hideGuests?: boolean }) {
  const messages = useLiveQuery(() => db.messages.toArray(), []) ?? [];
  const bookings = useLiveQuery(() => db.bookings.toArray(), []) ?? [];
  const guests = useLiveQuery(() => db.guests.toArray(), []) ?? [];
  const rooms = useLiveQuery(() => db.rooms.toArray(), []) ?? [];
  const reads = useLiveQuery(() => db.meta.toArray(), []) ?? [];
  const [open, setOpen] = useState<string | null>(null);

  const chat = messages.filter(isChat);
  const lastRead = (t: string) => (reads.find((r) => r.k === readKey(t))?.v as number) ?? 0;
  const threadIds = [STAFF, ...(hideGuests ? [] : [...new Set(chat.filter((m) => m.channel === 'app').map((m) => m.bookingId))])];
  const rows = threadIds.map((id) => {
    const ms = chat.filter((m) => m.bookingId === id).sort((a, b) => a.updatedAt - b.updatedAt);
    const b = bookings.find((x) => x.id === id);
    const g = b && guests.find((x) => x.id === b.guestId);
    const r = b && rooms.find((x) => x.id === b.roomId);
    return {
      id,
      title: id === STAFF ? 'Staff chat' : `${g?.name ?? 'Guest'}${r ? ` · Room ${r.number}` : ''}`,
      last: ms.at(-1),
      unread: id === STAFF ? 0 : ms.filter((m) => m.direction === 'in' && m.updatedAt > lastRead(id)).length,
    };
  }).sort((a, b) => (b.last?.updatedAt ?? 0) - (a.last?.updatedAt ?? 0));

  return (
    <section>
      <h2>Chats</h2>
      {!hideGuests && <p className="muted">Guests message from the link you send them. Replies reach them while their page is open.</p>}
      <ul className="plain">
        {rows.map((r) => (
          <li key={r.id}>
            <button className="row-btn" onClick={() => setOpen(r.id)}>
              <span><strong>{r.title}</strong>{r.unread > 0 && <span className="badge">{r.unread} new</span>}</span>
              <span className="muted">{r.last ? `${r.last.author ?? (r.last.direction === 'in' ? 'Guest' : 'Staff')}: ${r.last.body.slice(0, 60)}` : 'No messages yet'}</span>
            </button>
          </li>
        ))}
      </ul>
      {open && <Thread id={open} title={rows.find((r) => r.id === open)?.title ?? ''} onClose={() => setOpen(null)} />}
    </section>
  );
}

function Thread({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const { staff } = useSettings();
  const msgs = (useLiveQuery(() => db.messages.where('bookingId').equals(id).toArray(), [id]) ?? [])
    .filter(isChat)
    .sort((a, b) => a.updatedAt - b.updatedAt);
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const newest = msgs.at(-1)?.updatedAt ?? 0;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
    void getMeta<number>(readKey(id), 0).then((r) => { if (newest > r) void setMeta(readKey(id), newest); });
  }, [newest, id]);

  async function send() {
    const body = text.trim();
    if (!body) return;
    setText('');
    const m: Message = {
      id: uid(), bookingId: id, channel: id === STAFF ? 'staff' : 'app', direction: 'out', author: staff, to: '', body, status: 'sent', updatedAt: 0,
    };
    await save('messages', m);
  }

  return (
    <Modal title={title} onClose={onClose}>
      <div className="chatlog" aria-live="polite">
        {msgs.length === 0 && <p className="muted">No messages yet.</p>}
        {msgs.map((m) => {
          const mine = m.direction === 'out';
          return (
            <div key={m.id} className={`bubble ${mine ? 'mine' : 'theirs'}`}>
              <small>{mine ? m.author ?? 'Staff' : m.author ?? 'Guest'} · {new Date(m.updatedAt).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}</small>
              <div>{m.body}</div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message" aria-label="Message" maxLength={1000} style={{ flex: 1 }} />
        <button className="btn primary">Send</button>
      </form>
    </Modal>
  );
}

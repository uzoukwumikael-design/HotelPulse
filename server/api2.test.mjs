import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';

let base, srv, cal, wa, owner, fd;
const waCalls = [];
let calText = '';
let waDelayMs = 0;

const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, body: parsed, headers: r.headers };
};

const room = { id: 'room-101', number: '101', type: 'Standard', rate: 2500000, status: 'clean', updatedAt: 10 };
const guest = { id: 'g1', name: 'Ada Obi', phone: '08031234567', idType: 'NIN', idNumber: '1', updatedAt: 10 };
const booking = { id: 'bk-1', roomId: 'room-101', guestId: 'g1', checkIn: '2026-12-01', checkOut: '2026-12-03', rate: 2500000, guests: 1, status: 'reserved', source: 'walkin', updatedAt: 10 };
const cancelled = { ...booking, id: 'bk-2', checkIn: '2026-12-10', checkOut: '2026-12-11', status: 'cancelled' };

beforeAll(async () => {
  cal = http.createServer((req, res) => res.end(calText));
  wa = http.createServer((req, res) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => {
      waCalls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(d) });
      const reply = () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ messages: [{ id: 'wamid.TEST' }] }));
      };
      if (waDelayMs) setTimeout(reply, waDelayMs); else reply();
    });
  });
  await Promise.all([cal, wa].map((s) => new Promise((r) => s.listen(0, r))));
  process.env.DB_FILE = ':memory:';
  process.env.SETUP_TOKEN = 'test-setup-code';
  process.env.ICAL_ALLOW_PRIVATE = '1';
  process.env.WHATSAPP_TOKEN = 'wa-token';
  process.env.WHATSAPP_PHONE_ID = '555';
  process.env.WHATSAPP_API_BASE = `http://127.0.0.1:${wa.address().port}`;
  process.env.WHATSAPP_TEMPLATES = JSON.stringify({ receipt: { name: 'payment_receipt', language: 'en', params: ['guest', 'amount'] } });
  process.env.PUSH_SUBJECT = 'https://hotel.test';
  srv = (await import('./index.mjs')).server;
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
  owner = (await call('/api/setup', { method: 'POST', body: { hotel: 'Test Hotel', name: 'Chioma', pin: '4821', setupToken: 'test-setup-code' } })).body.token;
  await call('/api/users', { method: 'POST', token: owner, body: { name: 'Emeka', role: 'frontdesk', pin: '1357' } });
  fd = (await call('/api/login', { method: 'POST', body: { name: 'Emeka', pin: '1357' } })).body.token;
  await call('/api/sync/push', { method: 'POST', token: owner, body: { ops: [{ tbl: 'rooms', rec: room }, { tbl: 'guests', rec: guest }, { tbl: 'bookings', rec: booking }, { tbl: 'bookings', rec: cancelled }] } });
});
afterAll(() => { srv.close(); cal.close(); wa.close(); });

describe('security headers', () => {
  it('are sent on API replies', async () => {
    const r = await call('/api/health');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
  });
});

describe('calendar export and import', () => {
  it('only owners and managers manage feeds', async () => {
    expect((await call('/api/ical', { token: fd })).status).toBe(403);
    expect((await call('/api/ical')).status).toBe(401);
  });
  it('exports a room calendar behind a secret address, without guest details or cancelled stays', async () => {
    const { token } = (await call('/api/ical', { token: owner })).body;
    expect(token).toMatch(/^[a-f0-9]{32}$/);
    const ok = await call(`/ical/${token}/room-101.ics`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toContain('text/calendar');
    expect(ok.body).toContain('DTSTART;VALUE=DATE:20261201');
    expect(ok.body).toContain('DTEND;VALUE=DATE:20261203');
    expect(ok.body).not.toContain('Ada');
    expect(ok.body).not.toContain('20261210');
    expect((await call(`/ical/${'0'.repeat(32)}/room-101.ics`)).status).toBe(404);
    expect((await call(`/ical/${token}/nope.ics`)).status).toBe(404);
  });
  it('imports blocks, updates them, and frees the room when an event disappears', async () => {
    expect((await call('/api/ical/feeds', { method: 'POST', token: owner, body: { name: 'Booking.com', roomId: 'room-101', url: 'ftp://x' } })).status).toBe(400);
    calText = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:ota-1\r\nDTSTART;VALUE=DATE:20261220\r\nDTEND;VALUE=DATE:20261222\r\nSUMMARY:CLOSED - Not available\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:ota-2\r\nDTSTART;VALUE=DATE:20261225\r\nDTEND;VALUE=DATE:20261226\r\nEND:VEVENT\r\nEND:VCALENDAR';
    const url = `http://127.0.0.1:${cal.address().port}/feed.ics`;
    expect((await call('/api/ical/feeds', { method: 'POST', token: owner, body: { name: 'Booking.com', roomId: 'room-101', url } })).status).toBe(200);
    const s1 = (await call('/api/ical/sync', { method: 'POST', token: owner })).body.results[0];
    expect(s1).toMatchObject({ ok: true, events: 2, changed: 2 });
    const pull = (await call('/api/sync/pull?since=0', { token: fd })).body.changes.filter((c) => c.tbl === 'config');
    expect(pull.map((c) => c.rec.start).sort()).toEqual(['2026-12-20', '2026-12-25']);
    // same feed again: nothing changes
    expect((await call('/api/ical/sync', { method: 'POST', token: owner })).body.results[0].changed).toBe(0);
    // one event removed upstream
    calText = calText.replace(/BEGIN:VEVENT\r\nUID:ota-2[\s\S]*?END:VEVENT\r\n/, '');
    expect((await call('/api/ical/sync', { method: 'POST', token: owner })).body.results[0].changed).toBe(1);
    const after = (await call('/api/sync/pull?since=0', { token: fd })).body.changes.filter((c) => c.tbl === 'config' && c.rec.start === '2026-12-25').pop();
    expect(after.rec.retired).toBe(true);
  });
  it('reports a broken feed without crashing', async () => {
    const feeds = (await call('/api/ical', { token: owner })).body.feeds;
    await call('/api/ical/feeds/remove', { method: 'POST', token: owner, body: { id: feeds[0].id } });
    await call('/api/ical/feeds', { method: 'POST', token: owner, body: { name: 'Dead', roomId: 'room-101', url: 'http://127.0.0.1:1/x.ics' } });
    const r = (await call('/api/ical/sync', { method: 'POST', token: owner })).body.results[0];
    expect(r.ok).toBe(false);
  });
  it('front desk cannot write config records', async () => {
    const tax = { id: 'tax', mode: 'inclusive', vatPct: 7.5, servicePct: 5, tin: 'TIN-1', updatedAt: 99 };
    const r = await call('/api/sync/push', { method: 'POST', token: fd, body: { ops: [{ tbl: 'config', rec: { ...tax, updatedAt: 98 } }] } });
    expect(r.body.denied).toBe(1);
    const o = await call('/api/sync/push', { method: 'POST', token: owner, body: { ops: [{ tbl: 'config', rec: tax }] } });
    expect(o.body.applied).toBe(1);
    const stored = (await call('/api/sync/pull?since=0', { token: owner })).body.changes.filter((c) => c.tbl === 'config' && c.rec.id === 'tax').pop().rec;
    expect(stored).toMatchObject({ mode: 'inclusive', vatPct: 7.5, servicePct: 5, tin: 'TIN-1' });
  });
});

describe('WhatsApp Cloud API channel', () => {
  it('sends a queued template through the Graph API and records the result', async () => {
    const msg = { id: 'm1', bookingId: 'bk-1', channel: 'wa-api', direction: 'out', kind: 'receipt', params: { guest: 'Ada', amount: '₦25,000' }, to: '2348031234567', body: 'receipt', status: 'queued', author: 'Emeka', updatedAt: 100 };
    const r = await call('/api/sync/push', { method: 'POST', token: fd, body: { ops: [{ tbl: 'messages', rec: msg }] } });
    expect(r.body.applied).toBe(1);
    expect(waCalls).toHaveLength(1);
    expect(waCalls[0].url).toBe('/v26.0/555/messages');
    expect(waCalls[0].auth).toBe('Bearer wa-token');
    expect(waCalls[0].body.template.name).toBe('payment_receipt');
    const stored = (await call('/api/sync/pull?since=0', { token: owner })).body.changes.filter((c) => c.tbl === 'messages' && c.rec.id === 'm1').pop();
    expect(stored.rec.status).toBe('sent');
  });
  it('sends once when the same queued message is pushed twice at the same time', async () => {
    const msg = { id: 'm-dup', bookingId: 'bk-1', channel: 'wa-api', direction: 'out', kind: 'receipt', params: { guest: 'Ada', amount: '₦25,000' }, to: '2348031234567', body: 'receipt', status: 'queued', author: 'Emeka', updatedAt: 200 };
    // Slow provider response so the duplicate request arrives while the first send is still in flight.
    waDelayMs = 120;
    const before = waCalls.length;
    const [a, b] = await Promise.all([
      call('/api/sync/push', { method: 'POST', token: fd, body: { ops: [{ tbl: 'messages', rec: msg }] } }),
      call('/api/sync/push', { method: 'POST', token: fd, body: { ops: [{ tbl: 'messages', rec: msg }] } }),
    ]);
    waDelayMs = 0;
    expect(waCalls.length - before).toBe(1);
    expect(a.body.applied + b.body.applied).toBe(1);
    expect(a.body.stale + b.body.stale).toBe(1);
    const stored = (await call('/api/sync/pull?since=0', { token: owner })).body.changes.filter((c) => c.tbl === 'messages' && c.rec.id === 'm-dup').pop();
    expect(stored.rec.status).toBe('sent');
  });
  it('marks the message failed when no template exists for the kind', async () => {
    const msg = { id: 'm2', bookingId: 'bk-1', channel: 'wa-api', direction: 'out', kind: 'unknown', params: {}, to: '2348031234567', body: 'x', status: 'queued', author: 'Emeka', updatedAt: 100 };
    await call('/api/sync/push', { method: 'POST', token: fd, body: { ops: [{ tbl: 'messages', rec: msg }] } });
    const stored = (await call('/api/sync/pull?since=0', { token: owner })).body.changes.filter((c) => c.tbl === 'messages' && c.rec.id === 'm2').pop();
    expect(stored.rec.status).toBe('failed');
    expect(stored.rec.detail).toMatch(/template/);
  });
});

describe('web push registration', () => {
  const { publicKey } = (() => { const e = crypto.createECDH('prime256v1'); e.generateKeys(); return { publicKey: e.getPublicKey().toString('base64url') }; })();
  const sub = { endpoint: 'https://push.example.net/abc', keys: { p256dh: publicKey, auth: crypto.randomBytes(16).toString('base64url') } };
  it('offers a key once the server has a real https subject', async () => {
    const k = (await call('/api/push/key', { token: fd })).body;
    expect(k.enabled).toBe(true);
    expect(k.key).toMatch(/^[\w-]{80,}$/);
  });
  it('stores and removes subscriptions, rejecting junk', async () => {
    expect((await call('/api/push/subscribe', { method: 'POST', token: fd, body: { endpoint: 'http://insecure', keys: {} } })).status).toBe(400);
    expect((await call('/api/push/subscribe', { method: 'POST', token: fd, body: sub })).status).toBe(200);
    expect((await call('/api/push/unsubscribe', { method: 'POST', token: fd, body: { endpoint: sub.endpoint } })).status).toBe(200);
  });
});

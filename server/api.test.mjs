import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';

let base, fake, srv, fakeBase;
const paid = {}; // reference -> amount, recorded by the fake Paystack
let verifyAmountOverride = null;

const call = async (path, { method = 'GET', body, token, raw, headers = {} } = {}) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

beforeAll(async () => {
  fake = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/transaction/initialize') {
        const b = JSON.parse(data);
        paid[b.reference] = Number(b.amount);
        return res.end(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.test/' + b.reference, reference: b.reference } }));
      }
      const m = req.url.match(/^\/transaction\/verify\/(.+)$/);
      if (m) return res.end(JSON.stringify({ status: true, data: { status: 'success', amount: verifyAmountOverride ?? paid[m[1]] } }));
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise((r) => fake.listen(0, r));
  fakeBase = `http://127.0.0.1:${fake.address().port}`;
  process.env.DB_FILE = ':memory:';
  process.env.SETUP_TOKEN = 'test-setup-code';
  process.env.PAYSTACK_SECRET = 'sk_test_secret';
  process.env.PAYSTACK_BASE = fakeBase;
  process.env.PUBLIC_URL = 'https://hotel.test';
  srv = (await import('./index.mjs')).server;
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
afterAll(() => { srv.close(); fake.close(); });

const room = { id: 'room-101', number: '101', type: 'Standard', rate: 2500000, status: 'dirty', updatedAt: 10 };
const guest = { id: 'g1', name: 'Ada Obi', phone: '08031234567', idType: 'NIN', idNumber: '12345678901', updatedAt: 10 };
const token = 'a'.repeat(32);
const booking = { id: 'bk123456-aaaa', roomId: 'room-101', guestId: 'g1', checkIn: '2026-12-01', checkOut: '2026-12-02', rate: 2500000, guests: 1, status: 'in', source: 'walkin', guestToken: token, updatedAt: 10 };
const charge = { id: 'e1', bookingId: booking.id, kind: 'charge', label: 'Room', amount: 2500000, by: 't', day: '2026-12-01', updatedAt: 10 };

let owner, fd, hk;

describe('setup and login', () => {
  it('requires the one-time setup code once, then logs in', async () => {
    expect((await call('/api/status')).body.needsSetup).toBe(true);
    const wrong = await call('/api/setup', { method: 'POST', body: { hotel: 'Test Hotel', name: 'Chioma', pin: '4821', setupToken: 'not-the-code' } });
    expect(wrong.status).toBe(403);
    expect((await call('/api/status')).body.needsSetup).toBe(true);
    const s = await call('/api/setup', { method: 'POST', body: { hotel: 'Test Hotel', name: 'Chioma', pin: '4821', setupToken: 'test-setup-code' } });
    expect(s.status).toBe(200);
    owner = s.body.token;
    expect((await call('/api/setup', { method: 'POST', body: { name: 'x', pin: '1234', setupToken: 'test-setup-code' } })).status).toBe(409);
    expect((await call('/api/login', { method: 'POST', body: { name: 'Chioma', pin: '0000' } })).status).toBe(401);
    expect((await call('/api/login', { method: 'POST', body: { name: 'chioma', pin: '4821' } })).status).toBe(200);
    expect((await call('/api/me')).status).toBe(401);
  });
  it('lets the owner add staff, and only staff with a valid PIN', async () => {
    expect((await call('/api/users', { method: 'POST', token: owner, body: { name: 'Emeka', role: 'frontdesk', pin: '12' } })).status).toBe(400);
    expect((await call('/api/users', { method: 'POST', token: owner, body: { name: 'Emeka', role: 'frontdesk', pin: '1357' } })).status).toBe(200);
    expect((await call('/api/users', { method: 'POST', token: owner, body: { name: 'Ify', role: 'housekeeping', pin: '2468' } })).status).toBe(200);
    fd = (await call('/api/login', { method: 'POST', body: { name: 'Emeka', pin: '1357' } })).body.token;
    hk = (await call('/api/login', { method: 'POST', body: { name: 'Ify', pin: '2468' } })).body.token;
    expect((await call('/api/users', { token: fd })).status).toBe(403);
  });
  it('locks out repeated wrong PINs', async () => {
    let last;
    for (let i = 0; i < 8; i++) last = await call('/api/login', { method: 'POST', body: { name: 'Ify', pin: '9999' } });
    expect(last.status).toBe(429);
  });
  it('a disabled user loses access at once', async () => {
    await call('/api/users', { method: 'POST', token: owner, body: { name: 'Temp', role: 'frontdesk', pin: '1111' } });
    const t = (await call('/api/login', { method: 'POST', body: { name: 'Temp', pin: '1111' } })).body.token;
    expect((await call('/api/me', { token: t })).status).toBe(200);
    await call('/api/users/disable', { method: 'POST', token: owner, body: { name: 'Temp' } });
    expect((await call('/api/me', { token: t })).status).toBe(401);
  });
});

describe('role enforcement on sync', () => {
  it('owner pushes data; front desk cannot change prices; housekeeping is limited', async () => {
    const push = (token, ops) => call('/api/sync/push', { method: 'POST', token, body: { ops } });
    expect((await push(owner, [{ tbl: 'rooms', rec: room }, { tbl: 'guests', rec: guest }, { tbl: 'bookings', rec: booking }, { tbl: 'entries', rec: charge }])).body.applied).toBe(4);
    expect((await push(fd, [{ tbl: 'rooms', rec: { ...room, rate: 1, updatedAt: 20 } }])).body.denied).toBe(1);
    expect((await push(fd, [{ tbl: 'rooms', rec: { ...room, status: 'clean', updatedAt: 20 } }])).body.applied).toBe(1);
    expect((await push(hk, [{ tbl: 'guests', rec: { ...guest, name: 'X', updatedAt: 30 } }])).body.denied).toBe(1);
    expect((await push(hk, [{ tbl: 'rooms', rec: { ...room, status: 'dirty', updatedAt: 40 } }])).body.applied).toBe(1);
    expect((await push(fd, [{ tbl: 'entries', rec: { ...charge, amount: 1, updatedAt: 50 } }])).body.denied).toBe(1);
  });
  it('housekeeping pull hides guests and money', async () => {
    const tables = (r) => new Set(r.body.changes.map((c) => c.tbl));
    expect([...tables(await call('/api/sync/pull?since=0', { token: hk }))]).toEqual(['rooms']);
    expect(tables(await call('/api/sync/pull?since=0', { token: fd })).has('guests')).toBe(true);
  });
  it('rejects malformed records, bad money and dangling references, storing nothing', async () => {
    const push = (token, ops) => call('/api/sync/push', { method: 'POST', token, body: { ops } });
    const bad = [
      { tbl: 'entries', rec: { ...charge, id: 'bad-negative', amount: -100, updatedAt: 60 } },
      { tbl: 'entries', rec: { ...charge, id: 'bad-zero', amount: 0, updatedAt: 60 } },
      { tbl: 'entries', rec: { ...charge, id: 'bad-float', amount: 10.5, updatedAt: 60 } },
      { tbl: 'entries', rec: { ...charge, id: 'bad-kind', kind: 'refund', updatedAt: 60 } },
      { tbl: 'entries', rec: { ...charge, id: 'bad-payment-method', kind: 'payment', method: 'crypto', updatedAt: 60 } },
      { tbl: 'entries', rec: { ...charge, id: 'bad-booking', bookingId: 'no-such-booking', updatedAt: 60 } },
      { tbl: 'entries', rec: { ...charge, id: 'bad-day', day: '2026-02-30', updatedAt: 60 } },
      { tbl: 'rooms', rec: { ...room, id: 'bad-rate', number: '102', rate: -5, updatedAt: 60 } },
      { tbl: 'rooms', rec: { ...room, id: 'bad-status', number: '103', status: 'haunted', updatedAt: 60 } },
      { tbl: 'bookings', rec: { ...booking, id: 'bad-dates', checkIn: '2026-12-02', checkOut: '2026-12-02', updatedAt: 60 } },
      { tbl: 'bookings', rec: { ...booking, id: 'bad-guest', guestId: 'nobody', updatedAt: 60 } },
      { tbl: 'messages', rec: { id: 'bad-msg', bookingId: booking.id, channel: 'sms', to: 'abc', body: 'hi', status: 'queued', updatedAt: 60 } },
      { tbl: 'messages', rec: { id: 'bad-msg2', bookingId: booking.id, channel: 'carrier-pigeon', to: '2348031234567', body: 'hi', status: 'queued', updatedAt: 60 } },
      { tbl: 'config', rec: { id: 'block-1', kind: 'block', roomId: room.id, start: '2026-12-01', end: '2026-12-02', source: 'x', summary: 'x', updatedAt: 60 } },
    ];
    const r = await push(owner, bad);
    expect(r.body.invalid).toBe(bad.length);
    expect(r.body.applied).toBe(0);
    const pulled = (await call('/api/sync/pull?since=0', { token: owner })).body.changes;
    expect(pulled.some((c) => /^bad-/.test(c.rec.id))).toBe(false);
  });
  it('sanitises extra fields and treats an identical retry as stale, not a second write', async () => {
    const push = (token, ops) => call('/api/sync/push', { method: 'POST', token, body: { ops } });
    const op = { tbl: 'rooms', rec: { ...room, status: 'clean', junk: 'drop-me', updatedAt: 70 } };
    const first = await push(owner, [op, op]);
    expect(first.body).toMatchObject({ applied: 1, stale: 1, invalid: 0, denied: 0 });
    const stored = (await call('/api/sync/pull?since=0', { token: owner })).body.changes.filter((c) => c.tbl === 'rooms' && c.rec.id === room.id).pop().rec;
    expect(stored.status).toBe('clean');
    expect(stored.junk).toBeUndefined();
    expect((await push(owner, [op])).body.stale).toBe(1);
    expect((await push(owner, [{ tbl: 'rooms', rec: { ...op.rec, status: 'dirty', updatedAt: 69 } }])).body.stale).toBe(1);
    expect((await push(owner, [{ tbl: 'rooms', rec: { ...op.rec, status: 'dirty', updatedAt: 71 } }])).body.applied).toBe(1);
  });
});

describe('guest page', () => {
  it('shows only the guest\'s own stay and rejects bad tokens', async () => {
    const g = await call(`/api/guest/${token}`);
    expect(g.status).toBe(200);
    expect(g.body).toMatchObject({ hotel: 'Test Hotel', name: 'Ada', room: '101', balance: 2500000, canPay: true });
    expect(JSON.stringify(g.body)).not.toContain('12345678901');
    expect((await call(`/api/guest/${'b'.repeat(32)}`)).status).toBe(404);
    expect((await call('/api/guest/zzz')).status).not.toBe(200);
  });
  it('carries guest messages to staff and staff replies back', async () => {
    expect((await call(`/api/guest/${token}/message`, { method: 'POST', body: { body: 'Is breakfast included?' } })).status).toBe(200);
    const pulled = await call('/api/sync/pull?since=0', { token: fd });
    expect(pulled.body.changes.some((c) => c.tbl === 'messages' && c.rec.direction === 'in' && c.rec.body === 'Is breakfast included?')).toBe(true);
    await call('/api/sync/push', { method: 'POST', token: fd, body: { ops: [{ tbl: 'messages', rec: { id: 'm-out', bookingId: booking.id, channel: 'app', direction: 'out', author: 'Emeka', to: '', body: 'Yes, 7 to 10am.', status: 'sent', updatedAt: Date.now() + 5 } }] } });
    const g = await call(`/api/guest/${token}`);
    expect(g.body.messages.map((m) => m.direction)).toEqual(['in', 'out']);
  });
});

describe('paystack', () => {
  let reference;
  const webhook = (event, secret = 'sk_test_secret') => {
    const raw = JSON.stringify(event);
    return call('/api/paystack/webhook', { method: 'POST', raw, headers: { 'x-paystack-signature': crypto.createHmac('sha512', secret).update(raw).digest('hex') } });
  };
  it('creates a link for the exact balance in kobo', async () => {
    const r = await call(`/api/guest/${token}/pay`, { method: 'POST' });
    expect(r.status).toBe(200);
    reference = r.body.url.split('/').pop();
    expect(paid[reference]).toBe(2500000);
  });
  it('rejects a forged webhook', async () => {
    expect((await webhook({ event: 'charge.success', data: { reference } }, 'wrong')).status).toBe(401);
  });
  it('does not credit when Paystack reports a different amount', async () => {
    verifyAmountOverride = 100;
    expect((await webhook({ event: 'charge.success', data: { reference } })).body.result).toBe('mismatch');
    verifyAmountOverride = null;
  });
  it('credits once, even if the webhook is delivered twice', async () => {
    expect((await webhook({ event: 'charge.success', data: { reference } })).body.result).toBe('credited');
    expect((await webhook({ event: 'charge.success', data: { reference } })).body.result).toBe('ignored');
    const g = await call(`/api/guest/${token}`);
    expect(g.body.balance).toBe(0);
    const entries = (await call('/api/sync/pull?since=0', { token: owner })).body.changes.filter((c) => c.tbl === 'entries' && c.rec.id === `pay-${reference}`);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.at(-1).rec).toMatchObject({ kind: 'payment', method: 'online', amount: 2500000 });
  });
  it('ignores references we never issued', async () => {
    expect((await webhook({ event: 'charge.success', data: { reference: 'hp_unknown' } })).body.result).toBe('ignored');
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let base, srv, owner, fd, hk;
const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const push = (token, ...ops) => call('/api/sync/push', { method: 'POST', token, body: { ops } });
const log = async (qs = '') => (await call('/api/audit' + qs, { token: owner })).body.rows;

const room = { id: 'r1', number: '101', type: 'Std', rate: 2500000, status: 'clean', updatedAt: 10 };
const guest = { id: 'g1', name: 'Ada', phone: '08031234567', idType: 'NIN', idNumber: '1', updatedAt: 10 };
const bk = { id: 'bk1', roomId: 'r1', guestId: 'g1', checkIn: '2026-11-28', checkOut: '2026-11-29', rate: 2500000, guests: 1, status: 'reserved', source: 'walkin', updatedAt: 10 };
const lagosToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
const pay = { id: 'e1', bookingId: 'bk1', kind: 'payment', method: 'cash', label: 'Payment', amount: 1000000, by: 'Emeka', day: lagosToday, updatedAt: 20 };

beforeAll(async () => {
  process.env.DB_FILE = ':memory:';
  process.env.SETUP_TOKEN = 'test-setup-code';
  process.env.PUSH_SUBJECT = '';
  srv = (await import('./index.mjs')).server;
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
  owner = (await call('/api/setup', { method: 'POST', body: { hotel: 'Imo Grand', name: 'Chioma', pin: '4821', setupToken: 'test-setup-code' } })).body.token;
  await call('/api/users', { method: 'POST', token: owner, body: { name: 'Emeka', role: 'frontdesk', pin: '1357' } });
  await call('/api/users', { method: 'POST', token: owner, body: { name: 'Ify', role: 'housekeeping', pin: '2468' } });
  fd = (await call('/api/login', { method: 'POST', body: { name: 'Emeka', pin: '1357' } })).body.token;
  hk = (await call('/api/login', { method: 'POST', body: { name: 'Ify', pin: '2468' } })).body.token;
  await push(owner, { tbl: 'rooms', rec: room }, { tbl: 'guests', rec: guest }, { tbl: 'bookings', rec: bk });
});
afterAll(() => srv.close());

describe('activity log', () => {
  it('is visible to owner and manager only', async () => {
    expect((await call('/api/audit', { token: fd })).status).toBe(403);
    expect((await call('/api/audit', { token: hk })).status).toBe(403);
    expect((await call('/api/audit')).status).toBe(401);
  });
  it('records who took a payment and when the device made it', async () => {
    await push(fd, { tbl: 'entries', rec: pay });
    const top = (await log())[0];
    expect(top).toMatchObject({ user: 'Emeka', role: 'frontdesk', action: 'payment', device_time: 20 });
    expect(top.text).toBe('Emeka recorded cash payment ₦10,000 for room 101.');
  });
  it('records an owner editing a payment, and blocks and records a front-desk edit', async () => {
    await push(owner, { tbl: 'entries', rec: { ...pay, amount: 500000, updatedAt: 30 } });
    expect((await log())[0].text).toContain('changed a payment on room 101 from ₦10,000');
    const r = await push(fd, { tbl: 'entries', rec: { ...pay, amount: 1, updatedAt: 40 } });
    expect(r.body.denied).toBe(1);
    expect((await log())[0]).toMatchObject({ action: 'blocked', user: 'Emeka' });
  });
  it('records check-in, price changes, failed sign-ins and staff changes, but not room cleaning', async () => {
    await push(fd, { tbl: 'bookings', rec: { ...bk, status: 'in', updatedAt: 50 } });
    await push(hk, { tbl: 'rooms', rec: { ...room, status: 'dirty', updatedAt: 60 } });
    await push(owner, { tbl: 'rooms', rec: { ...room, rate: 3000000, updatedAt: 70 } });
    await call('/api/login', { method: 'POST', body: { name: 'Emeka', pin: '0000' } });
    await call('/api/users/disable', { method: 'POST', token: owner, body: { name: 'Ify' } });
    const actions = (await log()).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['stay', 'price', 'login-failed', 'staff']));
    expect((await log()).some((r) => /dirty|clean/.test(r.text))).toBe(false);
    expect((await log('?action=price')).every((r) => r.action === 'price')).toBe(true);
  });
  it('cannot be changed through the sync API', async () => {
    const r = await push(owner, { tbl: 'audit', rec: { id: 'x', updatedAt: 1 } });
    expect(r.body.invalid).toBe(1);
  });
});

describe('daily summary', () => {
  it('belongs to the owner and validates input', async () => {
    expect((await call('/api/summary', { token: fd })).status).toBe(403);
    expect((await call('/api/summary', { method: 'POST', token: owner, body: { enabled: true, via: 'sms', phone: '123', at: '21:00' } })).status).toBe(400);
    expect((await call('/api/summary', { method: 'POST', token: owner, body: { enabled: true, via: 'sms', phone: '2348031234567', at: '25:99' } })).status).toBe(200);
    expect((await call('/api/summary', { token: owner })).body).toMatchObject({ enabled: true, via: 'sms', at: '21:00' }); // bad time falls back
  });
  it('builds and sends a test summary (SMS logged without a provider key)', async () => {
    const r = (await call('/api/summary/test', { method: 'POST', token: owner })).body;
    expect(r.summary.occupied).toBe(1);
    expect(r.summary.collected).toBe(500000); // payment was edited down to ₦5,000, and only today's payments count
    expect(r.result.status).toBe('sent-dev');
    expect(r.text).toContain('Imo Grand');
    expect(r.text).not.toContain('₦');
    expect((await log())[0].action).toBe('summary');
  });
});

// First-run setup hardening: one-time setup code, atomic owner creation under concurrency, rate limiting.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let srv, base;

const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

beforeAll(async () => {
  process.env.DB_FILE = ':memory:';
  process.env.SETUP_TOKEN = 'setup-test-code';
  process.env.PUSH_SUBJECT = '';
  srv = (await import('./index.mjs')).server;
  await new Promise((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

afterAll(async () => {
  await new Promise((r) => srv.close(r));
});

describe('first-run setup', () => {
  it('refuses a wrong or missing setup code and leaves the hotel unconfigured', async () => {
    expect((await call('/api/status')).body.needsSetup).toBe(true);
    expect((await call('/api/setup', { method: 'POST', body: { hotel: 'Imo Grand', name: 'Chioma', pin: '4821' } })).status).toBe(403);
    expect((await call('/api/setup', { method: 'POST', body: { hotel: 'Imo Grand', name: 'Chioma', pin: '4821', setupToken: 'wrong-code' } })).status).toBe(403);
    expect((await call('/api/status')).body.needsSetup).toBe(true);
  });

  it('rejects invalid owner details even with the right setup code', async () => {
    const r = await call('/api/setup', { method: 'POST', body: { hotel: 'Imo Grand', name: 'Chioma', pin: '12', setupToken: 'setup-test-code' } });
    expect(r.status).toBe(400);
    expect((await call('/api/status')).body.needsSetup).toBe(true);
    const r2 = await call('/api/setup', { method: 'POST', body: { hotel: 'Imo Grand', name: '   ', pin: '4821', setupToken: 'setup-test-code' } });
    expect(r2.status).toBe(400);
    expect((await call('/api/status')).body.needsSetup).toBe(true);
  });

  it('creates exactly one owner when two setup requests race', async () => {
    const body = { hotel: 'Imo Grand', name: 'Chioma', pin: '4821', setupToken: 'setup-test-code' };
    const [a, b] = await Promise.all([
      call('/api/setup', { method: 'POST', body }),
      call('/api/setup', { method: 'POST', body }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? a.body : b.body;
    expect(winner.user).toEqual({ name: 'Chioma', role: 'owner' });
    expect((await call('/api/status')).body).toMatchObject({ needsSetup: false, hotel: 'Imo Grand' });
    const audit = await call('/api/audit', { token: winner.token });
    const setups = audit.body.rows.filter((r) => r.action === 'setup');
    expect(setups).toHaveLength(1);
    expect((await call('/api/login', { method: 'POST', body: { name: 'Chioma', pin: '4821' } })).status).toBe(200);
  });

  it('rate limits repeated setup attempts after ten tries per ten minutes', async () => {
    const body = { hotel: 'Another Hotel', name: 'Mallory', pin: '1111', setupToken: 'setup-test-code' };
    // Six attempts were already used by the tests above (2 + 2 + 2); four more are allowed.
    for (let i = 0; i < 4; i++) {
      expect((await call('/api/setup', { method: 'POST', body })).status).toBe(409);
    }
    const limited = await call('/api/setup', { method: 'POST', body });
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatch(/Too many/i);
  });
});

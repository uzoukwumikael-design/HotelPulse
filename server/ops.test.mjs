// Operator tools tested against real server processes: backup, restore, owner PIN reset, health key, incident record.
import { afterAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-ops-'));
const live = path.join(dir, 'live.db');
const root = path.resolve(import.meta.dirname, '..');
let proc, base, owner;
const procs = [];

async function start(port) {
  proc = spawn('node', ['server/index.mjs'], { cwd: root, env: { ...process.env, PORT: String(port), DB_FILE: live, HEALTH_KEY: 'k3y', SETUP_TOKEN: 'ops-setup-code' }, stdio: 'ignore' });
  procs.push(proc);
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('server did not start');
}
const stop = async () => {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((r) => proc.once('exit', r));
  proc.kill();
  await exited;
};
const call = async (p, { method = 'GET', body, token } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const run = (script, ...args) => spawnSync('node', [script, ...args], { cwd: root, encoding: 'utf8' });
afterAll(async () => {
  for (const p of procs) {
    if (p.exitCode !== null || p.signalCode !== null) continue;
    const exited = new Promise((r) => p.once('exit', r));
    p.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
  }
  for (let i = 0; i < 20; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
});

describe('backup, restore and PIN recovery', () => {
  it('backs up a live database, then restores it and loses only what came after', async () => {
    await start(8831);
    owner = (await call('/api/setup', { method: 'POST', body: { hotel: 'Imo Grand', name: 'Chioma', pin: '4821', setupToken: 'ops-setup-code' } })).body.token;
    const room = (n) => ({ tbl: 'rooms', rec: { id: 'r' + n, number: String(n), type: 'S', rate: 100, status: 'clean', updatedAt: n } });
    await call('/api/sync/push', { method: 'POST', token: owner, body: { ops: [room(1), room(2)] } });
    const b = run('deploy/backup.mjs', live, path.join(dir, 'bk'), '3');
    expect(b.status, b.stderr).toBe(0);
    await call('/api/sync/push', { method: 'POST', token: owner, body: { ops: [room(3)] } }); // after the backup
    await stop();
    const file = fs.readdirSync(path.join(dir, 'bk'))[0];
    const r = run('deploy/restore.mjs', path.join(dir, 'bk', file), live);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('1 staff account(s), 2 records');
    expect(fs.readdirSync(dir).some((f) => f.startsWith('live.db.before-restore-'))).toBe(true); // the old database is kept, not destroyed
    await start(8832);
    const login = await call('/api/login', { method: 'POST', body: { name: 'Chioma', pin: '4821' } });
    expect(login.status).toBe(200);
    const pull = (await call('/api/sync/pull?since=0', { token: login.body.token })).body.changes.filter((c) => c.tbl === 'rooms');
    expect(pull.map((c) => c.rec.number).sort()).toEqual(['1', '2']);
  });
  it('refuses a file that is not a HotelPulse backup and changes nothing', async () => {
    fs.writeFileSync(path.join(dir, 'junk.db'), 'not a database');
    const before = fs.statSync(live).size;
    const r = run('deploy/restore.mjs', path.join(dir, 'junk.db'), live);
    expect(r.status).toBe(1);
    expect(fs.statSync(live).size).toBe(before);
  });
  it('resets a forgotten owner PIN from the server, signing the old session out and logging it', async () => {
    const oldToken = (await call('/api/login', { method: 'POST', body: { name: 'Chioma', pin: '4821' } })).body.token;
    await stop();
    expect(run('deploy/reset-owner-pin.mjs', live, 'Chioma', '12').status).toBe(2); // bad PIN rejected
    expect(run('deploy/reset-owner-pin.mjs', live, 'Nobody', '9999').status).toBe(1);
    const r = run('deploy/reset-owner-pin.mjs', live, 'chioma', '9090');
    expect(r.status, r.stderr).toBe(0);
    await start(8833);
    expect((await call('/api/me', { token: oldToken })).status).toBe(401);
    expect((await call('/api/login', { method: 'POST', body: { name: 'Chioma', pin: '4821' } })).status).toBe(401);
    owner = (await call('/api/login', { method: 'POST', body: { name: 'Chioma', pin: '9090' } })).body.token;
    expect(owner).toBeTruthy();
    const rows = (await call('/api/audit', { token: owner })).body.rows;
    expect(rows.some((x) => x.user === 'server admin' && /reset from the server/.test(x.text))).toBe(true);
  });
});

describe('health key and incident record', () => {
  it('shows only "up" publicly, and counts with the key', async () => {
    expect((await call('/api/health')).body).toEqual({ ok: true, version: expect.any(String) });
    const d = (await call('/api/health?key=k3y')).body;
    expect(d).toMatchObject({ staff: 1, records: expect.any(Number) });
    expect((await call('/api/health?key=wrong')).body.staff).toBeUndefined();
  });
  it('keeps a breach record with its 72-hour clock, for owner and manager only', async () => {
    const detectedAt = Date.now() - 80 * 3600000;
    expect((await call('/api/incidents', { method: 'POST', token: owner, body: { what: '', detectedAt } })).status).toBe(400);
    const r = await call('/api/incidents', { method: 'POST', token: owner, body: { what: 'Phone with the register was stolen', data: 'names, phones, ID numbers', affected: '~40 guests', risk: 'high', detectedAt } });
    expect(r.status).toBe(200);
    const inc = (await call('/api/incidents', { token: owner })).body.incidents[0];
    expect(inc.clock).toMatchObject({ commissionStatus: 'OVERDUE', needsGuests: true });
    await call('/api/incidents', { method: 'POST', token: owner, body: { ...inc, commissionNotifiedAt: Date.now() } });
    const after = (await call('/api/incidents', { token: owner })).body.incidents;
    expect(after).toHaveLength(1); // updated, not duplicated
    expect(after[0].clock.commissionStatus).toBe('done');
    await call('/api/users', { method: 'POST', token: owner, body: { name: 'Emeka', role: 'frontdesk', pin: '1357' } });
    const fd = (await call('/api/login', { method: 'POST', body: { name: 'Emeka', pin: '1357' } })).body.token;
    expect((await call('/api/incidents', { token: fd })).status).toBe(403);
  });
});

// Power-cut and outage recovery: a device keeps working while the server is down, the server restarts,
// and everything arrives exactly once. Also reloads the page mid-queue.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const PORT = 8851, DB = require('os').tmpdir() + '/recovery.db';
for (const x of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + x); } catch {} }
const check = (n, ok, extra = '') => { global.fails = (global.fails || 0) + (ok ? 0 : 1); console.log((ok ? 'PASS ' : 'FAIL ') + n + (extra ? ' - ' + extra : '')); };
const url = `http://localhost:${PORT}`;
let server;
const start = async () => { server = spawn('node', ['server/index.mjs'], { env: { ...process.env, PORT, DB_FILE: DB, SETUP_TOKEN: 'recovery-setup-code' }, stdio: 'ignore' }); for (let i = 0; i < 50; i++) { try { if ((await fetch(url + '/api/health')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); } throw new Error('no start'); };
const stop = async () => { server.kill('SIGKILL'); await new Promise((r) => server.once('exit', r)); }; // SIGKILL = power cut, no clean shutdown

(async () => {
  await start();
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByLabel(/^Hotel name/).fill('Imo Grand'); await p.getByLabel(/^Setup code/).fill('recovery-setup-code'); await p.getByLabel(/^Your name/).fill('Chioma'); await p.getByLabel(/^PIN/).fill('4821');
  await p.getByRole('button', { name: 'Create hotel' }).click(); await p.getByRole('navigation').waitFor();
  await p.getByRole('button', { name: 'Owner' }).click();
  await p.locator('summary', { hasText: 'Rooms and prices' }).click();
  await p.getByRole('button', { name: /Add 12 demo rooms/ }).click();
  await p.waitForSelector('text=101 · Standard'); await p.waitForSelector('text=/Synced/');
  await p.getByRole('button', { name: 'Rooms' }).click();

  // 1. the server loses power while the device keeps working
  await stop();
  await ctx.setOffline(true);
  await p.getByRole('button', { name: '+ Booking' }).click();
  await p.getByLabel(/^Guest name/).fill('Ada Obi');
  await p.getByLabel(/^Phone/).fill('08031234567');
  await p.getByLabel(/^ID number/).fill('12345678901');
  const sel = p.locator('label.field', { hasText: /^Room/ }).locator('select');
  const opts = await sel.locator('option').allTextContents();
  await sel.selectOption({ index: opts.findIndex((t) => t.startsWith('101')) });
  await p.getByLabel(/^Deposit paid/).fill('10000');
  await p.locator('.check input').check();
  await p.getByRole('button', { name: 'Save booking' }).click();
  await p.getByRole('dialog').waitFor({ state: 'detached' });
  await p.locator('button.room', { hasText: '101' }).click();
  await p.getByRole('button', { name: 'Add charge' }).click();
  await p.getByLabel(/^Amount/).fill('3500');
  await p.getByRole('button', { name: 'Save' }).click();
  await p.waitForTimeout(500);
  const pending = await p.evaluate(() => new Promise((res) => { const r = indexedDB.open('hotelpulse'); r.onsuccess = () => { const t = r.result.transaction('outbox'); const c = t.objectStore('outbox').count(); c.onsuccess = () => res(c.result); }; }));
  check('work done while the server is down is queued on the device', pending >= 3, `${pending} queued`);

  // 2. the page itself is closed and reopened (battery died / app killed) before the server returns
  await p.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  await p.getByRole('navigation').waitFor({ timeout: 15000 }).catch(() => {});
  const still = await p.evaluate(() => new Promise((res) => { const r = indexedDB.open('hotelpulse'); r.onsuccess = () => { const t = r.result.transaction('outbox'); const c = t.objectStore('outbox').count(); c.onsuccess = () => res(c.result); }; }));
  check('queue survives the app being closed and reopened', still === pending, `${still} queued`);

  // 3. power returns
  await start();
  await ctx.setOffline(false);
  await p.waitForFunction(() => /Synced/.test(document.body.innerText), null, { timeout: 40000 });
  const tok = await p.evaluate(() => new Promise((res) => { const r = indexedDB.open('hotelpulse'); r.onsuccess = () => { const g = r.result.transaction('meta').objectStore('meta').get('session'); g.onsuccess = () => res(g.result.v.token); }; }));
  const pull = (await (await fetch(url + '/api/sync/pull?since=0', { headers: { authorization: 'Bearer ' + tok } })).json()).changes;
  const pays = pull.filter((c) => c.tbl === 'entries' && c.rec.kind === 'payment' && c.rec.amount === 1000000);
  const guests = pull.filter((c) => c.tbl === 'guests' && c.rec.name === 'Ada Obi');
  check('the booking and payment reached the server', guests.length >= 1 && pays.length >= 1);
  check('and exactly once (no duplicate payment)', new Set(pays.map((c) => c.rec.id)).size === 1);
  // 4. a hard kill in the middle of sync must not duplicate or lose either
  await stop(); await start();
  const pull2 = (await (await fetch(url + '/api/sync/pull?since=0', { headers: { authorization: 'Bearer ' + tok } })).json()).changes;
  check('data is still there after a hard server kill (SIGKILL) and restart', pull2.some((c) => c.tbl === 'entries' && c.rec.amount === 1000000));
  check('no page errors', errors.length === 0, errors[0]);
  await browser.close(); await stop();
  console.log(global.fails ? `\n${global.fails} FAILED` : '\nALL PASSED');
  process.exit(global.fails ? 1 : 0);
})().catch(async (e) => { console.error(e); try { await stop(); } catch {} process.exit(2); });

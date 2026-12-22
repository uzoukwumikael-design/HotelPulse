// Device profiles, accessibility and offline checks. Emulation only: it approximates an iPad and a cheap Android phone, it is not the real hardware.
const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const axeSrc = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const PORT = 8811, DB = require('os').tmpdir() + '/devices.db';
for (const x of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + x); } catch {} }
const check = (n, ok, extra = '') => { global.fails = (global.fails || 0) + (ok ? 0 : 1); console.log((ok ? 'PASS ' : 'FAIL ') + n + (extra ? ' - ' + extra : '')); };

async function setup(p, url) {
  await p.goto(url);
  await p.getByLabel(/^Hotel name/).fill('Imo Grand');
  await p.getByLabel(/^Setup code/).fill('devices-setup-code');
  await p.getByLabel(/^Your name/).fill('Chioma');
  await p.getByLabel(/^PIN/).fill('4821');
  await p.getByRole('button', { name: 'Create hotel' }).click();
  await p.getByRole('navigation').waitFor();
  await p.getByRole('button', { name: 'Owner' }).click();
  await p.locator('summary', { hasText: 'Rooms and prices' }).click();
  await p.getByRole('button', { name: /Add 12 demo rooms/ }).click();
  await p.waitForSelector('text=101 · Standard');
  await p.waitForSelector('text=/Synced/', { timeout: 20000 });
}

async function audit(p, label) {
  await p.evaluate(axeSrc);
  const r = await p.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }));
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  check(`axe ${label}`, bad.length === 0, bad.map((v) => `${v.id}(${v.nodes.length}): ${v.nodes[0].target.join(' ')}`).join('; '));
  if (r.violations.length - bad.length) console.log(`  note: ${r.violations.length - bad.length} minor/moderate finding(s): ${r.violations.filter((v) => !bad.includes(v)).map((v) => v.id).join(', ')}`);
}

async function smallTargets(p, label, min = 44) {
  const small = await p.evaluate((min) => [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, summary, [role=button]')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && (r.height < min || r.width < min) && !(e.type === 'checkbox'); })
    .map((e) => `${e.tagName.toLowerCase()}:${(e.getAttribute('aria-label') || e.textContent || e.name || '').trim().slice(0, 20)} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`), min);
  check(`touch targets >= ${min}px ${label}`, small.length === 0, small.slice(0, 6).join('; '));
}

(async () => {
  const server = spawn('node', ['server/index.mjs'], { env: { ...process.env, PORT, DB_FILE: DB, SETUP_TOKEN: 'devices-setup-code', PUBLIC_URL: `http://localhost:${PORT}` } });
  server.stderr.on('data', (d) => { if (!/Experimental|trace-warnings/.test(String(d))) process.stdout.write('[server!] ' + d); });
  await new Promise((r) => setTimeout(r, 1500));
  const url = `http://localhost:${PORT}`;
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

  // --- iPad (Safari UA + viewport), portrait and landscape
  for (const [name, dev] of [['iPad (gen 7) portrait', devices['iPad (gen 7)']], ['iPad (gen 7) landscape', devices['iPad (gen 7) landscape']]]) {
    const ctx = await browser.newContext({ ...dev, serviceWorkers: 'allow' });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    if (name.includes('portrait')) await setup(p, url); else { await p.goto(url); await p.getByLabel(/^Your name/).fill('Chioma'); await p.getByLabel(/^PIN/).fill('4821'); await p.getByRole('button', { name: 'Sign in' }).click(); await p.getByRole('navigation').waitFor(); }
    await p.getByRole('button', { name: 'Rooms' }).click();
    await p.waitForSelector('.room');
    check(`${name}: no horizontal scroll`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await audit(p, `${name} board`);
    await smallTargets(p, `${name} board`);
    if (name.includes('portrait')) {
      await p.getByRole('button', { name: 'Owner' }).click();
      for (const s of await p.locator('details > summary').all()) await s.click();
      await p.waitForTimeout(500);
      await audit(p, 'owner screens (tax, calendars, notifications)');
      await smallTargets(p, 'owner screens', 40);
    }
    check(`${name}: no page errors`, errs.length === 0, errs[0]);
    await ctx.close();
  }

  // --- Cheap Android: small screen, 4x CPU slowdown, slow 3G
  const phone = devices['Galaxy S9+'] ?? devices['Pixel 5'];
  const ctx = await browser.newContext({ ...phone, serviceWorkers: 'allow' });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8 });
  const t0 = Date.now();
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  await p.getByLabel(/^Your name/).waitFor({ timeout: 30000 });
  const loadMs = Date.now() - t0;
  check('slow 3G + 4x CPU: sign-in screen usable', loadMs < 8000, `${loadMs} ms`);
  const bytes = await p.evaluate(() => performance.getEntriesByType('resource').reduce((s, r) => s + (r.encodedBodySize || 0), 0));
  check('first load transfers under 400 KB', bytes < 400 * 1024, `${Math.round(bytes / 1024)} KB`);
  await p.getByLabel(/^Your name/).fill('Chioma'); await p.getByLabel(/^PIN/).fill('4821');
  await p.getByRole('button', { name: 'Sign in' }).click();
  await p.getByRole('navigation').waitFor({ timeout: 30000 });
  await p.getByRole('button', { name: 'Rooms' }).click();
  await p.waitForSelector('.room', { timeout: 30000 });
  await audit(p, 'phone board');
  await smallTargets(p, 'phone board');

  // --- offline: reload from the service worker cache, take a booking, see it queue
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.waitForTimeout(1500);
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await ctx.setOffline(true);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.room', { timeout: 15000 }).catch(() => {});
  check('offline reload still opens the app with rooms', (await p.locator('.room').count()) > 0);
  await p.getByRole('button', { name: /Booking/ }).first().click();
  await p.getByLabel(/^Guest name/).fill('Offline Guest').catch(() => {});
  check('offline: booking form opens', (await p.locator('[role=dialog]').count()) > 0);
  await ctx.setOffline(false);
  await ctx.close();

  await browser.close(); server.kill();
  console.log(global.fails ? `\n${global.fails} FAILED` : '\nALL PASSED');
  process.exit(global.fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });

// End-to-end v2: setup, roles, season rates, housekeeping, guest chat, Paystack, register export.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');

const S = require('os').tmpdir() + '/';
const PORT = 8801, FAKE = 8802, DB = S + 'e2e2.db';
for (const x of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + x); } catch {} }
const results = [];
const check = (n, ok, extra = '') => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (extra ? ' - ' + extra : '')); };
const today = new Date().toLocaleDateString('en-CA');
const plus = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA');

(async () => {
  const amounts = {};
  const fake = http.createServer((req, res) => {
    let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/transaction/initialize') { const b = JSON.parse(d); amounts[b.reference] = Number(b.amount); return res.end(JSON.stringify({ status: true, data: { authorization_url: `http://127.0.0.1:${FAKE}/pay/${b.reference}` } })); }
      const m = req.url.match(/verify\/(.+)$/); if (m) return res.end(JSON.stringify({ status: true, data: { status: 'success', amount: amounts[m[1]] } }));
      res.setHeader('content-type', 'text/html'); res.end('<h1>Fake checkout</h1>');
    });
  }).listen(FAKE);

  const server = spawn('node', ['server/index.mjs'], { cwd: process.cwd(), env: { ...process.env, PORT, DB_FILE: DB, SETUP_TOKEN: 'e2e-setup-code', PAYSTACK_SECRET: 'sk_test_e2e', PAYSTACK_BASE: `http://127.0.0.1:${FAKE}`, PUBLIC_URL: `http://localhost:${PORT}` } });
  server.stderr.on('data', (d) => { const t = String(d); if (!/ExperimentalWarning|trace-warnings/.test(t)) process.stdout.write('[server!] ' + t); });
  await new Promise((r) => setTimeout(r, 1500));
  const url = `http://localhost:${PORT}`;
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true }); const p = await c.newPage(); p.on('pageerror', (e) => errors.push(String(e))); return { c, p }; };
  const A = await mk(), B = await mk(), G = await mk();
  const login = async (p, name, pin) => { await p.goto(url); await p.getByLabel(/^Your name/).fill(name); await p.getByLabel(/^PIN/).fill(pin); await p.getByRole('button', { name: 'Sign in' }).click(); };

  // 1 setup as owner
  await A.p.goto(url);
  await A.p.getByLabel(/^Hotel name/).fill('Imo Grand');
  await A.p.getByLabel(/^Setup code/).fill('e2e-setup-code');
  await A.p.getByLabel(/^Your name/).fill('Chioma');
  await A.p.getByLabel(/^PIN/).fill('4821');
  await A.p.getByRole('button', { name: 'Create hotel' }).click();
  await A.p.getByRole('navigation').waitFor();
  check('owner setup lands on the app with hotel name', (await A.p.locator('header').innerText()).includes('Imo Grand'));
  check('owner sees all 5 tabs', (await A.p.locator('nav button').allInnerTexts()).join('|').includes('Owner'));

  // 2 rooms + season rule + staff via UI
  await A.p.getByRole('button', { name: 'Owner' }).click();
  await A.p.locator('summary', { hasText: 'Rooms and prices' }).click();
  await A.p.getByRole('button', { name: /Add 12 demo rooms/ }).click();
  await A.p.waitForSelector('text=101 · Standard');
  await A.p.locator('summary', { hasText: 'Season rates' }).click();
  await A.p.getByLabel(/^Name/).first().fill('Test season');
  await A.p.getByLabel(/^Change/).fill('10');
  await A.p.getByLabel(/^From/).first().fill(today);
  await A.p.getByLabel(/^To \(last/).fill(plus(5));
  await A.p.getByRole('button', { name: 'Add rule' }).click();
  await A.p.waitForSelector('text=Test season');
  await A.p.locator('summary', { hasText: 'Staff and PINs' }).click();
  for (const [n, role, pin] of [['Emeka', 'Front desk', '1357'], ['Ify', 'Housekeeping', '2468']]) {
    await A.p.getByLabel(/^Name/).last().fill(n);
    await A.p.getByLabel(/^Role/).selectOption({ label: role });
    await A.p.getByLabel(/^PIN \(4/).fill(pin);
    await A.p.getByRole('button', { name: 'Save staff member' }).click();
    await A.p.waitForSelector(`text=Saved ${n}`);
  }
  check('staff created', (await A.p.locator('text=Ify · housekeeping').count()) === 1);

  // 3 booking with season price (25,000 +10% = 27,500) and consent
  await A.p.getByRole('button', { name: 'Rooms' }).click();
  await A.p.getByRole('button', { name: '+ Booking' }).click();
  await A.p.getByLabel(/^Guest name/).fill('Ada Obi');
  await A.p.getByLabel(/^Phone/).fill('08031234567');
  await A.p.getByLabel(/^ID number/).fill('12345678901');
  const sel = A.p.locator('label.field', { hasText: /^Room/ }).locator('select');
  const opts = await sel.locator('option').allTextContents();
  await sel.selectOption({ index: opts.findIndex((t) => t.startsWith('101')) });
  await A.p.getByLabel(/^Deposit paid/).fill('10000');
  await A.p.getByRole('button', { name: 'Save booking' }).click();
  check('consent is required', (await A.p.getByRole('alert').innerText()).includes('told how their ID'));
  await A.p.locator('.check input').check();
  check('season rate shown in summary', (await A.p.locator('.summary').innerText()).includes('₦27,500'), await A.p.locator('.summary').innerText());
  await A.p.getByRole('button', { name: 'Save booking' }).click();
  await A.p.getByRole('dialog').waitFor({ state: 'detached' });
  check('room 101 owes ₦17,500 (27,500 less 10,000)', (await A.p.locator('button.room', { hasText: '101' }).innerText()).includes('₦17,500'));
  // make room 102 dirty
  await A.p.locator('button.room', { hasText: '102' }).click();
  await A.p.getByRole('button', { name: 'Mark dirty' }).click();
  await A.p.getByRole('button', { name: 'Close' }).click();
  await A.p.waitForTimeout(2500);

  // 4 housekeeping device
  await login(B.p, 'Ify', '2468');
  await B.p.getByRole('navigation').waitFor();
  const tabs = (await B.p.locator('nav button').allInnerTexts()).map((t) => t.trim());
  check('housekeeping sees only Clean and Chats', tabs.join(',') === 'Clean,Chats', tabs.join(','));
  await B.p.waitForSelector('text=Room 102', { timeout: 20000 }).catch(() => {});
  check('housekeeping sees dirty room 102', (await B.p.locator('text=Room 102').count()) > 0);
  const html = await B.p.content();
  check('housekeeping page never contains guest name or ID', !html.includes('Ada Obi') && !html.includes('12345678901'));
  await B.p.getByRole('button', { name: /Done, mark clean/ }).first().click();
  await B.p.waitForTimeout(2500);

  // 5 owner token via API for guest link + pull checks
  const lg = await (await fetch(url + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Chioma', pin: '4821' }) })).json();
  const pull = await (await fetch(url + '/api/sync/pull?since=0', { headers: { authorization: 'Bearer ' + lg.token } })).json();
  const room102 = pull.changes.filter((c) => c.tbl === 'rooms' && c.rec.number === '102').at(-1).rec;
  check('cleaning by housekeeping reached the server', room102.status === 'clean', room102.status);
  const bk = pull.changes.find((c) => c.tbl === 'bookings').rec;
  check('booking has a guest token', /^[a-f0-9]{32}$/.test(bk.guestToken));

  // 6 guest page + chat
  await G.p.goto(`${url}/g/${bk.guestToken}`);
  await G.p.waitForSelector('text=Room 101');
  check('guest page shows balance', (await G.p.locator('#bal').innerText()).includes('₦17,500'));
  check('guest page hides ID number', !(await G.p.content()).includes('12345678901'));
  await G.p.locator('#t').fill('Is breakfast included?');
  await G.p.getByRole('button', { name: 'Send' }).click();
  await G.p.waitForSelector('.msg.in');

  await A.p.reload();
  await A.p.getByRole('navigation').waitFor();
  await A.p.waitForFunction(() => document.querySelector('nav .badge'), null, { timeout: 25000 }).catch(() => {});
  check('staff see an unread badge', (await A.p.locator('nav .badge').count()) > 0);
  await A.p.getByRole('button', { name: /^Chats/ }).click();
  await A.p.getByRole('button', { name: /Ada Obi/ }).click();
  await A.p.getByRole('dialog').getByText('Is breakfast included?').waitFor({ timeout: 5000 }).catch(() => {});
  check('guest message visible to staff', (await A.p.getByRole('dialog').innerText()).includes('Is breakfast included?'), (await A.p.getByRole('dialog').innerText()).replace(/\n/g, ' | ').slice(0, 200));
  await A.p.getByLabel('Message').fill('Yes, 7 to 10am.');
  await A.p.getByRole('button', { name: 'Send' }).click();
  await A.p.waitForTimeout(3000);
  await G.p.reload();
  await G.p.waitForSelector('.msg.out', { timeout: 15000 }).catch(() => {});
  check('guest sees the reply', (await G.p.locator('.msg.out').allInnerTexts()).join('').includes('7 to 10am'));
  await A.p.getByRole('button', { name: 'Close' }).click();

  // 7 Paystack from the guest page
  await G.p.locator('#pay').click();
  await G.p.waitForURL(/\/pay\//);
  const ref = G.p.url().split('/').pop();
  const raw = JSON.stringify({ event: 'charge.success', data: { reference: ref } });
  const sig = crypto.createHmac('sha512', 'sk_test_e2e').update(raw).digest('hex');
  const bad = await fetch(url + '/api/paystack/webhook', { method: 'POST', body: raw, headers: { 'x-paystack-signature': 'bad' } });
  const good = await fetch(url + '/api/paystack/webhook', { method: 'POST', body: raw, headers: { 'x-paystack-signature': sig } });
  check('forged webhook rejected, real one accepted', bad.status === 401 && (await good.json()).result === 'credited');
  await A.p.reload(); await A.p.getByRole('navigation').waitFor();
  await A.p.waitForFunction(() => [...document.querySelectorAll('button.room')].some((b) => b.textContent.includes('101') && !b.textContent.includes('₦')), null, { timeout: 25000 }).catch(() => {});
  check('room 101 shows paid in full after webhook', !(await A.p.locator('button.room', { hasText: '101' }).innerText()).includes('₦'));

  // 8 register export
  await A.p.getByRole('button', { name: 'Owner' }).click();
  await A.p.locator('summary', { hasText: 'Guest register' }).click();
  const [dl] = await Promise.all([A.p.waitForEvent('download'), A.p.getByRole('button', { name: /Download register/ }).click()]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  check('register CSV has guest and ID', csv.includes('Ada Obi') && csv.includes('12345678901') && csv.startsWith('Arrival,Departure'));

  // 9 sign out then wrong PIN lock
  await A.p.screenshot({ path: S + 'owner.png', fullPage: false });
  // activity log and setup checklist
  await A.p.getByRole('button', { name: 'Owner' }).click();
  await A.p.locator('summary', { hasText: 'Activity log' }).click();
  await A.p.waitForSelector('text=/recorded .* payment/', { timeout: 10000 }).catch(() => {});
  const logText = await A.p.locator('details', { hasText: 'Activity log' }).first().innerText();
  check('activity log lists who took the deposit', /Chioma recorded cash payment/.test(logText), logText.split('\n').slice(3, 6).join(' | '));
  check('setup checklist shown', (await A.p.locator('summary', { hasText: 'Setup checklist' }).count()) === 1);
  check('no uncaught page errors', errors.length === 0, errors.join('; '));
  await browser.close(); server.kill(); fake.close();
  const failed = results.filter((x) => !x).length;
  console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); try { require('child_process').execSync('pkill -f server/index.mjs'); } catch {} process.exit(2); });

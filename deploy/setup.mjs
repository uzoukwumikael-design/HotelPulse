// Interactive setup for a new hotel's server: asks plain questions, writes .env, prints the next commands.
//   node deploy/setup.mjs            (asks)
//   node deploy/setup.mjs --out .env (choose the file)
import readline from 'node:readline/promises';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { stdin, stdout } from 'node:process';

const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : '.env';
// Reading line by line works for typing and for piped answers alike.
const lines = [];
const rl = readline.createInterface({ input: stdin, terminal: false });
const waiting = [];
rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : lines.push(l)));
rl.on('close', () => { while (waiting.length) waiting.shift()(''); });
const ask = async (q, def = '') => {
  stdout.write(`${q}${def ? ` [${def}]` : ''}: `);
  const a = lines.length ? lines.shift() : await new Promise((r) => waiting.push(r));
  return (a ?? '').trim() || def;
};
const yes = async (q) => /^y/i.test(await ask(`${q} (y/n)`, 'n'));

const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const must = async (q, re, msg, def) => { for (;;) { const v = await ask(q, def); if (re.test(v)) return v; console.log('  ' + msg); if (!process.stdin.isTTY && !lines.length) throw new Error('Invalid answer: ' + q); } };

process.on('uncaughtException', (e) => { console.error('\nStopped: ' + e.message); process.exit(1); });
console.log('\nHotelPulse server setup. Answer the questions; press Enter to skip optional ones.\n');
if (fs.existsSync(out) && !(await yes(`${out} already exists. Replace it?`))) { console.log('Left it alone.'); process.exit(0); }

const env = {};
env.DOMAIN = (await must('Web address for the hotel system, e.g. hotel.yourdomain.ng (no https://)', DOMAIN_RE, 'That does not look like a web address.')).toLowerCase();
env.ADMIN_EMAIL = await must('Your email (used for the https certificate and alerts)', EMAIL_RE, 'That does not look like an email address.');
const generatedCode = crypto.randomBytes(6).toString('hex');
env.SETUP_TOKEN = await must(
  'First-run setup code, 8 to 64 characters with no spaces (press Enter to use the generated one)',
  /^\S{8,64}$/,
  'Use 8 to 64 characters with no spaces.',
  generatedCode,
);
env.SETUP_TOKEN = env.SETUP_TOKEN.trim();
console.log(`  Setup code: ${env.SETUP_TOKEN}\n  You will enter this on the first visit to create the owner account. Keep it private.`);

if (await yes('Take online card/transfer payments with Paystack?')) {
  const k = await must('Paystack secret key (starts sk_test_ or sk_live_)', /^sk_(test|live)_\w{10,}$/, 'Copy the secret key from Paystack > Settings > API Keys.');
  env.PAYSTACK_SECRET = k;
  if (k.startsWith('sk_test_')) console.log('  Using the TEST key. Switch to the live key after a test payment works.');
  console.log(`  Remember to set the Paystack webhook to https://${env.DOMAIN}/api/paystack/webhook`);
}
if (await yes('Send SMS to guests with Termii?')) {
  env.TERMII_API_KEY = await must('Termii API key', /\S{8,}/, 'Paste the key from your Termii dashboard.');
  env.TERMII_BASE_URL = await must('Termii base URL from your dashboard (https://...)', /^https:\/\/\S+$/, 'It must start with https://');
  env.SMS_SENDER_ID = await ask('Approved sender ID (max 11 letters/numbers)', 'HotelPulse');
  if (!/^[A-Za-z0-9]{3,11}$/.test(env.SMS_SENDER_ID)) { console.log('  Sender ID must be 3 to 11 letters or numbers; using HotelPulse.'); env.SMS_SENDER_ID = 'HotelPulse'; }
}
if (await yes('Use the official WhatsApp Cloud API (paid by Meta per message)?')) {
  env.WHATSAPP_TOKEN = await must('Permanent access token', /\S{20,}/, 'Paste the System User token.');
  env.WHATSAPP_PHONE_ID = await must('Phone number ID (digits, not the phone number)', /^\d{8,20}$/, 'Digits only.');
  const names = { receipt: ['payment_receipt', ['guest', 'hotel', 'paid', 'balance']], confirmation: ['booking_confirmation', ['guest', 'hotel', 'room', 'checkin', 'checkout']], arrival: ['pre_arrival', ['guest', 'hotel', 'checkin']], link: ['stay_page_link', ['guest', 'hotel', 'link']], paylink: ['payment_link', ['guest', 'hotel', 'amount', 'link']], summary: ['daily_summary', ['hotel', 'date', 'rooms', 'collected', 'note']] };
  env.WHATSAPP_TEMPLATES = JSON.stringify(Object.fromEntries(Object.entries(names).map(([k, [n, p]]) => [k, { name: n, language: 'en', params: p }])));
  console.log('  Template names above are suggestions: create templates with these names and variables in WhatsApp Manager, or edit WHATSAPP_TEMPLATES in the file.');
}

const text = Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
fs.writeFileSync(out, text, { mode: 0o600 });
console.log(`\nWrote ${out} (readable only by you). Keep it private.\n\nNext:\n  1. Point ${env.DOMAIN} at this server (DNS A record)\n  2. docker compose up -d --build\n  3. Open https://${env.DOMAIN}, enter the setup code (${env.SETUP_TOKEN}) and create the hotel\n  4. Add this line to crontab -e for daily backups:\n     30 3 * * * cd ${process.cwd()} && docker compose exec -T app node deploy/backup.mjs /data/hotelpulse.db /data/backups 14\n`);
process.exit(0);

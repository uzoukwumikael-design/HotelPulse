// Check many hotels at once. Put one https address per line in hotels.txt (name optional after a space), then:
//   HEALTH_KEY=yoursecret node deploy/fleet.mjs hotels.txt     (the same HEALTH_KEY must be set in each hotel's .env)
const fs = process.getBuiltinModule('node:fs');
const file = process.argv[2] || 'hotels.txt';
const hotels = fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const rows = await Promise.all(hotels.map(async (line) => {
  const [url, ...rest] = line.split(/\s+/);
  const t0 = Date.now();
  try {
    const key = process.env.HEALTH_KEY ? '?key=' + encodeURIComponent(process.env.HEALTH_KEY) : '';
    const r = await fetch(url.replace(/\/$/, '') + '/api/health' + key, { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    const ago = j.lastWriteAt ? Math.round((Date.now() - j.lastWriteAt) / 3600000) : null;
    return { hotel: rest.join(' ') || url, status: r.ok ? 'UP' : 'HTTP ' + r.status, ms: Date.now() - t0, staff: j.staff ?? '?', records: j.records ?? '?', lastWriteHoursAgo: ago ?? '-', version: j.version ?? '?' };
  } catch (e) {
    return { hotel: rest.join(' ') || url, status: 'DOWN', ms: Date.now() - t0, staff: '-', records: '-', lastWriteHoursAgo: '-', version: String(e.message).slice(0, 30) };
  }
}));
console.table(rows);
if (rows.some((r) => r.status !== 'UP')) process.exitCode = 1;

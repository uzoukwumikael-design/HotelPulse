// Safe copy of the live database (works while the server is running). Usage:
//   node deploy/backup.mjs /data/hotelpulse.db /backups   [keep=14]
// Keeps the newest `keep` copies. Copy the folder off the server too (another machine or cloud storage).
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const fs = process.getBuiltinModule('node:fs');
const path = process.getBuiltinModule('node:path');
const [src, dir, keepArg] = process.argv.slice(2);
if (!src || !dir) { console.error('usage: node backup.mjs <database> <folder> [keep]'); process.exit(2); }
const keep = Number(keepArg || 14);
fs.mkdirSync(dir, { recursive: true });
const name = `hotelpulse-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)}.db`;
const out = path.join(dir, name);
const db = new DatabaseSync(src);
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();
const chk = new DatabaseSync(out);
const ok = chk.prepare('PRAGMA integrity_check').get().integrity_check === 'ok';
chk.close();
if (!ok) { fs.unlinkSync(out); console.error('Backup failed its integrity check; removed.'); process.exit(1); }
const old = fs.readdirSync(dir).filter((f) => /^hotelpulse-.*\.db$/.test(f)).sort().reverse().slice(keep);
for (const f of old) fs.unlinkSync(path.join(dir, f));
console.log(`Backup written: ${out} (${fs.statSync(out).size} bytes). Kept ${Math.min(keep, fs.readdirSync(dir).length)}.`);

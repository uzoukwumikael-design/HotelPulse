// Restore a backup made by backup.mjs. STOP THE SERVER FIRST (docker compose stop app).
//   node deploy/restore.mjs <backup.db> <live.db>
// The current live database is kept next to it as <live>.before-restore-<time>, so a wrong restore can be undone.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const fs = process.getBuiltinModule('node:fs');
const [backup, live] = process.argv.slice(2);
if (!backup || !live) { console.error('usage: node restore.mjs <backup.db> <live.db>'); process.exit(2); }
if (!fs.existsSync(backup)) { console.error('Backup file not found.'); process.exit(1); }
const chk = new DatabaseSync(backup, { readOnly: true });
const ok = chk.prepare('PRAGMA integrity_check').get().integrity_check === 'ok';
const tables = chk.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
const need = ['records', 'changes', 'users', 'sessions', 'kv'];
const missing = need.filter((t) => !tables.includes(t));
const users = missing.includes('users') ? 0 : chk.prepare('SELECT COUNT(*) n FROM users').get().n;
const recs = missing.includes('records') ? 0 : chk.prepare('SELECT COUNT(*) n FROM records').get().n;
chk.close();
if (!ok || missing.length) { console.error(`Not a usable HotelPulse backup (${!ok ? 'failed integrity check' : 'missing tables: ' + missing.join(', ')}). Nothing changed.`); process.exit(1); }
if (fs.existsSync(live + '-wal') || fs.existsSync(live + '-shm')) {
  // a leftover write-ahead log from the old database would corrupt the restored one
  for (const x of ['-wal', '-shm']) if (fs.existsSync(live + x)) fs.renameSync(live + x, `${live}${x}.old`);
}
if (fs.existsSync(live)) fs.renameSync(live, `${live}.before-restore-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`);
fs.copyFileSync(backup, live);
console.log(`Restored. ${users} staff account(s), ${recs} records. Start the server again.`);

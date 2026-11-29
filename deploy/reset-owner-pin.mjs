// For an owner who forgot their PIN. Needs access to the server, so only the person running it can do this.
//   node deploy/reset-owner-pin.mjs <live.db> "<owner name>" <new PIN>
// Signs the owner out everywhere, and writes the reset to the activity log.
import crypto from 'node:crypto';
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const [file, name, pin] = process.argv.slice(2);
if (!file || !name || !/^\d{4,8}$/.test(pin || '')) { console.error('usage: node reset-owner-pin.mjs <live.db> "<name>" <4-8 digit PIN>'); process.exit(2); }
const db = new DatabaseSync(file);
const u = db.prepare('SELECT id, role FROM users WHERE name = ? COLLATE NOCASE').get(name);
if (!u) { console.error('No such staff member. Names on this server: ' + db.prepare('SELECT name FROM users').all().map((r) => r.name).join(', ')); process.exit(1); }
const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.scryptSync(pin, salt, 32).toString('hex');
db.prepare('UPDATE users SET salt = ?, hash = ?, active = 1 WHERE id = ?').run(salt, hash, u.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
db.prepare("INSERT INTO audit (at, user, role, action, text, device_time) VALUES (?, 'server admin', '', 'staff', ?, NULL)").run(Date.now(), `PIN for ${name} (${u.role}) was reset from the server command line.`);
console.log(`PIN reset for ${name} (${u.role}). They are signed out everywhere. Tell them the new PIN privately and ask them to change it.`);

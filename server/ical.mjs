// Calendar (iCal) import and export. Pure functions plus a guarded fetch.
// iCal carries blocked dates only: no rates, no guest details, and OTAs refresh it every few hours at best.
import dns from 'node:dns/promises';
import net from 'node:net';

const unfold = (t) => t.replace(/\r?\n[ \t]/g, '');
const unescapeText = (s) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1');
const escapeText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

function toDate(v) {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(v.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
const addDay = (d) => new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);

/** Reads VEVENT blocks. All-day events (VALUE=DATE) are what hotels and OTAs publish; date-time values use their date part. */
export function parseIcal(text) {
  const events = [];
  let cur = null;
  for (const line of unfold(text).split(/\r?\n/)) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') {
      if (cur && cur.uid && cur.start) {
        if (!cur.end) cur.end = addDay(cur.start);
        if (cur.end > cur.start) events.push(cur);
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const name = line.slice(0, i).split(';')[0].toUpperCase();
    const value = line.slice(i + 1);
    if (name === 'UID') cur.uid = value.trim();
    else if (name === 'DTSTART') cur.start = toDate(value);
    else if (name === 'DTEND') cur.end = toDate(value);
    else if (name === 'SUMMARY') cur.summary = unescapeText(value).slice(0, 80);
    else if (name === 'STATUS') cur.status = value.trim().toUpperCase();
  }
  return events;
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function buildIcal(calName, events, now = new Date()) {
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//HotelPulse//Rooms//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${escapeText(calName)}`];
  for (const e of events) {
    L.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp(now)}`,
      `DTSTART;VALUE=DATE:${e.start.replaceAll('-', '')}`, `DTEND;VALUE=DATE:${e.end.replaceAll('-', '')}`,
      `SUMMARY:${escapeText(e.summary || 'Reserved')}`, 'TRANSP:OPAQUE', 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.join('\r\n') + '\r\n';
}

/* ---------- Safe fetching of a feed URL the owner pastes in ---------- */

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::1' || x === '::') return true;
    if (x.startsWith('::ffff:')) return isPrivateAddress(x.slice(7));
    return x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb');
  }
  return true;
}

/**
 * Fetches https calendar URLs only, refusing addresses inside the server's own network (SSRF).
 * Redirects are followed by hand so each hop is checked. A determined DNS-rebinding attacker could still race the lookup;
 * only owners and managers can add feeds, which keeps that risk small.
 */
export async function safeFetchIcal(rawUrl, { allowPrivate = false, timeoutMs = 15000, maxBytes = 2_000_000 } = {}) {
  let url = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(url);
    if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw new Error('Calendar address must start with https://');
    if (u.username || u.password) throw new Error('Calendar address must not contain a password.');
    if (!allowPrivate) {
      const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true });
      if (addrs.length === 0 || addrs.some((a) => isPrivateAddress(a.address))) throw new Error('That address is not allowed.');
    }
    const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'HotelPulse-calendar/1' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location'), u).toString(); continue; }
    if (!res.ok) throw new Error(`Calendar server answered ${res.status}`);
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { await reader.cancel(); throw new Error('Calendar file is too large.'); }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('Too many redirects.');
}

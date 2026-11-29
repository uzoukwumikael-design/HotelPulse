import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { buildIcal, isPrivateAddress, parseIcal, safeFetchIcal } from './ical.mjs';
import { buildWhatsappPayload } from './channels.mjs';

describe('iCal parsing and building', () => {
  const ics = [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:abc-1', 'DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261227',
    'SUMMARY:Reserved\\, Booking.com', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:abc-2', 'DTSTART:20261230T140000Z', 'STATUS:CANCELLED', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:bad', 'DTSTART;VALUE=DATE:20261230', 'DTEND;VALUE=DATE:20261229', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:folded', 'DTSTART;VALUE=DATE:20270101', 'SUMMARY:Long', ' name', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  it('reads all-day events, defaults a missing end to one night, drops inverted ranges, unfolds lines', () => {
    const ev = parseIcal(ics);
    expect(ev.map((e) => e.uid)).toEqual(['abc-1', 'abc-2', 'folded']);
    expect(ev[0]).toMatchObject({ start: '2026-12-24', end: '2026-12-27', summary: 'Reserved, Booking.com' });
    expect(ev[1]).toMatchObject({ start: '2026-12-30', end: '2026-12-31', status: 'CANCELLED' });
    expect(ev[2].summary).toBe('Longname');
  });
  it('round-trips what it exports', () => {
    const out = buildIcal('Hotel, room 1', [{ uid: 'x@hp', start: '2026-12-01', end: '2026-12-03', summary: 'Reserved' }], new Date('2026-11-28T10:00:00Z'));
    expect(out).toContain('DTSTAMP:20261128T100000Z');
    expect(out).toContain('X-WR-CALNAME:Hotel\\, room 1');
    expect(out.endsWith('\r\n')).toBe(true);
    expect(parseIcal(out)).toEqual([{ uid: 'x@hp', start: '2026-12-01', end: '2026-12-03', summary: 'Reserved' }]);
  });
});

describe('address guard', () => {
  it('flags private and local addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.16.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1', '0.0.0.0']) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it('refuses http, credentials and private hosts before connecting', async () => {
    await expect(safeFetchIcal('http://example.org/a.ics')).rejects.toThrow(/https/);
    await expect(safeFetchIcal('https://user:pw@example.org/a.ics')).rejects.toThrow(/password/);
    await expect(safeFetchIcal('https://127.0.0.1/a.ics')).rejects.toThrow(/not allowed/);
    await expect(safeFetchIcal('https://169.254.169.254/latest/meta-data')).rejects.toThrow(/not allowed/);
  });
  describe('with a local test server (guard switched off)', () => {
    let s, url;
    beforeAll(async () => {
      s = http.createServer((req, res) => {
        if (req.url === '/redir') { res.writeHead(302, { location: '/ok.ics' }); return res.end(); }
        if (req.url === '/big') return res.end('x'.repeat(3_000_000));
        res.end('BEGIN:VCALENDAR\r\nEND:VCALENDAR');
      });
      await new Promise((r) => s.listen(0, r));
      url = `http://127.0.0.1:${s.address().port}`;
    });
    afterAll(() => s.close());
    it('follows redirects by hand and caps the size', async () => {
      expect(await safeFetchIcal(url + '/redir', { allowPrivate: true })).toContain('VCALENDAR');
      await expect(safeFetchIcal(url + '/big', { allowPrivate: true })).rejects.toThrow(/too large/);
    });
  });
});

describe('WhatsApp template payload', () => {
  const templates = { receipt: { name: 'payment_receipt', language: 'en', params: ['guest', 'amount'] } };
  it('builds named parameters in template order and cleans newlines', () => {
    const p = buildWhatsappPayload({ to: '+234 803 123 4567', kind: 'receipt', params: { amount: '₦25,000\n', guest: 'Ada' } }, templates);
    expect(p.to).toBe('2348031234567');
    expect(p.template.components[0].parameters).toEqual([
      { type: 'text', parameter_name: 'guest', text: 'Ada' },
      { type: 'text', parameter_name: 'amount', text: '₦25,000' },
    ]);
  });
  it('can use positional parameters for templates created that way', () => {
    const p = buildWhatsappPayload({ to: '2348031234567', kind: 'receipt', params: { guest: 'A', amount: 'B' } }, templates, 'positional');
    expect(p.template.components[0].parameters[0]).toEqual({ type: 'text', text: 'A' });
  });
  it('rejects unknown templates and bad numbers', () => {
    expect(() => buildWhatsappPayload({ to: '2348031234567', kind: 'nope', params: {} }, templates)).toThrow(/template/);
    expect(() => buildWhatsappPayload({ to: '123', kind: 'receipt', params: {} }, templates)).toThrow(/Phone/);
  });
});

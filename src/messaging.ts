import { save, uid } from './db';
import { normalizeNgPhone, waLink, type Message } from './domain';

/**
 * One interface for every guest channel, so the hotel can switch providers without touching screens.
 *  - wa-link: free click-to-chat. The staff member taps Send in WhatsApp. Works with no API account.
 *  - sms:     queued locally, delivered by the server when online (Termii or similar). Transactional only.
 *  - copy:    copy the text to paste anywhere.
 *  - wa-api:  the official WhatsApp Cloud API, sent by the server using pre-approved templates. Billed by Meta per message; the server must have credentials.
 */
export type ChannelId = Message['channel'];

export const CHANNELS: { id: ChannelId; label: string; note: string }[] = [
  { id: 'wa-link', label: 'WhatsApp (free link)', note: 'Opens WhatsApp with the message ready. You tap Send.' },
  { id: 'sms', label: 'SMS', note: 'Sent by the server when online. Booking and receipt messages only.' },
  { id: 'wa-api', label: 'WhatsApp (official, paid)', note: 'Sent automatically by the server with an approved template. Meta charges per message.' },
  { id: 'copy', label: 'Copy text', note: 'Copy and paste into any app.' },
];

export async function sendMessage(opts: {
  channel: ChannelId;
  bookingId: string;
  phone: string;
  body: string;
  template?: { kind: string; params: Record<string, string> };
}): Promise<{ ok: boolean; message: string }> {
  const { channel, bookingId, phone, body, template } = opts;
  const to = normalizeNgPhone(phone);
  const base: Message = { id: uid(), bookingId, channel, to: to ?? phone, body, status: 'queued', updatedAt: 0 };

  if (channel === 'copy') {
    try {
      await navigator.clipboard.writeText(body);
      await save('messages', { ...base, status: 'opened' });
      return { ok: true, message: 'Copied.' };
    } catch {
      return { ok: false, message: 'Could not copy. Select the text and copy it by hand.' };
    }
  }
  if (!to) return { ok: false, message: 'This phone number is not a valid Nigerian mobile number.' };

  if (channel === 'wa-link') {
    const url = waLink(phone, body);
    if (!url) return { ok: false, message: 'Could not build the WhatsApp link.' };
    await save('messages', { ...base, status: 'opened' });
    window.open(url, '_blank', 'noopener');
    return { ok: true, message: 'WhatsApp opened. Tap Send there.' };
  }

  if (channel === 'wa-api') {
    if (!template) return { ok: false, message: 'This message type has no approved WhatsApp template.' };
    await save('messages', { ...base, kind: template.kind, params: template.params });
    return { ok: true, message: navigator.onLine ? 'Sending through WhatsApp.' : 'Offline. It will send when the connection returns.' };
  }

  // sms: stored with status "queued"; the sync layer carries it to the server, which sends it
  await save('messages', base);
  return { ok: true, message: navigator.onLine ? 'SMS queued and sending.' : 'Offline. SMS will send when the connection returns.' };
}

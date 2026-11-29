// Outbound channels that need provider credentials: WhatsApp Cloud API templates and web push.
import * as webpush from 'web-push';

/* ---------- WhatsApp Cloud API (official, paid per message) ---------- */

/** Meta rejects newlines, tabs and long runs of spaces inside template parameters. */
const cleanParam = (v) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 1000);

/**
 * kind -> { name, language, params: [parameter names in template order] }, from env WHATSAPP_TEMPLATES (JSON).
 * The same names must exist as {{name}} variables in the template you create in Meta Business Manager.
 */
export function buildWhatsappPayload({ to, kind, params }, templates, format = 'named') {
  const t = templates?.[kind];
  if (!t) throw new Error(`No WhatsApp template is configured for "${kind}".`);
  const digits = String(to).replace(/\D/g, '');
  if (!/^\d{10,15}$/.test(digits)) throw new Error('Phone number is not valid.');
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: digits,
    type: 'template',
    template: {
      name: t.name,
      language: { code: t.language || 'en' },
      components: [{
        type: 'body',
        parameters: t.params.map((p) => ({ type: 'text', ...(format === 'named' ? { parameter_name: p } : {}), text: cleanParam(params?.[p]) })),
      }],
    },
  };
}

export const whatsappConfigured = () => !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID && process.env.WHATSAPP_TEMPLATES);

export async function sendWhatsappTemplate(msg) {
  if (!whatsappConfigured()) return { status: 'failed', detail: 'WhatsApp API is not configured on the server.' };
  let templates;
  try { templates = JSON.parse(process.env.WHATSAPP_TEMPLATES); } catch { return { status: 'failed', detail: 'WHATSAPP_TEMPLATES is not valid JSON.' }; }
  try {
    const payload = buildWhatsappPayload(msg, templates, process.env.WHATSAPP_PARAM_FORMAT || 'named');
    const base = (process.env.WHATSAPP_API_BASE || 'https://graph.facebook.com').replace(/\/$/, '');
    const r = await fetch(`${base}/${process.env.WHATSAPP_API_VERSION || 'v26.0'}/${process.env.WHATSAPP_PHONE_ID}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
      body: JSON.stringify(payload),
    });
    const text = await r.text();
    // 200 means Meta accepted it, not that it was delivered
    return r.ok ? { status: 'sent', detail: 'Accepted by WhatsApp. ' + (JSON.parse(text)?.messages?.[0]?.id ?? '') } : { status: 'failed', detail: `${r.status} ${text.slice(0, 300)}` };
  } catch (e) {
    return { status: 'failed', detail: String(e.message || e) };
  }
}

/* ---------- Web push ---------- */

let pushOn = false;
export const pushEnabled = () => pushOn;

/** Keys are generated once and kept in the database. Apple rejects localhost-style subjects, so a real https or mailto subject is required. */
export function initPush({ kvGet, kvSet, subject }) {
  if (!subject || /localhost|127\.0\.0\.1|example\.(com|org)$/i.test(subject.replace(/^mailto:/, '')) && !process.env.PUSH_ALLOW_PLACEHOLDER) {
    pushOn = false;
    return null;
  }
  let pub = kvGet('vapid_pub');
  let priv = kvGet('vapid_priv');
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys();
    pub = k.publicKey; priv = k.privateKey;
    kvSet('vapid_pub', pub); kvSet('vapid_priv', priv);
  }
  webpush.setVapidDetails(subject, pub, priv);
  pushOn = true;
  return pub;
}

/** Sends to every subscription; returns endpoints that are gone (404/410) so the caller can delete them. */
export async function sendPush(subs, payload) {
  const gone = [];
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification(s, JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) gone.push(s.endpoint);
      else console.warn('[push] failed', e.statusCode || e.message);
    }
  }));
  return gone;
}

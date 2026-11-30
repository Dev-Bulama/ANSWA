/**
 * Browser push (Web Push + VAPID) via the `web-push` library. VAPID keys are
 * generated once and stored in platform settings (private key encrypted).
 * Tests swap the transport with setPushSender().
 */
import * as webpush from 'web-push';
import { env } from '../../config/env.js';
import {
  getSetting,
  getSecret,
  setSetting,
  setSecret,
} from '../../modules/platform/settings.service.js';

let sender = null;
export function setPushSender(fn) {
  sender = fn;
}

export async function vapidKeys() {
  const push = await getSetting('push');
  let privateKey = await getSecret('push.vapidPrivateKey');
  if (push?.vapidPublicKey && privateKey) return { publicKey: push.vapidPublicKey, privateKey };
  const keys = webpush.generateVAPIDKeys();
  await setSecret('push.vapidPrivateKey', keys.privateKey);
  await setSetting('push', { vapidPublicKey: keys.publicKey });
  privateKey = keys.privateKey;
  return { publicKey: keys.publicKey, privateKey };
}

/** @returns {Promise<{ok: boolean, gone?: boolean, status?: number}>} */
export async function sendPush(subscription, payload) {
  if (sender) return sender(subscription, payload);
  const { publicKey, privateKey } = await vapidKeys();
  const branding = await getSetting('branding');
  const subject = branding.supportEmail ? `mailto:${branding.supportEmail}` : env.APP_URL;
  try {
    const res = await webpush.sendNotification(subscription, JSON.stringify(payload), {
      vapidDetails: { subject, publicKey, privateKey },
      TTL: 3600,
      urgency: payload.urgency ?? 'normal',
      timeout: 10_000,
    });
    return { ok: true, status: res.statusCode };
  } catch (err) {
    // 404/410: the browser unsubscribed; remove the subscription.
    return {
      ok: false,
      gone: err.statusCode === 404 || err.statusCode === 410,
      status: err.statusCode,
    };
  }
}

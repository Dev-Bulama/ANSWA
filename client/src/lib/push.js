import { api } from './api';

/** Browser push for this device: supported? subscribed? */
export function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** iPhone/iPad Safari outside a home-screen app: push only works once it's added to the home screen. */
export function needsHomeScreen() {
  const ios =
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  return ios && !standalone;
}

/** 'granted' | 'denied' | 'default' | 'unsupported' */
export function permissionState() {
  return 'Notification' in window ? Notification.permission : 'unsupported';
}

function keyBytes(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration() {
  return (
    (await navigator.serviceWorker.getRegistration('/app/')) ??
    navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' })
  );
}

export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/app/');
  return reg ? reg.pushManager.getSubscription() : null;
}

const isBrave = async () => {
  try {
    return Boolean(await navigator.brave?.isBrave?.());
  } catch {
    return false;
  }
};

/** Turn a browser's push error into something a person can act on. */
async function explain(err) {
  const msg = String(err?.message ?? err);
  if (/permission denied/i.test(msg))
    return 'Your browser blocked notifications for this site. Click the lock icon next to the address, set Notifications to “Allow”, reload the page and try again.';
  if (
    /push service|AbortError|not available|registration failed/i.test(msg) ||
    err?.name === 'AbortError'
  )
    return (await isBrave())
      ? 'Brave has push messaging switched off. Open Settings → Privacy and security, turn on “Use Google services for push messaging”, restart Brave and try again.'
      : `Your browser’s push service didn’t respond (${msg}). Check you’re not in a private window, then try again.`;
  return msg;
}

/**
 * Subscribe this browser and register it with the server for the signed-in person.
 * `prompt: false` only proceeds when notifications are already allowed (no permission prompt).
 */
export async function enablePush({ prompt = true } = {}) {
  if (!pushSupported())
    throw new Error(
      needsHomeScreen()
        ? 'On iPhone, tap Share → “Add to Home Screen”, open the dashboard from that icon, then turn notifications on there.'
        : 'This browser doesn’t support notifications.',
    );
  let permission = Notification.permission;
  if (permission !== 'granted') {
    if (!prompt) return null;
    permission = await Notification.requestPermission();
  }
  if (permission === 'denied')
    throw new Error(
      'Notifications are blocked for this site. Click the lock icon next to the address, set Notifications to “Allow”, then reload the page.',
    );
  if (permission !== 'granted')
    throw new Error(
      'Your browser didn’t ask or the question was closed. Click the lock (or bell) icon next to the address, set Notifications to “Allow”, then press the button again.',
    );
  try {
    const { publicKey } = await api.get('/auth/push/public-key');
    const reg = await registration();
    await navigator.serviceWorker.ready;
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(publicKey),
      }));
    // Always (re)register: the server may have dropped it, or a teammate used this browser last.
    await api.post('/auth/push/subscriptions', sub.toJSON());
    return sub;
  } catch (err) {
    if (err?.status) throw err; // our own API said no
    throw new Error(await explain(err), { cause: err });
  }
}

/**
 * On dashboard load: if this browser already allows notifications, make sure it's subscribed and
 * registered for whoever is signed in (once per tab session). Never prompts, never throws.
 */
export async function syncPush() {
  try {
    if (!pushSupported() || Notification.permission !== 'granted') return false;
    if (sessionStorage.getItem('push-synced') === '1') return true;
    const sub = await enablePush({ prompt: false });
    if (sub) sessionStorage.setItem('push-synced', '1');
    return Boolean(sub);
  } catch {
    return false;
  }
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api.del('/auth/push/subscriptions', { endpoint: sub.endpoint });
  await sub.unsubscribe();
  try {
    sessionStorage.removeItem('push-synced');
  } catch {
    /* ignore */
  }
}

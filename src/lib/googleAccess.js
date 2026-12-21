/**
 * Who sees the Google connect buttons (D-184). While Google hasn't verified the platform's OAuth app,
 * the admin can hide "Connect Google Calendar" / "Connect Google Business Profile" from businesses
 * (non-test users would only hit Google's "access blocked" page) and still show them to the listed
 * tester emails, e.g. to record the verification video.
 */
import { getSetting } from '../modules/platform/settings.service.js';

/**
 * @param {'calendar'|'business'} feature
 * @param {{ email?: string|null }|null|undefined} user
 */
export async function googleOpenTo(feature, user) {
  const all = await getSetting('integrations');
  const on =
    feature === 'calendar'
      ? all.google?.calendarEnabled !== false
      : all.googleBusiness?.enabled !== false;
  if (on) return true;
  const email = String(user?.email ?? '').toLowerCase();
  if (!email) return false;
  return (all.google?.testers ?? []).some((t) => String(t).toLowerCase() === email);
}

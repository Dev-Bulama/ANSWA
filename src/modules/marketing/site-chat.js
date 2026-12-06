/**
 * Site chat: a chat bubble on the platform's own marketing pages (D-083).
 *
 * Admin → Settings → Maintenance & site picks one of:
 *   - "bot":    one of our own bots (by public id), loaded with our widget.js;
 *   - "script": a chat provider's embed code pasted as-is (Tawk.to, Crisp, Tidio, …).
 *
 * Pasted code runs under the marketing nonce CSP: every <script>/<style> tag gets the page nonce, and
 * the hosts the code loads from (found in the code, plus any the admin lists) are added to the
 * script/style/connect/frame/font/media sources, for platform pages only (not business pages).
 */
import { db } from '../../db/knex.js';
import { getSetting } from '../platform/settings.service.js';

/** Business-facing pages (shops, orders, bookings, hosted chat, forms…): never get the site chat. */
const BUSINESS_PAGES =
  /^\/(s|o|b|pay|book|c|f|r|u|review|l|billing|demo-site|widget|webhooks|voice|api|app)(\/|$|\.)/;

export const DOMAIN_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Hosts named in the pasted code (https://host…, //host…, wss://host…). */
export function hostsIn(code) {
  const out = new Set();
  for (const m of String(code ?? '').matchAll(/(?:https?:|wss?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) {
    const h = m[1].toLowerCase().replace(/\.$/, '');
    if (DOMAIN_RE.test(h)) out.add(h);
  }
  return [...out];
}

/** CSP sources for the pasted code: https + wss for every host (wildcards kept). */
export function cspSources(code, domains = []) {
  const hosts = new Set([...hostsIn(code), ...domains.map((d) => String(d).toLowerCase().trim())]);
  const list = [...hosts].filter((h) => DOMAIN_RE.test(h));
  return {
    web: list.map((h) => `https://${h}`),
    socket: list.flatMap((h) => [`https://${h}`, `wss://${h}`]),
  };
}

/** Adds the page nonce to every <script> and <style> tag that doesn't carry one. */
export function withNonce(html, nonce) {
  return String(html ?? '').replace(
    /<(script|style)\b(?![^>]*\snonce=)/gi,
    (_, tag) => `<${tag} nonce="${nonce}"`,
  );
}

let botCache = { id: null, key: null, at: 0 };
async function liveBotKey(id) {
  if (!id) return null;
  if (botCache.id === id && Date.now() - botCache.at < 30_000) return botCache.key;
  const bot = await db('bots').where({ public_id: id }).whereNull('deleted_at').first('public_id');
  botCache = { id, key: bot?.public_id ?? null, at: Date.now() };
  return botCache.key;
}
export function resetSiteChatCache() {
  botCache = { id: null, key: null, at: 0 };
}

/**
 * Sets `res.locals.siteChat` ({ botKey } or { html }) for platform pages and the extra CSP
 * sources in `res.locals.siteChatCsp`. Runs before the marketing CSP header is built.
 */
export function siteChatMiddleware() {
  return async (req, res, next) => {
    res.locals.siteChatCsp = { web: [], socket: [] };
    if (req.method !== 'GET' || BUSINESS_PAGES.test(req.path)) return next();
    try {
      const sc = (await getSetting('marketing'))?.siteChat ?? {};
      if (sc.mode === 'bot') {
        const botKey = await liveBotKey(sc.botId);
        if (botKey) res.locals.siteChat = { botKey };
      } else if (sc.mode === 'script' && String(sc.script ?? '').trim()) {
        res.locals.siteChat = { html: withNonce(sc.script, res.locals.cspNonce) };
        res.locals.siteChatCsp = cspSources(sc.script, sc.domains ?? []);
      }
    } catch {
      /* the page still renders without the chat */
    }
    next();
  };
}

/** Helmet directive helpers (a function may return several space-separated sources). */
export const extraWeb = (req, res) => (res.locals.siteChatCsp?.web ?? []).join(' ');
export const extraSocket = (req, res) => (res.locals.siteChatCsp?.socket ?? []).join(' ');

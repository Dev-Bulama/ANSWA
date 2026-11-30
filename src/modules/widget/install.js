/** Install helpers: embed snippet, "check my site", WordPress plugin zip. */
import JSZip from 'jszip';
import { env } from '../../config/env.js';
import { db } from '../../db/knex.js';
import { slugify } from '../../lib/ids.js';
import { AppError } from '../../lib/errors.js';
import { getFetcher } from '../kb/crawler.js';
import { normalizeSiteUrl } from '../onboarding/learn.js';

export const scriptUrl = () => `${env.APP_URL}/widget.js`;
export const snippet = (key) => `<script src="${scriptUrl()}" data-bot="${key}" async></script>`;
export const hostedUrl = (slug) => `${env.APP_URL}/c/${slug}`;

export async function installs(bot) {
  const rows = await db('widget_installs')
    .where({ bot_id: bot.id })
    .orderBy('last_seen_at', 'desc')
    .limit(20);
  return rows.map((r) => ({
    host: r.host,
    lastPageUrl: r.last_page_url,
    hits: r.hits,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at,
  }));
}

/**
 * Look for the widget on a page. "installed" = the widget has loaded there (we
 * got its ping); "found" = the snippet is in the HTML but hasn't loaded yet;
 * "not_found" otherwise (tag managers inject it later, so pings win).
 */
export async function checkSite(bot, rawUrl) {
  const url = normalizeSiteUrl(rawUrl);
  const host = new URL(url).hostname.replace(/^www\./, '');
  const ping = await db('widget_installs')
    .where({ bot_id: bot.id })
    .where((q) => q.where('host', host).orWhere('host', `www.${host}`))
    .first();
  let html = '';
  let reachable = true;
  try {
    const res = await getFetcher()(url, { timeoutMs: 12_000 });
    html = res.status < 400 ? res.text() : '';
    reachable = res.status < 400;
  } catch (err) {
    if (err instanceof AppError && /SSRF|BLOCKED|PRIVATE|URL/.test(err.code)) throw err;
    reachable = false;
  }
  const hasKey = html.includes(bot.public_id);
  const hasScript = /\/widget\.js/.test(html);
  const status = ping ? 'installed' : hasKey ? 'found' : 'not_found';
  return {
    url,
    status,
    reachable,
    snippetFound: hasKey,
    otherWidget: !hasKey && hasScript,
    lastSeenAt: ping?.last_seen_at ?? null,
  };
}

const phpString = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** A ready-to-upload WordPress plugin with this bot's key filled in. */
export async function wordpressZip({ bot, brand }) {
  const label = brand || 'AI';
  const slug = `${slugify(brand || 'ai', 30) || 'ai'}-chat`;
  const prefix = slug.replace(/-/g, '_');
  const php = `<?php
/**
 * Plugin Name: ${label} Chat
 * Description: Adds your ${label} AI chat assistant to every page of this site.
 * Version: 1.0.0
 * Requires at least: 6.3
 * Requires PHP: 7.4
 * License: GPL-2.0-or-later
 * Text Domain: ${slug}
 */

if (!defined('ABSPATH')) {
    exit;
}

define('${prefix.toUpperCase()}_BOT_KEY', ${phpString(bot.public_id)});
define('${prefix.toUpperCase()}_SCRIPT', ${phpString(scriptUrl())});

add_action('wp_enqueue_scripts', function () {
    wp_enqueue_script('${slug}-widget', ${prefix.toUpperCase()}_SCRIPT, array(), null, array('in_footer' => true, 'strategy' => 'async'));
});

add_filter('script_loader_tag', function ($tag, $handle) {
    if ('${slug}-widget' !== $handle) {
        return $tag;
    }
    return str_replace(' src=', ' data-bot="' . esc_attr(${prefix.toUpperCase()}_BOT_KEY) . '" src=', $tag);
}, 10, 2);
`;
  const readme = `=== ${label} Chat ===
Requires at least: 6.3
Requires PHP: 7.4
Stable tag: 1.0.0
License: GPLv2 or later

Adds your ${label} AI chat assistant (${bot.name}) to your website.

== Installation ==
1. In WordPress, go to Plugins > Add New > Upload Plugin.
2. Choose this zip file and click Install Now, then Activate.
3. Visit your site: the chat button appears in the corner.

Change colours, greeting and behaviour from your ${label} dashboard; no plugin update needed.
`;
  const zip = new JSZip();
  const dir = zip.folder(slug);
  dir.file(`${slug}.php`, php);
  dir.file('readme.txt', readme);
  return {
    filename: `${slug}.zip`,
    buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
  };
}

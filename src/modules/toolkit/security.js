/**
 * Passive security scan (Phase 9). Verified domains only. Looks at what any visitor's browser can
 * already see: response headers, the TLS certificate, mixed content, whether well-known sensitive
 * paths answer (HEAD request / status only, contents are never downloaded), CMS fingerprints,
 * Google Safe Browsing and the domain's SPF/DKIM/DMARC records. No exploitation, no brute forcing,
 * no form submissions; requests are few and spaced out.
 */
import crypto from 'node:crypto';
import { parse } from 'node-html-parser';
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
import { getSetting, getSecret } from '../platform/settings.service.js';
import { webDriver, withSiteDriver } from '../../adapters/web/index.js';
import { emit } from '../../lib/events.js';
import { mailDomain, nextRun } from './sites.js';
import { aiText } from './ai.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86400_000;

export const CATEGORIES = {
  headers: 'Security headers',
  tls: 'HTTPS & certificate',
  content: 'Mixed content',
  exposure: 'Exposed files',
  cms: 'Website software',
  reputation: 'Blacklists',
  email: 'Email security',
};

// ---------------------------------------------------------------- header fixes per server

const HEADERS = {
  'strict-transport-security': {
    title: 'HSTS (Strict-Transport-Security)',
    why: 'Tells browsers to always use HTTPS for your site, even if someone types http://.',
    value: 'max-age=31536000; includeSubDomains',
    severity: 'medium',
  },
  'content-security-policy': {
    title: 'Content-Security-Policy',
    why: 'Limits which scripts can run on your pages, the main defence against injected scripts.',
    value: "upgrade-insecure-requests; frame-ancestors 'self'",
    severity: 'medium',
  },
  'x-frame-options': {
    title: 'X-Frame-Options',
    why: 'Stops other sites from showing your pages inside a frame to trick visitors (clickjacking).',
    value: 'SAMEORIGIN',
    severity: 'low',
  },
  'x-content-type-options': {
    title: 'X-Content-Type-Options',
    why: 'Stops browsers guessing file types, which attackers can abuse.',
    value: 'nosniff',
    severity: 'low',
  },
  'referrer-policy': {
    title: 'Referrer-Policy',
    why: 'Keeps the full address of your pages private when visitors click links to other sites.',
    value: 'strict-origin-when-cross-origin',
    severity: 'low',
  },
  'permissions-policy': {
    title: 'Permissions-Policy',
    why: 'Turns off browser features your site doesn’t use (camera, microphone, location).',
    value: 'camera=(), microphone=(), geolocation=()',
    severity: 'low',
  },
};

/** Copy-paste fixes for a set of missing headers, per server type. */
export function headerFixes(missing) {
  const rows = missing.map((h) => [
    h.replace(/(^|-)([a-z])/g, (_, d, c) => `${d}${c.toUpperCase()}`),
    HEADERS[h].value,
  ]);
  return {
    apache: `# .htaccess (Apache, LiteSpeed)\n<IfModule mod_headers.c>\n${rows.map(([k, v]) => `  Header always set ${k} "${v.replace(/"/g, '\\"')}"`).join('\n')}\n</IfModule>`,
    hpanel: `# Hostinger hPanel: File Manager → public_html → .htaccess, add at the top:\n<IfModule mod_headers.c>\n${rows.map(([k, v]) => `  Header always set ${k} "${v.replace(/"/g, '\\"')}"`).join('\n')}\n</IfModule>`,
    nginx: `# nginx: inside your server { } block, then reload nginx\n${rows.map(([k, v]) => `add_header ${k} "${v.replace(/"/g, '\\"')}" always;`).join('\n')}`,
    cloudflare: `Cloudflare dashboard → Rules → Transform Rules → Modify Response Header → Create rule\nFor all incoming requests, "Set static":\n${rows.map(([k, v]) => `  ${k}: ${v}`).join('\n')}`,
  };
}

// ---------------------------------------------------------------- helpers

async function get(url, cfg, opts = {}) {
  try {
    return await webDriver().fetch(url, {
      headers: { 'user-agent': cfg.userAgent },
      timeoutMs: 15_000,
      maxBytes: 2_000_000,
      ...opts,
    });
  } catch (err) {
    return { status: 0, error: err.message, headers: {}, redirects: [], text: () => '' };
  }
}

const f = (category, severity, code, title, detail = null, fix = null, fixes = null) => ({
  category,
  severity,
  code,
  title,
  detail,
  fix,
  fixes,
});

export const EXPOSED_PATHS = [
  ['/.env', 'Environment file (often holds passwords and API keys)'],
  ['/.git/HEAD', 'Git repository (can expose your source code)'],
  ['/.git/config', 'Git configuration'],
  ['/wp-config.php.bak', 'WordPress configuration backup'],
  ['/wp-config.php~', 'WordPress configuration backup'],
  ['/backup.zip', 'Site backup archive'],
  ['/backup.sql', 'Database backup'],
  ['/db.sql', 'Database backup'],
  ['/dump.sql', 'Database backup'],
  ['/.DS_Store', 'Folder index file'],
  ['/phpinfo.php', 'PHP info page (shows server details)'],
  ['/.htpasswd', 'Password file'],
];

const LISTING_PATHS = ['/wp-content/uploads/', '/uploads/', '/images/', '/backup/'];

export function fingerprint(html, headers) {
  const out = { cms: null, version: null, plugins: [], server: null, poweredBy: null };
  const gen =
    parse(html)
      .querySelectorAll('meta')
      .find((m) => (m.getAttribute('name') ?? '').toLowerCase() === 'generator')
      ?.getAttribute('content') ?? '';
  const wp = gen.match(/WordPress\s*([\d.]+)?/i);
  if (wp || /\/wp-content\/|\/wp-includes\//.test(html)) {
    out.cms = 'WordPress';
    out.version = wp?.[1] ?? html.match(/wp-(?:includes|emoji)[^"']*?ver=([\d.]+)/)?.[1] ?? null;
    out.plugins = [
      ...new Set(
        [...html.matchAll(/\/wp-content\/plugins\/([a-z0-9-]+)\//gi)].map((m) =>
          m[1].toLowerCase(),
        ),
      ),
    ].slice(0, 30);
  } else if (/cdn\.shopify\.com|Shopify\.theme/i.test(html)) out.cms = 'Shopify';
  else if (/static\.wixstatic\.com|wix\.com/i.test(html) || /wix/i.test(gen)) out.cms = 'Wix';
  else if (/squarespace/i.test(gen) || /static1\.squarespace\.com/.test(html))
    out.cms = 'Squarespace';
  else if (/joomla/i.test(gen)) {
    out.cms = 'Joomla';
    out.version = gen.match(/([\d.]+)/)?.[1] ?? null;
  } else if (/drupal/i.test(gen) || /\/sites\/default\/files\//.test(html)) {
    out.cms = 'Drupal';
    out.version = gen.match(/Drupal\s*([\d.]+)/i)?.[1] ?? null;
  } else if (/webflow/i.test(gen)) out.cms = 'Webflow';
  else if (gen) out.cms = gen.split(/\s/)[0].slice(0, 40);
  out.server = headers?.server ? String(headers.server).slice(0, 80) : null;
  out.poweredBy = headers?.['x-powered-by'] ? String(headers['x-powered-by']).slice(0, 80) : null;
  return out;
}

const cmp = (a, b) => {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

async function latestWordPress(cfg) {
  try {
    const r = await webDriver().fetch(cfg.wordpressVersionUrl, {
      timeoutMs: 8000,
      maxBytes: 200_000,
    });
    const j = JSON.parse(r.text());
    return j.offers?.[0]?.current ?? (cfg.latestWordPress || null);
  } catch {
    return cfg.latestWordPress || null;
  }
}

export function parseSpf(records) {
  const spf = records.filter((r) => /^v=spf1\b/i.test(r));
  if (!spf.length) return { found: false };
  const r = spf[0];
  // Mechanisms that cost a DNS lookup (RFC 7208 §4.6.4).
  const lookups = r
    .split(/\s+/)
    .map((t) => t.replace(/^[+~?-]/, '').toLowerCase())
    .filter((t) => /^(include:|a$|a:|a\/|mx$|mx:|mx\/|ptr|exists:|redirect=)/.test(t)).length;
  const all = r.match(/([~?+-])all\b/i)?.[1] ?? null;
  return { found: true, record: r, multiple: spf.length > 1, lookups, all };
}

export function parseDmarc(records) {
  const r = records.find((x) => /^v=DMARC1\b/i.test(x));
  if (!r) return { found: false };
  const tags = Object.fromEntries(
    r
      .split(';')
      .map((p) =>
        p
          .trim()
          .split('=')
          .map((s) => s.trim()),
      )
      .filter((x) => x.length === 2)
      .map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    found: true,
    record: r,
    policy: (tags.p ?? 'none').toLowerCase(),
    rua: tags.rua ?? null,
  };
}

// ---------------------------------------------------------------- the scan

export async function scanSite(site) {
  const cfg = await getSetting('toolkit');
  const findings = [];
  const facts = {};
  const home = site.home_url.replace(/^http:/, 'https:');
  const host = new URL(home).hostname;

  // 1. Homepage over HTTPS: headers, cookies, mixed content, fingerprint
  const res = await get(home, cfg);
  facts.httpsStatus = res.status;
  if (res.status === 0 || res.status >= 500) {
    findings.push(
      f(
        'tls',
        'critical',
        'https_unreachable',
        'Your site doesn’t load over HTTPS',
        res.error ?? `It answered ${res.status}.`,
        'Turn on SSL in your hosting panel (most hosts include a free Let’s Encrypt certificate).',
      ),
    );
  }
  const h = res.headers ?? {};
  const html = res.status && res.status < 400 ? res.text() : '';
  if (res.status && res.status < 500) {
    const missing = Object.keys(HEADERS).filter((k) => !h[k]);
    for (const k of Object.keys(HEADERS))
      if (h[k]) findings.push(f('headers', 'pass', `hdr_${k}`, `${HEADERS[k].title} is set`));
    if (missing.length) {
      const sev =
        missing.includes('strict-transport-security') || missing.includes('content-security-policy')
          ? 'medium'
          : 'low';
      findings.push(
        f(
          'headers',
          sev,
          'headers_missing',
          `${missing.length} security header${missing.length > 1 ? 's are' : ' is'} missing`,
          missing.map((k) => `• ${HEADERS[k].title}: ${HEADERS[k].why}`).join('\n'),
          'Add the headers below for your server type. Test your site afterwards; if something breaks, remove Content-Security-Policy first.',
          headerFixes(missing),
        ),
      );
    }
    const cookies = [h['set-cookie']].flat().filter(Boolean);
    const weak = cookies.filter((c) => !/;\s*secure/i.test(c) || !/;\s*httponly/i.test(c));
    if (weak.length)
      findings.push(
        f(
          'headers',
          'low',
          'cookie_flags',
          'Cookies without Secure or HttpOnly',
          `${weak.length} cookie${weak.length > 1 ? 's' : ''} set by your homepage can be read by scripts or sent over plain HTTP.`,
          'Set the Secure and HttpOnly flags on session cookies (WordPress plugins and most frameworks have a setting for this).',
        ),
      );
    const version = [h.server, h['x-powered-by']].filter(Boolean).join(' · ');
    if (/\d+\.\d+/.test(version))
      findings.push(
        f(
          'headers',
          'low',
          'version_disclosure',
          'Your server announces its software version',
          version,
          'Hide version numbers: Apache “ServerTokens Prod”, nginx “server_tokens off;”, PHP “expose_php = Off”.',
        ),
      );
  }

  // 2. http → https redirect
  const plain = await get(home.replace(/^https:/, 'http:'), cfg, {
    maxBytes: 64 * 1024,
    maxRedirects: 3,
  });
  const finalUrl = plain.redirects?.at(-1) ?? null;
  if (plain.status && plain.status < 400 && !(finalUrl ?? '').startsWith('https:'))
    findings.push(
      f(
        'tls',
        'high',
        'no_https_redirect',
        'Visitors on http:// aren’t sent to https://',
        'People who type your address without https stay on an insecure connection.',
        'Force HTTPS in your hosting panel (hPanel: Websites → Security → SSL → Force HTTPS), or add a 301 redirect in .htaccess.',
        {
          apache:
            'RewriteEngine On\nRewriteCond %{HTTPS} off\nRewriteRule ^(.*)$ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]',
          nginx:
            'server {\n  listen 80;\n  server_name example.com www.example.com;\n  return 301 https://$host$request_uri;\n}',
          cloudflare: 'SSL/TLS → Edge Certificates → Always Use HTTPS: On',
        },
      ),
    );
  else if (plain.status)
    findings.push(f('tls', 'pass', 'https_redirect', 'http:// redirects to https://'));

  // 3. TLS certificate
  try {
    const t = await webDriver().tls(host);
    facts.tls = { protocol: t.protocol, issuer: t.issuer, validTo: t.validTo, chain: t.chain };
    const days = t.validTo ? Math.floor((new Date(t.validTo) - Date.now()) / DAY) : null;
    if (!t.authorized)
      findings.push(
        f(
          'tls',
          'critical',
          'cert_invalid',
          'Browsers don’t trust your certificate',
          t.error,
          'Reissue the SSL certificate in your hosting panel and make sure the full chain (intermediate certificates) is installed.',
        ),
      );
    else if (days != null && days < 14)
      findings.push(
        f(
          'tls',
          days < 0 ? 'critical' : 'high',
          'cert_expiring',
          days < 0 ? 'Your certificate has expired' : `Your certificate expires in ${days} days`,
          `Issued by ${t.issuer ?? 'unknown'}.`,
          'Turn on auto-renew in your hosting panel, or renew the certificate now.',
        ),
      );
    else
      findings.push(
        f(
          'tls',
          'pass',
          'cert_ok',
          `Valid certificate from ${t.issuer ?? 'a trusted issuer'}${days != null ? `, ${days} days left` : ''}`,
        ),
      );
    if (t.protocol && /TLSv1(\.0|\.1)?$/.test(t.protocol))
      findings.push(
        f(
          'tls',
          'high',
          'old_tls',
          `Old encryption protocol (${t.protocol})`,
          'TLS 1.0 and 1.1 are retired.',
          'Enable TLS 1.2 and 1.3 only in your server or CDN settings.',
        ),
      );
  } catch (err) {
    if (res.status)
      findings.push(
        f('tls', 'medium', 'tls_check_failed', 'We couldn’t inspect your certificate', err.message),
      );
  }

  // 4. Mixed content
  if (html && home.startsWith('https:')) {
    const root = parse(html);
    const insecure = new Set();
    for (const [sel, attr] of [
      ['script[src]', 'src'],
      ['img[src]', 'src'],
      ['iframe[src]', 'src'],
      ['link[href]', 'href'],
      ['source[src]', 'src'],
      ['video[src]', 'src'],
      ['audio[src]', 'src'],
      ['form[action]', 'action'],
    ]) {
      for (const el of root.querySelectorAll(sel)) {
        const v = el.getAttribute(attr) ?? '';
        if (sel === 'link[href]' && !/stylesheet|icon|preload/i.test(el.getAttribute('rel') ?? ''))
          continue;
        if (/^http:\/\//i.test(v)) insecure.add(v.slice(0, 200));
      }
    }
    if (insecure.size)
      findings.push(
        f(
          'content',
          insecure.size > 3 ? 'high' : 'medium',
          'mixed_content',
          `${insecure.size} item${insecure.size > 1 ? 's load' : ' loads'} over insecure http://`,
          [...insecure].slice(0, 10).join('\n'),
          'Change these addresses to https:// (WordPress: the “Better Search Replace” plugin can update old links). Adding the header “Content-Security-Policy: upgrade-insecure-requests” also helps.',
        ),
      );
    else
      findings.push(
        f('content', 'pass', 'no_mixed_content', 'No insecure (http://) content on your homepage'),
      );
  }

  // 5. Exposed paths: status only, compared against a page that can't exist
  const origin = new URL(home).origin;
  const probe = await get(`${origin}/${crypto.randomBytes(8).toString('hex')}.txt`, cfg, {
    method: 'HEAD',
    maxBytes: 1024,
  });
  const softOk = probe.status === 200;
  const probeType = String(probe.headers?.['content-type'] ?? '');
  const exposed = [];
  for (const [path, what] of EXPOSED_PATHS) {
    await sleep(Math.min(cfg.crawl.delayMs, 200));
    const r = await get(`${origin}${path}`, cfg, {
      method: 'HEAD',
      maxBytes: 1024,
      maxRedirects: 0,
    });
    const type = String(r.headers?.['content-type'] ?? '');
    const len = Number(r.headers?.['content-length'] ?? -1);
    if (r.status !== 200) continue;
    if (softOk && /text\/html/i.test(type) && type === probeType) continue; // “soft 404” page
    if (/text\/html/i.test(type) && !/phpinfo/.test(path)) continue;
    if (len === 0) continue;
    exposed.push({ path, what });
  }
  if (exposed.length)
    findings.push(
      f(
        'exposure',
        exposed.some((e) => /env|git|sql|htpasswd|config/.test(e.path)) ? 'critical' : 'high',
        'exposed_files',
        `${exposed.length} sensitive file${exposed.length > 1 ? 's are' : ' is'} publicly reachable`,
        exposed.map((e) => `• ${e.path}: ${e.what}`).join('\n'),
        'Delete these files from your web folder (or move them outside public_html). If a .env or config file was exposed, change every password and API key in it.',
        {
          apache:
            '# .htaccess: block hidden files and backups\n<FilesMatch "^\\.|\\.(sql|bak|zip|tar|gz|env)$">\n  Require all denied\n</FilesMatch>\nRedirectMatch 404 /\\.git',
          nginx:
            'location ~ /\\.(?!well-known) { deny all; }\nlocation ~* \\.(sql|bak|zip|tar|gz|env)$ { deny all; }',
        },
      ),
    );
  else
    findings.push(
      f('exposure', 'pass', 'no_exposed_files', 'No common sensitive files are reachable'),
    );
  // Directory listing (first 4 KB only, to read the page title)
  for (const path of LISTING_PATHS) {
    await sleep(Math.min(cfg.crawl.delayMs, 200));
    const r = await get(`${origin}${path}`, cfg, { maxBytes: 4096, maxRedirects: 1 });
    if (r.status === 200 && /<title>\s*Index of/i.test(r.text())) {
      findings.push(
        f(
          'exposure',
          'medium',
          'dir_listing',
          `Folder contents are listed at ${path}`,
          'Anyone can browse every file in this folder.',
          'Turn off directory listing: add “Options -Indexes” to .htaccess (Apache) or “autoindex off;” (nginx).',
          { apache: 'Options -Indexes', nginx: 'autoindex off;' },
        ),
      );
      break;
    }
  }

  // 6. CMS
  if (html) {
    const fp = fingerprint(html, h);
    facts.cms = fp;
    if (fp.cms === 'WordPress') {
      const latest = await latestWordPress(cfg);
      if (fp.version && latest && cmp(fp.version, latest) < 0)
        findings.push(
          f(
            'cms',
            cmp(
              fp.version.split('.').slice(0, 2).join('.'),
              latest.split('.').slice(0, 2).join('.'),
            ) < 0
              ? 'high'
              : 'medium',
            'wp_outdated',
            `WordPress ${fp.version} is out of date (latest ${latest})`,
            'Old versions have known security holes that bots scan for.',
            'Update WordPress in Dashboard → Updates (back up first). Turn on automatic minor updates.',
          ),
        );
      else if (fp.version)
        findings.push(
          f(
            'cms',
            'pass',
            'wp_current',
            `WordPress ${fp.version}${latest ? ' is up to date' : ''}`,
          ),
        );
      if (fp.version)
        findings.push(
          f(
            'cms',
            'low',
            'wp_version_shown',
            'Your WordPress version is visible in the page',
            `The page shows version ${fp.version}.`,
            'Hide it with a security plugin (for example Wordfence or Solid Security) or remove the generator tag.',
          ),
        );
      if (fp.plugins.length)
        findings.push(
          f(
            'cms',
            'info',
            'wp_plugins',
            `${fp.plugins.length} WordPress plugin${fp.plugins.length > 1 ? 's' : ''} detected`,
            fp.plugins.join(', '),
            'Keep every plugin updated and delete the ones you don’t use. Outdated plugins are the most common way WordPress sites are hacked.',
          ),
        );
    } else if (fp.cms)
      findings.push(
        f(
          'cms',
          'info',
          'cms_detected',
          `Built with ${fp.cms}${fp.version ? ` ${fp.version}` : ''}`,
          ['Shopify', 'Wix', 'Squarespace', 'Webflow'].includes(fp.cms)
            ? 'Hosted platforms keep their own software updated for you.'
            : null,
          ['Shopify', 'Wix', 'Squarespace', 'Webflow'].includes(fp.cms)
            ? null
            : 'Keep the software and its extensions up to date.',
        ),
      );
  }

  // 7. Safe Browsing
  if (cfg.safeBrowsing.enabled) {
    const key = await getSecret('toolkit.safeBrowsing.apiKey');
    if (key && env.DEMO_MODE !== 'on') {
      try {
        const matches = await webDriver().safeBrowsing([home, `http://${host}/`], key, cfg);
        facts.safeBrowsing = { checked: true, matches };
        if (matches.length)
          findings.push(
            f(
              'reputation',
              'critical',
              'blacklisted',
              'Google flags your site as dangerous',
              matches.map((m) => `${m.threat}: ${m.url}`).join('\n'),
              'Your site may be hacked. Clean it (or restore a clean backup), change all passwords, then request a review in Google Search Console → Security issues.',
            ),
          );
        else
          findings.push(
            f('reputation', 'pass', 'not_blacklisted', 'Not on Google’s Safe Browsing blacklist'),
          );
      } catch (err) {
        logger.warn({ err: err.message }, 'Safe Browsing check failed');
      }
    } else if (env.DEMO_MODE !== 'off') {
      facts.safeBrowsing = { checked: true, demo: true, matches: [] };
      findings.push(
        f(
          'reputation',
          'pass',
          'not_blacklisted',
          'Not on Google’s Safe Browsing blacklist (sample check)',
        ),
      );
    }
  }

  // 8. Email records
  const md = mailDomain(host);
  const txt = (name) =>
    webDriver()
      .resolveTxt(name)
      .catch(() => []);
  const spf = parseSpf(await txt(md));
  const dmarc = parseDmarc(await txt(`_dmarc.${md}`));
  const dkim = [];
  for (const sel of cfg.dkimSelectors) {
    const recs = await txt(`${sel}._domainkey.${md}`);
    if (recs.some((r) => /(^|;)\s*p=[A-Za-z0-9+/]/.test(r) || /v=DKIM1/i.test(r))) dkim.push(sel);
  }
  facts.email = { domain: md, spf, dmarc, dkim };
  if (!spf.found)
    findings.push(
      f(
        'email',
        'high',
        'spf_missing',
        'No SPF record',
        'Anyone can send email pretending to be @' +
          md +
          ', and your real emails may land in spam.',
        `Add a TXT record on ${md}: v=spf1 include:<your email provider> ~all (your provider’s help page lists the exact include).`,
      ),
    );
  else {
    if (spf.multiple)
      findings.push(
        f(
          'email',
          'high',
          'spf_multiple',
          'More than one SPF record',
          'Receivers treat two SPF records as an error.',
          'Merge them into one record with all the include: parts.',
        ),
      );
    if (spf.all === '+' || !spf.all)
      findings.push(
        f(
          'email',
          'high',
          'spf_open',
          'Your SPF record allows anyone to send',
          spf.record,
          'End the record with ~all (or -all once you’re sure every sender is listed).',
        ),
      );
    if (spf.lookups > 10)
      findings.push(
        f(
          'email',
          'medium',
          'spf_lookups',
          `SPF needs ${spf.lookups} DNS lookups (the limit is 10)`,
          spf.record,
          'Remove senders you no longer use, or replace include: entries with ip4: ranges.',
        ),
      );
    if (!spf.multiple && spf.all && spf.all !== '+' && spf.lookups <= 10)
      findings.push(f('email', 'pass', 'spf_ok', 'SPF record is set'));
  }
  if (!dmarc.found)
    findings.push(
      f(
        'email',
        'medium',
        'dmarc_missing',
        'No DMARC record',
        'DMARC tells receivers what to do with emails that fail SPF/DKIM, and sends you reports.',
        `Start safely with a TXT record on _dmarc.${md}: v=DMARC1; p=none; rua=mailto:dmarc@${md} — then move to p=quarantine after a few weeks of clean reports.`,
      ),
    );
  else if (dmarc.policy === 'none')
    findings.push(
      f(
        'email',
        'low',
        'dmarc_none',
        'DMARC is in monitoring mode (p=none)',
        dmarc.record,
        'Once reports show your real senders pass, change to p=quarantine, then p=reject.',
      ),
    );
  else findings.push(f('email', 'pass', 'dmarc_ok', `DMARC policy: ${dmarc.policy}`));
  if (!dkim.length)
    findings.push(
      f(
        'email',
        'low',
        'dkim_unknown',
        'No DKIM key found on common selectors',
        `We checked: ${cfg.dkimSelectors.join(', ')}. Your provider may use a different name.`,
        'Turn on DKIM signing in your email provider’s settings and publish the record they give you.',
      ),
    );
  else findings.push(f('email', 'pass', 'dkim_ok', `DKIM key found (${dkim.join(', ')})`));

  return { findings, facts };
}

const DEDUCT = { critical: 25, high: 15, medium: 8, low: 3, info: 0, pass: 0 };
export function scoreFindings(findings) {
  const score = Math.max(0, 100 - findings.reduce((s, x) => s + DEDUCT[x.severity], 0));
  const grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';
  return { score, grade };
}

export async function remediationPlan(ws, site, findings) {
  const todo = findings
    .filter((x) => ['critical', 'high', 'medium'].includes(x.severity))
    .sort((a, b) => DEDUCT[b.severity] - DEDUCT[a.severity]);
  if (!todo.length)
    return 'Nothing urgent. Keep your website software updated and re-scan monthly.';
  const ai = await aiText(ws, {
    system: `You help a small-business owner secure their website ${site.domain}. Write a short, numbered action plan (max 6 steps) in plain English, most urgent first. Only use the findings given. No jargon without a one-line explanation.`,
    prompt: todo
      .map((x) => `[${x.severity}] ${x.title}. ${x.detail ?? ''} Fix: ${x.fix ?? ''}`)
      .join('\n'),
    maxTokens: 500,
  });
  if (ai) return ai;
  return todo
    .slice(0, 6)
    .map((x, i) => `${i + 1}. ${x.title}. ${x.fix ?? ''}`.trim())
    .join('\n');
}

export async function runScan(scanId) {
  const scan = await db('security_scans').where({ id: scanId }).first();
  if (!scan || scan.status === 'done') return;
  const site = await db('toolkit_sites').where({ id: scan.site_id }).first();
  const ws = site && (await db('workspaces').where({ id: site.workspace_id }).first());
  if (!site || !ws || !site.verified_at) {
    await db('security_scans')
      .where({ id: scan.id })
      .update({ status: 'failed', error: 'The domain isn’t verified', finished_at: new Date() });
    return;
  }
  await db('security_scans')
    .where({ id: scan.id })
    .update({ status: 'running', started_at: new Date() });
  try {
    const { findings, facts } = await withSiteDriver(site, () => scanSite(site));
    const { score, grade } = scoreFindings(findings);
    const plan = await remediationPlan(ws, site, findings);
    const counts = Object.fromEntries(
      Object.keys(DEDUCT).map((k) => [k, findings.filter((x) => x.severity === k).length]),
    );
    await db.transaction(async (trx) => {
      await trx('security_findings').insert(
        findings.map((x) => ({
          workspace_id: scan.workspace_id,
          scan_id: scan.id,
          category: x.category,
          severity: x.severity,
          code: x.code,
          title: x.title.slice(0, 200),
          detail: x.detail,
          fix: x.fix,
          fixes: x.fixes ? JSON.stringify(x.fixes) : null,
        })),
      );
      await trx('security_scans')
        .where({ id: scan.id })
        .update({
          status: 'done',
          score,
          grade,
          plan,
          summary: JSON.stringify({ counts, facts }),
          finished_at: new Date(),
        });
      const upd = { security_score: score, updated_at: new Date() };
      if (site.security_schedule !== 'off') upd.next_security_at = nextRun(site.security_schedule);
      await trx('toolkit_sites').where({ id: site.id }).update(upd);
    });
    await emit('toolkit.scan_done', {
      workspaceId: ws.id,
      siteId: site.id,
      scanId: scan.id,
      score,
      previous: site.security_score,
      trigger: scan.trigger,
      critical: counts.critical + counts.high,
    });
  } catch (err) {
    logger.warn({ err: err.message, scanId }, 'security scan failed');
    await db('security_scans')
      .where({ id: scan.id })
      .update({
        status: 'failed',
        error: String(err.message).slice(0, 300),
        finished_at: new Date(),
      });
  }
}

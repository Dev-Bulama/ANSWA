/**
 * Email rendering. Admin-editable templates use {{variable}} placeholders
 * (HTML-escaped). We deliberately don't use EJS for editable templates: EJS
 * would let template text run arbitrary JavaScript (D-017).
 * The responsive table-based layout is shared by every system email.
 */

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Replace {{ var }} (escaped) and {{{ var }}} (raw, only for trusted vars like button HTML). */
export function interpolate(template, vars, { html = true } = {}) {
  return String(template)
    .replace(/\{\{\{\s*([\w.]+)\s*\}\}\}/g, (_, k) => String(lookup(vars, k) ?? ''))
    .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => {
      const v = lookup(vars, k) ?? '';
      return html ? escapeHtml(v) : String(v);
    });
}

function lookup(obj, pathStr) {
  return pathStr.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** Bulletproof button (table-based so Outlook renders it). */
export function button(url, label, color) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0"><tr><td style="border-radius:8px;background:${escapeHtml(color)}"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 22px;font-family:Inter,Segoe UI,Arial,sans-serif;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${escapeHtml(label)}</a></td></tr></table>`;
}

export function layout({ bodyHtml, brand, preheader = '' }) {
  const color = brand.primaryColor || '#4f46e5';
  const name = escapeHtml(brand.name);
  const logo = brand.logoUrl
    ? `<img src="${escapeHtml(brand.logoUrl)}" alt="${name}" height="32" style="height:32px;border:0">`
    : `<span style="font-size:20px;font-weight:700;color:${escapeHtml(color)}">${name}</span>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${name}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7;">
<span style="display:none!important;opacity:0;color:transparent;height:0;width:0;overflow:hidden">${escapeHtml(preheader)}</span>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f4f5f7"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px">
<tr><td style="padding:0 8px 20px">${logo}</td></tr>
<tr><td style="background:#ffffff;border-radius:12px;padding:32px;font-family:Inter,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2937">${bodyHtml}</td></tr>
<tr><td style="padding:20px 8px;font-family:Inter,Segoe UI,Arial,sans-serif;font-size:12px;line-height:1.5;color:#6b7280">
${name}${brand.address ? ` · ${escapeHtml(brand.address)}` : ''}<br>
${brand.supportEmail ? `Need help? <a href="mailto:${escapeHtml(brand.supportEmail)}" style="color:#6b7280">${escapeHtml(brand.supportEmail)}</a>` : ''}
</td></tr></table></td></tr></table></body></html>`;
}

/** Plain-text fallback from HTML when a template has no text body. */
export function htmlToText(html) {
  return String(html)
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)')
    .replace(/<(br|\/p|\/tr|\/h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Contacts CSV import (preview → map columns → import) and export. */
import Papa from 'papaparse';
import { db } from '../../db/knex.js';
import { AppError } from '../../lib/errors.js';
import { newPublicId } from '../../lib/ids.js';
import { normalizePhone } from '../../lib/phone.js';
import { contactsQuery, findDuplicate } from './contacts.js';
import { logActivity } from './activity.js';
import { queueScore } from './scoring.js';

export const MAX_IMPORT_ROWS = 5000;
const STANDARD = [
  'name',
  'first_name',
  'last_name',
  'email',
  'phone',
  'company',
  'city',
  'country',
  'lifecycle',
  'tags',
];
const GUESS = [
  [/^(full\s*)?name$|^contact$|^customer$/i, 'name'],
  [/^first[\s_-]*name$|^given/i, 'first_name'],
  [/^(last|sur)[\s_-]*name$|^family/i, 'last_name'],
  [/e-?mail/i, 'email'],
  [/phone|mobile|whatsapp|tel/i, 'phone'],
  [/company|business|organi[sz]ation/i, 'company'],
  [/city|town/i, 'city'],
  [/country/i, 'country'],
  [/stage|status|lifecycle/i, 'lifecycle'],
  [/tags?|labels?|groups?/i, 'tags'],
];

function parse(text) {
  const res = Papa.parse(String(text).replace(/^\uFEFF/, ''), {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.trim(),
  });
  if (!res.meta.fields?.length)
    throw new AppError('BAD_CSV', 'We couldn’t find a header row in that file.', 422);
  if (res.data.length > MAX_IMPORT_ROWS)
    throw new AppError(
      'TOO_MANY_ROWS',
      `Import up to ${MAX_IMPORT_ROWS.toLocaleString('en')} contacts at a time.`,
      422,
    );
  return res;
}

export async function previewImport(repo, text) {
  const res = parse(text);
  const fields = await repo.table('contact_fields').select('key', 'label');
  const mapping = {};
  for (const h of res.meta.fields) {
    const custom = fields.find(
      (f) => f.key === h.toLowerCase() || f.label.toLowerCase() === h.toLowerCase(),
    );
    mapping[h] = custom
      ? `custom:${custom.key}`
      : (GUESS.find(([re]) => re.test(h))?.[1] ?? 'ignore');
  }
  return {
    headers: res.meta.fields,
    sample: res.data.slice(0, 5),
    total: res.data.length,
    mapping,
    targets: [...STANDARD, ...fields.map((f) => `custom:${f.key}`), 'ignore'],
    fields: fields.map((f) => ({ key: f.key, label: f.label })),
  };
}

async function tagIdsByName(repo, names) {
  const ids = [];
  for (const raw of names) {
    const name = raw.trim().slice(0, 48);
    if (!name) continue;
    let t = await repo.table('tags').where({ name }).first('id');
    if (!t) {
      await db.raw(
        'INSERT IGNORE INTO tags (public_id, workspace_id, name, color) VALUES (?,?,?,?)',
        [newPublicId(), repo.workspaceId, name, 'gray'],
      );
      t = await repo.table('tags').where({ name }).first('id');
    }
    ids.push(t.id);
  }
  return ids;
}

/**
 * `consent`: the business confirmed everyone in the file agreed to hear from it (D-215). Each contact
 * with an email or phone gets a marketing consent for every channel, unless they already said no.
 */
export async function runImport(
  ctx,
  text,
  mapping,
  { tagIds = [], updateExisting = true, consent = false } = {},
) {
  const res = parse(text);
  const extraTags = tagIds.length
    ? await ctx.repo.table('tags').whereIn('public_id', tagIds).pluck('id')
    : [];
  const out = { created: 0, updated: 0, skipped: 0, errors: [], consented: 0 };
  for (const [i, r] of res.data.entries()) {
    const v = {};
    const custom = {};
    let tags = [];
    for (const [h, target] of Object.entries(mapping)) {
      const val = String(r[h] ?? '').trim();
      if (!val || target === 'ignore') continue;
      if (target.startsWith('custom:')) custom[target.slice(7)] = val.slice(0, 500);
      else if (target === 'tags') tags = val.split(/[,;|]/);
      else v[target] = val;
    }
    const name =
      (v.name || [v.first_name, v.last_name].filter(Boolean).join(' ')).slice(0, 160) || null;
    const email =
      v.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)
        ? v.email.toLowerCase().slice(0, 191)
        : null;
    const phone = v.phone ? normalizePhone(v.phone, ctx.workspace.country) : null;
    if (v.email && !email) {
      out.errors.push({ row: i + 2, message: `“${v.email}” isn’t a valid email` });
      out.skipped += 1;
      continue;
    }
    if (!name && !email && !phone) {
      out.skipped += 1;
      continue;
    }
    const lifecycle = ['visitor', 'lead', 'customer'].includes(String(v.lifecycle).toLowerCase())
      ? String(v.lifecycle).toLowerCase()
      : null;
    const existing = await findDuplicate(ctx.repo, { email, phone });
    let id;
    if (existing) {
      if (!updateExisting) {
        out.skipped += 1;
        continue;
      }
      const fill = {};
      if (name && !existing.name) fill.name = name;
      if (email && !existing.email) fill.email = email;
      if (phone && !existing.phone_e164) fill.phone_e164 = phone;
      for (const k of ['company', 'city']) if (v[k] && !existing[k]) fill[k] = v[k].slice(0, 160);
      if (v.country && !existing.country) fill.country = v.country.slice(0, 2).toUpperCase();
      if (lifecycle) fill.lifecycle = lifecycle;
      if (Object.keys(custom).length)
        fill.custom_fields = JSON.stringify({
          ...(typeof existing.custom_fields === 'string'
            ? JSON.parse(existing.custom_fields)
            : (existing.custom_fields ?? {})),
          ...custom,
        });
      if (Object.keys(fill).length)
        await ctx.repo.table('contacts').where({ id: existing.id }).update(fill);
      id = existing.id;
      out.updated += 1;
    } else {
      [id] = await ctx.repo.insert('contacts', {
        public_id: newPublicId(),
        name,
        email,
        phone_e164: phone,
        company: v.company?.slice(0, 160) || null,
        city: v.city?.slice(0, 120) || null,
        country: v.country ? v.country.slice(0, 2).toUpperCase() : null,
        lifecycle: lifecycle ?? (email || phone ? 'lead' : 'visitor'),
        custom_fields: JSON.stringify(custom),
        source: 'import',
      });
      await logActivity({
        workspaceId: ctx.workspace.id,
        contactId: id,
        userId: ctx.user.id,
        type: 'contact_created',
        summary: 'Imported from CSV',
      });
      out.created += 1;
    }
    const allTags = [...new Set([...extraTags, ...(await tagIdsByName(ctx.repo, tags))])];
    for (const t of allTags)
      await db.raw(
        'INSERT IGNORE INTO contact_tags (workspace_id, contact_id, tag_id) VALUES (?,?,?)',
        [ctx.workspace.id, id, t],
      );
    if (consent && (email || phone) && (await grantImportConsent(ctx, id))) out.consented += 1;
    queueScore(ctx.workspace.id, id);
  }
  return out;
}

/** Record marketing consent for an imported contact, never overruling a "no" (revoked or STOP). */
async function grantImportConsent(ctx, contactId) {
  const latest = await db('consents')
    .where({ workspace_id: ctx.workspace.id, contact_id: contactId, purpose: 'marketing' })
    .orderBy('id', 'desc')
    .first('status');
  if (latest) return false;
  await ctx.repo.insert('consents', {
    contact_id: contactId,
    channel: 'all',
    purpose: 'marketing',
    status: 'granted',
    source: 'csv_import',
    wording: 'The business confirmed this person agreed to receive marketing messages from it.',
    recorded_by: ctx.user?.id ?? null,
  });
  return true;
}

/** Spreadsheet apps execute cells starting with = + - @ (CSV injection): neutralise them. */
export const safeCell = (v) => {
  const s = v == null ? '' : String(v);
  // Plain phone numbers (+2348…) and negative numbers are data, not formulas.
  if (/^\+?\d[\d ]*$/.test(s) || /^-\d+(\.\d+)?$/.test(s)) return s;
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
};

export async function exportCsv(repo, filters) {
  const fields = await repo.table('contact_fields').orderBy('sort');
  const rows = await contactsQuery(repo, filters).orderBy('contacts.id').limit(50_000);
  const tags = rows.length
    ? await db('contact_tags as x')
        .join('tags as t', 't.id', 'x.tag_id')
        .whereIn(
          'x.contact_id',
          rows.map((r) => r.id),
        )
        .select('x.contact_id', 't.name')
    : [];
  const header = [
    'name',
    'email',
    'phone',
    'company',
    'city',
    'country',
    'lifecycle',
    'lead_score',
    'tags',
    'source',
    'created_at',
    ...fields.map((f) => f.key),
  ];
  const data = rows.map((r) => {
    const cf =
      typeof r.custom_fields === 'string' ? JSON.parse(r.custom_fields) : (r.custom_fields ?? {});
    return [
      r.name,
      r.email,
      r.phone_e164,
      r.company,
      r.city,
      r.country,
      r.lifecycle,
      r.lead_score,
      tags
        .filter((t) => t.contact_id === r.id)
        .map((t) => t.name)
        .join(', '),
      r.source,
      new Date(r.created_at).toISOString(),
      ...fields.map((f) => cf[f.key] ?? ''),
    ].map(safeCell);
  });
  return `\uFEFF${Papa.unparse([header, ...data])}`;
}

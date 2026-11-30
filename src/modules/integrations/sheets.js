/**
 * Google Sheets sync: append a row to the owner's sheet for chosen events
 * (new lead, new contact, deal won). Uses the Sheets adapter (service account,
 * or the mock "demo sheet" in Demo Mode).
 */
import { db } from '../../db/knex.js';
import { on } from '../../lib/events.js';
import { AppError } from '../../lib/errors.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { enqueue } from '../../jobs/queue.js';
import { registerJob } from '../../jobs/registry.js';
import { getSetting } from '../platform/settings.service.js';
import {
  googleSheetsDriver,
  mockSheetsDriver,
  parseServiceAccount,
} from '../../adapters/sheets/index.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));
export const SHEETS_EVENTS = {
  'lead.captured': 'New lead',
  'contact.created': 'New contact',
  'deal.won': 'Deal won',
};
export const HEADER = [
  'Time (UTC)',
  'Event',
  'Name',
  'Email',
  'Phone',
  'Company',
  'City',
  'Stage',
  'Lead score',
  'Tags',
  'Source',
  'Deal',
  'Deal value',
];

export async function sheetsDriver(integration) {
  const creds = integration.credentials_enc
    ? JSON.parse(decrypt(integration.credentials_enc))
    : null;
  if (!creds || creds.demo) return mockSheetsDriver();
  const g = (await getSetting('integrations')).google;
  return googleSheetsDriver(creds, {
    tokenUrl: g.tokenUrl,
    baseUrl: g.sheetsBaseUrl,
    scope: g.sheetsScope,
  });
}

export function publicIntegration(i) {
  if (!i) return null;
  const cfg = json(i.config) ?? {};
  return {
    provider: i.provider,
    status: i.status,
    spreadsheetId: cfg.spreadsheetId,
    spreadsheetTitle: cfg.title ?? null,
    sheetName: cfg.sheetName,
    events: cfg.events ?? [],
    serviceAccount: cfg.clientEmail ?? null,
    demo: Boolean(cfg.demo),
    lastError: i.last_error,
    lastSyncedAt: i.last_synced_at,
  };
}

/** Connect (or update) the sheet; checks access by reading the spreadsheet title and writing the header row. */
export async function connectSheets(
  repo,
  { serviceAccount, demo, spreadsheetId, sheetName, events },
) {
  const existing = await repo.table('integrations').where({ provider: 'google_sheets' }).first();
  let creds;
  if (demo) creds = { demo: true };
  else if (serviceAccount) creds = parseServiceAccount(serviceAccount);
  else if (existing?.credentials_enc) creds = JSON.parse(decrypt(existing.credentials_enc));
  else
    throw new AppError('VALIDATION_FAILED', 'Paste your service account key', 422, {
      details: { fields: { serviceAccount: 'Required' } },
    });
  const draft = { credentials_enc: encrypt(JSON.stringify(creds)) };
  const driver = await sheetsDriver(draft);
  let title;
  try {
    title = await driver.title(spreadsheetId);
    if (
      !existing ||
      json(existing.config)?.spreadsheetId !== spreadsheetId ||
      json(existing.config)?.sheetName !== sheetName
    )
      await driver.append(spreadsheetId, sheetName, [HEADER]);
  } catch (err) {
    throw new AppError(
      'SHEETS_ACCESS',
      `We couldn’t open that sheet. Share it with ${creds.client_email ?? 'the service account'} as an Editor and check the sheet (tab) name. (${String(err.message).slice(0, 160)})`,
      422,
    );
  }
  const config = JSON.stringify({
    spreadsheetId,
    sheetName,
    events,
    title,
    clientEmail: creds.client_email ?? null,
    demo: Boolean(creds.demo),
  });
  if (existing)
    await repo
      .table('integrations')
      .where({ id: existing.id })
      .update({ ...draft, config, status: 'connected', last_error: null });
  else
    await repo.insert('integrations', {
      provider: 'google_sheets',
      ...draft,
      config,
      status: 'connected',
    });
  return repo.table('integrations').where({ provider: 'google_sheets' }).first();
}

async function rowFor(event, p) {
  const contactId =
    p.contactId ??
    (p.dealId ? (await db('deals').where({ id: p.dealId }).first('contact_id'))?.contact_id : null);
  const c = contactId ? await db('contacts').where({ id: contactId }).first() : null;
  const d = p.dealId
    ? await db('deals').where({ id: p.dealId }).first('title', 'value_minor', 'currency')
    : null;
  const tags = c
    ? await db('contact_tags as x')
        .join('tags as t', 't.id', 'x.tag_id')
        .where('x.contact_id', c.id)
        .pluck('t.name')
    : [];
  // RAW input means these are stored as text, never evaluated as formulas.
  return [
    new Date().toISOString().replace('T', ' ').slice(0, 19),
    SHEETS_EVENTS[event],
    c?.name ?? '',
    c?.email ?? '',
    c?.phone_e164 ?? '',
    c?.company ?? '',
    c?.city ?? '',
    c?.lifecycle ?? '',
    c?.lead_score ?? '',
    tags.join(', '),
    c?.source ?? '',
    d?.title ?? '',
    d ? `${(Number(d.value_minor) / 100).toFixed(2)} ${d.currency}` : '',
  ];
}

on('*', async (p, event) => {
  if (!SHEETS_EVENTS[event] || !p?.workspaceId) return;
  if (event === 'lead.captured' && p.source === 'import') return;
  const i = await db('integrations')
    .where({ workspace_id: p.workspaceId, provider: 'google_sheets', status: 'connected' })
    .first('config');
  if (!i || !(json(i.config)?.events ?? []).includes(event)) return;
  await enqueue(
    'sheets.append',
    { workspaceId: p.workspaceId, event, row: await rowFor(event, p) },
    { workspaceId: p.workspaceId, maxAttempts: 5 },
  );
});

registerJob('sheets.append', async ({ workspaceId, row }, job) => {
  const i = await db('integrations')
    .where({ workspace_id: workspaceId, provider: 'google_sheets' })
    .first();
  if (!i || i.status === 'disconnected') return;
  const cfg = json(i.config);
  try {
    await (await sheetsDriver(i)).append(cfg.spreadsheetId, cfg.sheetName, [row]);
    await db('integrations')
      .where({ id: i.id })
      .update({ last_synced_at: new Date(), status: 'connected', last_error: null });
  } catch (err) {
    if (job.attempts >= job.max_attempts)
      await db('integrations')
        .where({ id: i.id })
        .update({ status: 'error', last_error: String(err.message).slice(0, 500) });
    throw err;
  }
});

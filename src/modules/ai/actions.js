/**
 * Custom AI actions (D-144): the business describes its own API ("check order status:
 * GET https://shop.example/api/orders/{order_number}") and the assistant may call it while
 * answering, through the provider's tool use. Each action becomes one tool:
 *   - parameters are plain strings the model fills from the conversation;
 *   - {contact.phone}, {contact.email}, {contact.name} are filled by us from the chat's contact,
 *     never by the model, so the business's API can check who is asking;
 *   - calls go through safeFetch (SSRF guard), 8 s timeout, 64 KB response, https only;
 *   - an optional secret header (API key) is stored encrypted;
 *   - every call is logged in ai_action_runs (input + trimmed output) for the owner to see.
 */
import { db } from '../../db/knex.js';
import { AppError, notFound } from '../../lib/errors.js';
import { encrypt, decrypt } from '../../lib/crypto.js';
import { newPublicId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { safeFetch } from '../../lib/ssrf.js';

export const MAX_ACTIONS = 20;
export const MAX_ROUNDS = 2; // tool rounds per answer
const OUTPUT_CHARS = 3000;
const json = (v, d = null) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);

let fetcher = safeFetch;
/** Tests swap the network. */
export function setActionFetcher(fn) {
  fetcher = fn ?? safeFetch;
}

export function serializeAction(a, bots = []) {
  return {
    id: a.public_id,
    name: a.name,
    title: a.title,
    description: a.description,
    method: a.method,
    url: a.url,
    params: json(a.params, []),
    headerName: a.header_name,
    headerSet: Boolean(a.header_value_enc),
    replyHint: a.reply_hint,
    botId: bots.find((b) => b.id === a.bot_id)?.public_id ?? null,
    enabled: Boolean(a.enabled),
    stats: { calls: a.calls, failures: a.failures },
    lastCalledAt: a.last_called_at,
    lastError: a.last_error,
  };
}

const botsOf = (wsId) => db('bots').where({ workspace_id: wsId }).select('id', 'public_id');

export async function listActions(ws) {
  const rows = await db('ai_actions').where({ workspace_id: ws.id }).orderBy('id');
  const bots = await botsOf(ws.id);
  return rows.map((a) => serializeAction(a, bots));
}

export async function actionFor(ws, publicId) {
  const a = await db('ai_actions')
    .where({ workspace_id: ws.id, public_id: String(publicId) })
    .first();
  if (!a) throw notFound('Action');
  return a;
}

/** "Check order status" → check_order_status (the tool name the model sees). */
export const toolName = (title) =>
  String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'action';

/** Placeholders used in the URL: {order_number}, {contact.phone}. */
export const placeholders = (url) => [...String(url).matchAll(/\{([\w.]+)\}/g)].map((m) => m[1]);

function checkUrl(url, params) {
  let u;
  try {
    u = new URL(String(url).replace(/\{[\w.]+\}/g, 'x'));
  } catch {
    throw new AppError('BAD_URL', 'Enter the full address, starting with https://', 422);
  }
  if (u.protocol !== 'https:')
    throw new AppError('BAD_URL', 'The address must start with https://', 422);
  const keys = new Set(params.map((p) => p.key));
  const unknown = placeholders(url).filter((k) => !k.startsWith('contact.') && !keys.has(k));
  if (unknown.length)
    throw new AppError(
      'BAD_URL',
      `Add ${unknown.map((k) => `“${k}”`).join(', ')} as a detail the assistant asks for, or remove it from the address.`,
      422,
    );
}

async function rowFrom(ws, input, existing = null) {
  const row = {};
  if (input.title !== undefined) {
    row.title = input.title;
    if (!existing) row.name = toolName(input.title);
  }
  for (const [k, col] of [
    ['description', 'description'],
    ['method', 'method'],
    ['url', 'url'],
    ['replyHint', 'reply_hint'],
    ['enabled', 'enabled'],
  ])
    if (input[k] !== undefined) row[col] = input[k] === '' ? null : input[k];
  if (input.params !== undefined) row.params = JSON.stringify(input.params);
  if (input.headerName !== undefined) row.header_name = input.headerName || null;
  if (input.headerValue !== undefined)
    row.header_value_enc = input.headerValue ? encrypt(input.headerValue) : null;
  if (input.botId !== undefined) {
    const bot = input.botId
      ? await db('bots')
          .where({ workspace_id: ws.id, public_id: input.botId })
          .whereNull('deleted_at')
          .first()
      : null;
    if (input.botId && !bot) throw notFound('Assistant');
    row.bot_id = bot?.id ?? null;
  }
  const params = input.params ?? json(existing?.params, []);
  if (row.url !== undefined || input.params !== undefined)
    checkUrl(row.url ?? existing?.url, params);
  return row;
}

export async function createAction(ws, input) {
  const n = await db('ai_actions').where({ workspace_id: ws.id }).count({ n: '*' }).first();
  if (Number(n.n) >= MAX_ACTIONS)
    throw new AppError('TOO_MANY', `You can have up to ${MAX_ACTIONS} actions.`, 422);
  const row = await rowFrom(ws, input);
  let name = row.name;
  for (let i = 2; await db('ai_actions').where({ workspace_id: ws.id, name }).first(); i++)
    name = `${row.name.slice(0, 36)}_${i}`;
  const publicId = newPublicId();
  await db('ai_actions').insert({ ...row, name, public_id: publicId, workspace_id: ws.id });
  return serializeAction(await actionFor(ws, publicId), await botsOf(ws.id));
}

export async function updateAction(ws, publicId, input) {
  const a = await actionFor(ws, publicId);
  const row = await rowFrom(ws, input, a);
  if (Object.keys(row).length) await db('ai_actions').where({ id: a.id }).update(row);
  return serializeAction(await actionFor(ws, publicId), await botsOf(ws.id));
}

export async function deleteAction(ws, publicId) {
  const a = await actionFor(ws, publicId);
  await db('ai_actions').where({ id: a.id }).delete();
}

export async function listRuns(ws, publicId) {
  const a = await actionFor(ws, publicId);
  const rows = await db('ai_action_runs')
    .where({ action_id: a.id })
    .orderBy('id', 'desc')
    .limit(30);
  return rows.map((r) => ({
    id: r.id,
    ok: Boolean(r.ok),
    channel: r.channel,
    status: r.http_status,
    ms: r.duration_ms,
    input: json(r.input, {}),
    output: r.output,
    error: r.error,
    at: r.created_at,
  }));
}

/** Enabled actions for this assistant, as rows. */
export async function actionsFor(workspace, bot) {
  return db('ai_actions')
    .where({ workspace_id: workspace.id, enabled: true })
    .where((q) => q.whereNull('bot_id').orWhere('bot_id', bot.id))
    .orderBy('id');
}

/** Tool definitions for the provider. */
export function toolsOf(actions) {
  return actions.map((a) => {
    const params = json(a.params, []);
    return {
      name: a.name,
      description:
        `${a.title}. ${a.description}${a.reply_hint ? ` When answering: ${a.reply_hint}` : ''}`.slice(
          0,
          1024,
        ),
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          params.map((p) => [p.key, { type: 'string', description: p.description || p.key }]),
        ),
        required: params.filter((p) => p.required).map((p) => p.key),
        additionalProperties: false,
      },
    };
  });
}

/** Fill {placeholders}: model inputs for declared params, our own data for {contact.*}. */
export function buildRequest(a, input, contact = null) {
  const params = json(a.params, []);
  const values = {};
  for (const p of params) {
    const v = input?.[p.key];
    if (v == null || v === '') {
      if (p.required) throw new AppError('MISSING_INPUT', `Missing ${p.key}`, 422);
      continue;
    }
    values[p.key] = String(v).slice(0, 200);
  }
  const ctx = {
    'contact.phone': contact?.phone_e164 ?? contact?.phone ?? '',
    'contact.email': contact?.email ?? '',
    'contact.name': contact?.name ?? '',
  };
  const used = new Set();
  const url = String(a.url).replace(/\{([\w.]+)\}/g, (_, k) => {
    used.add(k);
    return encodeURIComponent(k.startsWith('contact.') ? (ctx[k] ?? '') : (values[k] ?? ''));
  });
  const rest = Object.fromEntries(Object.entries(values).filter(([k]) => !used.has(k)));
  const headers = { accept: 'application/json', 'user-agent': 'AssistantAction/1.0' };
  if (a.header_name && a.header_value_enc) headers[a.header_name] = decrypt(a.header_value_enc);
  if (a.method === 'GET') {
    const u = new URL(url);
    for (const [k, v] of Object.entries(rest)) u.searchParams.set(k, v);
    return { url: u.toString(), method: 'GET', headers, input: values };
  }
  headers['content-type'] = 'application/json';
  return {
    url,
    method: a.method,
    headers,
    body: JSON.stringify({ ...rest, ...(contact ? { contact: ctxObj(ctx) } : {}) }),
    input: values,
  };
}
const ctxObj = (ctx) => ({
  phone: ctx['contact.phone'] || null,
  email: ctx['contact.email'] || null,
  name: ctx['contact.name'] || null,
});

/**
 * Call one action. Never throws: the model gets `{ error }` and can tell the customer it couldn't
 * check. Returns the string handed back to the model.
 */
export async function runAction(a, input, { contact = null, channel = null } = {}) {
  const started = Date.now();
  let req;
  let status = null;
  let output = '';
  let error = null;
  try {
    if (input == null) throw new AppError('BAD_INPUT', 'The details were not valid JSON', 422);
    req = buildRequest(a, input, contact);
    const res = await fetcher(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      timeoutMs: 8000,
      maxBytes: 64 * 1024,
      maxRedirects: 2,
    });
    status = res.status;
    output = String(res.text()).slice(0, OUTPUT_CHARS);
    if (status >= 400) error = `The API answered ${status}`;
  } catch (err) {
    error = String(err.message).slice(0, 300);
  }
  const ok = !error;
  try {
    await db('ai_action_runs').insert({
      workspace_id: a.workspace_id,
      action_id: a.id,
      channel,
      ok,
      http_status: status,
      duration_ms: Date.now() - started,
      input: JSON.stringify(req?.input ?? input ?? {}),
      output: output.slice(0, 2000) || null,
      error,
    });
    await db('ai_actions')
      .where({ id: a.id })
      .update({
        calls: db.raw('calls + 1'),
        ...(ok ? {} : { failures: db.raw('failures + 1') }),
        last_called_at: new Date(),
        last_error: error,
      });
  } catch (err) {
    logger.warn({ err: err.message }, 'action run log failed');
  }
  if (!ok) return JSON.stringify({ error, ...(output ? { body: output.slice(0, 500) } : {}) });
  return output || JSON.stringify({ ok: true });
}

/** "Test" button: run with sample inputs, return what the assistant would see. */
export async function testAction(ws, publicId, input) {
  const a = await actionFor(ws, publicId);
  const result = await runAction(a, input, { channel: 'test' });
  const fresh = await actionFor(ws, publicId);
  return { ok: !fresh.last_error, output: result, error: fresh.last_error };
}

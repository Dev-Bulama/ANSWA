/**
 * Hosted chat form /wf/:token (D-143). Server-rendered, no JavaScript. With a signed `c`/`s` pair
 * (from a link sent in a chat) the answers and thank-you land in that conversation.
 */
import express from 'express';
import { db } from '../../db/knex.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { brand } from '../commerce/public.js';
import { checkLink, submitForm } from './service.js';

const parse = express.urlencoded({ extended: false, limit: '30kb' });
const json = (v, d) => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : v);
const INPUT = { text: 'text', email: 'email', phone: 'tel', number: 'text', date: 'date' };

async function load(token) {
  if (!/^[A-Za-z0-9_-]{20,48}$/.test(String(token))) return null;
  const form = await db('chat_forms').where({ token, enabled: true }).first();
  if (!form) return null;
  const ws = await db('workspaces')
    .where({ id: form.workspace_id })
    .whereNull('deleted_at')
    .first();
  if (!ws || ws.status === 'suspended') return null;
  return { form, ws };
}

/** The conversation a signed link points at (same workspace), else null. */
async function convFor(form, q) {
  const c = String(q.c ?? '');
  const s = String(q.s ?? '');
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(c) || !checkLink(form, c, s)) return null;
  return (
    (await db('conversations').where({ workspace_id: form.workspace_id, public_id: c }).first()) ??
    null
  );
}

async function render(req, res, { form, ws }, extra = {}) {
  const fields = json(form.fields, []).map((f) => ({
    key: f.key,
    label: f.label,
    required: Boolean(f.required),
    kind: f.type === 'long' ? 'textarea' : f.type === 'choice' ? 'select' : 'input',
    type: INPUT[f.type] ?? 'text',
    options: f.options ?? [],
    numeric: f.type === 'number',
  }));
  const q = new URLSearchParams();
  if (req.query.c) q.set('c', String(req.query.c));
  if (req.query.s) q.set('s', String(req.query.s));
  res.render('pages/chat-form', {
    ...(await brand(ws)),
    title: form.title,
    heading: form.title,
    intro: form.intro || '',
    button: form.button || 'Send',
    thanks:
      form.thanks || 'Thank you! We’ve received your details and will get back to you shortly.',
    fields,
    action: `/wf/${form.token}${q.size ? `?${q}` : ''}`,
    values: {},
    errors: {},
    done: false,
    ...extra,
  });
}

export function registerChatFormPages(router) {
  router.get('/wf/:token', async (req, res, next) => {
    try {
      const found = await load(req.params.token);
      if (!found) return next();
      await render(req, res, found);
    } catch (err) {
      next(err);
    }
  });
  router.post(
    '/wf/:token',
    rateLimit({
      name: 'chat-form',
      limit: 10,
      windowSec: 600,
      key: (req) => `${req.ip}:${req.params.token}`,
    }),
    parse,
    async (req, res, next) => {
      try {
        const found = await load(req.params.token);
        if (!found) return next();
        const b = req.body ?? {};
        if (b.website) return render(req, res, found, { done: true }); // honeypot
        const conv = await convFor(found.form, req.query);
        const ch = conv?.channel_id
          ? await db('channels').where({ id: conv.channel_id }).first('type')
          : null;
        const r = await submitForm(found.form, b, {
          conv,
          channel: ch?.type ?? 'web',
          recordMessage: true,
        });
        if (r.errors) {
          const values = Object.fromEntries(
            json(found.form.fields, []).map((f) => [f.key, String(b[f.key] ?? '').slice(0, 2000)]),
          );
          return render(req, res.status(422), found, { values, errors: r.errors });
        }
        return render(req, res, found, { done: true });
      } catch (err) {
        next(err);
      }
    },
  );
}

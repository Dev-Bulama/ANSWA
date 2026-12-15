/** Match or create the CRM contact behind an order or booking, and message them. */
import { db } from '../../db/knex.js';
import { logger } from '../../lib/logger.js';
import { normalizePhone } from '../../lib/phone.js';
import { scoped } from '../../lib/tenantRepo.js';
import { createContact, findDuplicate } from '../crm/contacts.js';
import { sendTemplate } from '../mail/mailer.js';

/** Returns the contact row (existing or new), filling in missing details. */
export async function resolveCustomer(
  ws,
  { contactId = null, name, phone, email },
  source = 'shop',
) {
  const repo = scoped(db, Number(ws.id));
  const e164 = phone ? normalizePhone(phone, ws.country) : null;
  const mail = email ? String(email).toLowerCase() : null;
  let c = contactId ? await repo.table('contacts').where({ id: contactId }).first() : null;
  if (!c) c = await findDuplicate(repo, { email: mail, phone: e164 });
  if (!c) {
    if (!name && !e164 && !mail) return null;
    return createContact(
      { workspace: ws, repo, user: null },
      { name, phone: e164, email: mail },
      { source, allowDuplicate: true },
    );
  }
  const patch = {};
  if (!c.name && name) patch.name = name;
  if (!c.email && mail && !(await findDuplicate(repo, { email: mail }, c.id))) patch.email = mail;
  if (!c.phone_e164 && e164 && !(await findDuplicate(repo, { phone: e164 }, c.id)))
    patch.phone_e164 = e164;
  if (Object.keys(patch).length) await repo.table('contacts').where({ id: c.id }).update(patch);
  return { ...c, ...patch };
}

/**
 * Tell a customer something: in their conversation (any channel the rules
 * allow right now) and/or by email. Never throws.
 */
export async function messageCustomer({
  workspace,
  conversationId,
  text,
  buttons = null,
  fileIds = [],
  email = null,
  template = null,
  vars = {},
}) {
  const sent = { chat: false, email: false };
  if (conversationId && text) {
    try {
      const conv = await db('conversations').where({ id: conversationId }).first();
      const { assertCanSend } = await import('../messaging/outbound.js');
      const { addMessage } = await import('../widget/service.js');
      await assertCanSend(conv);
      await addMessage(conv, {
        direction: 'out',
        sender: 'system',
        body: text,
        payload: buttons ? { buttons } : null,
        fileIds,
      });
      sent.chat = true;
    } catch (err) {
      logger.info({ err: err.message, conversationId }, 'customer chat message skipped');
    }
  }
  if (email && template) {
    await sendTemplate(
      template,
      email,
      { business: workspace.name, ...vars },
      { workspaceId: workspace.id },
    );
    sent.email = true;
  }
  return sent;
}

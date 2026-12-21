/**
 * Growth Agent end-to-end run with captures (D-100): setup, start, discovery + qualification, the
 * approval queue, sending through Business Email, a follow-up in the same thread, a click (lead), a
 * reply (lead), an unsubscribe, and the admin controls (staff pause, global pause).
 * Run with the app in Demo Mode: npm run screenshots -- --phase Growth
 */
import crypto from 'node:crypto';
import { db } from '../../src/db/knex.js';

const assert = (cond, msg) => {
  if (!cond) throw new Error(`E2E check failed: ${msg}`);
  process.stdout.write(`\n  ✓ ${msg}`);
};

async function until(fn, msg, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out: ${msg}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

export default async function phaseGrowth({ BASE, env, newContext, track, shot, apiLogin }) {
  const { runAgent } = await import('../../src/modules/growth/service.js');
  const { receiveEmail } = await import('../../src/modules/email/receive.js');
  const ws = await db('workspaces').where({ slug: 'iya-bisis-kitchen' }).first();
  const K = `${BASE}/app/w/${ws.public_id}`;
  const agentRow = () => db('growth_agents').where({ workspace_id: ws.id }).first();
  const prospects = () => db('growth_prospects').where({ workspace_id: ws.id });

  // Start clean (earlier runs).
  await db('growth_agents').where({ workspace_id: ws.id }).delete();
  await db('platform_settings').where({ key: 'growth' }).delete();
  const { invalidateSettings: reset } =
    await import('../../src/modules/platform/settings.service.js');
  reset();

  const bisiState = await apiLogin(
    await newContext('desktop'),
    'bisi@iyabisiskitchen.ng',
    env.SEED_DEMO_PASSWORD,
  );
  const ctx = await newContext('desktop', { storageState: bisiState });
  const page = await ctx.newPage();
  track(page, 'growth');

  // 1. Not set up yet.
  await page.goto(`${K}/growth`);
  await page.getByRole('heading', { name: 'Growth Agent' }).waitFor();
  await page.getByText('Before you start').waitFor();
  assert(
    await page.getByRole('button', { name: 'Start' }).isDisabled(),
    'Start is disabled until setup is complete',
  );
  await shot(
    page,
    'growth',
    '01-before-setup',
    'desktop',
    'Growth Agent before setup: what is missing',
  );

  // 1b. "Write with AI" drafts the offer, ideal customer and categories (nothing saved yet).
  await page.getByRole('button', { name: 'Write with AI' }).click();
  await page
    .getByText(/Edit it/)
    .first()
    .waitFor();
  assert(
    (await page.getByLabel('What you offer').inputValue()).includes('Iya Bisi'),
    '"Write with AI" fills in an editable draft from what the workspace knows',
  );
  await shot(
    page,
    'growth',
    '01b-write-with-ai',
    'desktop',
    '“Write with AI” drafts the offer, ideal customer and categories',
  );
  await page.reload();
  await page.getByRole('heading', { name: 'Growth Agent' }).waitFor();

  // 2. Setup through the form.
  await page
    .getByLabel('What you offer')
    .fill(
      'Party jollof, small chops and full catering for office events, birthdays and weddings in Lagos, delivered hot.',
    );
  await page.getByLabel('Link people should visit').fill(`${BASE}/demo-site`);
  await page
    .getByLabel('Your ideal customer')
    .fill('Hotels and event venues that host parties and meetings');
  await page.getByRole('button', { name: /Hotel/ }).first().click();
  await page.getByRole('button', { name: /Event/ }).first().click();
  await page.getByLabel('Where to look').fill('Lekki, Lagos');
  // Demo listings show no buying signal yet (cold, D-165): include cold leads for this walkthrough.
  await page.getByLabel('Which leads get emails').selectOption('all');
  await page.getByLabel('Send from').selectOption({ label: 'hello@iyabisiskitchen.ng' });
  await page.getByLabel('Sign emails as').fill('Bisi from Iya Bisi’s Kitchen');
  await page
    .getByLabel('Signature')
    .fill('Bisi Adeyemi\nIya Bisi’s Kitchen · 12 Admiralty Way, Lekki, Lagos\n+234 803 000 0000');
  await shot(
    page,
    'growth',
    '02-setup-filled',
    'desktop',
    'Setup: offer, link, categories, area, sender',
  );
  await page.getByRole('button', { name: 'Save' }).first().click();
  await page.getByText('Growth Agent settings saved').waitFor();
  const raw = (await agentRow()).settings;
  const saved = typeof raw === 'string' ? JSON.parse(raw) : raw;
  assert(
    saved.places[0] === 'Lekki, Lagos' && saved.categories.length === 2 && saved.approval === true,
    'settings saved (2 categories, Lekki, approval on by default)',
  );

  // 3. Start: discovery and qualification run on the server's worker.
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByText('Growth Agent is running').waitFor();
  assert((await agentRow()).status === 'running', 'agent is running');
  const qualified = await until(async () => {
    const rows = await prospects();
    return rows.length && rows.every((r) => r.status !== 'found') ? rows : null;
  }, 'discovery + qualification');
  const q = qualified.filter((r) => r.status === 'qualified');
  const skipped = qualified.filter((r) => r.status === 'skipped');
  assert(q.length > 0, `${qualified.length} businesses found, ${q.length} qualified`);
  process.stdout.write(
    `\n  · skipped: ${skipped.map((r) => `${r.name} (${r.skip_reason})`).join(', ') || 'none'}`,
  );

  // 4. The scheduled tick (run now, ignoring business hours) writes the first emails for approval.
  const r1 = await runAgent(await agentRow(), { ignoreHours: true });
  assert(r1.pending === q.length, `${r1.pending} emails written and waiting for approval`);
  await page.reload();
  await page.getByRole('tab', { name: /To approve/ }).click();
  await page.getByRole('button', { name: 'Preview as sent' }).first().waitFor();
  await shot(page, 'growth', '03-approval-queue', 'desktop', 'Emails waiting for approval');
  await page.getByRole('button', { name: 'Preview as sent' }).first().click();
  await shot(
    page,
    'growth',
    '04-preview-as-sent',
    'desktop',
    'Preview: tracked link, signature, why they got it, one-click unsubscribe',
    { fullPage: false },
  );

  // 5. Approve the first with an edited subject: it goes out through Business Email.
  const first = page
    .locator('div.rounded-xl')
    .filter({ has: page.getByRole('button', { name: 'Send' }) })
    .first();
  const firstName = (await first.locator('h2 span').first().textContent()).trim();
  await first.getByLabel('Subject').fill(`Catering for ${firstName}'s next event`);
  await first.getByRole('button', { name: 'Send' }).click();
  await page.getByText(`Sent to ${firstName}`).waitFor();
  const p1 = await db('growth_prospects').where({ workspace_id: ws.id, name: firstName }).first();
  const sentMail = await until(
    () =>
      db('email_messages')
        .where({ thread_id: p1.thread_id, direction: 'out' })
        .whereIn('status', ['sent', 'delivered'])
        .first(),
    'email delivered by the mail worker',
  );
  assert(
    sentMail.subject === `Catering for ${firstName}'s next event`,
    `email sent to ${p1.email}`,
  );
  assert(/\/g\/[\w-]+\/unsubscribe/.test(sentMail.text), 'sent email carries the unsubscribe link');
  // D-151: prospects go to Contacts tagged as prospects (setting addToContacts, on by default).
  const asContact = await db('contacts').where({ workspace_id: ws.id, email: p1.email }).first();
  assert(
    !asContact || asContact.source === 'growth_agent',
    'prospect is in Contacts only as a Growth Agent prospect',
  );

  // 6. "Don't contact" one, approve the rest.
  const cards = page
    .locator('div.rounded-xl')
    .filter({ has: page.getByRole('button', { name: 'Send' }) });
  await until(async () => (await cards.count()) === q.length - 1, 'card list refreshed', 10_000);
  const skipName = (await cards.first().locator('h2 span').first().textContent()).trim();
  await cards.first().getByRole('button', { name: 'Don’t contact' }).click();
  await page.getByText(`We won’t write to ${skipName}`).waitFor();
  while ((await cards.count()) > 0) {
    const n = await cards.count();
    await cards.first().getByRole('button', { name: 'Send' }).click();
    await until(async () => (await cards.count()) < n, 'approved card removed', 15_000);
  }
  await page.getByText('Nothing to approve').waitFor();
  await shot(page, 'growth', '05-all-approved', 'desktop', 'Approval queue cleared');

  // 7. Approval off; a follow-up is due for the first business: it goes out by itself, same thread.
  await page.getByRole('tab', { name: 'Setup' }).click();
  // Autopilot on in Setup (the header has its own Autopilot switch too).
  await page.getByRole('switch', { name: 'Autopilot' }).last().click();
  await page.getByRole('button', { name: 'Save' }).first().click();
  await page.getByText('Growth Agent settings saved').waitFor();
  await db('growth_prospects')
    .where({ id: p1.id })
    .update({ next_send_at: new Date(Date.now() - 1000) });
  const r2 = await runAgent(await agentRow(), { ignoreHours: true });
  assert(r2.sent === 1, 'follow-up sent automatically once approval is off');
  const followUp = await until(async () => {
    const rows = await db('email_messages')
      .where({ thread_id: p1.thread_id, direction: 'out' })
      .whereIn('status', ['sent', 'delivered'])
      .orderBy('id');
    return rows.length === 2 ? rows[1] : null;
  }, 'follow-up delivered');
  assert(
    followUp.subject === `Re: Catering for ${firstName}'s next event` &&
      followUp.in_reply_to === sentMail.message_id_header,
    'follow-up threads under the first email (Re:, In-Reply-To)',
  );
  const thread = await db('email_threads').where({ id: p1.thread_id }).first();
  await page.goto(`${K}/email/t/${thread.public_id}`);
  // Both emails show in the thread (each card reads “to <business>”).
  await page.getByText(`to ${firstName}`, { exact: true }).nth(1).waitFor();
  await shot(
    page,
    'growth',
    '06-thread-in-webmail',
    'desktop',
    'First email and follow-up in the webmail thread',
  );

  // 8. A business clicks the link: redirected to the owner's page, becomes a lead.
  const [pClick, pReply, pUnsub] = (await prospects())
    .filter((r) => r.status === 'contacting' && r.id !== p1.id)
    .concat(p1)
    .slice(-3);
  const visitor = await (await newContext('desktop')).newPage();
  await visitor.goto(`${BASE}/g/${pClick.token}/1`);
  assert(
    visitor.url().startsWith(`${BASE}/demo-site`),
    'tracked link redirects to the owner’s link',
  );
  await shot(
    visitor,
    'growth',
    '07-click-lands-on-site',
    'desktop',
    'Where the click lands (the owner’s link)',
    { fullPage: false },
  );
  const clicked = await db('growth_prospects').where({ id: pClick.id }).first();
  const lead = await db('contacts').where({ id: clicked.contact_id }).first();
  assert(
    clicked.status === 'clicked' && lead?.source === 'growth_agent' && lead.lifecycle === 'lead',
    `${pClick.name} clicked → CRM lead (source growth_agent)`,
  );

  // 9. Another business replies by email: thread matched, sequence stopped, lead + notification.
  const original = await db('email_messages')
    .where({ thread_id: pReply.thread_id, direction: 'out' })
    .first();
  await receiveEmail({
    provider: 'mock',
    providerId: null,
    envelopeTo: ['hello@iyabisiskitchen.ng'],
    from: { address: pReply.email, name: pReply.name },
    to: [{ address: 'hello@iyabisiskitchen.ng', name: '' }],
    cc: [],
    replyTo: null,
    subject: `Re: ${original.subject}`,
    messageId: `${crypto.randomBytes(8).toString('hex')}@${pReply.domain ?? 'example.org'}`,
    inReplyTo: original.message_id_header,
    references: [original.message_id_header],
    date: new Date(),
    text: 'Hi Bisi, yes please. We have a conference on the 18th for 60 people. Can you send a menu and prices?',
    html: null,
    attachments: [],
    headers: {},
    spamScore: 0,
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  });
  const replied = await until(
    async () => {
      const row = await db('growth_prospects').where({ id: pReply.id }).first();
      return row.status === 'replied' ? row : null;
    },
    'reply detected',
    15_000,
  );
  assert(
    Boolean(replied.contact_id),
    `${pReply.name} replied → sequence stopped, CRM lead created`,
  );
  assert(
    Boolean(await db('notifications').where({ workspace_id: ws.id, type: 'growth_lead' }).first()),
    'owner notified (growth_lead)',
  );
  const rt = await db('email_threads').where({ id: pReply.thread_id }).first();
  await page.goto(`${K}/email/t/${rt.public_id}`);
  await page.getByText('Can you send a menu and prices?').first().waitFor();
  await shot(
    page,
    'growth',
    '08-reply-in-webmail',
    'desktop',
    'The reply arrives in the same thread in Business Email',
  );
  await page.goto(
    `${K}/crm/contacts/${(await db('contacts').where({ id: replied.contact_id }).first()).public_id}`,
  );
  await page.waitForLoadState('networkidle');
  await shot(page, 'growth', '09-lead-in-crm', 'desktop', 'The responder is now a lead in the CRM');

  // 10. A third business unsubscribes.
  await visitor.goto(`${BASE}/g/${pUnsub.token}/unsubscribe`);
  await shot(
    visitor,
    'growth',
    '10-unsubscribe',
    'desktop',
    'Unsubscribe page (from the email footer)',
    { fullPage: false },
  );
  await visitor.getByRole('button', { name: 'Unsubscribe' }).click();
  await visitor.getByText('You’re unsubscribed').waitFor();
  await shot(visitor, 'growth', '11-unsubscribed', 'desktop', 'Unsubscribed', { fullPage: false });
  assert(
    (await db('growth_prospects').where({ id: pUnsub.id }).first()).status === 'unsubscribed' &&
      Boolean(
        await db('email_suppressions')
          .where({ workspace_id: ws.id, address: pUnsub.email })
          .first(),
      ),
    `${pUnsub.name} unsubscribed → suppressed for good`,
  );

  // 11. Dashboard after the run.
  await page.goto(`${K}/growth`);
  await page.getByRole('tab', { name: /Prospects/ }).click();
  await page.getByRole('columnheader', { name: 'Prospect' }).waitFor();
  await shot(
    page,
    'growth',
    '12-prospects',
    'desktop',
    'Prospects: clicked, replied, unsubscribed, contacting, skipped',
  );
  await page.getByLabel('Status').selectOption('responded');
  await page.waitForTimeout(500);
  await shot(page, 'growth', '13-responded', 'desktop', 'Filter: businesses that responded');
  const mobile = await (await newContext('mobile', { storageState: bisiState })).newPage();
  track(mobile, 'growth mobile');
  await mobile.goto(`${K}/growth`);
  await mobile.getByRole('heading', { name: 'Growth Agent' }).waitFor();
  await shot(mobile, 'growth', '14-overview', 'mobile', 'Growth Agent on a phone');

  // 12. Admin: agents table, staff pause (owner can't lift it), global pause.
  const adminState = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  const admin = await (await newContext('desktop', { storageState: adminState })).newPage();
  track(admin, 'admin growth');
  await admin.goto(`${BASE}/app/admin/growth`);
  await admin.getByRole('cell', { name: /Iya Bisi/ }).waitFor();
  await shot(
    admin,
    'growth',
    '15-admin',
    'desktop',
    'Admin → Growth Agent: switches, limits, sources, agents',
  );
  await admin
    .getByRole('row', { name: /Iya Bisi/ })
    .getByRole('button', { name: 'Pause' })
    .click();
  await admin.getByText('Paused by staff').waitFor();
  await page.goto(`${K}/growth`);
  await page.getByText('Paused by the platform team').waitFor();
  assert(
    await page.getByRole('button', { name: 'Resume' }).isDisabled(),
    'staff pause: owner sees why and cannot resume',
  );
  await shot(
    page,
    'growth',
    '16-paused-by-staff',
    'desktop',
    'What the owner sees after a staff pause',
    { fullPage: false },
  );
  await admin
    .getByRole('row', { name: /Iya Bisi/ })
    .getByRole('button', { name: 'Lift pause' })
    .click();
  await admin
    .getByRole('row', { name: /Iya Bisi/ })
    .getByRole('button', { name: 'Pause' })
    .waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Resume' }).click();
  await page.getByText('Growth Agent is running').waitFor();
  assert((await agentRow()).status === 'running', 'owner resumed after staff lifted the pause');

  await admin.getByRole('button', { name: 'Pause all agents' }).click();
  await admin.getByText('All agents are paused').waitFor();
  await shot(admin, 'growth', '17-admin-global-pause', 'desktop', 'Admin: all agents paused', {
    fullPage: false,
  });
  const { tick } = await import('../../src/modules/growth/service.js');
  const { invalidateSettings } = await import('../../src/modules/platform/settings.service.js');
  invalidateSettings();
  assert((await tick()).agents === 0, 'global pause: the scheduler sends nothing');
  await admin.getByRole('button', { name: 'Resume all agents' }).click();
  await admin.getByRole('button', { name: 'Pause all agents' }).waitFor();
  process.stdout.write('\n');
}

/** Phase 4 captures: unified inbox, copilot, contacts, pipeline, tasks, integrations, notification settings. */
import { db } from '../../src/db/knex.js';

export default async function phase4({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const ws = async (slug) => (await db('workspaces').where({ slug }).first('public_id')).public_id;
  const bisiWs = await ws('iya-bisis-kitchen');
  const summitWs = await ws('summit-air-heating-cooling');
  const greenWs = await ws('greenbasket-supermarket');
  const bisi = await apiLogin(await newContext('desktop'), 'bisi@iyabisiskitchen.ng', DEMO);
  const mike = await apiLogin(await newContext('desktop'), 'mike@summitairhvac.com', DEMO);
  const emeka = await apiLogin(await newContext('desktop'), 'emeka@greenbasket.ng', DEMO);
  const W = `${BASE}/app/w/${bisiWs}`;
  // A handed-off conversation with an agent reply (from the seed script).
  const conv = await db('conversations as c')
    .join('workspaces as w', 'w.id', 'c.workspace_id')
    .where('w.public_id', bisiWs)
    .where('c.handoff_reason', 'asked')
    .whereNot('c.status', 'closed')
    .orderBy('c.last_message_at', 'desc')
    .first('c.public_id');
  const contact = await db('contacts as c')
    .join('workspaces as w', 'w.id', 'c.workspace_id')
    .where('w.public_id', bisiWs)
    .whereNotNull('c.email')
    .whereNotNull('c.phone_e164')
    .orderBy('c.lead_score', 'desc')
    .first('c.public_id');

  const openThread = async (page, id = conv.public_id) => {
    await page.goto(`${W}/inbox/${id}`);
    await page.getByRole('log', { name: 'Messages' }).waitFor();
    await page.waitForTimeout(600);
  };

  // ---------------- inbox ----------------
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: bisi });
      const page = await ctx.newPage();
      track(page, `inbox ${vp}${dark ? ' dark' : ''}`);
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      await page.goto(`${W}/inbox`);
      await page.locator('[data-conversation]').first().waitFor();
      await shot(
        page,
        'inbox',
        'list',
        sfx,
        `Unified inbox: folders, filters, channel icons, handoff and unread badges${d}`,
        { fullPage: false },
      );
      await openThread(page);
      await shot(
        page,
        'inbox',
        'conversation',
        sfx,
        `Conversation: AI and team replies, handoff banner, assign / tags / pause AI / snooze / close${d}`,
        { fullPage: false },
      );
      if (vp === 'mobile') {
        await page.getByRole('button', { name: 'Contact details' }).click();
        await page.waitForTimeout(500);
        await shot(
          page,
          'inbox',
          'contact-panel',
          sfx,
          'Contact panel as a drawer on phones: details, stage, deals, tasks, note',
          { fullPage: false },
        );
      }
      await ctx.close();
    }
  }
  {
    const ctx = await newContext('desktop', { storageState: bisi });
    const page = await ctx.newPage();
    track(page, 'inbox tools');
    await openThread(page);
    await page.getByRole('button', { name: 'Contact details' }).click();
    await page.waitForTimeout(600);
    await shot(
      page,
      'inbox',
      'contact-panel',
      'desktop',
      'Contact side panel: score, stage, other conversations, deals, tasks and a quick note',
      { fullPage: false },
    );
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Close contact panel' }).click();
    await page.getByRole('button', { name: 'Summarise' }).click();
    await page.getByText('Summary', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Suggest' }).click();
    await page.waitForTimeout(1200);
    await shot(
      page,
      'inbox',
      'copilot',
      'desktop',
      'AI copilot: thread summary and a suggested reply drafted from the knowledge base',
      { fullPage: false },
    );
    await page.getByRole('textbox', { name: 'Reply' }).fill('/');
    await page.waitForTimeout(300);
    await shot(page, 'inbox', 'saved-replies', 'desktop', 'Type / for saved replies', {
      fullPage: false,
    });
    await page.getByRole('textbox', { name: 'Reply' }).fill('');
    await page.getByRole('tab', { name: 'Internal note' }).click();
    await page
      .getByRole('textbox', { name: 'Internal note' })
      .fill('Can you confirm we have catfish for Saturday? @');
    await page.waitForTimeout(300);
    await shot(
      page,
      'inbox',
      'note-mention',
      'desktop',
      'Internal notes with @mentions (teammates are notified)',
      { fullPage: false },
    );
    await page.getByRole('textbox', { name: 'Internal note' }).fill('');
    await page.locator('body').click({ position: { x: 5, y: 400 } });
    await page.keyboard.press('?');
    await page.getByRole('dialog', { name: 'Keyboard shortcuts' }).waitFor();
    await shot(page, 'inbox', 'shortcuts', 'desktop', 'Keyboard shortcuts', { fullPage: false });
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop', { storageState: emeka });
    const page = await ctx.newPage();
    track(page, 'viewer inbox');
    await page.goto(`${BASE}/app/w/${greenWs}/inbox`);
    await page.locator('[data-conversation]').first().click();
    await page.getByRole('log', { name: 'Messages' }).waitFor();
    await shot(page, 'inbox', 'viewer', 'desktop', 'A viewer can read the inbox but not reply', {
      fullPage: false,
    });
    await ctx.close();
  }

  // ---------------- contacts, pipeline, tasks ----------------
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: bisi });
      const page = await ctx.newPage();
      track(page, `crm ${vp}${dark ? ' dark' : ''}`);
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      await page.goto(`${W}/contacts?sort=score`);
      await page
        .getByText(/of \d+/)
        .first()
        .waitFor()
        .catch(() => {});
      await shot(
        page,
        'crm',
        'contacts',
        sfx,
        `Contacts & Leads, sorted by lead score: stage, tags, channels${d}`,
        { fullPage: vp === 'mobile' ? false : true },
      );
      await page.goto(`${W}/contacts/${contact.public_id}`);
      await page.getByRole('heading', { level: 1 }).waitFor();
      await shot(
        page,
        'crm',
        'contact-detail',
        sfx,
        `Contact: details, custom fields, tags, consent, score reasons, deals, tasks, conversations, timeline${d}`,
      );
      await page.goto(`${W}/pipeline`);
      await page.getByRole('list', { name: 'Pipeline stages' }).waitFor();
      await shot(
        page,
        'crm',
        'pipeline',
        sfx,
        `Pipeline board with stage totals and weighted value (drag deals between stages)${d}`,
        { fullPage: false },
      );
      if (!dark) {
        await page.goto(`${W}/tasks`);
        await page.waitForTimeout(600);
        await shot(page, 'crm', 'tasks', sfx, 'Tasks grouped by overdue, today and upcoming');
      }
      await ctx.close();
    }
  }
  {
    const ctx = await newContext('desktop', { storageState: bisi });
    const page = await ctx.newPage();
    track(page, 'crm dialogs');
    await page.goto(`${W}/contacts`);
    await page.getByRole('button', { name: 'Import' }).click();
    const csv =
      'Full Name,Mobile,E-mail,Company,Labels\nTemi Ogunleye,0803 555 7788,temi.o@mail.example,Temi Events,"Party order, VIP"\nChuks Nwosu,0805 555 1212,,,\n';
    await page
      .getByLabel('CSV file')
      .setInputFiles({ name: 'customers.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.getByText('customers.csv: 2 rows').waitFor();
    await shot(
      page,
      'crm',
      'import-mapping',
      'desktop',
      'CSV import: columns matched automatically, de-duplicated by phone and email',
      { fullPage: false },
    );
    await page.keyboard.press('Escape');
    await page.goto(`${W}/pipeline`);
    await page.getByRole('button', { name: 'New deal' }).click();
    await page.getByLabel('What’s the deal?').fill('Wedding catering, 150 guests');
    await page.getByLabel(/Value/).fill('980000');
    await shot(page, 'crm', 'deal-dialog', 'desktop', 'New deal', { fullPage: false });
    await page.keyboard.press('Escape');
    await page.goto(`${W}/contacts/duplicates`);
    await page.waitForTimeout(500);
    await shot(page, 'crm', 'duplicates', 'desktop', 'Possible duplicates with one-click merge');
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop', { storageState: mike });
    const page = await ctx.newPage();
    track(page, 'summit pipeline');
    await page.goto(`${BASE}/app/w/${summitWs}/pipeline`);
    await page.getByRole('list', { name: 'Pipeline stages' }).waitFor();
    await shot(
      page,
      'crm',
      'pipeline-usd',
      'desktop',
      'A US business’s pipeline in dollars (Summit Air)',
      { fullPage: false },
    );
    await ctx.close();
  }

  // ---------------- integrations & settings ----------------
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: bisi });
    const page = await ctx.newPage();
    track(page, `settings ${vp}`);
    await page.goto(`${W}/integrations`);
    await page.getByText('Webhooks', { exact: true }).waitFor();
    if (vp === 'desktop') {
      await page.getByRole('button', { name: 'Log' }).first().click();
      await page.waitForTimeout(600);
    }
    await shot(
      page,
      'settings',
      'integrations',
      vp,
      'Integrations: signed webhooks with delivery log, Google Sheets, catalogue',
    );
    await page.goto(`${W}/settings/notifications`);
    await page.getByText('What to tell you about').waitFor();
    await shot(
      page,
      'settings',
      'notifications',
      vp,
      'Notification preferences per event and channel, plus browser push on this device',
    );
    if (vp === 'desktop') {
      await page.goto(`${W}/settings/inbox`);
      await page.getByText('Saved replies').first().waitFor();
      await shot(
        page,
        'settings',
        'inbox',
        vp,
        'Inbox routing rules (auto-assign, handoff keywords, auto-close) and saved replies',
      );
      await page.goto(`${W}/settings/crm`);
      await page.getByText('Lead scoring').waitFor();
      await shot(
        page,
        'settings',
        'crm',
        vp,
        'Tags, custom fields, pipeline stages and lead-scoring rules',
      );
    }
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop', {
      storageState: await apiLogin(await newContext('desktop'), 'musa@greenbasket.ng', DEMO),
    });
    const page = await ctx.newPage();
    track(page, 'green integrations');
    await page.goto(`${BASE}/app/w/${greenWs}/integrations`);
    await page.getByText('Google Sheets').first().waitFor();
    await shot(
      page,
      'settings',
      'integrations-sheets',
      'desktop',
      'Google Sheets connected (demo sheet): a row for every new lead and won deal',
    );
    await ctx.close();
  }
}

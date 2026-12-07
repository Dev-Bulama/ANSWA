/**
 * Phase 9B captures: Professional Business Email. The setup wizard (every step, the DNS checker in its
 * missing / propagating / all-found states, MX + SPF conflicts), the webmail (folders, thread, AI
 * approval, composer, spam), email in the unified inbox, settings, and the admin page.
 */
import { db } from '../../src/db/knex.js';

export default async function phase9B({ BASE, env, newContext, track, shot, apiLogin }) {
  const ws = async (slug) => db('workspaces').where({ slug }).first('id', 'public_id');
  const kitchen = await ws('iya-bisis-kitchen');
  const harbor = await ws('harbor-family-dental');
  const realty = await ws('prime-realty-ng');
  const gb = await ws('greenbasket-supermarket');
  const domain = (name) => db('email_domains').where({ domain: name }).first('id', 'public_id');
  const kd = await domain('iyabisiskitchen.ng');
  const hd = await domain('harborfamilydental.com');
  const thread = (subject) =>
    db('email_threads').where({ subject }).first('public_id', 'conversation_id');
  const catering = await thread('Catering for 80 guests on the 20th');
  const pickup = await thread('Can I pick up instead of delivery?');
  const spam = await thread('URGENT: You have WON $1,000,000!!! Claim now');
  const conv = await db('conversations').where({ id: catering.conversation_id }).first('public_id');

  const login = async (email) =>
    apiLogin(await newContext('desktop'), email, env.SEED_DEMO_PASSWORD);
  const bisi = await login('bisi@iyabisiskitchen.ng');
  const sarah = await login('sarah@harborfamilydental.com');
  const musa = await login('musa@greenbasket.ng');
  const femi = await login('femi@primerealty.ng');
  const K = `${BASE}/app/w/${kitchen.public_id}`;
  const H = `${BASE}/app/w/${harbor.public_id}`;
  const G = `${BASE}/app/w/${gb.public_id}`;
  /** Remove the domain the wizard captures add (same cleanup as the Remove domain button). */
  const dropGb = async () => {
    const d = await db('email_domains').where({ domain: 'greenbasket.ng' }).first();
    if (!d) return;
    await db('email_threads').where({ domain_id: d.id }).del();
    await db('email_addresses').where({ domain_id: d.id }).del();
    await db('email_dns_records').where({ domain_id: d.id }).del();
    await db('email_domains').where({ id: d.id }).del();
    if (d.channel_id) await db('channels').where({ id: d.channel_id }).del();
  };
  await dropGb();
  const step = (page, name) =>
    page.getByRole('list', { name: 'Setup steps' }).getByRole('button', { name: new RegExp(name) });

  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      const ctx = await newContext(vp, { dark, storageState: bisi });
      const page = await ctx.newPage();
      track(page, `email ${sfx}`);

      await page.goto(`${K}/email`);
      await page.getByText('Do you have vegan options?').first().waitFor();
      await shot(
        page,
        'email',
        'inbox',
        sfx,
        `Webmail: folders, labels, search, every address in one list${d}`,
        {
          fullPage: false,
        },
      );

      await page.goto(`${K}/email/t/${catering.public_id}`);
      await page
        .frameLocator('iframe')
        .last()
        .getByText(/Tastings are on Saturdays/)
        .waitFor();
      await shot(
        page,
        'email',
        'thread',
        sfx,
        `An email thread: sender checks, labels, reply, AI tools${d}`,
        {
          fullPage: false,
        },
      );

      await page.goto(`${K}/email/t/${pickup.public_id}?folder=approval`);
      await page
        .frameLocator('iframe')
        .last()
        .getByText(/Pickup is free/)
        .waitFor();
      await shot(
        page,
        'email',
        'approval',
        sfx,
        `AI reply waiting for approval: send, edit or discard${d}`,
        { fullPage: false },
      );

      await page.goto(`${K}/email/domains`);
      await page.getByText('iyabisiskitchen.ng').first().waitFor();
      await shot(page, 'email', 'domains', sfx, `Email domains and their status${d}`);

      await page.goto(`${K}/email/settings`);
      await page.getByRole('heading', { name: 'Sending health' }).waitFor();
      await shot(
        page,
        'email',
        'settings',
        sfx,
        `Email settings: addresses, sending health, Send-as, rules, suppressions${d}`,
      );

      if (!dark) {
        await page.goto(`${K}/email`);
        await page.getByRole('button', { name: 'Compose' }).click();
        const dlg = page.getByRole('dialog', { name: 'New email' });
        await dlg
          .getByPlaceholder('Write your message…')
          .fill(
            'Hello Mrs Okafor,\n\nThank you for choosing us. The menu tasting is ready for Saturday at 2pm.',
          );
        await shot(
          page,
          'email',
          'compose',
          sfx,
          'Composer: from address, recipients, attachments, schedule, AI help',
          {
            fullPage: false,
          },
        );
        await page.keyboard.press('Escape');

        await page.goto(`${K}/email/t/${spam.public_id}?folder=spam`);
        await page.getByText('Why this is in spam').waitFor();
        await shot(
          page,
          'email',
          'spam',
          sfx,
          'Spam folder: why it was flagged, “Not spam”, block the sender',
          { fullPage: false },
        );

        await page.goto(`${K}/email?folder=scheduled`);
        await page.getByText('Price update: rice and palm oil').first().waitFor();
        await shot(
          page,
          'email',
          'scheduled',
          sfx,
          'Scheduled emails (cancel returns them to drafts)',
          {
            fullPage: false,
          },
        );

        // Wizard: DNS step with every record found, addresses, test.
        await page.goto(`${K}/email/domains/${kd.public_id}`);
        await step(page, 'DNS records').click();
        await page.getByText('All records found').waitFor();
        await shot(
          page,
          'wizard',
          'dns-all-found',
          sfx,
          'Step 3, DNS: every record found (SPF, DKIM, DMARC, MX)',
        );
        await step(page, 'Addresses').click();
        await page.getByText('events@iyabisiskitchen.ng').first().waitFor();
        await shot(
          page,
          'wizard',
          'addresses',
          sfx,
          'Step 4, addresses: shared, personal and aliases',
        );
        await page.getByRole('button', { name: 'Add address' }).first().click();
        await page.getByRole('dialog').waitFor();
        await shot(
          page,
          'wizard',
          'address-dialog',
          sfx,
          'New address: kind, owner, signature, AI replies, auto-reply',
          {
            fullPage: false,
          },
        );
        await page.keyboard.press('Escape');
        await step(page, 'Test').click();
        await page.getByText('You’re all set').waitFor();
        await shot(
          page,
          'wizard',
          'test',
          sfx,
          'Step 5, test: checks, send a test, simulate an email (demo)',
        );

        // Email inside the unified inbox.
        await page.goto(`${K}/inbox/${conv.public_id}`);
        await page.locator('text=/Tastings are on Saturdays/ >> visible=true').first().waitFor();
        await shot(
          page,
          'email',
          'in-inbox',
          sfx,
          'Shared-address email in the unified inbox, next to WhatsApp and chat',
          {
            fullPage: false,
          },
        );
      }
      await ctx.close();
    }

    // Harbor: DNS propagating / missing.
    {
      const ctx = await newContext(vp, { storageState: sarah });
      const page = await ctx.newPage();
      track(page, `email harbor ${vp}`);
      await page.goto(`${H}/email/domains/${hd.public_id}`);
      await page.getByText(/2 of 4 records found/).waitFor();
      await shot(
        page,
        'wizard',
        'dns-propagating',
        vp,
        'Step 3, DNS checker: found, propagating and missing records with copy buttons',
      );
      await page
        .getByRole('combobox')
        .filter({ hasText: 'Where is your domain?' })
        .selectOption({ index: 1 });
      await shot(
        page,
        'wizard',
        'dns-registrar-guide',
        vp,
        'Step-by-step guide for the customer’s DNS provider',
      );
      await ctx.close();
    }

    // Prime Realty: sending paused banner.
    {
      const ctx = await newContext(vp, { storageState: femi });
      const page = await ctx.newPage();
      track(page, `email paused ${vp}`);
      await page.goto(`${BASE}/app/w/${realty.public_id}/email/settings`);
      await page.getByRole('heading', { name: 'Sending health' }).waitFor();
      await shot(
        page,
        'email',
        'paused',
        vp,
        'Sending paused after complaints: shown until the platform reviews it',
      );
      await ctx.close();
    }
  }

  // New domain wizard on GreenBasket (steps 1–3, MX + SPF already in use).
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: musa });
    const page = await ctx.newPage();
    track(page, `email wizard ${vp}`);
    await page.goto(`${G}/email/domains/new`);
    await page.getByLabel('Your domain').fill('greenbasket.ng');
    await shot(
      page,
      'wizard',
      'domain',
      vp,
      'Step 1, domain: ownership reuses the Website Toolkit verification',
    );
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByText('Business Inbox').first().waitFor();
    // Make the new domain answer from simulated DNS: it already has mail at another host.
    await db('email_domains')
      .where({ domain: 'greenbasket.ng' })
      .update({
        simulated: true,
        sim_dns: JSON.stringify({
          'MX greenbasket.ng': ['10 mx.oldhost.example'],
          'TXT greenbasket.ng': ['v=spf1 include:_spf.oldhost.example ~all'],
        }),
      });
    await shot(
      page,
      'wizard',
      'option',
      vp,
      'Step 2, option: Business Inbox, forwarding or a full mailbox provider',
    );
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByText('Your domain already receives email somewhere else').waitFor();
    await shot(
      page,
      'wizard',
      'dns-missing',
      vp,
      'Step 3, DNS: nothing added yet, existing MX warning, merged SPF value',
    );
    await ctx.close();
    await dropGb();
  }
  // The option step's mailbox choice (Zoho etc.).
  {
    const ctx = await newContext('desktop', { storageState: musa });
    const page = await ctx.newPage();
    track(page, 'email wizard mailbox');
    await page.goto(`${G}/email/domains/new`);
    await page.getByLabel('Your domain').fill('greenbasket.ng');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByText('Full mailbox provider').click();
    await page
      .getByText(/Coming soon/)
      .first()
      .waitFor();
    await shot(
      page,
      'wizard',
      'option-mailbox',
      'desktop',
      'Option C: pick Zoho, Google Workspace, Microsoft 365, Titan or Hostinger; reseller waitlist',
    );
    await ctx.close();
    await dropGb();
  }

  // Admin.
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: admin });
    const page = await ctx.newPage();
    track(page, `admin email ${vp}`);
    await page.goto(`${BASE}/app/admin/email`);
    await page.getByText('primerealty.ng').first().waitFor();
    await shot(
      page,
      'admin',
      'email',
      vp,
      'Admin → Business Email: providers, limits, review queue, waitlist',
    );
    if (vp === 'desktop') {
      await page
        .getByRole('button', { name: /Review/ })
        .first()
        .click();
      await page.getByRole('dialog').waitFor();
      await shot(
        page,
        'admin',
        'email-review',
        vp,
        'Reviewing a paused domain: clear or suspend, with a note',
        {
          fullPage: false,
        },
      );
    }
    await ctx.close();
  }
}

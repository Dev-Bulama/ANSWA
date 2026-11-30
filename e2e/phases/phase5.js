/** Phase 5 captures: messaging channels, connect wizards, templates, click-to-chat, US SMS registration, inbox receipts and windows, admin messaging. */
import { db } from '../../src/db/knex.js';

export default async function phase5({ BASE, env, newContext, track, shot, apiLogin }) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const wsRow = (slug) => db('workspaces').where({ slug }).first('id', 'public_id');
  const bisiWs = await wsRow('iya-bisis-kitchen');
  const summitWs = await wsRow('summit-air-heating-cooling');
  const channel = (ws, type) =>
    db('channels').where({ workspace_id: ws.id, type }).first('id', 'public_id');
  const bisiWa = await channel(bisiWs, 'whatsapp');
  const summitSms = await channel(summitWs, 'sms');
  const bisi = await apiLogin(await newContext('desktop'), 'bisi@iyabisiskitchen.ng', DEMO);
  const mike = await apiLogin(await newContext('desktop'), 'mike@summitairhvac.com', DEMO);
  const W = `${BASE}/app/w/${bisiWs.public_id}`;
  const S = `${BASE}/app/w/${summitWs.public_id}`;

  // An open WhatsApp conversation with receipts (window open), and one whose window has closed.
  const waConvs = await db('conversations')
    .where({ channel_id: bisiWa.id })
    .whereNot({ status: 'closed' })
    .whereExists(
      db('messages')
        .whereRaw('messages.conversation_id = conversations.id')
        .where('messages.sender', 'bot'),
    )
    .orderBy('last_message_at', 'desc')
    .limit(2)
    .select('id', 'public_id');
  await db('conversations')
    .where({ id: waConvs[0].id })
    .update({ window_expires_at: new Date(Date.now() + 19 * 3600_000) });
  await db('conversations')
    .where({ id: waConvs[1].id })
    .update({ window_expires_at: new Date(Date.now() - 5 * 3600_000) });
  const optedOut = await db('contact_channels as cc')
    .join('conversations as c', 'c.contact_id', 'cc.contact_id')
    .where('c.channel_id', summitSms.id)
    .whereNotNull('cc.opted_out_at')
    .first('c.public_id');

  const openThread = async (page, base, id) => {
    await page.goto(`${base}/inbox/${id}`);
    await page.getByRole('log', { name: 'Messages' }).waitFor();
    await page.waitForTimeout(700);
  };

  // ---------------- channels list ----------------
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: bisi });
      const page = await ctx.newPage();
      track(page, `channels ${vp}${dark ? ' dark' : ''}`);
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      await page.goto(`${W}/channels`);
      await page.getByRole('heading', { name: 'Messaging' }).waitFor();
      await page.waitForTimeout(500);
      await shot(
        page,
        'channels',
        'list',
        sfx,
        `Channels: website chat plus live WhatsApp, SMS and Telegram (demo numbers)${d}`,
      );
      await page.goto(`${W}/channels/m/${bisiWa.public_id}`);
      await page.getByRole('heading', { name: 'Settings' }).waitFor();
      await shot(
        page,
        'channels',
        'whatsapp-overview',
        sfx,
        `WhatsApp channel: stats, assistant, connection test, tips${d}`,
      );
      await page.getByRole('tab', { name: /Templates/ }).click();
      await page.getByText('What will it cost?').waitFor();
      await page.waitForTimeout(400);
      await shot(
        page,
        'channels',
        'templates',
        sfx,
        `Templates in every review state, with a WhatsApp fee estimator${d}`,
      );
      await ctx.close();
    }
  }

  // ---------------- connect wizard ----------------
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: bisi });
    const page = await ctx.newPage();
    track(page, `connect ${vp}`);
    await page.goto(`${W}/channels`);
    await page.getByRole('button', { name: 'Add a channel' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a channel' });
    await dialog.getByRole('button', { name: /^SMS/ }).waitFor();
    await shot(
      page,
      'connect',
      'pick-channel',
      vp,
      'Add a channel: pick WhatsApp, SMS or Telegram',
      { fullPage: false },
    );
    await dialog.getByRole('button', { name: /^WhatsApp/ }).click();
    await page.getByRole('button', { name: /Use a demo number/ }).waitFor();
    await shot(
      page,
      'connect',
      'whatsapp-providers',
      vp,
      'WhatsApp providers: Embedded Signup (when configured), 360dialog, Twilio, own Meta app, or a demo number',
      { fullPage: false },
    );
    if (vp === 'desktop') {
      await page.getByRole('button', { name: /^Twilio/ }).click();
      await page.getByLabel('Account SID').waitFor();
      await shot(
        page,
        'connect',
        'whatsapp-twilio',
        vp,
        'Twilio WhatsApp: paste credentials (encrypted, checked with the provider)',
        { fullPage: false },
      );
    }
    await ctx.close();
  }
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: bisi });
    const page = await ctx.newPage();
    track(page, `connect gupshup ${vp}`);
    await page.goto(`${W}/channels`);
    await page.getByRole('button', { name: 'Add a channel' }).click();
    await page
      .getByRole('dialog', { name: 'Add a channel' })
      .getByRole('button', { name: /^WhatsApp/ })
      .click();
    await page.getByRole('button', { name: /^Gupshup/ }).click();
    await page.getByLabel('Gupshup app name').waitFor();
    await shot(
      page,
      'connect',
      'whatsapp-gupshup',
      vp,
      'Gupshup (recommended while Meta approval is pending): step-by-step guide, then paste app name, API key and number',
      { fullPage: false },
    );
    await ctx.close();
  }
  {
    const ctx = await newContext('desktop', { storageState: bisi });
    const page = await ctx.newPage();
    track(page, 'connect sms/telegram');
    await page.goto(`${W}/channels`);
    await page.getByRole('button', { name: 'Add a channel' }).click();
    await page
      .getByRole('dialog', { name: 'Add a channel' })
      .getByRole('button', { name: /^SMS/ })
      .click();
    await page.getByRole('button', { name: /^Termii/ }).click();
    await page.getByLabel('Sender ID').waitFor();
    await shot(
      page,
      'connect',
      'sms-termii',
      'desktop',
      'SMS with Termii: API key and approved sender ID',
      { fullPage: false },
    );
    await page.getByRole('button', { name: 'Back' }).first().click();
    await page.getByRole('button', { name: /^Africa’s Talking/ }).waitFor();
    await shot(
      page,
      'connect',
      'sms-providers',
      'desktop',
      'SMS providers: Termii, Africa’s Talking, Twilio',
      { fullPage: false },
    );
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Add a channel' }).click();
    await page
      .getByRole('dialog', { name: 'Add a channel' })
      .getByRole('button', { name: /^Telegram/ })
      .click();
    await page.getByRole('button', { name: /^Telegram bot/ }).click();
    await page.getByLabel('Bot token').fill('not-a-token');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByText('That doesn’t look like a BotFather token').waitFor();
    await shot(
      page,
      'connect',
      'telegram-error',
      'desktop',
      'Telegram: paste a BotFather token (validated before anything is saved)',
      { fullPage: false },
    );
    await ctx.close();
  }

  // ---------------- channel tools ----------------
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: bisi });
    const page = await ctx.newPage();
    track(page, `channel tools ${vp}`);
    await page.goto(`${W}/channels/m/${bisiWa.public_id}`);
    await page.getByRole('tab', { name: 'Link & QR' }).click();
    await page.getByRole('img', { name: /QR code/ }).waitFor();
    await shot(
      page,
      'channels',
      'click-to-whatsapp',
      vp,
      'Click-to-WhatsApp link with a pre-filled message and a downloadable QR code',
    );
    await page.getByRole('tab', { name: 'Simulator' }).click();
    await page.getByRole('button', { name: 'Send as customer' }).waitFor();
    await shot(
      page,
      'channels',
      'simulator',
      vp,
      'Demo simulator: message the assistant as a customer through the real pipeline',
    );
    if (vp === 'desktop') {
      await page.getByRole('tab', { name: /Templates/ }).click();
      await page.getByRole('button', { name: 'New template' }).click();
      const dialog = page.getByRole('dialog', { name: 'New WhatsApp template' });
      await dialog.getByLabel('Name').fill('order_ready_pickup');
      await dialog.getByRole('button', { name: 'Add button' }).click();
      await dialog.getByLabel('Button 1 text').fill('On my way');
      await shot(
        page,
        'channels',
        'template-editor',
        vp,
        'Template editor: category guidance, variables with examples, quick replies and a live preview',
        { fullPage: false },
      );
    }
    await ctx.close();
  }
  for (const vp of ['desktop', 'mobile']) {
    const ctx = await newContext(vp, { storageState: mike });
    const page = await ctx.newPage();
    track(page, `us sms ${vp}`);
    await page.goto(`${S}/channels/m/${summitSms.public_id}`);
    await page.getByRole('tab', { name: 'US registration' }).click();
    await page.getByLabel('Legal business name').waitFor();
    await shot(
      page,
      'channels',
      'us-registration',
      vp,
      'US SMS registration (A2P 10DLC / toll-free): business, use case, samples and opt-in, with missing fields flagged',
    );
    await ctx.close();
  }

  // ---------------- inbox ----------------
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: bisi });
      const page = await ctx.newPage();
      track(page, `inbox wa ${vp}${dark ? ' dark' : ''}`);
      const sfx = dark ? `${vp}-dark` : vp;
      const d = dark ? ' · dark mode' : '';
      await openThread(page, W, waConvs[0].public_id);
      await shot(
        page,
        'inbox',
        'whatsapp-receipts',
        sfx,
        `WhatsApp conversation: delivery/read ticks and the 24-hour window timer${d}`,
        { fullPage: false },
      );
      await openThread(page, W, waConvs[1].public_id);
      await shot(
        page,
        'inbox',
        'window-closed',
        sfx,
        `Window closed: free-form replies are blocked until a template is sent${d}`,
        { fullPage: false },
      );
      if (!dark) {
        await page.getByRole('button', { name: 'Template' }).click();
        const dialog = page.getByRole('dialog', { name: 'Send a WhatsApp template' });
        await dialog.getByRole('button', { name: /order_ready/ }).click();
        await dialog.getByLabel('Variable {{2}}').fill('#2077');
        await shot(
          page,
          'inbox',
          'template-picker',
          sfx,
          'Template picker: approved templates, variables and a WhatsApp-style preview',
          { fullPage: false },
        );
      }
      await ctx.close();
    }
  }
  if (optedOut) {
    const ctx = await newContext('desktop', { storageState: mike });
    const page = await ctx.newPage();
    track(page, 'inbox opted out');
    await openThread(page, S, optedOut.public_id);
    await shot(
      page,
      'inbox',
      'opted-out',
      'desktop',
      'SMS customer replied STOP: confirmation sent, replies blocked, consent recorded',
      { fullPage: false },
    );
    await ctx.close();
  }

  // ---------------- admin ----------------
  const admin = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    env.SEED_ADMIN_PASSWORD,
    'admin',
  );
  for (const vp of ['desktop', 'mobile']) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: admin });
      const page = await ctx.newPage();
      track(page, `admin messaging ${vp}`);
      const sfx = dark ? `${vp}-dark` : vp;
      await page.goto(`${BASE}/app/admin/messaging`);
      await page.getByRole('heading', { name: 'Setup checklist' }).waitFor();
      await page.waitForTimeout(400);
      await shot(
        page,
        'admin',
        'messaging-meta',
        sfx,
        `Admin → Messaging: Meta app, secrets and the Tech Provider setup checklist${dark ? ' · dark mode' : ''}`,
      );
      if (vp === 'desktop' && !dark) {
        for (const [tab, name, caption] of [
          ['Providers', 'messaging-providers', 'Which providers workspaces may connect'],
          [
            'Gateways',
            'messaging-gateways',
            '360dialog, Twilio (incl. ISV for 10DLC), Termii, Africa’s Talking, Telegram base URLs',
          ],
          ['Fee rates', 'messaging-fees', 'WhatsApp fee rate card used by the estimator'],
          ['Opt-out', 'messaging-keywords', 'STOP / START / HELP keywords and replies'],
        ]) {
          await page.getByRole('tab', { name: tab }).click();
          await page.waitForTimeout(300);
          await shot(page, 'admin', name, vp, caption);
        }
      }
      await ctx.close();
    }
  }
}

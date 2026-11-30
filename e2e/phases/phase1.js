/** Phase 1 captures: marketing site, auth, workspace dashboard, admin panel. */
export default async function phase1({
  BASE,
  env,
  browser,
  newContext,
  track,
  shot,
  apiLogin,
  VIEWPORTS,
}) {
  const DEMO = env.SEED_DEMO_PASSWORD;
  const ADMIN = env.SEED_ADMIN_PASSWORD;
  // ---------------------------------------------------------------- marketing
  for (const vp of Object.keys(VIEWPORTS)) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `marketing ${vp}`, { expect4xx: true });
    for (const [p, name, caption] of [
      ['/', 'home', 'Marketing home page'],
      ['/features', 'features', 'Features index'],
      ['/features/whatsapp', 'feature-whatsapp', 'Feature page: WhatsApp'],
      ['/solutions', 'solutions', 'Solutions by industry'],
      ['/solutions/restaurants', 'solution-restaurants', 'Industry page: Restaurants'],
      ['/pricing', 'pricing-ngn', 'Pricing in Naira (auto-detected for Nigeria)'],
      ['/pricing?currency=USD&interval=yearly', 'pricing-usd-yearly', 'Pricing in USD, yearly'],
      ['/integrations', 'integrations', 'Integrations'],
      ['/contact', 'contact', 'Contact form'],
      ['/legal/privacy', 'legal-privacy', 'Legal: Privacy Policy'],
      ['/this-page-does-not-exist', '404', 'Branded 404 page'],
    ]) {
      await page.goto(`${BASE}${p}`);
      await shot(page, 'marketing', name, vp, caption);
    }
    if (vp === 'mobile') {
      await page.goto(`${BASE}/`);
      await page.locator('summary[aria-label="Open menu"]').click();
      await shot(page, 'marketing', 'menu-open', vp, 'Mobile navigation menu', { fullPage: false });
    }
    await page.goto(`${BASE}/contact`);
    await page.getByRole('button', { name: 'Send message' }).click();
    await shot(page, 'marketing', 'contact-errors', vp, 'Contact form validation errors');
    await ctx.close();
  }

  // ---------------------------------------------------------------- auth screens
  for (const vp of Object.keys(VIEWPORTS)) {
    const ctx = await newContext(vp);
    const page = await ctx.newPage();
    track(page, `auth ${vp}`, { expect4xx: true });
    await page.goto(`${BASE}/app/login`);
    await shot(page, 'auth', 'login', vp, 'Sign in');
    await page.getByLabel('Email').fill('bisi@iyabisiskitchen.ng');
    await page.getByLabel('Password').fill('wrong-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('alert').first().waitFor();
    await shot(page, 'auth', 'login-error', vp, 'Sign in with a wrong password');
    await page.goto(`${BASE}/app/register`);
    await shot(page, 'auth', 'register', vp, 'Create account');
    await page.getByRole('button', { name: 'Create my account' }).click();
    await page.getByRole('alert').first().waitFor();
    await shot(page, 'auth', 'register-errors', vp, 'Create account with field errors');
    await page.goto(`${BASE}/app/forgot-password`);
    await shot(page, 'auth', 'forgot-password', vp, 'Forgot password');
    await page.getByLabel('Email').fill('bisi@iyabisiskitchen.ng');
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await page.getByText('Check your email').waitFor();
    await shot(page, 'auth', 'forgot-password-sent', vp, 'Forgot password: link sent');
    await page.goto(`${BASE}/app/reset-password?token=expired-demo-token`);
    await page.getByLabel('New password').fill('a-brand-new-password');
    await page.getByRole('button', { name: 'Save new password' }).click();
    await page.getByRole('alert').first().waitFor();
    await shot(page, 'auth', 'reset-password-expired', vp, 'Reset password with an expired link');
    await page.goto(`${BASE}/app/verify-email?token=invalid-demo-token`);
    await page.getByText(/invalid or has expired/).waitFor();
    await shot(page, 'auth', 'verify-email-invalid', vp, 'Email confirmation link expired');
    await page.goto(`${BASE}/app/login`);
    await page.getByLabel('Email').fill(env.SEED_ADMIN_EMAIL);
    await page.getByLabel('Password').fill(ADMIN);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByLabel('Authentication code').waitFor();
    await shot(page, 'auth', 'login-2fa', vp, 'Two-factor code step');
    await ctx.close();
  }

  // ---------------------------------------------------------------- workspace dashboard
  const bisiState = await apiLogin(await newContext('desktop'), 'bisi@iyabisiskitchen.ng', DEMO);
  const meRes = await (
    await browser.newContext({ storageState: bisiState })
  ).request.get(`${BASE}/api/auth/me`);
  const ws = (await meRes.json()).workspaces[0].id;
  const W = `${BASE}/app/w/${ws}`;

  for (const vp of Object.keys(VIEWPORTS)) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: bisiState });
      const page = await ctx.newPage();
      track(page, `dashboard ${vp}${dark ? ' dark' : ''}`);
      const suffix = dark ? `${vp}-dark` : vp;
      const pages = [
        ['', 'home', 'Dashboard home with setup checklist'],
        ['/settings/workspace', 'settings-workspace', 'Settings: business profile'],
        ['/settings/team', 'settings-team', 'Settings: team & invitations'],
        ['/settings/profile', 'settings-profile', 'Settings: my profile & appearance'],
        ['/settings/security', 'settings-security', 'Settings: security (2FA, password, devices)'],
        ['/inbox', 'module-inbox-planned', 'Module not built yet: Inbox (arrives Phase 4)'],
        ['/domains', 'module-domains-coming-soon', 'Domains & Hosting: Coming Soon'],
      ];
      for (const [p, name, caption] of dark ? pages.slice(0, 3) : pages) {
        await page.goto(`${W}${p}`);
        await shot(page, 'dashboard', name, suffix, `${caption}${dark ? ' · dark mode' : ''}`);
      }
      if (!dark) {
        await page.goto(W);
        if (vp === 'mobile') {
          await page.getByRole('button', { name: 'Open menu' }).click();
          await shot(page, 'dashboard', 'mobile-menu', vp, 'Sidebar as a mobile drawer', {
            fullPage: false,
          });
          await page.getByRole('button', { name: 'Close menu' }).click();
        }
        await page.getByRole('button', { name: /^Notifications/ }).click();
        await shot(page, 'dashboard', 'notifications', vp, 'Notifications dropdown', {
          fullPage: false,
        });
        await page.keyboard.press('Escape');
        await page.goto(`${W}/settings/team`);
        await page
          .getByRole('button', { name: /Invite/ })
          .first()
          .click();
        await page.getByLabel('Email address').fill('ada@iyabisiskitchen.ng');
        await shot(page, 'dashboard', 'team-invite-dialog', vp, 'Invite a teammate dialog', {
          fullPage: false,
        });
        await page.keyboard.press('Escape');
        await page.goto(`${W}/settings/security`);
        await page.getByRole('button', { name: 'Set up two-factor' }).click();
        await page.getByAltText(/QR code/).waitFor();
        await shot(page, 'dashboard', '2fa-setup-dialog', vp, 'Two-factor setup with QR code', {
          fullPage: false,
        });
      }
      await ctx.close();
    }
  }

  // Agency user with two client workspaces → workspace switcher; US workspace in USD.
  {
    const state = await apiLogin(await newContext('desktop'), 'tolu@skylinedigital.ng', DEMO);
    const ctx = await newContext('desktop', { storageState: state });
    const page = await ctx.newPage();
    track(page, 'agency');
    await page.goto(`${BASE}/app`);
    await page.waitForURL(/\/app\/w\//);
    await page.getByRole('button', { name: /plan/ }).first().click();
    await shot(
      page,
      'dashboard',
      'workspace-switcher',
      'desktop',
      'Workspace switcher (agency user, two client workspaces)',
      { fullPage: false },
    );
    await ctx.close();

    const mike = await apiLogin(await newContext('desktop'), 'mike@summitairhvac.com', DEMO);
    const c2 = await newContext('desktop', { storageState: mike });
    const p2 = await c2.newPage();
    await p2.goto(`${BASE}/app`);
    await p2.waitForURL(/\/app\/w\//);
    await shot(
      p2,
      'dashboard',
      'home-us-workspace',
      'desktop',
      'US workspace (Dallas HVAC): USD currency and Central time',
    );
    await c2.close();

    const emeka = await apiLogin(await newContext('mobile'), 'emeka@greenbasket.ng', DEMO);
    const c3 = await newContext('mobile', { storageState: emeka });
    const p3 = await c3.newPage();
    await p3.goto(`${BASE}/app`);
    await p3.waitForURL(/\/app\/w\//);
    await p3.goto(`${p3.url()}/settings/workspace`);
    await shot(
      p3,
      'dashboard',
      'viewer-readonly-settings',
      'mobile',
      'Viewer role sees settings read-only',
    );
    await c3.close();

    const reg = await newContext('desktop');
    const p4 = await reg.newPage();
    track(p4, 'register');
    await p4.goto(`${BASE}/app/register`);
    await p4.getByLabel('Your name').fill('Kola Adewale');
    await p4.getByLabel('Work email').fill(`kola.${Date.now()}@kolasgrill.example`);
    await p4.getByLabel('Password', { exact: true }).fill('kolas-grill-2026');
    await p4.getByLabel(/Business name/).fill("Kola's Grill");
    await p4.getByRole('button', { name: 'Create my account' }).click();
    await p4.waitForURL(/\/onboarding$/);
    await p4.getByRole('link', { name: 'Skip for now' }).click();
    await p4.waitForURL(/\/app\/w\/[0-9A-Z]{26}$/);
    await shot(
      p4,
      'dashboard',
      'new-signup-home',
      'desktop',
      'Fresh sign-up: unverified email banner and empty checklist',
    );
    await p4.goto(`${BASE}/app/new-workspace`);
    await shot(p4, 'dashboard', 'new-workspace', 'desktop', 'Add another business');
    await reg.close();
  }

  // ---------------------------------------------------------------- admin panel
  const adminState = await apiLogin(
    await newContext('desktop'),
    env.SEED_ADMIN_EMAIL,
    ADMIN,
    'admin',
  );
  for (const vp of Object.keys(VIEWPORTS)) {
    for (const dark of vp === 'desktop' ? [false, true] : [false]) {
      const ctx = await newContext(vp, { dark, storageState: adminState });
      const page = await ctx.newPage();
      track(page, `admin ${vp}${dark ? ' dark' : ''}`);
      const suffix = dark ? `${vp}-dark` : vp;
      const pages = [
        ['', 'dashboard', 'Admin dashboard'],
        ['/users', 'users', 'Users list'],
        ['/workspaces', 'workspaces', 'Workspaces list'],
        ['/plans', 'plans', 'Plans'],
        ['/settings', 'settings-branding', 'Settings: branding with live preview'],
        ['/flags', 'flags', 'Feature flags & Coming Soon toggles'],
        ['/email-templates', 'email-templates', 'Email templates'],
        ['/jobs', 'jobs', 'Job queue monitor'],
        ['/logs', 'logs-audit', 'Logs: audit trail'],
        ['/messages', 'messages', 'Contact messages'],
        ['/system', 'system', 'System health'],
      ];
      const list = dark ? pages.slice(0, 3) : vp === 'mobile' ? pages.slice(0, 5) : pages;
      for (const [p, name, caption] of list) {
        await page.goto(`${BASE}/app/admin${p}`);
        if (name === 'dashboard')
          await page
            .locator('.recharts-surface')
            .first()
            .waitFor()
            .catch(() => {});
        await shot(page, 'admin', name, suffix, `${caption}${dark ? ' · dark mode' : ''}`);
      }
      if (vp === 'desktop' && !dark) {
        await page.goto(`${BASE}/app/admin/users`);
        await page.getByRole('row').nth(1).click();
        await page.getByRole('heading', { name: 'Recent sign-ins' }).waitFor();
        await shot(
          page,
          'admin',
          'user-detail',
          vp,
          'User detail: workspaces, sign-ins, impersonate/suspend',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
        await page.goto(`${BASE}/app/admin/workspaces`);
        await page.getByPlaceholder('Search workspaces').fill('Summit');
        await page.getByRole('row', { name: /Summit Air/ }).click();
        await page.getByRole('heading', { name: 'Members' }).waitFor();
        await shot(
          page,
          'admin',
          'workspace-detail',
          vp,
          'Workspace detail: plan change, trial, suspend',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
        await page.goto(`${BASE}/app/admin/settings`);
        for (const [tab, name, caption] of [
          ['Email', 'settings-email', 'Settings: email provider + Test Connection'],
          ['Storage', 'settings-storage', 'Settings: storage driver'],
          ['Security', 'settings-security', 'Settings: security'],
          ['Maintenance & site', 'settings-site', 'Settings: maintenance & marketing'],
        ]) {
          await page.getByRole('tab', { name: tab }).click();
          if (tab === 'Email') {
            await page.getByLabel('Provider').selectOption('resend');
            await page.getByLabel('Send test to').fill('owner@answa.test');
            await page.getByRole('button', { name: 'Send test email' }).click();
            await page
              .getByText(/Demo Mode outbox|Sent via|Test failed/)
              .first()
              .waitFor();
          }
          await shot(page, 'admin', name, vp, caption);
        }
        await page.goto(`${BASE}/app/admin/email-templates`);
        await page.getByRole('button', { name: 'Edit' }).nth(1).click();
        await page.frameLocator('iframe[title="Email preview"]').locator('body').waitFor();
        await shot(
          page,
          'admin',
          'email-template-editor',
          vp,
          'Email template editor with live preview',
          { fullPage: false },
        );
        await page.keyboard.press('Escape');
        await page.goto(`${BASE}/app/admin/jobs`);
        await page.getByRole('tab', { name: /Dead/ }).click();
        await shot(page, 'admin', 'jobs-dead', vp, 'Dead-letter jobs with Retry');
        await page.goto(`${BASE}/app/admin/logs`);
        await page.getByRole('tab', { name: 'Emails' }).click();
        await page.getByRole('row').nth(1).click();
        await page.frameLocator('dialog iframe').locator('body').waitFor();
        await shot(page, 'admin', 'logs-email-preview', vp, 'Demo Mode email outbox preview', {
          fullPage: false,
        });
        await page.keyboard.press('Escape');
        await page.getByRole('tab', { name: 'Sign-ins' }).click();
        await shot(page, 'admin', 'logs-logins', vp, 'Logs: sign-in history');
      }
      await ctx.close();
    }
  }

  // Impersonation (banner) — done last because it switches the admin session.
  {
    const ctx = await newContext('desktop', { storageState: adminState });
    const page = await ctx.newPage();
    track(page, 'impersonation');
    await page.goto(`${BASE}/app/admin/users`);
    await page.getByPlaceholder('Search name or email').fill('femi@primerealty');
    await page.getByRole('row', { name: /Femi Johnson/ }).click();
    await page.getByRole('button', { name: 'Impersonate' }).click();
    await page.waitForURL(/\/app\/w\//);
    await shot(
      page,
      'admin',
      'impersonation-banner',
      'desktop',
      'Impersonating a customer (audit-logged, banner shown)',
      { fullPage: false },
    );
    await page.getByRole('button', { name: 'Stop impersonating' }).click();
    await page.waitForURL(/\/app\/admin/);
    await ctx.close();
  }
}

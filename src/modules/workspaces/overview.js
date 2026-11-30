/**
 * Dashboard home data. In Phase 1 it returns the setup checklist and team facts;
 * the revenue/conversation metrics are filled by later modules (each one
 * registers a contributor).
 */
const contributors = [];

/** Modules call this to add metrics/checklist items to the home overview. */
export function registerOverviewContributor(fn) {
  contributors.push(fn);
}

export async function overview(ctx) {
  const members = await ctx.repo.table('workspace_members').count({ n: '*' }).first();
  const onboarding =
    typeof ctx.workspace.onboarding === 'string'
      ? JSON.parse(ctx.workspace.onboarding)
      : (ctx.workspace.onboarding ?? {});
  const done = new Set(onboarding.completed ?? []);
  const checklist = [
    {
      key: 'business',
      label: 'Tell us about your business',
      done: Boolean(ctx.workspace.industry),
      href: 'settings/workspace',
    },
    {
      key: 'website',
      label: 'Add your website so your AI can learn it',
      done: Boolean(ctx.workspace.website_url) || done.has('website'),
      href: 'settings/workspace',
    },
    {
      key: 'team',
      label: 'Invite your team',
      done: Number(members.n) > 1 || done.has('team'),
      href: 'settings/team',
    },
    {
      key: 'bot',
      label: 'Train your AI assistant',
      done: done.has('bot'),
      href: 'bots',
    },
    {
      key: 'install',
      label: 'Put the chat widget on your website',
      done: done.has('install'),
      href: 'channels',
      comingInPhase: 3,
    },
    {
      key: 'whatsapp',
      label: 'Connect WhatsApp',
      done: done.has('whatsapp'),
      href: 'channels',
      comingInPhase: 5,
    },
  ];
  const result = {
    setup: { step: onboarding.step ?? 'business', finished: done.has('wizard') },
    checklist,
    metrics: {
      revenue: { value: 0, currency: ctx.workspace.currency },
      conversations: 0,
      leads: 0,
      bookings: 0,
      aiResolutionRate: null,
    },
    team: { members: Number(members.n) },
  };
  for (const fn of contributors) await fn(ctx, result);
  return result;
}

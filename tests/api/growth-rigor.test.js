/**
 * D-183: Growth Agent hardening. Discovery looks past businesses it already has, sends can't race,
 * refused sends are retried with the same email, decision-maker addresses pass the same safety checks,
 * replies are read for what they mean (no, later, someone else, unsubscribe), scanners aren't clicks,
 * broken AI emails never go out, and outreach carries one-click unsubscribe headers.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, db, drainJobs } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { emit } from '../../src/lib/events.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import {
  fairMerge,
  findBusinesses,
  knownListing,
  setProspectSource,
} from '../../src/adapters/prospects/index.js';
import { setWebDriver } from '../../src/adapters/web/index.js';
import { setMailDriverFactory } from '../../src/adapters/mail/index.js';
import { mockMailDriver } from '../../src/adapters/mail/providers.js';
import { aiEmailProblem } from '../../src/modules/growth/compose.js';
import { classifyReplyRules, laterDays, theirWords } from '../../src/modules/growth/replies.js';
import {
  discover,
  getAgent,
  planAllowance,
  runAgent,
  scannerClick,
  stats,
  updateSettings,
  problemText,
} from '../../src/modules/growth/service.js';

const js = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const FOOTER =
  "—\nZatai\nYou're getting this because your business contact details are published online. Not interested? Unsubscribe in one click: https://x.example/g/abc/unsubscribe";

describe('reading replies', () => {
  it('keeps only their own words', () => {
    expect(theirWords(`Yes please, send prices.\n\n${FOOTER}`)).toBe('Yes please, send prices.');
    expect(
      theirWords(
        'Sounds good\n________________________________\nFrom: Hello <hello@x.example>\nNot interested? Unsubscribe',
      ),
    ).toBe('Sounds good');
  });

  it('understands no, later, someone else and stop', () => {
    const c = (t) => classifyReplyRules(t, 'ada@clinic.example');
    expect(c('Please unsubscribe me').intent).toBe('unsubscribe');
    expect(c("Thanks, but we're all sorted.").intent).toBe('not_interested');
    expect(c('We already have a provider for this.').intent).toBe('not_interested');
    expect(c('Not interested right now, maybe next year')).toMatchObject({
      intent: 'later',
      days: 180,
    });
    expect(c('Busy at the moment, check back in 2 weeks')).toMatchObject({
      intent: 'later',
      days: 14,
    });
    expect(c('Please contact our admin, jane@clinic.example, she handles this')).toMatchObject({
      intent: 'referral',
      email: 'jane@clinic.example',
    });
    expect(c('How much is it for two branches?').intent).toBe('interested');
    expect(laterDays('after Christmas')).toBe(30);
  });

  it('tells scanners from people', () => {
    expect(scannerClick('Mozilla/5.0 (compatible; Barracuda Sentinel)', null)).toBe(true);
    expect(scannerClick('Mozilla/5.0 Chrome/120', new Date(Date.now() - 5000))).toBe(true);
    expect(scannerClick('Mozilla/5.0 Chrome/120', new Date(Date.now() - 600_000))).toBe(false);
  });

  it('rejects AI emails with gaps, made-up links or addresses', () => {
    expect(aiEmailProblem({ subject: 'Hi', body: 'Hi [First Name], see {{link}}' })).toBe(
      'placeholder',
    );
    expect(aiEmailProblem({ subject: 'Hi', body: 'Visit www.example.com or {{link}}' })).toBe(
      'link',
    );
    expect(aiEmailProblem({ subject: 'Hi', body: 'Write to sales@us.example. {{link}}' })).toBe(
      'address',
    );
    expect(aiEmailProblem({ subject: 'Hi', body: 'Hi Ada, a short note. {{link}}' })).toBeNull();
  });
});

describe('discovery sources', () => {
  it('skip what the agent already has and share the batch between kinds', async () => {
    const known = new Set(['node/1', 'two.example']);
    expect(knownListing({ sourceRef: 'node/1' }, known)).toBe(true);
    expect(knownListing({ website: 'https://www.two.example/about' }, known)).toBe(true);
    expect(knownListing({ sourceRef: 'node/3', website: 'https://three.example' }, known)).toBe(
      false,
    );
    expect(
      fairMerge(
        [
          [1, 2, 3, 4],
          ['a', 'b'],
        ],
        4,
      ),
    ).toEqual([1, 2, 'a', 'b']);
    setProspectSource(async () => ({
      listings: [{ sourceRef: 'node/1' }, { sourceRef: 'node/2' }, { sourceRef: 'node/3' }],
    }));
    const r = await findBusinesses({ categories: [], place: 'X', limit: 5, exclude: known });
    expect(r.listings.map((l) => l.sourceRef)).toEqual(['node/2', 'node/3']);
    setProspectSource(null);
  });
});

describe('growth agent, rigour', () => {
  let owner;
  let domainId;
  const sent = [];
  const W = () => db('growth_agents').where({ workspace_id: owner.ws.id }).first();
  const addProspect = async (name, extra = {}) => {
    const agent = await W();
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const [id] = await db('growth_prospects').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      agent_id: agent.id,
      name,
      category: 'clinic',
      website: `https://${slug}.example`,
      domain: `${slug}.example`,
      email: `hello@${slug}.example`,
      source: 'osm',
      status: 'qualified',
      next_send_at: new Date(Date.now() - 1000),
      token: crypto.randomBytes(18).toString('base64url'),
      ...extra,
    });
    return db('growth_prospects').where({ id }).first();
  };

  beforeAll(async () => {
    setWebDriver({
      fetch: async (url) => ({
        status: 200,
        headers: {},
        url,
        body: Buffer.from('<html></html>'),
        text: () => '<html></html>',
      }),
    });
    setMailDriverFactory(() => ({
      ...mockMailDriver(),
      async send(msg) {
        sent.push(msg);
        return mockMailDriver().send(msg);
      },
    }));
    owner = await makeUser({ name: 'Rigour Owner', plan: 'growth' });
    [domainId] = await db('email_domains').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      domain: 'rigour-owner.example.org',
      status: 'active',
      setup_step: 5,
      sending_provider: 'mock',
      inbound_provider: 'mock',
      inbound_secret: crypto.randomBytes(24).toString('hex'),
      sending_verified_at: new Date(Date.now() - 60 * 86_400_000),
      warmup_started_at: new Date(Date.now() - 60 * 86_400_000),
    });
    const addressId = newPublicId();
    await db('email_addresses').insert({
      public_id: addressId,
      workspace_id: owner.ws.id,
      domain_id: domainId,
      local_part: 'hello',
      display_name: 'Rigour Owner',
      kind: 'shared',
    });
    await updateSettings(owner.ws, {
      offer: 'We answer every customer enquiry for clinics, day and night.',
      link: 'https://rigour.example/start',
      categories: ['clinic'],
      places: ['Ikeja', 'Yaba'],
      approval: false,
      sendHours: 'any',
      quality: 'all',
      addressId,
    });
    await db('growth_agents').where({ workspace_id: owner.ws.id }).update({ status: 'running' });
  });

  afterAll(async () => {
    // Leave no queued work behind for later test files.
    await db('jobs')
      .where({ workspace_id: owner.ws.id })
      .whereIn('status', ['pending', 'running'])
      .delete();
    setProspectSource(null);
    setWebDriver();
    setMailDriverFactory();
    await setSetting('growth', SETTING_DEFAULTS.growth);
  });

  it('keeps finding new businesses and says when an area is searched to the end', async () => {
    // Like a real map search: the same order every time, so only `exclude` gets past the first page.
    const all = Array.from({ length: 12 }, (_, i) => ({
      name: `Clinic ${i + 1}`,
      category: 'clinic',
      website: `https://clinic${i + 1}.example`,
      email: `hello@clinic${i + 1}.example`,
      source: 'osm',
      sourceRef: `node/c${i + 1}`,
    }));
    const seen = [];
    setProspectSource(async ({ limit, exclude, place }) => {
      seen.push(exclude?.size ?? 0);
      return {
        listings:
          place === 'Ikeja' ? all.filter((l) => !exclude?.has(l.sourceRef)).slice(0, limit) : [],
        country: 'NG',
      };
    });
    await setSetting('growth', { ...SETTING_DEFAULTS.growth, discoveryBatch: 6 });
    // The owner turned off "add nearby places" (D-220): the agent stops and says so.
    await updateSettings(owner.ws, { autoPlaces: false });
    const agent = await W();
    const first = await discover(agent.id);
    const second = await discover(agent.id);
    expect(first.found).toBeGreaterThan(0);
    expect(second.found).toBeGreaterThan(0);
    const names = await db('growth_prospects')
      .where({ agent_id: agent.id })
      .where('name', 'like', 'Clinic %')
      .pluck('name');
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(first.found + second.found);
    expect(seen.at(-1)).toBeGreaterThan(0);
    // Run until Ikeja runs dry; Yaba never had any.
    for (let i = 0; i < 4; i += 1) await discover(agent.id);
    const s = (await getAgent(owner.ws)).settings;
    expect(js(s).searchNotice).toMatch(/already on your list/);
    // New places clear the notice.
    await updateSettings(owner.ws, { places: ['Ikeja', 'Yaba', 'Surulere'] });
    expect(js((await W()).settings).searchNotice).toBeNull();
    await db('growth_prospects')
      .where({ agent_id: agent.id })
      .where('name', 'like', 'Clinic %')
      .delete();
    await db('jobs').where({ name: 'growth.qualify' }).delete();
    await setSetting('growth', SETTING_DEFAULTS.growth);
  });

  it('adds nearby places by itself when its own have nothing new (D-220)', async () => {
    await updateSettings(owner.ws, { autoPlaces: true, places: ['Ikeja, Lagos'] });
    setProspectSource(async () => ({ listings: [], country: 'NG' }));
    const r = await discover((await W()).id);
    expect(r.added.length).toBeGreaterThan(0);
    expect(r.added.length).toBeLessThanOrEqual(3);
    const row = await W();
    const s = js(row.settings);
    expect(s.places).toEqual(['Ikeja, Lagos', ...r.added]);
    expect(s.autoAdded).toEqual(r.added);
    expect(r.added.every((p) => !/^Ikeja,/.test(p))).toBe(true);
    // Lagos areas first.
    expect(r.added[0]).toMatch(/Lagos/);
    expect(s.searchNotice).toMatch(/added nearby places/);
    expect((new Date(row.next_discovery_at) - Date.now()) / 60_000).toBeLessThan(16);

    // A whole country: towns inside it are added even when listings came back.
    await updateSettings(owner.ws, { places: ['Nigeria'] });
    setProspectSource(async () => ({ listings: [], country: 'NG', broad: true }));
    const big = await discover((await W()).id);
    expect(big.added.length).toBeGreaterThan(0);
    expect(js((await W()).settings).searchNotice).toMatch(/Nigeria is a big area/);

    // Switched off: nothing is added.
    await updateSettings(owner.ws, { autoPlaces: false, places: ['Ikeja, Lagos'] });
    expect((await discover((await W()).id)).added).toEqual([]);
    await updateSettings(owner.ws, { places: ['Ikeja', 'Yaba'] });
  });

  it('says one sentence per reason when places can’t be searched', () => {
    const busy = 'the free map service is busy (503)';
    expect(
      problemText([
        { place: 'Lagos', why: busy },
        { place: 'Abuja', why: busy },
        'We couldn’t find “Atlantis” on the map.',
      ]),
    ).toBe(
      `Couldn’t search Lagos; Abuja right now (${busy}). We couldn’t find “Atlantis” on the map.`,
    );
  });

  it('counts only prospects worth writing to against the plan', async () => {
    const before = (await planAllowance(owner.ws)).prospectsUsed;
    await addProspect('Skipped Clinic', { status: 'skipped', skip_reason: 'Low fit' });
    await addProspect('Counted Clinic', { status: 'qualified', next_send_at: null });
    expect((await planAllowance(owner.ws)).prospectsUsed).toBe(before + 1);
  });

  it('never emails the same business twice when runs overlap', async () => {
    const p = await addProspect('Overlap Dental');
    const agent = await W();
    sent.length = 0;
    await Promise.all([runAgent(agent, { batch: 5 }), runAgent(agent, { batch: 5 })]);
    await drainJobs();
    const msgs = await db('growth_messages').where({ prospect_id: p.id });
    expect(msgs).toHaveLength(1);
    expect(sent.filter((m) => m.to.some((t) => t.address === p.email))).toHaveLength(1);
    // One-click unsubscribe headers (RFC 8058).
    const mail = sent.find((m) => m.to.some((t) => t.address === p.email));
    expect(mail.headers['List-Unsubscribe']).toMatch(new RegExp(`/g/${p.token}/unsubscribe>$`));
    expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it('keeps a refused email and sends that same email later', async () => {
    const p = await addProspect('Paused Clinic');
    await db('email_domains').where({ id: domainId }).update({ sending_paused_at: new Date() });
    const out = await runAgent(await W(), { batch: 5 });
    expect(out.error).toBeTruthy();
    const msg = await db('growth_messages').where({ prospect_id: p.id }).first();
    expect(msg).toMatchObject({ status: 'approved' });
    expect(msg.error).toBeTruthy();
    const later = await db('growth_prospects').where({ id: p.id }).first();
    expect(new Date(later.next_send_at).getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
    // Sending works again: the same email goes out, nothing new is written.
    await db('email_domains').where({ id: domainId }).update({ sending_paused_at: null });
    await db('growth_agents')
      .where({ workspace_id: owner.ws.id })
      .update({ status: 'running', pause_reason: null });
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ next_send_at: new Date(Date.now() - 1000) });
    await runAgent(await W(), { batch: 5 });
    const msgs = await db('growth_messages').where({ prospect_id: p.id });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ id: msg.id, status: 'sent' });
  });

  const reply = async (p, text) => {
    const [threadId] = await db('email_threads').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      domain_id: domainId,
      folder: 'inbox',
      subject: 'An idea',
      counterpart: p.email,
      last_message_at: new Date(),
    });
    await db('growth_prospects')
      .where({ id: p.id })
      .update({ thread_id: threadId, status: 'contacting', step: 1 });
    const [emailId] = await db('email_messages').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      thread_id: threadId,
      direction: 'in',
      status: 'received',
      from_addr: p.email,
      to: JSON.stringify([{ address: 'hello@rigour-owner.example.org' }]),
      cc: '[]',
      bcc: '[]',
      subject: 'Re: An idea',
      text,
      html: '',
    });
    await emit('email.received', { workspaceId: owner.ws.id, threadId, emailId });
    return db('growth_prospects').where({ id: p.id }).first();
  };

  it('a reply quoting our footer is not an unsubscribe', async () => {
    const p = await addProspect('Keen Clinic', { next_send_at: null });
    const after = await reply(p, `Yes, how much for two branches?\n\n${FOOTER}`);
    expect(after.status).toBe('replied');
    const blocked = await db('email_suppressions').where({
      workspace_id: owner.ws.id,
      address: p.email,
    });
    expect(blocked).toHaveLength(0);
  });

  it('a no stops the follow-ups and counts as lost, not positive', async () => {
    const before = await stats(owner.ws);
    const p = await addProspect('No Thanks Clinic', { next_send_at: null });
    const after = await reply(p, "Thanks, but we're all sorted for now.");
    expect(after).toMatchObject({
      status: 'replied',
      deal_stage: 'lost',
      nurture_next_at: null,
      skip_reason: 'Said they are not interested',
    });
    const s = await stats(owner.ws);
    expect(s.outcomes.declined).toBe(before.outcomes.declined + 1);
    expect(s.outcomes.positive).toBe(before.outcomes.positive);
  });

  it('"later" waits until then, without a sales reply', async () => {
    const p = await addProspect('Later Clinic', { next_send_at: null });
    const after = await reply(p, 'Busy at the moment. Please check back next month.');
    const wait = new Date(after.nurture_next_at).getTime() - Date.now();
    expect(wait).toBeGreaterThan(28 * 86_400_000);
    expect(wait).toBeLessThan(31 * 86_400_000);
    expect(after.skip_reason).toMatch(/hear back later/);
    expect(
      await db('jobs')
        .where({ name: 'growth.reply' })
        .whereRaw('payload like ?', [`%"prospectId":${p.id},%`]),
    ).toHaveLength(0);
  });

  it('a pointer to a colleague becomes a new prospect who is told who suggested it', async () => {
    const p = await addProspect('Referral Clinic', { next_send_at: null, contact_name: 'Ada Obi' });
    await reply(
      p,
      'I am not the right person. Please contact our admin manager, tunde@referralclinic.example',
    );
    const ref = await db('growth_prospects')
      .where({ workspace_id: owner.ws.id, email: 'tunde@referralclinic.example' })
      .first();
    expect(ref).toMatchObject({ source: 'referral', name: 'Referral Clinic' });
    await db('jobs')
      .where({ status: 'pending' })
      .update({ run_at: new Date(Date.now() - 1000) });
    await drainJobs();
    const q = await db('growth_prospects').where({ id: ref.id }).first();
    expect(q).toMatchObject({ status: 'qualified', fit_reason: 'Suggested by Ada Obi' });
    sent.length = 0;
    await runAgent(await W(), { batch: 20 });
    await drainJobs();
    const mail = sent.find((m) => m.to.some((t) => t.address === 'tunde@referralclinic.example'));
    expect(mail.text).toMatch(/Ada Obi at Referral Clinic suggested I get in touch/);
  });

  it('a decision-maker address that unsubscribed is never swapped in', async () => {
    await db('email_suppressions').insert({
      workspace_id: owner.ws.id,
      address: 'md@guardclinic.example',
      reason: 'manual',
    });
    const p = await addProspect('Guard Clinic', {
      status: 'found',
      next_send_at: null,
      signals: JSON.stringify({
        enriched: true,
        people: [{ name: 'Bola Ade', title: 'Medical Director', email: 'md@guardclinic.example' }],
      }),
    });
    const { qualify } = await import('../../src/modules/growth/service.js');
    await qualify(p.id);
    const after = await db('growth_prospects').where({ id: p.id }).first();
    expect(after.email).toBe('hello@guardclinic.example');
  });
});

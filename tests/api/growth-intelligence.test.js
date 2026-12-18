/** Growth Agent intelligence (D-165): ICP, buying signals, decision-makers, contact checks, scoring, plan. */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { setProspectSource, setIntentSource } from '../../src/adapters/prospects/index.js';
import { setWebDriver } from '../../src/adapters/web/index.js';
import { heuristicIcp } from '../../src/modules/growth/icp.js';
import { heuristicPlan } from '../../src/modules/growth/plan.js';
import { bestContact, peopleOnPage } from '../../src/modules/growth/people.js';
import { detectSignals, intentFromResult } from '../../src/modules/growth/signals.js';
import { checkEmail, setMxLookup } from '../../src/modules/growth/verify.js';
import { leadScore } from '../../src/modules/growth/scoring.js';
import { runAgent } from '../../src/modules/growth/service.js';

const OFFER =
  'School management software: student records, results, online admission and a parent portal.';
const icp = heuristicIcp({ offer: OFFER, categories: ['school'] });

const HOME = `<html><head><title>Bright Future College</title></head><body>
<nav><a href="/about-us">About</a><a href="/careers">Careers</a><a href="/contact">Contact</a></nav>
<p>Admissions are open. Visit our office to collect a form.</p>
<footer>© 2018 Bright Future College. <a href="mailto:info@brightfuture.example">Email us</a></footer>
</body></html>`;
const ABOUT = `<html><body><h2>Our leadership</h2>
<div class="card"><h3>Mrs Ada Obi</h3><p>Proprietress</p></div>
<div class="card"><h3>Tunde Bello</h3><p>Head of ICT</p></div>
<p>Write to the proprietress: <a href="mailto:ada.obi@brightfuture.example">ada.obi@brightfuture.example</a></p>
</body></html>`;
const CAREERS = `<html><body><h1>Vacancies</h1><p>We are hiring an ICT teacher and a school administrator to support our growing student population. Apply now.</p></body></html>`;

describe('growth intelligence (D-165)', () => {
  it('builds an ideal customer profile from what the business sells', () => {
    expect(icp.themes).toContain('school_system');
    expect(icp.industries).toContain('school');
    expect(icp.roles).toEqual(expect.arrayContaining(['proprietor', 'ICT manager']));
    expect(icp.signals).toEqual(expect.arrayContaining(['no_portal', 'hiring', 'tender']));
    const ai = heuristicIcp({
      offer: 'AI receptionist that answers calls and WhatsApp for clinics',
    });
    expect(ai.themes).toContain('ai_support');
    expect(ai.signals).toContain('no_chat');
  });

  it('reads a plain-English search request into settings', () => {
    const plan = heuristicPlan(
      'Find private secondary schools in Accra, Ghana, that may need school management software. Prioritize schools without modern student portals and identify their proprietors, administrators, or ICT managers.',
    );
    expect(plan.categories).toContain('school');
    expect(plan.places).toEqual(['Accra, Ghana']);
    expect(plan.roles).toEqual(
      expect.arrayContaining(['proprietor', 'administrator', 'ICT manager']),
    );
    expect(plan.service.toLowerCase()).toContain('school management software');
    expect(plan.quality).toBe('warm');
    expect(plan.themes).toContain('school_system');
  });

  it('finds decision-makers the business publishes, with their published email only', () => {
    const people = peopleOnPage(ABOUT);
    expect(people.map((p) => p.name)).toEqual(['Ada Obi', 'Tunde Bello']);
    const best = bestContact(people, {
      roles: ['proprietor', 'ICT manager'],
      emails: ['info@brightfuture.example', 'ada.obi@brightfuture.example'],
    });
    expect(best).toMatchObject({ name: 'Ada Obi', email: 'ada.obi@brightfuture.example' });
    // No matching published address: no email is guessed.
    const tunde = bestContact([people[1]], {
      roles: ['ICT'],
      emails: ['info@brightfuture.example'],
    });
    expect(tunde).toMatchObject({ name: 'Tunde Bello', email: null });
    const ld = peopleOnPage(
      '<script type="application/ld+json">{"@type":"Organization","founder":{"@type":"Person","name":"Chidi Okafor","jobTitle":"Founder & CEO","email":"mailto:chidi@acme.example"}}</script>',
    );
    expect(ld[0]).toMatchObject({ name: 'Chidi Okafor', email: 'chidi@acme.example' });
    expect(peopleOnPage('<p>Our Team</p><p>Managing Director</p>')).toEqual([]);
  });

  it('separates confirmed demand, strong signals and potential opportunities', () => {
    const site = {
      reachable: true,
      text: 'Admissions are open. Visit our office to collect a form. © 2018',
      careersText: 'We are hiring an ICT teacher. Apply now.',
      facts: { copyrightYear: 2018, viewport: true, hasForm: false, https: true, appLinks: false },
      signals: { hasChat: false, hasBooking: false, description: null },
      socials: {},
    };
    const prospect = { website: 'https://bf.example', category: 'school', signals: {} };
    const strong = detectSignals({ site, prospect, icp, now: new Date('2026-12-01') });
    expect(strong.list.map((s) => s.key)).toEqual(
      expect.arrayContaining(['outdated_site', 'no_portal', 'no_online_admission', 'hiring']),
    );
    expect(strong.level).toBe('strong');
    const rfp = detectSignals({
      site: {
        ...site,
        careersText: '',
        text: 'Request for proposals: school management software and student portal.',
      },
      prospect,
      icp,
    });
    expect(rfp.level).toBe('confirmed');
    // A tender about something else isn't demand for us.
    const other = detectSignals({
      site: { ...site, careersText: '', text: 'Invitation to tender for the supply of diesel.' },
      prospect,
      icp,
    });
    expect(other.list.some((s) => s.key === 'tender')).toBe(false);
    const quiet = detectSignals({
      site: {
        ...site,
        text: 'Student portal login. Apply online.',
        careersText: '',
        facts: { ...site.facts, copyrightYear: 2026, hasForm: true },
      },
      prospect,
      icp,
    });
    expect(quiet.level).toBe('none');
    expect(
      intentFromResult(
        {
          title: 'Lekki School | Request for proposals',
          description: 'We invite proposals for school management software.',
          url: 'https://lekki.example/rfp',
        },
        icp,
      ),
    ).toMatchObject({ key: 'tender', url: 'https://lekki.example/rfp' });
  });

  it('checks email addresses without sending anything', async () => {
    setMxLookup(async (d) => ({ exists: d !== 'nowhere.ng', mail: d !== 'nomail.ng' }));
    try {
      expect((await checkEmail('not an email')).status).toBe('invalid');
      expect((await checkEmail('x@mailinator.com')).status).toBe('invalid');
      expect((await checkEmail('info@nowhere.ng')).status).toBe('invalid');
      expect((await checkEmail('info@nomail.ng')).status).toBe('invalid');
      expect(await checkEmail('ada@school.ng', { siteHost: 'school.ng' })).toMatchObject({
        status: 'verified',
        role: false,
      });
      expect(await checkEmail('school@gmail.com', { siteHost: 'school.ng' })).toMatchObject({
        status: 'unverified',
        free: true,
      });
      expect((await checkEmail('info@test.example')).status).toBe('unverified');
    } finally {
      setMxLookup(null);
    }
  });

  it('never calls a lead hot because of a good contact record alone', () => {
    const base = {
      prospect: { category: 'school', website: 'https://x.example', email: 'a@x.example' },
      icp,
      categories: ['school'],
      reachable: true,
    };
    const tidy = leadScore({
      ...base,
      evidence: { list: [], level: 'none' },
      contact: { name: 'Ada', email: 'ada@x.example' },
      emailStatus: 'verified',
    });
    expect(tidy.temperature).toBe('cold');
    const hot = leadScore({
      ...base,
      evidence: {
        list: [
          { key: 'tender', kind: 'intent' },
          { key: 'no_portal', kind: 'need' },
        ],
        level: 'confirmed',
      },
      contact: { name: 'Ada', email: 'ada@x.example' },
      emailStatus: 'verified',
    });
    expect(hot.temperature).toBe('hot');
    expect(hot.score).toBeGreaterThanOrEqual(70);
    expect(Object.keys(hot.breakdown)).toEqual([
      'relevance',
      'need',
      'intent',
      'access',
      'fit',
      'contact',
    ]);
    const weak = leadScore({
      ...base,
      prospect: { category: 'restaurant', website: null, email: null, phone: '0803' },
      evidence: { list: [], level: 'none' },
      contact: null,
      emailStatus: null,
    });
    expect(weak.temperature).toBe('unqualified');
  });

  describe('end to end', () => {
    let owner;
    let a;
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    const runJobs = async () => {
      await db('jobs')
        .where({ status: 'pending' })
        .update({ run_at: new Date(Date.now() - 1000) });
      await drainJobs();
    };

    beforeAll(async () => {
      setProspectSource(async () => ({
        country: 'NG',
        listings: [
          {
            name: 'Bright Future College',
            category: 'school',
            website: 'https://brightfuture.example',
            email: null,
            city: 'Lagos',
            country: 'NG',
            source: 'osm',
            sourceRef: 'node/bf1',
          },
          {
            name: 'Quiet Academy',
            category: 'school',
            website: 'https://quiet.example',
            email: null,
            city: 'Lagos',
            country: 'NG',
            source: 'osm',
            sourceRef: 'node/qa1',
          },
        ],
      }));
      setIntentSource(async () => [
        {
          title: 'Royal Gate School | Request for proposals: school management software',
          url: 'https://royalgate.example/news/rfp',
          description:
            'Royal Gate School invites proposals for school management software and a parent portal.',
        },
      ]);
      setWebDriver({
        fetch: async (url) => {
          let body = '<html></html>';
          if (url.startsWith('https://brightfuture.example')) {
            if (url.endsWith('/about-us')) body = ABOUT;
            else if (url.endsWith('/careers')) body = CAREERS;
            else if (url.endsWith('/robots.txt')) body = 'User-agent: *\nDisallow: /admin';
            else body = HOME;
          } else if (url.startsWith('https://quiet.example') && !url.endsWith('robots.txt'))
            body =
              '<html><meta name="viewport" content="width=device-width"><meta name="description" content="Quiet Academy"><a href="/portal">Student portal login</a> Apply online <form></form><a href="https://facebook.com/quiet">fb</a> © 2026 <a href="mailto:hello@quiet.example">mail</a></html>';
          else if (url.startsWith('https://royalgate.example') && !url.endsWith('robots.txt'))
            body =
              '<html>© 2025 Royal Gate School <a href="mailto:admin@royalgate.example">Email</a></html>';
          return { status: 200, headers: {}, url, body: Buffer.from(body), text: () => body };
        },
      });
      owner = await makeUser({ name: 'Edu Soft', plan: 'growth' });
      a = await loginAs(owner);
      const [domainId] = await db('email_domains').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        domain: 'edusoft-test.example.org',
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
        local_part: 'sales',
        display_name: 'Edu Soft',
        kind: 'shared',
      });
      const put = await a.put(W('/growth')).send({
        offer: OFFER,
        link: 'https://edusoft.example/demo',
        categories: ['school'],
        places: ['Lagos, Nigeria'],
        senderName: 'Kemi from Edu Soft',
        roles: ['proprietor', 'ICT manager'],
        addressId,
        approval: true,
      });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      expect(put.body.agent.icp.themes).toContain('school_system');
    });

    afterAll(async () => {
      setProspectSource(null);
      setIntentSource(null);
      setWebDriver();
      await setSetting('growth', SETTING_DEFAULTS.growth);
    });

    it('finds, researches, scores and explains each prospect', async () => {
      expect((await a.post(W('/growth/resume'))).body.agent.status).toBe('running');
      await runJobs();
      const rows = await db('growth_prospects').where({ workspace_id: owner.ws.id });
      const by = Object.fromEntries(rows.map((r) => [r.name, r]));

      const bf = by['Bright Future College'];
      expect(bf.status).toBe('qualified');
      // The proprietress's own published address gets the email.
      expect(bf).toMatchObject({
        contact_name: 'Ada Obi',
        contact_title: 'Proprietress',
        email: 'ada.obi@brightfuture.example',
        email_status: 'unverified',
      });
      const ev = typeof bf.evidence === 'string' ? JSON.parse(bf.evidence) : bf.evidence;
      expect(ev.map((s) => s.key)).toEqual(
        expect.arrayContaining(['outdated_site', 'no_portal', 'hiring']),
      );
      expect(bf.evidence_level).toBe('strong');
      expect(['warm', 'hot']).toContain(bf.temperature);
      expect(bf.need).toMatch(/Likely need/);

      // A school that already has a portal and online admission: relevant, but no signal → cold.
      expect(by['Quiet Academy']).toMatchObject({ temperature: 'cold', evidence_level: 'none' });

      // Found by the intent search: the published request is the evidence (confirmed demand).
      const rg = by['Royal Gate School'];
      expect(rg).toMatchObject({ source: 'web', evidence_level: 'confirmed', temperature: 'hot' });
      expect(rg.source_url).toBe('https://royalgate.example/news/rfp');

      const hot = await a.get(W('/growth/prospects?temperature=hot'));
      const hotNames = hot.body.prospects.map((p) => p.name);
      expect(hotNames).toContain('Royal Gate School');
      expect(hotNames).not.toContain('Quiet Academy');
      const list = await a.get(W('/growth/prospects?q=Ada'));
      const one = list.body.prospects[0];
      expect(one).toMatchObject({
        name: 'Bright Future College',
        decisionMaker: { name: 'Ada Obi', title: 'Proprietress' },
        stage: 'outreach_ready',
      });
      expect(one.scoreBreakdown).toHaveProperty('need');
    });

    it('writes to the decision-maker about what was actually seen', async () => {
      await runAgent(await db('growth_agents').where({ workspace_id: owner.ws.id }).first(), {
        ignoreHours: true,
      });
      const msgs = (await a.get(W('/growth/messages'))).body.messages;
      const bf = msgs.find((m) => m.prospect.name === 'Bright Future College');
      expect(bf.body).toMatch(/^Hi Ada,/);
      expect(bf.body).toMatch(/2018|portal|hiring/i);
      const rg = msgs.find((m) => m.prospect.name === 'Royal Gate School');
      expect(rg.body).toMatch(/I saw that you published a request/);
    });

    it('tracks the deal after a response and reports acquisition numbers', async () => {
      const p = (await a.get(W('/growth/prospects?q=Royal'))).body.prospects[0];
      const meet = await a.patch(W(`/growth/prospects/${p.id}`)).send({ action: 'meeting' });
      expect(meet.body.prospect).toMatchObject({ dealStage: 'meeting', stage: 'meeting' });
      const lost = await a.patch(W(`/growth/prospects/${p.id}`)).send({ action: 'lost' });
      expect(lost.body.prospect.stage).toBe('lost');
      const s = (await a.get(W('/growth'))).body.stats;
      expect(s.leads).toMatchObject({ cold: 1, decisionMakers: 1 });
      expect(s.leads.warm + s.leads.hot).toBe(2);
      expect(s.outcomes).toMatchObject({ lost: 1 });
      expect(s.outcomes).toHaveProperty('conversionRate');
    });

    it('turns a sentence into settings and rebuilds the profile on request', async () => {
      const plan = await a.post(W('/growth/plan')).send({
        text: 'Find hotels and clinics in Abuja that need an AI receptionist. Only hot leads, 200 prospects.',
      });
      expect(plan.status).toBe(200);
      expect(plan.body.plan).toMatchObject({
        categories: expect.arrayContaining(['hotel', 'clinic']),
        places: ['Abuja'],
        quality: 'hot',
        prospectTarget: 200,
      });
      // Nothing saved by planning.
      expect((await a.get(W('/growth'))).body.agent.settings.places).toEqual(['Lagos, Nigeria']);
      const icpRes = await a.post(W('/growth/icp'));
      expect(icpRes.body.icp.themes).toContain('school_system');
    });
  });
});

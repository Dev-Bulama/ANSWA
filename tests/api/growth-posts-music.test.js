/**
 * Growth Agent buyer posts (D-171), emails kept to what the business sells (D-171) and artist song
 * previews (D-172).
 */
import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs, getApp } from '../helpers/index.js';
import { newPublicId } from '../../src/lib/ids.js';
import { setSetting } from '../../src/modules/platform/settings.service.js';
import { SETTING_DEFAULTS } from '../../src/config/defaults.js';
import { setProspectSource, setPostSource } from '../../src/adapters/prospects/index.js';
import { platformOf, postQueries, ruleCheck, termForms } from '../../src/modules/growth/posts.js';
import { artistTemplate, groundedIn, writeEmail } from '../../src/modules/growth/compose.js';
import { isArtist, isArtistText } from '../../src/modules/growth/music.js';
import { heuristicIcp } from '../../src/modules/growth/icp.js';
import { looksLikePerson, partyOf, wanted } from '../../src/modules/growth/party.js';
import { discover } from '../../src/modules/growth/service.js';

const runJobs = async () => {
  await db('jobs')
    .where({ status: 'pending' })
    .update({ run_at: new Date(Date.now() - 1000) });
  await drainJobs();
};

// A tiny MP3 (ID3 header + MPEG frames) that file-type recognises.
const frame = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(413)]);
const MP3 = Buffer.concat([
  Buffer.from('ID3'),
  Buffer.from([4, 0, 0, 0, 0, 0, 0]),
  ...Array.from({ length: 12 }, () => frame),
]);

describe('buyer posts and strict emails (D-171)', () => {
  it('knows where a post was published and builds searches from what the business sells', () => {
    expect(platformOf('https://web.facebook.com/groups/x/posts/1')).toBe('facebook');
    expect(platformOf('https://twitter.com/a/status/1')).toBe('x');
    expect(platformOf('https://www.nairaland.com/123/need-caterer')).toBe('nairaland');
    expect(platformOf('https://jiji.ng/wanted')).toBe('web');
    const qs = postQueries({
      icp: { keywords: ['caterer'], services: ['Small chops'] },
      places: ['Lagos, Nigeria'],
      platforms: ['facebook', 'web'],
      max: 4,
    });
    expect(qs).toHaveLength(4);
    // Consecutive searches go to different sites, best-indexed first (open web before Facebook).
    expect(qs[0].query).toBe('"looking for" caterer Lagos');
    expect(qs[1].query).toBe('"looking for" caterer Lagos site:facebook.com');
    expect(qs[2].query).toBe('"looking for" Small chops Lagos');
    const later = postQueries({
      icp: { keywords: ['caterer'] },
      places: ['Lagos'],
      platforms: ['facebook', 'reddit', 'web'],
      offset: 3,
      max: 6,
    });
    expect(later.map((q) => q.platform)).toEqual([
      'reddit',
      'web',
      'facebook',
      'reddit',
      'web',
      'facebook',
    ]);
    expect(later[0].query).toBe('"need a" caterer Lagos site:reddit.com');
    // Every combination is reached as the offset moves on.
    const all = new Set(
      postQueries({
        icp: { keywords: ['caterer'] },
        places: ['Lagos'],
        platforms: ['web'],
        max: 99,
      }).map((q) => q.query),
    );
    expect(all.size).toBe(6);
  });

  it('matches how buyers word a longer phrase (D-191)', () => {
    expect(termForms('home tutor lessons')).toEqual(
      expect.arrayContaining(['home tutor lessons', 'home tutor lesson', 'home tutor']),
    );
    expect(
      ruleCheck({ title: 'Who can recommend a home tutor for my son in Yaba?', description: '' }, [
        'home tutor lessons',
      ])?.match,
    ).toBe('home tutor lessons');
  });

  it('keeps people asking to buy and drops adverts', () => {
    const terms = ['caterer', 'catering'];
    expect(
      ruleCheck(
        { title: 'Please who can recommend a caterer for 200 guests next week?', description: '' },
        terms,
      ),
    ).toMatchObject({ buyer: true, urgency: 'high' });
    expect(
      ruleCheck({ title: 'We offer catering for all occasions. Call us', description: '' }, terms),
    ).toBeNull();
    expect(
      ruleCheck({ title: 'Looking for a plumber in Ikeja', description: '' }, terms),
    ).toBeNull();
  });

  it('only accepts AI emails that talk about what the business sells', () => {
    const settings = {
      offer: 'Event catering: small chops, jollof rice and cocktails for parties',
    };
    expect(groundedIn('Our small chops and jollof rice would delight your guests.', settings)).toBe(
      true,
    );
    expect(groundedIn('We build chatbots that answer your customers at night.', settings)).toBe(
      false,
    );
    expect(
      groundedIn('Would the Party Platter suit your launch?', settings, {
        productNames: ['Party Platter (₦45,000)'],
      }),
    ).toBe(true);
    expect(groundedIn('Anything at all', {})).toBe(true);
  });

  describe('a caterer’s agent', () => {
    let owner;
    let a;
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

    beforeAll(async () => {
      setProspectSource(async () => ({ country: 'NG', listings: [] }));
      setPostSource(async ({ query }) =>
        query.includes('site:facebook.com')
          ? [
              {
                title: 'Please who can recommend a caterer for my sister’s wedding in Lekki?',
                url: 'https://www.facebook.com/groups/lagosweddings/posts/111',
                description:
                  'We need a caterer for 200 guests on the 14th of next month. Email me at bride.lekki@example.com',
                age: '2 days ago',
              },
              {
                title: 'We offer catering services for all occasions',
                url: 'https://www.facebook.com/tastybites/posts/222',
                description: 'Book us for your weddings. Call 0800 000 0000.',
                age: '1 day ago',
              },
              {
                title: 'Who can recommend a caterer for our office party?',
                url: 'https://www.facebook.com/groups/old/posts/333',
                description: 'Need a caterer urgently',
                age: '8 months ago',
              },
            ]
          : [],
      );
      owner = await makeUser({ name: 'Tasty Bites', plan: 'growth' });
      a = await loginAs(owner);
      const [domainId] = await db('email_domains').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        domain: 'tastybites-test.example.org',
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
        display_name: 'Tasty Bites',
        kind: 'shared',
      });
      const put = await a.put(W('/growth')).send({
        offer: 'Event catering in Lagos: caterer for weddings, parties and office events',
        categories: ['events'],
        places: ['Lagos, Nigeria'],
        platforms: ['facebook'],
        link: 'https://tastybites.example/order',
        senderName: 'Bisi',
        addressId,
      });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      expect(put.body.artist).toBe(false);
      expect(put.body.platforms.map((p) => p.key)).toContain('nairaland');
    });

    afterAll(async () => {
      setProspectSource(null);
      setPostSource(null);
      await setSetting('growth', SETTING_DEFAULTS.growth);
    });

    it('finds the person asking, skips adverts and old posts, and drafts a reply', async () => {
      const resumed = await a.post(W('/growth/resume'));
      expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
      expect(resumed.body.agent.status).toBe('running');
      await runJobs();
      const list = await a.get(W('/growth/posts'));
      expect(list.status).toBe(200);
      expect(list.body.posts).toHaveLength(1);
      const post = list.body.posts[0];
      expect(post).toMatchObject({
        platform: 'facebook',
        email: 'bride.lekki@example.com',
        status: 'new',
      });
      expect(post.score).toBeGreaterThanOrEqual(60);
      // The published email becomes a prospect with confirmed demand.
      const p = await db('growth_prospects')
        .where({ workspace_id: owner.ws.id, email: 'bride.lekki@example.com' })
        .first();
      expect(p).toMatchObject({
        source: 'social',
        evidence_level: 'confirmed',
        party: 'individual',
      });
      // The Individuals filter finds the person asking (D-176).
      const people = await a.get(W('/growth/prospects?party=individual'));
      expect(people.status, JSON.stringify(people.body)).toBe(200);
      expect(people.body.prospects.map((x) => x.email)).toContain('bride.lekki@example.com');
      expect(people.body.prospects.every((x) => x.party === 'individual')).toBe(true);
      expect(people.body.parties.individual).toBeGreaterThanOrEqual(1);

      const reply = await a.post(W(`/growth/posts/${post.id}/reply`));
      expect(reply.status).toBe(200);
      expect(reply.body.replyDraft).toMatch(/Tasty Bites Co can help/);
      const won = await a.patch(W(`/growth/posts/${post.id}`)).send({ status: 'won' });
      expect(won.body.post.status).toBe('won');
      expect((await a.get(W('/growth/posts?status=won'))).body.posts).toHaveLength(1);
    });
  });
});

describe('individuals and businesses (D-176)', () => {
  it('tells people from businesses', () => {
    expect(looksLikePerson('Ngozi Okafor')).toBe(true);
    expect(looksLikePerson('Dr. Tunde Bakare')).toBe(true);
    expect(looksLikePerson('Tasty Bites Kitchen')).toBe(false);
    expect(looksLikePerson('Ade Ventures Ltd')).toBe(false);
    expect(looksLikePerson('Madonna')).toBe(false);
    expect(partyOf({ source: 'social', name: 'Bride in Lekki' })).toBe('individual');
    expect(partyOf({ source: 'social', name: 'Lekki Events Hub' })).toBe('business');
    expect(partyOf({ source: 'osm', category: 'tutor', name: 'Ngozi Okafor' })).toBe('individual');
    expect(partyOf({ source: 'osm', category: 'restaurant', name: 'Ngozi Okafor' })).toBe(
      'business',
    );
    expect(partyOf({ source: 'manual', name: 'Chidi Eze' })).toBe('individual');
    expect(partyOf({ source: 'osm', name: 'X', party: 'individual' })).toBe('individual');
    // D-191: one person trading under a short name in a solo trade.
    expect(partyOf({ source: 'osm', category: 'tailor', name: 'Tolu Stitches' })).toBe(
      'individual',
    );
    expect(partyOf({ source: 'google', category: 'creative', name: 'Kemi Snaps' })).toBe(
      'individual',
    );
    expect(partyOf({ source: 'osm', category: 'tutor', name: 'Bright Minds Academy' })).toBe(
      'business',
    );
    expect(wanted('both', 'business')).toBe(true);
    expect(wanted('individuals', 'business')).toBe(false);
    expect(wanted('businesses', 'individual')).toBe(false);
  });
});

describe('finding individuals (D-191)', () => {
  let owner;
  let a;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const asked = [];

  beforeAll(async () => {
    setProspectSource(async (q) => {
      asked.push(...q.categories.map((c) => c.key));
      return {
        country: 'NG',
        listings: [
          {
            name: 'Ada Lessons',
            category: 'tutor',
            website: 'https://ada-lessons-test.example.org',
            email: 'ada@ada-lessons-test.example.org',
            city: 'Lagos',
            source: 'osm',
            sourceRef: 'node/d191-1',
          },
          {
            name: 'Bright Minds Academy',
            category: 'tutor',
            website: 'https://brightminds-test.example.org',
            email: 'info@brightminds-test.example.org',
            city: 'Lagos',
            source: 'osm',
            sourceRef: 'node/d191-2',
          },
        ],
      };
    });
    setPostSource(async ({ query }) =>
      query.includes('site:facebook.com')
        ? [
            {
              title: 'Please who can recommend a home tutor for my son in Yaba?',
              url: 'https://www.facebook.com/groups/lagosparents/posts/d191',
              description:
                'I need a maths tutor for JSS2, three evenings a week. Call 0803 123 4567',
              age: '1 day ago',
            },
          ]
        : [],
    );
    owner = await makeUser({ name: 'Home Tutors NG', plan: 'growth' });
    a = await loginAs(owner);
    const [domainId] = await db('email_domains').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      domain: 'hometutors-test.example.org',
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
      display_name: 'Home Tutors',
      kind: 'shared',
    });
    const put = await a.put(W('/growth')).send({
      offer: 'Home tutor lessons for school children in Lagos: maths, English and exam prep',
      audience: 'individuals',
      categories: ['restaurant'],
      places: ['Lagos, Nigeria'],
      platforms: ['facebook'],
      link: 'https://hometutors.example/book',
      addressId,
      addToContacts: true,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  });

  afterAll(async () => {
    setProspectSource(null);
    setPostSource(null);
    await setSetting('growth', SETTING_DEFAULTS.growth);
  });

  it('searches self-employed kinds, keeps people, and shows who is waiting on posts', async () => {
    const run = await a.post(W('/growth/discover'));
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    await runJobs();
    // No one-person trade was picked: every self-employed kind is searched instead of nothing.
    expect(asked).toEqual(expect.arrayContaining(['tutor', 'tailor', 'creative']));
    expect(asked).not.toContain('restaurant');
    const list = await a.get(W('/growth/prospects?party=individual'));
    expect(list.status).toBe(200);
    const names = list.body.prospects.map((p) => p.name);
    expect(names).toContain('Ada Lessons');
    expect(names).not.toContain('Bright Minds Academy');
    expect(list.body.postsWaiting).toBe(1);
    expect(list.body.searchReady).toBe(true);
    // The parent's phone from the post is in Contacts (never cold-texted).
    const c = await db('contacts')
      .where({ workspace_id: owner.ws.id, phone_e164: '+2348031234567' })
      .first();
    expect(c).toBeTruthy();
  });
});

describe('buyer posts keep searching (D-192)', () => {
  let owner;
  let a;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
  const queries = [];
  let agentId;

  beforeAll(async () => {
    // The free map refuses this server everywhere.
    setProspectSource(async () => {
      throw Object.assign(new Error('busy'), { status: 429 });
    });
    setPostSource(async ({ query }) => {
      queries.push(query);
      return [];
    });
    owner = await makeUser({ name: 'Bisi Cakes', plan: 'growth' });
    a = await loginAs(owner);
    const [domainId] = await db('email_domains').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      domain: 'bisicakes-test.example.org',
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
      display_name: 'Bisi Cakes',
      kind: 'shared',
    });
    const put = await a.put(W('/growth')).send({
      offer: 'Birthday and wedding cakes in Lagos',
      categories: ['events'],
      places: ['Lagos, Nigeria'],
      platforms: ['facebook', 'web'],
      link: 'https://bisicakes.example/order',
      addressId,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await a.post(W('/growth/resume'))).status).toBe(200);
    agentId = (await db('growth_agents').where({ workspace_id: owner.ws.id }).first('id')).id;
  });

  afterAll(async () => {
    setProspectSource(null);
    setPostSource(null);
    await setSetting('growth', SETTING_DEFAULTS.growth);
  });

  it('searches posts when the map is down, and tries new searches each run', async () => {
    await discover(agentId);
    const first = [...queries];
    expect(first.length).toBeGreaterThan(0);
    queries.length = 0;
    await discover(agentId);
    expect(queries.length).toBeGreaterThan(0);
    expect(queries).not.toEqual(first);
  });

  it('still searches posts when no more prospects can be added', async () => {
    const agent = await db('growth_agents').where({ id: agentId }).first();
    const settings =
      typeof agent.settings === 'string' ? JSON.parse(agent.settings) : agent.settings;
    await db('growth_prospects').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      agent_id: agentId,
      name: 'Already here',
      email: 'x@already-test.example.org',
      token: crypto.randomBytes(18).toString('base64url'),
      source: 'manual',
    });
    await db('growth_agents')
      .where({ id: agentId })
      .update({ settings: JSON.stringify({ ...settings, prospectTarget: 1 }) });
    queries.length = 0;
    await discover(agentId);
    expect(queries.length).toBeGreaterThan(0);
  });
});

describe('artist song previews (D-172)', () => {
  let owner;
  let a;
  let track;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  it('recognises artists, not makeup artists', async () => {
    expect(await isArtist({ industry: 'music_artist' }, {})).toBe(true);
    expect(isArtistText('Gospel artist and worship leader')).toBe(true);
    expect(isArtistText('Afrobeats singer and songwriter')).toBe(true);
    expect(isArtistText('Music producer and beat maker')).toBe(true);
    expect(isArtistText('Bridal makeup artist in Abuja')).toBe(false);
    expect(isArtistText('We sell airtime and data')).toBe(false);
    const icp = heuristicIcp({ offer: 'Gospel singer available for church programmes' });
    expect(icp.industries).toEqual(expect.arrayContaining(['church', 'events']));
  });

  beforeAll(async () => {
    owner = await makeUser({ name: 'Grace Melody', plan: 'growth' });
    a = await loginAs(owner);
    const put = await a.put(W('/growth')).send({
      offer:
        'Gospel artist and worship leader available to minister at church programmes, conferences and concerts',
      categories: ['church', 'events'],
      places: ['Abuja, Nigeria'],
      link: 'https://wa.me/2348000000000',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.artist).toBe(true);
  });

  it('uploads a song with its preview and shows a public listen page', async () => {
    const made = await a.post(W('/growth/tracks')).send({
      title: 'Faithful God',
      artist: 'Grace Melody',
      genre: 'Gospel',
      description: 'An uplifting praise song',
      downloads: 'preview',
      previewStartS: 62,
      previewLengthS: 30,
      durationS: 241,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    track = made.body.track;
    expect(track.featured).toBe(true);
    const up = await a
      .put(W(`/growth/tracks/${track.id}/preview`))
      .set('Content-Type', 'audio/mpeg')
      .set('X-Filename', 'preview.mp3')
      .send(MP3);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.track.hasPreview).toBe(true);
    const bad = await a
      .put(W(`/growth/tracks/${track.id}/preview`))
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('not audio at all, just text'));
    expect(bad.status).toBe(415);

    const app = await getApp();
    const token = new URL(track.url).pathname.split('/').pop();
    const page = await request(app).get(`/m/${token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Faithful God');
    expect(page.text).toContain('Book Grace Melody');
    expect(page.text).toContain(`/m/${token}/download`);
    const part = await request(app).get(`/m/${token}/audio`).set('Range', 'bytes=0-99');
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toMatch(/^bytes 0-99\//);
    const dl = await request(app).get(`/m/${token}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(
      /Grace Melody - Faithful God \(preview\)\.mp3/,
    );
    expect((await request(app).post(`/m/${token}/play`)).status).toBe(204);
    const row = await db('growth_tracks').where({ public_id: track.id }).first();
    expect(row).toMatchObject({ plays: 1, download_count: 1 });

    // No downloads: the button and the route are gone.
    await a.patch(W(`/growth/tracks/${track.id}`)).send({ downloads: 'none' });
    expect((await request(app).get(`/m/${token}`)).text).not.toContain('/download');
    expect((await request(app).get(`/m/${token}/download`)).status).toBe(404);
  });

  it('writes booking emails whose button opens the preview', async () => {
    const agent = await db('growth_agents').where({ workspace_id: owner.ws.id }).first();
    const settings =
      typeof agent.settings === 'string' ? JSON.parse(agent.settings) : agent.settings;
    const p = {
      name: 'Living Faith Chapel',
      category: 'church',
      city: 'Abuja',
      signals: '{}',
      contact_name: 'Pastor Daniel Ade',
    };
    const email = await writeEmail(owner.ws, p, settings, 1);
    expect(email.subject).toBe('Music ministration for Living Faith Chapel');
    expect(email.body).toMatch(/^Hi Pastor Daniel,/);
    expect(email.body).toContain('“Faithful God”');
    expect(email.body).toContain('{{link}}');
    expect(
      artistTemplate({ name: 'Eko Hall', category: 'events' }, settings, 1, null).subject,
    ).toBe('Live music for Eko Hall');

    // A click on the email's button lands on the song page.
    const [pid] = await db('growth_prospects').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      agent_id: agent.id,
      name: 'Living Faith Chapel',
      email: 'office@livingfaith.example',
      source: 'manual',
      status: 'contacting',
      token: crypto.randomBytes(18).toString('base64url'),
    });
    const prospect = await db('growth_prospects').where({ id: pid }).first();
    const click = await request(await getApp()).get(`/g/${prospect.token}/1`);
    expect(click.status).toBe(302);
    expect(click.headers.location).toContain(`/m/`);
    expect(click.headers.location).toContain(`r=${prospect.token}`);
  });

  it('keeps the Music tab away from other businesses and limits songs per workspace', async () => {
    const other = await makeUser({ name: 'Salon Glam', plan: 'growth' });
    const b = await loginAs(other);
    const res = await b
      .put(`/api/w/${other.ws.public_id}/growth`)
      .send({ offer: 'Bridal makeup artist and hair styling', places: ['Lagos'] });
    expect(res.body.artist).toBe(false);
    const list = await a.get(W('/growth/tracks'));
    expect(list.body).toMatchObject({ max: 10 });
    expect(list.body.tracks).toHaveLength(1);
    await a.delete(W(`/growth/tracks/${track.id}`));
    expect((await a.get(W('/growth/tracks'))).body.tracks).toHaveLength(0);
  });
});

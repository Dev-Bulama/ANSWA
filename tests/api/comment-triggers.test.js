/** D-142: comment to DM rules on Facebook / Instagram posts. */
import { beforeAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db, drainJobs } from '../helpers/index.js';
import { matches, postIdFrom } from '../../src/modules/social/triggers.js';
import { recordComment } from '../../src/modules/social/service.js';

async function runJobs() {
  await db('jobs')
    .where({ status: 'pending' })
    .update({ run_at: new Date(Date.now() - 1000) });
  await drainJobs();
}

describe('comment to DM', () => {
  let owner;
  let a;
  let acc;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Rule Shop', plan: 'pro' });
    a = await loginAs(owner);
    await a.post(W('/bots')).send({ name: 'Shop Bot' });
    const pages = (await a.post(W('/social/connect/start')).send({ demo: true })).body.pages;
    acc = (await a.post(W('/social/connect/page')).send({ pageId: pages[0].id })).body.account.id;
    await a.patch(W(`/social/accounts/${acc}`)).send({ commentMode: 'off' });
  });

  it('matches keywords regardless of case and punctuation', () => {
    const t = { match: 'contains', keywords: '["price","how much"]' };
    expect(matches(t, 'PRICE??')).toBe(true);
    expect(matches(t, 'How much for two?')).toBe(true);
    expect(matches(t, 'priceless vibes')).toBe(false);
    expect(matches({ match: 'exact', keywords: '["info"]' }, 'Info!')).toBe(true);
    expect(matches({ match: 'exact', keywords: '["info"]' }, 'more info')).toBe(false);
    expect(matches({ match: 'any', keywords: '[]' }, 'nice')).toBe(true);
    expect(postIdFrom('https://www.instagram.com/p/C9xYz12AbC/')).toBe('C9xYz12AbC');
    expect(postIdFrom('https://www.facebook.com/page/posts/123456789')).toBe('123456789');
    expect(postIdFrom('5551_9')).toBe('5551_9');
  });

  it('sends the rule’s private message even with AI comment replies off', async () => {
    let r = await a.post(W('/social/triggers')).send({
      name: 'Price list',
      keywords: ['price', 'how much'],
      dmMessage: 'Hi {name}! Here is our price list.',
      linkUrl: 'https://example.org/prices',
      publicReply: 'Sent you a message, {name}!',
    });
    expect(r.status).toBe(201);
    const rule = r.body.trigger;
    expect(rule).toMatchObject({ keywords: ['price', 'how much'], match: 'contains' });

    r = await a.post(W('/social/triggers/try')).send({ text: 'How much is it?' });
    expect(r.body.rule.name).toBe('Price list');
    expect(r.body.dm).toBe('Hi Ada! Here is our price list.\n\nhttps://example.org/prices');

    r = await a
      .post(W(`/social/accounts/${acc}/test-comment`))
      .send({ text: 'PRICE please', name: 'Tunde Bello' });
    expect(r.body.queued).toBe(1);
    // Not matching and replies off: recorded, not answered.
    r = await a.post(W(`/social/accounts/${acc}/test-comment`)).send({ text: 'Lovely!' });
    expect(r.body.queued).toBe(0);
    await runJobs();

    const comments = (await a.get(W('/social/comments'))).body.comments;
    const hit = comments.find((c) => c.text === 'PRICE please');
    expect(hit).toMatchObject({ status: 'replied', replyMode: 'private', rule: 'Price list' });
    expect(hit.reply).toContain('Hi Tunde!');
    const list = (await a.get(W('/social/triggers'))).body.triggers;
    expect(list[0].stats).toEqual({ matched: 1, sent: 1, failed: 0 });
  });

  it('sends once per person per week and respects post-only rules', async () => {
    const account = await db('social_accounts').where({ public_id: acc }).first();
    let r = await a.post(W('/social/triggers')).send({
      name: 'Giveaway',
      keywords: ['win'],
      postId: 'https://www.facebook.com/demo/posts/4242',
      dmMessage: 'You’re in, {name}!',
    });
    expect(r.body.trigger.postId).toBe('4242');
    const ev = (n, postId) => ({
      network: 'facebook',
      owner: account.page_id,
      commentId: `demo_rule_${n}`,
      postId,
      fromId: 'demo_same_person',
      fromName: 'Ngozi',
      text: 'I want to win',
    });
    expect(await recordComment(account, ev(1, `${account.page_id}_4242`))).toBe(1);
    expect(await recordComment(account, ev(2, 'other_post'))).toBe(0); // rule is for one post
    await runJobs();
    expect(await recordComment(account, ev(3, `${account.page_id}_4242`))).toBe(1);
    await runJobs();
    const rows = await db('social_comments')
      .whereIn('comment_id', ['demo_rule_1', 'demo_rule_3'])
      .orderBy('id');
    expect(rows.map((c) => c.status)).toEqual(['replied', 'skipped']);
    expect(rows[1].note).toMatch(/Already sent/);

    r = await a.patch(W(`/social/triggers/${r.body.trigger.id}`)).send({ enabled: false });
    expect(r.body.trigger.enabled).toBe(false);
    expect((await a.delete(W(`/social/triggers/${r.body.trigger.id}`))).status).toBe(200);
  });
});

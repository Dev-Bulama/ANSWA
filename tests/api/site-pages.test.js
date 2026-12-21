/**
 * Website & sales pages (D-180): template drafts in Demo Mode, editing, slug rules, preview of
 * drafts, publishing, the public page, and its form creating a lead + contact.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { parseDraft } from '../../src/modules/sites/service.js';

describe('website & sales pages', () => {
  let owner;
  let a;
  let pub;
  const W = (p) => `/api/w/${owner.ws.public_id}${p}`;

  beforeAll(async () => {
    owner = await makeUser({ name: 'Page Owner', plan: 'pro' });
    a = await loginAs(owner);
    pub = request(await getApp());
  });

  it('keeps only valid sections from a model answer', () => {
    const out = parseDraft(
      'Sure! {"title":"Ada Bakes","sections":[{"type":"hero","heading":"Fresh bread"},{"type":"bogus"},{"type":"faq","items":[{"q":"Open?","a":"Daily"}]}]}',
    );
    expect(out.title).toBe('Ada Bakes');
    expect(out.sections.map((s) => s.type)).toEqual(['hero', 'faq']);
    expect(out.sections[0].id).toMatch(/^[a-z0-9]{8}$/);
    expect(parseDraft('no json here')).toBeNull();
  });

  it('drafts, edits, previews, publishes and collects a lead', async () => {
    const made = await a.post(W('/sites/pages')).send({
      title: 'Summer sale',
      kind: 'sales',
      draft: true,
      brief: 'Half price shoes this weekend',
    });
    expect(made.status).toBe(201);
    const page = made.body.page;
    expect(page.status).toBe('draft');
    expect(page.slug).toBe('summer-sale');
    const types = page.sections.map((s) => s.type);
    expect(types[0]).toBe('hero');
    expect(types).toContain('form');

    // Drafts are hidden, except through the editor's preview link.
    expect((await pub.get(`/p/${page.slug}`)).status).toBe(404);
    const prev = await pub.get(new URL(page.previewUrl).pathname + new URL(page.previewUrl).search);
    expect(prev.status).toBe(200);
    expect(prev.text).toContain('Preview: only you can see this');
    expect(prev.headers['content-security-policy']).toContain("frame-ancestors 'self'");

    // Edit: sections keep ids, slug must be valid and free.
    const sections = [
      {
        type: 'hero',
        heading: 'Shoes, half price',
        button: { label: 'Chat with us', action: 'chat' },
      },
      {
        type: 'pricing',
        heading: 'Deals',
        items: [{ name: 'Sneakers', price: '₦15,000', features: ['All sizes'] }],
      },
      { type: 'form', heading: 'Reserve a pair', fields: ['name', 'phone'] },
    ];
    const edited = await a
      .patch(W(`/sites/pages/${page.id}`))
      .send({ sections, slug: 'shoe-sale' });
    expect(edited.status).toBe(200);
    expect(edited.body.page.sections).toHaveLength(3);
    expect(edited.body.page.sections.every((s) => s.id)).toBe(true);
    expect(edited.body.page.title).toBe('Summer sale');
    const bad = await a.patch(W(`/sites/pages/${page.id}`)).send({ slug: 'admin' });
    expect(bad.status).toBe(422);
    const other = await a.post(W('/sites/pages')).send({ title: 'Other', slug: 'shoe-sale' });
    expect(other.status).toBe(422);
    const badLink = await a
      .patch(W(`/sites/pages/${page.id}`))
      .send({ sections: [{ type: 'hero', image: 'javascript:alert(1)' }] });
    expect(badLink.status).toBe(422);

    const pubd = await a.post(W(`/sites/pages/${page.id}/publish`)).send({ published: true });
    expect(pubd.body.page.status).toBe('published');
    const live = await pub.get('/p/shoe-sale');
    expect(live.status).toBe(200);
    expect(live.text).toContain('Shoes, half price');
    expect(live.text).toContain('Sneakers');
    expect(live.text).not.toContain('style="');

    // The form: validation, then a lead with a contact.
    const missing = await pub.post('/p/shoe-sale/lead').type('form').send({ name: 'Tolu' });
    expect(missing.status).toBe(303);
    expect(missing.headers.location).toContain('err=');
    const ok = await pub
      .post('/p/shoe-sale/lead')
      .type('form')
      .send({ name: 'Tolu Ade', phone: '08035556666', consent: 'yes' });
    expect(ok.headers.location).toContain('sent=1');
    const row = await db('site_pages').where({ public_id: page.id }).first();
    expect(row.leads).toBe(1);
    expect(row.views).toBeGreaterThanOrEqual(1);
    const sub = await db('lead_submissions').where({ source_id: row.lead_source_id }).first();
    expect(sub).toBeTruthy();
    const contact = await db('contacts')
      .where({ workspace_id: owner.ws.id, name: 'Tolu Ade' })
      .first();
    expect(contact).toBeTruthy();

    // Duplicate, unpublish, delete.
    const dup = await a.post(W(`/sites/pages/${page.id}/duplicate`));
    expect(dup.status).toBe(201);
    expect(dup.body.page.status).toBe('draft');
    await a.post(W(`/sites/pages/${page.id}/publish`)).send({ published: false });
    expect((await pub.get('/p/shoe-sale')).status).toBe(404);
    expect((await a.delete(W(`/sites/pages/${page.id}`))).status).toBe(204);
    const list = await a.get(W('/sites/pages'));
    expect(list.body.pages.map((p) => p.id)).toEqual([dup.body.page.id]);
  });
});

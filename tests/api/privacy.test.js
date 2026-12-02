import crypto from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { makeUser, loginAs, db } from '../helpers/index.js';
import { _setKeys, decrypt, encrypt } from '../../src/lib/crypto.js';
import {
  ENCRYPTED_COLUMNS,
  encryptedColumnsInSchema,
  rotateKeys,
} from '../../src/lib/keyRotation.js';
import { purgeWorkspace } from '../../src/modules/privacy/retention.js';
import { newPublicId } from '../../src/lib/ids.js';

const DAY = 86400_000;

describe('key rotation', () => {
  afterAll(() => _setKeys(null));

  it('lists every encrypted column in the schema', async () => {
    const live = await encryptedColumnsInSchema();
    const known = ENCRYPTED_COLUMNS.map(([t, c]) => `${t}.${c}`);
    for (const [t, c] of live)
      expect(known, `${t}.${c} is missing from ENCRYPTED_COLUMNS`).toContain(`${t}.${c}`);
  });

  it('re-encrypts stored secrets with the new key, so the old key can be dropped', async () => {
    const oldKey = crypto.randomBytes(32);
    const newKey = crypto.randomBytes(32);
    _setKeys(oldKey);
    const owner = await makeUser({ name: 'Rotate Co', plan: 'growth' });
    const [mine] = await db('payment_methods').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      gateway: 'demo',
      token_enc: encrypt('tok_rotate_me'),
    });
    // Deploy the new key, keep the old one as "previous".
    _setKeys(newKey, oldKey);
    const r = await rotateKeys();
    // Rows other test files saved under the dev key can't be read with these keys: reported, not ours.
    expect(r.failed.filter((f) => f.table === 'payment_methods' && f.id === mine)).toEqual([]);
    expect(r.byTable.payment_methods).toBeGreaterThanOrEqual(1);
    // Old key removed: the value still decrypts.
    _setKeys(newKey);
    const row = await db('payment_methods').where({ workspace_id: owner.ws.id }).first();
    expect(decrypt(row.token_enc)).toBe('tok_rotate_me');
    // Rows encrypted with keys we no longer have are reported, not corrupted. Restore dev keys after.
    _setKeys(null);
  });
});

describe('data retention and export', () => {
  it('deletes conversations and calls after the retention period, keeps contacts', async () => {
    const owner = await makeUser({ name: 'Retain Co', plan: 'growth' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    expect((await a.get(W('/privacy'))).body).toEqual({ retentionDays: null });
    expect((await a.put(W('/privacy')).send({ retentionDays: 45 })).status).toBe(422);
    expect((await a.put(W('/privacy')).send({ retentionDays: 90 })).body.retentionDays).toBe(90);

    const contact = (
      await a.post(W('/contacts')).send({ name: 'Old Customer', phone: '+2348030000101' })
    ).body.contact;
    const cRow = await db('contacts').where({ public_id: contact.id }).first();
    const web = await db('channels').where({ workspace_id: owner.ws.id, type: 'web' }).first('id');
    const channelId =
      web?.id ??
      (
        await db('channels').insert({
          public_id: newPublicId(),
          workspace_id: owner.ws.id,
          type: 'web',
          provider: 'demo',
          name: 'Website',
        })
      )[0];
    const mk = async (daysAgo) => {
      const [id] = await db('conversations').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        contact_id: cRow.id,
        channel_id: channelId,
        status: 'closed',
        last_message_at: new Date(Date.now() - daysAgo * DAY),
        created_at: new Date(Date.now() - daysAgo * DAY),
      });
      await db('messages').insert({
        public_id: newPublicId(),
        workspace_id: owner.ws.id,
        conversation_id: id,
        direction: 'in',
        sender: 'contact',
        body: 'hello',
      });
      return id;
    };
    const old = await mk(120);
    const recent = await mk(10);
    await db('calls').insert({
      public_id: newPublicId(),
      workspace_id: owner.ws.id,
      direction: 'inbound',
      from_number: '+15550000001',
      to_number: '+15550000002',
      engine: 'ivr',
      status: 'completed',
      started_at: new Date(Date.now() - 200 * DAY),
    });
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const r = await purgeWorkspace(ws);
    expect(r).toEqual({ conversations: 1, calls: 1 });
    expect(await db('conversations').where({ id: old }).first()).toBeUndefined();
    expect(await db('messages').where({ conversation_id: old }).first()).toBeUndefined();
    expect(await db('conversations').where({ id: recent }).first()).toBeTruthy();
    expect(await db('contacts').where({ id: cRow.id }).first()).toBeTruthy();

    // Export: owner only, JSON, no secrets.
    const exp = await a
      .get(W('/export'))
      .buffer(true)
      .parse((res, cb) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => cb(null, d));
      });
    expect(exp.status).toBe(200);
    const data = JSON.parse(exp.body);
    expect(data.workspace.name).toBe('Retain Co Co');
    expect(data.contacts.map((c) => c.name)).toContain('Old Customer');
    expect(data.conversations).toHaveLength(1);
    expect(JSON.stringify(data)).not.toMatch(/_enc"|password/);
  });
});

/**
 * Whole-workspace data export (NDPR/GDPR portability, D-076): one JSON file, streamed table by table.
 * Secrets, password hashes and encrypted columns are never included.
 */
import { db } from '../../db/knex.js';

/** Tables with the business's own data (workspace_id scoped), in a readable order. */
export const EXPORT_TABLES = [
  'contacts',
  'contact_channels',
  'consents',
  'tags',
  'contact_tags',
  'contact_fields',
  'segments',
  'conversations',
  'messages',
  'activities',
  'tasks',
  'pipelines',
  'pipeline_stages',
  'deals',
  'bots',
  'kb_sources',
  'kb_qa_pairs',
  'products',
  'product_variants',
  'product_categories',
  'orders',
  'order_items',
  'services',
  'staff',
  'bookings',
  'calls',
  'lead_sources',
  'lead_submissions',
  'campaigns',
  'campaign_recipients',
  'drip_sequences',
  'reviews',
  'review_requests',
  'content_items',
  'content_posts',
  'bio_pages',
  'invoices',
  'subscriptions',
];
const DROP = /(_enc|password|secret|token|key_hash|embedding)$/i;

export async function streamExport(ws, out) {
  out.write(
    `{"exportedAt":${JSON.stringify(new Date().toISOString())},"workspace":${JSON.stringify({ id: ws.public_id, name: ws.name, country: ws.country, currency: ws.currency })}`,
  );
  for (const table of EXPORT_TABLES) {
    if (!(await db.schema.hasTable(table))) continue;
    const scoped = await db.schema.hasColumn(table, 'workspace_id');
    if (!scoped) continue;
    out.write(`,${JSON.stringify(table)}:[`);
    const paged = await db.schema.hasColumn(table, 'id');
    let lastId = 0;
    let first = true;
    for (;;) {
      const q = db(table).where({ workspace_id: ws.id });
      // Join tables (no id column) are small: read them in one go.
      const rows = paged ? await q.where('id', '>', lastId).orderBy('id').limit(500) : await q;
      if (!rows.length) break;
      for (const r of rows) {
        lastId = r.id;
        const clean = {};
        for (const [k, v] of Object.entries(r)) {
          if (DROP.test(k) || Buffer.isBuffer(v)) continue;
          clean[k] = v;
        }
        out.write(`${first ? '' : ','}${JSON.stringify(clean)}`);
        first = false;
      }
      if (!out.write('')) await new Promise((r) => out.once('drain', r));
      if (!paged) break;
    }
    out.write(']');
  }
  out.end('}');
}

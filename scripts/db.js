/**
 * Database CLI: node scripts/db.js <migrate|rollback|reset|seed|fresh|status>
 *   migrate   run pending migrations
 *   rollback  roll back the last batch
 *   reset     drop every table, then migrate from zero
 *   seed      run seeds (idempotent)
 *   fresh     reset + seed (what we run at the end of every phase)
 */
import { db } from '../src/db/knex.js';
import { runSeeds } from '../src/db/seeds/index.js';

async function dropAll() {
  const [rows] = await db.raw(
    'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()',
  );
  await db.raw('SET FOREIGN_KEY_CHECKS = 0');
  for (const { t } of rows) await db.schema.dropTableIfExists(t);
  await db.raw('SET FOREIGN_KEY_CHECKS = 1');
  return rows.length;
}

const cmd = process.argv[2] ?? 'migrate';
try {
  if (cmd === 'reset' || cmd === 'fresh') {
    const n = await dropAll();
    console.log(`Dropped ${n} tables`);
  }
  if (['migrate', 'reset', 'fresh'].includes(cmd)) {
    const [batch, files] = await db.migrate.latest();
    console.log(files.length ? `Batch ${batch}: ${files.join(', ')}` : 'Already up to date');
  }
  if (cmd === 'rollback') {
    const [batch, files] = await db.migrate.rollback();
    console.log(`Rolled back batch ${batch}: ${files.join(', ') || '(nothing)'}`);
  }
  if (cmd === 'status') {
    const [done, pending] = await db.migrate.list();
    console.log(`Completed: ${done.length}, pending: ${pending.length}`);
  }
  if (cmd === 'seed' || cmd === 'fresh') {
    await runSeeds(db, { log: console.log });
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await db.destroy();
}

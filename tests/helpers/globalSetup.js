/** Fresh test database once per run: drop everything, migrate, base seeds. */
export default async function setup() {
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';
  process.env.LOG_DIR = '';
  const { db } = await import('../../src/db/knex.js');
  const { seedBase } = await import('../../src/db/seeds/index.js');
  const [rows] = await db.raw(
    'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()',
  );
  await db.raw('SET FOREIGN_KEY_CHECKS = 0');
  for (const { t } of rows) await db.schema.dropTableIfExists(t);
  await db.raw('SET FOREIGN_KEY_CHECKS = 1');
  await db.migrate.latest();
  await seedBase(db);
  await db.destroy();
}

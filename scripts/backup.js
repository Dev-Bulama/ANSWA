/** npm run backup: write a gzipped SQL dump to storage/backups (also runs daily from the scheduler). */
const { db } = await import('../src/db/knex.js');
const { createBackup, BACKUP_DIR } = await import('../src/modules/system/backup.js');
const b = await createBackup();
console.log(`Backup written: ${BACKUP_DIR}/${b.name} (${Math.round(b.size / 1024)} KB)`);
await db.destroy();
process.exit(0);

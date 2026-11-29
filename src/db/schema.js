/**
 * Migration helpers so every table follows the conventions in ARCHITECTURE.md §3.
 */

/** Create a table with InnoDB/utf8mb4, BIGINT id and created/updated timestamps. */
export function createTable(knex, name, build, { timestamps = true, id = true } = {}) {
  return knex.schema.createTable(name, (t) => {
    t.engine('InnoDB');
    t.charset('utf8mb4');
    t.collate('utf8mb4_unicode_ci');
    if (id) t.bigIncrements('id').unsigned().primary();
    build(t);
    if (timestamps) addTimestamps(knex, t);
  });
}

export function addTimestamps(knex, t) {
  t.datetime('created_at', { precision: 3 })
    .notNullable()
    .defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
  t.datetime('updated_at', { precision: 3 })
    .notNullable()
    .defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
}

/** ULID public id column. */
export function publicId(t) {
  return t.specificType('public_id', 'CHAR(26)').notNullable().unique();
}

/** Foreign key column (BIGINT UNSIGNED) with index and FK constraint. */
export function fk(t, column, table, { nullable = false, onDelete = 'CASCADE' } = {}) {
  const col = t.bigInteger(column).unsigned();
  if (nullable) col.nullable();
  else col.notNullable();
  t.foreign(column).references('id').inTable(table).onDelete(onDelete);
  return col;
}

/** Workspace FK, always indexed. */
export function workspaceFk(t, opts) {
  return fk(t, 'workspace_id', 'workspaces', opts);
}

export function dt(t, name) {
  return t.datetime(name, { precision: 3 });
}

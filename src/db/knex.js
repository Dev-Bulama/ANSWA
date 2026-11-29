/**
 * Knex instance (MySQL 8 / MariaDB 10.6+ via mysql2). All times are UTC.
 * Tests use DB_NAME_TEST so the dev database is never touched.
 */
import knexFactory from 'knex';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { env } from '../config/env.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function dbConfig(overrides = {}) {
  return {
    client: 'mysql2',
    connection: {
      host: env.DB_HOST,
      port: env.DB_PORT,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      database: env.NODE_ENV === 'test' ? env.DB_NAME_TEST : env.DB_NAME,
      charset: 'utf8mb4',
      timezone: 'Z',
      dateStrings: false,
      supportBigNumbers: true,
      bigNumberStrings: false,
      decimalNumbers: true,
    },
    pool: {
      min: 0,
      max: env.DB_POOL_MAX,
      afterCreate(conn, done) {
        conn.query("SET time_zone = '+00:00', NAMES utf8mb4 COLLATE utf8mb4_unicode_ci", (err) =>
          done(err, conn),
        );
      },
    },
    migrations: {
      directory: path.join(here, 'migrations'),
      tableName: 'knex_migrations',
      loadExtensions: ['.js'],
    },
    seeds: { directory: path.join(here, 'seeds'), loadExtensions: ['.js'] },
    ...overrides,
  };
}

export const db = knexFactory(dbConfig());

/** Database capabilities detected at boot (see probeCapabilities). */
export const capabilities = { skipLocked: false, engine: 'unknown', version: '' };

/** Detect engine/version and SKIP LOCKED support (MySQL ≥ 8.0.1, MariaDB ≥ 10.6). */
export async function probeCapabilities(knex = db) {
  const [[row]] = await knex.raw('SELECT VERSION() AS v');
  const v = String(row.v);
  capabilities.version = v;
  capabilities.engine = /mariadb/i.test(v) ? 'mariadb' : 'mysql';
  const [major, minor, patch] = v.split(/[.-]/).map((n) => parseInt(n, 10));
  const n = major * 10000 + minor * 100 + (patch || 0);
  capabilities.skipLocked = capabilities.engine === 'mariadb' ? n >= 100600 : n >= 80001;
  return capabilities;
}

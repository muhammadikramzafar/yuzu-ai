// @ts-check
/**
 * Postgres driver over pg (optional peer), spec/v0.3.md 7.1, 7.2 and 7.6. Node only in 0.3: the
 * PHP core has no Postgres driver, so a Postgres database is used by the Node core alone.
 *
 * Pool of 10; every connection is opened with `TimeZone=UTC` and a 30 s `statement_timeout`.
 * BIGINT, NUMERIC, COUNT and SUM come back as strings (pg's default); callers cast as PHP does.
 * `?` placeholders become `$n`, `LIKE` becomes `ILIKE`, NUL characters are stripped from string
 * parameters (dialects.js).
 */

import { Buffer } from 'node:buffer';
import { buildDatabase } from '../../store/dialects.js';
import { checkPrefix } from '../../store/database.js';

/** @typedef {import('../../store/database.js').Database} Database */
/** @typedef {import('../../store/dialects.js').Executor} Executor */
/** @typedef {import('../../store/dialects.js').BoundParam} BoundParam */

/**
 * @typedef {object} PostgresOptions
 * @property {string} [prefix]   table prefix (default "yuzu_")
 * @property {number} [max]      pool size (default 10)
 */

/** @param {BoundParam} p */
const toNative = (p) => (p instanceof Uint8Array ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : p);

/**
 * @param {any} r pg QueryResult
 * @returns {import('../../store/dialects.js').QueryResult}
 */
function toResult(r) {
  return { rows: Array.isArray(r?.rows) ? r.rows : [], changes: Number(r?.rowCount ?? 0), lastId: null };
}

/**
 * @param {string|Record<string, unknown>} config a postgres:// URL or a pg Pool config
 * @param {PostgresOptions} [opts]
 * @returns {Promise<Database>}
 */
export async function postgres(config, opts = {}) {
  const prefix = checkPrefix(opts.prefix ?? 'yuzu_'); // before a pool is created
  /** @type {any} */
  let mod;
  try {
    // @ts-ignore pg ships no types (no @types/pg installed); used structurally
    mod = await import('pg');
  } catch {
    throw new Error('Install pg to use a Postgres database: npm install pg');
  }
  const Pool = mod.Pool ?? mod.default?.Pool;
  const base = typeof config === 'string' ? { connectionString: config } : { ...config };
  const pool = new Pool({
    ...base,
    max: opts.max ?? 10,
    options: '-c TimeZone=UTC -c statement_timeout=30000',
  });
  // An idle client that errors (server restart) must not crash the process.
  pool.on('error', () => {});

  /** @type {Executor} */
  const exec = async (sql, params) => toResult(await pool.query(sql, params.map(toNative)));

  return buildDatabase({
    dialect: 'postgres',
    prefix,
    exec,
    begin: async (fn) => {
      const client = await pool.connect();
      /** @type {unknown} */
      let releaseError;
      try {
        await client.query('BEGIN');
        try {
          const v = await fn(async (sql, params) => toResult(await client.query(sql, params.map(toNative))));
          await client.query('COMMIT');
          return v;
        } catch (e) {
          try {
            await client.query('ROLLBACK');
          } catch (rollbackError) {
            releaseError = rollbackError;
          }
          throw e;
        }
      } finally {
        client.release(releaseError instanceof Error ? releaseError : undefined);
      }
    },
    close: async () => {
      await pool.end();
    },
  });
}

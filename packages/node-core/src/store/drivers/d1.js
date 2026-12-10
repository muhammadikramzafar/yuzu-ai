// @ts-check
/**
 * Cloudflare D1 driver over the binding object (spec/v0.3.md 7.1, 7.2, 7.5). Shared core: no
 * dependency, no Node API; it only calls `prepare()`, `bind()`, `all()` and `batch()`.
 *
 * D1 has no interactive transactions: `transaction()` throws UnsupportedError and code that must
 * be atomic uses `batch()`, which D1 runs as one SQLite transaction on the database's primary
 * (statements in order; `changes()` inside a statement sees the previous statement of the batch).
 * Never wrap the binding in `withSession()`: every Yuzu query must go to the primary.
 */

import { buildDatabase } from '../dialects.js';

/** @typedef {import('../database.js').Database} Database */
/** @typedef {import('../dialects.js').BoundParam} BoundParam */
/** @typedef {import('../dialects.js').QueryResult} QueryResult */

/**
 * The parts of D1's API the driver uses (a D1Database binding, or Miniflare's getD1Database()).
 * @typedef {object} D1Result
 * @property {Record<string, unknown>[]} [results]
 * @property {{ changes?: number, last_row_id?: number }} [meta]
 *
 * @typedef {object} D1PreparedStatement
 * @property {(...values: unknown[]) => D1PreparedStatement} bind
 * @property {() => Promise<D1Result>} all
 *
 * @typedef {object} D1Binding
 * @property {(sql: string) => D1PreparedStatement} prepare
 * @property {(stmts: D1PreparedStatement[]) => Promise<D1Result[]>} batch
 */

/**
 * @param {D1Result} r
 * @returns {QueryResult}
 */
function toResult(r) {
  const id = r.meta?.last_row_id;
  return {
    rows: Array.isArray(r.results) ? r.results : [],
    changes: Number(r.meta?.changes ?? 0),
    lastId: typeof id === 'number' && id > 0 ? id : null,
  };
}

/**
 * @param {D1Binding} binding
 * @param {string} sql
 * @param {BoundParam[]} params
 * @returns {D1PreparedStatement}
 */
function statement(binding, sql, params) {
  const stmt = binding.prepare(sql);
  return params.length > 0 ? stmt.bind(...params) : stmt;
}

/**
 * @param {D1Binding} binding the D1 binding (env.DB)
 * @param {{ prefix?: string }} [opts]
 * @returns {Database}
 */
export function d1(binding, opts = {}) {
  if (binding === null || typeof binding !== 'object' || typeof binding.prepare !== 'function' || typeof binding.batch !== 'function') {
    throw new TypeError('Yuzu: d1() needs a D1 database binding');
  }
  return buildDatabase({
    dialect: 'd1',
    prefix: opts.prefix ?? 'yuzu_',
    exec: async (sql, params) => toResult(await statement(binding, sql, params).all()),
    batch: async (stmts) => {
      if (stmts.length === 0) {
        return [];
      }
      const results = await binding.batch(stmts.map((s) => statement(binding, s.sql, s.params)));
      return results.map(toResult);
    },
    close: async () => {},
  });
}

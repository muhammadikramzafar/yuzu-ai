// @ts-check
/**
 * A small in-process stand-in for a Cloudflare D1 binding, over node:sqlite (package N2).
 *
 * It imitates the parts of D1 that Yuzu relies on:
 * - prepare(sql).bind(...).all() / first() / run() answer { results, success, meta: { changes, last_row_id } };
 * - batch([...]) runs the statements in order as one transaction and rolls back on any error;
 *   `changes()` inside a statement sees the previous statement of the batch (it is real SQLite);
 * - meta.changes counts every row the statement changed, including rows removed or updated by
 *   ON DELETE CASCADE / SET NULL (D1 reports total changes; SQLite's changes() does not count them);
 * - every number is bound as REAL, as D1 does (so `7` written to a TEXT column reads "7.0");
 * - one statement or batch at a time (D1 serialises writes on its primary), each answered after a
 *   macrotask, so concurrent callers interleave between calls as they would over the network;
 * - no interactive transactions: BEGIN, COMMIT, ROLLBACK and SAVEPOINT are refused.
 *
 * Miniflare's real D1 (test/budget-d1.test.js, test/database.test.js) checks the same behaviour
 * against workerd.
 */

import { DatabaseSync } from 'node:sqlite';

/**
 * @typedef {{ results: Record<string, unknown>[], success: true, meta: { changes: number, last_row_id: number, duration: number } }} FakeD1Result
 */

/**
 * @param {string} [file] default ':memory:'
 */
export function fakeD1(file = ':memory:') {
  const conn = new DatabaseSync(file, { readBigInts: false });
  conn.exec('PRAGMA foreign_keys = ON');
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  let statements = 0;
  let batches = 0;

  /**
   * One at a time, each after a macrotask.
   * @template T
   * @param {() => T} fn
   * @returns {Promise<T>}
   */
  const serial = (fn) => {
    const run = queue.then(() => new Promise((resolve) => setImmediate(resolve))).then(fn);
    queue = run.catch(() => {});
    return run;
  };

  /**
   * @param {string} sql
   * @param {unknown[]} params
   * @returns {FakeD1Result}
   */
  const execute = (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|END)\b/i.test(sql)) {
      throw new Error('D1_ERROR: transactions are not supported; use batch()');
    }
    statements++;
    const before = Number(/** @type {{ t: number }} */ (conn.prepare('SELECT total_changes() AS t').get()).t);
    const stmt = conn.prepare(sql);
    // Like D1, every JS number is bound as REAL (node:sqlite does the same).
    const rows = /** @type {Record<string, unknown>[]} */ (stmt.all(.../** @type {any[]} */ (params)));
    const isWrite = !/^\s*(SELECT|WITH|PRAGMA|VALUES|EXPLAIN)\b/i.test(sql);
    const meta = /** @type {{ t: number, id: number }} */ (conn.prepare('SELECT total_changes() AS t, last_insert_rowid() AS id').get());
    return {
      results: rows.map((r) => ({ ...r })),
      success: true,
      meta: { changes: isWrite ? Number(meta.t) - before : 0, last_row_id: Number(meta.id), duration: 0 },
    };
  };

  /**
   * @param {string} sql
   * @param {unknown[]} params
   */
  const statement = (sql, params) => ({
    /** @param {...unknown} values */
    bind: (...values) => {
      for (const v of values) {
        if (v === undefined) {
          throw new Error('D1_TYPE_ERROR: Type undefined is not supported');
        }
      }
      return statement(sql, values);
    },
    all: () => serial(() => execute(sql, params)),
    run: () => serial(() => execute(sql, params)),
    first: async () => (await serial(() => execute(sql, params))).results[0] ?? null,
    /** @internal */
    sql,
    params,
  });

  return {
    /** @param {string} sql */
    prepare: (sql) => statement(sql, []),
    /**
     * @param {{ sql: string, params: unknown[] }[]} stmts
     * @returns {Promise<FakeD1Result[]>}
     */
    batch: (stmts) => serial(() => {
      batches++;
      conn.exec('BEGIN');
      try {
        const out = stmts.map((s) => execute(s.sql, s.params));
        conn.exec('COMMIT');
        return out;
      } catch (e) {
        conn.exec('ROLLBACK');
        throw e;
      }
    }),
    /** Counters for tests. */
    stats: () => ({ statements, batches }),
    close: () => conn.close(),
    raw: conn,
  };
}

// @ts-check
/**
 * Dialect differences (spec/v0.3.md 7.2) and the one Database implementation every driver
 * shares. A driver supplies only an executor (run one statement), a way to open a transaction,
 * and close(); `buildDatabase()` turns that into the Database interface of 7.1 with PHP's
 * `insert`/`insertIgnore`/`replace`, savepoints for nested transactions and `batch()`.
 *
 * Shared core: no Node API here (the SQLite, MySQL and Postgres drivers live in runtime/node/,
 * the D1 driver in store/drivers/d1.js).
 */

import { InvalidArgumentError, UnsupportedError } from '../support/errors.js';
import { bindParams, checkPrefix, columnsOf, expandTables, questionToDollar } from './database.js';

/** @typedef {import('./database.js').Database} Database */
/** @typedef {import('./database.js').Dialect} Dialect */
/** @typedef {import('./database.js').RunResult} RunResult */
/** @typedef {import('./database.js').BatchStatement} BatchStatement */
/** @typedef {import('./database.js').BatchResult} BatchResult */

/** @typedef {string|number|null|Uint8Array} BoundParam */

/**
 * The answer of one statement: rows (empty for statements without a result set), changed rows
 * and the new row id (null when none).
 * @typedef {{ rows: Record<string, unknown>[], changes: number, lastId: number|null }} QueryResult
 */

/**
 * Runs one statement. `sql` is final (tables expanded, `$n` placeholders on Postgres);
 * `params` went through bindParams().
 * @typedef {(sql: string, params: BoundParam[]) => Promise<QueryResult>} Executor
 */

/**
 * @typedef {object} DriverSpec
 * @property {Dialect} dialect
 * @property {string} prefix
 * @property {Executor} exec                      runs outside a transaction (pool / locked connection)
 * @property {<T>(fn: (exec: Executor) => Promise<T>) => Promise<T>} [begin]
 *   opens a transaction on one connection, runs fn with that connection's executor, commits when
 *   fn resolves and rolls back when it throws. Missing = not interactive (D1).
 * @property {(stmts: { sql: string, params: BoundParam[] }[]) => Promise<QueryResult[]>} [batch]
 *   native atomic batch (D1); default: begin() around sequential statements
 * @property {() => Promise<void>} close
 */

/**
 * Primary keys per table (Postgres `INSERT … ON CONFLICT (<pk>) DO UPDATE`, spec 7.2).
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const PRIMARY_KEYS = Object.freeze({
  meta: ['name'],
  settings: ['name'],
  state: ['name'],
  ai_budget: ['month'],
  ai_costs: ['month', 'provider', 'model'],
  crawl_queue: ['url'],
  feedback: ['message_id'],
  terms: ['term', 'chunk_id'],
});

/** Tables with an `id` column (Postgres `insert()` appends `RETURNING id` for these). */
export const ID_TABLES = Object.freeze(['conversations', 'messages', 'ai_usage', 'facts', 'documents', 'chunks', 'leads', 'ai_holds']);

/**
 * Per-dialect facts used by Schema and Store.
 * @type {Readonly<Record<Dialect, { insertIgnore: string, replace: string|null, likeOp: string, family: 'sqlite'|'mysql'|'postgres' }>>}
 */
export const DIALECTS = Object.freeze({
  sqlite: { insertIgnore: 'INSERT OR IGNORE', replace: 'REPLACE', likeOp: 'LIKE', family: 'sqlite' },
  d1: { insertIgnore: 'INSERT OR IGNORE', replace: 'REPLACE', likeOp: 'LIKE', family: 'sqlite' },
  mysql: { insertIgnore: 'INSERT IGNORE', replace: 'REPLACE', likeOp: 'LIKE', family: 'mysql' },
  postgres: { insertIgnore: 'INSERT', replace: null, likeOp: 'ILIKE', family: 'postgres' },
});

/**
 * The final SQL text for a dialect: `{table}` expanded; on Postgres `LIKE` becomes `ILIKE`
 * (SQLite and MySQL compare case-insensitively, spec 7.2) and `?` becomes `$n`.
 * @param {Dialect} dialect
 * @param {string} sql
 * @param {string} prefix
 * @returns {string}
 */
export function dialectSql(dialect, sql, prefix) {
  const expanded = expandTables(sql, prefix);
  if (dialect !== 'postgres') {
    return expanded;
  }
  return questionToDollar(expanded.replace(/\bLIKE\b/g, 'ILIKE'));
}

/**
 * Removes NUL characters from string parameters (Postgres rejects them, spec 7.2).
 * @param {BoundParam[]} params
 * @returns {BoundParam[]}
 */
export function stripNul(params) {
  return params.map((p) => (typeof p === 'string' && p.includes('\u0000') ? p.replace(/\u0000/g, '') : p));
}

/**
 * INSERT / INSERT IGNORE / REPLACE text for a row (PHP Database::insert(), insertIgnore(),
 * replace(); the Postgres forms of 7.2).
 * @param {Dialect} dialect
 * @param {'insert'|'ignore'|'replace'} kind
 * @param {string} table
 * @param {Record<string, unknown>} row
 * @returns {string}
 */
export function rowSql(dialect, kind, table, row) {
  const cols = columnsOf(table, row);
  const head = `INTO {${table}} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
  if (kind === 'insert') {
    const returning = dialect === 'postgres' && ID_TABLES.includes(table) ? ' RETURNING id' : '';
    return 'INSERT ' + head + returning;
  }
  if (kind === 'ignore') {
    return dialect === 'postgres' ? 'INSERT ' + head + ' ON CONFLICT DO NOTHING' : DIALECTS[dialect].insertIgnore + ' ' + head;
  }
  if (dialect !== 'postgres') {
    return 'REPLACE ' + head;
  }
  const pk = PRIMARY_KEYS[table];
  if (pk === undefined) {
    throw new InvalidArgumentError('Yuzu: replace() needs a known primary key on Postgres');
  }
  const others = cols.filter((c) => !pk.includes(c));
  return 'INSERT ' + head + ` ON CONFLICT (${pk.join(', ')}) `
    + (others.length === 0 ? 'DO NOTHING' : 'DO UPDATE SET ' + others.map((c) => `${c} = EXCLUDED.${c}`).join(', '));
}

/**
 * The Database interface (spec 7.1) over a driver.
 * @param {DriverSpec} spec
 * @returns {Database}
 */
export function buildDatabase(spec) {
  const prefix = checkPrefix(spec.prefix);
  return handle(spec, prefix, spec.exec, false, { n: 0 });
}

/**
 * @param {DriverSpec} spec
 * @param {string} prefix
 * @param {Executor} exec
 * @param {boolean} inTx
 * @param {{ n: number }} savepoints
 * @returns {Database}
 */
function handle(spec, prefix, exec, inTx, savepoints) {
  const dialect = spec.dialect;
  /**
   * @param {string} sql
   * @param {unknown[]} [params]
   */
  const query = (sql, params) => {
    let bound = bindParams(params);
    if (dialect === 'postgres') {
      bound = stripNul(bound);
    }
    return exec(dialectSql(dialect, sql, prefix), bound);
  };
  /** @type {Database} */
  const db = {
    dialect,
    prefix,
    interactive: spec.begin !== undefined,
    table: (name) => prefix + name,
    sql: (sql) => dialectSql(dialect, sql, prefix),
    async run(sql, params) {
      const r = await query(sql, params);
      return { changes: r.changes, lastId: r.lastId };
    },
    async one(sql, params) {
      return (await query(sql, params)).rows[0] ?? null;
    },
    async all(sql, params) {
      return (await query(sql, params)).rows;
    },
    async value(sql, params) {
      const row = (await query(sql, params)).rows[0];
      if (row === undefined) {
        return null;
      }
      for (const k in row) {
        return row[k] ?? null;
      }
      return null;
    },
    async insert(table, row) {
      const r = await query(rowSql(dialect, 'insert', table, row), Object.values(row));
      if (dialect === 'postgres') {
        const id = r.rows[0]?.id;
        return id === undefined || id === null ? 0 : Number(id);
      }
      return r.lastId === null ? 0 : Number(r.lastId);
    },
    async insertIgnore(table, row) {
      return (await query(rowSql(dialect, 'ignore', table, row), Object.values(row))).changes > 0;
    },
    async replace(table, row) {
      await query(rowSql(dialect, 'replace', table, row), Object.values(row));
    },
    transaction(fn) {
      const begin = spec.begin;
      if (begin === undefined) {
        return Promise.reject(new UnsupportedError('Yuzu: interactive transactions are not available on D1; use batch()'));
      }
      if (inTx) {
        const name = 'yuzu_sp' + ++savepoints.n;
        return (async () => {
          try {
            await exec('SAVEPOINT ' + name, []);
            try {
              const v = await fn(db);
              await exec('RELEASE SAVEPOINT ' + name, []);
              return v;
            } catch (e) {
              await exec('ROLLBACK TO SAVEPOINT ' + name, []);
              throw e;
            }
          } finally {
            savepoints.n--;
          }
        })();
      }
      return begin((txExec) => fn(handle(spec, prefix, txExec, true, { n: 0 })));
    },
    async batch(stmts) {
      const prepared = stmts.map((s) => {
        let bound = bindParams(s.params);
        if (dialect === 'postgres') {
          bound = stripNul(bound);
        }
        return { sql: dialectSql(dialect, s.sql, prefix), params: bound };
      });
      if (spec.batch !== undefined && !inTx) {
        return spec.batch(prepared);
      }
      /** @param {Executor} run */
      const sequence = async (run) => {
        /** @type {BatchResult[]} */
        const out = [];
        for (const s of prepared) {
          const r = await run(s.sql, s.params);
          out.push({ changes: r.changes, lastId: r.lastId, rows: r.rows });
        }
        return out;
      };
      if (inTx) {
        return db.transaction(() => sequence(exec));
      }
      const begin = spec.begin;
      if (begin === undefined) {
        throw new UnsupportedError('Yuzu: this driver has no batch support');
      }
      return begin(sequence);
    },
    async close() {
      if (!inTx) {
        await spec.close();
      }
    },
  };
  return db;
}

/**
 * True when an error says the object a migration statement creates already exists (a concurrent
 * migration got there first, spec 7.3): SQLite/D1 "duplicate column name" / "already exists",
 * MySQL errno 1050, 1060, 1061, Postgres 42P07, 42701, 42710 (and 23505 on pg_type/pg_class).
 * @param {unknown} e
 * @returns {boolean}
 */
export function isDuplicateObjectError(e) {
  if (e === null || typeof e !== 'object') {
    return false;
  }
  const err = /** @type {{ errno?: unknown, code?: unknown, message?: unknown }} */ (e);
  if (err.errno === 1050 || err.errno === 1060 || err.errno === 1061) {
    return true;
  }
  if (err.code === '42P07' || err.code === '42701' || err.code === '42710') {
    return true;
  }
  const message = typeof err.message === 'string' ? err.message : '';
  // Postgres: two concurrent CREATE TABLE IF NOT EXISTS can collide in the catalog itself
  if (err.code === '23505' && /pg_type|pg_class/.test(message)) {
    return true;
  }
  return /duplicate column name|already exists/i.test(message);
}

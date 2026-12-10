// @ts-check
/**
 * The Database interface (spec/v0.3.md 7.1) and the SQL helpers every driver shares: table-name
 * expansion, name checks, Postgres placeholder rewriting, parameter checks and a FIFO lock.
 * Port of the dialect-neutral parts of Store\Database. Drivers (node:sqlite, better-sqlite3,
 * mysql2, pg, D1) and `store/dialects.js` are package N2's.
 */

import { InvalidArgumentError } from '../support/errors.js';
import { utcStamp } from '../support/php.js';

/** @typedef {'sqlite'|'mysql'|'postgres'|'d1'} Dialect */

/**
 * @typedef {object} RunResult
 * @property {number} changes        rows changed (SQLite changes, MySQL affectedRows with -FOUND_ROWS, pg rowCount, D1 meta.changes)
 * @property {number|null} lastId    new row id of an INSERT, else null
 */

/**
 * @typedef {object} BatchStatement
 * @property {string} sql
 * @property {unknown[]} [params]
 */

/**
 * @typedef {RunResult & { rows: Record<string, unknown>[] }} BatchResult
 */

/**
 * One connection (or pool) with Yuzu's table prefix. Every SQL string uses `{table}` for table
 * names and `?` placeholders; parameters are always bound, never interpolated.
 * @typedef {object} Database
 * @property {Dialect} dialect
 * @property {string} prefix
 * @property {(name: string) => string} table
 * @property {(sql: string) => string} sql            {name} → prefix_name; ? → $n on Postgres
 * @property {(sql: string, params?: unknown[]) => Promise<RunResult>} run
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, unknown>|null>} one
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} all
 * @property {(sql: string, params?: unknown[]) => Promise<unknown>} value   first column of the first row, or null
 * @property {(table: string, row: Record<string, unknown>) => Promise<number>} insert       returns the new id
 * @property {(table: string, row: Record<string, unknown>) => Promise<boolean>} insertIgnore true when a row was added
 * @property {(table: string, row: Record<string, unknown>) => Promise<void>} replace         by primary key
 * @property {<T>(fn: (tx: Database) => Promise<T>) => Promise<T>} transaction   interactive; throws UnsupportedError on D1
 * @property {(stmts: BatchStatement[]) => Promise<BatchResult[]>} batch          atomic, sequential, one connection
 * @property {boolean} interactive                    false on D1
 * @property {() => Promise<void>} close
 */

/** Table prefix rule (PHP: /^[A-Za-z0-9_]{0,32}$/). */
export const PREFIX_PATTERN = /^[A-Za-z0-9_]{0,32}$/;

/** Table and column name rule (PHP: /^[a-z_]+$/). */
export const NAME_PATTERN = /^[a-z_]+$/;

/**
 * Throws InvalidArgumentError (PHP's message) unless the prefix is allowed.
 * @param {string} prefix
 * @returns {string}
 */
export function checkPrefix(prefix) {
  if (typeof prefix !== 'string' || !PREFIX_PATTERN.test(prefix)) {
    throw new InvalidArgumentError('Yuzu: table prefix may only contain letters, digits and underscores');
  }
  return prefix;
}

/**
 * The checked column names of a row for `table` (PHP Database::columns()).
 * @param {string} table
 * @param {Record<string, unknown>} row
 * @returns {string[]}
 */
export function columnsOf(table, row) {
  const cols = Object.keys(row);
  for (const name of [table, ...cols]) {
    if (!NAME_PATTERN.test(name)) {
      throw new InvalidArgumentError('Yuzu: bad table or column name');
    }
  }
  return cols;
}

/**
 * `{name}` → prefix + name (PHP Database::sql(); only lower-case names and "_" are expanded).
 * @param {string} sql
 * @param {string} prefix
 * @returns {string}
 */
export function expandTables(sql, prefix) {
  return sql.replace(/\{([a-z_]+)\}/g, (_, name) => prefix + name);
}

/**
 * `?` → `$1 … $n` for Postgres. Core SQL never has a `?` inside a string literal
 * (sqlHasQuestionInLiteral() checks that in a unit test), so this is a plain scan.
 * @param {string} sql
 * @returns {string}
 */
export function questionToDollar(sql) {
  let n = 0;
  return sql.replace(/\?/g, () => '$' + ++n);
}

/**
 * True when a `?` appears inside a single-quoted SQL string literal (a review rule: the
 * Postgres rewrite would break it).
 * @param {string} sql
 * @returns {boolean}
 */
export function sqlHasQuestionInLiteral(sql) {
  let inLiteral = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") {
      if (inLiteral && sql[i + 1] === "'") {
        i++;
        continue;
      }
      inLiteral = !inLiteral;
    } else if (c === '?' && inLiteral) {
      return true;
    }
  }
  return false;
}

/**
 * Checks bound parameters: numbers stay numbers (spec 7.1: never bound as strings), BigInt and
 * non-finite numbers are refused, booleans become 1/0 (PDO binds PHP bools as integers),
 * undefined becomes null. Returns a new array.
 * @param {unknown[]} [params]
 * @returns {(string|number|null|Uint8Array)[]}
 */
export function bindParams(params = []) {
  return params.map((p) => {
    if (p === undefined || p === null) {
      return null;
    }
    if (typeof p === 'bigint') {
      throw new InvalidArgumentError('Yuzu: BigInt parameters are not supported');
    }
    if (typeof p === 'number') {
      if (!Number.isFinite(p)) {
        throw new InvalidArgumentError('Yuzu: non-finite number parameter');
      }
      return p;
    }
    if (typeof p === 'boolean') {
      return p ? 1 : 0;
    }
    if (typeof p === 'string' || p instanceof Uint8Array) {
      return p;
    }
    throw new InvalidArgumentError('Yuzu: unsupported parameter type');
  });
}

/**
 * `LIMIT`/`OFFSET` integers interpolated as PHP does after max(): a non-negative integer text.
 * @param {number} n
 * @returns {string}
 */
export function sqlInt(n) {
  const v = Math.trunc(Number(n));
  return String(Number.isFinite(v) && v > 0 ? v : 0);
}

/**
 * Database::now(): the stored UTC time "YYYY-MM-DD HH:MM:SS" for a runtime clock.
 * @param {number} nowMs runtime.now()
 * @param {number} [offsetSeconds]
 * @returns {string}
 */
export function dbNow(nowMs, offsetSeconds = 0) {
  return utcStamp(Math.floor(nowMs / 1000) + offsetSeconds);
}

/**
 * @typedef {object} Lock
 * @property {<T>(fn: () => Promise<T>|T) => Promise<T>} run  runs fn when every earlier holder is done (FIFO)
 * @property {() => boolean} busy
 */

/**
 * A FIFO async lock for one connection (spec 7.1: the SQLite drivers are synchronous under an
 * async interface; transaction() holds the lock until fn settles and every other call waits).
 * @returns {Lock}
 */
export function memoryLock() {
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve();
  let holders = 0;
  return {
    run(fn) {
      holders++;
      const result = tail.then(() => fn());
      tail = result.then(
        () => { holders--; },
        () => { holders--; },
      );
      return result;
    },
    busy() {
      return holders > 0;
    },
  };
}

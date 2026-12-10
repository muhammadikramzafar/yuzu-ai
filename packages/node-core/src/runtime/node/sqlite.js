// @ts-check
/**
 * SQLite driver for Node (spec/v0.3.md 7.1, 7.2): `node:sqlite` by default, `better-sqlite3`
 * (optional peer) with `driver: 'better-sqlite3'`. Port of Database::sqlite() — the same file is
 * read and written by the PHP core (stop the writer before moving it; WAL files go with it).
 *
 * Both libraries are synchronous, so each connection has a FIFO lock (memoryLock): transaction()
 * holds it until its function settles and every other call waits. Writes use BEGIN IMMEDIATE.
 *
 * Busy waits: SQLite's own busy handler sleeps synchronously, which would block the event loop
 * and, with two connections to one file in the same process, deadlock until the timeout. So the
 * connection's busy_timeout is 0 and the driver retries a busy statement asynchronously for up to
 * `busyTimeoutMs` (default 5000, PHP's busy_timeout) with a short back-off.
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Buffer } from 'node:buffer';
import { buildDatabase } from '../../store/dialects.js';
import { checkPrefix, memoryLock } from '../../store/database.js';

/** @typedef {import('../../store/database.js').Database} Database */
/** @typedef {import('../../store/dialects.js').Executor} Executor */
/** @typedef {import('../../store/dialects.js').QueryResult} QueryResult */
/** @typedef {import('../../store/dialects.js').BoundParam} BoundParam */

/**
 * @typedef {object} SqliteOptions
 * @property {string} [prefix]            table prefix (default "yuzu_")
 * @property {'node:sqlite'|'better-sqlite3'} [driver]  default node:sqlite
 * @property {number} [busyTimeoutMs]     how long a busy statement is retried (default 5000)
 */

/**
 * The small synchronous surface both libraries share.
 * @typedef {object} SyncStatement
 * @property {(...p: any[]) => { changes: number|bigint, lastInsertRowid: number|bigint }} run
 * @property {(...p: any[]) => any[]} all
 * @property {boolean} [reader]           better-sqlite3 only
 *
 * @typedef {object} SyncConnection
 * @property {(sql: string) => SyncStatement} prepare
 * @property {(sql: string) => void} exec
 * @property {() => void} close
 */

/** @param {unknown} e */
function isBusy(e) {
  if (e === null || typeof e !== 'object') {
    return false;
  }
  const err = /** @type {{ errcode?: unknown, code?: unknown, message?: unknown }} */ (e);
  if (typeof err.errcode === 'number') {
    const primary = err.errcode & 0xff;
    return primary === 5 || primary === 6; // SQLITE_BUSY, SQLITE_LOCKED
  }
  if (typeof err.code === 'string') {
    return err.code.startsWith('SQLITE_BUSY') || err.code.startsWith('SQLITE_LOCKED');
  }
  return false;
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Opens a SQLite file (or ':memory:'), creating its folder (0750) as PHP does. The folder should
 * not be web-accessible.
 * @param {string} file
 * @param {SqliteOptions} [opts]
 * @returns {Promise<Database & { file: string }>}
 */
export async function sqlite(file, opts = {}) {
  const prefix = checkPrefix(opts.prefix ?? 'yuzu_'); // before anything is opened
  const driver = opts.driver ?? 'node:sqlite';
  const busyTimeoutMs = opts.busyTimeoutMs ?? 5000;
  if (file !== ':memory:') {
    mkdirSync(dirname(file), { recursive: true, mode: 0o750 });
  }

  /** @type {SyncConnection} */
  let conn;
  /** @type {(p: BoundParam) => unknown} */
  let toNative;
  if (driver === 'better-sqlite3') {
    /** @type {any} */
    let mod;
    try {
      // @ts-ignore optional peer, may be missing
      mod = await import('better-sqlite3');
    } catch {
      throw new Error('Install better-sqlite3 to use it: npm install better-sqlite3');
    }
    const Ctor = mod.default ?? mod;
    const raw = new Ctor(file);
    conn = raw;
    toNative = (p) => (p instanceof Uint8Array ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : intAsBigInt(p));
  } else if (driver === 'node:sqlite') {
    const { DatabaseSync } = await import('node:sqlite');
    conn = /** @type {SyncConnection} */ (/** @type {unknown} */ (new DatabaseSync(file, { readBigInts: false })));
    toNative = intAsBigInt;
  } else {
    throw new Error('Yuzu: unknown SQLite driver ' + String(driver) + ' (use node:sqlite or better-sqlite3)');
  }

  try {
    // Setup may wait for another process (synchronously, once, at start-up).
    conn.exec('PRAGMA busy_timeout = ' + Math.max(0, Math.trunc(busyTimeoutMs)));
    conn.exec('PRAGMA foreign_keys = ON');
    if (file !== ':memory:') {
      conn.exec('PRAGMA journal_mode = WAL');
    }
    conn.exec('PRAGMA busy_timeout = 0');
  } catch (e) {
    conn.close();
    throw e;
  }

  /** @type {Map<string, SyncStatement>} */
  const cache = new Map();
  /** @param {string} sql */
  const prepare = (sql) => {
    let stmt = cache.get(sql);
    if (stmt === undefined) {
      stmt = conn.prepare(sql);
      if (cache.size >= 200) {
        const first = cache.keys().next();
        if (!first.done) {
          cache.delete(first.value);
        }
      }
      cache.set(sql, stmt);
    }
    return stmt;
  };

  /**
   * @param {string} sql
   * @param {BoundParam[]} params
   * @returns {QueryResult}
   */
  const runSync = (sql, params) => {
    const stmt = prepare(sql);
    const args = params.map(toNative);
    const rowsWanted = typeof stmt.reader === 'boolean' ? stmt.reader : /^\s*(SELECT|WITH|PRAGMA|VALUES|EXPLAIN)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
    if (rowsWanted) {
      const rows = stmt.all(...args);
      const changes = /\bRETURNING\b/i.test(sql) ? rows.length : 0;
      return { rows, changes, lastId: null };
    }
    const r = stmt.run(...args);
    return { rows: [], changes: Number(r.changes), lastId: r.lastInsertRowid === undefined ? null : Number(r.lastInsertRowid) };
  };

  /**
   * Retries a busy operation (outside a transaction only) for up to busyTimeoutMs.
   * @template T
   * @param {() => T} fn
   * @returns {Promise<T>}
   */
  const retryBusy = async (fn) => {
    const deadline = Date.now() + busyTimeoutMs;
    let wait = 2;
    for (;;) {
      try {
        return fn();
      } catch (e) {
        if (!isBusy(e) || Date.now() >= deadline) {
          throw e;
        }
      }
      await sleep(wait);
      wait = Math.min(wait * 2, 50);
    }
  };

  const lock = memoryLock();
  /** @type {Executor} */
  const exec = (sql, params) => lock.run(() => retryBusy(() => runSync(sql, params)));
  /** @type {Executor} */
  const txExec = async (sql, params) => runSync(sql, params);

  const db = buildDatabase({
    dialect: 'sqlite',
    prefix,
    exec,
    begin: (fn) => lock.run(async () => {
      await retryBusy(() => conn.exec('BEGIN IMMEDIATE'));
      let v;
      try {
        v = await fn(txExec);
      } catch (e) {
        try {
          conn.exec('ROLLBACK');
        } catch {
          // already rolled back by SQLite (e.g. after SQLITE_FULL)
        }
        throw e;
      }
      try {
        await retryBusy(() => conn.exec('COMMIT'));
      } catch (e) {
        try {
          conn.exec('ROLLBACK');
        } catch {
          // nothing open any more
        }
        throw e;
      }
      return v;
    }),
    close: async () => {
      await lock.run(() => {
        cache.clear();
        conn.close();
      });
    },
  });
  return Object.assign(db, { file });
}

/**
 * Integers are bound as SQLite INTEGER (PDO::PARAM_INT), not REAL: node:sqlite binds every JS
 * number as a double, which a TEXT column would store as "7.0".
 * @param {BoundParam} p
 * @returns {unknown}
 */
function intAsBigInt(p) {
  return typeof p === 'number' && Number.isSafeInteger(p) ? BigInt(p) : p;
}

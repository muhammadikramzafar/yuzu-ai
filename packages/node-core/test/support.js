// @ts-check
/**
 * Shared test helpers (package F): fixture loader, the test runtime and fake transport,
 * file-backed resources, and a temporary SQLite Database over node:sqlite.
 *
 * tempSqlite() is a small stand-in for N2's sqlite() driver so packages can test against a real
 * database before N2 merges; once N2 lands it should delegate to N2's driver.
 */

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { testRuntime, fakeTransport, memoryResources, checkResourcePath } from '../src/runtime/runtime.js';
import { bindParams, checkPrefix, columnsOf, expandTables, memoryLock } from '../src/store/database.js';

export { testRuntime, fakeTransport, memoryResources };

/** The PHP tests' TEST_SECRET (packages/php-core/tests/support.php). */
export const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const here = dirname(fileURLToPath(import.meta.url));
/** packages/node-core */
export const PACKAGE_DIR = join(here, '..');
/** Repository root. */
export const REPO_DIR = join(here, '..', '..', '..');
/** packages/node-core/resources (synced copies). */
export const RESOURCES_DIR = join(PACKAGE_DIR, 'resources');

/** @type {Map<string, any>} */
const fixtures = new Map();

/**
 * A spec/fixtures file, parsed (cached).
 * @param {string} name e.g. 'core.json', 'extract/page.html' is not JSON: use fixturePath()
 * @returns {any}
 */
export function loadFixture(name) {
  if (!fixtures.has(name)) {
    fixtures.set(name, JSON.parse(readFileSync(fixturePath(name), 'utf8')));
  }
  return fixtures.get(name);
}

/**
 * Absolute path of a file under spec/fixtures.
 * @param {string} name
 * @returns {string}
 */
export function fixturePath(name) {
  return join(REPO_DIR, 'spec', 'fixtures', name);
}

/**
 * Resources read from a folder (default: the package's resources/), like the Node runtime's.
 * @param {string} [dir]
 * @returns {import('../src/runtime/runtime.js').Resources}
 */
export function fileResources(dir = RESOURCES_DIR) {
  /** @param {string} path */
  const read = (path) => {
    checkResourcePath(path);
    try {
      return readFileSync(join(dir, path));
    } catch {
      return null;
    }
  };
  return {
    async text(path) {
      const b = read(path);
      return b === null ? null : new TextDecoder().decode(b);
    },
    async bytes(path) {
      const b = read(path);
      return b === null ? null : new Uint8Array(b);
    },
  };
}

/**
 * @typedef {import('../src/store/database.js').Database & { file: string, raw: DatabaseSync }} TempDatabase
 */

/**
 * A temporary SQLite database (file in the OS temp folder, removed by close()) implementing the
 * Database interface of spec 7.1 over node:sqlite. Tables are not created: run the schema
 * yourself (or N2's Schema once it lands).
 * @param {{ prefix?: string, memory?: boolean }} [opts]
 * @returns {TempDatabase}
 */
export function tempSqlite(opts = {}) {
  const prefix = checkPrefix(opts.prefix ?? 'yuzu_');
  const dir = opts.memory ? null : mkdtempSync(join(tmpdir(), 'yuzu-test-'));
  const file = dir === null ? ':memory:' : join(dir, 'yuzu.sqlite');
  const conn = new DatabaseSync(file, { readBigInts: false });
  conn.exec('PRAGMA foreign_keys = ON');
  conn.exec('PRAGMA busy_timeout = 5000');
  if (dir !== null) {
    conn.exec('PRAGMA journal_mode = WAL');
  }
  const lock = memoryLock();
  let savepoints = 0;

  /**
   * @param {boolean} inTx
   * @returns {TempDatabase}
   */
  const handle = (inTx) => {
    /**
     * @template T
     * @param {() => T} fn
     * @returns {Promise<T>}
     */
    const exec = (fn) => (inTx ? Promise.resolve().then(fn) : lock.run(fn));
    /** @param {string} sql */
    const prep = (sql) => conn.prepare(expandTables(sql, prefix));
    /**
     * @param {string} sql
     * @param {unknown[]} [params]
     */
    const runSync = (sql, params) => {
      const r = prep(sql).run(.../** @type {any[]} */ (bindParams(params)));
      return { changes: Number(r.changes), lastId: r.lastInsertRowid === undefined ? null : Number(r.lastInsertRowid) };
    };
    /**
     * @param {string} sql
     * @param {unknown[]} [params]
     */
    const allSync = (sql, params) => /** @type {Record<string, unknown>[]} */ (prep(sql).all(.../** @type {any[]} */ (bindParams(params))));
    /**
     * @param {string} verb
     * @param {string} table
     * @param {Record<string, unknown>} row
     */
    const insertSql = (verb, table, row) => {
      const cols = columnsOf(table, row);
      return `${verb} INTO {${table}} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
    };
    /** @type {TempDatabase} */
    const db = {
      dialect: 'sqlite',
      prefix,
      interactive: true,
      file,
      raw: conn,
      table: (name) => prefix + name,
      sql: (sql) => expandTables(sql, prefix),
      run: (sql, params) => exec(() => runSync(sql, params)),
      one: (sql, params) => exec(() => allSync(sql, params)[0] ?? null),
      all: (sql, params) => exec(() => allSync(sql, params)),
      value: (sql, params) => exec(() => {
        const row = allSync(sql, params)[0];
        return row === undefined ? null : Object.values(row)[0] ?? null;
      }),
      insert: (table, row) => exec(() => Number(runSync(insertSql('INSERT', table, row), Object.values(row)).lastId)),
      insertIgnore: (table, row) => exec(() => runSync(insertSql('INSERT OR IGNORE', table, row), Object.values(row)).changes > 0),
      replace: (table, row) => exec(() => {
        runSync(insertSql('REPLACE', table, row), Object.values(row));
      }),
      transaction: (fn) => {
        if (inTx) {
          const name = 'yuzu_sp' + ++savepoints;
          conn.exec('SAVEPOINT ' + name);
          return fn(db).then(
            (v) => { conn.exec('RELEASE SAVEPOINT ' + name); savepoints--; return v; },
            (e) => { conn.exec('ROLLBACK TO SAVEPOINT ' + name); savepoints--; throw e; },
          );
        }
        return lock.run(async () => {
          conn.exec('BEGIN IMMEDIATE');
          try {
            const v = await fn(handle(true));
            conn.exec('COMMIT');
            return v;
          } catch (e) {
            conn.exec('ROLLBACK');
            throw e;
          }
        });
      },
      batch: (stmts) => db.transaction(async () => stmts.map((s) => {
        if (/^\s*(SELECT|WITH)\b/i.test(s.sql) || /\bRETURNING\b/i.test(s.sql)) {
          const rows = allSync(s.sql, s.params);
          return { changes: Number(conn.prepare('SELECT changes() AS n').get()?.n ?? 0), lastId: null, rows };
        }
        return { ...runSync(s.sql, s.params), rows: [] };
      })),
      close: async () => {
        if (!inTx) {
          conn.close();
          if (dir !== null) {
            rmSync(dir, { recursive: true, force: true });
          }
        }
      },
    };
    return db;
  };
  return handle(false);
}

/**
 * An in-memory SettingsStore (config/settings.js) ordered like PHP's
 * `ORDER BY LENGTH(name), name`, for Settings tests without a database.
 * @returns {import('../src/config/settings.js').SettingsStore & { rows: Map<string, { value: string, encrypted: boolean }> }}
 */
export function memorySettingsStore() {
  /** @type {Map<string, { value: string, encrypted: boolean }>} */
  const rows = new Map();
  return {
    rows,
    async settings() {
      const names = [...rows.keys()].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
      return new Map(names.map((n) => [n, { ...(/** @type {{ value: string, encrypted: boolean }} */ (rows.get(n))) }]));
    },
    async saveSetting(name, value, encrypted = false) {
      rows.set(name, { value, encrypted });
    },
    async deleteSetting(name) {
      rows.delete(name);
    },
  };
}

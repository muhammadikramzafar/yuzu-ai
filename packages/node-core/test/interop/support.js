// @ts-check
/**
 * Helpers for the cross-core tests (spec/v0.3.md 8.3): running PHP scripts, and a small AuthStore
 * over a database the PHP core created, with exactly the SQL of PHP's Store (state and settings).
 *
 * PHP is `$YUZU_PHP`, else `php` on the PATH. Without it (or without pdo_sqlite) the interop tests
 * skip; interop.yml always has it. MySQL runs when `$YUZU_TEST_MYSQL` is set
 * (mysql://user:pass@host:port/db).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { dbNow } from '../../src/store/database.js';
import { mbSubstr } from '../../src/support/php.js';

const here = dirname(fileURLToPath(import.meta.url));

/** The PHP binary. */
export const PHP = process.env.YUZU_PHP || 'php';

/** @type {Map<string, boolean>} */
const probes = new Map();

/**
 * True when PHP runs and has the given extensions.
 * @param {string[]} [extensions]
 * @returns {boolean}
 */
export function phpAvailable(extensions = ['pdo_sqlite', 'openssl', 'mbstring']) {
  const key = extensions.join(',');
  if (!probes.has(key)) {
    const code = `foreach (${JSON.stringify(extensions).replaceAll('"', "'")} as $e) { if (!extension_loaded($e)) { exit(1); } } echo 'ok';`;
    const r = spawnSync(PHP, ['-r', code], { encoding: 'utf8' });
    probes.set(key, r.status === 0 && r.stdout === 'ok');
  }
  return /** @type {boolean} */ (probes.get(key));
}

/** Why a test is skipped when PHP is missing (for node:test's `skip`). */
export const NO_PHP = 'PHP with pdo_sqlite, openssl and mbstring not found (set YUZU_PHP)';

/**
 * Runs a PHP script in this folder with a JSON value on stdin; returns its parsed JSON output.
 * @param {string} script e.g. 'auth.php'
 * @param {unknown} input
 * @returns {any}
 */
export function runPhp(script, input) {
  const out = execFileSync(PHP, ['-d', 'display_errors=stderr', join(here, script)], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out);
}

/**
 * MySQL settings from $YUZU_TEST_MYSQL, or null.
 * @returns {{ url: string, php: { host: string, port: number, database: string, username: string, password: string } } | null}
 */
export function mysqlConfig() {
  const url = process.env.YUZU_TEST_MYSQL;
  if (!url) {
    return null;
  }
  const u = new URL(url);
  return {
    url,
    php: {
      host: u.hostname,
      port: Number(u.port || 3306),
      database: decodeURIComponent(u.pathname.slice(1)),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
    },
  };
}

/**
 * @typedef {object} SqlRunner
 * @property {(sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>} all
 * @property {(sql: string, params: unknown[]) => Promise<void>} run
 * @property {() => Promise<void>} close
 */

/**
 * A runner over a SQLite file (node:sqlite).
 * @param {string} file
 * @returns {SqlRunner}
 */
export function sqliteRunner(file) {
  const conn = new DatabaseSync(file);
  conn.exec('PRAGMA busy_timeout = 5000');
  return {
    async all(sql, params) {
      return /** @type {Record<string, unknown>[]} */ (conn.prepare(sql).all(.../** @type {any[]} */ (params)));
    },
    async run(sql, params) {
      conn.prepare(sql).run(.../** @type {any[]} */ (params));
    },
    async close() {
      conn.close();
    },
  };
}

/**
 * A runner over MySQL/MariaDB (mysql2, a dev dependency), session time zone UTC like PHP's.
 * @param {string} url
 * @returns {Promise<SqlRunner>}
 */
export async function mysqlRunner(url) {
  const mysql = await import('mysql2/promise');
  const conn = await mysql.createConnection({ uri: url, timezone: 'Z' });
  await conn.query("SET time_zone = '+00:00'");
  return {
    async all(sql, params) {
      const [rows] = await conn.execute(sql, /** @type {any[]} */ (params));
      return /** @type {Record<string, unknown>[]} */ (rows);
    },
    async run(sql, params) {
      await conn.execute(sql, /** @type {any[]} */ (params));
    },
    async close() {
      await conn.end();
    },
  };
}

/**
 * The AuthStore methods with PHP Store's SQL, over a database PHP installed. Test-only: N2's Store
 * is the real implementation (and makes hit() atomic).
 * @param {SqlRunner} db
 * @param {string} prefix
 * @param {() => number} now epoch ms
 * @returns {import('../../src/admin/password-auth.js').AuthStore}
 */
export function sqlAuthStore(db, prefix, now = () => Date.now()) {
  const t = (/** @type {string} */ name) => prefix + name;
  const time = () => Math.floor(now() / 1000);
  /** @param {string} name */
  const stateRow = async (name) => (await db.all(`SELECT value, expires_at FROM ${t('state')} WHERE name = ? AND expires_at > ?`, [name, time()]))[0] ?? null;
  /** @type {import('../../src/admin/password-auth.js').AuthStore} */
  const store = {
    async state(name) {
      const row = await stateRow(name);
      return row === null ? null : String(row.value);
    },
    async stateExpiry(name) {
      const row = await stateRow(name);
      return row === null ? null : Number(row.expires_at);
    },
    async setState(name, value, ttlSeconds) {
      await db.run(`REPLACE INTO ${t('state')} (name, value, expires_at) VALUES (?, ?, ?)`, [mbSubstr(name, 0, 190), value, time() + Math.max(1, ttlSeconds)]);
    },
    async clearState(name) {
      await db.run(`DELETE FROM ${t('state')} WHERE name = ?`, [name]);
    },
    async hit(name, windowSeconds) {
      const expires = await store.stateExpiry(name);
      const count = Number((await store.state(name)) ?? 0) + 1;
      await store.setState(name, String(count), expires !== null ? Math.max(1, expires - time()) : windowSeconds);
      return count;
    },
    async setting(name) {
      const row = (await db.all(`SELECT value FROM ${t('settings')} WHERE name = ?`, [name]))[0];
      return row === undefined ? null : String(row.value);
    },
    async saveSetting(name, value, encrypted = false) {
      await db.run(`REPLACE INTO ${t('settings')} (name, value, encrypted, updated_at) VALUES (?, ?, ?, ?)`, [name, value, encrypted ? 1 : 0, dbNow(now())]);
    },
  };
  return store;
}

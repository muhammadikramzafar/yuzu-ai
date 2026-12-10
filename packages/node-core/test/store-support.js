// @ts-check
/**
 * Store test helpers (package N2): every database the store tests run on, opened fresh per test.
 *
 * - sqlite:    always; node:sqlite, or better-sqlite3 with YUZU_TEST_SQLITE_DRIVER=better-sqlite3
 * - d1-fake:   always; the in-process D1 stand-in of test/d1-fake.js
 * - miniflare: always; Miniflare's local D1 (workerd), one instance per test file
 * - mysql:     with YUZU_TEST_MYSQL (mysql://user:pass@host:port/db, or PHP's "host=…;port=…;database=…;username=…;password=")
 * - postgres:  with YUZU_TEST_POSTGRES (postgres://user:pass@host:port/db)
 *
 * MySQL and Postgres tables use a random prefix per test and are dropped afterwards.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { sqlite } from '../src/runtime/node/sqlite.js';
import { mysql, mysqlConfig } from '../src/runtime/node/mysql.js';
import { postgres } from '../src/runtime/node/postgres.js';
import { d1 } from '../src/store/drivers/d1.js';
import { fakeD1 } from './d1-fake.js';

/** @typedef {import('../src/store/database.js').Database} Database */
/** @typedef {'sqlite'|'d1-fake'|'miniflare'|'mysql'|'postgres'} StoreKind */

export const SQLITE_DRIVER = /** @type {'node:sqlite'|'better-sqlite3'} */ (process.env.YUZU_TEST_SQLITE_DRIVER === 'better-sqlite3' ? 'better-sqlite3' : 'node:sqlite');
export const MYSQL_URL = process.env.YUZU_TEST_MYSQL ?? '';
export const POSTGRES_URL = process.env.YUZU_TEST_POSTGRES ?? '';

/** Every Yuzu table (for dropping test tables on MySQL and Postgres). */
const TABLES = ['terms', 'chunks', 'documents', 'crawl_queue', 'feedback', 'leads', 'messages', 'conversations', 'ai_usage',
  'ai_holds', 'ai_costs', 'ai_budget', 'facts', 'state', 'settings', 'meta'];

/**
 * Why a kind is skipped here, or null when it runs.
 * @param {StoreKind} kind
 * @returns {string|null}
 */
export function skipReason(kind) {
  if (kind === 'mysql' && MYSQL_URL === '') {
    return 'set YUZU_TEST_MYSQL to run the MySQL tests (CI: node-db.yml)';
  }
  if (kind === 'postgres' && POSTGRES_URL === '') {
    return 'set YUZU_TEST_POSTGRES to run the Postgres tests (no local server; CI: node-db.yml, job postgres)';
  }
  return null;
}

/** Kinds every store test runs on (skipped ones report their reason). @type {StoreKind[]} */
export const ALL_KINDS = ['sqlite', 'd1-fake', 'miniflare', 'mysql', 'postgres'];

/** Kinds with interactive transactions. @type {StoreKind[]} */
export const INTERACTIVE_KINDS = ['sqlite', 'mysql', 'postgres'];

/** @type {Promise<{ mf: any, n: number }>|null} */
let miniflare = null;

/**
 * One Miniflare instance per test file (workerd start-up takes about a second); a new D1
 * database per call. Disposed by disposeMiniflare().
 * @returns {Promise<any>} a D1 binding
 */
async function miniflareD1() {
  if (miniflare === null) {
    miniflare = (async () => {
      const { Miniflare } = await import('miniflare');
      const env = /** @type {Record<string, unknown>} */ ({});
      for (let i = 0; i < 40; i++) {
        env['DB' + i] = { type: 'd1', id: 'yuzu-test-' + i };
      }
      const mf = new Miniflare(/** @type {any} */ ({
        workers: [{
          config: {
            name: 'yuzu-test',
            compatibilityDate: '2026-11-01',
            manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("") } }' } } },
            env,
          },
        }],
      }));
      await mf.ready;
      return { mf, n: 0 };
    })();
  }
  const m = await miniflare;
  if (m.n >= 40) {
    throw new Error('test file used more than 40 Miniflare D1 databases');
  }
  return m.mf.getD1Database('DB' + m.n++);
}

/** Stops the file's Miniflare instance (call in an `after` hook). */
export async function disposeMiniflare() {
  if (miniflare !== null) {
    const m = await miniflare;
    miniflare = null;
    await m.mf.dispose();
  }
}

/**
 * A fresh, empty database of a kind (no tables). `cleanup()` closes it and removes its file or tables.
 * @param {StoreKind} kind
 * @param {{ prefix?: string, file?: string }} [opts]
 * @returns {Promise<{ db: Database, cleanup: () => Promise<void>, file?: string, reopen: () => Promise<Database> }>}
 */
export async function openDatabase(kind, opts = {}) {
  if (kind === 'sqlite') {
    const dir = opts.file === undefined ? mkdtempSync(join(tmpdir(), 'yuzu-n2-')) : null;
    const file = opts.file ?? join(/** @type {string} */ (dir), 'yuzu.sqlite');
    const prefix = opts.prefix ?? 'yuzu_';
    /** @type {Database[]} */
    const open = [];
    const reopen = async () => {
      const db = await sqlite(file, { prefix, driver: SQLITE_DRIVER });
      open.push(db);
      return db;
    };
    const db = await reopen();
    return {
      db,
      file,
      reopen,
      cleanup: async () => {
        for (const d of open) {
          await d.close().catch(() => {});
        }
        if (dir !== null) {
          rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
        }
      },
    };
  }
  if (kind === 'd1-fake') {
    const binding = fakeD1();
    const db = d1(/** @type {any} */ (binding), { prefix: opts.prefix ?? 'yuzu_' });
    return { db, reopen: async () => d1(/** @type {any} */ (binding), { prefix: opts.prefix ?? 'yuzu_' }), cleanup: async () => binding.close() };
  }
  if (kind === 'miniflare') {
    const binding = await miniflareD1();
    const db = d1(binding, { prefix: opts.prefix ?? 'yuzu_' });
    return { db, reopen: async () => d1(binding, { prefix: opts.prefix ?? 'yuzu_' }), cleanup: async () => {} };
  }
  const prefix = opts.prefix ?? 'n' + randomBytes(4).toString('hex') + '_';
  /** @type {Database[]} */
  const open = [];
  const reopen = async () => {
    const db = kind === 'mysql' ? await mysql(MYSQL_URL, { prefix }) : await postgres(POSTGRES_URL, { prefix });
    open.push(db);
    return db;
  };
  const db = await reopen();
  return {
    db,
    reopen,
    cleanup: async () => {
      await dropTables(db, prefix).catch(() => {});
      for (const d of open) {
        await d.close().catch(() => {});
      }
    },
  };
}

/**
 * Drops every Yuzu table with this prefix (MySQL, Postgres).
 * @param {Database} db
 * @param {string} prefix
 */
export async function dropTables(db, prefix) {
  if (db.dialect === 'mysql') {
    await db.transaction(async (tx) => {
      await tx.run('SET FOREIGN_KEY_CHECKS = 0');
      for (const t of TABLES) {
        await tx.run('DROP TABLE IF EXISTS `' + prefix + t + '`');
      }
      await tx.run('SET FOREIGN_KEY_CHECKS = 1');
    });
  } else if (db.dialect === 'postgres') {
    for (const t of TABLES) {
      await db.run('DROP TABLE IF EXISTS ' + prefix + t + ' CASCADE');
    }
  }
}

/** The MySQL settings in PHP's array form (for tools run with php). */
export function mysqlForPhp() {
  const c = mysqlConfig(MYSQL_URL);
  return { host: c.host ?? '127.0.0.1', port: Number(c.port ?? 3306), database: c.database, username: c.user ?? c.username ?? 'root', password: c.password ?? '' };
}

// ---- The PHP core, for cross-core tests ----------------------------------------------------

/** PHP binary: YUZU_TEST_PHP, else `php` on PATH, else XAMPP's on Windows. */
const PHP_CANDIDATES = [process.env.YUZU_TEST_PHP ?? '', 'php', 'C:/xampp/php/php.exe'].filter((p) => p !== '');

/** @type {string|null|undefined} */
let phpBin;

/**
 * The PHP binary when it can run the PHP core (pdo_sqlite, mbstring, openssl; pdo_mysql for MySQL).
 * @param {boolean} [needMysql]
 * @returns {string|null}
 */
export function phpBinary(needMysql = false) {
  if (phpBin === undefined) {
    phpBin = null;
    for (const bin of PHP_CANDIDATES) {
      const r = spawnSync(bin, ['-r', "echo PHP_VERSION_ID >= 80100 && extension_loaded('pdo_sqlite') && extension_loaded('mbstring') && extension_loaded('openssl') ? (extension_loaded('pdo_mysql') ? 'mysql' : 'ok') : 'no';"], { encoding: 'utf8' });
      if (r.status === 0 && (r.stdout === 'ok' || r.stdout === 'mysql')) {
        phpBin = bin;
        phpHasMysql = r.stdout === 'mysql';
        break;
      }
    }
  }
  return phpBin !== null && (!needMysql || phpHasMysql) ? phpBin : null;
}
let phpHasMysql = false;

/**
 * Why a cross-core test is skipped, or false.
 * @param {StoreKind} kind 'sqlite' or 'mysql'
 * @returns {string|false}
 */
export function crossCoreSkip(kind) {
  const reason = skipReason(kind);
  if (reason !== null) {
    return reason;
  }
  if (phpBinary(kind === 'mysql') === null) {
    return 'PHP 8.1+ with pdo_sqlite, mbstring and openssl' + (kind === 'mysql' ? ' and pdo_mysql' : '') + ' is needed (set YUZU_TEST_PHP)';
  }
  return false;
}

const DB_TOOL = join(dirname(fileURLToPath(import.meta.url)), 'php', 'db-tool.php');

/**
 * Runs test/php/db-tool.php (the PHP core) and returns its JSON answer.
 * @param {string} command
 * @param {Record<string, unknown>} spec
 * @returns {Promise<any>}
 */
export function php(command, spec) {
  const bin = phpBinary();
  if (bin === null) {
    throw new Error('no PHP binary');
  }
  const arg = Buffer.from(JSON.stringify(spec)).toString('base64');
  return new Promise((resolve, reject) => {
    execFile(bin, [DB_TOOL, command, arg], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error('php ' + command + ' failed: ' + stderr + stdout));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim().split('\n').pop() ?? ''));
      } catch {
        reject(new Error('php ' + command + ' printed: ' + stdout + stderr));
      }
    });
  });
}

/**
 * The db-tool spec for a database opened by openDatabase().
 * @param {StoreKind} kind
 * @param {{ file?: string, db: Database }} opened
 * @returns {Record<string, unknown>}
 */
export function phpSpec(kind, opened) {
  return kind === 'mysql'
    ? { driver: 'mysql', mysql: mysqlForPhp(), prefix: opened.db.prefix }
    : { driver: 'sqlite', file: opened.file, prefix: opened.db.prefix };
}

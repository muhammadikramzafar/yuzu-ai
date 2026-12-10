// @ts-check
/**
 * MySQL / MariaDB driver over mysql2 (optional peer), spec/v0.3.md 7.1 and 7.2. Port of
 * Database::mysql(): the same database and table prefix are shared with the PHP core.
 *
 * Statements go through mysql2's `query()` with `?` placeholders, which escapes every value on
 * the client, the same way PDO's default emulated prepares do for the PHP core (numbers are sent
 * as numbers, so `spent + reserved + ? <= ?` compares numbers). Pool of 10; every connection runs
 * `SET time_zone = '+00:00'`; `-FOUND_ROWS` makes affectedRows the changed rows, as PDO.
 */

import { Buffer } from 'node:buffer';
import { buildDatabase } from '../../store/dialects.js';
import { checkPrefix } from '../../store/database.js';

/** @typedef {import('../../store/database.js').Database} Database */
/** @typedef {import('../../store/dialects.js').Executor} Executor */
/** @typedef {import('../../store/dialects.js').BoundParam} BoundParam */

/**
 * @typedef {object} MysqlConfig
 * @property {string} [host]
 * @property {number|string} [port]
 * @property {string} database
 * @property {string} [user]
 * @property {string} [username]   PHP's name for user
 * @property {string} [password]
 * @property {string} [socketPath]
 */

/**
 * @typedef {object} MysqlOptions
 * @property {string} [prefix]          table prefix (default "yuzu_")
 * @property {number} [connectionLimit] pool size (default 10)
 */

/**
 * Parses `mysql://user:pass@host:port/db` or PHP's `host=…;port=…;database=…;username=…;password=…`.
 * @param {string|MysqlConfig} config
 * @returns {MysqlConfig}
 */
export function mysqlConfig(config) {
  if (typeof config !== 'string') {
    return config;
  }
  if (/^mysql:\/\//i.test(config) || /^mariadb:\/\//i.test(config)) {
    const u = new URL(config);
    return {
      host: decodeURIComponent(u.hostname) || '127.0.0.1',
      port: u.port === '' ? 3306 : Number(u.port),
      database: decodeURIComponent(u.pathname.replace(/^\//, '')),
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
    };
  }
  /** @type {Record<string, string>} */
  const c = {};
  for (const pair of config.split(';')) {
    const at = pair.indexOf('=');
    if (at > 0) {
      c[pair.slice(0, at).trim()] = pair.slice(at + 1);
    }
  }
  return { host: c.host, port: c.port, database: c.database ?? c.dbname ?? '', user: c.username ?? c.user, password: c.password };
}

/** @param {BoundParam} p */
const toNative = (p) => (p instanceof Uint8Array ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : p);

/**
 * @param {any} result mysql2 query() result
 * @returns {import('../../store/dialects.js').QueryResult}
 */
function toResult(result) {
  if (Array.isArray(result)) {
    return { rows: result, changes: 0, lastId: null };
  }
  const id = Number(result?.insertId ?? 0);
  return { rows: [], changes: Number(result?.affectedRows ?? 0), lastId: id > 0 ? id : null };
}

/**
 * Connects a pool (lazily: the first query opens a connection).
 * @param {string|MysqlConfig} config
 * @param {MysqlOptions} [opts]
 * @returns {Promise<Database>}
 */
export async function mysql(config, opts = {}) {
  const prefix = checkPrefix(opts.prefix ?? 'yuzu_'); // before a pool is created
  /** @type {any} */
  let mod;
  try {
    mod = await import('mysql2/promise');
  } catch {
    throw new Error('Install mysql2 to use a MySQL database: npm install mysql2');
  }
  const c = mysqlConfig(config);
  const createPool = mod.createPool ?? mod.default?.createPool;
  const pool = createPool({
    host: c.host ?? '127.0.0.1',
    port: c.port === undefined || c.port === '' ? 3306 : Number(c.port),
    socketPath: c.socketPath,
    user: c.user ?? c.username,
    password: c.password ?? '',
    database: c.database,
    charset: 'utf8mb4',
    timezone: 'Z',
    flags: ['-FOUND_ROWS'],
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    multipleStatements: false,
    connectionLimit: opts.connectionLimit ?? 10,
  });
  // Every new connection: UTC, as PHP's MYSQL_ATTR_INIT_COMMAND (queued before any other query)
  pool.pool.on('connection', (/** @type {any} */ conn) => {
    conn.query("SET time_zone = '+00:00'");
  });

  /** @type {Executor} */
  const exec = async (sql, params) => {
    const [result] = await pool.query(sql, params.map(toNative));
    return toResult(result);
  };

  return buildDatabase({
    dialect: 'mysql',
    prefix,
    exec,
    begin: async (fn) => {
      const conn = await pool.getConnection();
      let broken = false;
      try {
        await conn.query('START TRANSACTION');
        try {
          const v = await fn(async (sql, params) => toResult((await conn.query(sql, params.map(toNative)))[0]));
          await conn.query('COMMIT');
          return v;
        } catch (e) {
          try {
            await conn.query('ROLLBACK');
          } catch {
            broken = true;
          }
          throw e;
        }
      } finally {
        if (broken) {
          conn.destroy();
        } else {
          conn.release();
        }
      }
    },
    close: async () => {
      await pool.end();
    },
  });
}

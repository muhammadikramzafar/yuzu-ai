#!/usr/bin/env node
// @ts-check
/**
 * Test server for the HTTP conformance suite (spec/conformance/), on the Node core. Not for
 * production: the control routes below exist only in this test file, never in src/.
 *
 *   node packages/node-core/test/conformance-server.js --port 8798
 *   YUZU_CONFORMANCE_URL=http://127.0.0.1:8798/yuzu/ node --test "spec/conformance/*.test.mjs"
 *
 * It follows spec/conformance/README.md ("Plugging in a new implementation", "The test-only reset
 * contract") and tools/conformance-server.php exactly (spec/v0.3.md 20.3):
 *   - createYuzu() with the PHP server's fixed secret (identical setup codes), no dev mode, the
 *     password login, public API at /yuzu/ and admin at /yuzu-admin/ on one origin;
 *   - host config site.name/url/description merged with the reset's config (objects key by key,
 *     lists and scalars replace), so those paths are host-set ("locked");
 *   - a fake transport (test/conformance-fixture.js): mock completions (1200/80 tokens; #noinfo,
 *     #lead, #fail), two-model lists, "invalid" credentials → 401, the fixture site at
 *     https://example.ae, every request recorded for GET /__yuzu_test/outbound;
 *   - every host resolves to 93.184.215.14; a mailer that succeeds; no webhook.
 *
 * Instances (X-Yuzu-Test-Instance, ^[a-z0-9][a-z0-9-]{0,39}$, default "default"): each has its
 * own SQLite file, or, with YUZU_DATABASE=mysql://… or postgres://…, its own table prefix
 * t<8 hex of sha256(instance)>_ on that database. Requests to an instance never reset answer
 * 409 not_reset.
 *
 * Options: --port (default 8798, or YUZU_CONFORMANCE_PORT), --host (default 127.0.0.1).
 * Environment: YUZU_DATABASE (default: SQLite files), YUZU_CONFORMANCE_STATE (folder for the
 * SQLite files; default a new temp folder, removed on exit), YUZU_CONFORMANCE_VERBOSE=1 (log
 * every core log line, not only errors).
 */

import http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

import { createYuzu } from '../src/app.js';
import { Crypto } from '../src/support/crypto.js';
import { nodeRuntime, sqlite, mysql, postgres } from '../src/runtime/node/index.js';
import { createRequestListener } from '../src/adapters/http.js';
import {
  ADMIN_PATH, CONFORMANCE_PUBLIC_IP, CONFORMANCE_SECRET, CONTROL_PATH, INSTANCE_PATTERN, NOT_RESET, PUBLIC_PATH,
  defaultConfig, fakeExchange, instancePrefix, mergeConfig, resetState,
} from './conformance-fixture.js';

/** Open instance apps kept at once; older idle ones are closed and reopened on demand. */
const MAX_OPEN = 48;

/**
 * @typedef {import('../src/http/transport.js').OutRequest} OutRequest
 * @typedef {import('../src/http/transport.js').OutResponse} OutResponse
 * @typedef {import('./conformance-fixture.js').Outbound} Outbound
 *
 * @typedef {object} Instance
 * @property {string} id
 * @property {Record<string, unknown>} config  the reset's config (merged over the default when the app is built)
 * @property {Outbound[]} outbound
 * @property {{ app: import('../src/app.js').YuzuApp, listener: http.RequestListener }|null} open
 * @property {Promise<NonNullable<Instance['open']>>|null} opening
 * @property {number} busy  requests in flight
 * @property {number} used  last use (for closing idle apps)
 *
 * @typedef {object} ServerOptions
 * @property {number} [port]
 * @property {string} [host]
 * @property {string} [database]  YUZU_DATABASE: unset or sqlite → one file per instance; mysql:// or postgres:// → table prefixes
 * @property {string} [stateDir]
 * @property {boolean} [verbose]
 */

/**
 * Database kind of a YUZU_DATABASE value (spec 15.2): mysql://, postgres://, else SQLite files.
 * @param {string|undefined} url
 * @returns {'sqlite'|'mysql'|'postgres'}
 */
export function databaseKind(url) {
  if (url && /^(mysql|mariadb):\/\//i.test(url)) {
    return 'mysql';
  }
  if (url && /^postgres(ql)?:\/\//i.test(url)) {
    return 'postgres';
  }
  return 'sqlite';
}

/**
 * Starts the conformance server. Resolves once it listens.
 * @param {ServerOptions} [opts]
 * @returns {Promise<{ server: http.Server, port: number, url: string, close(): Promise<void> }>}
 */
export async function startConformanceServer(opts = {}) {
  const kind = databaseKind(opts.database);
  const ownState = !opts.stateDir;
  const stateDir = opts.stateDir ? resolvePath(opts.stateDir) : mkdtempSync(join(tmpdir(), 'yuzu-conformance-node-'));
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const verbose = opts.verbose === true;
  const setupCode = await (await Crypto.create(CONFORMANCE_SECRET)).setupCode();

  /** @type {Map<string, Instance>} */
  const instances = new Map();

  /** @type {import('../src/store/database.js').Database|null} a prefix-less handle for dropping instance tables */
  let maintenance = null;
  const maintenanceDb = async () => {
    if (maintenance === null) {
      maintenance = kind === 'mysql'
        ? await mysql(/** @type {string} */ (opts.database), { prefix: '', connectionLimit: 2 })
        : await postgres(/** @type {string} */ (opts.database), { prefix: '', max: 2 });
    }
    return maintenance;
  };

  /** @param {string} id */
  const sqliteFile = (id) => join(stateDir, id + '.sqlite');

  /**
   * Opens the instance's database with its own prefix (shared databases) or file (SQLite).
   * @param {string} id
   */
  async function openDatabase(id) {
    if (kind === 'sqlite') {
      return sqlite(sqliteFile(id));
    }
    const prefix = await instancePrefix(id);
    return kind === 'mysql'
      ? mysql(/** @type {string} */ (opts.database), { prefix, connectionLimit: 3 })
      : postgres(/** @type {string} */ (opts.database), { prefix, max: 3 });
  }

  /**
   * Deletes everything an instance stored.
   * @param {string} id
   */
  async function wipe(id) {
    if (kind === 'sqlite') {
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        rmSync(sqliteFile(id) + suffix, { force: true });
      }
      return;
    }
    const db = await maintenanceDb();
    const prefix = await instancePrefix(id);
    const like = prefix.replace(/_/g, '\\_') + '%';
    /** @type {Record<string, unknown>[]} */
    const rows = kind === 'mysql'
      ? await db.all("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name LIKE ?", [like])
      : await db.all("SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE ?", [like]);
    let left = rows.map((r) => String(r.name ?? r.NAME)).filter((n) => /^[A-Za-z0-9_]+$/.test(n) && n.startsWith(prefix));
    // Foreign keys: drop in passes until every table is gone (Postgres: CASCADE does it at once)
    for (let pass = 0; left.length > 0 && pass < 10; pass++) {
      /** @type {string[]} */
      const failed = [];
      for (const name of left) {
        try {
          await db.run(kind === 'mysql' ? 'DROP TABLE IF EXISTS `' + name + '`' : 'DROP TABLE IF EXISTS "' + name + '" CASCADE');
        } catch {
          failed.push(name);
        }
      }
      left = failed;
    }
    if (left.length > 0) {
      throw new Error('could not drop the tables of instance ' + id);
    }
  }

  /**
   * The fake transport of one instance: fixture answers, every request logged.
   * @param {Instance} inst
   * @returns {import('../src/http/transport.js').Transport}
   */
  function transportFor(inst) {
    return {
      async send(/** @type {OutRequest} */ req) {
        const a = fakeExchange({ method: req.method, url: req.url, headers: req.headers ?? {}, body: req.body ?? null, maxBytes: req.maxBytes });
        inst.outbound.push(a.log);
        /** @type {OutResponse & { bytes?: Uint8Array }} */
        const res = { status: a.status, headers: a.headers, body: a.body, error: null, timedOut: false };
        if (req.method === 'GET') {
          res.bytes = a.bytes;
        }
        return res;
      },
    };
  }

  /**
   * @param {Instance} inst
   * @param {'error'|'warn'|'info'} level
   * @param {string} message
   */
  function log(inst, level, message) {
    if (verbose || level === 'error') {
      process.stderr.write(`[${inst.id}] ${level}: ${message}\n`);
    }
  }

  /**
   * The instance's app (built on first use or after it was closed as idle).
   * @param {Instance} inst
   */
  function ensureOpen(inst) {
    if (inst.open !== null) {
      return Promise.resolve(inst.open);
    }
    inst.opening ??= (async () => {
      const runtime = nodeRuntime({
        transport: transportFor(inst),
        resolve: async () => [CONFORMANCE_PUBLIC_IP],
        env: Object.freeze({}), // no YUZU_DEV, no provider keys from the environment
        log: (level, message) => log(inst, level, message),
      });
      const app = createYuzu({
        secret: CONFORMANCE_SECRET,
        database: await openDatabase(inst.id),
        runtime,
        config: /** @type {Record<string, unknown>} */ (mergeConfig(defaultConfig(), inst.config)),
        dev: false,
        mailer: async () => true,
        webhookResolver: () => [CONFORMANCE_PUBLIC_IP],
        crawlResolver: () => [CONFORMANCE_PUBLIC_IP],
        publicPath: PUBLIC_PATH,
        adminPath: ADMIN_PATH,
      });
      const listener = createRequestListener(app, {
        fallthrough: (_req, res) => {
          writeJson(res, 404, { ok: false, error: 'not_found' });
        },
        log: (level, message) => log(inst, level, message),
      });
      inst.open = { app, listener };
      return inst.open;
    })();
    const p = inst.opening;
    p.then(() => {
      inst.opening = null;
    }, () => {
      inst.opening = null;
    });
    return p;
  }

  /** @param {Instance} inst */
  async function closeInstance(inst) {
    if (inst.opening !== null) {
      await inst.opening.catch(() => null);
    }
    const open = inst.open;
    inst.open = null;
    if (open !== null) {
      await open.app.close().catch(() => undefined);
    }
  }

  /** Closes the least recently used idle apps above MAX_OPEN. */
  function trim() {
    const open = [...instances.values()].filter((i) => i.open !== null && i.busy === 0).sort((a, b) => a.used - b.used);
    const total = [...instances.values()].filter((i) => i.open !== null).length;
    for (let n = total; n > MAX_OPEN && open.length > 0; n--) {
      const victim = /** @type {Instance} */ (open.shift());
      closeInstance(victim).catch(() => undefined);
    }
  }

  /**
   * POST reset: a new, empty database with the schema; host config; keys saved as panel keys.
   * @param {string} id
   * @param {unknown} body
   */
  async function reset(id, body) {
    const old = instances.get(id);
    if (old !== undefined) {
      instances.delete(id);
      await closeInstance(old);
    }
    await wipe(id);
    const state = resetState(body);
    /** @type {Instance} */
    const inst = { id, config: state.config, outbound: [], open: null, opening: null, busy: 1, used: Date.now() };
    instances.set(id, inst);
    try {
      const { app } = await ensureOpen(inst);
      await app.install();
      const yuzu = await app.scope();
      for (const [provider, fields] of Object.entries(state.keys)) {
        for (const [field, value] of Object.entries(fields)) {
          await yuzu.settings().saveKey(provider, field, value);
        }
      }
      inst.outbound = [];
    } catch (e) {
      instances.delete(id);
      await closeInstance(inst);
      throw e;
    } finally {
      inst.busy--;
    }
    trim();
    return { ok: true, instance: id, setup_code: setupCode, public_api: PUBLIC_PATH, admin: ADMIN_PATH };
  }

  /**
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   */
  async function handle(req, res) {
    const target = req.url ?? '/';
    const q = target.search(/[?#]/);
    const path = q === -1 ? target : target.slice(0, q);
    const header = req.headers['x-yuzu-test-instance'];
    const id = typeof header === 'string' ? header : 'default';
    if (!INSTANCE_PATTERN.test(id)) {
      req.resume();
      writeJson(res, 400, { ok: false, error: 'bad_instance' });
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();

    if (path.startsWith(CONTROL_PATH)) {
      const body = await readBody(req);
      if (path === CONTROL_PATH + 'reset' && method === 'POST') {
        /** @type {unknown} */
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {
          json = null;
        }
        writeJson(res, 200, await reset(id, json));
        return;
      }
      const inst = instances.get(id);
      if (path === CONTROL_PATH + 'outbound' && method === 'GET') {
        writeJson(res, 200, { ok: true, requests: inst?.outbound ?? [] });
        return;
      }
      if (path === CONTROL_PATH + 'outbound' && method === 'DELETE') {
        if (inst !== undefined) {
          inst.outbound = [];
        }
        writeJson(res, 200, { ok: true });
        return;
      }
      writeJson(res, 404, { ok: false, error: 'not_found' });
      return;
    }

    const inst = instances.get(id);
    if (inst === undefined) {
      req.resume();
      writeJson(res, 409, NOT_RESET);
      return;
    }
    inst.busy++;
    inst.used = Date.now();
    res.once('close', () => {
      inst.busy--;
      inst.used = Date.now();
    });
    const { listener } = await ensureOpen(inst);
    listener(req, res);
    trim();
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      process.stderr.write(`conformance server: ${e instanceof Error ? e.stack : String(e)}\n`);
      if (!res.headersSent) {
        writeJson(res, 500, { ok: false, error: 'server_error' });
      } else {
        res.destroy();
      }
    });
  });
  server.keepAliveTimeout = 5000;

  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(opts.port ?? 8798, opts.host ?? '127.0.0.1', () => {
      server.off('error', fail);
      done(undefined);
    });
  });
  const address = server.address();
  const port = address !== null && typeof address === 'object' ? address.port : (opts.port ?? 8798);
  const host = opts.host ?? '127.0.0.1';

  return {
    server,
    port,
    url: `http://${host.includes(':') ? `[${host}]` : host}:${port}${PUBLIC_PATH}`,
    async close() {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      for (const inst of instances.values()) {
        await closeInstance(inst);
      }
      instances.clear();
      if (maintenance !== null) {
        await /** @type {import('../src/store/database.js').Database} */ (maintenance).close().catch(() => undefined);
      }
      if (ownState) {
        rmSync(stateDir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function writeJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

/**
 * The request body as text (control routes only; their bodies are small).
 * @param {http.IncomingMessage} req
 * @returns {Promise<string>}
 */
function readBody(req) {
  return new Promise((done, fail) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= 1_048_576) {
        chunks.push(c);
      }
    });
    req.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

/**
 * @param {string[]} argv
 * @returns {{ port?: number, host?: string }}
 */
function parseArgs(argv) {
  /** @type {{ port?: number, host?: string }} */
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(port|host)(?:=(.*))?$/.exec(argv[i]);
    if (m === null) {
      throw new Error(`unknown argument ${argv[i]} (use --port N, --host H)`);
    }
    const value = m[2] ?? argv[++i];
    if (value === undefined) {
      throw new Error(`--${m[1]} needs a value`);
    }
    if (m[1] === 'port') {
      out.port = Number(value);
      if (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535) {
        throw new Error('--port must be 0-65535');
      }
    } else {
      out.host = value;
    }
  }
  return out;
}

function invokedDirectly() {
  try {
    return process.argv[1] !== undefined && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const args = parseArgs(process.argv.slice(2));
  const envPort = process.env.YUZU_CONFORMANCE_PORT ? Number(process.env.YUZU_CONFORMANCE_PORT) : undefined;
  const started = await startConformanceServer({
    port: args.port ?? envPort ?? 8798,
    host: args.host ?? '127.0.0.1',
    database: process.env.YUZU_DATABASE || undefined,
    stateDir: process.env.YUZU_CONFORMANCE_STATE || undefined,
    verbose: process.env.YUZU_CONFORMANCE_VERBOSE === '1',
  });
  process.stderr.write(`Yuzu conformance server (Node core, ${databaseKind(process.env.YUZU_DATABASE)}) on ${started.url}\n`);
  const stop = () => {
    started.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

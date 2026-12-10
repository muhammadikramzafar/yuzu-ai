// @ts-check
/**
 * The admin API across cores (package N6), with the same secret on one database:
 * (a) an admin session made on PHP (POST api/setup) works on the Node admin API (session,
 *     CSRF-protected writes), and a session made on Node (POST api/login) works on PHP;
 * (b) every GET route of spec/admin-api.md, and the main error answers, give the same status, the
 *     same JSON shape (key order and value types, recursively) and, where nothing depends on the
 *     clock, the same values in both cores;
 * (c) the shell, admin.js, admin.css and the fonts are byte-identical with the same headers and
 *     ETags.
 * On SQLite always (when PHP is found) and on MySQL/MariaDB with YUZU_TEST_MYSQL.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { NO_PHP, mysqlConfig, phpAvailable, runPhp } from './support.js';
import { fakeTransport, fileResources, testRuntime } from '../support.js';
import { dropTables } from '../store-support.js';
import { sqlite } from '../../src/runtime/node/sqlite.js';
import { mysql } from '../../src/runtime/node/mysql.js';
import { createYuzu } from '../../src/app.js';
import { YuzuRequest } from '../../src/http/request.js';

const SECRET = 'c0f0e2a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d';
const PASSWORD = 'interop-password-1';
const HOST = 'admin.test';
const ORIGIN = 'http://admin.test';
const CONFIG = { site: { name: 'Interop', url: 'https://example.ae' }, leads: { notify_email: 'owner@example.ae' } };
const skipPhp = phpAvailable() ? false : NO_PHP;
const mysqlCfg = mysqlConfig();
const skipMysql = skipPhp || (mysqlCfg === null ? 'set YUZU_TEST_MYSQL=mysql://… to run the MySQL interop test' : (phpAvailable(['pdo_mysql', 'openssl', 'mbstring']) ? false : 'PHP without pdo_mysql'));

/**
 * @typedef {object} Req
 * @property {string} method
 * @property {string} path
 * @property {Record<string, string>} [headers]
 * @property {string} [body]
 * @property {string} [ip]
 * @property {boolean} [https]
 */

/**
 * @typedef {object} Res
 * @property {number} status
 * @property {[string, string][]} headers
 * @property {Uint8Array} body
 * @property {any} data
 */

/** @param {Uint8Array} body */
function parse(body) {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

/**
 * @param {{ sqlite: string } | { mysql: object }} db
 * @param {string} prefix
 * @param {(Req|{ op: string })[]} requests
 * @returns {any[]}
 */
function php(db, prefix, requests) {
  return runPhp('admin.php', { secret: SECRET, db, prefix, config: CONFIG, requests }).map((/** @type {any} */ r) => {
    if (r.status === undefined) {
      return r;
    }
    const body = new Uint8Array(Buffer.from(r.body_b64, 'base64'));
    return { status: r.status, headers: r.headers, body, data: parse(body) };
  });
}

/**
 * @param {import('../../src/app.js').YuzuApp} app
 * @param {Req} r
 * @returns {Promise<Res>}
 */
async function node(app, r) {
  const res = await app.admin(new YuzuRequest({
    method: r.method, path: r.path, headers: r.headers ?? {}, body: r.body ?? '', ip: r.ip ?? '203.0.113.9', https: r.https ?? false,
  }));
  const body = typeof res.body === 'string' ? new TextEncoder().encode(res.body) : res.body;
  return { status: res.status, headers: Object.entries(res.headers), body, data: parse(body) };
}

/**
 * @param {string} method
 * @param {string} path
 * @param {{ cookie?: string, csrf?: string, body?: unknown, ip?: string }} [o]
 * @returns {Req}
 */
function req(method, path, o = {}) {
  /** @type {Record<string, string>} */
  const headers = { host: HOST, 'content-type': 'application/json' };
  if (method !== 'GET') {
    headers.origin = ORIGIN;
  }
  if (o.cookie) {
    headers.cookie = o.cookie;
  }
  if (o.csrf) {
    headers['x-yuzu-csrf'] = o.csrf;
  }
  return { method, path, headers, body: o.body !== undefined ? JSON.stringify(o.body) : '', ip: o.ip ?? '203.0.113.9' };
}

/** @param {Res} r */
function cookieOf(r) {
  const h = r.headers.find(([n]) => n.toLowerCase() === 'set-cookie');
  assert.ok(h, 'a Set-Cookie header');
  return h[1].split(';')[0];
}

/**
 * The JSON shape: key order and value types, recursively (lists by every element).
 * @param {unknown} v
 * @returns {unknown}
 */
function shape(v) {
  if (v === null) {
    return 'null';
  }
  if (Array.isArray(v)) {
    return v.map(shape);
  }
  if (typeof v === 'object') {
    return Object.entries(/** @type {object} */ (v)).map(([k, x]) => [k, shape(x)]);
  }
  return typeof v;
}

/**
 * @param {import('../../src/store/database.js').Database} database
 * @returns {import('../../src/app.js').YuzuApp}
 */
function nodeApp(database) {
  const runtime = testRuntime({ resources: fileResources(), now: Date.now(), transport: fakeTransport({ status: 0, error: 'offline' }) });
  return createYuzu({ secret: SECRET, database, runtime, config: CONFIG, crawlResolver: () => ['93.184.215.14'] });
}

/** Values that depend on the clock at the time of the request. */
const CLOCKED = new Set(['overview', 'ai', 'usage']);

/**
 * @param {import('../../src/store/database.js').Database} database
 * @param {{ sqlite: string } | { mysql: object }} phpDb
 * @param {string} prefix
 */
async function scenario(database, phpDb, prefix) {
  const [installed, { code }] = php(phpDb, prefix, [{ op: 'install' }, { op: 'setup_code' }]);
  assert.ok(installed.version >= 5);
  const app = nodeApp(database);

  // (a) PHP session → Node
  const [setup] = php(phpDb, prefix, [req('POST', '/api/setup', { body: { code, password: PASSWORD } })]);
  assert.equal(setup.status, 200);
  const phpCookie = cookieOf(setup);
  const phpCsrf = setup.data.csrf;
  let r = await node(app, req('GET', '/api/session', { cookie: phpCookie }));
  assert.equal(r.data.authenticated, true, 'a PHP session is valid on Node');
  assert.equal(r.data.csrf, phpCsrf, 'same CSRF token');
  r = await node(app, req('PUT', '/api/settings', { cookie: phpCookie, csrf: phpCsrf, body: { assistant: { name: 'Nodey' } } }));
  assert.equal(r.status, 200, 'a Node write with the PHP session and CSRF');
  r = await node(app, req('PUT', '/api/settings', { cookie: phpCookie, body: { assistant: { name: 'X' } } }));
  assert.equal(r.status, 403, 'no CSRF: refused');
  r = await node(app, req('POST', '/api/facts', { cookie: phpCookie, csrf: phpCsrf, body: { topic: 'Opening hours', fact: 'We open 9 to 6.', url: 'https://example.ae/hours' } }));
  assert.equal(r.status, 200);

  // Node session → PHP
  r = await node(app, req('POST', '/api/login', { body: { password: PASSWORD }, ip: '203.0.113.10' }));
  assert.equal(r.status, 200);
  const nodeCookie = cookieOf(r);
  const nodeCsrf = r.data.csrf;
  const [phpSession, phpWrite, phpSettings] = php(phpDb, prefix, [
    req('GET', '/api/session', { cookie: nodeCookie }),
    req('PUT', '/api/facts/1', { cookie: nodeCookie, csrf: nodeCsrf, body: { always: true } }),
    req('GET', '/api/settings', { cookie: nodeCookie }),
  ]);
  assert.equal(phpSession.data.authenticated, true, 'a Node session is valid on PHP');
  assert.equal(phpSession.data.csrf, nodeCsrf);
  assert.equal(phpWrite.status, 200, 'a PHP write with the Node session and CSRF');
  assert.equal(phpWrite.data.fact.always, true);
  assert.equal(phpSettings.data.settings.assistant.name, 'Nodey', 'PHP reads what Node saved');

  // (b) every route: same status, shape and (unclocked) values
  const c = { cookie: nodeCookie, csrf: nodeCsrf };
  /** @type {[string, Req][]} */
  const cases = [
    ['session', req('GET', '/api/session', c)],
    ['session (none)', req('GET', '/api/session')],
    ['overview', req('GET', '/api/overview', c)],
    ['keys', req('GET', '/api/keys', c)],
    ['ai', req('GET', '/api/ai', c)],
    ['settings', req('GET', '/api/settings', c)],
    ['facts', req('GET', '/api/facts', c)],
    ['knowledge', req('GET', '/api/knowledge', c)],
    ['conversations', req('GET', '/api/conversations', c)],
    ['conversation 404', req('GET', '/api/conversations/999', c)],
    ['unanswered', req('GET', '/api/unanswered?days=7', c)],
    ['usage', req('GET', '/api/usage?days=3', c)],
    ['leads', req('GET', '/api/leads?status=new', c)],
    ['leads bad status', req('GET', '/api/leads?status=x', c)],
    ['packs', req('GET', '/api/packs', c)],
    ['policy', req('GET', '/api/privacy/policy-text', c)],
    ['privacy find', req('POST', '/api/privacy/find', { ...c, body: { email: 'sara@example.com' } })],
    ['privacy find invalid', req('POST', '/api/privacy/find', { ...c, body: {} })],
    ['models', req('POST', '/api/keys/models', { ...c, body: { provider: 'openai' } })],
    ['key test no key', req('POST', '/api/keys/test', { ...c, body: { provider: 'anthropic' } })],
    ['save key invalid', req('PUT', '/api/keys', { ...c, body: { provider: 'groq', field: 'key', value: 'a b' } })],
    ['ai invalid', req('PUT', '/api/ai', { ...c, body: { mode: 'x', budget: { monthly_usd: -1 }, paid_confirmed: true } })],
    ['ai confirm', req('PUT', '/api/ai', { ...c, body: { mode: 'free_first', budget: { monthly_usd: 5 } } })],
    ['chain invalid', req('PUT', '/api/ai/chain', { ...c, body: { chain: [{ provider: 'nope', model: 'm' }] } })],
    ['settings invalid', req('PUT', '/api/settings', { ...c, body: { site: { url: 'ftp://x' }, ai: {}, nope: 1 } })],
    ['fact invalid', req('POST', '/api/facts', { ...c, body: { topic: '', lang: 'fr' } })],
    ['search invalid', req('POST', '/api/knowledge/search', { ...c, body: { query: '' } })],
    ['crawl invalid', req('POST', '/api/knowledge/crawl', { ...c, body: { max_pages: 0 } })],
    ['unauthorized', req('GET', '/api/overview')],
    ['forbidden', req('PUT', '/api/settings', { cookie: nodeCookie, body: {} })],
    ['not found', req('GET', '/api/nope', c)],
    ['method', req('DELETE', '/api/settings', c)],
    ['erase unconfirmed', req('POST', '/api/privacy/erase', { ...c, body: { email: 'sara@example.com' } })],
  ];
  const phpAnswers = php(phpDb, prefix, cases.map(([, x]) => x));
  for (const [i, [name, x]] of cases.entries()) {
    const n = await node(app, x);
    const p = phpAnswers[i];
    assert.equal(n.status, p.status, name + ': status');
    assert.deepEqual(n.headers.find(([h]) => h === 'Allow') ?? null, p.headers.find((/** @type {[string, string]} */ [h]) => h === 'Allow') ?? null, name + ': Allow');
    assert.notEqual(n.data, null, name + ': JSON');
    assert.deepEqual(shape(n.data), shape(p.data), name + ': shape and key order');
    if (!CLOCKED.has(name)) {
      assert.deepEqual(n.data, p.data, name + ': values');
    }
  }

  // (c) shell and assets
  const assets = ['/', '/admin.js', '/admin.css', '/fonts/archivo-latin.woff2', '/fonts/space-grotesk-latin.woff2', '/fonts/jetbrains-mono-latin.woff2', '/fonts/..%2Fadmin.js', '/fonts/nope.woff2'];
  const phpAssets = php(phpDb, prefix, assets.map((path) => req('GET', path)));
  for (const [i, path] of assets.entries()) {
    const n = await node(app, req('GET', path));
    const p = phpAssets[i];
    assert.equal(n.status, p.status, path + ': status');
    assert.deepEqual(n.headers, p.headers, path + ': headers in order');
    assert.deepEqual(n.body, p.body, path + ': bytes');
  }
}

test('admin interop [sqlite]: sessions both ways, routes and assets equal', { skip: skipPhp }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-admin-interop-'));
  const file = join(dir, 'yuzu.sqlite');
  const db = await sqlite(file);
  try {
    await scenario(db, { sqlite: file }, 'yuzu_');
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('admin interop [mysql]: sessions both ways, routes and assets equal', { skip: skipMysql }, async () => {
  const cfg = /** @type {NonNullable<typeof mysqlCfg>} */ (mysqlCfg);
  const prefix = 'ai' + randomBytes(4).toString('hex') + '_';
  const db = await mysql(cfg.url, { prefix });
  try {
    await scenario(db, { mysql: cfg.php }, prefix);
  } finally {
    await dropTables(db, prefix).catch(() => {});
    await db.close();
  }
});

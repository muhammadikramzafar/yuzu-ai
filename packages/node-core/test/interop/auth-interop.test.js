// @ts-check
/**
 * Admin login across the cores on one database (spec/v0.3.md 8.3 items 3 and 4, auth part; jobs
 * db-sqlite and db-mysql of interop.yml). The PHP core installs the database and runs its own
 * PasswordAuth (test/interop/auth.php); Node's PasswordAuth reads and writes the same rows through
 * PHP Store's SQL (support.js), with the same secret:
 *
 * - a cookie PHP issues logs in on Node, with the same CSRF token, and the other way round;
 * - a password set on either core logs in on the other (bcrypt both ways);
 * - a password change or a logout on one core ends the session on the other;
 * - failed logins on both cores count towards one per-address limit and one global backoff;
 * - the setup code is the same, and a panel claimed on Node is seen as claimed by PHP.
 *
 * SQLite always runs (when PHP is available); MySQL/MariaDB runs with YUZU_TEST_MYSQL.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PasswordAuth } from '../../src/admin/password-auth.js';
import { YuzuRequest } from '../../src/http/request.js';
import { Crypto } from '../../src/support/crypto.js';
import { needsRehash } from '../../src/support/bcrypt.js';
import { phpAvailable, runPhp, NO_PHP, mysqlConfig, sqliteRunner, mysqlRunner, sqlAuthStore } from './support.js';

const SECRET = Crypto.generateSecret();
const PASSWORD = 'interop password 1';
const ADMIN_PATH = '/yuzu-admin/';

/**
 * @param {{ cookie?: string|null, csrf?: string|null, ip?: string }} [o]
 */
function req(o = {}) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (o.cookie) {
    headers.cookie = 'other=1; yuzu_admin=' + o.cookie;
  }
  if (o.csrf) {
    headers['x-yuzu-csrf'] = o.csrf;
  }
  return new YuzuRequest({ method: 'POST', path: '/api/x', headers, ip: o.ip ?? '10.0.0.1' });
}

/**
 * The databases to run on: a SQLite file, and MySQL when configured.
 * @returns {{ name: string, skip: string|false, open: () => Promise<{ php: object, runner: import('./support.js').SqlRunner, prefix: string, cleanup: () => Promise<void> }> }[]}
 */
function targets() {
  const hasPhp = phpAvailable();
  const mysql = mysqlConfig();
  return [
    {
      name: 'sqlite',
      skip: hasPhp ? false : NO_PHP,
      async open() {
        const dir = mkdtempSync(join(tmpdir(), 'yuzu-interop-'));
        const file = join(dir, 'yuzu.sqlite');
        const prefix = 'yuzu_';
        runPhp('auth.php', { secret: SECRET, db: { sqlite: file }, prefix, ops: [{ op: 'install' }] });
        const runner = sqliteRunner(file);
        return { php: { sqlite: file }, runner, prefix, cleanup: async () => { await runner.close(); rmSync(dir, { recursive: true, force: true }); } };
      },
    },
    {
      name: 'mysql',
      skip: !hasPhp ? NO_PHP : !phpAvailable(['pdo_mysql', 'openssl', 'mbstring']) ? 'PHP without pdo_mysql' : mysql === null ? 'YUZU_TEST_MYSQL not set' : false,
      async open() {
        const cfg = /** @type {NonNullable<ReturnType<typeof mysqlConfig>>} */ (mysql);
        const prefix = 'i' + Math.random().toString(16).slice(2, 10) + '_';
        runPhp('auth.php', { secret: SECRET, db: { mysql: cfg.php }, prefix, ops: [{ op: 'install' }] });
        const runner = await mysqlRunner(cfg.url);
        return {
          php: { mysql: cfg.php },
          runner,
          prefix,
          cleanup: async () => {
            try {
              const tables = await runner.all('SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name LIKE ?', [prefix.replace('_', '\\_') + '%']);
              await runner.run('SET FOREIGN_KEY_CHECKS = 0', []);
              for (const row of tables) {
                await runner.run(`DROP TABLE IF EXISTS \`${String(row.t)}\``, []);
              }
              await runner.run('SET FOREIGN_KEY_CHECKS = 1', []);
            } finally {
              await runner.close();
            }
          },
        };
      },
    },
  ];
}

for (const target of targets()) {
  describe(`admin auth across cores (${target.name})`, { skip: target.skip }, () => {
    /** @type {Awaited<ReturnType<typeof target.open>>} */
    let db;
    /** @type {PasswordAuth} */
    let node;
    /** @type {import('../../src/admin/password-auth.js').AuthStore} */
    let store;
    /** @type {Crypto} */
    let crypto;
    /** @param {object[]} ops */
    const php = (ops) => runPhp('auth.php', { secret: SECRET, db: db.php, prefix: db.prefix, admin_path: ADMIN_PATH, ops });

    before(async () => {
      db = await target.open();
      crypto = await Crypto.create(SECRET);
      store = sqlAuthStore(db.runner, db.prefix);
      node = new PasswordAuth(store, crypto, ADMIN_PATH);
    });
    after(async () => {
      await db?.cleanup();
    });

    test('the setup code is the same; PHP claims the panel and Node accepts its cookie and CSRF', async () => {
      const [{ code }, session0] = php([{ op: 'setup_code' }, { op: 'session' }]);
      assert.equal(code, await crypto.setupCode());
      assert.equal(session0.setup_needed, true);
      assert.equal(await node.setupNeeded(), true);

      const [claimed] = php([{ op: 'setup', code: code.toLowerCase(), password: PASSWORD, ip: '10.0.0.1' }]);
      assert.equal(claimed.error, null);
      assert.equal(await node.setupNeeded(), false);
      assert.equal(claimed.cookie, `yuzu_admin=${claimed.value}; Path=/yuzu-admin; Max-Age=43200; HttpOnly; SameSite=Strict`);

      const cookie = claimed.value;
      assert.equal(await node.user(req({ cookie })), 'admin', 'PHP cookie accepted by Node');
      const [phpSession] = php([{ op: 'session', cookie }]);
      assert.equal(phpSession.user, 'admin');
      assert.equal(await node.csrfToken(req({ cookie })), phpSession.csrf, 'same CSRF token');
      assert.equal(await node.csrfValid(req({ cookie, csrf: phpSession.csrf })), true);
      assert.equal((await node.setup(req(), code, 'another password')).error, 'setup_done');
    });

    test('Node logs in with the password PHP set; PHP accepts Node\'s cookie and CSRF', async () => {
      const r = await node.login(req({ ip: '10.0.0.2' }), PASSWORD);
      assert.equal(r.error, null);
      const cookie = /** @type {string} */ (r.value);
      const csrf = await node.csrfToken(req({ cookie }));
      const [phpSession] = php([{ op: 'session', cookie, csrf }]);
      assert.equal(phpSession.user, 'admin', 'Node cookie accepted by PHP');
      assert.equal(phpSession.csrf, csrf);
      assert.equal(phpSession.csrf_valid, true);
      const [forged] = php([{ op: 'session', cookie: cookie.slice(0, -1) + (cookie.endsWith('0') ? '1' : '0') }]);
      assert.equal(forged.user, null);
    });

    test('a password changed on Node logs in on PHP; old sessions end on both cores', async () => {
      const [phpLogin] = php([{ op: 'login', password: PASSWORD, ip: '10.0.0.3' }]);
      const phpCookie = phpLogin.value;
      const mine = /** @type {string} */ ((await node.login(req({ ip: '10.0.0.4' }), PASSWORD)).value);

      const changed = await node.changePassword(req({ cookie: mine, ip: '10.0.0.4' }), PASSWORD, 'changed on node 2');
      assert.equal(changed.error, null);
      const stored = /** @type {string} */ (await store.setting('secret.admin_password'));
      assert.match(stored, /^\$2y\$10\$/);

      const [oldOnPhp, mineOnPhp, oldPassword, newPassword] = php([
        { op: 'session', cookie: phpCookie },
        { op: 'session', cookie: changed.value },
        { op: 'login', password: PASSWORD, ip: '10.0.0.5' },
        { op: 'login', password: 'changed on node 2', ip: '10.0.0.5' },
      ]);
      assert.equal(oldOnPhp.user, null, 'PHP session ended by the change on Node');
      assert.equal(mineOnPhp.user, 'admin', 'the changing session goes on, on PHP too');
      assert.equal(oldPassword.error, 'wrong_password');
      assert.equal(newPassword.error, null, 'PHP verifies the bcrypt hash Node wrote');
      assert.equal(await node.user(req({ cookie: phpCookie })), null);
    });

    test('a password changed on PHP logs in on Node; a logout on one core ends the session on the other', async () => {
      const mine = /** @type {string} */ ((await node.login(req({ ip: '10.0.0.6' }), 'changed on node 2')).value);
      const [phpLogin] = php([{ op: 'login', password: 'changed on node 2', ip: '10.0.0.7' }]);
      const [changed] = php([{ op: 'change', cookie: phpLogin.value, current: 'changed on node 2', password: 'changed on php 3', ip: '10.0.0.7' }]);
      assert.equal(changed.error, null);
      assert.equal(await node.user(req({ cookie: mine })), null, 'Node session ended by the change on PHP');
      assert.equal(await node.user(req({ cookie: changed.value })), 'admin');
      const again = await node.login(req({ ip: '10.0.0.6' }), 'changed on php 3');
      assert.equal(again.error, null, 'Node verifies the hash PHP wrote');
      const hashAfter = /** @type {string} */ (await store.setting('secret.admin_password'));
      assert.equal(needsRehash(hashAfter), false);

      // logout on PHP → refused by Node; logout on Node → refused by PHP
      php([{ op: 'logout', cookie: again.value }]);
      assert.equal(await node.user(req({ cookie: /** @type {string} */ (again.value) })), null);
      await node.logout(req({ cookie: changed.value }));
      const [afterLogout] = php([{ op: 'session', cookie: changed.value }]);
      assert.equal(afterLogout.user, null);
    });

    test('failed logins on both cores share one per-address limit and one global count', async () => {
      const ip = '198.51.100.23';
      const [before0] = php([{ op: 'state', name: 'admin_login:all' }]);
      const globalBefore = Number(before0.value ?? 0);

      const phpFails = php([1, 2, 3].map(() => ({ op: 'login', password: 'wrong wrong wrong', ip })));
      assert.deepEqual(phpFails.map((/** @type {any} */ r) => r.error), ['wrong_password', 'wrong_password', 'wrong_password']);
      assert.equal((await node.login(req({ ip: '::ffff:' + ip }), 'wrong wrong wrong')).error, 'wrong_password', 'mapped form, same counter');
      assert.equal((await node.login(req({ ip }), 'wrong wrong wrong')).error, 'wrong_password');

      assert.equal((await node.login(req({ ip }), 'changed on php 3')).error, 'rate_limited', 'five failures across cores');
      const [phpLimited, phpRetry, hashed] = php([
        { op: 'login', password: 'changed on php 3', ip },
        { op: 'retry_after', ip },
        { op: 'hash_ip', ip },
      ]);
      assert.equal(phpLimited.error, 'rate_limited');
      assert.equal(hashed.hex, await crypto.hashIp(ip));
      assert.equal(hashed.hex, await crypto.hashIp('::ffff:' + ip));
      const nodeRetry = await node.retryAfter(req({ ip }));
      assert.ok(Math.abs(nodeRetry - phpRetry.seconds) <= 1, `${nodeRetry} vs ${phpRetry.seconds}`);
      assert.ok(nodeRetry > 0 && nodeRetry <= 900);

      const [after1] = php([{ op: 'state', name: 'admin_login:all' }]);
      assert.equal(Number(after1.value), globalBefore + 5, 'the global count adds up across cores');
      assert.equal(await store.state('admin_login:all'), after1.value);
    });

    test('the global backoff set by one core holds on the other', async () => {
      const now = Math.floor(Date.now() / 1000);
      php([
        { op: 'set_state', name: 'admin_login:all', value: '70', ttl: 900 },
        { op: 'set_state', name: 'admin_login:all_last', value: String(now), ttl: 900 },
      ]);
      const nodeWait = await node.globalRetryAfter();
      const [phpWait] = php([{ op: 'global_retry_after' }]);
      assert.ok(nodeWait >= 3 && nodeWait <= 4, String(nodeWait));
      assert.ok(Math.abs(nodeWait - phpWait.seconds) <= 1);
      assert.equal((await node.login(req({ ip: '10.0.9.9' }), 'changed on php 3')).error, 'rate_limited');

      await store.setState('admin_login:all', '500', 900);
      await store.setState('admin_login:all_last', String(Math.floor(Date.now() / 1000)), 900);
      const [phpWait2, phpLogin] = php([{ op: 'global_retry_after' }, { op: 'login', password: 'changed on php 3', ip: '10.0.9.8' }]);
      assert.ok(phpWait2.seconds >= 29 && phpWait2.seconds <= 30, String(phpWait2.seconds));
      assert.equal(phpLogin.error, 'rate_limited');

      await store.clearState('admin_login:all');
      const [phpOk] = php([{ op: 'login', password: 'changed on php 3', ip: '10.0.9.8' }]);
      assert.equal(phpOk.error, null);
    });
  });
}

describe('a panel claimed on Node (sqlite)', { skip: phpAvailable() ? false : NO_PHP }, () => {
  test('Node runs setup; PHP sees it claimed, logs in with the password and accepts Node\'s cookie', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yuzu-interop-'));
    const file = join(dir, 'yuzu.sqlite');
    try {
      const secret = Crypto.generateSecret();
      runPhp('auth.php', { secret, db: { sqlite: file }, ops: [{ op: 'install' }] });
      const runner = sqliteRunner(file);
      const crypto = await Crypto.create(secret);
      const node = new PasswordAuth(sqlAuthStore(runner, 'yuzu_'), crypto, ADMIN_PATH);
      const r = await node.setup(req(), await crypto.setupCode(), 'claimed on node 1');
      assert.equal(r.error, null);
      const csrf = await node.csrfToken(req({ cookie: r.value }));
      const out = runPhp('auth.php', {
        secret,
        db: { sqlite: file },
        admin_path: ADMIN_PATH,
        ops: [
          { op: 'session', cookie: r.value, csrf },
          { op: 'setup', code: await crypto.setupCode(), password: 'take it over 2', ip: '10.0.0.1' },
          { op: 'login', password: 'claimed on node 1', ip: '10.0.0.2' },
        ],
      });
      assert.equal(out[0].user, 'admin');
      assert.equal(out[0].csrf, csrf);
      assert.equal(out[0].csrf_valid, true);
      assert.equal(out[0].setup_needed, false);
      assert.equal(out[1].error, 'setup_done');
      assert.equal(out[2].error, null);
      assert.equal(await node.user(req({ cookie: out[2].value })), 'admin');
      await runner.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

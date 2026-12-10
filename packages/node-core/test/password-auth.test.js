// @ts-check
/**
 * PasswordAuth and CallbackAuth (spec/v0.3.md 8.2). Ports the auth tests of
 * packages/php-core/tests/AdminTest.php and the global backoff test of WebhookSecurityTest.php at the
 * Auth level (the HTTP routes are N6's), plus the session vectors of spec/fixtures/crypto.json.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PasswordAuth } from '../src/admin/password-auth.js';
import { CallbackAuth } from '../src/admin/callback-auth.js';
import { YuzuRequest } from '../src/http/request.js';
import { Crypto } from '../src/support/crypto.js';
import { crypt, verify, costOf } from '../src/support/bcrypt.js';
import { TEST_SECRET, loadFixture, testRuntime } from './support.js';

const PASSWORD = 'correct horse battery';
const V = loadFixture('crypto.json');

/**
 * An in-memory AuthStore on the runtime's clock, with PHP Store's semantics.
 * @param {{ now(): number }} rt
 */
function memoryStore(rt) {
  /** @type {Map<string, { value: string, expires: number }>} */
  const state = new Map();
  /** @type {Map<string, string>} */
  const settings = new Map();
  const time = () => Math.floor(rt.now() / 1000);
  /** @param {string} name */
  const live = (name) => {
    const row = state.get(name);
    return row !== undefined && row.expires > time() ? row : null;
  };
  /** @type {import('../src/admin/password-auth.js').AuthStore & { raw: typeof state, settingsMap: typeof settings }} */
  const store = {
    raw: state,
    settingsMap: settings,
    async state(name) {
      return live(name)?.value ?? null;
    },
    async stateExpiry(name) {
      return live(name)?.expires ?? null;
    },
    async setState(name, value, ttl) {
      state.set(name, { value, expires: time() + Math.max(1, ttl) });
    },
    async clearState(name) {
      state.delete(name);
    },
    async hit(name, windowSeconds) {
      const row = live(name);
      const count = Number(row?.value ?? 0) + 1;
      await store.setState(name, String(count), row !== null ? Math.max(1, row.expires - time()) : windowSeconds);
      return count;
    },
    async setting(name) {
      return settings.get(name) ?? null;
    },
    async saveSetting(name, value) {
      settings.set(name, value);
    },
  };
  return store;
}

/**
 * @param {{ secret?: string, path?: string }} [opts]
 */
async function setupAuth(opts = {}) {
  const rt = testRuntime();
  const store = memoryStore(rt);
  const crypto = await Crypto.create(opts.secret ?? TEST_SECRET);
  const auth = new PasswordAuth(store, crypto, opts.path ?? '/yuzu-admin/', rt);
  return { rt, store, crypto, auth };
}

/**
 * @param {{ cookie?: string|null, csrf?: string|null, ip?: string, https?: boolean, headers?: Record<string, string> }} [o]
 */
function req(o = {}) {
  /** @type {Record<string, string>} */
  const headers = { ...(o.headers ?? {}) };
  if (o.cookie) {
    headers.cookie = 'other=1; ' + o.cookie;
  }
  if (o.csrf) {
    headers['x-yuzu-csrf'] = o.csrf;
  }
  return new YuzuRequest({ method: 'POST', path: '/api/x', headers, ip: o.ip ?? '10.1.1.1', https: o.https ?? false });
}

/** "yuzu_admin=<value>" from a Set-Cookie header. */
const pair = (/** @type {string|null} */ header) => String(header).split(';')[0];

/** A logged-in setup: returns the cookie pair and CSRF token. */
async function loggedIn() {
  const ctx = await setupAuth();
  const r = await ctx.auth.setup(req(), await ctx.crypto.setupCode(), PASSWORD);
  assert.equal(r.error, null);
  const cookie = pair(r.cookie);
  const csrf = /** @type {string} */ (await ctx.auth.csrfToken(req({ cookie })));
  return { ...ctx, cookie, csrf };
}

// ------------------------------------------------------------------ ported from AdminTest.php

test('admin: setup code is derived from the secret and formatted XXXX-XXXX-XXXX', async () => {
  const c = await Crypto.create(TEST_SECRET);
  const code = await c.setupCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(await (await Crypto.create(TEST_SECRET)).setupCode(), code);
  assert.notEqual(await (await Crypto.create('z'.repeat(64))).setupCode(), code);
  assert.ok(await c.setupCodeMatches(code.replaceAll('-', ' ').toLowerCase()));
  assert.equal(await c.setupCodeMatches('AAAA-AAAA-AAAA'), false);
  assert.equal(await c.setupCodeMatches(''), false);
});

test('admin: setup with a wrong code, then the right one, then setup_done', async () => {
  const { auth, crypto, store } = await setupAuth();
  assert.equal(await auth.setupNeeded(), true);
  assert.equal(auth.mode(), 'password');
  assert.deepEqual(await auth.setup(req(), 'AAAA-BBBB-CCCC', PASSWORD), { error: 'wrong_code', cookie: null, value: null });
  assert.equal((await auth.setup(req(), await crypto.setupCode(), 'short')).error, 'invalid');

  const code = (await crypto.setupCode()).replaceAll('-', ' ').toLowerCase();
  const ok = await auth.setup(req(), code, PASSWORD);
  assert.equal(ok.error, null);
  const cookie = /** @type {string} */ (ok.cookie);
  assert.ok(cookie.startsWith('yuzu_admin=v1.'));
  assert.ok(cookie.includes('HttpOnly'));
  assert.ok(cookie.includes('SameSite=Strict'));
  assert.ok(cookie.includes('Path=/yuzu-admin;'));
  assert.ok(cookie.includes('Max-Age=43200'));
  assert.ok(!cookie.includes('Secure'), 'plain http');
  assert.equal(cookie, `yuzu_admin=${ok.value}; Path=/yuzu-admin; Max-Age=43200; HttpOnly; SameSite=Strict`);
  assert.match(String(ok.value), /^v1\.\d{1,12}\.[a-f0-9]{32}\.[a-f0-9]{64}$/);

  assert.equal((await auth.setup(req(), await crypto.setupCode(), 'another password')).error, 'setup_done');
  assert.equal(await auth.user(req({ cookie: pair(ok.cookie) })), 'admin');
  assert.equal(await auth.setupNeeded(), false);
  const hash = /** @type {string} */ (await store.setting('secret.admin_password'));
  assert.match(hash, /^\$2y\$10\$[./A-Za-z0-9]{53}$/);
  assert.ok(await verify(PASSWORD, hash));
});

test('admin: cookie is Secure on https', async () => {
  const { auth, crypto } = await setupAuth();
  const r = await auth.setup(req({ https: true }), await crypto.setupCode(), PASSWORD);
  assert.ok(String(r.cookie).endsWith('; HttpOnly; SameSite=Strict; Secure'));
});

test('admin: login, wrong password, and 5 failures per 15 minutes per IP', async () => {
  const { auth, rt } = await loggedIn();
  const ip = '10.9.9.9';
  assert.equal(await auth.user(req({ ip })), null);
  for (let i = 0; i < 5; i++) {
    assert.equal((await auth.login(req({ ip }), 'nope nope nope')).error, 'wrong_password');
  }
  const limited = await auth.login(req({ ip }), PASSWORD);
  assert.equal(limited.error, 'rate_limited', 'even the right password waits');
  const wait = await auth.retryAfter(req({ ip }));
  assert.ok(wait > 0 && wait <= 900, String(wait));

  const other = await auth.login(req({ ip: '10.9.9.10' }), PASSWORD);
  assert.equal(other.error, null);
  assert.equal(await auth.user(req({ cookie: pair(other.cookie), ip: '10.9.9.10' })), 'admin');

  // the window runs from the first failure, it does not slide
  rt.advance(600_000);
  assert.equal(await auth.retryAfter(req({ ip })), 300);
  rt.advance(300_000);
  assert.equal(await auth.retryAfter(req({ ip })), 0);
  assert.equal((await auth.login(req({ ip }), PASSWORD)).error, null);
});

test('admin: a successful login clears that address, failures elsewhere stay', async () => {
  const { auth, store, crypto } = await loggedIn();
  for (let i = 0; i < 4; i++) {
    await auth.login(req({ ip: '10.5.5.5' }), 'wrong wrong wrong');
    await auth.login(req({ ip: '10.5.5.6' }), 'wrong wrong wrong');
  }
  assert.equal(await store.state('admin_login:' + (await crypto.hashIp('10.5.5.5'))), '4');
  assert.equal((await auth.login(req({ ip: '10.5.5.5' }), PASSWORD)).error, null);
  assert.equal(await store.state('admin_login:' + (await crypto.hashIp('10.5.5.5'))), null);
  assert.equal(await store.state('admin_login:' + (await crypto.hashIp('10.5.5.6'))), '4');
  assert.equal(await store.state('admin_login:all'), '8', 'the global count is not cleared');
});

test('admin: an IPv4-mapped address shares the IPv4 counter, an IPv6 /64 shares one counter', async () => {
  const { auth } = await loggedIn();
  for (let i = 0; i < 5; i++) {
    await auth.login(req({ ip: i % 2 ? '203.0.113.9' : '::ffff:203.0.113.9' }), 'wrong wrong wrong');
    await auth.login(req({ ip: `2001:db8:1:2::${i + 1}` }), 'wrong wrong wrong');
  }
  assert.equal((await auth.login(req({ ip: '203.0.113.9' }), PASSWORD)).error, 'rate_limited');
  assert.equal((await auth.login(req({ ip: '2001:db8:1:2:ffff::1' }), PASSWORD)).error, 'rate_limited');
  assert.equal((await auth.login(req({ ip: '2001:db8:1:3::1' }), PASSWORD)).error, null);
});

test('admin: no cookie, a forged cookie or an expired one is unauthorized', async () => {
  const { auth, cookie, rt } = await loggedIn();
  assert.equal(await auth.user(req()), null);
  assert.equal(await auth.user(req({ cookie })), 'admin');
  const [v, exp, nonce, mac] = cookie.slice('yuzu_admin='.length).split('.');
  assert.equal(v, 'v1');
  assert.equal(await auth.user(req({ cookie: `yuzu_admin=v1.${Number(exp) + 1000}.${nonce}.${mac}` })), null, 'longer expiry breaks the signature');
  assert.equal(await auth.user(req({ cookie: `yuzu_admin=v1.${exp}.${nonce}.${'0'.repeat(64)}` })), null);
  assert.equal(await auth.user(req({ cookie: `yuzu_admin=v1.${exp}.${nonce}.${mac.toUpperCase()}` })), null, 'hex is lower case');
  assert.equal(await auth.user(req({ cookie: `yuzu_admin=v1.0${exp}.${nonce}.${mac}` })), 'admin', 'the expiry is read as a number, as PHP (int) does');
  assert.equal(await auth.user(req({ cookie: `yuzu_admin=v2.${exp}.${nonce}.${mac}` })), null);
  assert.equal(await auth.user(req({ cookie: `${cookie}x` })), null);
  assert.equal(await auth.user(req({ cookie: `yuzu_admin=junk; ${cookie}` })), null, 'the first yuzu_admin pair counts');
  assert.equal(await auth.user(req({ headers: { cookie: ` ${cookie} ;x=1` } })), 'admin', 'pairs are trimmed');
  assert.equal(await auth.logout(req({ cookie: 'yuzu_admin=forged' })), 'yuzu_admin=; Path=/yuzu-admin; Max-Age=0; HttpOnly; SameSite=Strict');

  rt.advance(43_199_000);
  assert.equal(await auth.user(req({ cookie })), 'admin');
  rt.advance(1000);
  assert.equal(await auth.user(req({ cookie })), null, 'expired at exactly its expiry second');
});

test('admin: writes need the CSRF token', async () => {
  const { auth, cookie, csrf, crypto } = await loggedIn();
  const nonce = cookie.split('.')[2];
  assert.equal(csrf, await crypto.hmac('admin-csrf', nonce));
  assert.match(csrf, /^[a-f0-9]{64}$/);
  assert.equal(await auth.csrfValid(req({ cookie, csrf })), true);
  assert.equal(await auth.csrfValid(req({ cookie })), false);
  assert.equal(await auth.csrfValid(req({ cookie, csrf: 'x' + csrf.slice(1) })), false);
  assert.equal(await auth.csrfValid(req({ cookie, csrf: csrf.toUpperCase() })), false);
  assert.equal(await auth.csrfValid(req({ cookie, csrf: csrf + '0' })), false);
  assert.equal(await auth.csrfValid(req({ csrf })), false, 'no session, no CSRF');
  assert.equal(await auth.csrfToken(req()), null);
  assert.equal(await auth.csrfValid(req({ cookie, headers: { 'X-Yuzu-CSRF': csrf } })), true, 'header names are case-insensitive');
});

test('admin: changing the password ends old sessions but keeps this one', async () => {
  const { auth, cookie, csrf, store, crypto } = await loggedIn();
  const second = pair((await auth.login(req({ ip: '10.2.2.2' }), PASSWORD)).cookie);
  assert.equal(await auth.user(req({ cookie: second })), 'admin');

  assert.equal((await auth.changePassword(req(), PASSWORD, 'brand new password')).error, 'unauthorized');
  assert.equal((await auth.changePassword(req({ cookie }), 'not the password', 'brand new password')).error, 'wrong_password');
  assert.equal(await store.state('admin_login:' + (await crypto.hashIp('10.1.1.1'))), '1', 'a wrong current password counts as a failure');
  assert.equal((await auth.changePassword(req({ cookie }), PASSWORD, 'short')).error, 'invalid');
  const changed = await auth.changePassword(req({ cookie }), PASSWORD, 'brand new password');
  assert.equal(changed.error, null);
  const fresh = pair(changed.cookie);
  assert.notEqual(fresh, cookie, 'new cookie');
  assert.equal(fresh.split('.')[1], cookie.split('.')[1], 'same expiry');
  assert.equal(await auth.user(req({ cookie: fresh })), 'admin');
  assert.equal(await auth.csrfToken(req({ cookie: fresh })), csrf, 'same CSRF token');
  assert.equal(await auth.user(req({ cookie: second })), null, 'other session ended');
  assert.equal(await auth.user(req({ cookie })), null, 'old cookie ended');
  assert.equal((await auth.login(req({ ip: '10.3.3.3' }), PASSWORD)).error, 'wrong_password');
  assert.equal((await auth.login(req({ ip: '10.3.3.3' }), 'brand new password')).error, null);
});

test('admin: logout ends the session server-side too', async () => {
  const { auth, cookie, store } = await loggedIn();
  const header = await auth.logout(req({ cookie }));
  assert.equal(header, 'yuzu_admin=; Path=/yuzu-admin; Max-Age=0; HttpOnly; SameSite=Strict');
  assert.equal(await auth.user(req({ cookie })), null, 'a copied cookie stops working');
  const nonce = cookie.split('.')[2];
  assert.equal(await store.state('admin_logout:' + nonce), '1');
  const expires = Number(cookie.split('.')[1]);
  assert.equal(await store.stateExpiry('admin_logout:' + nonce), expires, 'the marker lives until the cookie would expire');
  assert.ok((await auth.logout(req({ https: true }))).endsWith('; Secure'));
});

// ------------------------------------------------------------------ ported from WebhookSecurityTest.php

test('admin login: global failure cap slows everyone with a short, growing delay, never a lock', async () => {
  const { auth, store, rt } = await loggedIn();
  const now = () => Math.floor(rt.now() / 1000);

  assert.equal((await auth.login(req({ ip: '10.7.0.1' }), 'wrong wrong wrong')).error, 'wrong_password');
  assert.equal(await store.state('admin_login:all'), '1');
  assert.equal(await store.state('admin_login:all_last'), String(now()));
  assert.equal(await store.stateExpiry('admin_login:all'), now() + 900);

  await store.setState('admin_login:all', String(PasswordAuth.GLOBAL_FAILURES), 900);
  await store.setState('admin_login:all_last', String(now()), 900);
  assert.equal((await auth.login(req({ ip: '10.7.0.2' }), PASSWORD)).error, 'rate_limited');
  assert.equal(await auth.retryAfter(req({ ip: '10.7.0.2' })), 1);

  await store.setState('admin_login:all_last', String(now() - 2), 900);
  assert.equal((await auth.login(req({ ip: '10.7.0.2' }), PASSWORD)).error, null);

  await store.setState('admin_login:all', '500', 900);
  await store.setState('admin_login:all_last', String(now()), 900);
  assert.equal((await auth.login(req({ ip: '10.7.0.3' }), PASSWORD)).error, 'rate_limited');
  assert.equal(await auth.retryAfter(req({ ip: '10.7.0.3' })), PasswordAuth.GLOBAL_MAX_DELAY);
  await store.setState('admin_login:all', '70', 900);
  assert.equal(await auth.globalRetryAfter(), 4);
});

test('admin login: the global delay table matches PHP (1 s, doubling every 10, at most 30 s)', async () => {
  const { auth, store, rt } = await setupAuth();
  const now = Math.floor(rt.now() / 1000);
  await store.setState('admin_login:all_last', String(now), 900);
  for (const [count, delay] of [[0, 0], [49, 0], [50, 1], [59, 1], [60, 2], [69, 2], [70, 4], [80, 8], [90, 16], [99, 16], [100, 30], [1000, 30]]) {
    await store.setState('admin_login:all', String(count), 900);
    assert.equal(await auth.globalRetryAfter(), delay, `count ${count}`);
  }
  await store.setState('admin_login:all', '12abc', 900);
  assert.equal(await auth.globalRetryAfter(), 0, '(int) "12abc" is 12');
  await store.setState('admin_login:all', '60', 900);
  await store.setState('admin_login:all_last', String(now - 1), 900);
  assert.equal(await auth.globalRetryAfter(), 1);
  await store.clearState('admin_login:all_last');
  assert.equal(await auth.globalRetryAfter(), 0, 'no last failure: the delay has passed');
});

test('admin login: the per-address limit also guards setup and the password change', async () => {
  const { auth, crypto } = await setupAuth();
  for (let i = 0; i < 5; i++) {
    assert.equal((await auth.setup(req(), 'AAAA-AAAA-AAAA', PASSWORD)).error, 'wrong_code');
  }
  assert.equal((await auth.setup(req(), await crypto.setupCode(), PASSWORD)).error, 'rate_limited');
  assert.equal((await auth.setup(req({ ip: '10.1.1.2' }), await crypto.setupCode(), PASSWORD)).error, null);

  const ctx = await loggedIn();
  for (let i = 0; i < 5; i++) {
    await ctx.auth.changePassword(req({ cookie: ctx.cookie }), 'wrong wrong wrong', 'brand new password');
  }
  assert.equal((await ctx.auth.changePassword(req({ cookie: ctx.cookie }), PASSWORD, 'brand new password')).error, 'rate_limited');
});

// ------------------------------------------------------------------ password rules and hashes

test('admin: password length counts code points (10 to 200); the 4096 limit counts bytes', async () => {
  assert.equal(PasswordAuth.passwordOk('a'.repeat(9)), false);
  assert.equal(PasswordAuth.passwordOk('a'.repeat(10)), true);
  assert.equal(PasswordAuth.passwordOk('😀'.repeat(10)), true, '10 code points, 20 UTF-16 units');
  assert.equal(PasswordAuth.passwordOk('😀'.repeat(9)), false);
  assert.equal(PasswordAuth.passwordOk('س'.repeat(200)), true);
  assert.equal(PasswordAuth.passwordOk('س'.repeat(201)), false);
  assert.equal(PasswordAuth.passwordOk('a'.repeat(5) + '\0' + 'b'.repeat(5)), false, 'NUL refused (Node is stricter)');

  const { auth, store, crypto } = await loggedIn();
  const long = 'س'.repeat(2049); // 4098 bytes, 2049 code points
  assert.equal((await auth.login(req({ ip: '10.4.4.4' }), long)).error, 'wrong_password');
  assert.equal((await auth.login(req({ ip: '10.4.4.4' }), '')).error, 'wrong_password');
  assert.equal(await store.state('admin_login:' + (await crypto.hashIp('10.4.4.4'))), '2');
});

test('admin: login rehashes a weak or non-$2y$ hash, keeps $2y$ at cost 10 or more', async () => {
  const { auth, store } = await loggedIn();
  const salt = 'abcdefghijklmnopqrstuu';
  for (const [setting, rehash] of [[`$2y$04$${salt}`, true], [`$2y$09$${salt}`, true], [`$2b$10$${salt}`, true], [`$2a$10$${salt}`, true], [`$2y$10$${salt}`, false], [`$2y$11$${salt}`, false]]) {
    const stored = /** @type {string} */ (await crypt(PASSWORD, /** @type {string} */ (setting)));
    await store.saveSetting('secret.admin_password', stored);
    assert.equal((await auth.login(req(), PASSWORD)).error, null, String(setting));
    const after = /** @type {string} */ (await store.setting('secret.admin_password'));
    if (rehash) {
      assert.notEqual(after, stored, String(setting));
      assert.equal(costOf(after), 10);
      assert.ok(after.startsWith('$2y$10$'));
      assert.ok(await verify(PASSWORD, after));
    } else {
      assert.equal(after, stored, String(setting));
    }
  }
});

test('admin: no stored password means no session and no login', async () => {
  const { auth, store } = await setupAuth();
  assert.equal((await auth.login(req(), PASSWORD)).error, 'wrong_password');
  assert.equal(await auth.user(req({ cookie: 'yuzu_admin=' + V.session[0].cookie })), null);
  await store.saveSetting('secret.admin_password', '');
  assert.equal(await auth.setupNeeded(), true, 'an empty value counts as not set');
});

test('admin: cookie path is the admin path without its trailing slash', async () => {
  const { crypto } = await setupAuth();
  for (const [path, expected] of [['/', '/'], ['', '/'], ['/yuzu-admin/', '/yuzu-admin'], ['/yuzu-admin', '/yuzu-admin'], ['/a/b//', '/a/b'], ['///', '/']]) {
    const rt = testRuntime();
    const auth = new PasswordAuth(memoryStore(rt), crypto, path, rt);
    assert.ok((await auth.logout(req())).startsWith(`yuzu_admin=; Path=${expected}; Max-Age=0;`), JSON.stringify(path));
  }
});

test('admin: readCookie takes the first exact name match of trimmed pairs', () => {
  assert.equal(PasswordAuth.readCookie('a=1; yuzu_admin=x=y; yuzu_admin=z', 'yuzu_admin'), 'x=y');
  assert.equal(PasswordAuth.readCookie('Yuzu_admin=1', 'yuzu_admin'), null);
  assert.equal(PasswordAuth.readCookie('yuzu_admin', 'yuzu_admin'), null);
  assert.equal(PasswordAuth.readCookie('yuzu_admin=', 'yuzu_admin'), '');
  assert.equal(PasswordAuth.readCookie('\t yuzu_admin=v \0', 'yuzu_admin'), 'v');
  assert.equal(PasswordAuth.readCookie('', 'yuzu_admin'), null);
});

test('admin: issued nonces come from the runtime and are 32 hex characters', async () => {
  const rt = testRuntime({ randomBytes: (n) => new Uint8Array(n).fill(0xab) });
  const crypto = await Crypto.create(TEST_SECRET);
  const auth = new PasswordAuth(memoryStore(rt), crypto, '/', rt);
  const r = await auth.setup(req(), await crypto.setupCode(), PASSWORD);
  assert.equal(String(r.value).split('.')[2], 'ab'.repeat(16));
});

// ------------------------------------------------------------------ PHP's cookies (spec/fixtures/crypto.json)

test('vectors: session cookies made by PHP are accepted, with PHP\'s CSRF token', async () => {
  assert.ok(V.session.length >= 4);
  for (const s of V.session) {
    const rt = testRuntime();
    const store = memoryStore(rt);
    await store.saveSetting('secret.admin_password', s.password_hash);
    const auth = new PasswordAuth(store, await Crypto.create(V.secret), '/yuzu-admin/', rt);
    const cookie = 'yuzu_admin=' + s.cookie;
    assert.equal(await auth.user(req({ cookie })), s.valid ? 'admin' : null, s.cookie);
    assert.equal(await auth.csrfToken(req({ cookie })), s.valid ? s.csrf : null);
    assert.equal(await auth.csrfValid(req({ cookie, csrf: s.csrf })), s.valid);
    // the same cookie under another password hash is refused
    await store.saveSetting('secret.admin_password', s.password_hash.slice(0, -1) + (s.password_hash.endsWith('a') ? 'b' : 'a'));
    assert.equal(await auth.user(req({ cookie })), null);
  }
});

// ------------------------------------------------------------------ CallbackAuth

test('admin: host auth (CallbackAuth) asks the host for the user and CSRF', async () => {
  const auth = new CallbackAuth(
    (r) => (r.header('x-host-user') === 'boss' ? 'Boss' : null),
    async () => 'host-token',
    async (r) => r.header('x-yuzu-csrf') === 'host-token',
  );
  assert.equal(auth.mode(), 'host');
  const boss = { 'x-host-user': 'boss' };
  assert.equal(await auth.user(req()), null);
  assert.equal(await auth.csrfToken(req()), null, 'no CSRF without a user');
  assert.equal(await auth.user(req({ headers: boss })), 'Boss');
  assert.equal(await auth.csrfToken(req({ headers: boss })), 'host-token');
  assert.equal(await auth.csrfValid(req({ headers: { ...boss, 'x-yuzu-csrf': 'bad' } })), false);
  assert.equal(await auth.csrfValid(req({ headers: { ...boss, 'x-yuzu-csrf': 'host-token' } })), true);
  assert.equal(await auth.csrfValid(req({ headers: { 'x-yuzu-csrf': 'host-token' } })), false, 'a valid token without a user');
});

test('admin: CallbackAuth treats non-strings, empty strings and truthy non-true values as no', async () => {
  /** @type {any[]} */
  const answers = ['', 0, 1, {}, undefined, null, ['x']];
  for (const a of answers) {
    const auth = new CallbackAuth(() => a, () => a, () => a);
    assert.equal(await auth.user(req()), null, JSON.stringify(a));
  }
  const auth = new CallbackAuth(() => 'Ada', () => /** @type {any} */ (42), () => /** @type {any} */ (1));
  assert.equal(await auth.csrfToken(req()), null);
  assert.equal(await auth.csrfValid(req()), false, 'only === true counts');
  assert.throws(() => new CallbackAuth(/** @type {any} */ (null), () => null, () => true), TypeError);
});

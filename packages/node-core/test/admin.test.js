// @ts-check
// Port of packages/php-core/tests/AdminTest.php (same test names): auth, CSRF/Origin, settings,
// keys and key tests. The facts, conversations, usage, knowledge, overview, shell and assets tests
// follow in the second half of this file. Helpers: test/n6-support.js (PHP AdminClient, admin_yuzu(),
// admin_client()). PHP's $yuzu->settings()/store() are `(await y.yuzu()).settings()/store()` (a fresh
// scope each time, so they see what the admin API saved).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createYuzu } from '../src/app.js';
import { CallbackAuth } from '../src/admin/callback-auth.js';
import { SettingsForm } from '../src/admin/settings-form.js';
import { Crypto } from '../src/support/crypto.js';
import { VERSION } from '../src/yuzu.js';
import { TEST_SECRET } from './n5-support.js';
import { ADMIN_HOST, ADMIN_PASSWORD, FakeTransport, makeAdmin } from './n6-support.js';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdminApi } from '../src/admin/admin-api.js';
import { YuzuRequest } from '../src/http/request.js';
import { Result } from '../src/providers/result.js';
import { dbNow } from '../src/store/database.js';
import { fileResources } from './support.js';
// ---- BEGIN TESTS

/**
 * PHP admin_client(): a logged-in default client (setup done with the right code).
 * @param {{ after(fn: () => unknown): void }} t
 * @param {Record<string, any>} [options]
 * @param {Parameters<typeof makeAdmin>[1]} [env]
 */
async function loggedIn(t, options = {}, env = {}) {
  const y = await makeAdmin(options, { t, ...env });
  await y.login();
  return y;
}

/** @param {import('./n6-support.js').AdminReply} r */
const bodyText = (r) => String(r.body);

// ------------------------------------------------------------------ auth

test('admin: setup code is derived from the secret and formatted XXXX-XXXX-XXXX', async () => {
  const c = new Crypto(TEST_SECRET);
  const code = await c.setupCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/, code);
  assert.equal(await new Crypto(TEST_SECRET).setupCode(), code);
  assert.notEqual(await new Crypto('z'.repeat(64)).setupCode(), code);
  assert.equal(await c.setupCodeMatches(code.replaceAll('-', ' ').toLowerCase()), true);
  assert.equal(await c.setupCodeMatches('AAAA-AAAA-AAAA'), false);
  assert.equal(await c.setupCodeMatches(''), false);
});

test('admin: setup with a wrong code, then the right one, then setup_done', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  const yuzu = await y.yuzu();
  const s = await c.json('GET', '/api/session');
  assert.deepEqual(s, { ok: true, auth: 'password', authenticated: false, setup_needed: true, user: null, csrf: null, version: VERSION, public_api: '/yuzu/' });

  const bad = await c.json('POST', '/api/setup', { code: 'AAAA-BBBB-CCCC', password: ADMIN_PASSWORD }, 401);
  assert.equal(bad.error, 'wrong_code');
  const short = await c.json('POST', '/api/setup', { code: await yuzu.crypto().setupCode(), password: 'short' }, 422);
  assert.equal(short.error, 'invalid');
  assert.ok(short.fields.password !== undefined);

  const code = (await yuzu.crypto().setupCode()).replaceAll('-', ' ').toLowerCase();
  const ok = await c.json('POST', '/api/setup', { code, password: ADMIN_PASSWORD });
  assert.equal(ok.authenticated, true);
  assert.equal(ok.setup_needed, false);
  assert.equal(ok.user, 'admin');
  assert.ok(typeof ok.csrf === 'string' && ok.csrf.length === 64);
  const cookie = /** @type {any} */ (c.last).headers['Set-Cookie'];
  assert.ok(cookie.includes('yuzu_admin=v1.'), cookie);
  assert.ok(cookie.includes('HttpOnly'), cookie);
  assert.ok(cookie.includes('SameSite=Strict'), cookie);
  assert.ok(cookie.includes('Path=/yuzu-admin;'), cookie);
  assert.ok(cookie.includes('Max-Age=43200'), cookie);
  assert.ok(!cookie.includes('Secure'), 'plain http');

  const done = await c.json('POST', '/api/setup', { code: await yuzu.crypto().setupCode(), password: 'another password' }, 409);
  assert.equal(done.error, 'setup_done');
  assert.equal((await c.json('GET', '/api/session')).authenticated, true);
  // PHP password_verify(ADMIN_PASSWORD, hash): the stored value is a bcrypt hash, and a login with the password works
  const hash = String(await (await y.yuzu()).store().setting('secret.admin_password'));
  assert.match(hash, /^\$2[aby]\$/);
  assert.equal((await y.newClient('10.7.7.7').call('POST', '/api/login', { body: { password: ADMIN_PASSWORD } })).status, 200);
});

test('admin: cookie is Secure on https', async (t) => {
  const y = await makeAdmin({}, { t });
  const code = await (await y.yuzu()).crypto().setupCode();
  const r = await y.newClient('1.1.1.1').call('POST', '/api/setup', { body: { code, password: ADMIN_PASSWORD }, origin: 'https://' + ADMIN_HOST, https: true });
  assert.equal(r.status, 200);
  assert.ok(r.headers['Set-Cookie'].includes('; Secure'), r.headers['Set-Cookie']);
});

test('admin: login, wrong password, and 5 failures per 15 minutes per IP', async (t) => {
  const y = await loggedIn(t);
  const c = y.newClient('10.9.9.9');
  assert.equal((await c.json('GET', '/api/session')).authenticated, false);
  for (let i = 0; i < 5; i++) {
    assert.equal((await c.json('POST', '/api/login', { password: 'nope nope nope' }, 401)).error, 'wrong_password');
  }
  const limited = await c.call('POST', '/api/login', { body: { password: ADMIN_PASSWORD } });
  assert.equal(limited.status, 429, 'even the right password waits');
  assert.equal(limited.data.error, 'rate_limited');
  const retry = Number(limited.headers['Retry-After']);
  assert.ok(retry > 0 && retry <= 900, String(retry));

  const other = y.newClient('10.9.9.10');
  const ok = await other.json('POST', '/api/login', { password: ADMIN_PASSWORD });
  assert.equal(ok.authenticated, true);
  assert.equal((await other.json('GET', '/api/overview')).ok, true);
});

test('admin: no cookie, a forged cookie or an expired one is unauthorized', async (t) => {
  const y = await loggedIn(t);
  const good = y.client;
  const c = y.newClient();
  for (const path of ['/api/overview', '/api/settings', '/api/keys', '/api/facts', '/api/conversations', '/api/usage', '/api/unanswered', '/api/knowledge']) {
    assert.equal((await c.json('GET', path, undefined, 401)).error, 'unauthorized', path);
  }
  const [, exp, nonce, mac] = String(good.cookie).slice('yuzu_admin='.length).split('.');
  c.cookie = 'yuzu_admin=v1.' + (Number(exp) + 1000) + '.' + nonce + '.' + mac;
  assert.equal((await c.call('GET', '/api/overview')).status, 401, 'longer expiry breaks the signature');
  c.cookie = 'yuzu_admin=v1.' + exp + '.' + nonce + '.' + '0'.repeat(64);
  assert.equal((await c.call('GET', '/api/overview')).status, 401);
  assert.equal((await c.call('POST', '/api/logout')).status, 401);
});

test('admin: writes need the CSRF token', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  const token = /** @type {string} */ (c.csrf);
  c.csrf = null;
  assert.equal((await c.json('PUT', '/api/settings', { assistant: { name: 'X' } }, 403)).error, 'forbidden');
  c.csrf = 'x' + token.slice(1);
  assert.equal((await c.call('PUT', '/api/settings', { body: { assistant: { name: 'X' } } })).status, 403);
  c.csrf = token;
  assert.equal((await c.json('PUT', '/api/settings', { assistant: { name: 'X' } })).settings.assistant.name, 'X');
  assert.equal((await c.call('GET', '/api/settings')).status, 200, 'reads need no token');
});

test('admin: a foreign Origin is refused, also for setup and login', async (t) => {
  const y = await makeAdmin({}, { t });
  const code = await (await y.yuzu()).crypto().setupCode();
  const body = { code, password: ADMIN_PASSWORD };
  let c = y.client;
  const r = await c.call('POST', '/api/setup', { body, origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  assert.equal((await y.newClient().json('GET', '/api/session')).setup_needed, true);

  await y.login();
  c = y.client;
  const put = { assistant: { name: 'Y' } };
  assert.equal((await c.call('PUT', '/api/settings', { body: put, origin: 'http://admin.test.evil.example' })).status, 403);
  assert.equal((await c.call('PUT', '/api/settings', { body: put, origin: 'null' })).status, 403);
  assert.equal((await c.call('PUT', '/api/settings', { body: put, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await c.call('PUT', '/api/settings', { body: put, origin: null })).status, 200, 'no Origin header (same-origin GET-less clients)');
  assert.equal((await y.newClient().call('POST', '/api/login', { body: { password: ADMIN_PASSWORD }, origin: 'https://evil.example' })).status, 403);
});

test('admin: changing the password ends old sessions but keeps this one', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  const second = y.newClient('10.2.2.2');
  await second.json('POST', '/api/login', { password: ADMIN_PASSWORD });
  const csrf = c.csrf;

  assert.equal((await c.json('POST', '/api/password', { current: 'not the password', password: 'brand new password' }, 401)).error, 'wrong_password');
  assert.equal((await c.call('POST', '/api/password', { body: { current: ADMIN_PASSWORD, password: 'short' } })).status, 422);
  const old = c.cookie;
  await c.json('POST', '/api/password', { current: ADMIN_PASSWORD, password: 'brand new password' });
  assert.notEqual(c.cookie, old, 'new cookie');
  assert.equal((await c.call('GET', '/api/overview')).status, 200);
  assert.equal((await c.json('GET', '/api/session')).csrf, csrf, 'same CSRF token');
  assert.equal((await second.call('GET', '/api/overview')).status, 401, 'other session ended');
  const c2 = y.newClient();
  c2.cookie = old;
  assert.equal((await c2.call('GET', '/api/overview')).status, 401, 'old cookie ended');
  assert.equal((await y.newClient('10.3.3.3').call('POST', '/api/login', { body: { password: ADMIN_PASSWORD } })).status, 401);
  assert.equal((await y.newClient('10.3.3.3').call('POST', '/api/login', { body: { password: 'brand new password' } })).status, 200);
});

test('admin: logout ends the session server-side too', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  const copy = c.cookie;
  const r = await c.call('POST', '/api/logout');
  assert.equal(r.status, 200);
  assert.ok(r.headers['Set-Cookie'].includes('Max-Age=0'), r.headers['Set-Cookie']);
  const thief = y.newClient();
  thief.cookie = copy;
  assert.equal((await thief.call('GET', '/api/overview')).status, 401);
});

test('admin: host auth has no setup, login or password routes', async (t) => {
  const auth = new CallbackAuth(
    (r) => (r.header('x-host-user') === 'boss' ? 'Boss' : null),
    () => 'host-token',
    (r) => r.header('x-yuzu-csrf') === 'host-token',
  );
  const y = await makeAdmin({ admin: { auth, crawler: { delay_ms: 0 } } }, { t });
  const c = y.client;
  let s = await c.json('GET', '/api/session');
  assert.equal(s.auth, 'host');
  assert.equal(s.authenticated, false);
  assert.equal(s.setup_needed, false);
  for (const route of ['setup', 'login', 'logout', 'password']) {
    assert.equal((await c.call('POST', '/api/' + route, { body: [] })).status, 404, route);
  }
  s = (await c.call('GET', '/api/session', { headers: { 'x-host-user': 'boss' } })).data;
  assert.equal(s.user, 'Boss');
  assert.equal(s.csrf, 'host-token');
  assert.equal((await c.call('PUT', '/api/settings', { body: { enabled: false }, headers: { 'x-host-user': 'boss', 'x-yuzu-csrf': 'bad' } })).status, 403);
  assert.equal((await c.call('PUT', '/api/settings', { body: { enabled: false }, headers: { 'x-host-user': 'boss', 'x-yuzu-csrf': 'host-token' } })).status, 200);
});

test('admin: unknown routes are 404, wrong methods 405 with Allow', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  assert.equal((await c.json('GET', '/api/nope', undefined, 404)).error, 'not_found');
  assert.equal((await c.call('GET', '/api/facts/abc')).status, 404);
  assert.equal((await c.call('GET', '/whatever')).status, 404);
  const r = await c.call('DELETE', '/api/settings');
  assert.equal(r.status, 405);
  assert.equal(r.headers.Allow, 'GET, PUT');
  assert.equal(r.headers['Cache-Control'], 'no-store');
  assert.equal(r.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(r.headers['X-Robots-Tag'], 'noindex');
});

// ------------------------------------------------------------------ settings

test('admin settings: values, locked paths, and saving changed leaves', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  const d = await c.json('GET', '/api/settings');
  assert.equal(d.settings.site.name, 'Test Site');
  assert.deepEqual(d.locked, ['site.name', 'site.url'], 'make_yuzu sets site.name and site.url in the host config');
  assert.equal(d.settings.limits.per_ip_hour, 20);
  assert.deepEqual(d.settings.assistant.starters, { en: [], ar: [] });
  assert.equal(d.settings.allow_paid, undefined, 'allow_paid is not editable here');
  assert.equal(d.settings.chain, undefined);

  const saved = await c.json('PUT', '/api/settings', {
    enabled: false,
    assistant: { name: '  Zesty  ', whatsapp: '+971 50 123 4567', color: '#AABBCC', position: 'left', starters: { en: ['Opening hours?', 'Prices'], ar: [] }, greeting: { ar: 'أهلاً' } },
    allowed_origins: ['https://www.example.ae/', 'https://shop.example.ae:8443'],
    limits: { per_ip_hour: 50, max_input_chars: '1000' },
    retention: { chat_days: 7 },
  });
  const s = saved.settings;
  assert.equal(s.enabled, false);
  assert.equal(s.assistant.name, 'Zesty');
  assert.equal(s.assistant.whatsapp, 'https://wa.me/971501234567');
  assert.equal(s.assistant.color, '#aabbcc');
  assert.deepEqual(s.assistant.starters.en, ['Opening hours?', 'Prices']);
  assert.equal(s.assistant.greeting.ar, 'أهلاً');
  assert.equal(s.assistant.greeting.en, 'Hi! How can I help you today?', 'untouched sibling kept');
  assert.deepEqual(s.allowed_origins, ['https://www.example.ae', 'https://shop.example.ae:8443']);
  assert.equal(s.limits.max_input_chars, 1000);
  assert.equal(s.retention.chat_days, 7);

  // Persisted: a fresh instance on the same database sees it
  const again = await createYuzu({ secret: TEST_SECRET, database: y.db, runtime: y.runtime }).scope();
  assert.equal(again.settings().get('assistant.whatsapp'), 'https://wa.me/971501234567');
  assert.equal(again.settings().int('limits.per_ip_hour'), 50);
});

test('admin settings: every rule type rejects bad input and nothing is saved', async (t) => {
  const y = await loggedIn(t, { config: {} });
  const c = y.client;
  /** @type {Record<string, any>} */
  const bad = {
    'enabled': { enabled: 'yes' },
    'site.name': { site: { name: '' } },
    'site.url': { site: { url: 'javascript:alert(1)' } },
    'site.description': { site: { description: 'a'.repeat(501) } },
    'assistant.name': { assistant: { name: 'n'.repeat(81) } },
    'assistant.contact_url': { assistant: { contact_url: 'ftp://example.ae' } },
    'assistant.whatsapp': { assistant: { whatsapp: 'call me maybe' } },
    'assistant.greeting.en': { assistant: { greeting: { en: 'g'.repeat(301) } } },
    'assistant.starters.en': { assistant: { starters: { en: ['1', '2', '3', '4', '5'] } } },
    'assistant.starters.ar': { assistant: { starters: { ar: [''] } } },
    'assistant.color': { assistant: { color: 'red' } },
    'assistant.position': { assistant: { position: 'top' } },
    'assistant.branding': { assistant: { branding: 1 } },
    'allowed_origins': { allowed_origins: ['https://example.ae/path'] },
    'limits.per_ip_hour': { limits: { per_ip_hour: 501 } },
    'limits.per_ip_day': { limits: { per_ip_day: 0 } },
    'limits.per_conversation': { limits: { per_conversation: 1 } },
    'limits.max_input_chars': { limits: { max_input_chars: 2.5 } },
    'retention.chat_days': { retention: { chat_days: 366 } },
    'allow_paid': { allow_paid: true },
    'chain': { chain: [] },
    'limits.per_provider_day': { limits: { per_provider_day: 5 } },
    'secret': { secret: { admin_password: 'x' } },
    'keys': { keys: { groq: { key: 'gsk_x' } } },
  };
  for (const [path, body] of Object.entries(bad)) {
    const d = await c.json('PUT', '/api/settings', body, 422);
    assert.equal(d.error, 'invalid', path);
    assert.ok(d.fields[path] !== undefined, path + ' flagged: ' + JSON.stringify(d.fields));
  }
  const mixed = await c.json('PUT', '/api/settings', { site: { name: 'Good name' }, assistant: { color: 'nope' } }, 422);
  assert.deepEqual(Object.keys(mixed.fields), ['assistant.color']);
  const yuzu = await y.yuzu();
  assert.equal(yuzu.settings().get('site.name'), 'this website', 'nothing saved when anything fails');
  assert.equal(yuzu.settings().strictTrue('allow_paid'), false);
  assert.equal(await yuzu.store().setting('allow_paid'), null);
});

test('admin settings: WhatsApp numbers are normalised to wa.me links', () => {
  /** @type {Record<string, string>} */
  const cases = {
    '+971 50 123 4567': 'https://wa.me/971501234567',
    '00971-50-123-4567': 'https://wa.me/971501234567',
    '(971) 50.123.4567': 'https://wa.me/971501234567',
    'https://wa.me/971501234567': 'https://wa.me/971501234567',
    'https://wa.me/971501234567/': 'https://wa.me/971501234567',
    '': '',
  };
  for (const [input, out] of Object.entries(cases)) {
    assert.equal(SettingsForm.whatsapp(input), out, input);
  }
  for (const input of ['050 123 4567', 'http://wa.me/971501234567', 'https://wa.me/abc', '+1 23', 'https://evil.example/971501234567', '+971 50 123 4567 ext']) {
    assert.equal(SettingsForm.whatsapp(input), null, input);
  }
});

test('admin settings: a host-set path is locked even inside a group', async (t) => {
  const y = await loggedIn(t, { config: { assistant: { greeting: { en: 'Host hello' } }, site: { url: 'https://example.ae' } } });
  const c = y.client;
  const d = await c.json('GET', '/api/settings');
  assert.deepEqual(d.locked, ['site.url', 'assistant.greeting.en']);
  const r = await c.json('PUT', '/api/settings', { assistant: { greeting: { en: 'Panel hello', ar: 'مرحبا' } } }, 422);
  assert.deepEqual(Object.keys(r.fields), ['assistant.greeting.en']);
  assert.equal((await c.call('PUT', '/api/settings', { body: { assistant: { greeting: { ar: 'مرحبا' } } } })).status, 200);
});

// ------------------------------------------------------------------ keys

test('admin keys: save, mask, source, warning, remove; raw keys never returned', async (t) => {
  const y = await loggedIn(t, { keys: { openrouter: { key: 'sk-or-HOSTKEY-1234567890' } } });
  const c = y.client;
  const yuzu = await y.yuzu();
  const d = await c.json('GET', '/api/keys');
  assert.equal(d.allow_paid, false);
  /** @type {Record<string, any>} */
  const byName = Object.fromEntries(d.providers.map((/** @type {any} */ p) => [p.provider, p]));
  const catalogNames = Object.keys(yuzu.catalog().providers());
  assert.deepEqual(d.providers.map((/** @type {any} */ p) => p.provider), catalogNames, 'every provider in providers.json');
  assert.equal(catalogNames.length, 20);
  assert.equal(d.mode, 'free_only');
  assert.equal(d.paid_allowed, false);
  assert.deepEqual(byName.groq.credentials, [{ field: 'key', set: false, masked: null, source: 'none', optional: false }]);
  assert.equal(byName.groq.key_prefix, 'gsk_');
  assert.equal(byName.groq.in_chain, true);
  assert.equal(byName.gemini.in_chain, false);
  assert.deepEqual(byName.cloudflare.credentials.map((/** @type {any} */ x) => x.field), ['account', 'key']);
  assert.equal(byName.openrouter.credentials[0].source, 'host');
  assert.equal(byName.openrouter.credentials[0].masked, '…7890');

  const saved = await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: '  gsk_SECRETVALUE123456  ' });
  assert.deepEqual(saved.credential, { field: 'key', set: true, masked: '…3456', source: 'panel', optional: false });
  assert.equal(saved.warning, undefined);
  assert.equal((await (await y.yuzu()).settings().credentials(['groq'])).groq.key, 'gsk_SECRETVALUE123456');

  const warn = await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: 'xyz_OTHERKEY987654' });
  assert.equal(warn.warning, 'Groq keys usually start with gsk_');

  assert.equal((await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: 'gsk_a b' }, 422)).error, 'invalid');
  assert.equal((await c.call('PUT', '/api/keys', { body: { provider: 'groq', field: 'key', value: 'gsk_' + 'a'.repeat(400) } })).status, 422);
  assert.equal((await c.call('PUT', '/api/keys', { body: { provider: 'nope', field: 'key', value: 'x' } })).status, 422);
  assert.equal((await c.call('PUT', '/api/keys', { body: { provider: 'groq', field: 'account', value: 'x' } })).status, 422);
  assert.equal((await c.call('PUT', '/api/keys', { body: { provider: 'groq', field: 'key', value: ['x'] } })).status, 422);
  assert.equal((await c.call('PUT', '/api/keys', { body: { provider: 'cloudflare', field: 'account', value: 'not-hex' } })).status, 422);
  assert.equal((await c.call('PUT', '/api/keys', { body: { provider: 'cloudflare', field: 'account', value: 'ab'.repeat(16) } })).status, 200);
  assert.equal((await c.call('PUT', '/api/keys', { body: { provider: 'openrouter', field: 'key', value: 'sk-or-PANEL' } })).status, 422, 'host key cannot be changed here');

  // PHP putenv('YUZU_GEMINI_KEY=...'): the Node runtime's env, so a second app on its own database
  const e = await loggedIn(t, {}, { runtime: { env: { YUZU_GEMINI_KEY: 'ENVKEY-abcdef-123456' } } });
  const g = (await e.client.json('GET', '/api/keys')).providers.find((/** @type {any} */ p) => p.provider === 'gemini');
  assert.equal(g.credentials[0].source, 'env');
  assert.equal((await e.client.call('PUT', '/api/keys', { body: { provider: 'gemini', field: 'key', value: 'AIzaPANEL' } })).status, 422);
  assert.ok(!bodyText(await e.client.call('GET', '/api/keys')).includes('ENVKEY-abcdef-123456'));

  const all = bodyText(await c.call('GET', '/api/keys'));
  assert.ok(!all.includes('OTHERKEY987654'));
  assert.ok(!all.includes('HOSTKEY'));
  assert.ok(!all.includes('ab'.repeat(16)));

  const removed = await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: '' });
  assert.deepEqual(removed.credential, { field: 'key', set: false, masked: null, source: 'none', optional: false });
  assert.equal(await (await y.yuzu()).store().setting('keys.groq.key'), null);
});

test('admin key test: success logs usage as "test" and clears the cool-down', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: 'gsk_TESTKEY0000001' });
  const yuzu = await y.yuzu();
  const groq = (await yuzu.providers())[0];
  await yuzu.store().setState('cooldown:' + groq.slot(), '1', 3600);
  assert.ok((await (await yuzu.router()).restingFor(groq)) > 0);

  y.transport.push(200, FakeTransport.ok('OK'));
  const d = await c.json('POST', '/api/keys/test', { provider: 'groq' });
  assert.equal(d.result.ok, true);
  assert.equal(d.result.status, 'ok');
  assert.equal(d.result.model, 'openai/gpt-oss-20b');
  assert.ok(d.result.message.includes('Groq answered in'), d.result.message);
  const fresh = await y.yuzu();
  assert.equal(await (await fresh.router()).restingFor((await fresh.providers())[0]), 0);

  const req = y.transport.requests[0];
  assert.equal(req.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(req.body.messages[0].content, 'Reply with OK');
  assert.ok(req.body.max_completion_tokens <= 64);
  assert.equal(await y.db.value('SELECT purpose FROM {ai_usage} ORDER BY id DESC LIMIT 1'), 'test');
  assert.ok(!bodyText(/** @type {any} */ (c.last)).includes('gsk_TESTKEY0000001'));
});

test('admin key test: failures explain themselves', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  assert.equal((await c.json('POST', '/api/keys/test', { provider: 'groq' })).result.status, 'no_key');
  await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: 'gsk_BADKEY0000001' });
  const tr = y.transport;

  tr.push(401, { error: { message: 'Invalid API Key gsk_BADKEY0000001' } });
  const d = await c.json('POST', '/api/keys/test', { provider: 'groq' });
  assert.equal(d.result.ok, false);
  assert.equal(d.result.status, 'auth');
  assert.ok(d.result.message.includes('Bad key'), d.result.message);
  assert.ok(!bodyText(/** @type {any} */ (c.last)).includes('gsk_BADKEY0000001'));

  tr.push(429, { error: { message: 'slow down' } });
  assert.equal((await c.json('POST', '/api/keys/test', { provider: 'groq' })).result.message, 'Rate limited, try in a minute.');
  tr.pushTimeout();
  assert.ok((await c.json('POST', '/api/keys/test', { provider: 'groq' })).result.message.includes('Timeout'));
  assert.equal(Number(await y.db.value("SELECT COUNT(*) FROM {ai_usage} WHERE purpose = 'test' AND status <> 'ok'")), 3);

  // A paid-only model in the chain is refused before any request
  await (await y.yuzu()).settings().save('chain', [{ provider: 'groq', model: 'some/paid-model' }]);
  const before = tr.requests.length;
  const nf = await c.json('POST', '/api/keys/test', { provider: 'groq' });
  assert.equal(nf.result.status, 'not_free');
  assert.ok(nf.result.message.includes('Model not free'), nf.result.message);
  assert.equal(tr.requests.length, before);

  assert.equal((await c.call('POST', '/api/keys/test', { body: { provider: 'nope' } })).status, 422);
});

// ------------------------------------------------------------------ write guards (spec/v0.3.md 19, spec/admin-api.md)

/** Every write route of ROUTES in admin-api.js (method, path), concrete ids filled in. */
const WRITE_ROUTES = /** @type {[string, string][]} */ ([
  ['POST', '/api/password'],
  ['PUT', '/api/keys'],
  ['POST', '/api/keys/test'],
  ['POST', '/api/keys/models'],
  ['PUT', '/api/ai'],
  ['PUT', '/api/ai/chain'],
  ['PUT', '/api/settings'],
  ['POST', '/api/facts'],
  ['PUT', '/api/facts/1'],
  ['DELETE', '/api/facts/1'],
  ['POST', '/api/knowledge/crawl'],
  ['POST', '/api/knowledge/crawl/step'],
  ['DELETE', '/api/knowledge/documents?url=' + encodeURIComponent('https://example.ae/x')],
  ['POST', '/api/knowledge/search'],
  ['DELETE', '/api/conversations/1'],
  ['PUT', '/api/leads/1'],
  ['DELETE', '/api/leads/1'],
  ['POST', '/api/leads/test-notify'],
  ['POST', '/api/leads/webhook-key'],
  ['POST', '/api/privacy/find'],
  ['POST', '/api/privacy/export'],
  ['POST', '/api/privacy/erase'],
  ['POST', '/api/logout'],
]);

test('admin: Sec-Fetch-Site cross-site is refused on every write route', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  for (const [method, path] of WRITE_ROUTES) {
    const r = await c.call(method, path, { body: {}, headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(r.status, 403, method + ' ' + path);
    assert.equal(r.data.error, 'forbidden', method + ' ' + path);
  }
  assert.equal((await c.call('GET', '/api/session', { headers: { 'sec-fetch-site': 'same-origin' } })).status, 200);
  assert.equal((await c.call('PUT', '/api/settings', { body: { assistant: { name: 'Z' } }, headers: { 'sec-fetch-site': 'same-origin' } })).status, 200);
});

test('admin: every write route needs the CSRF header and a matching Origin', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  for (const [method, path] of WRITE_ROUTES) {
    const noCsrf = await c.call(method, path, { body: {}, csrf: null });
    assert.equal(noCsrf.status, 403, 'no CSRF: ' + method + ' ' + path);
    const badCsrf = await c.call(method, path, { body: {}, csrf: 'f'.repeat(64) });
    assert.equal(badCsrf.status, 403, 'wrong CSRF: ' + method + ' ' + path);
    const foreign = await c.call(method, path, { body: {}, origin: 'https://evil.example' });
    assert.equal(foreign.status, 403, 'foreign Origin: ' + method + ' ' + path);
  }
});

test('admin: a __proto__ body sent to every write route does not pollute Object.prototype', async (t) => {
  const y = await loggedIn(t);
  const c = y.client;
  const raw = '{"__proto__": {"x": 1}}';
  const routes = WRITE_ROUTES.filter(([, p]) => p !== '/api/logout' && p !== '/api/password');
  routes.push(['POST', '/api/password'], ['POST', '/api/setup'], ['POST', '/api/login']);
  for (const [method, path] of routes) {
    const r = await c.call(method, path, { raw });
    assert.ok(r.status < 500, method + ' ' + path + ' answered ' + r.status + ' ' + bodyText(r));
    assert.equal(/** @type {any} */ ({}).x, undefined, method + ' ' + path);
  }
  // Also nested, where the forms walk the body
  for (const raw2 of ['{"assistant": {"__proto__": {"x": 1}}}', '{"constructor": {"prototype": {"x": 1}}}', '{"provider": "__proto__", "field": "key", "value": "x"}']) {
    for (const [method, path] of [['PUT', '/api/settings'], ['PUT', '/api/keys'], ['PUT', '/api/ai'], ['POST', '/api/facts']]) {
      const r = await c.call(method, path, { raw: raw2 });
      assert.ok(r.status < 500, method + ' ' + path + ' ' + raw2 + ' answered ' + r.status);
      assert.equal(/** @type {any} */ ({}).x, undefined, method + ' ' + path + ' ' + raw2);
    }
  }
  assert.equal(/** @type {any} */ (Object.prototype).x, undefined);
});

test('admin: keys are masked to the last 4 characters and never returned raw by any endpoint', async (t) => {
  const y = await loggedIn(t, { keys: { openrouter: { key: 'sk-or-HOSTSECRET-9876' } } });
  const c = y.client;
  const secret = 'gsk_MASKTHISVALUE5555';
  const saved = await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: secret });
  assert.equal(saved.credential.masked, '…5555');
  let bodies = bodyText(/** @type {any} */ (c.last));
  for (const path of ['/api/keys', '/api/ai', '/api/overview', '/api/settings', '/api/session']) {
    const r = await c.call('GET', path);
    assert.equal(r.status, 200, path);
    bodies += bodyText(r) + JSON.stringify(r.headers);
  }
  y.transport.push(200, FakeTransport.ok('OK'));
  bodies += bodyText(await c.call('POST', '/api/keys/test', { body: { provider: 'groq' } }));
  for (const needle of [secret, 'MASKTHISVALUE', 'HOSTSECRET']) {
    assert.ok(!bodies.includes(needle), needle);
  }
  assert.ok(bodies.includes('…5555'));
  assert.ok(bodies.includes('…9876'));
});


/** @typedef {import('./n6-support.js').AdminMade} AdminMade */

/** "Y-m-d" of the test clock, `daysAgo` days back (PHP gmdate('Y-m-d', time() - n*86400)). */
const day = (/** @type {AdminMade} */ y, daysAgo = 0) => dbNow(y.runtime.now(), -daysAgo * 86400).slice(0, 10);

/**
 * Three conversations: a normal one, one with a no-info answer, one with a thumbs down and a script tag.
 * @param {AdminMade} y
 * @returns {Promise<[number, number, number]>}
 */
async function seedChats(y) {
  const s = (await y.yuzu()).store();
  const a = await s.createConversation('ip1', '/about', 'en');
  await s.addMessage(a.id, 'user', 'What are your hours?', { page: '/about' });
  await s.addMessage(a.id, 'assistant', 'Mon-Fri 9 to 6.', { provider: 'groq', model: 'openai/gpt-oss-20b', links_json: '[{"title":"Contact","url":"https://example.ae/contact"}]' });

  const b = await s.createConversation('ip2', '/pricing', 'en');
  await s.addMessage(b.id, 'user', 'Do you sell boats?', { page: '/pricing' });
  await s.addMessage(b.id, 'assistant', 'I don\'t have that information.', { no_info: 1 });

  const c = await s.createConversation('ip3', null, 'ar');
  await s.addMessage(c.id, 'user', '<script>alert("x")</script> hello', { page: '/' });
  const m = await s.addMessage(c.id, 'assistant', 'Hello <b>there</b>');
  await s.feedback(c.id, m, -1);
  return [a.id, b.id, c.id];
}

test('admin facts: create, list with search and paging, update, delete', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  await y.login();
  const f = (await c.json('POST', '/api/facts', { topic: 'Opening hours', fact: 'Mon-Fri 9 to 6', url: 'https://example.ae/contact' })).fact;
  assert.deepEqual(Object.keys(f), ['id', 'topic', 'fact', 'lang', 'url', 'always', 'active', 'updated_at']);
  assert.equal(f.lang, 'en');
  assert.equal(f.always, false);
  assert.equal(f.active, true);
  await c.json('POST', '/api/facts', { topic: 'الأسعار', fact: '100% sure_price', lang: 'ar', always: true });
  for (let i = 0; i < 3; i++) {
    await c.json('POST', '/api/facts', { topic: `Filler ${i}`, fact: 'x' });
  }

  const list = await c.json('GET', '/api/facts?page=1&per_page=2');
  assert.equal(list.total, 5);
  assert.equal(list.items.length, 2);
  assert.equal(list.per_page, 2);
  assert.equal((await c.json('GET', '/api/facts?page=3&per_page=2')).items.length, 1);
  assert.equal((await c.json('GET', '/api/facts?per_page=5000')).per_page, 100);
  assert.equal((await c.json('GET', '/api/facts?per_page=abc')).per_page, 25);
  assert.equal((await c.json('GET', '/api/facts?q=' + encodeURIComponent('100%'))).total, 1, 'LIKE wildcards are literal');
  assert.equal((await c.json('GET', '/api/facts?q=' + encodeURIComponent('_x'))).total, 0);
  assert.equal((await c.json('GET', '/api/facts?q=hours')).total, 1);

  const u = (await c.json('PUT', '/api/facts/' + f.id, { fact: 'Mon-Sat 9 to 6', active: false, url: '' })).fact;
  assert.equal(u.fact, 'Mon-Sat 9 to 6');
  assert.equal(u.topic, 'Opening hours', 'partial update keeps the rest');
  assert.equal(u.active, false);
  assert.equal(u.url, null);
  assert.equal(await (await y.yuzu()).store().countFacts(), 4);

  const bad = await c.json('POST', '/api/facts', { topic: '', fact: 'f'.repeat(2001), lang: 'fr', url: 'javascript:x', always: 'yes' }, 422);
  assert.deepEqual(Object.keys(bad.fields), ['topic', 'fact', 'lang', 'url', 'always']);
  assert.equal((await c.call('PUT', '/api/facts/' + f.id, { body: { topic: 't'.repeat(191) } })).status, 422);
  assert.equal((await c.call('PUT', '/api/facts/99999', { body: { topic: 'x' } })).status, 404);

  assert.equal((await c.call('DELETE', '/api/facts/' + f.id)).status, 200);
  assert.equal((await c.call('DELETE', '/api/facts/' + f.id)).status, 404);
  assert.equal((await c.json('GET', '/api/facts')).total, 4);
});

test('admin conversations: list, filters, search, detail and delete', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  await y.login();
  const [a, b, x] = await seedChats(y);

  const all = await c.json('GET', '/api/conversations');
  assert.equal(all.total, 3);
  const row = all.items.find((/** @type {any} */ r) => r.id === b);
  assert.deepEqual(Object.keys(row), ['id', 'started_at', 'last_message_at', 'lang', 'start_page', 'message_count', 'first_question', 'unanswered', 'down', 'ref']);
  assert.equal(row.first_question, 'Do you sell boats?');
  assert.equal(row.unanswered, 1);
  assert.equal(row.message_count, 1);

  const ids = async (/** @type {string} */ q) => (await c.json('GET', '/api/conversations' + q)).items.map((/** @type {any} */ r) => r.id);
  assert.deepEqual(await ids('?filter=unanswered'), [b]);
  assert.deepEqual(await ids('?filter=down'), [x]);
  assert.deepEqual(await ids('?q=hours'), [a]);
  assert.equal((await c.call('GET', '/api/conversations?filter=drop')).status, 422);

  const d = await c.json('GET', '/api/conversations/' + a);
  assert.equal(d.conversation.id, a);
  assert.deepEqual(d.messages.map((/** @type {any} */ m) => m.role), ['user', 'assistant']);
  assert.deepEqual(d.messages[1].links, [{ title: 'Contact', url: 'https://example.ae/contact' }]);
  assert.equal(d.messages[1].provider, 'groq');
  assert.equal(d.messages[1].no_info, false);
  assert.equal(d.messages[1].feedback, null);
  assert.equal(d.conversation.token, undefined, 'the visitor token is not exposed');
  assert.equal(d.messages[0].ip_hash, undefined);

  const raw = await c.call('GET', '/api/conversations/' + x);
  const msgs = raw.data.messages;
  assert.equal(msgs[0].content, '<script>alert("x")</script> hello', 'returned as-is; the panel shows it as text');
  assert.equal(msgs[1].feedback, -1);
  assert.equal(raw.headers['Content-Type'], 'application/json; charset=utf-8');

  assert.equal((await c.call('GET', '/api/conversations/99999')).status, 404);
  assert.equal((await c.call('DELETE', '/api/conversations/' + x)).status, 200);
  assert.equal((await c.call('GET', '/api/conversations/' + x)).status, 404);
  const db = (await y.yuzu()).store().db();
  assert.equal(Number(await db.value('SELECT COUNT(*) FROM {messages} WHERE conversation_id = ?', [x])), 0);
  assert.equal(Number(await db.value('SELECT COUNT(*) FROM {feedback}')), 0);
  assert.equal((await c.call('DELETE', '/api/conversations/' + x)).status, 404);
});

test('admin unanswered: no-info answers and thumbs down, with the question', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  await y.login();
  const [, , x] = await seedChats(y);
  const items = (await c.json('GET', '/api/unanswered?days=30')).items;
  assert.equal(items.length, 2);
  assert.deepEqual(Object.keys(items[0]), ['question', 'answer', 'created_at', 'conversation_id', 'page', 'reason']);
  assert.equal(items[0].reason, 'down', 'newest first');
  assert.equal(items[0].conversation_id, x);
  assert.equal(items[1].reason, 'no_info');
  assert.equal(items[1].question, 'Do you sell boats?');
  assert.equal(items[1].page, '/pricing');
  await (await y.yuzu()).store().db().run('UPDATE {messages} SET created_at = ?', [dbNow(y.runtime.now(), -40 * 86400)]);
  assert.deepEqual((await c.json('GET', '/api/unanswered')).items, []);
  assert.equal((await c.json('GET', '/api/unanswered?days=999')).items.length, 2, 'days is clamped to 365');
});

test('admin usage: per day and per provider, zero-filled', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  await y.login();
  await seedChats(y);
  const store = (await y.yuzu()).store();
  /** @type {(provider: string, status: string, tokens: number, latency: number, fallback: boolean, ago: number) => Promise<void>} */
  const mk = async (provider, status, tokens, latency, fallback, ago) => {
    const r = new Result();
    r.provider = provider;
    r.model = 'm1';
    r.status = status;
    r.ok = status === 'ok';
    r.totalTokens = tokens;
    r.latencyMs = latency;
    await store.logUsage(r, 'chat', fallback);
    if (ago > 0) {
      await store.db().run('UPDATE {ai_usage} SET created_at = ? WHERE id = (SELECT MAX(id) FROM {ai_usage})', [dbNow(y.runtime.now(), -ago * 86400)]);
    }
  };
  await mk('groq', 'ok', 100, 400, false, 0);
  await mk('groq', 'rate_limited', 0, 100, false, 0);
  await mk('openrouter', 'ok', 50, 1000, true, 0);
  await mk('groq', 'ok', 10, 300, false, 2);
  await mk('groq', 'ok', 10, 300, false, 60);

  const d = await c.json('GET', '/api/usage?days=7');
  assert.equal(d.days.length, 7);
  assert.equal(d.days[6].date, day(y));
  assert.deepEqual(d.days[6], { date: day(y), calls: 3, ok: 2, failed: 1, tokens: 150, cost_usd: 0 });
  assert.equal(d.days[4].calls, 1);
  assert.equal(d.days[0].calls, 0);
  const p = Object.fromEntries(d.providers.map((/** @type {any} */ r) => [r.provider, r]));
  assert.deepEqual(p.groq, { provider: 'groq', model: 'm1', billing: 'free', calls: 3, ok: 2, failed: 1, tokens: 110, avg_latency_ms: 267, fallback_rate: 0, cost_usd: 0, estimated: 0 });
  assert.equal(p.openrouter.fallback_rate, 1);
  assert.deepEqual(d.totals, { calls: 4, ok: 3, failed: 1, tokens: 160, conversations: 3, cost_usd: 0 });
  assert.equal(d.cost, 0);
  assert.equal((await c.json('GET', '/api/usage?days=5000')).days.length, 180);
});

const PAGE = (/** @type {string} */ title, /** @type {string} */ body) => '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>' + title + '</title></head><body><main><h1>' + title + '</h1><p>' + body + '</p></main></body></html>';

test('admin knowledge: crawl start, steps, busy, list, search and delete', async (t) => {
  const tr = new FakeTransport();
  tr.page('https://example.ae/', PAGE('Home', 'Welcome to Example Homes. We rent villas in Dubai Marina to families. <a href="/about/">About</a>'));
  tr.page('https://example.ae/about/', PAGE('About us', 'Example Homes was founded in 2011 and manages holiday rentals with care.'));
  const y = await makeAdmin({ crawlResolver: () => ['93.184.216.34'] }, { t, runtime: { transport: tr } });
  const c = y.client;
  await y.login();

  let k = await c.json('GET', '/api/knowledge');
  assert.equal(k.crawl.state, 'idle');
  assert.equal(k.stats.documents, 0);
  assert.equal((await c.call('POST', '/api/knowledge/crawl', { body: { max_pages: 0 } })).status, 422);

  const s = await c.json('POST', '/api/knowledge/crawl', { max_pages: 10 });
  assert.equal(s.crawl.state, 'running');
  assert.equal((await c.json('POST', '/api/knowledge/crawl', {}, 409)).error, 'busy');

  /** @type {any} */
  let step = null;
  for (let i = 0; i < 10 && !(step?.done ?? false); i++) {
    step = (await c.json('POST', '/api/knowledge/crawl/step')).step;
  }
  assert.equal(step.done, true);
  assert.deepEqual(Object.keys(step), ['done', 'processed', 'indexed', 'errors', 'skipped', 'queued']);

  k = await c.json('GET', '/api/knowledge?per_page=1');
  assert.equal(k.crawl.state, 'finished');
  assert.equal(k.total, 2);
  assert.equal(k.items.length, 1);
  assert.deepEqual(Object.keys(k.items[0]), ['url', 'title', 'lang', 'chunks', 'source', 'status', 'fetched_at']);
  assert.equal((await c.json('GET', '/api/knowledge?q=about')).total, 1);

  const found = (await c.json('POST', '/api/knowledge/search', { query: 'when was it founded' })).items;
  assert.equal(found[0].url, 'https://example.ae/about/');
  assert.deepEqual(Object.keys(found[0]), ['url', 'title', 'heading', 'text', 'score']);
  assert.equal((await c.call('POST', '/api/knowledge/search', { body: { query: '' } })).status, 422);

  const del = '/api/knowledge/documents?url=' + encodeURIComponent('https://example.ae/about/');
  assert.equal((await c.call('DELETE', del)).status, 200);
  assert.equal((await c.call('DELETE', del)).status, 404);
  assert.equal((await c.json('GET', '/api/knowledge')).stats.documents, 1);

  // A crawl that stopped being stepped more than 2 minutes ago is not "busy"
  await c.json('POST', '/api/knowledge/crawl', { max_pages: 10 });
  const old = dbNow(y.runtime.now(), -300);
  const store = (await y.yuzu()).store();
  await store.db().run('UPDATE {crawl_queue} SET updated_at = ?', [old]);
  await store.setMeta('crawl_started_at', old);
  assert.equal((await c.call('POST', '/api/knowledge/crawl', { body: { max_pages: 10 } })).status, 200);
});

test('admin knowledge: crawling needs site.url', async (t) => {
  const y = await makeAdmin({ config: {} }, { t });
  await y.login();
  const d = await y.client.json('POST', '/api/knowledge/crawl', { max_pages: 5 }, 422);
  assert.ok(d.fields['site.url']);
  assert.equal((await y.client.json('GET', '/api/knowledge')).crawl.state, 'idle');
});

test('admin overview: checklist, chain, week and embed', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  await y.login();
  let d = await c.json('GET', '/api/overview');
  assert.deepEqual(Object.keys(d), ['ok', 'ready', 'enabled', 'checklist', 'chain', 'skipped', 'budget', 'week', 'knowledge', 'embed']);
  assert.equal(d.budget.state, 'off');
  assert.equal(d.ready, false);
  assert.deepEqual(d.checklist.map((/** @type {any} */ i) => i.id), ['site', 'key', 'knowledge', 'contact', 'widget', 'leads']);
  assert.deepEqual(d.checklist.map((/** @type {any} */ i) => i.done), [true, false, false, false, false, false]);
  assert.deepEqual(d.chain, []);
  assert.ok(d.skipped.join('\n').includes('groq:openai/gpt-oss-20b: no key'));
  assert.equal(d.embed, '<script src="http://admin.test/yuzu/widget.js" defer></script>');

  await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: 'gsk_OVERVIEW000001' });
  await c.json('POST', '/api/facts', { topic: 'Hours', fact: '9 to 6' });
  await c.json('PUT', '/api/settings', { assistant: { contact_url: 'https://example.ae/contact' }, leads: { notify_email: 'sales@example.ae' } });
  await seedChats(y);
  const yz = await y.yuzu();
  await yz.settings().save('limits.per_provider_day', 1);
  const r = new Result();
  r.provider = 'groq';
  r.model = 'openai/gpt-oss-120b';
  r.status = 'ok';
  r.ok = true;
  await yz.store().logUsage(r, 'chat', true);

  const fresh = createYuzu({ secret: TEST_SECRET, database: y.db, runtime: y.runtime, config: { site: { name: 'Test Site', url: 'https://example.ae' } }, admin: { crawler: { delay_ms: 0 } } });
  await fresh.install();
  const first = (await (await fresh.scope()).providers())[0];
  await (await fresh.scope()).store().setState('cooldown:' + first.slot(), '1', 120);
  c.y = /** @type {any} */ ({ app: fresh });
  d = await c.json('GET', '/api/overview');
  assert.equal(d.ready, true);
  assert.deepEqual(d.checklist.map((/** @type {any} */ i) => i.done), [true, true, true, true, true, true]);
  assert.deepEqual(d.chain[0], { provider: 'groq', model: 'openai/gpt-oss-20b', label: 'Groq · GPT-OSS 20B', billing: 'free', price: null, geo_only: false, status: 'resting', resting_for: d.chain[0].resting_for, calls_today: 0, cap_today: 1 });
  assert.ok(d.chain[0].resting_for > 100);
  assert.equal(d.chain[1].status, 'capped');
  assert.deepEqual(d.week, { conversations: 3, messages: 3, unanswered: 1, thumbs_up: 0, thumbs_down: 1, fallback_rate: 1, leads: 0 });
  assert.deepEqual(Object.keys(d.knowledge), ['documents', 'chunks', 'facts', 'languages', 'last_crawl']);
  assert.equal(d.knowledge.facts, 1);
});


test('admin shell: CSP without inline scripts, frame and referrer headers, JSON config', async (t) => {
  const y = await makeAdmin({}, { t });
  const yz = await y.yuzu();
  const api = await yz.admin({ public_api: 'https://api.example.ae/yuzu/' });
  const r = await api.handle(new YuzuRequest({ method: 'GET', path: '/', headers: { host: ADMIN_HOST } }));
  assert.equal(r.status, 200);
  assert.equal(r.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.equal(r.headers['X-Frame-Options'], 'DENY');
  assert.equal(r.headers['Referrer-Policy'], 'same-origin');
  assert.equal(r.headers['Cache-Control'], 'no-store');
  const csp = r.headers['Content-Security-Policy'];
  const has = (/** @type {string} */ s) => assert.ok(csp.includes(s), `${s} in ${csp}`);
  has("default-src 'none'");
  has("script-src 'self' https://api.example.ae;");
  has("connect-src 'self' https://api.example.ae;");
  has("style-src 'self' 'unsafe-inline'");
  has("font-src 'self'");
  has("frame-ancestors 'none'");
  has("base-uri 'none'");
  assert.ok(!csp.includes('unsafe-eval'));
  assert.ok(!csp.includes("script-src 'self' 'unsafe-inline'"));
  const body = bodyText(r);
  assert.ok(body.includes('<div id="yuzu-admin"></div>'));
  assert.ok(body.includes('<script src="/yuzu-admin/admin.js?v='));
  assert.ok(body.includes('<link rel="stylesheet" href="/yuzu-admin/admin.css?v='));
  const m = /<script type="application\/json" id="yuzu-admin-config">(.*?)<\/script>/s.exec(body);
  assert.ok(m);
  assert.equal(JSON.parse(m[1]).public_api, 'https://api.example.ae/yuzu/');
  assert.equal((body.match(/<script(?![^>]*\bsrc=)(?![^>]*application\/json)/g) ?? []).length, 0, 'no executable inline script');

  const local = await (await yz.admin()).handle(new YuzuRequest({ method: 'GET', path: '/', headers: { host: ADMIN_HOST } }));
  assert.ok(local.headers['Content-Security-Policy'].includes("script-src 'self'; "));
  assert.equal((await (await yz.admin()).handle(new YuzuRequest({ method: 'POST', path: '/', headers: { host: ADMIN_HOST } }))).status, 405);
});

test('admin assets: admin.js and admin.css with ETag and 304', async (t) => {
  const y = await makeAdmin({}, { t });
  const api = await (await y.yuzu()).admin();
  const r = await api.handle(new YuzuRequest({ method: 'GET', path: '/admin.js' }));
  assert.equal(r.status, 200);
  assert.equal(r.headers['Content-Type'], 'application/javascript; charset=utf-8');
  assert.equal(r.headers['X-Content-Type-Options'], 'nosniff');
  assert.notEqual(r.body, '');
  const again = await api.handle(new YuzuRequest({ method: 'GET', path: '/admin.js', headers: { 'if-none-match': r.headers.ETag } }));
  assert.equal(again.status, 304);
  assert.equal(again.body, '');
  const css = await api.handle(new YuzuRequest({ method: 'GET', path: '/admin.css' }));
  assert.equal(css.status, 200);
  assert.equal(css.headers['Content-Type'], 'text/css; charset=utf-8');
});

test('admin fonts: only the three known files, as font/woff2', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-admin-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'assets', 'fonts'), { recursive: true });
  const fontBytes = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, ...Buffer.from('binary')]);
  writeFileSync(join(dir, 'assets', 'fonts', 'archivo-latin.woff2'), fontBytes);
  writeFileSync(join(dir, 'assets', 'secret.txt'), 'secret');
  const tmpRes = fileResources(dir);
  const real = fileResources();
  // assetsDir "assets" comes from the temp folder, everything else from the bundled resources
  const resources = {
    text: (/** @type {string} */ p) => (p.startsWith('assets/') ? tmpRes : real).text(p),
    bytes: (/** @type {string} */ p) => (p.startsWith('assets/') ? tmpRes : real).bytes(p),
  };
  const y = await makeAdmin({}, { t, runtime: { resources } });
  const yz = await y.yuzu();
  const stubAuth = /** @type {any} */ ({ mode: () => 'password', user: async () => null, csrfToken: async () => null, csrfValid: async () => false });
  const api = new AdminApi(yz, stubAuth, '/yuzu/', '/yuzu-admin/', {}, 'assets');
  const get = (/** @type {string} */ path, /** @type {Record<string,string>} */ headers = {}) => api.handle(new YuzuRequest({ method: 'GET', path, headers }));
  const r = await get('/fonts/archivo-latin.woff2');
  assert.equal(r.status, 200);
  assert.equal(r.headers['Content-Type'], 'font/woff2');
  assert.equal(r.headers['Cache-Control'], 'public, max-age=31536000, immutable');
  assert.deepEqual(Buffer.from(typeof r.body === 'string' ? Buffer.from(r.body, 'latin1') : r.body), fontBytes);
  assert.equal((await get('/fonts/archivo-latin.woff2', { 'if-none-match': r.headers.ETag })).status, 304);
  for (const path of ['/fonts/other.woff2', '/fonts/../secret.txt', '/fonts/..%2Fsecret.txt', '/fonts/fonts/archivo-latin.woff2', '/fonts/space-grotesk-latin.woff2']) {
    const bad = await get(path);
    assert.equal(bad.status, 404, path);
    assert.ok(!bodyText(bad).includes('secret'));
  }
  // The shipped fonts are served from resources/admin/fonts
  const y2 = await makeAdmin({}, { t });
  const shipped = await (await (await y2.yuzu()).admin()).handle(new YuzuRequest({ method: 'GET', path: '/fonts/jetbrains-mono-latin.woff2' }));
  assert.equal(shipped.status, 200);
  assert.equal(Buffer.from(/** @type {Uint8Array} */ (shipped.body)).subarray(0, 4).toString('latin1'), 'wOF2');
});

test('admin: no endpoint exposes the password hash or key values', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  await y.login();
  await c.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: 'gsk_NEVERSHOWN00042' });
  await seedChats(y);
  const yz = await y.yuzu();
  const hash = String(await yz.store().setting('secret.admin_password'));
  assert.notEqual(hash, '');
  assert.equal(yz.settings().get('secret'), null, 'secret.* is not part of the settings tree');
  await assert.rejects(async () => yz.settings().save('secret.admin_password', 'x'));

  let bodies = '';
  for (const path of ['/', '/api/session', '/api/overview', '/api/keys', '/api/settings', '/api/facts', '/api/knowledge', '/api/conversations', '/api/conversations/1', '/api/unanswered', '/api/usage']) {
    const r = await c.call('GET', path);
    assert.equal(r.status, 200, path);
    bodies += bodyText(r) + JSON.stringify(r.headers);
  }
  for (const needle of [hash, hash.slice(7, 27), 'NEVERSHOWN', 'admin_password', TEST_SECRET]) {
    assert.ok(!bodies.includes(needle), `leaked ${needle.slice(0, 8)}`);
  }
});

// ---- extra tests beyond the PHP file (spec/v0.3.md section 19)

test('admin: the shell CSP is default-src none, script-src self, frame-ancestors none, with X-Frame-Options DENY', async (t) => {
  const y = await makeAdmin({}, { t });
  const r = await y.client.call('GET', '/');
  assert.equal(r.status, 200);
  const csp = r.headers['Content-Security-Policy'];
  assert.ok(csp.includes("default-src 'none'"));
  assert.ok(/script-src 'self'(;| https)/.test(csp));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.equal(r.headers['X-Frame-Options'], 'DENY');
});

test('admin: facts, conversations and knowledge writes need the CSRF header, a matching Origin and not cross-site', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  await y.login();
  const [a] = await seedChats(y);
  const routes = /** @type {[string, string, unknown][]} */ ([
    ['POST', '/api/facts', { topic: 'T', fact: 'F' }],
    ['DELETE', '/api/conversations/' + a, undefined],
    ['POST', '/api/knowledge/crawl', { max_pages: 5 }],
    ['POST', '/api/knowledge/search', { query: 'hours' }],
    ['DELETE', '/api/knowledge/documents?url=' + encodeURIComponent('https://example.ae/x'), undefined],
  ]);
  for (const [method, path, body] of routes) {
    assert.equal((await c.call(method, path, { body, csrf: null })).status, 403, `${method} ${path} without CSRF`);
    assert.equal((await c.call(method, path, { body, csrf: 'x'.repeat(64) })).status, 403, `${method} ${path} wrong CSRF`);
    assert.equal((await c.call(method, path, { body, origin: 'https://evil.example' })).status, 403, `${method} ${path} foreign origin`);
    assert.equal((await c.call(method, path, { body, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, `${method} ${path} cross-site`);
  }
  assert.equal((await c.call('GET', '/api/conversations/' + a)).status, 200, 'refused deletes changed nothing');
  assert.equal((await c.json('GET', '/api/facts')).total, 0);
});

test('admin: a __proto__ body on facts, conversations and knowledge writes does not pollute Object.prototype', async (t) => {
  const y = await makeAdmin({}, { t });
  const c = y.client;
  await y.login();
  const [a] = await seedChats(y);
  const raw = '{"__proto__":{"x":1}}';
  const fact = (await c.json('POST', '/api/facts', { topic: 'T', fact: 'F' })).fact;
  for (const [method, path] of /** @type {[string, string][]} */ ([
    ['POST', '/api/facts'],
    ['PUT', '/api/facts/' + fact.id],
    ['DELETE', '/api/conversations/' + a],
    ['POST', '/api/knowledge/crawl'],
    ['POST', '/api/knowledge/crawl/step'],
    ['POST', '/api/knowledge/search'],
  ])) {
    await c.call(method, path, { raw });
    assert.equal(/** @type {any} */ ({}).x, undefined, `${method} ${path}`);
    assert.equal(/** @type {any} */ (Object.prototype).x, undefined);
  }
});

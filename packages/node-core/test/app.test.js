// @ts-check
// createYuzu() and YuzuApp (spec 14.1, 19 items 29 and 40): options, dev mode, routing of
// handle(), per-request scopes, install, close.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createYuzu, devMode } from '../src/app.js';
import { VERSION, Yuzu } from '../src/yuzu.js';
import { MockProvider } from '../src/providers/mock-provider.js';
import { Schema } from '../src/store/schema.js';
import { InvalidArgumentError } from '../src/support/errors.js';
import { PACKAGE_DIR, TEST_SECRET, fileResources, testRuntime } from './support.js';
import { openDatabase } from './store-support.js';
import { makeYuzu, SITE } from './n5-support.js';
import * as core from '../src/index.js';

/** @param {import('node:test').TestContext} t */
async function db(t) {
  const o = await openDatabase('sqlite');
  t.after(o.cleanup);
  return o.db;
}

test('app: Yuzu.VERSION equals the package version', () => {
  const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));
  assert.equal(VERSION, pkg.version);
  assert.equal(Yuzu.VERSION, pkg.version);
  assert.equal(core.VERSION, pkg.version);
  assert.equal(typeof core.createYuzu, 'function');
});

test('app: secret, runtime and database are required; short secrets refused', async (t) => {
  const runtime = testRuntime();
  const database = await db(t);
  assert.throws(() => createYuzu(/** @type {any} */ ({ database, runtime })), InvalidArgumentError);
  assert.throws(() => createYuzu({ secret: 'short', database, runtime }), /at least 32 bytes/);
  assert.throws(() => createYuzu(/** @type {any} */ ({ secret: TEST_SECRET, database })), InvalidArgumentError);
  assert.throws(() => createYuzu(/** @type {any} */ ({ secret: TEST_SECRET, runtime })), InvalidArgumentError);
  assert.doesNotThrow(() => createYuzu({ secret: TEST_SECRET, database, runtime }));
});

test('app: dev mode only by option or YUZU_DEV=1, never with NODE_ENV=production or on a Worker', () => {
  const base = { secret: TEST_SECRET, database: /** @type {any} */ ({}) };
  assert.equal(devMode({ ...base, runtime: testRuntime() }), false);
  assert.equal(devMode({ ...base, runtime: testRuntime(), dev: true }), true);
  assert.equal(devMode({ ...base, runtime: testRuntime({ env: { YUZU_DEV: '1' } }) }), true);
  assert.equal(devMode({ ...base, runtime: testRuntime({ env: { YUZU_DEV: 'true' } }) }), false);
  assert.throws(() => devMode({ ...base, runtime: testRuntime({ env: { NODE_ENV: 'production' } }), dev: true }), /production/);
  assert.throws(() => createYuzu({ ...base, runtime: testRuntime({ env: { YUZU_DEV: '1', NODE_ENV: 'production' } }) }), /production/);
  const worker = { ...testRuntime({ env: { YUZU_DEV: '1' } }), name: /** @type {const} */ ('worker') };
  assert.equal(devMode({ ...base, runtime: worker }), false);
  assert.equal(devMode({ ...base, runtime: worker, dev: true }), false);
});

test('app: install migrates to the schema version and can run again', async (t) => {
  const database = await db(t);
  const app = createYuzu({ secret: TEST_SECRET, database, runtime: testRuntime({ resources: fileResources() }) });
  assert.equal(await app.install(), Schema.VERSION);
  assert.equal(await app.install(), Schema.VERSION);
  assert.equal(await new Schema(database).version(), Schema.VERSION);
});

test('app: handle() routes the public and admin paths, 301 for the bare admin path, 404 JSON otherwise', async (t) => {
  const y = await makeYuzu({ providers: [new MockProvider('mock')] }, { t });
  const health = await y.app.handle(new Request('https://example.ae/yuzu/health'), { ip: '203.0.113.9', https: true });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).version, VERSION);
  assert.equal(health.headers.get('cache-control'), 'no-store');

  const head = await y.app.handle(new Request('https://example.ae/yuzu/health', { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const bare = await y.app.handle(new Request('https://example.ae/yuzu-admin'));
  assert.equal(bare.status, 301);
  assert.equal(bare.headers.get('location'), '/yuzu-admin/');

  const other = await y.app.handle(new Request('https://example.ae/elsewhere'));
  assert.equal(other.status, 404);
  assert.equal((await other.json()).error, 'not_found');

  const chat = await y.app.handle(new Request('https://example.ae/yuzu/chat', {
    method: 'POST',
    headers: { origin: SITE, 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Hello' }),
  }), { ip: '::ffff:203.0.113.9', https: true });
  assert.equal(chat.status, 200);
  assert.equal(chat.headers.get('access-control-allow-origin'), SITE);
  assert.equal(chat.headers.get('set-cookie'), null, 'no cookies on the public API');
});

test('app: custom paths; the more specific path wins when one is inside the other', async (t) => {
  const y = await makeYuzu({ providers: [new MockProvider('mock')], publicPath: 'chat-api', adminPath: '/chat-api/admin/' }, { t });
  assert.equal(y.app.publicPath, '/chat-api/');
  assert.equal(y.app.adminPath, '/chat-api/admin/');
  const health = await y.app.handle(new Request('https://example.ae/chat-api/health'));
  assert.equal((await health.json()).ok, true);
  const bare = await y.app.handle(new Request('https://example.ae/chat-api/admin'));
  assert.equal(bare.status, 301);
  assert.equal((await y.app.handle(new Request('https://example.ae/yuzu/health'))).status, 404);
});

test('app: every request gets a fresh scope that reads the settings once', async (t) => {
  const y = await makeYuzu({ providers: [new MockProvider('mock')] }, { t });
  const a = await y.yuzu();
  const b = await y.yuzu();
  assert.notEqual(a, b);
  assert.notEqual(a.settings(), b.settings());
  assert.equal(a.store(), b.store(), 'the store and database are shared');
  await a.settings().save('assistant.name', 'Lemon');
  assert.equal(a.settings().get('assistant.name'), 'Lemon');
  const c = await y.yuzu();
  assert.equal(c.settings().get('assistant.name'), 'Lemon', 'the next request sees the saved value');
  assert.equal((await y.call('GET', '/config')).data.assistant.name, 'Lemon');
});

test('app: host config wins over the panel and the host keys are never shown', async (t) => {
  const y = await makeYuzu({ config: { assistant: { name: 'Host Name' } }, keys: { groq: { key: 'gsk_hostkey_secret' } } }, { t });
  const yuzu = await y.yuzu();
  await yuzu.settings().save('assistant.name', 'Panel Name').catch(() => {});
  assert.equal((await y.yuzu()).settings().get('assistant.name'), 'Host Name');
  assert.ok(!JSON.stringify((await y.call('GET', '/config')).data).includes('gsk_hostkey_secret'));
});

test('app: a scope exposes the PHP Yuzu hooks', async (t) => {
  const y = await makeYuzu({ providers: [new MockProvider('mock')] }, { t });
  const yuzu = await y.yuzu();
  assert.equal(yuzu.aiMode(), 'free_only');
  assert.equal(yuzu.geoSource(), 'none');
  assert.equal((await yuzu.providers()).length, 1);
  assert.deepEqual(await yuzu.skippedProviders(), []);
  assert.equal(yuzu.pack().id, 'general');
  assert.equal(yuzu.chain().length > 0, true);
  assert.equal(typeof yuzu.index().search, 'function');
  assert.deepEqual(await yuzu.cleanup(), [0, 0, 0, 0]);
});

test('app: crawler() needs site.url', async (t) => {
  const y = await makeYuzu({ config: { site: { url: '' } } }, { t });
  const yuzu = await y.yuzu();
  assert.throws(() => yuzu.crawler(), /set site.url before crawling/);
});

test('app: dev mode without keys answers with the two mocks', async (t) => {
  const y = await makeYuzu({ dev: true }, { t });
  const r = await y.post('/chat', { message: 'hi' }, { origin: null });
  assert.equal(r.status, 200);
  assert.ok(r.data.reply.includes('Test mode'));
  assert.equal((await y.call('GET', '/health')).data.providers, 2);
});

test('app: a failing database start answers the generic 500 and is retried', async (t) => {
  const runtime = testRuntime({ resources: fileResources() });
  let fail = true;
  const real = await db(t);
  const database = new Proxy(real, {
    get(target, prop) {
      if (fail && ['all', 'one', 'value', 'run', 'insert'].includes(String(prop))) {
        return async () => {
          throw new Error('database down: secret details');
        };
      }
      const v = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const app = createYuzu({ secret: TEST_SECRET, database, runtime, providers: [new MockProvider('mock')], config: { site: { url: SITE } } });
  fail = false;
  await app.install();
  fail = true;
  const chat = () => app.handle(new Request('https://example.ae/yuzu/chat', {
    method: 'POST', headers: { origin: 'https://example.ae' }, body: JSON.stringify({ message: 'hi' }),
  }));
  const r = await chat();
  assert.equal(r.status, 500);
  const text = await r.text();
  assert.ok(text.includes('server_error'));
  assert.ok(!text.includes('secret details'));
  assert.ok(runtime.logs.every((l) => !l.message.includes('secret details')), 'only the class name is logged');
  fail = false;
  assert.equal((await chat()).status, 200, 'works again');
});

test('app: close() closes the database', async (t) => {
  const o = await openDatabase('sqlite');
  t.after(o.cleanup);
  let closed = 0;
  const database = new Proxy(o.db, {
    get(target, prop) {
      if (prop === 'close') {
        return async () => {
          closed++;
        };
      }
      const v = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const app = createYuzu({ secret: TEST_SECRET, database, runtime: testRuntime({ resources: fileResources() }) });
  await app.install();
  await app.close();
  assert.equal(closed, 1);
});

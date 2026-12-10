// @ts-check
// spec/v0.3.md 19 item 35: prototype pollution through settings paths or JSON input.
// Every package-F entry point that builds objects from user data is fed "__proto__",
// "constructor" and "prototype" keys; Object.prototype must stay clean.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { phpJsonDecode, phpJsonEncode } from '../src/support/json.js';
import { safeKey } from '../src/support/php.js';
import { YuzuRequest, fromWebRequest, parseQuery } from '../src/http/request.js';
import { YuzuResponse } from '../src/http/response.js';
import { InvalidArgumentError } from '../src/support/errors.js';
import { TEST_SECRET, memorySettingsStore } from './support.js';

const EVIL_JSON = '{"__proto__": {"x": 1, "polluted": true}, "constructor": {"prototype": {"y": 1}}, "a": {"__proto__": {"z": 1}}}';

function assertClean() {
  const o = /** @type {Record<string, unknown>} */ ({});
  for (const k of ['x', 'y', 'z', 'polluted', 'evil']) {
    assert.equal(o[k], undefined, `Object.prototype.${k} was polluted`);
  }
}

afterEach(assertClean);

test('safeKey rejects the three dangerous names', () => {
  for (const k of ['__proto__', 'constructor', 'prototype']) {
    assert.equal(safeKey(k), false);
  }
  assert.equal(safeKey('limits'), true);
  assert.equal(safeKey(0), true);
});

test('JSON decoding keeps __proto__ as data, and re-encoding is safe', () => {
  const v = /** @type {Record<string, any>} */ (phpJsonDecode(EVIL_JSON));
  assert.ok(Object.prototype.hasOwnProperty.call(v, '__proto__'));
  assert.equal(typeof phpJsonEncode(v), 'string');
});

test('request JSON bodies and query strings', async () => {
  const r = new YuzuRequest({ method: 'POST', path: '/chat', body: EVIL_JSON, headers: { __proto__: 'x', 'Content-Type': 'a' } });
  const data = /** @type {Record<string, unknown>} */ (r.json());
  assert.equal(typeof data, 'object');
  assert.equal(r.header('content-type'), 'a');
  const q = parseQuery('__proto__[evil]=1&constructor[prototype][evil]=1&a[__proto__][evil]=1&prototype=1&ok=1');
  assert.equal(q.ok, '1');
  const web = await fromWebRequest(new Request('https://x.ae/yuzu/chat?__proto__[evil]=1', {
    method: 'POST', body: EVIL_JSON, headers: { 'content-type': 'application/json' },
  }), { basePath: '/yuzu' });
  web.json();
});

test('responses built from user data', () => {
  const res = YuzuResponse.json(200, phpJsonDecode(EVIL_JSON)).withHeaders(/** @type {any} */ (phpJsonDecode('{"__proto__": "x"}')));
  assert.equal(res.status, 200);
  res.data();
});

test('Settings: host config, stored rows, save() paths and merge()', async () => {
  const store = memorySettingsStore();
  await store.saveSetting('__proto__.evil', '1');
  await store.saveSetting('constructor.prototype.evil', '1');
  await store.saveSetting('limits', '{"__proto__": {"evil": 1}}');
  const crypto = await Crypto.create(TEST_SECRET);
  const host = /** @type {Record<string, unknown>} */ (phpJsonDecode(EVIL_JSON));
  const s = await Settings.load(store, crypto, host, /** @type {any} */ (phpJsonDecode('{"__proto__": {"key": "x"}}')), {});
  assert.equal(s.get('limits.per_ip_hour'), 20);
  for (const path of ['__proto__.evil', 'a.constructor.b', 'prototype', 'limits.__proto__']) {
    await assert.rejects(s.save(path, 1), InvalidArgumentError, path);
  }
  Settings.merge({}, /** @type {Record<string, unknown>} */ (phpJsonDecode(EVIL_JSON)));
  assert.equal(s.get('__proto__.evil'), null);
  await s.credentials(/** @type {any} */ (phpJsonDecode('{"__proto__": ["key"], "groq": ["key"]}')));
});

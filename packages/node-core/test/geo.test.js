// @ts-check
// Port of GeoTest (spec/v0.2.md section 4, spec/fixtures/routing.json `geo` and `normalise`):
// country normalising, the restricted list, and where the country comes from (Geo.resolve).
// make_yuzu()->settings() is Settings.load() over an in-memory store; $yuzu->country() and
// $yuzu->geoSource() (N5's composition root) are reproduced with Geo.resolve() and Geo.source().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture, memorySettingsStore, TEST_SECRET } from './support.js';
import { catalog } from './n4-support.js';
import { Geo } from '../src/ai/geo.js';
import { Catalog } from '../src/providers/catalog.js';
import { YuzuRequest } from '../src/http/request.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';

/**
 * @param {Record<string, string>} [headers]
 * @param {string|null} [country]
 */
function geoRequest(headers = {}, country = null) {
  return new YuzuRequest({ method: 'POST', path: '/chat', headers, body: '', ip: '10.0.0.1', query: {}, https: true, country });
}

/** make_yuzu(['config' => $config])->settings() @param {Record<string, unknown>} [config] */
async function settings(config = {}) {
  return Settings.load(memorySettingsStore(), await Crypto.create(TEST_SECRET), config);
}

const TRUSTED = { geo: { trust_cloudflare: true } };

/** @param {unknown} v */
const show = (v) => JSON.stringify(v);

test('geo: normalise lowercase, and the routing.json normalise cases', () => {
  assert.equal(Geo.normalise('ae'), 'AE');
  assert.equal(Geo.normalise(' de '), 'DE');
  for (const c of loadFixture('routing.json').normalise) {
    assert.equal(Geo.normalise(c.in), c.out, show(c.in));
  }
});

test('geo: XX/T1/ZZ unknown', () => {
  for (const code of ['XX', 'xx', 'T1', 't1', 'ZZ']) {
    assert.equal(Geo.normalise(code), null, code);
    assert.equal(Geo.freeTierAllowed(code), false, code);
  }
});

test('geo: invalid unknown', () => {
  for (const code of ['', ' ', 'A', 'ARE', '12', 'A1', 'Germany', 'ä', 'A\nE']) {
    assert.equal(Geo.normalise(code), null, show(code));
    assert.equal(Geo.freeTierAllowed(code), false, show(code));
  }
});

test('geo: every RESTRICTED code restricted', () => {
  assert.equal(Geo.RESTRICTED.length, 45, '27 EU + 7 outermost + 3 EEA + EU + 6 UK + CH');
  assert.equal(new Set(Geo.RESTRICTED).size, Geo.RESTRICTED.length, 'no duplicates');
  for (const code of Geo.RESTRICTED) {
    assert.equal(Geo.freeTierAllowed(code), false, code);
    assert.equal(Geo.freeTierAllowed(code.toLowerCase()), false, code);
  }
});

test("geo: RESTRICTED equals the catalog region groups (and Gemini's restriction)", () => {
  const a = [...new Set(Object.values(Catalog.REGION_GROUPS).flat())].sort();
  const b = [...Geo.RESTRICTED].sort();
  assert.deepEqual(a, b);
  const gemini = [...catalog().restrictedRegions('gemini')].sort();
  assert.deepEqual(b, gemini, 'gemini restricted_regions expand to the same list');
});

test('geo: Node-only: RESTRICTED has 45 unique codes including HU, equal to every REGION_GROUPS group expanded', () => {
  assert.equal(Geo.RESTRICTED.length, 45);
  assert.equal(new Set(Geo.RESTRICTED).size, 45);
  assert.ok(Geo.RESTRICTED.includes('HU'), 'HU (Hungary) is restricted');
  assert.deepEqual(Object.keys(Catalog.REGION_GROUPS).sort(), ['CH', 'EEA', 'UK']);
  /** @type {string[]} */
  const expanded = [];
  for (const group of Object.keys(Catalog.REGION_GROUPS)) {
    expanded.push(...Catalog.REGION_GROUPS[group]);
  }
  assert.equal(expanded.length, 45, 'no code in two groups');
  assert.deepEqual([...expanded].sort(), [...Geo.RESTRICTED].sort());
});

test('geo: AE allowed, null not allowed, EU restricted; routing.json geo cases', () => {
  assert.equal(Geo.freeTierAllowed('AE'), true);
  assert.equal(Geo.freeTierAllowed('ae'), true);
  assert.equal(Geo.freeTierAllowed(null), false);
  assert.equal(Geo.freeTierAllowed('EU'), false);
  assert.equal(Geo.normalise('eu'), 'EU');
  for (const c of loadFixture('routing.json').geo) {
    assert.equal(Geo.freeTierAllowed(c.country), c.allowed, show(c.country));
  }
});

test('geo resolve: request country wins', async () => {
  const s = await settings(TRUSTED);
  const option = () => 'DE';
  assert.deepEqual(await Geo.resolve(geoRequest({ 'cf-ipcountry': 'US' }, 'ae'), s, option), { country: 'AE', source: 'host' });
  // A host value Geo reads as unknown is still the host's answer
  assert.deepEqual(await Geo.resolve(geoRequest({ 'cf-ipcountry': 'US' }, 'XX'), s, option), { country: null, source: 'host' });
});

test('geo resolve: option callable', async () => {
  const s = await settings();
  /** @type {YuzuRequest|null} */
  let seen = null;
  /** @param {YuzuRequest} r */
  const option = (r) => {
    seen = r;
    return 'sa';
  };
  const request = geoRequest();
  assert.deepEqual(await Geo.resolve(request, s, option), { country: 'SA', source: 'host' });
  assert.ok(seen === request, 'the option gets the request');
  // A throwing resolver means unknown, not a broken chat (logged with the class name only)
  /** @type {string[]} */
  const logs = [];
  const throwing = () => {
    throw new RangeError('x-secret-detail');
  };
  assert.deepEqual(await Geo.resolve(request, s, throwing, (_l, m) => { logs.push(m); }), { country: null, source: 'host' });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /RangeError/);
  assert.doesNotMatch(logs[0], /x-secret-detail/);
  // Node: an async resolver, and one that rejects
  assert.deepEqual(await Geo.resolve(request, s, async () => 'qa'), { country: 'QA', source: 'host' });
  assert.deepEqual(await Geo.resolve(request, s, async () => { throw new Error('x'); }), { country: null, source: 'host' });
  assert.deepEqual(await Geo.resolve(request, s, /** @type {any} */ (() => 42)), { country: null, source: 'host' }, 'non-string: unknown');
});

test('geo resolve: host null stops search', async () => {
  const s = await settings(TRUSTED);
  assert.deepEqual(await Geo.resolve(geoRequest({ 'cf-ipcountry': 'AE' }), s, () => null), { country: null, source: 'host' });
});

test('geo resolve: cloudflare header ignored unless trusted', async () => {
  const request = geoRequest({ 'cf-ipcountry': 'AE' });
  assert.deepEqual(await Geo.resolve(request, await settings(), null), { country: null, source: 'none' });
  // Only a real true trusts it (a switch that changes where visitors' questions may go)
  for (const loose of ['true', 1, 'yes']) {
    const s = await settings({ geo: { trust_cloudflare: loose } });
    assert.equal((await Geo.resolve(request, s, null)).source, 'none', show(loose));
  }
});

test('geo resolve: cloudflare used when trusted', async () => {
  const s = await settings(TRUSTED);
  assert.deepEqual(await Geo.resolve(geoRequest({ 'cf-ipcountry': 'ae' }), s, null), { country: 'AE', source: 'cloudflare' });
  assert.deepEqual(await Geo.resolve(geoRequest({ 'cf-ipcountry': 'XX' }), s, null), { country: null, source: 'cloudflare' });
  assert.deepEqual(await Geo.resolve(geoRequest(), s, null), { country: null, source: 'cloudflare' });
  // Through Yuzu ($yuzu->country(), $yuzu->geoSource(): N5) reproduced with Geo directly
  assert.deepEqual(await Geo.resolve(geoRequest({ 'cf-ipcountry': 'AE' }), s, null), { country: 'AE', source: 'cloudflare' });
  assert.equal(Geo.source(s, null), 'cloudflare');
  assert.equal(Geo.source(await settings(), null), 'none');
});

test('geo: Yuzu::country() uses the core country option', async () => {
  // Reproduced with Geo.resolve() and the option (the composition root is N5)
  const s = await settings(TRUSTED);
  /** @param {YuzuRequest} r */
  const option = (r) => r.header('x-test-country');
  assert.deepEqual(await Geo.resolve(geoRequest({ 'x-test-country': 'qa', 'cf-ipcountry': 'DE' }), s, option), { country: 'QA', source: 'host' });
  assert.deepEqual(await Geo.resolve(geoRequest({ 'cf-ipcountry': 'AE' }), s, option), { country: null, source: 'host' }, 'host null: Cloudflare not read');
  assert.deepEqual(await Geo.resolve(geoRequest({ 'x-test-country': 'qa' }, 'kw'), s, option), { country: 'KW', source: 'host' }, 'Request::$country first');
  assert.equal(Geo.source(s, option), 'host');
  // PHP's last assertion (a function name string is not accepted as the option) is the
  // composition root's option check: N5.
});

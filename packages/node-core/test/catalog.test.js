// @ts-check
// Port of CatalogTest (packages/php-core/tests/CatalogTest.php): the v0.1 catalog, free guard
// and build().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_DIR, RESOURCES_DIR, loadFixture } from './support.js';
import { catalog, FakeTransport } from './n4-support.js';

const fixtures = loadFixture('core.json');

const userX = [{ role: 'user', content: 'x' }];

test('spec copies in resources/ match spec/', () => {
  for (const f of ['providers.json', 'prompts/system.txt']) {
    assert.equal(
      readFileSync(join(RESOURCES_DIR, f), 'utf8'),
      readFileSync(join(REPO_DIR, 'spec', f), 'utf8'),
      `${f} is out of date, run php tools/sync-spec.php`,
    );
  }
});

test('free guard follows the spec fixtures', () => {
  const c = catalog();
  for (const kase of fixtures.free_guard) {
    const extra = kase.extra ?? c.model(kase.provider, kase.model)?.extra ?? null;
    assert.equal(c.allowed(kase.provider, kase.model, kase.allow_paid, extra), kase.allowed, kase.name);
  }
});

test('every model in the default chain is free', () => {
  const c = catalog();
  for (const e of c.defaultChain()) {
    assert.equal(c.isFree(e.provider, e.model), true, `${e.provider}:${e.model} must be free`);
  }
});

test('build skips providers without keys, quietly', async () => {
  const c = catalog();
  /** @type {string[]} */
  const skipped = [];
  const list = await c.build(c.defaultChain(), {}, new FakeTransport(), false, skipped);
  assert.deepEqual(list, []);
  assert.deepEqual(skipped, []);
});

test('build uses groq twice with one key, in chain order', async () => {
  const c = catalog();
  const list = await c.build(c.defaultChain(), { groq: { key: 'gsk_test' } }, new FakeTransport(), false);
  assert.deepEqual(list.map((p) => p.slot()), ['groq:openai/gpt-oss-20b', 'groq:openai/gpt-oss-120b']);
});

test('cloudflare needs a valid 32-hex account id', async () => {
  const c = catalog();
  const chain = [{ provider: 'cloudflare', model: '@cf/openai/gpt-oss-120b' }];
  /** @type {string[]} */
  const skipped = [];
  assert.deepEqual(await c.build(chain, { cloudflare: { key: 'k', account: '../../evil' } }, new FakeTransport(), false, skipped), []);
  assert.ok(skipped[0].includes('account ID'), skipped[0]);

  const t = new FakeTransport();
  t.push(200, FakeTransport.ok('hi'));
  const list = await c.build(chain, { cloudflare: { key: 'k', account: 'a1'.repeat(16) } }, t, false);
  assert.equal(list.length, 1);
  await list[0].generate(userX);
  assert.equal(t.requests[0].url, 'https://api.cloudflare.com/client/v4/accounts/' + 'a1'.repeat(16) + '/ai/v1/chat/completions');
});

test('gemini (region-restricted free tier) is never used without geo routing', async () => {
  const c = catalog();
  /** @type {string[]} */
  const skipped = [];
  const list = await c.build([{ provider: 'gemini', model: 'gemini-3.5-flash-lite' }], { gemini: { key: 'k' } }, new FakeTransport(), false, skipped);
  assert.deepEqual(list, []);
  assert.ok(skipped[0].includes('region-restricted'), skipped[0]);
});

test('a disabled chain entry and duplicates are skipped', async () => {
  const c = catalog();
  const chain = [
    { provider: 'groq', model: 'openai/gpt-oss-20b', enabled: false },
    { provider: 'groq', model: 'openai/gpt-oss-120b' },
    { provider: 'groq', model: 'openai/gpt-oss-120b' },
  ];
  const list = await c.build(chain, { groq: { key: 'k' } }, new FakeTransport(), false);
  assert.deepEqual(list.map((p) => p.slot()), ['groq:openai/gpt-oss-120b']);
});

test('a paid model in the chain is refused while paid AI is off', async () => {
  const c = catalog();
  /** @type {string[]} */
  const skipped = [];
  const list = await c.build([{ provider: 'groq', model: 'some-paid-model' }], { groq: { key: 'k' } }, new FakeTransport(), false, skipped);
  assert.deepEqual(list, []);
  assert.ok(skipped[0].includes('not known to be free'), skipped[0]);
});

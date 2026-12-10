// @ts-check
// Port of ModelListerTest (packages/php-core/tests/ModelListerTest.php, spec/v0.2.md 1.6).
//
// PHP's P2HeaderTransport (records GET headers) and PinnedFakeTransport (records send() options)
// are both covered by FakeTransport.calls: every raw OutRequest, with its headers, pin and checkIp.
// PHP's p2_quiet() (error_log sent nowhere) becomes a captured log array.
// Free-only guard: the lister only ever GETs; every test checks that no POST was made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModelLister } from '../src/providers/model-lister.js';
import { EndpointGuard } from '../src/providers/endpoint-guard.js';
import { FakeTransport, catalog, clock, freshStore } from './n4-support.js';

/**
 * @param {import('node:test').TestContext} t
 * @param {FakeTransport|null} [transport]
 * @param {EndpointGuard|null} [guard]
 */
async function p2Lister(t, transport = null, guard = null) {
  const ft = transport ?? new FakeTransport();
  const env = await freshStore(clock());
  t.after(env.cleanup);
  t.after(() => {
    assert.deepEqual(ft.calls.filter((c) => c.method !== 'GET').map((c) => c.method), [], 'the lister never POSTs (no paid completion)');
  });
  /** @type {{ level: string, message: string }[]} */
  const logs = [];
  const g = guard ?? new EndpointGuard(false, false, () => ['93.184.216.34']);
  const lister = new ModelLister(catalog(), ft, env.store, g, {
    now: env.clock.now,
    log: (level, message) => logs.push({ level, message }),
  });
  return { l: lister, t: ft, store: env.store, logs };
}

/** GET request headers, in order (PHP P2HeaderTransport::$headers). @param {FakeTransport} t */
function getHeaders(t) {
  return t.calls.filter((c) => c.method === 'GET').map((c) => c.headers);
}

/** @param {{ items: { id: string }[] }} list */
function p2Ids(list) {
  return list.items.map((i) => i.id);
}

test('models: openai format, auth header, catalog models first', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  t.page('https://api.openai.com/v1/models', JSON.stringify({ data: [
    { id: 'o9-pro' }, { id: 'gpt-4o-mini' }, { id: 'gpt-5-nano' }, { id: 'a-model' },
  ] }), 200, { 'content-type': 'application/json' });
  const r = await l.list('openai', { key: 'sk-test' });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'provider');
  assert.deepEqual(p2Ids(r), ['gpt-5-nano', 'gpt-4o-mini', 'a-model', 'o9-pro']);
  assert.equal(r.items[0].label, 'GPT-5 nano');
  assert.deepEqual(r.items[0].price, { input: 0.05, output: 0.4 });
  assert.equal(r.items[2].price, null);
  assert.equal(getHeaders(t)[0].Authorization, 'Bearer sk-test');
  assert.equal(typeof r.fetched_at, 'string');
});

test('models: gemini strips models/ prefix', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  t.page('https://generativelanguage.googleapis.com/v1beta/openai/models', JSON.stringify({ object: 'list', data: [
    { id: 'models/gemini-3.1-flash-lite' }, { id: 'models/gemini-9-pro' },
  ] }));
  assert.deepEqual(p2Ids(await l.list('gemini', { key: 'AIzaX' })), ['gemini-3.1-flash-lite', 'gemini-9-pro']);
});

test('models: anthropic format with x-api-key', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  t.page('https://api.anthropic.com/v1/models?limit=1000', JSON.stringify({ data: [
    { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', type: 'model' },
    { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5 (live)' },
  ] }));
  const r = await l.list('anthropic', { key: 'sk-ant-k' });
  assert.deepEqual(p2Ids(r), ['claude-haiku-5-5', 'claude-opus-5-5']);
  assert.equal(r.items[1].label, 'Claude Opus 5.5');
  const h = getHeaders(t)[0];
  assert.equal(h['x-api-key'], 'sk-ant-k');
  assert.equal(h['anthropic-version'], '2023-06-01');
  assert.equal(Object.hasOwn(h, 'Authorization'), false);
});

test('models: openrouter prices per token × 1e6, bad live price ignored', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  t.page('https://openrouter.ai/api/v1/models', JSON.stringify({ data: [
    { id: 'openai/gpt-5-nano', name: 'OpenAI: GPT-5 Nano', pricing: { prompt: '0.00000005', completion: '0.0000004' } },
    { id: 'acme/expensive', name: 'Acme', pricing: { prompt: '0.5', completion: '0.5' } },
    { id: 'acme/weird', name: 'Weird', pricing: { prompt: 'NaN', completion: '0.000001' } },
    { id: 'acme/negative', pricing: { prompt: '-1', completion: '0' } },
  ] }));
  const r = await l.list('openrouter', { key: 'sk-or-k' });
  const byId = Object.fromEntries(r.items.map((i) => [i.id, i]));
  assert.deepEqual(byId['openai/gpt-5-nano'].price, { input: 0.05, output: 0.4 });
  assert.equal(byId['openai/gpt-5-nano'].price_source, 'provider');
  assert.equal(byId['acme/expensive'].price, null, '500,000 USD per 1M is out of range');
  assert.equal(byId['acme/weird'].price, null);
  assert.equal(byId['acme/negative'].price, null);
  // Live prices feed Catalog.entries()
  assert.deepEqual({ ...await l.livePrices('openrouter') }, { 'openrouter:openai/gpt-5-nano': { input: 0.05, output: 0.4 } });
});

test('models: cloudflare, cohere and huggingface formats', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  const acct = 'ab'.repeat(16);
  t.page(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/models/search?task=Text%20Generation&per_page=100`,
    JSON.stringify({ success: true, result: [{ name: '@cf/openai/gpt-oss-120b' }, { name: '@cf/meta/llama-9' }] }));
  assert.deepEqual(p2Ids(await l.list('cloudflare', { key: 'k', account: acct })), ['@cf/openai/gpt-oss-120b', '@cf/meta/llama-9']);

  t.page('https://api.cohere.com/v1/models?endpoint=chat&page_size=1000', JSON.stringify({ models: [
    { name: 'command-a-03-2025' }, { name: 'command-r7b-12-2024' }, { name: 'embed-v4.0' },
  ] }));
  assert.deepEqual(p2Ids(await l.list('cohere', { key: 'k' })), ['command-r7b-12-2024', 'command-a-03-2025']);

  t.page('https://router.huggingface.co/v1/models', JSON.stringify({ object: 'list', data: [
    { id: 'openai/gpt-oss-20b', providers: [
      { provider: 'a', status: 'live', pricing: { input: 0.03, output: 0.14 } },
      { provider: 'b', status: 'live', pricing: { input: 0.17, output: 0.36 } },
      { provider: 'c', status: 'staging', pricing: { input: 9, output: 9 } },
    ] },
  ] }));
  const r = await l.list('huggingface', { key: 'hf_k' });
  assert.deepEqual(r.items[0].price, { input: 0.17, output: 0.36 }, 'highest live provider price');
});

test('models: together answers a bare list', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  t.page('https://api.together.xyz/v1/models', JSON.stringify([{ id: 'openai/gpt-oss-120b', type: 'chat' }, { id: 'acme/x' }]));
  assert.deepEqual(p2Ids(await l.list('together', { key: 'k' })), ['openai/gpt-oss-120b', 'acme/x']);
});

test('models: filters embeddings and audio; invalid ids dropped; at most 300', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  /** @type {unknown[]} */
  const data = [{ id: 'text-embedding-3-small' }, { id: 'whisper-1' }, { id: 'gpt-4o-mini-tts' }, { id: 'gpt-image-1' },
    { id: 'omni-moderation-latest' }, { id: 'gpt-realtime' }, { id: 'llama-guard-4' }, { id: 'ok-model' },
    { id: 'bad id' }, { id: 'a'.repeat(121) }, { id: 'x<script>' }, { id: 42 }, 'junk'];
  for (let i = 0; i < 400; i++) {
    data.push({ id: 'm-' + String(i).padStart(3, '0') });
  }
  t.page('https://api.openai.com/v1/models', JSON.stringify({ data }));
  const ids = p2Ids(await l.list('openai', { key: 'k' }));
  assert.equal(ids.length, 300);
  assert.equal(ids[0], 'm-000');
  for (const bad of ['text-embedding-3-small', 'whisper-1', 'gpt-4o-mini-tts', 'gpt-image-1', 'omni-moderation-latest', 'gpt-realtime', 'llama-guard-4', 'bad id', 'x<script>']) {
    assert.ok(!ids.includes(bad), bad);
  }
});

test('models: cache hit then refresh; the cache never holds keys', async (ctx) => {
  const { l, t, store } = await p2Lister(ctx);
  t.page('https://api.openai.com/v1/models', JSON.stringify({ data: [{ id: 'one' }] }));
  assert.deepEqual(p2Ids(await l.list('openai', { key: 'sk-cachetest-0123456789' })), ['one']);
  t.page('https://api.openai.com/v1/models', JSON.stringify({ data: [{ id: 'two' }] }));
  assert.deepEqual(p2Ids(await l.list('openai', { key: 'sk-cachetest-0123456789' })), ['one'], 'cached');
  assert.equal(t.fetched.length, 1);
  assert.deepEqual(p2Ids(await l.list('openai', { key: 'sk-cachetest-0123456789' }, true)), ['two'], 'refresh');
  assert.equal(t.fetched.length, 2);
  assert.ok(!String(await store.state('models:openai')).includes('sk-cachetest'));
});

test('models: failure falls back to catalog with status; nothing from the body is returned', async (ctx) => {
  let { l, t, logs } = await p2Lister(ctx);
  t.page('https://api.openai.com/v1/models', JSON.stringify({ error: { message: 'Incorrect API key provided: sk-wrongkey-012345' } }), 401);
  let r = await l.list('openai', { key: 'sk-wrongkey-012345' });
  assert.equal(r.ok, false);
  assert.equal(r.source, 'catalog');
  assert.equal(r.status, 'auth');
  assert.deepEqual(p2Ids(r), ['gpt-5-nano', 'gpt-4o-mini', 'gpt-5-mini', 'gpt-4.1-mini']);
  assert.ok(!JSON.stringify(r).includes('sk-wrongkey'));
  // Node: the failure is logged (PHP error_log, silenced by p2_quiet), with the key scrubbed
  assert.equal(logs.length, 1);
  assert.ok(logs[0].message.startsWith('model list for openai failed (auth)'), logs[0].message);
  assert.ok(!logs[0].message.includes('sk-wrongkey'), logs[0].message);

  ({ l, t } = await p2Lister(ctx));
  t.page('https://api.openai.com/v1/models', 'not json');
  assert.equal((await l.list('openai', { key: 'k' })).status, 'malformed');

  ({ l } = await p2Lister(ctx));
  assert.equal((await l.list('openai', {})).status, 'no_key');
  assert.equal((await l.list('acme', { key: 'k' })).status, 'unknown_provider');
});

test('models: perplexity list missing falls back to the built-in list', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  // No page queued: the fake answers 404, as a provider without a models endpoint would
  const r = await l.list('perplexity', { key: 'pplx-k' }, true);
  assert.equal(r.ok, false);
  assert.equal(r.source, 'catalog');
  assert.equal(r.status, 'not_found');
  assert.deepEqual(p2Ids(r), ['openai/gpt-6-luna']);
  assert.deepEqual(r.items[0].price, { input: 0.1, output: 0.5 });
  assert.equal(t.fetched[0], 'https://api.perplexity.ai/orchestrator/v1/models');
});

test('models: providers without a list (qwen) and azure key check', async (ctx) => {
  const { l, t } = await p2Lister(ctx);
  let r = await l.list('qwen', { key: 'sk-q' });
  assert.equal(r.status, 'no_list');
  assert.equal(r.source, 'catalog');
  assert.deepEqual(t.fetched, [], 'no request');

  t.page('https://acme.openai.azure.com/openai/v1/models', JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }));
  r = await l.list('azure', { endpoint: 'https://acme.openai.azure.com', key: 'az' }, true);
  assert.equal(r.ok, true, 'key works');
  assert.equal(r.source, 'catalog');
  assert.deepEqual(r.items, []);
  assert.equal(getHeaders(t)[0]['api-key'], 'az');
  assert.equal((await l.list('azure', { endpoint: 'https://evil.example.com', key: 'az' })).status, 'endpoint');
});

test('models: custom list is pinned', async (ctx) => {
  const { l, t } = await p2Lister(ctx, null, new EndpointGuard(false, false, () => ['93.184.216.34']));
  t.page('https://llm.example.com/v1/models', JSON.stringify({ data: [{ id: 'llama3' }] }));
  const r = await l.list('custom', { base_url: 'https://llm.example.com/v1' });
  assert.deepEqual(p2Ids(r), ['llama3']);
  assert.equal(t.calls[0].method, 'GET');
  assert.deepEqual(t.calls[0].pin, ['llm.example.com:443:93.184.216.34']);
  assert.equal(typeof t.calls[0].checkIp, 'function');
  assert.equal(Object.hasOwn(t.calls[0].headers, 'Authorization'), false, 'no key');

  // Unpinnable transport or a blocked address: never called.
  // Node: "can this request be pinned" is the guard's capability (spec/v0.3.md 5.4), not the
  // transport's, so PHP's plain-transport case is a guard that can't pin on a runtime with
  // private egress.
  const unpinnable = await p2Lister(ctx, null, new EndpointGuard(false, false, () => ['93.184.216.34'], { pinning: false, privateEgress: true }));
  assert.equal((await unpinnable.l.list('custom', { base_url: 'https://llm.example.com/v1' })).status, 'endpoint');
  assert.deepEqual(unpinnable.t.fetched, []);
  const blocked = await p2Lister(ctx, null, new EndpointGuard(false, false, () => ['10.0.0.1']));
  assert.equal((await blocked.l.list('custom', { base_url: 'https://llm.example.com/v1' })).status, 'endpoint');
  assert.deepEqual(blocked.t.fetched, []);
});

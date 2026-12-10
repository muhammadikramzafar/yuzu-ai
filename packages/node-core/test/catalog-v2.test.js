// @ts-check
// Port of CatalogV2Test (packages/php-core/tests/CatalogV2Test.php): classify(), price(),
// entries() and the v2 providers.json rules (spec/v0.2.md 1.4).
//
// PHP's PinnedFakeTransport (a PinnableTransport) is not needed: a FakeTransport always carries
// the guard's pin options (requests[i].pin). Where PHP shows the refusal with a transport that
// can't pin, the port uses a guard on a runtime without pinning but with private egress
// (guard.pinnable() false), which is refused the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Catalog } from '../src/providers/catalog.js';
import { AnthropicMessages } from '../src/providers/anthropic-messages.js';
import { EndpointGuard } from '../src/providers/endpoint-guard.js';
import { ModelLister } from '../src/providers/model-lister.js';
import { OpenAiCompatible } from '../src/providers/openai-compatible.js';
import { Scrub } from '../src/support/scrub.js';
import { REPO_DIR, loadFixture } from './support.js';
import { catalog, FakeTransport, PROVIDERS_JSON } from './n4-support.js';

/** @typedef {import('../src/ai/chain-entry.js').ChainEntry} ChainEntry */

const fixtures = loadFixture('core.json');

const userX = [{ role: 'user', content: 'x' }];

/** @param {ChainEntry[]} entries @returns {string[]} */
function p2Slots(entries) {
  return entries.map((e) => e.slot());
}

test('v2: v1 free entries still free (free_guard fixtures)', () => {
  const c = catalog();
  for (const kase of fixtures.free_guard) {
    const extra = kase.extra ?? c.model(kase.provider, kase.model)?.extra ?? null;
    assert.equal(c.allowed(kase.provider, kase.model, kase.allow_paid, extra), kase.allowed, kase.name);
    if (!kase.allow_paid && !kase.allowed) {
      assert.notEqual(c.classify(kase.provider, kase.model, {}, false, extra), 'free', 'never free: ' + kase.name);
    }
  }
});

test('v2: classify follows the spec fixtures', () => {
  const c = catalog();
  for (const kase of fixtures.classify) {
    assert.equal(c.classify(kase.provider, kase.model, kase.plans ?? {}, kase.custom_self_hosted), kase.billing, kase.name);
  }
});

test('v2: classify: groq free plan → free, unknown → refused, paid plan → paid', () => {
  const c = catalog();
  assert.equal(c.classify('groq', 'openai/gpt-oss-20b', {}), 'free');
  assert.equal(c.classify('groq', 'llama-9-400b', { groq: 'free' }), 'refused');
  assert.equal(c.classify('groq', 'openai/gpt-oss-20b', { groq: 'paid' }), 'paid');
});

test('v2: classify: openrouter :free with zero max_price → free; openai/gpt-5 → paid', () => {
  const c = catalog();
  assert.equal(c.classify('openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free', {}), 'free');
  assert.equal(c.classify('openrouter', 'openai/gpt-5', {}), 'paid');
  // A :free id with a price cap that isn't zero is not provably free: paid
  assert.equal(c.classify('openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free', {}, false,
    { provider: { allow_fallbacks: false, max_price: { prompt: 1, completion: 1 } } }), 'paid');
});

test('v2: classify: custom → paid; custom self_hosted → free; unknown provider → refused', () => {
  const c = catalog();
  assert.equal(c.classify('custom', 'llama3', {}), 'paid');
  assert.equal(c.classify('custom', 'llama3', {}, true), 'free');
  assert.equal(c.classify('nope', 'x', {}, true), 'refused');
});

test('v2: classify: cerebras and sambanova under both plans', () => {
  const c = catalog();
  // Cerebras has only a trial credit, no lasting free tier: paid whatever the plan setting says
  assert.equal(c.classify('cerebras', 'gpt-oss-120b', { cerebras: 'free' }), 'paid');
  assert.equal(c.classify('cerebras', 'gpt-oss-120b', { cerebras: 'paid' }), 'paid');
  assert.equal(c.classify('cerebras', 'unknown-model', {}), 'paid');
  assert.equal(c.isFree('cerebras', 'gpt-oss-120b'), false);
  // SambaNova: free tier models free on the free plan; everything paid on the paid plan
  assert.equal(c.classify('sambanova', 'gpt-oss-120b', {}), 'free');
  assert.equal(c.classify('sambanova', 'gemma-4-31B-it', { sambanova: 'free' }), 'free');
  assert.equal(c.classify('sambanova', 'MiniMax-M3.1-Flash', { sambanova: 'free' }), 'refused');
  assert.equal(c.classify('sambanova', 'unknown-model', {}), 'refused');
  assert.equal(c.classify('sambanova', 'gpt-oss-120b', { sambanova: 'paid' }), 'paid');
  assert.equal(c.classify('sambanova', 'unknown-model', { sambanova: 'paid' }), 'paid');
});

test('v2: an unknown model on together counts as paid and needs a price', async () => {
  const c = catalog();
  assert.equal(c.classify('together', 'acme/brand-new-model', {}), 'paid');
  assert.equal(c.isFree('together', 'acme/brand-new-model'), false);
  /** @type {string[]} */
  const skipped = [];
  const chain = [{ provider: 'together', model: 'acme/brand-new-model' }];
  assert.deepEqual(await c.entries(chain, { together: { key: 'k' } }, new FakeTransport(), {}, skipped), []);
  assert.deepEqual(skipped, ['together:acme/brand-new-model: no price set']);
  const list = await c.entries(chain, { together: { key: 'k' } }, new FakeTransport(),
    { prices: { 'together:acme/brand-new-model': { input: 1, output: 2 } } });
  assert.equal(list[0].billing, 'paid');
  assert.equal(list[0].price?.source, 'owner');
});

test('v2: price follows the spec fixtures (owner beats live beats catalog; owner 0 accepted)', () => {
  const c = catalog();
  for (const kase of fixtures.price) {
    const p = c.price(kase.provider, kase.model, kase.owner ?? {}, kase.live);
    if (kase.expected === null) {
      assert.equal(p, null, kase.name);
      continue;
    }
    assert.ok(p !== null, kase.name);
    assert.equal(p.input, Number(kase.expected.input), kase.name);
    assert.equal(p.output, Number(kase.expected.output), kase.name);
    assert.equal(p.source, kase.expected.source, kase.name);
  }
  assert.equal(c.price('openai', 'gpt-5-nano', {})?.checked, '2026-12-08');
});

test('v2: price {0,0} from the catalog on a paid model → no price set', async () => {
  const data = structuredClone(PROVIDERS_JSON);
  data.providers.openai.models.push({ id: 'zero-model', free: false, price: { input: 0, output: 0 } });
  const c = new Catalog(data);
  assert.equal(c.price('openai', 'zero-model', {}), null);
  /** @type {string[]} */
  const skipped = [];
  assert.deepEqual(await c.entries([{ provider: 'openai', model: 'zero-model' }], { openai: { key: 'sk-x' } }, new FakeTransport(), {}, skipped), []);
  assert.ok(skipped[0].includes('no price set'), skipped[0]);
  // The owner may enter 0 on purpose (credits, flat rate)
  const list = await c.entries([{ provider: 'openai', model: 'zero-model' }], { openai: { key: 'sk-x' } }, new FakeTransport(),
    { prices: { 'openai:zero-model': { input: 0, output: 0 } } });
  assert.equal(list[0].price?.micros(1000, 1000), 0);
});

test('v2: entries: paid without price skipped with "no price set"', async () => {
  const c = catalog();
  /** @type {string[]} */
  const skipped = [];
  const list = await c.entries([{ provider: 'azure', model: 'my-deploy' }], { azure: { endpoint: 'https://acme.openai.azure.com', key: 'k' } }, new FakeTransport(), {}, skipped);
  assert.deepEqual(list, []);
  assert.deepEqual(skipped, ['azure:my-deploy: no price set']);
});

test('v2: entries: free and paid in chain order, free entries carry no price', async () => {
  const c = catalog();
  const chain = [
    { provider: 'anthropic', model: 'claude-haiku-5-5' },
    { provider: 'groq', model: 'openai/gpt-oss-20b' },
    { provider: 'openai', model: 'gpt-5-nano' },
    { provider: 'mistral', model: 'mistral-small-latest' }, // no key: silent
  ];
  /** @type {string[]} */
  const skipped = [];
  const list = await c.entries(chain, { groq: { key: 'gsk_k' }, openai: { key: 'sk-k' }, anthropic: { key: 'sk-ant-k' } }, new FakeTransport(), {}, skipped);
  assert.deepEqual(p2Slots(list), ['anthropic:claude-haiku-5-5', 'groq:openai/gpt-oss-20b', 'openai:gpt-5-nano']);
  assert.deepEqual(skipped, []);
  assert.deepEqual(list.map((e) => e.billing), ['paid', 'free', 'paid']);
  assert.ok(list[0].provider instanceof AnthropicMessages);
  assert.equal(list[1].price, null);
  assert.equal(list[2].price?.source, 'catalog');
  assert.equal(list[0].label, 'Anthropic Claude · Claude Haiku 5.5');
});

test('v2: entries: gemini free plan built with restrictedRegions; paid plan built without', async () => {
  const c = catalog();
  const chain = [{ provider: 'gemini', model: 'gemini-3.5-flash-lite' }];
  const free = await c.entries(chain, { gemini: { key: 'k' } }, new FakeTransport(), {});
  assert.equal(free[0].billing, 'free');
  for (const code of ['DE', 'GB', 'CH', 'NO', 'EU', 'UK', 'GI']) {
    assert.ok(free[0].restrictedRegions.includes(code), code + ' restricted');
  }
  assert.equal(free[0].restrictedRegions.includes('AE'), false);
  const paid = await c.entries(chain, { gemini: { key: 'k' } }, new FakeTransport(), { plans: { gemini: 'paid' } });
  assert.equal(paid[0].billing, 'paid');
  assert.deepEqual(paid[0].restrictedRegions, []);
  assert.equal(paid[0].price?.input, 0.30);
});

test('v2: entries: azure endpoint not matching pattern → endpoint not allowed', async () => {
  const c = catalog();
  const chain = [{ provider: 'azure', model: 'my-deploy' }];
  const opts = { prices: { 'azure:my-deploy': { input: 0.05, output: 0.4 } } };
  for (const bad of ['https://evil.example.com', 'http://acme.openai.azure.com', 'https://acme.openai.azure.com.evil.com', 'https://a.openai.azure.com/x']) {
    /** @type {string[]} */
    const skipped = [];
    assert.deepEqual(await c.entries(chain, { azure: { endpoint: bad, key: 'k' } }, new FakeTransport(), opts, skipped), []);
    assert.deepEqual(skipped, ['azure:my-deploy: endpoint not allowed'], bad);
  }
  const t = new FakeTransport();
  t.push(200, FakeTransport.ok('hi'));
  const list = await c.entries(chain, { azure: { endpoint: 'https://acme.openai.azure.com/', key: 'az-key' } }, t, opts);
  await list[0].provider.generate(userX);
  assert.equal(t.requests[0].url, 'https://acme.openai.azure.com/openai/v1/chat/completions');
  assert.equal(t.requests[0].headers['api-key'], 'az-key');
  assert.equal(Object.hasOwn(t.requests[0].headers, 'Authorization'), false);
  assert.equal(t.requests[0].body.model, 'my-deploy');
});

test('v2: entries: openrouter paid gets max_price from price', async () => {
  const c = catalog();
  const t = new FakeTransport();
  t.push(200, FakeTransport.ok('hi'));
  const list = await c.entries([{ provider: 'openrouter', model: 'openai/gpt-5-nano' }], { openrouter: { key: 'sk-or-k' } }, t,
    { livePrices: { 'openrouter:openai/gpt-5-nano': { input: 0.06, output: 0.45 } } });
  assert.equal(list[0].billing, 'paid');
  assert.equal(list[0].price?.source, 'provider');
  await list[0].provider.generate(userX);
  assert.deepEqual(t.requests[0].body.provider.max_price, { prompt: 0.06, completion: 0.45 });
  assert.equal(Object.hasOwn(t.requests[0].body, 'temperature'), false, 'omit_params temperature');
});

test('v2: entries: custom endpoint needs the guard and a pinnable transport', async () => {
  const c = catalog();
  const chain = [{ provider: 'custom', model: 'llama3' }];
  const creds = { custom: { base_url: 'https://llm.example.com/v1' } };
  const guard = new EndpointGuard(false, false, () => ['93.184.216.34']);
  const opts = { endpointGuard: guard, customSelfHosted: true, customLabel: 'Our server' };

  // PHP: a plain FakeTransport (not pinnable). Node: a runtime that can't pin but has private egress.
  /** @type {string[]} */
  let skipped = [];
  const unpinned = new EndpointGuard(false, false, () => ['93.184.216.34'], { pinning: false, privateEgress: true });
  assert.deepEqual(await c.entries(chain, creds, new FakeTransport(), { ...opts, endpointGuard: unpinned }, skipped), []);
  assert.deepEqual(skipped, ['custom:llama3: endpoint not allowed'], 'never unpinned');

  skipped = [];
  assert.deepEqual(await c.entries(chain, creds, new FakeTransport(), { customSelfHosted: true }, skipped), []);
  assert.deepEqual(skipped, ['custom:llama3: endpoint not allowed'], 'no guard');

  skipped = [];
  const priv = { ...opts, endpointGuard: new EndpointGuard(false, false, () => ['10.0.0.5']) };
  assert.deepEqual(await c.entries(chain, creds, new FakeTransport(), priv, skipped), []);
  assert.deepEqual(skipped, ['custom:llama3: endpoint not allowed'], 'private address');

  const t = new FakeTransport();
  t.push(200, FakeTransport.ok('hi'));
  const list = await c.entries(chain, creds, t, opts);
  assert.equal(list[0].billing, 'free');
  assert.equal(list[0].label, 'Our server · llama3');
  const r = await list[0].provider.generate(userX);
  assert.equal(r.status, 'ok');
  assert.equal(t.requests[0].url, 'https://llm.example.com/v1/chat/completions');
  assert.deepEqual(t.requests[0].pin, ['llm.example.com:443:93.184.216.34']);
  assert.equal(Object.hasOwn(t.requests[0].headers, 'Authorization'), false, 'no key, no auth header');

  // Not self-hosted: paid, so it needs a price
  skipped = [];
  assert.deepEqual(await c.entries(chain, creds, new FakeTransport(), { ...opts, customSelfHosted: false }, skipped), []);
  assert.deepEqual(skipped, ['custom:llama3: no price set']);
});

test('v2: entries: refused models, unknown providers and bad ids are skipped with a reason', async () => {
  const c = catalog();
  /** @type {string[]} */
  const skipped = [];
  const list = await c.entries([
    { provider: 'groq', model: 'llama-9-400b' },
    { provider: 'acme', model: 'x' },
    { provider: 'openai', model: 'bad id with spaces' },
  ], { groq: { key: 'k' }, openai: { key: 'k' } }, new FakeTransport(), {}, skipped);
  assert.deepEqual(list, []);
  assert.deepEqual(skipped, ['groq:llama-9-400b: not known to be free (free plan)', 'acme:x: unknown provider', 'openai:bad id with spaces: invalid model id']);
});

test('v2: build() keeps v0.1 behaviour: paid only when allowed, no region-restricted entries', async () => {
  const c = catalog();
  const chain = [{ provider: 'openai', model: 'gpt-5-nano' }, { provider: 'groq', model: 'openai/gpt-oss-20b' }, { provider: 'gemini', model: 'gemini-3.5-flash-lite' }];
  const creds = { openai: { key: 'k' }, groq: { key: 'k' }, gemini: { key: 'k' } };
  /** @type {string[]} */
  const skipped = [];
  const list = await c.build(chain, creds, new FakeTransport(), false, skipped);
  assert.deepEqual(list.map((p) => p.slot()), ['groq:openai/gpt-oss-20b']);
  assert.ok(skipped[0].includes('not known to be free'), skipped[0]);
  assert.ok(skipped[1].includes('region-restricted'), skipped[1]);
});

test('v2: providers.json v2 validates: every paid model has a price or the provider has no models', () => {
  const data = JSON.parse(readFileSync(join(REPO_DIR, 'spec', 'providers.json'), 'utf8'));
  assert.equal(data.version, 2);
  assert.equal(data.prices_checked, '2026-12-08');
  assert.ok(String(data.prices_note).includes('estimates'));
  const c = new Catalog(data);
  for (const [name, p] of Object.entries(data.providers)) {
    const billing = c.billing(name);
    assert.ok(Catalog.BILLING.includes(p.billing ?? null), `${name} billing`);
    assert.ok(Catalog.TYPES.includes(p.type ?? 'openai'), `${name} type`);
    assert.ok(ModelLister.FORMATS.includes(p.models_format ?? 'openai'), `${name} models_format`);
    assert.ok(OpenAiCompatible.AUTH_MODES.includes(p.auth ?? 'bearer'), `${name} auth`);
    assert.ok(String(p.base_url).startsWith('https://') || String(p.base_url).startsWith('{'), `${name} base_url`);
    if (billing === 'paid') {
      assert.equal(Boolean(p.free ?? false), false, `${name}: a paid provider must not say free`);
      assert.ok(typeof p.data_note === 'string' && typeof p.billed_note === 'string', `${name} notes`);
    }
    for (const m of p.models ?? []) {
      assert.ok(Catalog.MODEL_ID.test(m.id), `${name}:${m.id} id`);
      const cls = c.classify(name, m.id, { [name]: 'paid' });
      if (cls === 'paid') {
        const price = c.price(name, m.id, {});
        assert.ok(price !== null && price.source === 'catalog', `${name}:${m.id} needs a catalog price`);
      }
      if (billing === 'paid' || (billing === 'mixed' && !m.free)) {
        assert.equal(m.free ?? null, false, `${name}:${m.id} must be free: false`);
      }
      for (const o of [m.omit_params ?? []].flat()) {
        assert.equal(o, 'temperature', `${name}:${m.id} omit_params`);
      }
    }
    for (const [plan, id] of Object.entries(p.recommended ?? {})) {
      assert.ok(c.model(name, String(id)) !== null, `${name} recommended ${plan} model is in the catalog`);
    }
    if (billing === 'plan') {
      assert.equal(c.classify(name, String(p.recommended.free), {}), 'free', `${name} recommended free model is free`);
    }
  }
  // The default chain only holds free entries, on every plan setting that is the default
  for (const e of c.defaultChain()) {
    assert.equal(c.classify(e.provider, e.model, {}), 'free', `${e.provider}:${e.model}`);
  }
  // Step 0: ai.plans defaults name the plan providers; each one there must be billing plan
  for (const name of ['groq', 'cloudflare', 'gemini']) {
    assert.equal(c.billing(name), 'plan');
  }
});

test('v2: providerFields lists every credential field', () => {
  const f = catalog().providerFields();
  assert.deepEqual(f.groq, ['key']);
  assert.deepEqual(f.cloudflare, ['account', 'key']);
  assert.deepEqual(f.azure, ['endpoint', 'key']);
  assert.deepEqual(f.custom, ['base_url', 'key']);
  const c = catalog();
  assert.equal(c.isSetUp('custom', { base_url: 'https://x.example/v1/' }), true);
  assert.equal(c.isSetUp('azure', { key: 'k' }), false);
});

test('v2: scrub follows the spec fixtures', () => {
  for (const kase of fixtures.scrub) {
    assert.equal(Scrub.secrets(kase.text, kase.secrets), kase.expected, kase.name);
  }
  assert.equal([...Scrub.secrets('é'.repeat(400))].length, 255);
});

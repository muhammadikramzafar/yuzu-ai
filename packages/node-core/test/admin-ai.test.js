// @ts-check
// Port of packages/php-core/tests/AdminAiTest.php (same test names): AI mode, budget confirmation,
// chain, model picker, paid key tests, overview budget, usage cost and the policy text, through
// the admin API. PHP's `$c->yuzu->settings()` is `(await y.yuzu()).settings()` (a fresh scope reads
// the stored settings); gmdate() is the test runtime's clock (T0 = 2026-12-08 12:00 UTC).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createYuzu } from '../src/app.js';
import { Result } from '../src/providers/result.js';
import { CallContext } from '../src/ai/call-context.js';
import { TEST_SECRET, T0 } from './n5-support.js';
import { makeAdmin } from './n6-support.js';

const SITE_CONFIG = { site: { name: 'Test Site', url: 'https://example.ae' } };
const JSON_HEADERS = { 'content-type': 'application/json' };

/** @typedef {Awaited<ReturnType<typeof aiAdmin>>} Admin */

/**
 * PHP ai_admin(): a logged-in admin client. `options` as createYuzu options; `config` replaces
 * the default host config (as PHP's array_merge).
 * @param {{ after(fn: () => unknown): void }} t
 * @param {Record<string, any>} [options]
 */
async function aiAdmin(t, options = {}) {
  const y = await makeAdmin(options, { t });
  await y.login();
  return y;
}

/** @param {Admin} y */
const settings = async (y) => (await y.yuzu()).settings();

/**
 * PHP ai_paid_on(): free_first with a confirmed budget of $usd.
 * @param {Admin} y
 */
async function aiPaidOn(y, usd = 5) {
  await y.client.json('PUT', '/api/ai', { mode: 'free_first', budget: { monthly_usd: usd }, confirm: true });
}

/**
 * @param {number} ms
 * @param {string} [fmt]
 */
const gmdate = (ms, fmt = 'Y-m-d H:i:s') => {
  const d = new Date(ms).toISOString();
  return fmt === 'Y-m' ? d.slice(0, 7) : fmt === 'Y-m-d' ? d.slice(0, 10) : d.slice(0, 10) + ' ' + d.slice(11, 19);
};

/**
 * A second app on the same database (PHP `new Yuzu([... 'database' => $db ...])`).
 * @param {Admin} y
 * @param {Record<string, any>} [extra]
 */
function freshApp(y, extra = {}) {
  return createYuzu({ secret: TEST_SECRET, database: y.db, runtime: y.runtime, ...extra });
}

/** @param {any[]} list @param {string} key */
const byKey = (list, key) => Object.fromEntries(list.map((x) => [x[key], x]));

test('admin ai: GET ai defaults (free_only, budget 0, state off)', async (t) => {
  const c = await aiAdmin(t);
  const d = await c.client.json('GET', '/api/ai');
  assert.equal(d.mode, 'free_only');
  assert.deepEqual(d.modes, ['free_only', 'free_first', 'paid_first', 'paid_only']);
  assert.deepEqual(d.locked, []);
  assert.equal(d.paid_allowed, false);
  assert.equal(d.budget.monthly_usd, 0);
  assert.equal(d.budget.confirmed, false);
  assert.equal(d.status.state, 'off');
  assert.deepEqual(d.plans, { groq: 'free', cloudflare: 'free', gemini: 'free', sambanova: 'free' });
  assert.deepEqual(d.custom, { label: 'Custom endpoint', self_hosted: false });
  assert.deepEqual(d.geo, { trust_cloudflare: false, source: 'none' });
  assert.deepEqual(
    d.chain.map((/** @type {any} */ e) => e.provider + ':' + e.model),
    ['groq:openai/gpt-oss-20b', 'groq:openai/gpt-oss-120b', 'openrouter:nvidia/nemotron-3-ultra-550b-a55b:free', 'cloudflare:@cf/openai/gpt-oss-120b'],
  );
  assert.equal(d.chain[0].status, 'skipped');
  assert.equal(d.chain[0].skip_reason, 'no key');
  assert.equal(d.chain[0].set_up, false);
  assert.equal(d.aed_rate, 3.6725);
  assert.ok(d.advice.includes('spending limit'));
});

test('admin ai: geo.source is host when the country option is set (even with Cloudflare trusted)', async (t) => {
  let c = await aiAdmin(t, { country: () => null, config: { ...SITE_CONFIG, geo: { trust_cloudflare: true } } });
  assert.deepEqual((await c.client.json('GET', '/api/ai')).geo, { trust_cloudflare: true, source: 'host' });
  c = await aiAdmin(t, { config: { ...SITE_CONFIG, geo: { trust_cloudflare: true } } });
  assert.deepEqual((await c.client.json('GET', '/api/ai')).geo, { trust_cloudflare: true, source: 'cloudflare' });
});

test('admin ai: PUT ai paid mode without budget → invalid', async (t) => {
  const c = await aiAdmin(t);
  const d = await c.client.json('PUT', '/api/ai', { mode: 'free_first', confirm: true }, 422);
  assert.equal(d.error, 'invalid');
  assert.equal(d.fields['budget.monthly_usd'], 'Set a monthly budget above 0 to use paid AI.');
  assert.equal((await settings(c)).get('ai.mode'), 'free_only');
  const bad = await c.client.json('PUT', '/api/ai', { mode: 'cheap', budget: { monthly_usd: 5.555 }, nope: 1 }, 422);
  assert.ok(bad.fields.mode !== undefined && bad.fields['budget.monthly_usd'] !== undefined && bad.fields.nope !== undefined);
  assert.equal((await c.admin('PUT', '/api/ai', { body: { budget: { monthly_usd: 10001 } } })).status, 422);
  assert.equal((await c.admin('PUT', '/api/ai', { body: { budget: { notify_email: 'a@b.c, d@e.f' } } })).status, 422);
});

test('admin ai: PUT ai paid mode without confirm → confirm_required', async (t) => {
  const c = await aiAdmin(t);
  const d = await c.client.json('PUT', '/api/ai', { mode: 'paid_first', budget: { monthly_usd: 5 } }, 422);
  assert.equal(d.error, 'confirm_required');
  assert.ok(d.fields.confirm.includes('US$5.00'));
  const s = await settings(c);
  assert.equal(s.get('ai.mode'), 'free_only', 'nothing saved');
  assert.equal(s.get('ai.budget.monthly_usd'), 0);
});

test('admin ai: PUT ai with confirm stores confirmation and budget', async (t) => {
  const c = await aiAdmin(t);
  const d = await c.client.json('PUT', '/api/ai', { mode: 'free_first', budget: { monthly_usd: 5, notify_email: 'owner@example.ae' }, confirm: true });
  assert.equal(d.mode, 'free_first');
  assert.equal(d.paid_allowed, true);
  assert.equal(d.budget.confirmed, true);
  assert.equal(d.budget.confirmed_budget_usd, 5);
  assert.equal(d.budget.notify_email, 'owner@example.ae');
  assert.equal(d.status.state, 'ok');
  const y = await c.yuzu();
  assert.equal(y.settings().strictTrue('ai.paid_confirmed'), true);
  assert.match(String(await y.store().meta('ai_confirmed_at')), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  // Survives a new Yuzu on the same database
  const fresh = await freshApp(c).scope();
  assert.equal(await fresh.budget().paidAllowed(), true);
});

test("admin ai: raising budget needs confirm; lowering doesn't; reopen on raise", async (t) => {
  const c = await aiAdmin(t);
  await aiPaidOn(c, 5);
  const month = gmdate(T0, 'Y-m');
  const stamp = gmdate(T0);
  await c.db.run('INSERT INTO {ai_budget} (month, spent_micros, reserved_micros, stopped_at, updated_at) VALUES (?, ?, 0, ?, ?)', [month, 5_000_000, stamp, stamp]);
  assert.equal((await c.client.json('GET', '/api/ai')).status.state, 'stopped');

  assert.equal((await c.client.json('PUT', '/api/ai', { budget: { monthly_usd: 8 } }, 422)).error, 'confirm_required');
  const low = await c.client.json('PUT', '/api/ai', { budget: { monthly_usd: 3 } });
  assert.equal(low.budget.monthly_usd, 3);
  assert.equal(low.budget.confirmed, true, 'a lower budget stays confirmed');
  assert.equal((await c.client.json('PUT', '/api/ai', { budget: { monthly_usd: 4 } })).budget.monthly_usd, 4, 'back up to the confirmed 5 needs no new confirmation');
  const up = await c.client.json('PUT', '/api/ai', { budget: { monthly_usd: 8 }, confirm: true });
  assert.equal(up.budget.confirmed_budget_usd, 8);
  assert.equal(up.status.state, 'ok', 'Budget::reopen() cleared the stop');
  assert.equal(await c.db.value('SELECT stopped_at FROM {ai_budget} WHERE month = ?', [month]), null);
  // Switching between paid modes keeps the confirmation
  assert.equal((await c.client.json('PUT', '/api/ai', { mode: 'paid_only' })).mode, 'paid_only');
});

test('admin ai: free_only clears confirmation', async (t) => {
  const c = await aiAdmin(t);
  await aiPaidOn(c);
  const d = await c.client.json('PUT', '/api/ai', { mode: 'free_only' });
  assert.equal(d.mode, 'free_only');
  assert.equal(d.budget.confirmed, false);
  assert.equal((await settings(c)).strictTrue('ai.paid_confirmed'), false);
  assert.equal(d.paid_allowed, false);
  assert.equal((await c.client.json('PUT', '/api/ai', { mode: 'free_first' }, 422)).error, 'confirm_required', 'turning paid on again needs a new confirmation');
});

test('admin ai: ai.* not accepted by PUT settings', async (t) => {
  const c = await aiAdmin(t);
  for (const body of [{ ai: { mode: 'paid_only' } }, { ai: { paid_confirmed: true } }, { chain: [] }, { geo: { trust_cloudflare: true } }, { allow_paid: true }]) {
    const d = await c.client.json('PUT', '/api/settings', body, 422);
    assert.equal(d.error, 'invalid');
  }
  const s = await settings(c);
  assert.equal(s.get('ai.mode'), 'free_only');
  assert.equal(s.strictTrue('ai.paid_confirmed'), false);
  assert.equal(s.strictTrue('geo.trust_cloudflare'), false);
  // and the confirmation flag can't be sent to PUT api/ai either
  assert.equal((await c.admin('PUT', '/api/ai', { body: { paid_confirmed: true } })).status, 422);
});

test('admin ai: host allow_paid false locks mode', async (t) => {
  const c = await aiAdmin(t, { config: { ...SITE_CONFIG, allow_paid: false } });
  const d = await c.client.json('GET', '/api/ai');
  assert.deepEqual(d.locked, ['mode']);
  const e = await c.client.json('PUT', '/api/ai', { mode: 'free_first', budget: { monthly_usd: 5 }, confirm: true }, 422);
  assert.equal(e.fields.mode, 'Set in the site configuration; change it there.');
  assert.equal((await c.client.json('GET', '/api/ai')).mode, 'free_only');
  // Other host-set paths are locked too
  const h = await aiAdmin(t, { config: { ai: { budget: { monthly_usd: 3 } }, geo: { trust_cloudflare: false } } });
  assert.deepEqual((await h.client.json('GET', '/api/ai')).locked, ['budget.monthly_usd', 'geo.trust_cloudflare']);
  assert.equal((await h.admin('PUT', '/api/ai', { body: { geo: { trust_cloudflare: true } } })).status, 422);
});

test('admin ai: plans only for plan providers', async (t) => {
  const c = await aiAdmin(t);
  const d = await c.client.json('PUT', '/api/ai', { plans: { gemini: 'paid', sambanova: 'paid' } });
  assert.equal(d.plans.gemini, 'paid');
  assert.equal(d.plans.sambanova, 'paid');
  const e = await c.client.json('PUT', '/api/ai', { plans: { openai: 'paid', groq: 'pro' } }, 422);
  assert.ok(e.fields['plans.openai'] !== undefined && e.fields['plans.groq'] !== undefined);
  const keys = byKey((await c.client.json('GET', '/api/keys')).providers, 'provider');
  assert.equal(keys.gemini.plan, 'paid');
  assert.deepEqual(keys.gemini.geo_restricted, [], 'paid plan: no region limit');
  assert.equal(keys.groq.plan, 'free');
  assert.equal(keys.openai.plan, null);
});

test('admin ai: prices validation and null removes', async (t) => {
  const c = await aiAdmin(t);
  const d = await c.client.json('PUT', '/api/ai', { prices: { 'azure:my-gpt-deploy': { input: 0.05, output: 0.4 }, 'custom:llama': { input: 0, output: 0 } } });
  assert.deepEqual(d.prices['azure:my-gpt-deploy'], { input: 0.05, output: 0.4 });
  assert.equal(Object.keys(d.prices).length, 2);
  const e = await c.client.json('PUT', '/api/ai', { prices: { 'nope:x': { input: 1, output: 1 }, 'openai:gpt-5': { input: -1, output: 1001 }, 'openai:a': { input: 0.12345, output: 1 }, 'openai:bad id': null } }, 422);
  for (const k of ['prices.nope:x', 'prices.openai:gpt-5.input', 'prices.openai:gpt-5.output', 'prices.openai:a.input', 'prices.openai:bad id']) {
    assert.ok(e.fields[k] !== undefined, k + ' flagged: ' + JSON.stringify(e.fields));
  }
  const r = await c.client.json('PUT', '/api/ai', { prices: { 'custom:llama': null } });
  assert.deepEqual(Object.keys(r.prices), ['azure:my-gpt-deploy'], 'null removed it, also in this same request');
  const fresh = await freshApp(c).scope();
  assert.deepEqual(Object.keys(/** @type {object} */ (fresh.settings().get('ai.prices'))), ['azure:my-gpt-deploy']);
  /** @type {Record<string, unknown>} */
  const many = {};
  for (let i = 0; i < 51; i++) {
    many['openai:m' + i] = { input: 1, output: 1 };
  }
  assert.equal((await c.client.json('PUT', '/api/ai', { prices: many }, 422)).fields.prices, 'Use at most 50 prices.');
});

test('admin ai: chain: unique slots, ≤ 20, unknown provider invalid, refused entry warned', async (t) => {
  const c = await aiAdmin(t);
  const d = await c.client.json('PUT', '/api/ai/chain', {
    chain: [
      { provider: 'anthropic', model: 'claude-haiku-5-5', enabled: true },
      { provider: 'groq', model: 'openai/gpt-oss-20b' },
      { provider: 'groq', model: 'some/paid-model', enabled: false },
    ],
  });
  const col = (/** @type {string} */ k) => d.chain.map((/** @type {any} */ e) => e[k]);
  assert.deepEqual(col('provider'), ['anthropic', 'groq', 'groq']);
  assert.deepEqual(col('billing'), ['paid', 'free', 'refused']);
  assert.deepEqual(col('enabled'), [true, true, false]);
  assert.equal(d.chain[2].status, 'disabled');
  assert.deepEqual(d.warnings, ['groq:some/paid-model: Not known to be free on the free plan: it will be skipped']);
  assert.equal(d.chain[0].est_answer_usd, 0.0006);
  assert.equal(d.chain[0].price.source, 'catalog');

  const dup = await c.client.json('PUT', '/api/ai/chain', { chain: [{ provider: 'groq', model: 'a' }, { provider: 'groq', model: 'a' }] }, 422);
  assert.ok(dup.fields['chain.1.model'] !== undefined);
  assert.ok((await c.client.json('PUT', '/api/ai/chain', { chain: [{ provider: 'nope', model: 'a' }] }, 422)).fields['chain.0.provider'] !== undefined);
  assert.ok((await c.client.json('PUT', '/api/ai/chain', { chain: [{ provider: 'groq', model: 'bad model' }] }, 422)).fields['chain.0.model'] !== undefined);
  const long = Array.from({ length: 21 }, (_, i) => ({ provider: 'openai', model: 'm' + (i + 1) }));
  assert.equal((await c.admin('PUT', '/api/ai/chain', { body: { chain: long } })).status, 422);
  assert.equal(/** @type {unknown[]} */ ((await settings(c)).get('chain')).length, 3, 'nothing saved on errors');

  const reset = await c.client.json('PUT', '/api/ai/chain', { chain: [] });
  assert.equal(reset.chain.length, 4, '[] restores the default chain');
  assert.deepEqual((await settings(c)).get('chain'), []);
});

test('admin ai: chain locked by host', async (t) => {
  const c = await aiAdmin(t, { config: { chain: [{ provider: 'groq', model: 'openai/gpt-oss-20b' }] } });
  assert.ok((await c.client.json('GET', '/api/ai')).locked.includes('chain'));
  const e = await c.client.json('PUT', '/api/ai/chain', { chain: [] }, 422);
  assert.equal(e.fields.chain, 'Set in the site configuration; change it there.');
});

test('admin ai: keys/models returns catalog fallback with warning on 401', async (t) => {
  const c = await aiAdmin(t);
  await c.client.json('PUT', '/api/keys', { provider: 'openai', field: 'key', value: 'sk-BADKEY000000000001' });
  c.transport.page('https://api.openai.com/v1/models', '{"error":{"message":"bad key sk-BADKEY000000000001"}}', 401, JSON_HEADERS);
  const d = await c.client.json('POST', '/api/keys/models', { provider: 'openai', refresh: true });
  assert.equal(d.source, 'catalog');
  assert.equal(d.status, 'auth');
  assert.equal(d.warning, "Couldn't load the list (bad key). Showing Yuzu's built-in list.");
  assert.deepEqual(d.items.map((/** @type {any} */ i) => i.id), ['gpt-5-nano', 'gpt-4o-mini', 'gpt-5-mini', 'gpt-4.1-mini']);
  assert.ok(!String(c.client.last?.body).includes('BADKEY'));
  assert.equal((await c.admin('POST', '/api/keys/models', { body: { provider: 'nope' } })).status, 422);
});

test('admin ai: keys/models est_answer_usd, recommended, notes and live list', async (t) => {
  const c = await aiAdmin(t);
  await c.client.json('PUT', '/api/keys', { provider: 'openai', field: 'key', value: 'sk-GOODKEY00000000001' });
  c.transport.page('https://api.openai.com/v1/models', JSON.stringify({ data: [{ id: 'gpt-5-nano' }, { id: 'gpt-new-thing' }, { id: 'text-embedding-3-small' }] }), 200, JSON_HEADERS);
  const d = await c.client.json('POST', '/api/keys/models', { provider: 'openai' });
  assert.equal(d.source, 'provider');
  assert.equal(d.warning, null);
  assert.deepEqual(d.answer_assumption, { input_tokens: 3500, output_tokens: 500 });
  assert.equal(d.prices_checked, '2026-12-08');
  const items = byKey(d.items, 'id');
  assert.deepEqual(Object.keys(items), ['gpt-5-nano', 'gpt-new-thing'], 'embeddings dropped');
  // 3500 × 0.05 + 500 × 0.40 = 375 micro-dollars
  assert.equal(items['gpt-5-nano'].est_answer_usd, 0.000375);
  assert.equal(items['gpt-5-nano'].recommended, true);
  assert.equal(items['gpt-new-thing'].price, null);
  assert.equal(items['gpt-new-thing'].est_answer_usd, null);

  const s = await c.client.json('POST', '/api/keys/models', { provider: 'sambanova' });
  assert.equal(s.status, 'no_key');
  assert.ok(String(s.items[0].note).includes('Preview'));
  assert.equal(s.items[0].billing, 'free');
  assert.equal(s.items[0].est_answer_usd, 0);
  const az = await c.client.json('POST', '/api/keys/models', { provider: 'azure' });
  assert.deepEqual(az.items, []);
  assert.ok(az.based_on.length >= 1);
});

test('admin ai: keys/test paid uses models list (no completion request seen by the fake transport)', async (t) => {
  // Even with paid AI fully on and legacy allow_paid true, a key test never sends a completion
  const c = await aiAdmin(t, { config: { ...SITE_CONFIG, allow_paid: true } });
  await aiPaidOn(c);
  const tr = c.transport;
  tr.page('https://api.openai.com/v1/models', JSON.stringify({ data: [{ id: 'gpt-5-nano' }, { id: 'gpt-4o-mini' }] }), 200, JSON_HEADERS);
  tr.page('https://api.anthropic.com/v1/models?limit=1000', JSON.stringify({ data: [{ id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }] }), 200, JSON_HEADERS);
  await c.client.json('PUT', '/api/keys', { provider: 'openai', field: 'key', value: 'sk-PAIDKEY0000000001' });
  await c.client.json('PUT', '/api/keys', { provider: 'anthropic', field: 'key', value: 'sk-ant-PAIDKEY000001' });
  await c.client.json('PUT', '/api/keys', { provider: 'qwen', field: 'key', value: 'sk-QWENKEY00000000001' });
  await c.client.json('PUT', '/api/ai/chain', { chain: [{ provider: 'openai', model: 'gpt-5-nano' }, { provider: 'anthropic', model: 'claude-haiku-5-5' }, { provider: 'qwen', model: 'qwen3.7-flash' }] });
  tr.queue = [];
  tr.requests = [];
  tr.fetched = [];
  tr.calls = [];

  const o = await c.client.json('POST', '/api/keys/test', { provider: 'openai' });
  assert.equal(o.result.ok, true);
  assert.equal(o.result.checked_via, 'models');
  assert.equal(o.result.models, 2);
  assert.equal(o.result.message, 'OpenAI accepted the key (2 models).');
  const a = await c.client.json('POST', '/api/keys/test', { provider: 'anthropic' });
  assert.equal(a.result.ok, true);
  const q = await c.client.json('POST', '/api/keys/test', { provider: 'qwen' });
  assert.equal(q.result.ok, false);
  assert.equal(q.result.status, 'no_list');
  assert.ok(q.result.message.includes('never makes a paid call'));

  assert.deepEqual(tr.requests, [], 'no POST (chat/completions or messages) at all');
  assert.deepEqual(tr.fetched, ['https://api.openai.com/v1/models', 'https://api.anthropic.com/v1/models?limit=1000']);
  for (const url of tr.fetched) {
    assert.ok(!url.includes('completions'));
    assert.ok(!url.includes('messages'));
  }
  assert.ok(tr.calls.every((r) => r.method === 'GET'), 'only GETs of the model list reached the transport');
  assert.equal(Number(await c.db.value('SELECT COUNT(*) FROM {ai_usage}')), 0);
  assert.equal(Number(await c.db.value('SELECT COUNT(*) FROM {ai_holds}')), 0);

  // A plan provider on its paid plan and Gemini's region-limited free tier: models list too
  await c.client.json('PUT', '/api/ai', { plans: { groq: 'paid' } });
  await c.client.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: 'gsk_PLANKEY000000001' });
  await c.client.json('PUT', '/api/keys', { provider: 'gemini', field: 'key', value: 'AIzaGEMINIKEY0000000001' });
  tr.page('https://api.groq.com/openai/v1/models', '{"data":[{"id":"openai/gpt-oss-20b"}]}', 200, JSON_HEADERS);
  assert.equal((await c.client.json('POST', '/api/keys/test', { provider: 'groq' })).result.checked_via, 'models');
  await c.client.json('POST', '/api/keys/test', { provider: 'gemini' });
  assert.deepEqual(tr.requests, [], 'still no completion');
  assert.ok(tr.calls.every((r) => r.method === 'GET'));
});

test('admin ai: keys/test answer:true while paid off → paid_off', async (t) => {
  const c = await aiAdmin(t);
  await c.client.json('PUT', '/api/keys', { provider: 'openai', field: 'key', value: 'sk-PAIDKEY0000000001' });
  const d = await c.client.json('POST', '/api/keys/test', { provider: 'openai', answer: true }, 409);
  assert.equal(d.error, 'paid_off');
  assert.deepEqual(c.transport.requests, []);
  assert.deepEqual(c.transport.calls.filter((r) => r.method !== 'GET'), [], 'no completion POST');
  assert.equal((await c.admin('POST', '/api/keys/test', { body: { provider: 'openai', answer: 'yes' } })).status, 422);
});

test('admin ai: PUT keys custom base_url http refused; azure endpoint pattern; addresses shown in full', async (t) => {
  const c = await aiAdmin(t);
  const e = await c.client.json('PUT', '/api/keys', { provider: 'custom', field: 'base_url', value: 'http://llm.example.com/v1' }, 422);
  assert.equal(e.fields.value, 'Use an https:// address');
  const p = await c.client.json('PUT', '/api/keys', { provider: 'custom', field: 'base_url', value: 'https://10.0.0.5/v1/' }, 422);
  assert.ok(p.fields.value.includes('private network'));
  assert.equal(await (await c.yuzu()).store().setting('keys.custom.base_url'), null);

  assert.equal((await c.client.json('PUT', '/api/keys', { provider: 'azure', field: 'endpoint', value: 'https://evil.example.com' }, 422)).fields.value, 'Use your Azure endpoint, like https://my-resource.openai.azure.com');
  const ok = await c.client.json('PUT', '/api/keys', { provider: 'azure', field: 'endpoint', value: 'https://my-resource.openai.azure.com/' });
  assert.equal(ok.credential.masked, 'https://my-resource.openai.azure.com', 'stored without the slash and shown in full');

  // dev mode allows a local server; stored normalised with a trailing slash
  const dev = await aiAdmin(t, { dev: true });
  const d = await dev.client.json('PUT', '/api/keys', { provider: 'custom', field: 'base_url', value: 'http://127.0.0.1:11434/v1' });
  assert.equal(d.credential.masked, 'http://127.0.0.1:11434/v1/');
  const keys = byKey((await dev.client.json('GET', '/api/keys')).providers, 'provider');
  assert.equal(keys.custom.set_up, true, 'custom without a key is set up');
  assert.equal(keys.custom.credentials[1].optional, true);
});

test('admin ai: GET keys gallery fields', async (t) => {
  const c = await aiAdmin(t);
  const k = await c.client.json('GET', '/api/keys');
  const by = byKey(k.providers, 'provider');
  assert.deepEqual(by.anthropic.tags, ['paid']);
  assert.deepEqual(by.groq.tags, ['free', 'paid']);
  assert.deepEqual(by.openrouter.tags, ['free', 'paid']);
  assert.equal(by.anthropic.billed_note, 'Billed to your Anthropic account.');
  assert.equal(by.anthropic.terms_url, 'https://www.anthropic.com/legal/commercial-terms');
  assert.deepEqual(by.anthropic.recommended, { paid: 'claude-haiku-5-5' });
  assert.deepEqual(by.gemini.geo_restricted, ['EEA', 'UK', 'CH']);
  assert.equal(by.qwen.models_loadable, false);
  assert.equal(by.azure.models_loadable, false);
  assert.deepEqual([by.groq.billing, by.cloudflare.billing, by.gemini.billing, by.sambanova.billing], ['plan', 'plan', 'plan', 'plan']);
  assert.ok(by.perplexity.data_note.includes('outside sources'));
});

test('admin ai: overview budget block', async (t) => {
  const c = await aiAdmin(t);
  assert.equal((await c.client.json('GET', '/api/overview')).budget.state, 'off');
  await aiPaidOn(c, 5);
  await c.db.run('INSERT INTO {ai_budget} (month, spent_micros, reserved_micros, updated_at) VALUES (?, ?, 0, ?)', [gmdate(T0, 'Y-m'), 4_100_000, gmdate(T0)]);
  const fresh = freshApp(c, { config: { hours: { timezone: 'Asia/Dubai' } } });
  c.client.y = { app: fresh };
  const b = (await c.client.json('GET', '/api/overview')).budget;
  assert.equal(b.mode, 'free_first');
  assert.equal(b.state, 'warning');
  assert.equal(b.monthly_usd, 5);
  assert.equal(b.spent_usd, 4.1);
  assert.equal(b.percent, 82);
  assert.equal(b.confirmed, true);
  assert.equal(b.resets_at, '2027-01-01 00:00:00');
  assert.ok(String(b.resets_local).includes('04:00 Asia/Dubai'));
  // a paid mode without a valid confirmation: state ignores it, the block says so
  await (await fresh.scope()).settings().save('ai.paid_confirmed', false);
  const b2 = (await c.client.json('GET', '/api/overview')).budget;
  assert.equal(b2.state, 'warning');
  assert.equal(b2.confirmed, false);
  assert.equal(b2.paid_allowed, false);
});

test('admin ai: usage cost fields and conversations_cost', async (t) => {
  const c = await aiAdmin(t);
  const s = (await c.yuzu()).store();
  const conv = Number((await s.createConversation('ip1', '/', 'en')).id);
  await s.addMessage(conv, 'user', 'How much is <b>delivery</b>?');
  const mk = async (/** @type {string} */ provider, /** @type {string} */ billing, /** @type {number} */ micros, /** @type {string} */ purpose, /** @type {number|null} */ conversation, estimated = false) => {
    const r = new Result();
    r.provider = provider;
    r.model = 'm1';
    r.status = 'ok';
    r.ok = true;
    r.totalTokens = 100;
    r.billing = billing;
    r.costMicros = micros;
    r.tokensEstimated = estimated;
    await s.logUsage(r, purpose, false, new CallContext(conversation, null, purpose));
  };
  await mk('anthropic', 'paid', 1500, 'chat', conv, true);
  await mk('anthropic', 'paid', 500, 'translate', conv);
  await mk('groq', 'free', 0, 'chat', conv);

  const d = await c.client.json('GET', '/api/usage?days=7');
  assert.equal(d.currency, 'USD');
  assert.equal(d.aed_rate, 3.6725);
  assert.equal(d.mode, 'free_only');
  assert.equal(d.cost, 0.002);
  assert.equal(d.totals.cost_usd, 0.002);
  assert.equal(d.days[6].cost_usd, 0.002);
  const p = byKey(d.providers, 'provider');
  assert.equal(p.anthropic.billing, 'paid');
  assert.equal(p.anthropic.cost_usd, 0.002);
  assert.equal(p.anthropic.estimated, 1);
  assert.equal(p.groq.cost_usd, 0);
  const cc = d.conversations_cost;
  assert.equal(cc.conversations, 1);
  assert.equal(cc.chat_cost_usd, 0.002);
  assert.equal(cc.avg_cost_usd, 0.002);
  assert.equal(cc.top[0].id, conv);
  assert.equal(cc.top[0].first_question, 'How much is <b>delivery</b>?', 'plain text, the panel never parses it');
  assert.equal(cc.top[0].calls, 3);
  assert.equal(d.month.month, gmdate(T0, 'Y-m'));
});

test('admin ai: policy text lists paid providers only in paid modes and Gemini with the region note', async (t) => {
  const c = await aiAdmin(t);
  await c.client.json('PUT', '/api/keys', { provider: 'groq', field: 'key', value: 'gsk_POLICYKEY00000001' });
  await c.client.json('PUT', '/api/keys', { provider: 'gemini', field: 'key', value: 'AIzaPOLICYKEY0000000001' });
  await c.client.json('PUT', '/api/keys', { provider: 'deepseek', field: 'key', value: 'sk-POLICYKEY00000001' });
  await c.client.json('PUT', '/api/ai/chain', {
    chain: [
      { provider: 'groq', model: 'openai/gpt-oss-20b' },
      { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
      { provider: 'deepseek', model: 'deepseek-flash' },
    ],
  });
  const free = await c.client.json('GET', '/api/privacy/policy-text');
  assert.ok(free.en.includes('Groq'));
  assert.ok(free.en.includes('Google Gemini (only for visitors outside the EEA, the UK and Switzerland)'));
  assert.ok(!free.en.includes('DeepSeek'));
  assert.ok(free.en.includes('process data outside the UAE'), 'every provider runs outside the UAE, free ones too');
  assert.ok(!free.ar.includes('DeepSeek'));

  await aiPaidOn(c);
  const paid = await c.client.json('GET', '/api/privacy/policy-text');
  assert.ok(paid.en.includes('DeepSeek'));
  assert.ok(paid.en.includes('Some of these services process data outside the UAE (for example in the United States or China).'));
  assert.ok(paid.ar.includes('DeepSeek'));
  assert.ok(paid.ar.includes('خارج دولة الإمارات'));
  assert.deepEqual((await c.client.json('GET', '/api/ai')).providers_used, ['Groq', 'Google Gemini', 'DeepSeek']);
});

test('admin ai: CSRF required on PUT ai and PUT ai/chain', async (t) => {
  const c = await aiAdmin(t);
  /** @type {[string, string, unknown][]} */
  const routes = [['PUT', '/api/ai', { mode: 'free_only' }], ['PUT', '/api/ai/chain', { chain: [] }], ['POST', '/api/keys/models', { provider: 'openai' }]];
  for (const [method, path, body] of routes) {
    assert.equal((await c.admin(method, path, { body, csrf: null })).status, 403, path);
    assert.equal((await c.admin(method, path, { body, csrf: '0'.repeat(64) })).status, 403, path);
    assert.equal((await c.admin(method, path, { body, origin: 'https://evil.example' })).status, 403, path);
    assert.equal((await c.admin(method, path, { body, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, path);
  }
  const out = await aiAdmin(t);
  out.client.cookie = null;
  assert.equal((await out.admin('GET', '/api/ai')).status, 401);
  assert.equal((await c.admin('POST', '/api/ai', { body: {} })).status, 405);
});

test('admin ai: keys never returned raw in any new route', async (t) => {
  const c = await aiAdmin(t);
  const saved = await c.client.call('PUT', '/api/keys', { body: { provider: 'anthropic', field: 'key', value: 'sk-ant-NEVERSHOWNKEY0042' } });
  await c.client.json('PUT', '/api/keys', { provider: 'cloudflare', field: 'account', value: 'cd'.repeat(16) });
  let all = String(saved.body);
  /** @type {[string, string, unknown][]} */
  const routes = [['GET', '/api/keys', null], ['GET', '/api/ai', null], ['POST', '/api/keys/models', { provider: 'anthropic' }], ['POST', '/api/keys/test', { provider: 'anthropic' }], ['GET', '/api/overview', null]];
  for (const [m, p, b] of routes) {
    all += String((await c.admin(m, p, { body: b })).body);
  }
  assert.ok(!all.includes('NEVERSHOWNKEY'));
  assert.ok(!all.includes('cd'.repeat(16)));
  assert.ok(all.includes('…0042'));
  assert.equal(saved.data.credential.masked, '…0042', 'masked to the last 4 characters');
});

test('admin ai: confirm_required and paid_off are distinct errors and no completion is sent', async (t) => {
  const c = await aiAdmin(t);
  assert.equal((await c.client.json('PUT', '/api/ai', { mode: 'paid_only', budget: { monthly_usd: 2 } }, 422)).error, 'confirm_required');
  await c.client.json('PUT', '/api/keys', { provider: 'anthropic', field: 'key', value: 'sk-ant-PAIDKEY000001' });
  assert.equal((await c.client.json('POST', '/api/keys/test', { provider: 'anthropic', answer: true }, 409)).error, 'paid_off');
  assert.equal(c.transport.calls.filter((r) => r.method === 'POST').length, 0);
});

test('admin ai: __proto__ in a write body never pollutes Object.prototype', async (t) => {
  const c = await aiAdmin(t);
  const raw = '{"__proto__":{"x":1}}';
  for (const [method, path] of [['PUT', '/api/ai'], ['PUT', '/api/ai/chain'], ['PUT', '/api/keys'], ['POST', '/api/keys/models'], ['POST', '/api/keys/test']]) {
    const r = await c.admin(method, path, { raw });
    assert.ok(r.status < 500, `${method} ${path} answered ${r.status}`);
    assert.equal(/** @type {any} */ ({}).x, undefined, `${method} ${path}`);
  }
  const nested = await c.admin('PUT', '/api/ai', { raw: '{"prices":{"__proto__":{"x":1},"constructor":{"prototype":{"x":1}}},"plans":{"__proto__":"paid"}}' });
  assert.ok(nested.status < 500);
  assert.equal(/** @type {any} */ ({}).x, undefined);
});

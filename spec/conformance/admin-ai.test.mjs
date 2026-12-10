// Admin API: keys, key tests, model lists, AI mode and the chain (spec/admin-api.md v2, spec/v0.2.md 1.8, 2, 3.4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  reset, assertShape, assertAdminError, enablePaid, postsTo, HOSTS,
} from './helpers.mjs';

const GROQ_KEY = 'gsk_conformance0000000000000000key1';

const PROVIDER = {
  provider: 'string',
  label: 'string',
  billing: /^(free|paid|plan|mixed)$/,
  plan: 'string|null',
  tags: ['string'],
  free: 'boolean',
  billed_note: 'string',
  data_note: 'string',
  terms_url: 'string',
  signup_url: 'string',
  limits_note: 'string',
  key_prefix: 'string|null',
  account_pattern: 'string|null',
  endpoint_pattern: 'string|null',
  credentials: [{ field: 'string', set: 'boolean', masked: 'string|null', source: /^(env|host|panel|none)$/, optional: 'boolean' }],
  set_up: 'boolean',
  in_chain: 'boolean',
  recommended: 'object',
  models_loadable: 'boolean',
  geo_restricted: ['string'],
};

const TEST_RESULT = {
  ok: 'boolean',
  status: 'string',
  checked_via: 'string|null',
  model: 'string|null',
  models: 'integer|null',
  latency_ms: 'integer',
  message: 'string',
};

const CHAIN_ITEM = {
  provider: 'string',
  model: 'string',
  label: 'string',
  billing: /^(free|paid|refused)$/,
  enabled: 'boolean',
  set_up: 'boolean',
  price: 'object|null',
  est_answer_usd: 'number|null',
  geo_only: 'boolean',
  status: /^(ok|resting|capped|paused|skipped|disabled)$/,
  skip_reason: 'string|null',
  resting_for: 'integer',
  note: 'string|null',
};

const AI = {
  ok: 'boolean',
  mode: /^(free_only|free_first|paid_first|paid_only)$/,
  modes: ['string'],
  locked: ['string'],
  paid_allowed: 'boolean',
  budget: { monthly_usd: 'number', notify_email: 'string', confirmed: 'boolean', confirmed_budget_usd: 'number', host_confirmed: 'boolean' },
  status: {
    month: /^\d{4}-\d{2}$/,
    budget_usd: 'number',
    spent_usd: 'number',
    reserved_usd: 'number',
    percent: 'number',
    state: /^(off|ok|warning|stopped)$/,
    warned_at: 'string|null',
    stopped_at: 'string|null',
    resets_at: /^\d{4}-\d{2}-01 00:00:00$/,
    resets_local: 'string',
  },
  plans: 'object',
  prices: 'object|array',
  custom: { label: 'string', self_hosted: 'boolean' },
  geo: { trust_cloudflare: 'boolean', source: /^(host|cloudflare|none)$/ },
  chain: [CHAIN_ITEM],
  providers_used: ['string'],
  lead_email: 'string',
  prices_checked: 'string',
  answer_assumption: { input_tokens: 'integer', output_tokens: 'integer' },
  aed_rate: 'number',
  advice: 'string',
};

// ------------------------------------------------------------------ keys

test('GET api/keys: every provider, keys masked to the last 4 characters', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.get('api/keys');
  assert.equal(res.status, 200);
  assertShape(res.json, { ok: 'boolean', mode: 'string', paid_allowed: 'boolean', allow_paid: 'boolean', providers: [PROVIDER] });
  assert.equal(res.json.mode, 'free_only');
  assert.equal(res.json.paid_allowed, false);
  assert.ok(res.json.providers.length >= 20, `expected the whole catalog, got ${res.json.providers.length}`);
  assert.ok(!res.text.includes(GROQ_KEY), 'raw key returned');

  const groq = res.json.providers.find((p) => p.provider === 'groq');
  assert.equal(groq.billing, 'plan');
  assert.equal(groq.plan, 'free');
  assert.deepEqual(groq.tags, ['free', 'paid']);
  assert.equal(groq.set_up, true);
  assert.equal(groq.in_chain, true);
  const cred = groq.credentials.find((c) => c.field === 'key');
  assert.equal(cred.set, true);
  assert.equal(cred.source, 'panel');
  assert.equal(cred.masked, '…' + GROQ_KEY.slice(-4));

  const anthropic = res.json.providers.find((p) => p.provider === 'anthropic');
  assert.equal(anthropic.billing, 'paid');
  assert.equal(anthropic.plan, null);
  assert.deepEqual(anthropic.tags, ['paid']);
  assert.equal(anthropic.set_up, false);
  assert.equal(anthropic.credentials[0].masked, null);
  assert.equal(anthropic.credentials[0].source, 'none');

  const gemini = res.json.providers.find((p) => p.provider === 'gemini');
  assert.deepEqual(gemini.geo_restricted, ['EEA', 'UK', 'CH']);
});

test('PUT api/keys: save, mask, prefix warning, validation, removal', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const key = 'sk-conformance-openai-key-WXYZ';
  const res = await admin.put('api/keys', { provider: 'openai', field: 'key', value: key });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', credential: { field: 'string', set: 'boolean', masked: 'string', source: 'string', optional: 'boolean' } });
  assert.equal(res.json.credential.masked, '…WXYZ');
  assert.equal(res.json.credential.source, 'panel');
  assert.ok(!('warning' in res.json) || res.json.warning === null);
  assert.ok(!res.text.includes(key));

  const short = await admin.put('api/keys', { provider: 'mistral', field: 'key', value: 'abcdefgh1234' });
  assert.equal(short.status, 200);
  assert.ok(!short.json.credential.masked.includes('1234'), 'a short key shows none of its characters');

  const warn = await admin.put('api/keys', { provider: 'anthropic', field: 'key', value: 'wrong-prefix-key-000000001' });
  assert.equal(warn.status, 200);
  assert.equal(typeof warn.json.warning, 'string');
  assert.match(warn.json.warning, /sk-ant-/);

  const unknown = await admin.put('api/keys', { provider: 'nope', field: 'key', value: 'x'.repeat(20) });
  assertAdminError(unknown, 422, 'invalid');
  assertShape(unknown.json, { fields: { provider: 'string' } });
  const field = await admin.put('api/keys', { provider: 'openai', field: 'account', value: 'x'.repeat(20) });
  assertAdminError(field, 422, 'invalid');
  const spaces = await admin.put('api/keys', { provider: 'openai', field: 'key', value: 'sk-has space-inside-0000' });
  assertAdminError(spaces, 422, 'invalid');
  assertShape(spaces.json, { fields: { value: 'string' } });
  assertAdminError(await admin.put('api/keys', { provider: 'openai', field: 'key', value: 'sk-' + 'a'.repeat(401) }), 422, 'invalid');
  assertAdminError(await admin.put('api/keys', { provider: 'openai', field: 'key', value: 'sk-ünïcode-000000000' }), 422, 'invalid');

  const removed = await admin.put('api/keys', { provider: 'openai', field: 'key', value: '' });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.credential.set, false);
  assert.equal(removed.json.credential.masked, null);
});

test('Keys and the secret are never settings', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  assertAdminError(await admin.put('api/settings', { keys: { groq: { key: 'gsk_x' } } }), 422, 'invalid');
  assertAdminError(await admin.put('api/settings', { secret: 'x' }), 422, 'invalid');
  const settings = await admin.get('api/settings');
  assert.ok(!settings.text.includes(GROQ_KEY), 'raw key in settings');
});

test('POST api/keys/test: a free model is checked with one tiny completion', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  await yz.clearOutbound();
  const res = await admin.post('api/keys/test', { provider: 'groq', answer: false });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', result: TEST_RESULT });
  assert.equal(res.json.result.ok, true);
  assert.equal(res.json.result.checked_via, 'answer');
  assert.equal(postsTo(await yz.outbound(), HOSTS.groq).length, 1);
});

test('POST api/keys/test: a paid provider is checked through its model list, never a completion', async () => {
  const yz = await reset({ keys: { openai: { key: 'sk-conformance-openai-key-0001' }, groq: { key: GROQ_KEY } } });
  const admin = await yz.adminReady();
  await yz.clearOutbound();
  const res = await admin.post('api/keys/test', { provider: 'openai' });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', result: TEST_RESULT });
  assert.equal(res.json.result.ok, true);
  assert.equal(res.json.result.status, 'ok');
  assert.equal(res.json.result.checked_via, 'models');
  let out = await yz.outbound();
  assert.equal(postsTo(out, HOSTS.openai).length, 0, 'a key test POSTed a completion to a paid provider');
  assert.ok(out.some((r) => r.method === 'GET' && r.host === HOSTS.openai), 'the model list was fetched');

  // Also with paid AI fully on
  await admin.put('api/ai/chain', { chain: [{ provider: 'openai', model: 'gpt-5-nano' }] });
  await enablePaid(admin, 'paid_only', 5);
  await yz.clearOutbound();
  const again = await admin.post('api/keys/test', { provider: 'openai', answer: false });
  assert.equal(again.json.result.checked_via, 'models');
  out = await yz.outbound();
  assert.equal(postsTo(out, HOSTS.openai).length, 0, 'a key test POSTed a completion with paid AI on');
});

test('POST api/keys/test: a bad paid key fails with a mapped status, no provider text', async () => {
  const yz = await reset({ keys: { anthropic: { key: 'sk-ant-invalid-conformance-key-01' } } });
  const admin = await yz.adminReady();
  const res = await admin.post('api/keys/test', { provider: 'anthropic' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.result.ok, false);
  assert.equal(res.json.result.status, 'auth');
  assert.equal(res.json.result.checked_via, 'models');
  assert.ok(!res.json.result.message.includes('Invalid API key'), 'provider text leaked');
  assert.equal(postsTo(await yz.outbound(), HOSTS.anthropic).length, 0);
});

test('POST api/keys/test: a provider without a model list makes no request at all', async () => {
  const yz = await reset({ keys: { qwen: { key: 'sk-conformance-qwen-key-00001' } } });
  const admin = await yz.adminReady();
  await yz.clearOutbound();
  const res = await admin.post('api/keys/test', { provider: 'qwen' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.result.ok, false);
  assert.equal(res.json.result.status, 'no_list');
  assert.equal(res.json.result.checked_via, null);
  assert.equal((await yz.outbound()).filter((r) => r.host === HOSTS.qwen).length, 0);
});

test('POST api/keys/test: answer:true while paid AI is off answers 409 paid_off', async () => {
  const yz = await reset({ keys: { anthropic: { key: 'sk-ant-conformance-key-000001' } } });
  const admin = await yz.adminReady();
  assertAdminError(await admin.post('api/keys/test', { provider: 'anthropic', answer: true }), 409, 'paid_off');
  assertAdminError(await admin.post('api/keys/test', { provider: 'anthropic', answer: 'yes' }), 422, 'invalid');
  assertAdminError(await admin.post('api/keys/test', { provider: 'nope' }), 422, 'invalid');
  assert.equal(postsTo(await yz.outbound(), HOSTS.anthropic).length, 0);
});

test('POST api/keys/test: no key saved', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.post('api/keys/test', { provider: 'mistral' });
  assert.equal(res.status, 200);
  assert.equal(res.json.result.ok, false);
});

test('POST api/keys/models: shape; unknown provider is invalid', async () => {
  const yz = await reset({ keys: { openai: { key: 'sk-conformance-openai-key-0001' } } });
  const admin = await yz.adminReady();
  const res = await admin.post('api/keys/models', { provider: 'openai', refresh: false });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, {
    ok: 'boolean',
    provider: 'string',
    source: /^(provider|catalog)$/,
    status: 'string',
    fetched_at: 'string|null',
    prices_checked: 'string',
    answer_assumption: { input_tokens: 'integer', output_tokens: 'integer' },
    plan: 'string|null',
    items: [{ id: 'string', label: 'string', billing: /^(free|paid|refused)$/, price: 'object|null', est_answer_usd: 'number|null', recommended: 'boolean', in_chain: 'boolean', note: 'string|null' }],
    warning: 'string|null',
  });
  assertAdminError(await admin.post('api/keys/models', { provider: 'nope' }), 422, 'invalid');
});

// ------------------------------------------------------------------ AI mode

test('GET api/ai: shape and defaults', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.get('api/ai');
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, AI);
  assert.equal(res.json.mode, 'free_only');
  assert.deepEqual(res.json.modes, ['free_only', 'free_first', 'paid_first', 'paid_only']);
  assert.equal(res.json.paid_allowed, false);
  assert.equal(res.json.budget.confirmed, false);
  assert.equal(res.json.status.state, 'off');
  assert.equal(res.json.geo.source, 'none');
  assert.equal(res.json.aed_rate, 3.6725);
  assert.deepEqual(res.json.answer_assumption, { input_tokens: 3500, output_tokens: 500 });
  assert.ok(res.json.chain.length >= 1);
});

test('PUT api/ai: a paid mode needs a budget above 0', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.put('api/ai', { mode: 'free_first', confirm: true });
  assertAdminError(res, 422, 'invalid');
  assertShape(res.json, { fields: { 'budget.monthly_usd': 'string' } });
});

test('PUT api/ai: turning a paid mode on needs confirm (422 confirm_required)', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.put('api/ai', { mode: 'free_first', budget: { monthly_usd: 5 } });
  assertAdminError(res, 422, 'confirm_required');
  assertShape(res.json, { fields: { confirm: 'string' } });
  assert.equal((await admin.get('api/ai')).json.mode, 'free_only', 'nothing saved without the confirmation');

  const ok = await admin.put('api/ai', { mode: 'free_first', budget: { monthly_usd: 5 }, confirm: true });
  assert.equal(ok.status, 200, ok.text);
  assertShape(ok.json, AI);
  assert.equal(ok.json.mode, 'free_first');
  assert.equal(ok.json.paid_allowed, true);
  assert.equal(ok.json.budget.confirmed, true);
  assert.equal(ok.json.budget.monthly_usd, 5);
  assert.equal(ok.json.budget.confirmed_budget_usd, 5);
  assert.equal(ok.json.status.state, 'ok');
});

test('PUT api/ai: raising the budget needs confirm, lowering and switching paid modes do not', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  await enablePaid(admin, 'free_first', 5);
  assertAdminError(await admin.put('api/ai', { budget: { monthly_usd: 10 } }), 422, 'confirm_required');
  const lower = await admin.put('api/ai', { budget: { monthly_usd: 3 } });
  assert.equal(lower.status, 200, lower.text);
  assert.equal(lower.json.budget.monthly_usd, 3);
  // Back up to the confirmed amount: no new confirmation needed
  assert.equal((await admin.put('api/ai', { budget: { monthly_usd: 5 } })).status, 200);
  const sw = await admin.put('api/ai', { mode: 'paid_first' });
  assert.equal(sw.status, 200, sw.text);
  assert.equal(sw.json.mode, 'paid_first');
  const raised = await admin.put('api/ai', { budget: { monthly_usd: 10 }, confirm: true });
  assert.equal(raised.status, 200);
  assert.equal(raised.json.budget.confirmed_budget_usd, 10);
});

test('PUT api/ai: free_only ends the confirmation', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  await enablePaid(admin, 'paid_only', 5);
  const res = await admin.put('api/ai', { mode: 'free_only' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.mode, 'free_only');
  assert.equal(res.json.budget.confirmed, false);
  assert.equal(res.json.paid_allowed, false);
  // Turning paid on again needs a new tick
  assertAdminError(await admin.put('api/ai', { mode: 'paid_only' }), 422, 'confirm_required');
});

test('PUT api/ai: validation errors are keyed by path', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const cases = [
    [{ mode: 'cheap' }, 'mode'],
    [{ budget: { monthly_usd: 10001 } }, 'budget.monthly_usd'],
    [{ budget: { monthly_usd: -1 } }, 'budget.monthly_usd'],
    [{ budget: { monthly_usd: 1.234 } }, 'budget.monthly_usd'],
    [{ budget: { notify_email: 'not an email' } }, 'budget.notify_email'],
    [{ plans: { gemini: 'premium' } }, 'plans.gemini'],
    [{ plans: { openai: 'free' } }, 'plans.openai'],
    [{ custom: { label: '' } }, 'custom.label'],
    [{ custom: { self_hosted: 'yes' } }, 'custom.self_hosted'],
    [{ geo: { trust_cloudflare: 1 } }, 'geo.trust_cloudflare'],
    [{ prices: { 'openai:gpt-5-nano': { input: 1001, output: 1 } } }, null],
  ];
  for (const [body, key] of cases) {
    const res = await admin.put('api/ai', body);
    assertAdminError(res, 422, 'invalid');
    assertShape(res.json, { fields: 'object' });
    if (key !== null) assert.ok(key in res.json.fields, `${JSON.stringify(body)}: fields ${JSON.stringify(res.json.fields)} should name ${key}`);
  }
  // Unknown paths (including the confirmation flags) are invalid
  for (const body of [{ paid_confirmed: true }, { paid_confirmed_budget: 100 }, { nonsense: 1 }]) {
    assertAdminError(await admin.put('api/ai', body), 422, 'invalid');
  }
  assert.equal((await admin.get('api/ai')).json.budget.confirmed, false);
});

test('PUT api/ai: budget.monthly_usd must be a JSON number, not a numeric string', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.put('api/ai', { budget: { monthly_usd: '5' } });
  assertAdminError(res, 422, 'invalid');
  assert.ok('budget.monthly_usd' in res.json.fields);
});

test('PUT api/ai: plans, prices, custom and geo round-trip', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.put('api/ai', {
    plans: { gemini: 'paid' },
    prices: { 'azure:my-deploy': { input: 0.05, output: 0.4 } },
    custom: { label: 'Our server', self_hosted: true },
    geo: { trust_cloudflare: true },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.plans.gemini, 'paid');
  assert.deepEqual(res.json.prices['azure:my-deploy'], { input: 0.05, output: 0.4 });
  assert.deepEqual(res.json.custom, { label: 'Our server', self_hosted: true });
  assert.equal(res.json.geo.trust_cloudflare, true);
  assert.equal(res.json.geo.source, 'cloudflare');
  const removed = await admin.put('api/ai', { prices: { 'azure:my-deploy': null } });
  assert.equal(removed.status, 200);
  assert.ok(!('azure:my-deploy' in removed.json.prices));
});

test('Host config allow_paid:false locks the mode to free_only', async () => {
  const yz = await reset({ config: { allow_paid: false } });
  const admin = await yz.adminReady();
  const ai = await admin.get('api/ai');
  assert.ok(ai.json.locked.includes('mode'), JSON.stringify(ai.json.locked));
  assert.equal(ai.json.mode, 'free_only');
  const res = await admin.put('api/ai', { mode: 'paid_only', budget: { monthly_usd: 5 }, confirm: true });
  assertAdminError(res, 422, 'invalid');
  assert.ok('mode' in res.json.fields);
});

test('Host config locks budget paths', async () => {
  const yz = await reset({ config: { ai: { budget: { monthly_usd: 7 } } } });
  const admin = await yz.adminReady();
  const ai = await admin.get('api/ai');
  assert.ok(ai.json.locked.includes('budget.monthly_usd'), JSON.stringify(ai.json.locked));
  const res = await admin.put('api/ai', { budget: { monthly_usd: 3 } });
  assertAdminError(res, 422, 'invalid');
  assert.ok('budget.monthly_usd' in res.json.fields);
});

// ------------------------------------------------------------------ chain

test('PUT api/ai/chain: valid chain round-trips in order', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const chain = [
    { provider: 'groq', model: 'openai/gpt-oss-120b', enabled: true },
    { provider: 'anthropic', model: 'claude-haiku-5-5' },
    { provider: 'groq', model: 'openai/gpt-oss-20b', enabled: false },
  ];
  const res = await admin.put('api/ai/chain', { chain });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', chain: [CHAIN_ITEM], warnings: ['string'] });
  assert.deepEqual(res.json.chain.map((e) => `${e.provider}:${e.model}`), chain.map((e) => `${e.provider}:${e.model}`));
  assert.deepEqual(res.json.chain.map((e) => e.enabled), [true, true, false]);
  assert.equal(res.json.chain[1].billing, 'paid');
  assertShape(res.json.chain[1].price, { input: 'number', output: 'number', source: 'string', checked: 'string' });
  assert.ok(res.json.chain[1].est_answer_usd > 0);
  assert.equal(res.json.chain[0].price, null);
  assert.equal(res.json.chain[0].est_answer_usd, 0);
  assert.equal(res.json.chain[1].set_up, false);
  assert.equal(res.json.chain[1].status, 'skipped');
  assert.equal(res.json.chain[2].status, 'disabled');
  assert.deepEqual(res.json.warnings, []);
  const ai = await admin.get('api/ai');
  assert.deepEqual(ai.json.chain.map((e) => `${e.provider}:${e.model}`), chain.map((e) => `${e.provider}:${e.model}`));
});

test('PUT api/ai/chain: validation errors', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const cases = [
    [{ chain: 'groq' }, 'chain'],
    [{}, 'chain'],
    [{ chain: Array.from({ length: 21 }, (_, i) => ({ provider: 'groq', model: `model-${i}` })) }, 'chain'],
    [{ chain: [{ provider: 'nope', model: 'x' }] }, 'chain.0.provider'],
    [{ chain: [{ provider: 'groq', model: 'bad model!' }] }, 'chain.0.model'],
    [{ chain: [{ provider: 'groq', model: '' }] }, 'chain.0.model'],
    [{ chain: [{ provider: 'groq', model: 'openai/gpt-oss-20b', enabled: 'yes' }] }, 'chain.0.enabled'],
  ];
  for (const [body, key] of cases) {
    const res = await admin.put('api/ai/chain', body);
    assertAdminError(res, 422, 'invalid');
    assert.ok(key in (res.json.fields ?? {}), `${JSON.stringify(body).slice(0, 80)}: fields ${JSON.stringify(res.json.fields)} should name ${key}`);
  }
  const dup = await admin.put('api/ai/chain', { chain: [{ provider: 'groq', model: 'openai/gpt-oss-20b' }, { provider: 'groq', model: 'openai/gpt-oss-20b' }] });
  assertAdminError(dup, 422, 'invalid');
});

test('PUT api/ai/chain: a model not known to be free is accepted with a warning', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.put('api/ai/chain', { chain: [{ provider: 'groq', model: 'some/model' }] });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.warnings.length, 1);
  assert.match(res.json.warnings[0], /^groq:some\/model: /);
  assert.equal(res.json.chain[0].billing, 'refused');
});

test('PUT api/ai/chain: [] restores the default chain', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const before = (await admin.get('api/ai')).json.chain.map((e) => `${e.provider}:${e.model}`);
  await admin.put('api/ai/chain', { chain: [{ provider: 'groq', model: 'openai/gpt-oss-120b' }] });
  const res = await admin.put('api/ai/chain', { chain: [] });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json.chain.map((e) => `${e.provider}:${e.model}`), before);
});

test('PUT api/ai/chain: a host-set chain is locked', async () => {
  const yz = await reset({ config: { chain: [{ provider: 'groq', model: 'openai/gpt-oss-20b' }] } });
  const admin = await yz.adminReady();
  const ai = await admin.get('api/ai');
  assert.ok(ai.json.locked.includes('chain'), JSON.stringify(ai.json.locked));
  const res = await admin.put('api/ai/chain', { chain: [{ provider: 'groq', model: 'openai/gpt-oss-120b' }] });
  assertAdminError(res, 422, 'invalid');
  assert.ok('chain' in res.json.fields);
});

test('PUT api/settings refuses ai, chain, geo and allow_paid', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  for (const body of [{ ai: { mode: 'paid_only' } }, { chain: [] }, { geo: { trust_cloudflare: true } }, { allow_paid: true }]) {
    const res = await admin.put('api/settings', body);
    assertAdminError(res, 422, 'invalid');
  }
  assert.equal((await admin.get('api/ai')).json.mode, 'free_only');
});

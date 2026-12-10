// Spending protection: a paid model is called only with a paid mode, a budget above 0 and a valid
// confirmation, within the budget; costs are reported (spec/v0.2.md 0, 2.2, 3; spec/admin-api.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, assertShape, assertPublicError, assertAdminError, enablePaid, postsTo, HOSTS, DATETIME } from './helpers.mjs';

const ANTHROPIC = 'sk-ant-conformance-key-00000001';
const GROQ = 'gsk_conformance0000000000000000key1';
const HAIKU = { provider: 'anthropic', model: 'claude-haiku-5-5' };

/** An instance whose only chain entry is a paid model with a key. */
async function paidOnly(keys = { anthropic: { key: ANTHROPIC } }) {
  const yz = await reset({ keys });
  const admin = await yz.adminReady();
  const res = await admin.put('api/ai/chain', { chain: [HAIKU] });
  assert.equal(res.status, 200, res.text);
  await yz.clearOutbound();
  return { yz, admin };
}

test('free_only: a paid entry is never called', async () => {
  const { yz, admin } = await paidOnly();
  const res = await yz.chat('hello');
  assertPublicError(res, 503, 'unavailable');
  assert.equal(postsTo(await yz.outbound(), HOSTS.anthropic).length, 0);
  const chain = (await admin.get('api/ai')).json.chain;
  assert.equal(chain[0].billing, 'paid');
  assert.equal(chain[0].status, 'paused');
  const health = await yz.api('GET', 'health', { origin: null });
  assert.equal(health.json.ready, false, 'paid entries are not counted in free_only');
});

test('A paid mode without the confirmation calls nothing', async () => {
  const { yz, admin } = await paidOnly();
  assertAdminError(await admin.put('api/ai', { mode: 'paid_only', budget: { monthly_usd: 5 } }), 422, 'confirm_required');
  assertPublicError(await yz.chat('hello'), 503, 'unavailable');
  assert.equal(postsTo(await yz.outbound(), HOSTS.anthropic).length, 0);
});

test('Paid mode + budget + confirmation: the paid model answers and its cost is reported', async () => {
  const { yz, admin } = await paidOnly();
  await enablePaid(admin, 'paid_only', 5);
  const res = await yz.chat('hello');
  assert.equal(res.status, 200, res.text);
  const posts = postsTo(await yz.outbound(), HOSTS.anthropic);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].model, 'claude-haiku-5-5');

  const ai = await admin.get('api/ai');
  assert.ok(ai.json.status.spent_usd > 0, `spent_usd ${ai.json.status.spent_usd}`);
  assert.equal(ai.json.status.reserved_usd, 0, 'the hold was settled');
  assert.equal(ai.json.status.state, 'ok');

  const usage = await admin.get('api/usage?days=7');
  assert.equal(usage.status, 200, usage.text);
  assertShape(usage.json, {
    ok: 'boolean',
    currency: 'string',
    aed_rate: 'number',
    mode: 'string',
    days: [{ date: /^\d{4}-\d{2}-\d{2}$/, calls: 'integer', ok: 'integer', failed: 'integer', tokens: 'integer', cost_usd: 'number' }],
    providers: [{ provider: 'string', model: 'string', billing: 'string', calls: 'integer', ok: 'integer', failed: 'integer', tokens: 'integer', avg_latency_ms: 'number', fallback_rate: 'number', cost_usd: 'number', estimated: 'integer' }],
    totals: { calls: 'integer', ok: 'integer', failed: 'integer', tokens: 'integer', conversations: 'integer', cost_usd: 'number' },
    cost: 'number',
    conversations_cost: { conversations: 'integer', chat_cost_usd: 'number', avg_cost_usd: 'number', top: [{ id: 'integer', started_at: DATETIME, first_question: 'string|null', calls: 'integer', cost_usd: 'number' }] },
    month: { month: /^\d{4}-\d{2}$/, spent_usd: 'number', budget_usd: 'number', by_model: [{ provider: 'string', model: 'string', calls: 'integer', input_tokens: 'integer', output_tokens: 'integer', cost_usd: 'number', estimated_calls: 'integer' }] },
  });
  assert.equal(usage.json.currency, 'USD');
  assert.equal(usage.json.days.length, 7);
  assert.ok(usage.json.cost > 0);
  assert.equal(usage.json.cost, usage.json.totals.cost_usd);
  const row = usage.json.providers.find((p) => p.provider === 'anthropic');
  assert.equal(row.billing, 'paid');
  assert.ok(row.cost_usd > 0);
  const byModel = usage.json.month.by_model.find((m) => m.model === 'claude-haiku-5-5');
  assert.equal(byModel.calls, 1);
  assert.ok(byModel.input_tokens > 0 && byModel.output_tokens > 0);
  assert.equal(usage.json.conversations_cost.top.length, 1);
  // Money is rounded to 6 decimals
  for (const v of [usage.json.cost, row.cost_usd, usage.json.month.spent_usd]) {
    assert.equal(Math.round(v * 1e6) / 1e6, v);
  }
});

test('A budget too small for the call: the paid model is skipped, the visitor sees unavailable', async () => {
  const { yz, admin } = await paidOnly();
  // An owner price of 1000 USD per 1M tokens makes one answer cost more than 1 USD
  const priced = await admin.put('api/ai', { prices: { 'anthropic:claude-haiku-5-5': { input: 1000, output: 1000 } } });
  assert.equal(priced.status, 200, priced.text);
  await enablePaid(admin, 'paid_only', 1);
  const res = await yz.chat('hello');
  assertPublicError(res, 503, 'unavailable');
  assert.ok(!/budget/i.test(res.json.message), 'visitors never learn about budgets');
  assert.equal(postsTo(await yz.outbound(), HOSTS.anthropic).length, 0);
  const ai = await admin.get('api/ai');
  assert.equal(ai.json.status.spent_usd, 0);
  assert.equal(ai.json.status.reserved_usd, 0);
});

test('free_first: free entries answer first, the paid one is not called', async () => {
  const yz = await reset({ keys: { anthropic: { key: ANTHROPIC }, groq: { key: GROQ } } });
  const admin = await yz.adminReady();
  await admin.put('api/ai/chain', { chain: [HAIKU, { provider: 'groq', model: 'openai/gpt-oss-20b' }] });
  await enablePaid(admin, 'free_first', 5);
  await yz.clearOutbound();
  assert.equal((await yz.chat('hello')).status, 200);
  const out = await yz.outbound();
  assert.equal(postsTo(out, HOSTS.groq).length, 1);
  assert.equal(postsTo(out, HOSTS.anthropic).length, 0);

  const overview = await admin.get('api/overview');
  assert.deepEqual(overview.json.chain.map((e) => e.provider), ['groq', 'anthropic'], 'free first in the plan');
});

test('paid_first: the paid entry answers chats first', async () => {
  const yz = await reset({ keys: { anthropic: { key: ANTHROPIC }, groq: { key: GROQ } } });
  const admin = await yz.adminReady();
  await admin.put('api/ai/chain', { chain: [{ provider: 'groq', model: 'openai/gpt-oss-20b' }, HAIKU] });
  await enablePaid(admin, 'paid_first', 5);
  await yz.clearOutbound();
  assert.equal((await yz.chat('hello')).status, 200);
  const out = await yz.outbound();
  assert.equal(postsTo(out, HOSTS.anthropic).length, 1);
  assert.equal(postsTo(out, HOSTS.groq).length, 0);
});

test('Falling back from a failing free entry to a paid one only in a paid mode', async () => {
  const yz = await reset({ keys: { anthropic: { key: ANTHROPIC }, groq: { key: GROQ } } });
  const admin = await yz.adminReady();
  await admin.put('api/ai/chain', { chain: [{ provider: 'groq', model: 'openai/gpt-oss-20b' }, HAIKU] });
  await yz.clearOutbound();
  assertPublicError(await yz.chat('please #fail'), 503, 'unavailable');
  assert.equal(postsTo(await yz.outbound(), HOSTS.anthropic).length, 0);
});

test('Answer test (answer:true) with paid AI on: one small completion through the budget', async () => {
  const { yz, admin } = await paidOnly();
  await enablePaid(admin, 'paid_only', 5);
  const res = await admin.post('api/keys/test', { provider: 'anthropic', answer: true });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.result.checked_via, 'answer');
  assert.equal(res.json.result.ok, true);
  assert.equal(postsTo(await yz.outbound(), HOSTS.anthropic).length, 1);
  const ai = await admin.get('api/ai');
  assert.ok(ai.json.status.spent_usd > 0, 'the test answer is counted');
});

test('Overview: budget block and chain statuses', async () => {
  const { admin } = await paidOnly();
  let res = await admin.get('api/overview');
  assert.equal(res.status, 200);
  assertShape(res.json, {
    ok: 'boolean',
    ready: 'boolean',
    enabled: 'boolean',
    checklist: [{ id: 'string', done: 'boolean', label: 'string' }],
    chain: [{ provider: 'string', model: 'string', label: 'string', billing: /^(free|paid)$/, price: 'object|null', geo_only: 'boolean', status: /^(ok|resting|capped|paused)$/, resting_for: 'integer', calls_today: 'integer', cap_today: 'integer' }],
    skipped: ['string'],
    budget: { mode: 'string', state: /^(off|ok|warning|stopped)$/, monthly_usd: 'number', spent_usd: 'number', percent: 'number', resets_at: DATETIME, resets_local: 'string', confirmed: 'boolean', paid_allowed: 'boolean' },
    week: { conversations: 'integer', messages: 'integer', unanswered: 'integer', thumbs_up: 'integer', thumbs_down: 'integer', fallback_rate: 'number', leads: 'integer' },
    knowledge: { documents: 'integer', chunks: 'integer', facts: 'integer', languages: 'object', last_crawl: 'string|null' },
    embed: 'string',
  });
  assert.deepEqual(res.json.checklist.map((c) => c.id), ['site', 'key', 'knowledge', 'contact', 'widget', 'leads']);
  assert.equal(res.json.budget.state, 'off');
  assert.equal(res.json.budget.paid_allowed, false);
  assert.match(res.json.embed, /<script src="[^"]*widget\.js" defer><\/script>/);

  await enablePaid(admin, 'paid_only', 5);
  res = await admin.get('api/overview');
  assert.equal(res.json.budget.mode, 'paid_only');
  assert.equal(res.json.budget.state, 'ok');
  assert.equal(res.json.budget.confirmed, true);
  assert.equal(res.json.budget.paid_allowed, true);
  assert.equal(res.json.chain[0].status, 'ok');
  assert.equal(res.json.chain[0].cap_today, 0);
});

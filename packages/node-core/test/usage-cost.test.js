// @ts-check
/**
 * Port of packages/php-core/tests/UsageCostTest.php (spec/v0.2.md 3.8), on every store kind.
 *
 * MySQL and Postgres return COUNT/SUM/BIGINT as strings: results of the Store's own methods are
 * already cast (as PHP's are); raw rows are cast with phpInt where PHP casts with (int).
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/store.js';
import { Schema } from '../src/store/schema.js';
import { dbNow } from '../src/store/database.js';
import { Result } from '../src/providers/result.js';
import { CallContext } from '../src/ai/call-context.js';
import { phpInt, utcStamp } from '../src/support/php.js';
import { ALL_KINDS, disposeMiniflare, openDatabase, skipReason } from './store-support.js';

/** @typedef {import('./store-support.js').StoreKind} StoreKind */

after(disposeMiniflare);

/**
 * A migrated store on a fresh database of `kind`, with a fixed clock (PHP: time()).
 * @param {StoreKind} kind
 */
async function usageStore(kind) {
  const nowMs = Date.now();
  const { db, cleanup } = await openDatabase(kind);
  await new Schema(db).migrate();
  return { store: new Store(db, { now: () => nowMs }), db, nowMs, cleanup };
}

/**
 * @param {string} provider
 * @param {string} model
 * @param {number} cost
 * @param {'free'|'paid'} [billing]
 * @param {boolean} [estimated]
 * @param {string} [status]
 */
function usageResult(provider, model, cost, billing = 'paid', estimated = false, status = 'ok') {
  const r = new Result();
  r.ok = status === 'ok';
  r.status = status;
  r.provider = provider;
  r.model = model;
  r.totalTokens = 100;
  r.costMicros = cost;
  r.billing = billing;
  r.tokensEstimated = estimated;
  return r;
}

/**
 * One test per store kind.
 * @param {string} name
 * @param {(t: Awaited<ReturnType<typeof usageStore>>) => Promise<void>} fn
 */
function storeTest(name, fn) {
  for (const kind of ALL_KINDS) {
    test(name + ' [' + kind + ']', { skip: skipReason(kind) ?? false }, async () => {
      const t = await usageStore(kind);
      try {
        await fn(t);
      } finally {
        await t.cleanup();
      }
    });
  }
}

/** JSON of driver rows (BIGINT may come back as bigint). @param {unknown} v */
const json = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));

/** @param {Record<string, unknown>} row @param {string[]} keys */
const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));

storeTest('usage cost: logUsage writes conversation id, billing, cost and the estimate flag', async ({ store }) => {
  const conv = phpInt((await store.createConversation(null, null, 'en')).id);
  await store.logUsage(usageResult('openai', 'gpt-x', 1234, 'paid', true), 'chat', false, new CallContext(conv, 'AE', 'chat'));
  await store.logUsage(usageResult('groq', 'llama', 0, 'free'), 'chat', true);
  const rows = await store.db().all('SELECT conversation_id, billing, cost_micros, tokens_estimated, fallback_used FROM {ai_usage} ORDER BY id');
  assert.deepStrictEqual(
    [phpInt(rows[0].conversation_id), rows[0].billing, phpInt(rows[0].cost_micros), phpInt(rows[0].tokens_estimated), phpInt(rows[0].fallback_used)],
    [conv, 'paid', 1234, 1, 0],
  );
  assert.deepStrictEqual(
    [rows[1].conversation_id, rows[1].billing, phpInt(rows[1].cost_micros), phpInt(rows[1].tokens_estimated), phpInt(rows[1].fallback_used)],
    [null, 'free', 0, 0, 1],
  );
  // The country is never stored.
  assert.ok(!json(await store.db().all('SELECT * FROM {ai_usage}')).includes('AE'));
});

storeTest('usage cost: cost by day', async ({ store, nowMs }) => {
  await store.logUsage(usageResult('openai', 'gpt-x', 100), 'chat', false);
  await store.logUsage(usageResult('openai', 'gpt-x', 250), 'chat', false);
  await store.logUsage(usageResult('groq', 'llama', 0, 'free'), 'chat', false);
  await store.db().run('UPDATE {ai_usage} SET created_at = ? WHERE id = 1', [dbNow(nowMs, -86400)]);
  const days = await store.costByDay(dbNow(nowMs, -7 * 86400));
  assert.deepStrictEqual(days, [
    { date: dbNow(nowMs, -86400).slice(0, 10), cost_micros: 100 },
    { date: dbNow(nowMs).slice(0, 10), cost_micros: 250 },
  ]);
  const usage = await store.usageByDay(dbNow(nowMs, -7 * 86400));
  assert.strictEqual(usage[1].cost_micros, 250);
  assert.strictEqual(usage[1].calls, 2);
  assert.deepStrictEqual(await store.costByDay(dbNow(nowMs, 3600)), []);
});

storeTest('usage cost: by provider', async ({ store, nowMs }) => {
  await store.logUsage(usageResult('openai', 'gpt-x', 100), 'chat', false);
  await store.logUsage(usageResult('openai', 'gpt-x', 300, 'paid', true), 'chat', false);
  await store.logUsage(usageResult('openai', 'gpt-x', 0, 'paid', false, 'server_error'), 'chat', false);
  await store.logUsage(usageResult('anthropic', 'claude-x', 900), 'chat', false);
  await store.logUsage(usageResult('groq', 'llama', 0, 'free'), 'chat', false);
  // A plan provider switched from free to paid in the period: one row per billing class
  await store.logUsage(usageResult('gemini', 'flash', 0, 'free'), 'chat', false);
  await store.logUsage(usageResult('gemini', 'flash', 50, 'paid'), 'chat', false);
  const since = dbNow(nowMs, -3600);
  assert.deepStrictEqual(await store.costByProvider(since), [
    { provider: 'anthropic', model: 'claude-x', billing: 'paid', cost_micros: 900, estimated: 0 },
    { provider: 'openai', model: 'gpt-x', billing: 'paid', cost_micros: 400, estimated: 1 },
    { provider: 'gemini', model: 'flash', billing: 'paid', cost_micros: 50, estimated: 0 },
    { provider: 'gemini', model: 'flash', billing: 'free', cost_micros: 0, estimated: 0 },
    { provider: 'groq', model: 'llama', billing: 'free', cost_micros: 0, estimated: 0 },
  ]);
  /** @type {Record<string, any>} */
  const byProvider = {};
  for (const row of await store.usageByProvider(since)) {
    byProvider[row.provider] = row;
  }
  assert.strictEqual(byProvider.openai.calls, 3);
  assert.strictEqual(byProvider.openai.ok, 2);
  assert.strictEqual(byProvider.openai.cost_micros, 400);
  assert.strictEqual(byProvider.openai.billing, 'paid');
  assert.strictEqual(byProvider.openai.estimated, 1);
  assert.strictEqual(byProvider.gemini.billing, 'paid', 'any paid call makes the row paid');
  assert.strictEqual(byProvider.groq.billing, 'free');
  assert.strictEqual(byProvider.groq.cost_micros, 0);
});

storeTest('usage cost: per conversation incl. translate', async ({ store, nowMs }) => {
  const a = phpInt((await store.createConversation(null, '/', 'ar')).id);
  await store.addMessage(a, 'user', 'هل توصلون؟');
  const b = phpInt((await store.createConversation(null, '/', 'en')).id);
  await store.addMessage(b, 'user', 'Opening hours?');
  await store.addMessage(b, 'user', 'And on Friday?');
  await store.logUsage(usageResult('openai', 'gpt-x', 300), 'translate', false, new CallContext(a, null, 'chat'));
  await store.logUsage(usageResult('openai', 'gpt-x', 700), 'chat', false, new CallContext(a, null, 'chat'));
  await store.logUsage(usageResult('openai', 'gpt-x', 200), 'chat', false, new CallContext(b, null, 'chat'));
  await store.logUsage(usageResult('groq', 'llama', 0, 'free'), 'chat', false, new CallContext(b, null, 'chat'));
  await store.logUsage(usageResult('openai', 'gpt-x', 50), 'summary', false, new CallContext(b, null, 'summary'));
  await store.logUsage(usageResult('openai', 'gpt-x', 999), 'test', false); // no conversation: not counted
  const c = await store.conversationCosts(dbNow(nowMs, -3600));
  assert.strictEqual(c.conversations, 2);
  assert.strictEqual(c.cost_micros, 1250);
  assert.strictEqual(c.top.length, 2);
  const keys = ['id', 'calls', 'cost_micros', 'first_question'];
  assert.deepStrictEqual(pick(c.top[0], keys), { id: a, first_question: 'هل توصلون؟', calls: 2, cost_micros: 1000 });
  assert.deepStrictEqual(pick(c.top[1], keys), { id: b, first_question: 'Opening hours?', calls: 3, cost_micros: 250 });
  assert.strictEqual(typeof c.top[0].started_at, 'string');
  assert.strictEqual((await store.conversationCosts(dbNow(nowMs, -3600), 1)).top.length, 1);
  assert.deepStrictEqual(await store.conversationCosts(dbNow(nowMs, 3600)), { conversations: 0, cost_micros: 0, top: [] });
});

storeTest('usage cost: deleted conversation still counted but without first_question', async ({ store, nowMs }) => {
  const a = phpInt((await store.createConversation(null, '/', 'en')).id);
  await store.addMessage(a, 'user', 'private question');
  await store.logUsage(usageResult('openai', 'gpt-x', 400), 'chat', false, new CallContext(a, null, 'chat'));
  assert.strictEqual(await store.deleteConversation(a), true);
  const c = await store.conversationCosts(dbNow(nowMs, -3600));
  assert.strictEqual(c.conversations, 1);
  assert.strictEqual(c.cost_micros, 400);
  assert.deepStrictEqual(c.top[0], { id: a, started_at: null, first_question: null, calls: 1, cost_micros: 400 });
});

storeTest('usage cost: month costs and 24-month clean-up', async ({ store, db, nowMs }) => {
  const d = new Date(nowMs);
  /** gmdate('Y-m', gmmktime(0, 0, 0, n - back, 1, Y)) @param {number} back */
  const monthsBack = (back) => utcStamp(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1) / 1000).slice(0, 7);
  const old = monthsBack(25);
  const kept = monthsBack(23);
  const current = monthsBack(0);
  for (const [i, month] of [old, kept, current].entries()) {
    await db.insert('ai_costs', { month, provider: 'openai', model: 'gpt-x', calls: 2, input_tokens: 10, output_tokens: 20, cost_micros: 100 + i, estimated_calls: 1 });
    await db.insert('ai_costs', { month, provider: 'anthropic', model: 'claude-x', calls: 1, cost_micros: 500 });
    await db.insert('ai_budget', { month, spent_micros: 600, updated_at: dbNow(nowMs) });
  }
  const rows = await store.monthCosts(current);
  assert.deepStrictEqual(rows.map((r) => r.provider), ['anthropic', 'openai']);
  assert.deepStrictEqual(rows[1], { month: current, provider: 'openai', model: 'gpt-x', calls: 2, input_tokens: 10, output_tokens: 20, cost_micros: 102, estimated_calls: 1 });
  assert.deepStrictEqual(await store.monthCosts('2026-13'), []);
  assert.deepStrictEqual(await store.monthCosts("2026-12' OR 1=1"), []);

  // Old usage rows go with retention.usage_days; monthly totals stay 24 months.
  await store.logUsage(usageResult('openai', 'gpt-x', 5), 'chat', false);
  await db.run('UPDATE {ai_usage} SET created_at = ?', [dbNow(nowMs, -200 * 86400)]);
  const result = await store.cleanup(30, 180);
  assert.strictEqual(result.length, 4, 'cleanup still answers [conversations, usage rows, state rows, leads]');
  assert.strictEqual(result[1], 1);
  assert.deepStrictEqual(await store.monthCosts(old), []);
  assert.strictEqual((await store.monthCosts(kept)).length, 2);
  assert.strictEqual(phpInt(await db.value('SELECT COUNT(*) FROM {ai_budget}')), 2);
  assert.strictEqual(await db.value('SELECT month FROM {ai_budget} WHERE month = ?', [old]), null);
});

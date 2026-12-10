// @ts-check
// Port of RouterV2Test (packages/php-core/tests/RouterV2Test.php, spec/v0.2.md section 0 and 2.2):
// AI modes, the free-only guard (a paid entry is called only under a budget hold, and the hold is
// always settled), Cost.of on settle, the within() context and the usage row.
//
// The "yuzu wiring" tests build the router through PHP's Yuzu (N5, not ported yet). Where the
// behaviour is the wiring itself (Settings + Catalog.entries + Budget + Router), it is wired by
// hand here in the same way Yuzu::router() does it; tests about Yuzu-only behaviour are todo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeGate, FakeTransport, ScriptedProvider, ThrowingProvider, catalog, freshStore, routerWith } from './n4-support.js';
import { TEST_SECRET } from './support.js';
import { Router } from '../src/ai/router.js';
import { ChainEntry } from '../src/ai/chain-entry.js';
import { ChainPlanner } from '../src/ai/chain-planner.js';
import { CallContext } from '../src/ai/call-context.js';
import { Cost } from '../src/ai/cost.js';
import { Price } from '../src/ai/price.js';
import { Budget } from '../src/ai/budget.js';
import { BudgetMailer } from '../src/ai/budget-mailer.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { InvalidArgumentError } from '../src/support/errors.js';
import { Result } from '../src/providers/result.js';
import { dbNow } from '../src/store/database.js';
import { phpInt, phpIsNumeric, utcStamp } from '../src/support/php.js';
import { makeYuzu } from './n5-support.js';
import { createYuzu } from '../src/app.js';
import { ModelLister } from '../src/providers/model-lister.js';
import { EndpointGuard } from '../src/providers/endpoint-guard.js';

/** @typedef {import('../src/providers/provider.js').ChatMessage} ChatMessage */
/** @typedef {import('../src/providers/provider.js').Provider} Provider */

/**
 * @param {any} p
 * @param {number} [input]
 * @param {number} [output]
 */
function rv2Paid(p, input = 1.0, output = 2.0) {
  return new ChainEntry(p, 'paid', new Price(input, output, 'catalog'));
}

/** @param {any} p */
function rv2Free(p) {
  return new ChainEntry(p);
}

/** A provider answering "ok" with an empty text and no token counts. */
class EmptyAnswer {
  /** @param {string} name */
  constructor(name) {
    this.name = name;
    this.calls = 0;
  }

  async generate() {
    this.calls++;
    const r = new Result();
    r.ok = true;
    r.status = 'ok';
    r.httpStatus = 200;
    r.provider = this.name;
    r.model = 'm';
    return r;
  }

  slot() {
    return this.name + ':m';
  }

  provider() {
    return this.name;
  }

  model() {
    return 'm';
  }
}

/** @param {any} gate @param {string} mode */
const rv2Router = (/** @type {import('node:test').TestContext} */ t, /** @type {any[]} */ entries, gate, mode, limits = {}) =>
  routerWith(t, entries, limits, gate, mode);

/** @type {ChatMessage[]} */
const rv2Messages = [{ role: 'system', content: 'You help.' }, { role: 'user', content: 'hi' }];

test('router v2: free_only never calls a paid entry', async (t) => {
  const paid = new ScriptedProvider('paid', ['ok']);
  const free = new ScriptedProvider('free', ['rate_limited']);
  const gate = new FakeGate(true, true);
  const { router } = await rv2Router(t, [rv2Paid(paid), rv2Free(free)], gate, 'free_only');
  const r = await router.generate(rv2Messages);
  assert.equal(r.status, 'rate_limited', 'the free failure, not a paid answer');
  assert.equal(paid.calls, 0);
  assert.deepEqual(gate.reserved, [], 'no reservation in free_only');
  // Default gate (null = NoPaidGate) and an unknown mode are free_only too
  for (const [g, mode] of /** @type {[any, string][]} */ ([[null, 'paid_first'], [gate, 'bogus'], [gate, '']])) {
    const { router: r2 } = await rv2Router(t, [rv2Paid(paid)], g, mode);
    await r2.generate(rv2Messages);
  }
  assert.equal(paid.calls, 0, 'never called without a gate or in an unknown mode');
});

test('router v2: paid entry never called without a hold', async (t) => {
  const paid = new ScriptedProvider('paid', ['ok']);
  const free = new ScriptedProvider('free', ['ok']);
  const gate = new FakeGate(true, false); // allows paid, but reserve() returns null
  for (const mode of ['free_first', 'paid_first', 'paid_only']) {
    const { router } = await rv2Router(t, [rv2Paid(paid), rv2Free(free)], gate, mode);
    await router.generate(rv2Messages);
  }
  assert.equal(paid.calls, 0);
  // free_first: the free entry answered first; paid_first and paid_only asked for a hold
  assert.equal(gate.reserved.length, 2, 'asked for a hold when paid was reached');
  assert.deepEqual(gate.settled, [], 'nothing to settle without a hold');
});

test('router v2: paidAllowed false skips paid, free answers (free_first)', async (t) => {
  const paid = new ScriptedProvider('paid', ['ok']);
  const free = new ScriptedProvider('free', ['ok']);
  const gate = new FakeGate(false, true); // reserve() would hand out a hold: the Router must not even ask
  let { router } = await rv2Router(t, [rv2Paid(paid), rv2Free(free)], gate, 'free_first');
  assert.equal((await router.generate(rv2Messages)).text, 'answer from free');

  const free2 = new ScriptedProvider('free2', ['server_error']);
  ({ router } = await rv2Router(t, [rv2Free(free2), rv2Paid(paid)], gate, 'free_first'));
  const r = await router.generate(rv2Messages);
  assert.equal(r.status, 'server_error', 'the free failure stands; paid is not tried');
  assert.equal(paid.calls, 0);
  assert.deepEqual(gate.reserved, []);
});

test('router v2: paid_first: paid answers first; on rate_limited falls back to free', async (t) => {
  const paid = new ScriptedProvider('paid', ['ok', 'rate_limited']);
  const free = new ScriptedProvider('free', ['ok']);
  const gate = new FakeGate();
  const { router } = await rv2Router(t, [rv2Free(free), rv2Paid(paid)], gate, 'paid_first');
  assert.equal((await router.generate(rv2Messages)).text, 'answer from paid');
  assert.equal(free.calls, 0);
  assert.equal((await router.generate(rv2Messages)).text, 'answer from free');
  assert.ok((await router.restingFor(paid)) > 0, 'the rate-limited paid entry rests');
  assert.equal(gate.settled.length, 2, 'both paid calls settled');
  assert.equal(gate.open(), 0);
  assert.equal((await router.generate(rv2Messages)).text, 'answer from free', 'resting paid entry skipped');
  assert.equal(paid.calls, 2);
});

test('router v2: paid_only with budget refused → unavailable with reason budget', async (t) => {
  const paid = new ScriptedProvider('paid', ['ok']);
  const free = new ScriptedProvider('free', ['ok']);
  let { router } = await rv2Router(t, [rv2Free(free), rv2Paid(paid)], new FakeGate(true, false), 'paid_only');
  const r = await router.generate(rv2Messages);
  assert.equal(r.ok, false);
  assert.equal(r.status, 'unavailable');
  assert.equal(r.error, 'budget');
  assert.equal(paid.calls + free.calls, 0);
  assert.equal(router.ready(), true, 'paid_only with a stopped budget still reports ready');

  // Not allowed at all: same answer
  ({ router } = await rv2Router(t, [rv2Paid(paid)], new FakeGate(false), 'paid_only'));
  assert.equal((await router.generate(rv2Messages)).error, 'budget');

  // A free entry tried and failed: its failure, not "budget"
  const failing = new ScriptedProvider('failing', ['server_error']);
  ({ router } = await rv2Router(t, [rv2Paid(paid), rv2Free(failing)], new FakeGate(true, false), 'paid_first'));
  assert.equal((await router.generate(rv2Messages)).status, 'server_error');
});

test('router v2: settle runs when the provider throws', async (t) => {
  const thrower = new ThrowingProvider('boom');
  const gate = new FakeGate(true, true, 7777);
  const { router } = await rv2Router(t, [rv2Paid(thrower)], gate, 'paid_only');
  await assert.rejects(router.generate(rv2Messages), Error);
  assert.equal(thrower.calls, 1);
  assert.equal(gate.settled.length, 1);
  assert.equal(gate.open(), 0, 'no hold left open');
  assert.equal(gate.settled[0].cost, 7777, 'no answer known: the full hold');
  assert.equal(gate.settled[0].billing, 'paid');

  // Node addition (PHP's Router does the same, error_log'ing get_class($e)): a gate whose
  // settle() throws must not break the call; it is logged with the error's class name only
  const paid = new ScriptedProvider('paid', ['ok']);
  const broken = new FakeGate(true, true, 1234);
  broken.throwOnSettle = true;
  const { router: r2, logs } = await rv2Router(t, [rv2Paid(paid)], broken, 'paid_only');
  assert.equal((await r2.generate(rv2Messages)).text, 'answer from paid');
  assert.equal(broken.settled.length, 1, 'settle was called');
  assert.deepEqual(logs, [{ level: 'error', message: 'settling a budget hold failed (Error)' }]);
  assert.ok(!JSON.stringify(logs).includes('gate exploded'), 'no error message in the log');
});

test("router v2: settle uses Cost::of with the call's max output tokens", async (t) => {
  // Answer with usage missing: input from messageTokens(), output = tokens(text)
  const paid = new ScriptedProvider('paid', ['ok']);
  let gate = new FakeGate();
  let { router } = await rv2Router(t, [rv2Paid(paid, 3.0, 15.0)], gate, 'paid_only');
  const r = await router.generate(rv2Messages);
  const price = new Price(3.0, 15.0, 'catalog');
  assert.equal(gate.settled[0].cost, price.micros(Cost.messageTokens(rv2Messages), Cost.tokens('answer from paid')));
  assert.equal(r.tokensEstimated, true);

  // Empty answer, no counts: output = the max_output_tokens of this call (override included)
  const empty = new EmptyAnswer('empty');
  gate = new FakeGate(true, true, 999_999);
  ({ router } = await rv2Router(t, [rv2Paid(empty, 3.0, 15.0)], gate, 'paid_only'));
  await router.generate(rv2Messages, 'translate', { max_output_tokens: 300 });
  assert.equal(gate.settled[0].cost, price.micros(Cost.messageTokens(rv2Messages), 300));
  assert.deepEqual(gate.reserved[0], { slot: 'empty:m', input: Cost.messageTokens(rv2Messages), max_output: 300 }, 'reserve gets messageTokens and the cap');

  // A failure without an HTTP answer costs the full hold; settled too
  const timeout = new ScriptedProvider('slow', ['timeout']);
  gate = new FakeGate(true, true, 4321);
  ({ router } = await rv2Router(t, [rv2Paid(timeout)], gate, 'paid_only'));
  await router.generate(rv2Messages);
  assert.equal(gate.settled[0].cost, 4321);
});

test('router v2: daily cap applies to free only', async (t) => {
  const free = new ScriptedProvider('free', ['ok']);
  const paid = new ScriptedProvider('paid', ['ok']);
  const { router } = await rv2Router(t, [rv2Free(free), rv2Paid(paid)], new FakeGate(), 'free_first', { per_provider_day: 1 });
  assert.equal((await router.generate(rv2Messages)).text, 'answer from free');
  assert.equal((await router.generate(rv2Messages)).text, 'answer from paid', 'free capped: paid answers');
  assert.equal((await router.generate(rv2Messages)).text, 'answer from paid', 'paid is not capped');
  assert.equal((await router.generate(rv2Messages)).text, 'answer from paid');
  assert.equal(free.calls, 1);
  assert.equal(paid.calls, 3);
});

test('router v2: billing status rests the entry', async (t) => {
  const paid = new ScriptedProvider('paid', ['billing']);
  const free = new ScriptedProvider('free', ['ok']);
  const gate = new FakeGate();
  const { router } = await rv2Router(t, [rv2Paid(paid), rv2Free(free)], gate, 'paid_first');
  assert.equal((await router.generate(rv2Messages)).text, 'answer from free');
  assert.ok((await router.restingFor(paid)) > 3000, 'rests like a broken key');
  await router.generate(rv2Messages);
  assert.equal(paid.calls, 1, 'skipped while resting');
  assert.equal(gate.reserved.length, 1, 'no reservation for a resting entry');
});

test('router v2: within() context reaches nested generate() calls', async (t) => {
  const free = new ScriptedProvider('free', ['ok']);
  const { router, db } = await rv2Router(t, [rv2Free(free)], null, 'free_only');
  const out = await router.within(new CallContext(7, 'AE', 'chat'), async () => {
    await router.generate(rv2Messages, 'translate');
    // An explicit context wins over the default
    await router.generate(rv2Messages, 'summary', {}, new CallContext(8, null, 'summary'));
    return 'done';
  });
  assert.equal(out, 'done');
  await router.generate(rv2Messages, 'chat'); // outside: no context
  const rows = await db.all('SELECT purpose, conversation_id FROM {ai_usage} ORDER BY id');
  assert.deepEqual(
    rows.map((r) => [r.purpose, r.conversation_id === null ? null : phpInt(r.conversation_id)]),
    [['translate', 7], ['summary', 8], ['chat', null]],
  );

  // Restored even when the callback throws
  class LogicError extends Error {}
  await assert.rejects(router.within(new CallContext(9, null, 'chat'), () => {
    throw new LogicError('x');
  }), LogicError);
  await router.generate(rv2Messages);
  assert.equal(await db.value('SELECT conversation_id FROM {ai_usage} ORDER BY id DESC LIMIT 1'), null);
});

test('router v2: bare Provider in constructor is a free entry', async (t) => {
  const p = new ScriptedProvider('bare', ['ok']);
  let { router } = await rv2Router(t, [p], new FakeGate(), 'paid_only');
  assert.equal(router.entries()[0].billing, 'free');
  assert.deepEqual(router.entries()[0].restrictedRegions, []);
  assert.equal(router.count(), 0, 'paid_only has nothing to try');
  const r = await router.generate(rv2Messages);
  assert.equal(r.status, 'unavailable');
  assert.ok(r.error !== 'budget', 'no paid entry was skipped: not a budget refusal');
  assert.equal(p.calls, 0);
  ({ router } = await rv2Router(t, [p], null, 'free_only'));
  assert.equal((await router.generate(rv2Messages)).ok, true);
  const env = await freshStore();
  t.after(env.cleanup);
  assert.throws(() => new Router(/** @type {any[]} */ (['nope']), env.store, {}), InvalidArgumentError);
});

test('router v2: usage row carries cost, billing and conversation id', async (t) => {
  const paid = new ScriptedProvider('paid', ['ok']);
  const free = new ScriptedProvider('free', ['ok']);
  const gate = new FakeGate();
  const { router, db } = await rv2Router(t, [rv2Paid(paid), rv2Free(free)], gate, 'paid_first');
  await router.generate(rv2Messages, 'chat', {}, new CallContext(5, 'AE', 'chat'));
  await router.generate(rv2Messages, 'translate', {}, new CallContext(5, 'AE', 'chat'));
  const rows = await db.all('SELECT provider, purpose, billing, cost_micros, tokens_estimated, conversation_id FROM {ai_usage} ORDER BY id');
  assert.equal(rows[0].provider, 'paid');
  assert.equal(rows[0].billing, 'paid');
  assert.equal(phpInt(rows[0].cost_micros), gate.settled[0].cost);
  assert.ok(phpInt(rows[0].cost_micros) > 0);
  assert.equal(phpInt(rows[0].tokens_estimated), 1);
  assert.equal(phpInt(rows[0].conversation_id), 5);
  // The helper call went to the free entry: cost 0, billing free
  assert.deepEqual(
    [rows[1].provider, rows[1].purpose, rows[1].billing, phpInt(rows[1].cost_micros), phpInt(rows[1].tokens_estimated), phpInt(rows[1].conversation_id)],
    ['free', 'translate', 'free', 0, 0, 5],
  );
});

test('router v2: helper calls in paid_first try free models first', async (t) => {
  const paid = new ScriptedProvider('paid', ['ok']);
  const free = new ScriptedProvider('free', ['ok']);
  const gate = new FakeGate();
  let { router } = await rv2Router(t, [rv2Paid(paid), rv2Free(free)], gate, 'paid_first');
  for (const purpose of ['translate', 'summary', 'test']) {
    assert.equal((await router.generate(rv2Messages, purpose)).text, 'answer from free', purpose);
  }
  assert.equal(paid.calls, 0, 'helper calls answered by the free entry');
  assert.deepEqual(gate.reserved, [], 'no money reserved for them');
  assert.deepEqual(router.plan('chat').map((e) => e.provider.provider()), ['paid', 'free']);
  assert.deepEqual(router.plan('translate').map((e) => e.provider.provider()), ['free', 'paid']);
  // The chat itself goes to paid first
  assert.equal((await router.generate(rv2Messages, 'chat')).text, 'answer from paid');
  // A helper call reaches paid only when the free entry can't answer
  const busy = new ScriptedProvider('busy', ['rate_limited']);
  ({ router } = await rv2Router(t, [rv2Paid(paid), rv2Free(busy)], gate, 'paid_first'));
  assert.equal((await router.generate(rv2Messages, 'translate')).text, 'answer from paid');
  assert.equal(busy.calls, 1);
});

test('router v2: free_only behaves as v0.1 (order, caps, rows with cost 0)', async (t) => {
  const a = new ScriptedProvider('a', ['rate_limited'], 90);
  const b = new ScriptedProvider('b', ['ok']);
  const p = new ScriptedProvider('p', ['ok']);
  const { router, db } = await rv2Router(t, [rv2Paid(p), rv2Free(a), rv2Free(b)], new FakeGate(), 'free_only');
  assert.equal((await router.generate(rv2Messages)).text, 'answer from b');
  assert.equal(router.count(), 2, 'paid entries are not counted in free_only');
  assert.deepEqual(router.plan().map((e) => e.provider.provider()), ['a', 'b']);
  const rows = await db.all('SELECT provider, status, fallback_used, billing, cost_micros FROM {ai_usage} ORDER BY id');
  assert.deepEqual(
    rows.map((r) => [r.provider, r.status, phpInt(r.fallback_used), r.billing, phpInt(r.cost_micros)]),
    [['a', 'rate_limited', 0, 'free', 0], ['b', 'ok', 1, 'free', 0]],
  );
  assert.equal(p.calls, 0);
});

// ---- Yuzu wiring: the free-only guard end to end, legacy allow_paid, P4 hooks

const RV2_FREE = { provider: 'groq', model: 'openai/gpt-oss-20b' };
const RV2_PAID = { provider: 'openai', model: 'gpt-5-nano' };

/** @type {Promise<Crypto>|null} */
let cryptoP = null;
const crypto = () => (cryptoP ??= Crypto.create(TEST_SECRET));

/**
 * PHP's rv2_yuzu(), wired by hand as Yuzu::router() does it: Settings (host config + host keys
 * + env) → Catalog.entries(chain, credentials) → Budget → Router(limits, budget, aiMode).
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} [config] merged over the site and chain [paid, free]
 * @param {{ keys?: Record<string, Record<string, string>>, env?: Record<string, string>, base?: Awaited<ReturnType<typeof freshStore>>, transport?: FakeTransport, hostConfig?: Record<string, unknown> }} [options]
 */
async function rv2Yuzu(t, config = {}, options = {}) {
  let base = options.base;
  if (base === undefined) {
    base = await freshStore();
    t.after(base.cleanup);
  }
  const { store, db, clock } = base;
  const transport = options.transport ?? new FakeTransport();
  const keys = options.keys ?? { groq: { key: 'groq-test-key' }, openai: { key: 'sk-test-openai-key' } };
  const host = options.hostConfig ?? Settings.merge({ site: { name: 'Test Site', url: 'https://example.ae' }, chain: [RV2_PAID, RV2_FREE] }, config);
  const settings = await Settings.load(store, await crypto(), /** @type {Record<string, unknown>} */ (host), keys, options.env ?? {});
  const cat = catalog();
  const chainEntries = async () => {
    const chain = /** @type {unknown[]} */ (settings.get('chain', []));
    const credentials = await settings.credentials(cat.providerFields());
    return cat.entries(Object.values(chain), credentials, transport, {
      plans: /** @type {any} */ (settings.get('ai.plans', {})),
      prices: /** @type {any} */ (settings.get('ai.prices', {})),
      customSelfHosted: settings.strictTrue('ai.custom.self_hosted'),
      customLabel: String(settings.get('ai.custom.label', '')),
      now: clock.now,
    });
  };
  const budget = new Budget(db, settings, new BudgetMailer(settings), { now: clock.now });
  /** @type {{ level: string, message: string }[]} */
  const logs = [];
  const entries = await chainEntries();
  const router = new Router(entries, store, /** @type {Record<string, unknown>} */ (settings.get('limits', {})), budget, settings.aiMode(), {
    now: clock.now,
    log: (level, message) => logs.push({ level, message }),
  });
  /** PHP $yuzu->providers(): the entries in the order a chat tries them, as providers. */
  const providers = async () => ChainPlanner.order(await chainEntries(), /** @type {any} */ (settings.aiMode()), 'chat').map((e) => e.provider);
  return { settings, budget, router, transport, store, db, clock, base, chainEntries, providers, logs };
}

/**
 * Paid mode fully set up in host config: mode, budget and confirmation.
 * @param {string} [mode]
 * @param {Record<string, unknown>} [extra]
 */
function rv2PaidConfig(mode = 'paid_first', extra = {}) {
  return Settings.merge({ ai: { mode, paid_confirmed: true, budget: { monthly_usd: 5 } } }, extra);
}

/** @param {FakeTransport} t */
function rv2Hosts(t) {
  return t.requests.map((r) => r.url.includes('openai.com') ? 'openai' : (r.url.includes('groq') ? 'groq' : r.url));
}

/** @param {unknown} v */
const intvalOrString = (v) => phpIsNumeric(v) ? phpInt(v) : String(v);

test('yuzu wiring: default free_only is the v0.1 chain; paid entries listed but never called', async (t) => {
  const y = await rv2Yuzu(t);
  assert.equal(y.settings.aiMode(), 'free_only');
  const entries = await y.chainEntries();
  assert.deepEqual(Object.fromEntries(entries.map((e) => [e.slot(), e.billing])), { 'openai:gpt-5-nano': 'paid', 'groq:openai/gpt-oss-20b': 'free' });
  // The same providers and order v0.1's build() gave (free only)
  const v01 = await catalog().build([RV2_PAID, RV2_FREE], { groq: { key: 'k' }, openai: { key: 'k' } }, y.transport, false);
  assert.deepEqual((await y.providers()).map((p) => p.slot()), v01.map((p) => p.slot()));
  assert.equal(y.router.count(), 1);
  y.transport.push(200, FakeTransport.ok('free answer'));
  assert.equal((await y.router.generate(rv2Messages)).text, 'free answer');
  assert.deepEqual(rv2Hosts(y.transport), ['groq']);
  assert.equal(phpInt(await y.db.value('SELECT COUNT(*) FROM {ai_holds}')), 0);
});

/**
 * PHP rv2_yuzu() through the real Yuzu (N5): createYuzu with the chain [paid, free] and both keys.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} [config]
 */
async function rv2App(t, config = {}) {
  const transport = new FakeTransport();
  const made = await makeYuzu({
    keys: { groq: { key: 'groq-test-key' }, openai: { key: 'sk-test-openai-key' } },
    config: Settings.merge({ chain: [RV2_PAID, RV2_FREE] }, config),
  }, { t, runtime: { transport } });
  return { ...made, transport, yuzu: await made.yuzu() };
}

test('yuzu wiring: allow_paid true alone does not enable paid', async (t) => {
  let y = await rv2App(t, { allow_paid: true });
  assert.equal(y.yuzu.aiMode(), 'free_only');
  assert.equal(await y.yuzu.budget().paidAllowed(), false);
  y.transport.push(200, FakeTransport.ok('free answer'));
  await (await y.yuzu.router()).generate(rv2Messages);
  assert.deepEqual(rv2Hosts(y.transport), ['groq']);
  // With a paid mode but no budget or confirmation: still never called
  y = await rv2App(t, { allow_paid: true, ai: { mode: 'paid_only' } });
  assert.equal(y.yuzu.aiMode(), 'paid_only');
  const r = await (await y.yuzu.router()).generate(rv2Messages);
  assert.equal(r.error, 'budget');
  assert.deepEqual(y.transport.requests, []);
  // Said once (a month) per site, not on every request
  const count = () => y.runtime.logs.filter((l) => l.message.includes('allow_paid is replaced by ai.mode')).length;
  const said = count();
  assert.ok(said >= 1, 'the notice was logged');
  const again = createYuzu({ secret: TEST_SECRET, database: y.db, runtime: y.runtime, config: { allow_paid: true } });
  await (await again.scope()).router();
  assert.equal(count(), said, 'not again for the same site');
});

test('yuzu wiring: allow_paid false locks free_only', async (t) => {
  for (const lock of [false, 'false', 0]) {
    const y = await rv2Yuzu(t, rv2PaidConfig('paid_only', { allow_paid: lock }));
    assert.equal(y.settings.aiMode(), 'free_only', JSON.stringify(lock));
    assert.equal(y.router.mode(), 'free_only');
    y.transport.push(200, FakeTransport.ok('free answer'));
    assert.equal((await y.router.generate(rv2Messages)).text, 'free answer');
    assert.deepEqual(rv2Hosts(y.transport), ['groq']);
  }
  // Saved in the panel, a false locks too
  const y = await rv2Yuzu(t, rv2PaidConfig('paid_only'));
  await y.settings.save('allow_paid', false);
  assert.equal(y.settings.aiMode(), 'free_only');
});

test('yuzu wiring: a paid call runs only under a budget hold, settled after', async (t) => {
  const y = await rv2Yuzu(t, rv2PaidConfig('paid_first'));
  assert.equal(await y.budget.paidAllowed(), true);
  y.transport.push(200, { choices: [{ message: { content: 'paid answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 1000 } });
  const r = await y.router.generate(rv2Messages, 'chat', {}, new CallContext(3, 'AE', 'chat'));
  assert.equal(r.text, 'paid answer');
  assert.deepEqual(rv2Hosts(y.transport), ['openai']);
  const db = y.db;
  assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {ai_holds}')), 0, 'hold settled');
  const micros = new Price(0.05, 0.4, 'catalog').micros(1000, 1000);
  assert.equal(phpInt(await db.value('SELECT spent_micros FROM {ai_budget}')), micros);
  assert.equal(phpInt(await db.value('SELECT reserved_micros FROM {ai_budget}')), 0);
  assert.deepEqual(Object.values((await db.all('SELECT billing, cost_micros, conversation_id FROM {ai_usage}'))[0]).map(intvalOrString), ['paid', micros, 3]);
  // The paid request body carries no country either
  assert.ok(!JSON.stringify(y.transport.requests).toLowerCase().includes('country'));

  // Budget used up: no hold, no call; free answers in paid_first
  await db.run('UPDATE {ai_budget} SET spent_micros = 5000000');
  y.transport.requests = [];
  y.transport.push(200, FakeTransport.ok('free answer'));
  const y2 = await rv2Yuzu(t, {}, {
    base: y.base,
    transport: y.transport,
    keys: { groq: { key: 'g' }, openai: { key: 'sk-o' } },
    hostConfig: { chain: [RV2_PAID, RV2_FREE], ...rv2PaidConfig('paid_first') },
  });
  assert.equal((await y2.router.generate(rv2Messages)).text, 'free answer');
  assert.deepEqual(rv2Hosts(y.transport), ['groq']);
});

test('yuzu wiring: hooks for the panel', async (t) => {
  const { yuzu } = await rv2App(t, rv2PaidConfig('free_first', { ai: { custom: { label: 'Office AI' } } }));
  assert.ok((await yuzu.router()) === (await yuzu.router()), 'router is built once');
  assert.equal((await yuzu.router()).mode(), 'free_first');
  assert.ok(yuzu.budget() instanceof Budget);
  assert.ok(yuzu.budget() === yuzu.budget());
  assert.equal((await yuzu.budget().status()).state, 'ok');
  assert.ok(yuzu.modelLister() instanceof ModelLister);
  assert.ok(yuzu.endpointGuard() instanceof EndpointGuard);
  assert.deepEqual((await yuzu.router()).plan().map((e) => e.slot()), ['groq:openai/gpt-oss-20b', 'openai:gpt-5-nano']);
  const labels = await yuzu.enabledProviderLabels();
  assert.equal(labels.length, 2);
  assert.equal(String(/** @type {any} */ (yuzu.catalog().provider('openai')).label), labels[1]);
  // free_only: paid providers are not "enabled"
  const free = (await rv2App(t)).yuzu;
  assert.deepEqual(await free.enabledProviderLabels(), [String(/** @type {any} */ (free.catalog().provider('groq')).label)]);
  // paid_only: only paid
  const paidOnly = (await rv2App(t, rv2PaidConfig('paid_only'))).yuzu;
  assert.deepEqual(await paidOnly.enabledProviderLabels(), [String(/** @type {any} */ (paidOnly.catalog().provider('openai')).label)]);
  assert.deepEqual((await paidOnly.providers()).map((p) => p.slot()), ['openai:gpt-5-nano']);
});

test('yuzu wiring: credentials by catalog field list', async (t) => {
  // PHP putenv('YUZU_AZURE_ENDPOINT=...'): Node passes runtime.env to Settings
  const y = await rv2Yuzu(t, {}, {
    keys: { azure: { key: 'az-key', nope: 'x' }, groq: { key: 'g', account: 'not-a-field' } },
    env: { YUZU_AZURE_ENDPOINT: 'https://acme.openai.azure.com/' },
  });
  const creds = await y.settings.credentials(catalog().providerFields());
  assert.equal(creds.azure.key, 'az-key');
  assert.equal(creds.azure.endpoint, 'https://acme.openai.azure.com/');
  assert.equal('nope' in creds.azure, false);
  assert.equal('account' in creds.groq, false, 'only the catalog fields');
  // v0.1 form: a list of names reads key and account
  assert.deepEqual((await y.settings.credentials(['groq'])).groq, { key: 'g', account: 'not-a-field' });
});

test('yuzu wiring: cleanup sweeps stale holds', async (t) => {
  const y = await rv2Yuzu(t, rv2PaidConfig('paid_first', { limits: { total_timeout: 40 } }));
  const db = y.db;
  const nowMs = y.clock.now();
  const time = Math.floor(nowMs / 1000);
  const month = utcStamp(time).slice(0, 7);
  await db.insert('ai_budget', { month, spent_micros: 0, reserved_micros: 900, updated_at: dbNow(nowMs) });
  await db.insert('ai_holds', { month, slot: 'openai:gpt-5-nano', micros: 900, created_at: time - 600 });
  await db.insert('ai_holds', { month, slot: 'openai:gpt-5-nano', micros: 50, created_at: time });
  await db.run('UPDATE {ai_budget} SET reserved_micros = 950');
  // Yuzu::cleanup(): budget()->sweep(), then Store::cleanup() with the stale-hold age
  await y.budget.sweep();
  await y.store.cleanup(
    y.settings.int('retention.chat_days', 30),
    y.settings.int('retention.usage_days', 180),
    y.settings.int('retention.lead_days', 365),
    Math.max(1, y.settings.int('limits.total_timeout', 40)) + Budget.STALE_GRACE,
  );
  assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {ai_holds}')), 1, 'the fresh hold stays');
  assert.equal(phpInt(await db.value('SELECT spent_micros FROM {ai_budget}')), 900, 'stale hold counted as spent in full');
  assert.equal(phpInt(await db.value('SELECT reserved_micros FROM {ai_budget}')), 50);
});

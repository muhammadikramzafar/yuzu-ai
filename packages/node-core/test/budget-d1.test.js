// @ts-check
// The D1 budget path (spec/v0.3.md 7.5): one atomic batch() per reservation and per settlement,
// each step guarded by changes(). Runs on the in-process D1 stand-in (test/d1-fake.js) and on
// Miniflare's D1 (workerd, real SQLite). The pilot repeats the race against a real D1 database.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { disposeMiniflare, openDatabase } from './store-support.js';
import { TEST_SECRET } from './support.js';
import { fakeD1 } from './d1-fake.js';
import { d1 } from '../src/store/drivers/d1.js';
import { Budget } from '../src/ai/budget.js';
import { BudgetMailer } from '../src/ai/budget-mailer.js';
import { ChainEntry } from '../src/ai/chain-entry.js';
import { Hold } from '../src/ai/hold.js';
import { Price } from '../src/ai/price.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { Result } from '../src/providers/result.js';
import { Schema } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import { phpInt } from '../src/support/php.js';

after(disposeMiniflare);

/** @typedef {import('../src/store/database.js').Database} Database */

/**
 * @param {Database} db
 * @param {number} usd
 * @param {() => number} [now]
 */
async function budgetOn(db, usd, now) {
  const store = new Store(db, now ? { now } : {});
  const settings = await Settings.load(store, await Crypto.create(TEST_SECRET), {
    site: { name: 'D1 Site' },
    ai: { mode: 'paid_only', paid_confirmed: true, budget: { monthly_usd: usd, notify_email: 'owner@example.ae' } },
  });
  /** @type {string[]} */
  const mails = [];
  const mailer = new BudgetMailer(settings, async (_to, subject) => {
    mails.push(subject);
    return true;
  });
  return { budget: new Budget(db, settings, mailer, now ? { now } : {}), mails, store };
}

const entry = () => new ChainEntry({ slot: () => 'acme:m', provider: () => 'acme', model: () => 'm', generate: async () => new Result() }, 'paid', new Price(1, 2, 'owner'));

/** @param {number} input @param {number} output */
function ok(input, output) {
  const r = new Result();
  r.ok = true;
  r.status = 'ok';
  r.httpStatus = 200;
  r.inputTokens = input;
  r.outputTokens = output;
  return r;
}

/** @param {Database} db @param {string} sql */
const int = async (db, sql) => phpInt(await db.value(sql));

for (const kind of /** @type {const} */ (['d1-fake', 'miniflare'])) {
  test(`budget-d1 [${kind}]: two reservations racing for the last room: exactly one wins`, async () => {
    const o = await openDatabase(kind);
    try {
      await new Schema(o.db).migrate();
      const a = await budgetOn(o.db, 0.001);
      const b = await budgetOn(await o.reopen(), 0.001);
      const [x, y] = await Promise.all([a.budget.reserve(entry(), 100, 200), b.budget.reserve(entry(), 100, 200)]);
      assert.equal([x, y].filter((h) => h instanceof Hold).length, 1);
      assert.equal(await int(o.db, 'SELECT reserved_micros FROM {ai_budget}'), 525);
      assert.equal(a.mails.length + b.mails.length, 1, 'one stop email');
      assert.equal(await o.db.value('SELECT value FROM {state} WHERE name = ?', ['budget:stopped:' + (await a.budget.status()).month]), '1000', 'stop marker as text');
    } finally {
      await o.cleanup();
    }
  });

  test(`budget-d1 [${kind}]: 20 concurrent reservations never pass the budget`, async () => {
    const o = await openDatabase(kind);
    try {
      await new Schema(o.db).migrate();
      const a = await budgetOn(o.db, 0.00525); // 10 holds of 525 fit
      const b = await budgetOn(await o.reopen(), 0.00525);
      const got = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).budget.reserve(entry(), 100, 200)));
      const holds = got.filter((h) => h !== null);
      assert.equal(holds.length, 10);
      assert.equal(new Set(holds.map((h) => h.id)).size, 10);
      assert.equal(await int(o.db, 'SELECT COUNT(*) FROM {ai_holds}'), 10);
      assert.equal(await int(o.db, 'SELECT reserved_micros FROM {ai_budget}'), 5250);
      assert.equal((await a.budget.status()).state, 'stopped');
      assert.equal(a.mails.length + b.mails.length, 1);

      // Settling the same holds from both handles at once books each exactly once.
      await Promise.all(holds.flatMap((h) => [a.budget.settle(h, ok(100, 50), 200), b.budget.settle(h, ok(100, 50), 200)]));
      const s = await a.budget.status();
      assert.equal(s.spent_micros, 2000);
      assert.equal(s.reserved_micros, 0);
      const cost = await o.db.one('SELECT calls, input_tokens, output_tokens, cost_micros, estimated_calls FROM {ai_costs}');
      assert.deepEqual(['calls', 'input_tokens', 'output_tokens', 'cost_micros', 'estimated_calls'].map((k) => phpInt(cost?.[k])), [10, 1000, 500, 2000, 0]);
    } finally {
      await o.cleanup();
    }
  });

  test(`budget-d1 [${kind}]: sweep, warning and reopen work through batches`, async () => {
    const o = await openDatabase(kind);
    try {
      await new Schema(o.db).migrate();
      let now = Date.UTC(2026, 5, 15, 12, 0, 0);
      const { budget, mails } = await budgetOn(o.db, 0.002, () => now);
      const h = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
      now += 161_000;
      assert.equal(await budget.sweep(), 1);
      await budget.settle(h, ok(1, 1), 1);
      const s = await budget.status();
      assert.equal(s.spent_micros, 525, 'swept in full, the late settle is ignored');
      assert.equal(s.state, 'ok');
      const h2 = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
      await budget.settle(h2, ok(1, 1), 1100); // 1625 of 2000: 80% crossed
      assert.equal((await budget.status()).state, 'warning');
      assert.deepEqual(mails, ["[D1 Site] Yuzu: 80% of this month's AI budget used"]);
      assert.equal(await budget.reserve(entry(), 100, 200), null);
      assert.equal((await budget.status()).state, 'stopped');
      const est = await o.db.one('SELECT estimated_calls, calls FROM {ai_costs}');
      assert.deepEqual([phpInt(est?.estimated_calls), phpInt(est?.calls)], [1, 2]);
    } finally {
      await o.cleanup();
    }
  });
}

test('budget-d1 [d1-fake]: a reservation and a settlement are one batch each; a failing batch changes nothing', async () => {
  const binding = fakeD1();
  try {
    const db = d1(/** @type {any} */ (binding));
    await new Schema(db).migrate();
    const { budget } = await budgetOn(db, 1);
    await budget.reserve(entry(), 1, 1); // first call also sweeps
    const before = binding.stats();
    const h = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    const mid = binding.stats();
    assert.equal(mid.batches - before.batches, 1, 'one batch for the reservation');
    await budget.settle(h, ok(1, 1), 10);
    assert.equal(binding.stats().batches - mid.batches, 1, 'one batch for the settlement');
    // A batch that fails part-way rolls back completely
    binding.raw.exec('DROP TABLE yuzu_ai_costs');
    const h2 = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    await budget.settle(h2, ok(1, 1), 10);
    assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {ai_holds} WHERE id = ?', [h2.id])), 1, 'hold kept for the sweep');
    assert.equal(phpInt(await db.value('SELECT reserved_micros FROM {ai_budget}')), 525 + 4, 'the first small hold (4) and the unsettled one');
  } finally {
    binding.close();
  }
});

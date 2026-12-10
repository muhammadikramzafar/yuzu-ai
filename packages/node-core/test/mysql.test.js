// @ts-check
// Port of MysqlTest on MySQL/MariaDB (YUZU_TEST_MYSQL) and Postgres (YUZU_TEST_POSTGRES).
// The migration 4 → 5 and race tests of MysqlTest are in schema.test.js and budget.test.js (they
// run on every store); the search test ("accented and plain words are separate terms") is N3's,
// in index.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, skipReason } from './store-support.js';
import { TEST_SECRET } from './support.js';
import { Schema } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { Budget } from '../src/ai/budget.js';
import { BudgetMailer } from '../src/ai/budget-mailer.js';
import { ChainEntry } from '../src/ai/chain-entry.js';
import { CallContext } from '../src/ai/call-context.js';
import { Price } from '../src/ai/price.js';
import { Result } from '../src/providers/result.js';
import { dbNow } from '../src/store/database.js';
import { phpInt } from '../src/support/php.js';

const raceEntry = () => new ChainEntry({ slot: () => 'race:mock', provider: () => 'race', model: () => 'mock', generate: async () => new Result() }, 'paid', new Price(1, 2, 'owner'));

for (const kind of /** @type {const} */ (['mysql', 'postgres'])) {
  const skip = skipReason(kind) ?? false;

  test(`${kind}: all migrations run and can run again`, { skip }, async () => {
    const o = await openDatabase(kind);
    try {
      assert.equal(await new Schema(o.db).migrate(), Schema.VERSION);
      assert.equal(await new Schema(o.db).migrate(), Schema.VERSION);
      assert.equal(await new Schema(o.db).version(), Schema.VERSION);
    } finally {
      await o.cleanup();
    }
  });

  test(`${kind}: leads, conversations and settings round-trip`, { skip }, async () => {
    const o = await openDatabase(kind);
    try {
      await new Schema(o.db).migrate();
      const crypto = await Crypto.create(TEST_SECRET);
      const store = new Store(o.db);
      const settings = await Settings.load(store, crypto, {});
      await settings.save('site.name', 'متجر تجريبي');
      const conv = await store.createConversation('h', '/', 'ar');
      assert.equal(conv.token.length, 32);
      const again = await Settings.load(new Store(await o.reopen()), crypto, {});
      assert.equal(again.get('site.name'), 'متجر تجريبي');
      // 4-byte UTF-8 (utf8mb4) and a NUL-free round trip of every message field
      const id = await store.addMessage(conv.id, 'user', 'emoji 😀 and عربي', { page: '/ar/', links_json: '["https://x.ae/"]', no_info: true });
      const row = await o.db.one('SELECT content, page, links_json, no_info FROM {messages} WHERE id = ?', [id]);
      assert.deepEqual([row?.content, row?.page, row?.links_json, phpInt(row?.no_info)], ['emoji 😀 and عربي', '/ar/', '["https://x.ae/"]', 1]);
    } finally {
      await o.cleanup();
    }
  });

  test(`${kind}: settle, warning once, sweep, and the cost queries (strict GROUP BY)`, { skip }, async () => {
    const o = await openDatabase(kind);
    try {
      const db = o.db;
      await new Schema(db).migrate();
      // Strict GROUP BY: Postgres always; MySQL 8.4's default sql_mode has ONLY_FULL_GROUP_BY (CI job
      // mysql8). A per-session SET would only reach one connection of the pool.
      let now = Date.now();
      const store = new Store(db, { now: () => now });
      const settings = await Settings.load(store, await Crypto.create(TEST_SECRET), {
        ai: { mode: 'paid_only', paid_confirmed: true, budget: { monthly_usd: 0.01, notify_email: 'owner@example.ae' } },
      });
      /** @type {string[]} */
      const mails = [];
      const budget = new Budget(db, settings, new BudgetMailer(settings, async (_t, subject) => { mails.push(subject); return true; }), { now: () => now });
      const conv = await store.createConversation(null, '/', 'en');
      await store.addMessage(conv.id, 'user', 'Price of delivery?');

      const h1 = await budget.reserve(raceEntry(), 100, 200);
      const h2 = await budget.reserve(raceEntry(), 100, 200);
      assert.ok(h1 && h2);
      const r = new Result();
      r.ok = true;
      r.status = 'ok';
      r.httpStatus = 200;
      r.inputTokens = 100;
      r.outputTokens = 50;
      r.provider = 'race';
      r.model = 'mock';
      await budget.settle(h1, r, 8000);
      await budget.settle(h2, r, 500);
      await budget.settle(h2, r, 500); // already settled: ignored
      const s = await budget.status();
      assert.equal(s.spent_micros, 8500);
      assert.equal(s.reserved_micros, 0);
      assert.equal(s.state, 'warning');
      assert.equal(mails.length, 1);
      const row = await db.one('SELECT * FROM {ai_costs}');
      assert.deepEqual(['calls', 'input_tokens', 'output_tokens', 'cost_micros'].map((k) => phpInt(row?.[k])), [2, 200, 100, 8500]);

      await budget.reserve(raceEntry(), 100, 200);
      await db.run('UPDATE {ai_holds} SET created_at = ?', [Math.floor(now / 1000) - 3600]);
      assert.equal(await budget.sweep(), 1);
      assert.equal((await budget.status()).spent_micros, 9025);

      r.costMicros = 8000;
      r.billing = 'paid';
      await store.logUsage(r, 'chat', false, new CallContext(conv.id, null, 'chat'));
      r.costMicros = 500;
      await store.logUsage(r, 'translate', false, new CallContext(conv.id, null, 'chat'));
      const since = dbNow(now, -3600);
      assert.equal((await store.costByDay(since))[0].cost_micros, 8500);
      assert.deepEqual(await store.costByProvider(since), [{ provider: 'race', model: 'mock', billing: 'paid', cost_micros: 8500, estimated: 0 }]);
      assert.equal((await store.usageByProvider(since))[0].cost_micros, 8500);
      assert.equal((await store.usageByDay(since))[0].calls, 2);
      const costs = await store.conversationCosts(since);
      assert.equal(costs.conversations, 1);
      assert.equal(costs.top[0].first_question, 'Price of delivery?');
      assert.equal(costs.top[0].calls, 2);
      assert.deepEqual((await store.monthCosts((await budget.status()).month)).map((m) => [m.provider, m.model, m.calls]), [['race', 'mock', 3]]);
      assert.equal((await store.activitySince(since)).chat_answers, 1);
      assert.equal((await store.unanswered(since)).length, 0);
      assert.equal((await store.conversations(0, 10, 'delivery')).total, 1);
      assert.equal((await store.cleanup(30, 180)).length, 4);
    } finally {
      await o.cleanup();
    }
  });
}

// @ts-check
/**
 * Long-input tests (spec/v0.3.md 7.3): VARCHAR(n) counts characters on Postgres and MySQL
 * (utf8mb4) and errors or cuts where SQLite stores anything, so every field PHP truncates with
 * mb_substr before writing is truncated the same way in Node: by code points, not bytes or
 * UTF-16 units. Inputs mix ASCII, Arabic (with harakat, i.e. combining marks) and emoji (4 bytes,
 * 2 UTF-16 units), so a byte or UTF-16 cut would give a different value.
 *
 * Store: addMessage model (120), logUsage provider (40) / model (120) / error (255), setState and
 * hit name (190), addFact / createFact topic (190). Budget: slot (170), splitSlot provider (40) /
 * model (120), on settle() and on settleStale().
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/store.js';
import { Schema } from '../src/store/schema.js';
import { Result } from '../src/providers/result.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { Budget } from '../src/ai/budget.js';
import { BudgetMailer } from '../src/ai/budget-mailer.js';
import { ChainEntry } from '../src/ai/chain-entry.js';
import { Price } from '../src/ai/price.js';
import { dbNow } from '../src/store/database.js';
import { phpInt } from '../src/support/php.js';
import { ALL_KINDS, disposeMiniflare, openDatabase, skipReason } from './store-support.js';
import { TEST_SECRET } from './support.js';

/** @typedef {import('./store-support.js').StoreKind} StoreKind */

after(disposeMiniflare);

/**
 * `n` code points cycling through `unit` (emoji count as one).
 * @param {string} unit
 * @param {number} n
 */
function long(unit, n) {
  const cps = Array.from(unit);
  return Array.from({ length: n }, (_, i) => cps[i % cps.length]).join('');
}

/** Code points of a string. @param {string} s */
const cpLength = (s) => Array.from(s).length;

/** PHP mb_substr($s, 0, $n). @param {string} s @param {number} n */
const mbHead = (s, n) => Array.from(s).slice(0, n).join('');

const MIXED = 'aمَ😀'; // a, meem, fatha (combining), grinning face
const ARABIC = 'مَرْحَبًا'; // marhaban, with harakat
const EMOJI = '😀👍🏽🇦🇪'; // face, thumbs up + skin tone, flag (two regional indicators)

/**
 * The stored value is exactly PHP's mb_substr($input, 0, $n).
 * @param {unknown} stored
 * @param {string} input
 * @param {number} n
 * @param {string} what
 */
function assertTruncated(stored, input, n, what) {
  assert.strictEqual(typeof stored, 'string', what + ': stored as a string');
  const s = /** @type {string} */ (stored);
  assert.ok(cpLength(input) > n, what + ': the input is longer than the limit');
  assert.strictEqual(cpLength(s), n, what + ': ' + n + ' code points stored');
  assert.strictEqual(s, mbHead(input, n), what + ': the first ' + n + ' code points');
  assert.ok(s.isWellFormed(), what + ': no lone surrogate');
  // Multi-byte input: a byte- or UTF-16-based cut would not give the same value.
  assert.ok(Buffer.byteLength(s, 'utf8') > n, what + ': more bytes than characters');
  assert.notStrictEqual(s, input.slice(0, n), what + ': not a UTF-16 cut');
}

/**
 * A migrated store on a fresh database of `kind`, with a fixed clock.
 * @param {StoreKind} kind
 */
async function limitsStore(kind) {
  const nowMs = Date.now();
  const { db, cleanup } = await openDatabase(kind);
  await new Schema(db).migrate();
  return { store: new Store(db, { now: () => nowMs }), db, nowMs, cleanup };
}

/**
 * One test per store kind.
 * @param {string} name
 * @param {(t: Awaited<ReturnType<typeof limitsStore>>) => Promise<void>} fn
 */
function storeTest(name, fn) {
  for (const kind of ALL_KINDS) {
    test(name + ' [' + kind + ']', { skip: skipReason(kind) ?? false }, async () => {
      const t = await limitsStore(kind);
      try {
        await fn(t);
      } finally {
        await t.cleanup();
      }
    });
  }
}

storeTest('store limits: addMessage model is cut to 120 characters', async ({ store, db }) => {
  const conv = phpInt((await store.createConversation(null, '/', 'ar')).id);
  const model = long(EMOJI + ARABIC, 300);
  const id = await store.addMessage(conv, 'assistant', ARABIC, { provider: 'openai', model });
  assertTruncated(await db.value('SELECT model FROM {messages} WHERE id = ?', [id]), model, 120, 'messages.model');
  // Exactly 120 characters stay whole; no model stays NULL.
  const exact = long(MIXED, 120);
  const id2 = await store.addMessage(conv, 'assistant', 'x', { model: exact });
  assert.strictEqual(await db.value('SELECT model FROM {messages} WHERE id = ?', [id2]), exact);
  const id3 = await store.addMessage(conv, 'user', 'y');
  assert.strictEqual(await db.value('SELECT model FROM {messages} WHERE id = ?', [id3]), null);
});

storeTest('store limits: logUsage provider 40, model 120, error 255 characters', async ({ store, db }) => {
  const r = new Result();
  r.status = 'server_error';
  r.provider = long(EMOJI + 'p', 100);
  r.model = long(ARABIC + '😀', 400);
  r.error = long(MIXED + ' خطأ ', 1000);
  await store.logUsage(r, 'chat', false);
  const row = /** @type {Record<string, unknown>} */ (await db.one('SELECT provider, model, error FROM {ai_usage}'));
  assertTruncated(row.provider, r.provider, 40, 'ai_usage.provider');
  assertTruncated(row.model, r.model, 120, 'ai_usage.model');
  assertTruncated(row.error, r.error, 255, 'ai_usage.error');
  // The cut row is found again by its cut slot.
  const ok = new Result();
  ok.status = 'ok';
  ok.provider = r.provider;
  ok.model = r.model;
  await store.logUsage(ok, 'chat', false);
  assert.strictEqual(await store.successfulCallsSince(mbHead(r.provider, 40), mbHead(r.model, 120), '2000-01-01 00:00:00'), 1);
  // Exact lengths stay whole; no error stays NULL.
  const exact = new Result();
  exact.provider = long(EMOJI, 40);
  exact.model = long(ARABIC, 120);
  await store.logUsage(exact, 'chat', false);
  const last = /** @type {Record<string, unknown>} */ (await db.one('SELECT provider, model, error FROM {ai_usage} ORDER BY id DESC LIMIT 1'));
  assert.deepStrictEqual([last.provider, last.model, last.error], [exact.provider, exact.model, null]);
});

storeTest('store limits: setState name is cut to 190 characters', async ({ store, db }) => {
  const name = 'cooldown:' + long(ARABIC + EMOJI, 400);
  await store.setState(name, 'v1', 60);
  assertTruncated(await db.value('SELECT name FROM {state}'), name, 190, 'state.name');
  assert.strictEqual(await store.state(mbHead(name, 190)), 'v1');
  // Same 190-character head: the same row (replace by primary key).
  await store.setState(mbHead(name, 190) + 'other tail', 'v2', 60);
  assert.strictEqual(phpInt(await db.value('SELECT COUNT(*) FROM {state}')), 1);
  assert.strictEqual(await store.state(mbHead(name, 190)), 'v2');
});

storeTest('store limits: hit and unhit name is cut to 190 characters', async ({ store, db }) => {
  const name = 'rate:' + long(EMOJI + MIXED, 500);
  assert.strictEqual(await store.hit(name, 60), 1);
  assert.strictEqual(await store.hit(name, 60), 2);
  assertTruncated(await db.value('SELECT name FROM {state}'), name, 190, 'state.name (hit)');
  assert.strictEqual(await db.value('SELECT value FROM {state}'), '2');
  await store.unhit(name);
  assert.strictEqual(await store.state(mbHead(name, 190)), '1');
});

storeTest('store limits: addFact and createFact topic are cut to 190 characters', async ({ store, db }) => {
  const topic = long('Delivery توصيل 🚚 ', 400);
  const a = await store.addFact(topic, ARABIC, 'ar');
  assertTruncated(await db.value('SELECT topic FROM {facts} WHERE id = ?', [a]), topic, 190, 'facts.topic (addFact)');
  const topic2 = long(EMOJI + ARABIC, 191);
  const b = await store.createFact({ topic: topic2, fact: 'x', lang: 'en', url: null, always: false, active: true });
  assertTruncated(await db.value('SELECT topic FROM {facts} WHERE id = ?', [b]), topic2, 190, 'facts.topic (createFact)');
  assert.strictEqual(/** @type {any} */ (await store.fact(b)).topic, mbHead(topic2, 190));
});

/**
 * A paid Budget over the store, and a paid chain entry whose slot is "provider:model".
 * Provider 45 characters, model 200: the slot (246) is cut to 170, leaving a 124-character model,
 * which splitSlot() cuts to 120; the provider is cut to 40.
 * @param {Store} store
 * @param {number} nowMs
 */
async function paidBudget(store, nowMs) {
  const crypto = await Crypto.create(TEST_SECRET);
  const settings = await Settings.load(store, crypto, { ai: { mode: 'paid_only', paid_confirmed: true, budget: { monthly_usd: 1 } } });
  const budget = new Budget(store.db(), settings, new BudgetMailer(settings), { now: () => nowMs });
  const provider = long('p😀م', 45);
  const model = long('مَ😀x', 200);
  const p = {
    slot: () => provider + ':' + model,
    provider,
    model,
    generate: async () => new Result(),
  };
  const entry = new ChainEntry(/** @type {any} */ (p), 'paid', new Price(1, 2, 'owner'));
  return { budget, entry, provider, model, slot: provider + ':' + model };
}

storeTest('store limits: Budget slot 170, settled provider 40 and model 120 characters', async ({ store, db, nowMs }) => {
  const { budget, entry, provider, model, slot } = await paidBudget(store, nowMs);
  assert.strictEqual(await budget.paidAllowed(), true);
  const hold = await budget.reserve(entry, 100, 100);
  assert.ok(hold !== null, 'a hold is taken');
  assertTruncated(hold.slot, slot, 170, 'Hold.slot');
  assertTruncated(await db.value('SELECT slot FROM {ai_holds} WHERE id = ?', [hold.id]), slot, 170, 'ai_holds.slot');
  const r = new Result();
  r.ok = true;
  r.status = 'ok';
  r.inputTokens = 100;
  r.outputTokens = 50;
  await budget.settle(hold, r, 7);
  assert.strictEqual(phpInt(await db.value('SELECT COUNT(*) FROM {ai_holds}')), 0, 'the hold is settled');
  const rows = await db.all('SELECT provider, model, calls, cost_micros FROM {ai_costs}');
  assert.strictEqual(rows.length, 1);
  assertTruncated(rows[0].provider, provider, 40, 'ai_costs.provider (settle)');
  assertTruncated(rows[0].model, model, 120, 'ai_costs.model (settle)');
  assert.deepStrictEqual([phpInt(rows[0].calls), phpInt(rows[0].cost_micros)], [1, 7]);
});

storeTest('store limits: Budget.settleStale splits a cut slot into provider 40 and model 120 characters', async ({ store, db, nowMs }) => {
  const { budget, entry, provider, model } = await paidBudget(store, nowMs);
  const hold = await budget.reserve(entry, 10, 10);
  assert.ok(hold !== null, 'a hold is taken');
  const unix = Math.floor(nowMs / 1000);
  assert.strictEqual(await Budget.settleStale(db, unix + 1, dbNow(nowMs)), 1);
  const rows = await db.all('SELECT provider, model, cost_micros, estimated_calls FROM {ai_costs}');
  assert.strictEqual(rows.length, 1);
  assertTruncated(rows[0].provider, provider, 40, 'ai_costs.provider (sweep)');
  assertTruncated(rows[0].model, model, 120, 'ai_costs.model (sweep)');
  assert.deepStrictEqual([phpInt(rows[0].cost_micros), phpInt(rows[0].estimated_calls)], [hold.micros, 1]);
});

// @ts-check
// Port of BudgetTest (spec/v0.2.md 3.6 and 3.7, spec/v0.3.md 7.5) on every store: SQLite
// (node:sqlite or better-sqlite3), the D1 stand-in, MySQL and Postgres. Price: $1 per 1M input,
// $2 per 1M output, so a reservation for 100 input tokens and 200 output tokens is
// ceil(100 × 1.25) + 200 × 2 = 525 micro-dollars.
//
// Concurrency: reservations racing on two connections in this process, and on SQLite and MySQL
// together with PHP processes reserving from the same database at the same time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crossCoreSkip, openDatabase, php, phpSpec, skipReason } from './store-support.js';
import { TEST_SECRET } from './support.js';
import { Budget } from '../src/ai/budget.js';
import { BudgetMailer } from '../src/ai/budget-mailer.js';
import { NoPaidGate } from '../src/ai/budget-gate.js';
import { ChainEntry } from '../src/ai/chain-entry.js';
import { Hold } from '../src/ai/hold.js';
import { Price } from '../src/ai/price.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { Result } from '../src/providers/result.js';
import { Schema } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import { phpInt } from '../src/support/php.js';

/** @typedef {import('../src/store/database.js').Database} Database */
/** @typedef {import('./store-support.js').StoreKind} StoreKind */

const KINDS = /** @type {StoreKind[]} */ (['sqlite', 'd1-fake', 'mysql', 'postgres']);
const BUDGET_PANEL_HOST = { ai: { mode: 'paid_only', budget: { notify_email: 'owner@example.ae' } } };

/** @type {Promise<Crypto>|null} */
let cryptoP = null;
const crypto = () => (cryptoP ??= Crypto.create(TEST_SECRET));

/**
 * A Budget on `db` with recorded emails (BudgetTest's budget_env()).
 * @param {Database} db
 * @param {Record<string, unknown>} [host] merged over a paid_only setup with host-set confirmation and a $1 budget
 * @param {Record<string, unknown>} [panel] settings saved as if from the panel (dotted path => value)
 * @param {(() => number)|null} [clock] epoch ms
 * @param {boolean} [defaults]
 */
async function budgetEnv(db, host = {}, panel = {}, clock = null, defaults = true) {
  const base = defaults ? { ai: { mode: 'paid_only', paid_confirmed: true, budget: { monthly_usd: 1, notify_email: 'owner@example.ae' } } } : {};
  const config = Settings.merge(Settings.merge({ site: { name: 'Test Site' } }, base), host);
  const store = new Store(db, clock ? { now: clock } : {});
  for (const [path, value] of Object.entries(panel)) {
    await store.saveSetting(path, JSON.stringify(value));
  }
  const settings = await Settings.load(store, await crypto(), /** @type {Record<string, unknown>} */ (config));
  /** @type {{ to: string, subject: string, body: string, headers: Record<string, string> }[]} */
  const mails = [];
  const mailer = new BudgetMailer(settings, async (to, subject, body, headers) => {
    mails.push({ to, subject, body, headers });
    return true;
  });
  /** @type {string[]} */
  const logs = [];
  const budget = new Budget(db, settings, mailer, { ...(clock ? { now: clock } : {}), log: (_l, m) => { logs.push(m); } });
  return { budget, db, mails, settings, store, logs };
}

/** @param {string} name */
function entry(name = 'acme', input = 1.0, output = 2.0) {
  const provider = { slot: () => name + ':m', provider: () => name, model: () => 'm', generate: async () => new Result() };
  return new ChainEntry(provider, 'paid', new Price(input, output, 'owner'));
}

/**
 * @param {number|null} input
 * @param {number|null} output
 * @param {number} [http]
 */
function result(input, output, http = 200) {
  const r = new Result();
  r.ok = http === 200;
  r.status = http === 200 ? 'ok' : 'server_error';
  r.httpStatus = http;
  r.inputTokens = input;
  r.outputTokens = output;
  r.provider = 'acme';
  r.model = 'm';
  r.text = 'answer';
  return r;
}

/** @param {number} y @param {number} mo @param {number} d @param {number} h @param {number} mi @param {number} s */
const utc = (y, mo, d, h, mi, s) => Date.UTC(y, mo - 1, d, h, mi, s);

/** The current UTC month (BudgetTest uses real time). */
const thisMonth = () => new Date().toISOString().slice(0, 7);

/** @param {StoreKind} kind */
async function migrated(kind) {
  const opened = await openDatabase(kind);
  await new Schema(opened.db).migrate();
  return opened;
}

/** @param {Database} db @param {string} sql @param {unknown[]} [params] */
const int = async (db, sql, params = []) => phpInt(await db.value(sql, params));

for (const kind of KINDS) {
  const skip = skipReason(kind) ?? false;
  /** @param {string} name @param {(o: Awaited<ReturnType<typeof migrated>>) => Promise<void>} fn */
  const t = (name, fn) => test(`${name} [${kind}]`, { skip }, async () => {
    const o = await migrated(kind);
    try {
      await fn(o);
    } finally {
      await o.cleanup();
    }
  });

  t('budget: reserve within budget returns a hold and raises reserved', async ({ db }) => {
    const { budget } = await budgetEnv(db);
    const hold = await budget.reserve(entry(), 100, 200);
    assert.ok(hold instanceof Hold);
    assert.equal(hold.micros, 525);
    assert.equal(hold.slot, 'acme:m');
    assert.equal(hold.month, thisMonth());
    const s = await budget.status();
    assert.equal(s.reserved_micros, 525);
    assert.equal(s.spent_micros, 0);
    assert.equal(s.budget_micros, 1_000_000);
    assert.equal(s.state, 'ok');
    assert.equal(await int(db, 'SELECT COUNT(*) FROM {ai_holds}'), 1);
  });

  t('budget: reserve refused when spent + reserved + hold > budget', async ({ db, reopen }) => {
    const { budget } = await budgetEnv(db, { ai: { budget: { monthly_usd: 0.001 } } });
    assert.ok((await budget.reserve(entry(), 100, 200)) instanceof Hold);
    assert.equal(await budget.reserve(entry(), 100, 200), null, '525 + 525 > 1000');
    assert.equal((await budget.status()).reserved_micros, 525, 'a refused reservation takes nothing');
    assert.equal(await int(db, 'SELECT COUNT(*) FROM {ai_holds}'), 1);
    assert.equal((await budget.status()).state, 'stopped');
    await db.run('DELETE FROM {ai_budget}');
    await db.run('DELETE FROM {ai_holds}');
    const { budget: b2 } = await budgetEnv(await reopen(), { ai: { budget: { monthly_usd: 0.000525 } } });
    assert.ok((await b2.reserve(entry(), 100, 200)) instanceof Hold, 'spent + reserved + hold == budget is allowed');
  });

  t('budget: settle moves hold to spent and writes ai_costs', async ({ db }) => {
    const { budget } = await budgetEnv(db);
    const hold = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    await budget.settle(hold, result(100, 50), 200);
    const s = await budget.status();
    assert.equal(s.spent_micros, 200);
    assert.equal(s.reserved_micros, 0);
    assert.equal(await int(db, 'SELECT COUNT(*) FROM {ai_holds}'), 0);
    let row = await db.one('SELECT * FROM {ai_costs}');
    assert.deepEqual([row?.month, row?.provider, row?.model, ...['calls', 'input_tokens', 'output_tokens', 'cost_micros', 'estimated_calls'].map((k) => phpInt(row?.[k]))],
      [thisMonth(), 'acme', 'm', 1, 100, 50, 200, 0]);
    const hold2 = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    const est = result(null, null);
    est.tokensEstimated = true;
    await budget.settle(hold2, est, 900);
    assert.equal((await budget.status()).spent_micros, 1100);
    row = await db.one('SELECT * FROM {ai_costs}');
    assert.equal(phpInt(row?.calls), 2);
    assert.equal(phpInt(row?.cost_micros), 1100);
    assert.equal(phpInt(row?.estimated_calls), 1);
  });

  t('budget: settle twice or after sweep does nothing (no double count)', async ({ db }) => {
    let now = utc(2026, 6, 15, 12, 0, 0);
    const { budget } = await budgetEnv(db, {}, {}, () => now);
    const hold = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    now += (40 + 121) * 1000;
    assert.equal(await budget.sweep(), 1);
    assert.equal((await budget.status()).spent_micros, 525);
    await budget.settle(hold, result(10, 10), 30);
    await budget.settle(hold, result(10, 10), 30);
    assert.equal((await budget.status()).spent_micros, 525);
    assert.equal((await budget.status()).reserved_micros, 0);
    assert.equal(await int(db, 'SELECT calls FROM {ai_costs}'), 1);
  });

  t('budget: stale hold swept as full spend (from reserve, at most once a minute, and from cleanup)', async ({ db }) => {
    let now = utc(2026, 6, 15, 12, 0, 0);
    const { budget, store } = await budgetEnv(db, {}, {}, () => now);
    await budget.reserve(entry(), 100, 200);
    now += 100_000;
    await budget.reserve(entry(), 100, 200);
    assert.equal(await int(db, 'SELECT COUNT(*) FROM {ai_holds}'), 2);
    now += 61_000;
    await budget.reserve(entry(), 100, 200);
    assert.equal(await int(db, 'SELECT COUNT(*) FROM {ai_holds}'), 2, 'the stale one was swept');
    assert.equal((await budget.status()).spent_micros, 525);
    assert.equal((await budget.status()).reserved_micros, 1050);
    const row = await db.one('SELECT * FROM {ai_costs}');
    assert.equal(phpInt(row?.estimated_calls), 1);
    assert.equal(phpInt(row?.input_tokens), 0);

    // Store.cleanup() settles stale holds too (no email from there).
    now += 3600_000;
    await store.cleanup(30, 180, 365, 160);
    assert.equal(await int(db, 'SELECT COUNT(*) FROM {ai_holds}'), 0);
    assert.equal(phpInt((await db.one("SELECT spent_micros FROM {ai_budget} WHERE month = '2026-06'"))?.spent_micros), 525 * 3);
  });

  t('budget: stop email sent once when first refused', async ({ db }) => {
    const { budget, mails } = await budgetEnv(db, { ai: { budget: { monthly_usd: 0.001 } } });
    await budget.reserve(entry(), 100, 200);
    assert.equal(await budget.reserve(entry(), 100, 200), null);
    assert.equal(await budget.reserve(entry(), 1, 1), null, 'stopped for the month, even for a call that would fit');
    assert.equal(await budget.reserve(entry(), 100, 200), null);
    assert.equal(mails.length, 1);
    const resets = new Date((await budget.status()).resets_at.replace(' ', 'T') + 'Z');
    const month = resets.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' });
    assert.equal(mails[0].subject, `[Test Site] Yuzu: paid AI paused until ${resets.getUTCDate()} ${month} ${resets.getUTCFullYear()}, 00:00 UTC`);
    assert.equal(mails[0].to, 'owner@example.ae');
    assert.equal(mails[0].headers['Content-Type'], 'text/plain; charset=UTF-8');
  });

  t('budget: stop email text follows the mode; no recipient means panel only', async ({ db, reopen }) => {
    const { budget: b1, mails: m1 } = await budgetEnv(db, { ai: { mode: 'paid_only', budget: { monthly_usd: 0.0001 } } });
    await b1.reserve(entry(), 100, 200);
    assert.match(m1[0].body, /busy/);
    await db.run('DELETE FROM {ai_budget}');
    const { budget: b2, mails: m2 } = await budgetEnv(await reopen(), { ai: { mode: 'free_first', budget: { monthly_usd: 0.0001, notify_email: '' } } });
    await b2.reserve(entry(), 100, 200);
    assert.equal(m2.length, 0, 'no ai.budget.notify_email and no leads.notify_email');
    assert.equal((await b2.status()).state, 'stopped');
    await db.run('DELETE FROM {ai_budget}');
    const { budget: b3, mails: m3 } = await budgetEnv(await reopen(), { leads: { notify_email: 'leads@example.ae' }, ai: { mode: 'free_first', budget: { monthly_usd: 0.0001, notify_email: '' } } });
    await b3.reserve(entry(), 100, 200);
    assert.equal(m3[0].to, 'leads@example.ae');
    assert.match(m3[0].body, /falls back to the free models/);
  });

  t('budget: raising the budget reopens; lowering does not', async ({ db }) => {
    const panel = { 'ai.budget.monthly_usd': 0.001, 'ai.paid_confirmed': true, 'ai.paid_confirmed_budget': 0.001 };
    const { budget, settings } = await budgetEnv(db, BUDGET_PANEL_HOST, panel, null, false);
    assert.equal(await budget.paidAllowed(), true);
    const h = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    await budget.settle(h, result(1, 1), 900);
    assert.equal(await budget.reserve(entry(), 100, 200), null);
    assert.equal((await budget.status()).state, 'stopped');

    await settings.save('ai.budget.monthly_usd', 0.0005);
    await budget.reopen();
    assert.equal((await budget.status()).state, 'stopped');
    assert.notEqual((await budget.status()).stopped_at, null);

    await settings.save('ai.budget.monthly_usd', 0.005);
    await settings.save('ai.paid_confirmed_budget', 0.005);
    await budget.reopen();
    const s = await budget.status();
    assert.equal(s.stopped_at, null);
    assert.equal(s.warned_at, null);
    assert.equal(s.state, 'ok');
    assert.ok((await budget.reserve(entry(), 100, 200)) instanceof Hold);
  });

  t('budget: a budget raised in host config reopens on the next reservation', async ({ db, reopen }) => {
    const { budget: low, mails } = await budgetEnv(db, { ai: { budget: { monthly_usd: 0.001 } } });
    await low.reserve(entry(), 100, 200);
    assert.equal(await low.reserve(entry(), 100, 200), null);
    const { budget: same } = await budgetEnv(await reopen(), { ai: { budget: { monthly_usd: 0.001 } } });
    assert.equal(await same.reserve(entry(), 1, 1), null, 'same budget: stays stopped');
    const { budget: high } = await budgetEnv(await reopen(), { ai: { budget: { monthly_usd: 0.002 } } });
    assert.ok((await high.reserve(entry(), 100, 200)) instanceof Hold);
    assert.equal(mails.length, 1);
  });

  t('budget: month rollover: a hold from last month settles into last month', async ({ db }) => {
    let now = utc(2026, 11, 30, 23, 59, 30);
    const { budget } = await budgetEnv(db, {}, {}, () => now);
    const hold = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    assert.equal(hold.month, '2026-11');
    now += 60_000;
    await budget.settle(hold, result(100, 50), 200);
    const nov = await db.one('SELECT * FROM {ai_budget} WHERE month = ?', ['2026-11']);
    assert.equal(phpInt(nov?.spent_micros), 200);
    assert.equal(phpInt(nov?.reserved_micros), 0);
    const s = await budget.status();
    assert.equal(s.month, '2026-12');
    assert.equal(s.spent_micros, 0);
    assert.equal(s.resets_at, '2027-01-01 00:00:00');
    assert.equal(await db.value('SELECT month FROM {ai_costs}'), '2026-11');
    now = utc(2026, 11, 30, 23, 30, 0);
    assert.equal((await budget.status()).month, '2026-11');
    assert.equal((await budget.status()).resets_at, '2026-12-01 00:00:00');
  });

  t('budget: paidAllowed false for: free_only, budget 0, no confirmation, confirmation for a lower budget, host allow_paid false', async ({ db }) => {
    /** @type {[string, Record<string, unknown>, Record<string, unknown>][]} */
    const cases = [
      ['free_only', { ai: { mode: 'free_only' } }, {}],
      ['unknown mode', { ai: { mode: 'everything' } }, {}],
      ['budget 0', { ai: { budget: { monthly_usd: 0 } } }, {}],
      ['budget negative', { ai: { budget: { monthly_usd: -5 } } }, {}],
      ['budget not a number', { ai: { budget: { monthly_usd: 'lots' } } }, {}],
      ['no confirmation', { ai: { paid_confirmed: false } }, {}],
      ['confirmation not strictly true', { ai: { paid_confirmed: 'yes' } }, {}],
      ['confirmation for a lower budget', BUDGET_PANEL_HOST, { 'ai.budget.monthly_usd': 1, 'ai.paid_confirmed': true, 'ai.paid_confirmed_budget': 0.5 }],
      ['panel confirmation without a confirmed budget', BUDGET_PANEL_HOST, { 'ai.budget.monthly_usd': 1, 'ai.paid_confirmed': true }],
      ['host allow_paid false', { allow_paid: false }, {}],
      ['host allow_paid not true', { allow_paid: 'false' }, {}],
    ];
    for (const [name, host, panel] of cases) {
      await db.run('DELETE FROM {settings}');
      const { budget } = await budgetEnv(db, host, panel, null, host !== BUDGET_PANEL_HOST);
      assert.equal(await budget.paidAllowed(), false, name);
      assert.equal(await budget.reserve(entry(), 1, 1), null, name + ': no hold');
      assert.equal(await int(db, 'SELECT COUNT(*) FROM {ai_holds}'), 0, name + ': no hold row');
      if (!name.includes('confirm')) {
        assert.equal((await budget.status()).state, 'off', name + ': state');
      }
    }
  });

  t('budget: paidAllowed true with host-set paid_confirmed, or a panel confirmation covering the budget', async ({ db }) => {
    assert.equal(await (await budgetEnv(db)).budget.paidAllowed(), true);
    assert.equal(await (await budgetEnv(db, { ai: { paid_confirmed_budget: 0.01 } })).budget.paidAllowed(), true, 'host-set confirmation does not need the confirmed budget');
    await db.run('DELETE FROM {settings}');
    assert.equal(await (await budgetEnv(db, BUDGET_PANEL_HOST, { 'ai.budget.monthly_usd': 1, 'ai.paid_confirmed': true, 'ai.paid_confirmed_budget': 1 }, null, false)).budget.paidAllowed(), true);
    await db.run('DELETE FROM {settings}');
    assert.equal(await (await budgetEnv(db, BUDGET_PANEL_HOST, { 'ai.budget.monthly_usd': 1, 'ai.paid_confirmed': true, 'ai.paid_confirmed_budget': 2 }, null, false)).budget.paidAllowed(), true, 'confirmed for more than the budget');
    await db.run('DELETE FROM {settings}');
    assert.equal(await (await budgetEnv(db, { allow_paid: true })).budget.paidAllowed(), true, 'allow_paid true does nothing on its own');
    for (const mode of ['free_first', 'paid_first', 'paid_only']) {
      assert.equal(await (await budgetEnv(db, { ai: { mode } })).budget.paidAllowed(), true, mode);
    }
    // numeric strings count as numbers, as PHP's is_numeric
    assert.equal((await budgetEnv(db, { ai: { budget: { monthly_usd: ' 2.5 ' } } })).budget.budgetMicros(), 2_500_000);
  });

  t('budget: free entries are never reserved; status shape matches NoPaidGate', async ({ db }) => {
    const { budget } = await budgetEnv(db);
    const free = new ChainEntry({ slot: () => 'free:m', provider: () => 'free', model: () => 'm', generate: async () => new Result() });
    assert.equal(await budget.reserve(free, 10, 10), null);
    const s = await budget.status();
    assert.deepEqual(Object.keys(s), Object.keys(await new NoPaidGate().status()));
    assert.match(s.resets_at, /^\d{4}-\d{2}-01 00:00:00$/);
    const { budget: off } = await budgetEnv(db, { ai: { mode: 'free_only' } });
    assert.equal((await off.status()).state, 'off');
  });

  t('budget: 80% warning sent once, even with two settles crossing it', async ({ db, reopen }) => {
    const host = { ai: { budget: { monthly_usd: 0.01 } } };
    const a = await budgetEnv(db, host);
    const b = await budgetEnv(await reopen(), host);
    const h1 = /** @type {Hold} */ (await a.budget.reserve(entry(), 100, 200));
    const h2 = /** @type {Hold} */ (await b.budget.reserve(entry(), 100, 200));
    const h3 = /** @type {Hold} */ (await a.budget.reserve(entry(), 100, 200));
    await a.budget.settle(h1, result(1, 1), 7000);
    assert.equal(a.mails.length + b.mails.length, 0, '70%: no warning');
    assert.equal((await a.budget.status()).state, 'ok');
    await Promise.all([b.budget.settle(h2, result(1, 1), 1000), a.budget.settle(h3, result(1, 1), 500)]);
    assert.equal(a.mails.length + b.mails.length, 1, 'one warning');
    const mail = b.mails[0] ?? a.mails[0];
    assert.equal(mail.to, 'owner@example.ae');
    assert.equal(mail.subject, "[Test Site] Yuzu: 80% of this month's AI budget used");
    assert.match(mail.body, /USD 0\.01 \(AED 0\.04\)/);
    assert.match(mail.body, /spending limit/);
    assert.equal((await a.budget.status()).state, 'warning');
    assert.notEqual((await a.budget.status()).warned_at, null);
  });

  t('budget: a database failure means no hold, and settle never throws', async ({ db }) => {
    const { budget, logs } = await budgetEnv(db);
    const hold = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    await db.run(kind === 'postgres' ? 'DROP TABLE {ai_holds} CASCADE' : 'DROP TABLE {ai_holds}');
    assert.equal(await budget.reserve(entry(), 1, 1), null);
    await budget.settle(hold, result(1, 1), 10);
    assert.equal(await int(db, 'SELECT reserved_micros FROM {ai_budget}'), 525, 'the failed settle rolled back');
    assert.ok(logs.some((m) => m.startsWith('budget reservation failed (')));
    assert.ok(logs.some((m) => m.startsWith('budget settle failed (')));
    assert.ok(logs.every((m) => !m.includes('ai_holds')), 'only the error class is logged');
  });

  t('budget: reservation size is input × 1.25 (rounded up) plus the full output cap, at least 1 micro', async ({ db }) => {
    const { budget } = await budgetEnv(db);
    assert.equal((await budget.reserve(entry(), 1, 0))?.micros, 2, 'ceil(1.25) = 2');
    assert.equal((await budget.reserve(entry('zero', 0, 0), 100, 100))?.micros, 1);
    assert.equal((await budget.reserve(entry(), 100, 1200))?.micros, 125 + 2400);
  });

  t('budget: budgets above 2,147 USD work (no 32-bit parameter typing)', async ({ db }) => {
    const { budget } = await budgetEnv(db, { ai: { budget: { monthly_usd: 10_000 } } });
    const h = /** @type {Hold} */ (await budget.reserve(entry(), 100, 200));
    await budget.settle(h, result(1, 1), 9_000_000_000);
    const s = await budget.status();
    assert.equal(s.spent_micros, 9_000_000_000);
    assert.equal(s.state, 'warning');
    await budget.reopen();
  });

  test(`budget: concurrent reservations on two connections never pass the budget [${kind}]`, { skip }, async () => {
    const o = await migrated(kind);
    try {
      const host = { ai: { budget: { monthly_usd: 0.05 } } }; // 50,000 / 525 = 95 holds fit
      const a = await budgetEnv(o.db, host);
      const b = await budgetEnv(await o.reopen(), host);
      const tries = Array.from({ length: 180 }, (_, i) => (i % 2 === 0 ? a : b).budget.reserve(entry(), 100, 200));
      const holds = (await Promise.all(tries)).filter((h) => h !== null);
      assert.equal(holds.length, 95, 'exactly the holds that fit');
      assert.equal(new Set(holds.map((h) => h.id)).size, 95);
      assert.equal(await int(o.db, 'SELECT COUNT(*) FROM {ai_holds}'), 95);
      assert.equal(await int(o.db, 'SELECT reserved_micros FROM {ai_budget}'), 95 * 525);
      assert.equal(await int(o.db, 'SELECT SUM(micros) FROM {ai_holds}'), 95 * 525);
      assert.equal(a.mails.length + b.mails.length, 1, 'the stop email goes once');
    } finally {
      await o.cleanup();
    }
  });
}

for (const kind of /** @type {const} */ (['sqlite', 'mysql'])) {
  test(`budget [${kind}, PHP + Node at once]: PHP processes and Node connections racing never pass the budget`, { skip: crossCoreSkip(kind) }, async () => {
    const o = await migrated(kind);
    try {
      const host = { ai: { budget: { monthly_usd: 0.05 } } };
      const a = await budgetEnv(o.db, host);
      const b = await budgetEnv(await o.reopen(), host);
      const start = Date.now() / 1000 + 2.5;
      const children = [1, 2].map(() => php('race', { ...phpSpec(kind, o), usd: 0.05, start, attempts: 60 }));
      while (Date.now() / 1000 < start) {
        await new Promise((r) => setTimeout(r, 2));
      }
      let nodeHolds = 0;
      for (let i = 0; i < 30; i++) {
        const got = await Promise.all([a.budget.reserve(entry(), 100, 200), b.budget.reserve(entry(), 100, 200)]);
        nodeHolds += got.filter((h) => h !== null).length;
      }
      const results = await Promise.all(children);
      const phpHolds = results.reduce((n, r) => n + r.holds, 0);
      assert.equal(phpHolds + nodeHolds, 95, `PHP ${phpHolds} + Node ${nodeHolds}`);
      assert.equal(await int(o.db, 'SELECT COUNT(*) FROM {ai_holds}'), 95);
      assert.equal(await int(o.db, 'SELECT reserved_micros FROM {ai_budget}'), 95 * 525);
      assert.equal(results.reduce((n, r) => n + r.mails, 0) + a.mails.length + b.mails.length, 1, 'one stop email across both cores');
    } finally {
      await o.cleanup();
    }
  });
}

// v0.2 helpers: money formatting, answer cost, budget state, chain ordering, confirmation rule.
// Run: node --test packages/admin/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const A = require('../src/admin.js');

test('formatUsd: 2 decimals from a cent, up to 4 significant digits below, tiny amounts', () => {
  assert.equal(A.formatUsd(1.2), 'US$1.20');
  assert.equal(A.formatUsd(5), 'US$5.00');
  assert.equal(A.formatUsd(0), 'US$0.00');
  assert.equal(A.formatUsd(0.01), 'US$0.01');
  assert.equal(A.formatUsd(1234.567), 'US$1234.57');
  assert.equal(A.formatUsd(0.000375), 'US$0.000375');
  assert.equal(A.formatUsd(0.0006), 'US$0.0006');
  assert.equal(A.formatUsd(0.00123456), 'US$0.001235');
  assert.equal(A.formatUsd(0.0001), 'US$0.0001');
  assert.equal(A.formatUsd(0.00005), '< US$0.0001');
  assert.equal(A.formatUsd(0.000000001), '< US$0.0001');
  assert.equal(A.formatUsd(-2), '-US$2.00');
  assert.equal(A.formatUsd(NaN), 'US$0.00');
  assert.equal(A.formatUsd('3'), 'US$3.00');
});

test('aed: fixed peg of 3.6725', () => {
  assert.equal(A.aed(1), 3.6725);
  assert.equal(A.aed(0), 0);
  assert.equal(A.aed('x'), 0);
  assert.ok(Math.abs(A.aed(5) - 18.3625) < 1e-9);
  assert.equal(A.formatAed(1.2), 'AED 4.41');
  assert.equal(A.formatAed(5), 'AED 18.36');
  assert.equal(A.formatAed(0), 'AED 0.00');
});

test('answerCost: 3,500 in and 500 out by default, rounded up to the micro-dollar', () => {
  // 3500 × 0.05 + 500 × 0.40 = 375 micro-dollars
  assert.equal(A.answerCost({ input: 0.05, output: 0.4 }), 0.000375);
  assert.equal(A.answerCost({ input: 0.1, output: 0.5 }, { input_tokens: 3500, output_tokens: 500 }), 0.0006);
  assert.equal(A.answerCost({ input: 0.15, output: 0.6 }, { input_tokens: 1000, output_tokens: 0 }), 0.00015, 'float noise never adds a micro');
  assert.equal(A.answerCost({ input: 0.0001, output: 0 }, { input_tokens: 1, output_tokens: 0 }), 0.000001, 'any non-zero cost is at least 1 micro');
  assert.equal(A.answerCost({ input: 0, output: 0 }), 0);
  assert.equal(A.answerCost(null), null);
  assert.equal(A.answerCost({ input: 'x', output: 1 }), null);
  assert.equal(A.answerCost({ input: NaN, output: 1 }), null);
});

test('budgetState: each state', () => {
  assert.deepEqual(A.budgetState({ state: 'off', percent: 0 }), { state: 'off', tone: 'muted', pct: 0, label: 'Paid AI off' });
  assert.deepEqual(A.budgetState({ state: 'ok', percent: 24.1 }), { state: 'ok', tone: 'ok', pct: 24.1, label: 'Within budget' });
  assert.deepEqual(A.budgetState({ state: 'warning', percent: 82 }), { state: 'warning', tone: 'warn', pct: 82, label: 'Over 80% used' });
  assert.deepEqual(A.budgetState({ state: 'stopped', percent: 64 }), { state: 'stopped', tone: 'bad', pct: 100, label: 'Paid AI paused' });
  assert.equal(A.budgetState({ state: 'ok', percent: 130 }).pct, 100, 'meter capped');
  assert.equal(A.budgetState({ state: 'weird' }).state, 'off');
  assert.equal(A.budgetState(null).state, 'off');
});

const chain = () => [
  { provider: 'groq', model: 'a', billing: 'free' },
  { provider: 'openai', model: 'x', billing: 'paid' },
  { provider: 'groq', model: 'b', billing: 'free' },
  { provider: 'anthropic', model: 'y', billing: 'paid' },
  { provider: 'cloudflare', model: 'c', billing: 'free' },
  { provider: 'groq', model: 'z', billing: 'refused' },
];
const slots = (l) => l.map((e) => e.provider + ':' + e.model);

test('moveEntry within a group keeps the other group\'s order', () => {
  const list = chain();
  const out = A.moveEntry(list, 2, 0, 'free');
  assert.deepEqual(slots(out), ['cloudflare:c', 'openai:x', 'groq:a', 'anthropic:y', 'groq:b', 'groq:z']);
  assert.deepEqual(slots(out.filter((e) => e.billing === 'paid')), ['openai:x', 'anthropic:y'], 'paid order unchanged');
  assert.deepEqual(out.map((e) => e.billing), list.map((e) => e.billing), 'paid entries stay in their slots');
  assert.deepEqual(slots(list), slots(chain()), 'input not changed');

  const paid = A.moveEntry(list, 1, 0, 'paid');
  assert.deepEqual(slots(paid), ['groq:a', 'anthropic:y', 'groq:b', 'openai:x', 'cloudflare:c', 'groq:z']);
  assert.deepEqual(slots(paid.filter((e) => e.billing !== 'paid')), ['groq:a', 'groq:b', 'cloudflare:c', 'groq:z']);

  assert.deepEqual(slots(A.moveEntry(list, 0, 1, 'free')), ['groq:b', 'openai:x', 'groq:a', 'anthropic:y', 'cloudflare:c', 'groq:z'], 'move down one');
  assert.deepEqual(slots(A.moveEntry(list, 3, 2, 'free')), ['groq:a', 'openai:x', 'groq:b', 'anthropic:y', 'groq:z', 'cloudflare:c'], 'refused entries are in the free group');
  assert.deepEqual(slots(A.moveEntry(list, 0, 9, 'free')), slots(list), 'out of range: unchanged');
  assert.deepEqual(slots(A.moveEntry(list, -1, 0, 'paid')), slots(list));
  assert.deepEqual(A.moveEntry(null, 0, 1, 'free'), []);
  assert.equal(A.entryGroup({ billing: 'paid' }), 'paid');
  assert.equal(A.entryGroup({ billing: 'refused' }), 'free');
});

test('groupOrder follows the mode', () => {
  assert.deepEqual(A.groupOrder('free_only'), ['free', null]);
  assert.deepEqual(A.groupOrder('free_first'), ['free', 'paid']);
  assert.deepEqual(A.groupOrder('paid_first'), ['paid', 'free']);
  assert.deepEqual(A.groupOrder('paid_only'), ['paid', null]);
  assert.deepEqual(A.groupOrder('nonsense'), ['free', null]);
});

test('needsConfirm cases', () => {
  const off = { mode: 'free_only', confirmed: false, confirmed_budget_usd: 0 };
  const on = { mode: 'free_first', confirmed: true, confirmed_budget_usd: 5 };
  assert.equal(A.needsConfirm(off, { mode: 'free_only', monthly_usd: 0 }), false, 'staying free');
  assert.equal(A.needsConfirm(off, { mode: 'free_first', monthly_usd: 5 }), true, 'turning paid on');
  assert.equal(A.needsConfirm(on, { mode: 'free_first', monthly_usd: 5 }), false, 'same budget');
  assert.equal(A.needsConfirm(on, { mode: 'paid_only', monthly_usd: 5 }), false, 'switching between paid modes');
  assert.equal(A.needsConfirm(on, { mode: 'free_first', monthly_usd: 3 }), false, 'lowering');
  assert.equal(A.needsConfirm(on, { mode: 'free_first', monthly_usd: 5.01 }), true, 'raising');
  assert.equal(A.needsConfirm(on, { mode: 'free_only', monthly_usd: 50 }), false, 'turning paid off never needs it');
  assert.equal(A.needsConfirm({ mode: 'paid_first', confirmed: false, confirmed_budget_usd: 5 }, { mode: 'paid_first', monthly_usd: 5 }), true, 'not confirmed yet');
  assert.equal(A.needsConfirm({ mode: 'paid_first', confirmed: true, host_confirmed: true, confirmed_budget_usd: 0 }, { mode: 'paid_first', monthly_usd: 99 }), false, 'host config confirmed it');
  assert.equal(A.needsConfirm(null, { mode: 'paid_only', monthly_usd: 1 }), true);
});

test('chainStatus: paused, skipped with reason, off', () => {
  assert.deepEqual(A.chainStatus({ status: 'paused' }), { text: 'Paused', tone: 'warn' });
  assert.deepEqual(A.chainStatus({ status: 'skipped', skip_reason: 'no key' }), { text: 'Skipped: no key', tone: 'bad' });
  assert.deepEqual(A.chainStatus({ status: 'disabled' }), { text: 'Off', tone: 'muted' });
});

test('fillDays carries the day\'s cost', () => {
  const days = A.fillDays([{ date: '2026-12-07', ok: 1, failed: 0, calls: 1, cost_usd: 0.0021 }], 2, '2026-12-07');
  assert.deepEqual(days.map((d) => d.cost), [0, 0.0021]);
});

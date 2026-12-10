// @ts-check
// Port of ChainPlannerTest (spec/v0.2.md 2.2, spec/fixtures/routing.json `chain_order`): the
// order the Router tries chain entries in, per mode and purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture } from './support.js';
import { ScriptedProvider } from './n4-support.js';
import { ChainEntry } from '../src/ai/chain-entry.js';
import { ChainPlanner } from '../src/ai/chain-planner.js';
import { Price } from '../src/ai/price.js';
import { MockProvider } from '../src/providers/mock-provider.js';

/**
 * Entries from [slot, billing] pairs (slot "name:model").
 * @param {[string, string][]} pairs
 * @returns {ChainEntry[]}
 */
function plannerEntries(pairs) {
  return pairs.map(([slot, billing]) => {
    const name = slot.split(':')[0];
    const provider = new ScriptedProvider(name, ['ok']);
    return new ChainEntry(provider, /** @type {'free'|'paid'} */ (billing), billing === 'paid' ? new Price(1.0, 2.0, 'catalog') : null);
  });
}

/** @param {ChainEntry[]} entries @returns {string[]} */
function plannerSlots(entries) {
  return entries.map((e) => e.slot().split(':')[0] + ':a');
}

test('chain planner: every routing.json chain_order case', () => {
  const cases = loadFixture('routing.json').chain_order;
  assert.ok(cases.length >= 10, 'fixture cases present');
  for (const c of cases) {
    const entries = plannerEntries(c.entries);
    assert.deepEqual(plannerSlots(ChainPlanner.order(entries, String(c.mode), String(c.purpose))), c.expected, c.name);
  }
});

test('chain planner: one case per mode for chat and translate', () => {
  const entries = plannerEntries([['p1:a', 'paid'], ['f1:a', 'free'], ['p2:a', 'paid'], ['f2:a', 'free']]);
  /** @type {Record<string, Record<string, string[]>>} */
  const expect = {
    free_only: { chat: ['f1:a', 'f2:a'], translate: ['f1:a', 'f2:a'] },
    free_first: { chat: ['f1:a', 'f2:a', 'p1:a', 'p2:a'], translate: ['f1:a', 'f2:a', 'p1:a', 'p2:a'] },
    paid_first: { chat: ['p1:a', 'p2:a', 'f1:a', 'f2:a'], translate: ['f1:a', 'f2:a', 'p1:a', 'p2:a'] },
    paid_only: { chat: ['p1:a', 'p2:a'], translate: ['p1:a', 'p2:a'] },
  };
  for (const [mode, byPurpose] of Object.entries(expect)) {
    for (const [purpose, slots] of Object.entries(byPurpose)) {
      assert.deepEqual(plannerSlots(ChainPlanner.order(entries, mode, purpose)), slots, `${mode} / ${purpose}`);
    }
  }
});

test('chain planner: stable order within groups', () => {
  const entries = plannerEntries([['f3:a', 'free'], ['p3:a', 'paid'], ['f1:a', 'free'], ['p1:a', 'paid'], ['f2:a', 'free'], ['p2:a', 'paid']]);
  assert.deepEqual(plannerSlots(ChainPlanner.order(entries, 'paid_first', 'chat')), ['p3:a', 'p1:a', 'p2:a', 'f3:a', 'f1:a', 'f2:a']);
  assert.deepEqual(plannerSlots(ChainPlanner.order(entries, 'paid_first', 'summary')), ['f3:a', 'f1:a', 'f2:a', 'p3:a', 'p1:a', 'p2:a']);
});

test('chain planner: unknown mode → free_only', () => {
  const entries = plannerEntries([['p1:a', 'paid'], ['f1:a', 'free']]);
  for (const mode of ['', 'FREE_FIRST', 'paid', 'paid_only ', 'unknown']) {
    assert.deepEqual(plannerSlots(ChainPlanner.order(entries, mode, 'chat')), ['f1:a'], JSON.stringify(mode));
  }
  assert.equal(ChainPlanner.mode(null), 'free_only');
  assert.equal(ChainPlanner.mode(true), 'free_only');
  assert.equal(ChainPlanner.mode('paid_first'), 'paid_first');
});

test('chain planner: pure function, non-entries ignored, mock entries are free', () => {
  const entries = [new ChainEntry(new MockProvider('mock')), 'junk', null];
  assert.deepEqual(ChainPlanner.order(entries, 'paid_only', 'chat'), []);
  assert.equal(ChainPlanner.order(entries, 'free_only', 'chat').length, 1);
});

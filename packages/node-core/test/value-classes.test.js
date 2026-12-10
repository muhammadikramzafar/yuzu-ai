// @ts-check
// Value classes of package F: CallContext, Hold, Price, ChainEntry, Result, NoPaidGate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CallContext } from '../src/ai/call-context.js';
import { Hold } from '../src/ai/hold.js';
import { Price } from '../src/ai/price.js';
import { ChainEntry } from '../src/ai/chain-entry.js';
import { NoPaidGate, monthWindow } from '../src/ai/budget-gate.js';
import { Result } from '../src/providers/result.js';
import { InvalidArgumentError, OverflowError } from '../src/support/errors.js';

/** @returns {import('../src/providers/provider.js').Provider} */
function provider(slot = 'acme:m') {
  return {
    generate: async () => new Result(),
    slot: () => slot,
    provider: () => slot.split(':')[0],
    model: () => slot.split(':')[1],
  };
}

test('CallContext normalises the country and checks purpose and id', () => {
  assert.equal(new CallContext(1, 'de', 'chat').country, 'DE');
  assert.equal(new CallContext(1, ' ae ', 'chat').country, 'AE');
  for (const c of [null, 'XX1', 'Germany', '', 'T']) {
    assert.equal(new CallContext(null, c, 'chat').country, c === null ? null : null);
  }
  assert.equal(new CallContext(2, 'T1', 'chat').country, null);
  assert.throws(() => new CallContext(0, null, 'chat'), InvalidArgumentError);
  assert.throws(() => new CallContext(1, null, 'Chat'), InvalidArgumentError);
  assert.throws(() => new CallContext(1, null, 'a'.repeat(21)), InvalidArgumentError);
  assert.ok(Object.isFrozen(new CallContext(null, null, 'translate')));
});

test('Hold validates id, month and amount', () => {
  const h = new Hold(1, '2026-12', 0, 'acme:m');
  assert.equal(h.month, '2026-12');
  assert.throws(() => new Hold(0, '2026-12', 1, 's'), InvalidArgumentError);
  assert.throws(() => new Hold(1, '2026-13', 1, 's'), InvalidArgumentError);
  assert.throws(() => new Hold(1, '2026-1', 1, 's'), InvalidArgumentError);
  assert.throws(() => new Hold(1, '2026-12', -1, 's'), InvalidArgumentError);
});

test('Price.micros rounds up per call without float noise (CostTest cases)', () => {
  const p = new Price(0.15, 0.6, 'catalog');
  assert.equal(p.micros(1, 0), 1, '0.15 micro → 1');
  assert.equal(p.micros(1000, 0), 150, 'no float noise');
  assert.equal(p.micros(1001, 0), 151, '150.15 → 151');
  assert.equal(p.micros(0, 0), 0);
  assert.equal(new Price(1.0, 2.0, 'owner').micros(107, 30), 167);
  assert.equal(new Price(0, 0, 'owner').micros(1000, 1000), 0);
  assert.equal(new Price(Price.MAX, Price.MAX, 'owner').micros(1_000_000, 1_000_000), 2_000_000_000_000);
  assert.throws(() => new Price(Price.MAX, 0, 'owner').micros(10_000_000_000, 0), OverflowError);
  assert.throws(() => p.micros(-1, 0), InvalidArgumentError);
  assert.throws(() => new Price(-0.1, 0, 'owner'), /price input must be a number from 0 to 1000000/);
  assert.throws(() => new Price(0, Infinity, 'owner'), /price output/);
  assert.throws(() => new Price(1, 1, /** @type {any} */ ('other')), InvalidArgumentError);
});

test('ChainEntry: free by default, paid needs a price, regions upper-cased and unique', () => {
  const e = new ChainEntry(provider());
  assert.equal(e.billing, 'free');
  assert.equal(e.label, 'acme:m');
  assert.equal(e.slot(), 'acme:m');
  const paid = new ChainEntry(provider(), 'paid', new Price(1, 2, 'owner'), ['de', ' FR ', 'DE'], '  My label ');
  assert.deepEqual([...paid.restrictedRegions], ['DE', 'FR']);
  assert.equal(paid.label, 'My label');
  assert.throws(() => new ChainEntry(provider(), 'paid'), InvalidArgumentError);
  assert.throws(() => new ChainEntry(provider(), /** @type {any} */ ('cheap')), InvalidArgumentError);
  assert.throws(() => new ChainEntry(provider(), 'free', null, ['DEU']), InvalidArgumentError);
});

test('Result defaults and status classes', () => {
  const r = new Result();
  assert.equal(r.status, 'network');
  assert.equal(r.transient(), true);
  r.status = 'auth';
  assert.equal(r.broken(), true);
  const u = Result.unavailable('no key');
  assert.equal(u.status, 'unavailable');
  assert.equal(u.error, 'no key');
  assert.equal(u.transient() || u.broken(), false);
});

test('NoPaidGate never allows or reserves; status has the BudgetGate shape', async () => {
  const gate = new NoPaidGate(() => Date.UTC(2026, 11, 31, 23, 59, 59));
  assert.equal(await gate.paidAllowed(), false);
  assert.equal(await gate.reserve(new ChainEntry(provider(), 'paid', new Price(1, 2, 'owner')), 10, 10), null);
  await gate.settle(new Hold(1, '2026-12', 1, 's'), new Result(), 5);
  assert.deepEqual(await gate.status(), {
    month: '2026-12', budget_micros: 0, spent_micros: 0, reserved_micros: 0, state: 'off',
    warned_at: null, stopped_at: null, resets_at: '2027-01-01 00:00:00',
  });
  assert.deepEqual(monthWindow(Date.UTC(2026, 0, 15)), { month: '2026-01', resetsAt: '2026-02-01 00:00:00' });
});

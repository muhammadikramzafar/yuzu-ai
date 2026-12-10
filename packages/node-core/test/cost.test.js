// @ts-check
// Port of packages/php-core/tests/CostTest.php (spec/v0.2.md 3.3) and the runner of
// spec/fixtures/cost.json (spec/v0.3.md 21.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cost } from '../src/ai/cost.js';
import { Price } from '../src/ai/price.js';
import { Hold } from '../src/ai/hold.js';
import { Result } from '../src/providers/result.js';
import { InvalidArgumentError, OverflowError } from '../src/support/errors.js';
import { loadFixture } from './support.js';

const fixtures = loadFixture('cost.json');

/**
 * @param {string} status
 * @param {number|null} http
 * @param {number|null} [input]
 * @param {number|null} [output]
 * @param {string} [text]
 * @returns {Result}
 */
function costResult(status, http, input = null, output = null, text = '') {
  const r = new Result();
  r.status = status;
  r.ok = status === 'ok';
  r.httpStatus = http;
  r.inputTokens = input;
  r.outputTokens = output;
  r.text = text;
  return r;
}

/** @param {number} [micros] */
function costHold(micros = 5000) {
  return new Hold(1, '2026-12', micros, 'acme:m');
}

/** @param {string} s */
const bytes = (s) => Buffer.byteLength(s, 'utf8');

test('cost: token estimates are bytes / 3 rounded up; messages add 4 each and 3', () => {
  assert.equal(Cost.tokens(''), 0);
  assert.equal(Cost.tokens('a'), 1);
  assert.equal(Cost.tokens('abc'), 1);
  assert.equal(Cost.tokens('abcd'), 2);
  assert.equal(Cost.messageTokens([{ role: 'system', content: 'abc' }, { role: 'user', content: 'abcdef' }]), 3 + (1 + 4) + (2 + 4));
  assert.equal(Cost.messageTokens([]), 3);
  assert.ok(Cost.messageTokens([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]) > 3 + 4, 'structured content is counted, not ignored');
});

test('cost: exact tokens', () => {
  const r = costResult('ok', 200, 1000, 500, 'answer');
  const micros = Cost.of(r, new Price(0.15, 0.6, 'catalog'), [{ role: 'user', content: 'q' }], costHold());
  assert.equal(micros, 150 + 300);
  assert.equal(r.costMicros, 450);
  assert.equal(r.tokensEstimated, false);
  assert.equal(r.billing, 'paid');
});

test('cost: missing usage estimated from bytes/3 and flagged', () => {
  const messages = [{ role: 'user', content: 'x'.repeat(300) }]; // 100 + 4 + 3 = 107
  let r = costResult('ok', 200, null, null, 'y'.repeat(90)); // 30
  assert.equal(Cost.of(r, new Price(1.0, 2.0, 'owner'), messages, costHold()), 107 + 30 * 2);
  assert.equal(r.tokensEstimated, true);
  // Only output missing: the reported input count is used.
  r = costResult('ok', 200, 50, null, 'y'.repeat(90));
  assert.equal(Cost.of(r, new Price(1.0, 2.0, 'owner'), messages, costHold()), 50 + 60);
  assert.equal(r.tokensEstimated, true);
  // Empty text: output is max_tokens when given, else the full hold.
  r = costResult('malformed', 200, 10, null, '');
  assert.equal(Cost.of(r, new Price(1.0, 2.0, 'owner'), messages, costHold(), 1200), 10 + 1200 * 2);
  r = costResult('malformed', 200, 10, null, '');
  assert.equal(Cost.of(r, new Price(1.0, 2.0, 'owner'), messages, costHold()), 5000);
  assert.equal(r.tokensEstimated, true);
});

test('cost: arabic estimate errs high', () => {
  const arabic = 'مرحبا، كيف يمكنني مساعدتك اليوم في متجرنا؟';
  const letters = [...arabic].length;
  const tokens = Cost.tokens(arabic);
  assert.equal(tokens, Math.ceil(bytes(arabic) / 3));
  assert.ok(tokens >= Math.ceil(letters * 0.6), 'about 2/3 token per letter');
  assert.ok(tokens > Math.ceil(letters / 4), 'more than the English rule of thumb');
});

test('cost: 4xx and 5xx cost 0', () => {
  for (const [http, status] of /** @type {[number, string][]} */ ([[400, 'bad_request'], [401, 'auth'], [402, 'billing'], [429, 'rate_limited'], [500, 'server_error'], [503, 'server_error']])) {
    const r = costResult(status, http, 100, 100);
    assert.equal(Cost.of(r, new Price(1.0, 2.0, 'owner'), [], costHold()), 0, String(http));
    assert.equal(r.tokensEstimated, false);
    assert.equal(r.billing, 'paid');
  }
});

test('cost: timeout costs the full hold', () => {
  for (const [status, http] of /** @type {[string, number|null][]} */ ([['timeout', null], ['network', null], ['network', 0], ['timeout', 0]])) {
    const r = costResult(status, http);
    assert.equal(Cost.of(r, new Price(1.0, 2.0, 'owner'), [], costHold()), 5000, status);
    assert.equal(r.tokensEstimated, true);
    assert.equal(r.costMicros, 5000);
  }
  // A provider that reports no HTTP status but answered ok is priced as a 200.
  const r = costResult('ok', null, 10, 10, 'hi');
  assert.equal(Cost.of(r, new Price(1.0, 2.0, 'owner'), [], costHold()), 30);
  assert.equal(r.tokensEstimated, false);
});

test('cost: micros rounding up', () => {
  assert.equal(Cost.of(costResult('ok', 200, 1, 0, 'x'), new Price(0.15, 0.6, 'catalog'), [], costHold()), 1, '0.15 micro → 1');
  assert.equal(Cost.of(costResult('ok', 200, 1000, 0, 'x'), new Price(0.15, 0.6, 'catalog'), [], costHold()), 150, 'no float noise');
  assert.equal(Cost.of(costResult('ok', 200, 1001, 0, 'x'), new Price(0.15, 0.6, 'catalog'), [], costHold()), 151, '150.15 → 151');
  assert.equal(Cost.of(costResult('ok', 200, 0, 0, 'x'), new Price(0.15, 0.6, 'catalog'), [], costHold()), 0);
});

// --- spec/fixtures/cost.json ---------------------------------------------------------------------

/**
 * {micros} or {error: 'overflow'|'invalid'}, as the fixture records PHP's outcome.
 * @param {() => number} fn
 * @returns {{micros?: number, error?: string}}
 */
function outcome(fn) {
  try {
    return { micros: fn() };
  } catch (e) {
    if (e instanceof OverflowError) {
      return { error: 'overflow' };
    }
    if (e instanceof InvalidArgumentError) {
      return { error: 'invalid' };
    }
    throw e;
  }
}

/**
 * @param {Record<string, unknown>} c
 * @returns {{micros?: number, error?: string}}
 */
function expectedOutcome(c) {
  return 'error' in c ? { error: /** @type {string} */ (c.error) } : { micros: /** @type {number} */ (c.micros) };
}

test('cost.json: tokens', () => {
  for (const c of fixtures.tokens) {
    assert.equal(Cost.tokens(c.input), c.tokens, JSON.stringify(c.input));
  }
});

test('cost.json: messageTokens', () => {
  for (const c of fixtures.message_tokens) {
    assert.equal(Cost.messageTokens(c.messages), c.tokens, JSON.stringify(c.messages));
  }
});

test('cost.json: Price.micros', () => {
  for (const c of fixtures.price_micros) {
    const price = new Price(c.input, c.output, 'owner');
    assert.deepEqual(outcome(() => price.micros(c.in, c.out)), expectedOutcome(c), JSON.stringify(c));
  }
});

test('cost.json: Cost.of', () => {
  assert.ok(fixtures.of.length > 40, 'cost.json has its Cost::of cases');
  for (const c of fixtures.of) {
    const r = new Result();
    r.status = c.result.status;
    r.ok = c.result.ok;
    r.httpStatus = c.result.http_status;
    r.inputTokens = c.result.input_tokens;
    r.outputTokens = c.result.output_tokens;
    r.text = c.result.text;
    const price = new Price(c.price.input, c.price.output, 'owner');
    const hold = new Hold(1, '2026-12', c.hold, 'acme:m');
    const got = outcome(() => ('max_output_tokens' in c
      ? Cost.of(r, price, c.messages, hold, c.max_output_tokens)
      : Cost.of(r, price, c.messages, hold)));
    const e = c.expected;
    assert.deepEqual(got, expectedOutcome(e), c.name);
    if ('micros' in e) {
      assert.equal(r.costMicros, e.micros, `${c.name} (costMicros)`);
      assert.equal(r.tokensEstimated, e.tokens_estimated, `${c.name} (tokensEstimated)`);
    }
    assert.equal(r.billing, e.billing, `${c.name} (billing)`);
  }
});

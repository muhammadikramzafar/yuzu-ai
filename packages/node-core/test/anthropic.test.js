// @ts-check
// Port of AnthropicTest (packages/php-core/tests/AnthropicTest.php, spec/v0.2.md 1.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnthropicMessages } from '../src/providers/anthropic-messages.js';
import { Result } from '../src/providers/result.js';
import { FakeTransport } from './n4-support.js';

const P2_ANTHROPIC_KEY = 'sk-ant-api03-SECRETsecretSECRET0123456789';

/**
 * @param {FakeTransport} t
 * @param {string[]} [omit]
 * @param {Record<string, unknown>} [extra]
 */
function p2Anthropic(t, omit = [], extra = {}) {
  return new AnthropicMessages('anthropic', 'https://api.anthropic.com/v1/', P2_ANTHROPIC_KEY, 'claude-haiku-5-5', t, extra, 'max_tokens',
    { 'anthropic-version': '2023-06-01' }, omit);
}

/**
 * @param {string} [text]
 * @param {Record<string, number>} [usage]
 * @param {string} [stop]
 */
function p2AnthropicOk(text = 'Hello', usage = { input_tokens: 20, output_tokens: 5 }, stop = 'end_turn') {
  return { type: 'message', content: [{ type: 'text', text }], stop_reason: stop, usage };
}

test('anthropic: request shape (system moved, roles merged, leading assistant dropped)', async () => {
  const t = new FakeTransport().push(200, p2AnthropicOk());
  const r = await p2Anthropic(t).generate([
    { role: 'system', content: 'You are Yuzu.' },
    { role: 'assistant', content: 'Welcome!' },
    { role: 'system', content: 'SITE FACTS' },
    { role: 'user', content: 'Hi' },
    { role: 'user', content: 'Are you open?' },
    { role: 'assistant', content: 'Yes.' },
    { role: 'user', content: 'Thanks' },
  ], { max_tokens: 1200, temperature: 0.4 });
  assert.equal(r.status, 'ok');
  const req = t.requests[0];
  assert.equal(req.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(req.headers['x-api-key'], P2_ANTHROPIC_KEY);
  assert.equal(req.headers['anthropic-version'], '2023-06-01');
  assert.equal(req.headers['content-type'], 'application/json');
  assert.equal(Object.hasOwn(req.headers, 'Authorization'), false);
  assert.equal(req.body.model, 'claude-haiku-5-5');
  assert.equal(req.body.max_tokens, 1200);
  assert.equal(req.body.temperature, 0.4);
  assert.equal(req.body.system, 'You are Yuzu.\n\nSITE FACTS');
  assert.deepEqual(req.body.messages, [
    { role: 'user', content: 'Hi\n\nAre you open?' },
    { role: 'assistant', content: 'Yes.' },
    { role: 'user', content: 'Thanks' },
  ]);
});

test('anthropic: omit temperature, extra merged', async () => {
  const t = new FakeTransport().push(200, p2AnthropicOk());
  await p2Anthropic(t, ['temperature'], { metadata: { user_id: 'x' } }).generate([{ role: 'user', content: 'Hi' }]);
  assert.equal(Object.hasOwn(t.requests[0].body, 'temperature'), false);
  assert.deepEqual(t.requests[0].body.metadata, { user_id: 'x' });
});

test('anthropic: parses text blocks and usage incl. cache tokens', async () => {
  let t = new FakeTransport().push(200, {
    content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Hello ' }, { type: 'text', text: 'there' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 100, cache_creation_input_tokens: 30, cache_read_input_tokens: 20, output_tokens: 7 },
  });
  let r = await p2Anthropic(t).generate([{ role: 'user', content: 'Hi' }]);
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Hello there');
  assert.equal(r.inputTokens, 150);
  assert.equal(r.outputTokens, 7);
  assert.equal(r.totalTokens, 157);
  assert.equal(r.billing, 'paid');

  t = new FakeTransport().push(200, p2AnthropicOk('Hi', { input_tokens: 9 }));
  r = await p2Anthropic(t).generate([{ role: 'user', content: 'Hi' }]);
  assert.equal(r.inputTokens, 9);
  assert.equal(r.outputTokens, null, 'missing output count stays unknown (Cost estimates it)');
});

test('anthropic: refusal → refused; empty text → malformed', async () => {
  let t = new FakeTransport().push(200, p2AnthropicOk('', { input_tokens: 1, output_tokens: 0 }, 'refusal'));
  assert.equal((await p2Anthropic(t).generate([{ role: 'user', content: 'x' }])).status, 'refused');
  t = new FakeTransport().push(200, p2AnthropicOk('  ', { input_tokens: 1, output_tokens: 0 }, 'max_tokens'));
  assert.equal((await p2Anthropic(t).generate([{ role: 'user', content: 'x' }])).status, 'malformed');
});

test('anthropic: error mapping (429 retry-after, 529, credit balance, 401, 404, 400)', async () => {
  const err = (/** @type {string} */ type, message = 'm') => ({ type: 'error', error: { type, message } });
  /** @type {[number, object, string][]} */
  const cases = [
    [429, err('rate_limit_error'), 'rate_limited'],
    [529, err('overloaded_error'), 'server_error'],
    [500, err('api_error'), 'server_error'],
    [401, err('authentication_error'), 'auth'],
    [403, err('permission_error'), 'auth'],
    [404, err('not_found_error'), 'not_found'],
    [400, err('invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'), 'billing'],
    [402, err('billing_error'), 'billing'],
    [400, err('invalid_request_error', 'messages: field required'), 'bad_request'],
    [413, err('request_too_large'), 'bad_request'],
  ];
  for (const [http, body, status] of cases) {
    const t = new FakeTransport().push(http, body, http === 429 ? { 'retry-after': '17' } : {});
    const r = await p2Anthropic(t).generate([{ role: 'user', content: 'x' }]);
    assert.equal(r.status, status, `HTTP ${http}`);
    assert.equal(r.ok, false);
    if (http === 429) {
      assert.equal(r.retryAfter, 17);
    }
  }
  assert.ok(Result.BROKEN.includes('billing'));
});

test('anthropic: key never in error text', async () => {
  let t = new FakeTransport().push(401, { type: 'error', error: { type: 'authentication_error',
    message: 'invalid x-api-key ' + P2_ANTHROPIC_KEY + ' (' + encodeURIComponent(P2_ANTHROPIC_KEY) + ')' } });
  const r = await p2Anthropic(t).generate([{ role: 'user', content: 'x' }]);
  assert.ok(!String(r.error).includes(P2_ANTHROPIC_KEY));
  assert.ok(!String(r.error).includes('SECRET'));
  assert.ok(String(r.error).includes('[key]'));
  t = new FakeTransport().pushTimeout();
  assert.equal((await p2Anthropic(t).generate([{ role: 'user', content: 'x' }])).status, 'timeout');
});

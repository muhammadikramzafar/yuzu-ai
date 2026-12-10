// @ts-check
// Port of ProviderTest (packages/php-core/tests/ProviderTest.php): the OpenAI-compatible adapter
// (status mapping, usage, timeouts, Retry-After, key scrubbing) and catalog-built request bodies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAiCompatible } from '../src/providers/openai-compatible.js';
import { loadFixture } from './support.js';
import { catalog, FakeTransport } from './n4-support.js';

const fixtures = loadFixture('core.json');

const userHi = [{ role: 'user', content: 'hi' }];

test('HTTP responses map to statuses as in the spec fixtures', async () => {
  for (const kase of fixtures.status_mapping) {
    const t = new FakeTransport().push(kase.http, kase.body);
    const p = new OpenAiCompatible('x', 'https://api.example/v1/', 'k', 'm', t);
    const r = await p.generate(userHi);
    assert.equal(r.status, kase.status, 'HTTP ' + kase.http);
    assert.equal(r.ok, kase.status === 'ok');
  }
});

test('usage tokens and text are read from a good reply', async () => {
  const t = new FakeTransport().push(200, FakeTransport.ok('  Hello there  '));
  const r = await new OpenAiCompatible('x', 'https://a/v1', 'k', 'm', t).generate(userHi);
  assert.equal(r.text, 'Hello there');
  assert.equal(r.inputTokens, 10);
  assert.equal(r.outputTokens, 5);
  assert.equal(r.totalTokens, 15);
  assert.equal(t.requests[0].url, 'https://a/v1/chat/completions');
});

test('timeouts and network errors are transient', async () => {
  const t = new FakeTransport().pushTimeout();
  let r = await new OpenAiCompatible('x', 'https://a/v1/', 'k', 'm', t).generate([]);
  assert.equal(r.status, 'timeout');
  assert.equal(r.transient(), true);
  r = await new OpenAiCompatible('x', 'https://a/v1/', 'k', 'm', new FakeTransport()).generate([]);
  assert.equal(r.status, 'network');
});

test('Retry-After is read on a 429', async () => {
  const t = new FakeTransport().push(429, {}, { 'retry-after': '42' });
  const r = await new OpenAiCompatible('x', 'https://a/v1/', 'k', 'm', t).generate([]);
  assert.equal(r.retryAfter, 42);
});

test('a key echoed in an error message is scrubbed', async () => {
  const t = new FakeTransport().push(401, { error: { message: 'Invalid key gsk_SECRET123 provided' } });
  const r = await new OpenAiCompatible('x', 'https://a/v1/', 'gsk_SECRET123', 'm', t).generate([]);
  assert.ok(!String(r.error ?? '').includes('gsk_SECRET123'), String(r.error));
  assert.ok(String(r.error ?? '').includes('[key]'), String(r.error));
});

test('groq requests use max_completion_tokens, low reasoning and the bearer key', async () => {
  const c = catalog();
  const t = new FakeTransport().push(200, FakeTransport.ok('ok'));
  const p = (await c.build([{ provider: 'groq', model: 'openai/gpt-oss-20b' }], { groq: { key: 'gsk_abc' } }, t, false))[0];
  await p.generate(userHi, { max_tokens: 321 });
  const body = t.requests[0].body;
  assert.equal(body.max_completion_tokens, 321);
  assert.equal(body.reasoning_effort, 'low');
  assert.equal(body.include_reasoning, false);
  assert.equal(body.model, 'openai/gpt-oss-20b');
  assert.equal(t.requests[0].headers.Authorization, 'Bearer gsk_abc');
});

test('openrouter requests carry the free fallback list and max price 0', async () => {
  const c = catalog();
  const t = new FakeTransport().push(200, FakeTransport.ok('ok'));
  const p = (await c.build(c.defaultChain(), { openrouter: { key: 'sk-or-x' } }, t, false))[0];
  await p.generate(userHi);
  const body = t.requests[0].body;
  assert.deepEqual(body.provider.max_price, { prompt: 0, completion: 0 });
  assert.equal(body.provider.allow_fallbacks, false);
  for (const m of body.models) {
    assert.ok(m.endsWith(':free'), `${m} must be free`);
  }
});

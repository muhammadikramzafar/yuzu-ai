// @ts-check
// Port of OpenAiCompatibleV2Test (packages/php-core/tests/OpenAiCompatibleV2Test.php, spec/v0.2.md 1.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAiCompatible } from '../src/providers/openai-compatible.js';
import { EndpointGuard } from '../src/providers/endpoint-guard.js';
import { Scrub } from '../src/support/scrub.js';
import { FakeTransport, catalog } from './n4-support.js';

test('openai v2: api-key auth header for azure, no Authorization', async () => {
  const t = new FakeTransport().push(200, FakeTransport.ok('hi'));
  await new OpenAiCompatible('azure', 'https://acme.openai.azure.com/openai/v1/', 'az-secret', 'deploy', t, {}, 'max_completion_tokens', {}, 'api-key', [], 'paid')
    .generate([{ role: 'user', content: 'x' }]);
  assert.equal(t.requests[0].headers['api-key'], 'az-secret');
  assert.equal(Object.hasOwn(t.requests[0].headers, 'Authorization'), false);
  assert.equal(t.requests[0].body.max_completion_tokens, 800);
});

test('openai v2: custom without key sends no Authorization', async () => {
  const t = new FakeTransport().push(200, FakeTransport.ok('hi'));
  const r = await new OpenAiCompatible('custom', 'http://localhost:11434/v1/', '', 'llama3', t).generate([{ role: 'user', content: 'x' }]);
  assert.equal(r.status, 'ok');
  assert.equal(Object.hasOwn(t.requests[0].headers, 'Authorization'), false);
  assert.equal(Object.hasOwn(t.requests[0].headers, 'api-key'), false);
});

test('openai v2: catalog headers cannot replace the auth header', async () => {
  const t = new FakeTransport().push(200, FakeTransport.ok('hi'));
  await new OpenAiCompatible('x', 'https://a/v1/', 'real', 'm', t, {}, 'max_tokens', { Authorization: 'Bearer other' }).generate([]);
  assert.equal(t.requests[0].headers.Authorization, 'Bearer real');
});

test('openai v2: max_completion_tokens for openai (from the catalog)', async () => {
  const t = new FakeTransport().push(200, FakeTransport.ok('hi'));
  const list = await catalog().entries([{ provider: 'openai', model: 'gpt-4o-mini' }], { openai: { key: 'sk-k' } }, t, {});
  await list[0].provider.generate([{ role: 'user', content: 'x' }], { max_tokens: 300 });
  const body = t.requests[0].body;
  assert.equal(body.max_completion_tokens, 300);
  assert.equal(Object.hasOwn(body, 'max_tokens'), false);
  assert.equal(t.requests[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(t.requests[0].headers.Authorization, 'Bearer sk-k');
});

test('openai v2: omit_params temperature', async () => {
  const t = new FakeTransport().push(200, FakeTransport.ok('hi'));
  const list = await catalog().entries([{ provider: 'openai', model: 'gpt-5-nano' }], { openai: { key: 'sk-k' } }, t, {});
  await list[0].provider.generate([{ role: 'user', content: 'x' }], { temperature: 0.2 });
  assert.equal(Object.hasOwn(t.requests[0].body, 'temperature'), false);
  assert.equal(t.requests[0].body.reasoning_effort, 'low');
});

test('openai v2: 402 → billing on paid entry', async () => {
  const t = new FakeTransport().push(402, { error: { message: 'Payment required' } });
  const r = await new OpenAiCompatible('openai', 'https://a/v1/', 'k', 'm', t, {}, 'max_tokens', {}, 'bearer', [], 'paid').generate([]);
  assert.equal(r.status, 'billing');
  assert.equal(r.broken(), true);
  assert.equal(r.billing, 'paid');
});

test('openai v2: insufficient_quota → billing on paid, rate_limited on free', async () => {
  const body = { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' } };
  for (const http of [429, 400]) {
    let t = new FakeTransport().push(http, body);
    let r = await new OpenAiCompatible('openai', 'https://a/v1/', 'k', 'm', t, {}, 'max_tokens', {}, 'bearer', [], 'paid').generate([]);
    assert.equal(r.status, 'billing', `paid ${http}`);
    t = new FakeTransport().push(http, body);
    r = await new OpenAiCompatible('groq', 'https://a/v1/', 'k', 'm', t).generate([]);
    assert.equal(r.status, 'rate_limited', `free ${http}`);
  }
  // Free entries: 402 with a credits message keeps the v0.1 meaning
  const t = new FakeTransport().push(402, { error: { message: 'Out of free credits' } });
  assert.equal((await new OpenAiCompatible('x', 'https://a/v1/', 'k', 'm', t).generate([])).status, 'rate_limited');
});

test('openai v2: scrub removes sk-, gsk_, AIza, Bearer and the given key', async () => {
  const key = 'my-own-key-0123456789';
  const message = `bad keys: sk-proj-abcdefghijklmnopqr gsk_abcdefghijklmnopqr AIzaSyA1234567890abcdefghijklmnopqrstu Authorization: Bearer zzz.yyy and ${key}`;
  const t = new FakeTransport().push(401, { error: { message } });
  const r = await new OpenAiCompatible('x', 'https://a/v1/', key, 'm', t, {}, 'max_tokens', {}, 'bearer', [], 'free', null, ['acct-secret-1234']).generate([]);
  const e = String(r.error);
  for (const leak of ['sk-proj', 'gsk_', 'AIza', 'zzz.yyy', key]) {
    assert.ok(!e.includes(leak), leak);
  }
  assert.ok(e.includes('HTTP 401'));
  assert.equal(r.status, 'auth');
  assert.equal(Scrub.secrets('a acct-secret-1234 b', ['acct-secret-1234']), 'a [key] b');
});

// Adapted: PHP refuses to call a pinned provider over a transport that can't pin (FakeTransport
// isn't PinnableTransport): status network, no request. On Node every transport takes the pin
// with the request, and the EndpointGuard decides whether a custom endpoint may be called
// (spec/v0.3.md 5.4). So: (1) the adapter always sends its pin (never an unpinned request), and
// (2) with a guard that can't pin, Catalog.entries() builds no entry and nothing is called.
test('openai v2: a pinned provider is never called unpinned', async () => {
  const t = new FakeTransport().push(200, FakeTransport.ok('hi'));
  const checkIp = (/** @type {string} */ ip) => ip === '93.184.216.34';
  const r = await new OpenAiCompatible('custom', 'https://llm.example/v1/', '', 'm', t, {}, 'max_tokens', {}, 'bearer', [], 'free',
    { pin: ['llm.example:443:93.184.216.34'], checkIp }).generate([]);
  assert.equal(r.status, 'ok');
  assert.equal(t.requests.length, 1);
  assert.deepEqual(t.requests[0].pin, ['llm.example:443:93.184.216.34']);
  assert.equal(t.requests[0].checkIp, checkIp);

  const t2 = new FakeTransport();
  const guard = new EndpointGuard(false, false, () => ['93.184.216.34'], { pinning: false, privateEgress: true });
  /** @type {string[]} */
  const skipped = [];
  const list = await catalog().entries([{ provider: 'custom', model: 'm' }], { custom: { base_url: 'https://llm.example/v1/' } }, t2,
    { endpointGuard: guard }, skipped);
  assert.deepEqual(list, []);
  assert.deepEqual(skipped, ['custom:m: endpoint not allowed']);
  assert.deepEqual(t2.requests, []);
});

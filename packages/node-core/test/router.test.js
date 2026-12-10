// @ts-check
// Port of RouterTest (packages/php-core/tests/RouterTest.php): the v0.1 fallback chain over bare
// providers in free_only mode: fallback, cooldowns, refusals, broken limits and the daily cap.
// One shared fake clock per router (routerWith); no sleeping, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScriptedProvider, freshStore, routerWith } from './n4-support.js';
import { Router } from '../src/ai/router.js';
import { phpInt } from '../src/support/php.js';

/** @type {import('../src/providers/provider.js').ChatMessage[]} */
const messages = [{ role: 'user', content: 'hi' }];

test('first provider answers: no fallback', async (t) => {
  const a = new ScriptedProvider('a', ['ok']);
  const b = new ScriptedProvider('b', ['ok']);
  const { router } = await routerWith(t, [a, b]);
  assert.equal((await router.generate(messages)).text, 'answer from a');
  assert.equal(b.calls, 0);
});

test('rate limited: falls back and rests the provider', async (t) => {
  const a = new ScriptedProvider('a', ['rate_limited'], 90);
  const b = new ScriptedProvider('b', ['ok']);
  const { router, db } = await routerWith(t, [a, b]);
  assert.equal((await router.generate(messages)).text, 'answer from b');
  assert.ok((await router.restingFor(a)) >= 85, 'rests for Retry-After');

  // Next call skips the resting provider
  await router.generate(messages);
  assert.equal(a.calls, 1);
  assert.equal(b.calls, 2);

  const rows = await db.all('SELECT provider, status, fallback_used FROM {ai_usage} ORDER BY id');
  assert.deepEqual(
    rows.map((r) => ({ provider: r.provider, status: r.status, fallback_used: phpInt(r.fallback_used) })).slice(0, 2),
    [{ provider: 'a', status: 'rate_limited', fallback_used: 0 }, { provider: 'b', status: 'ok', fallback_used: 1 }],
  );
});

test('broken key: rests for an hour and falls back', async (t) => {
  const a = new ScriptedProvider('a', ['auth']);
  const b = new ScriptedProvider('b', ['ok']);
  const { router } = await routerWith(t, [a, b]);
  assert.equal((await router.generate(messages)).ok, true);
  assert.ok((await router.restingFor(a)) > 3000);
});

test('server error and timeout fall back without resting', async (t) => {
  const a = new ScriptedProvider('a', ['server_error', 'timeout', 'ok']);
  const b = new ScriptedProvider('b', ['ok']);
  const { router } = await routerWith(t, [a, b]);
  assert.equal((await router.generate(messages)).text, 'answer from b');
  assert.equal(await router.restingFor(a), 0);
});

test('bad request (e.g. too large for this model) tries the next provider', async (t) => {
  const a = new ScriptedProvider('a', ['bad_request']);
  const b = new ScriptedProvider('b', ['ok']);
  const { router } = await routerWith(t, [a, b]);
  assert.equal((await router.generate(messages)).text, 'answer from b');
  assert.equal(await router.restingFor(a), 0);
});

test('a content-filter refusal stops the chain', async (t) => {
  const a = new ScriptedProvider('a', ['refused']);
  const b = new ScriptedProvider('b', ['ok']);
  const { router } = await routerWith(t, [a, b]);
  assert.equal((await router.generate(messages)).status, 'refused');
  assert.equal(b.calls, 0);
});

test('missing or broken limits fall back to defaults instead of stopping every chat', async (t) => {
  const env = await freshStore();
  t.after(env.cleanup);
  const router = new Router([new ScriptedProvider('a', ['ok'])], env.store, { per_ip_hour: 10, total_timeout: 'abc' }, null, 'free_only', { now: env.clock.now });
  assert.equal((await router.generate(messages)).ok, true);
});

test('all failing returns the last failure; none set up returns unavailable', async (t) => {
  let { router } = await routerWith(t, [new ScriptedProvider('a', ['rate_limited']), new ScriptedProvider('b', ['server_error'])]);
  assert.equal((await router.generate(messages)).status, 'server_error');
  ({ router } = await routerWith(t, []));
  assert.equal(router.ready(), false);
  assert.equal((await router.generate(messages)).status, 'unavailable');
});

test('daily cap skips a provider after its successful calls', async (t) => {
  const a = new ScriptedProvider('a', ['ok']);
  const b = new ScriptedProvider('b', ['ok']);
  const { router } = await routerWith(t, [a, b], { per_provider_day: 2 });
  await router.generate(messages);
  await router.generate(messages);
  assert.equal((await router.generate(messages)).text, 'answer from b');
  assert.equal(a.calls, 2);
});

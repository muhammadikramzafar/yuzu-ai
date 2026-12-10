// @ts-check
// spec 19 item 19: the visitor's country is used once for routing and dropped. It never reaches a
// provider (body, header or URL), a stored row (any table) or a log line, whatever its source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeYuzu } from './n5-support.js';
import { FakeTransport } from './n4-support.js';

const TABLES = ['conversations', 'messages', 'feedback', 'ai_usage', 'ai_costs', 'ai_budget', 'leads', 'state', 'meta', 'settings'];

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} options
 * @param {Record<string, unknown>} [config]
 */
async function run(t, options, config = {}) {
  const tr = new FakeTransport();
  const y = await makeYuzu({
    keys: { gemini: { key: 'gemini-test-key' }, groq: { key: 'groq-test-key' } },
    ...options,
    config: {
      chain: [{ provider: 'gemini', model: 'gemini-3.5-flash-lite' }, { provider: 'groq', model: 'openai/gpt-oss-20b' }],
      assistant: { whatsapp: 'https://wa.me/971500000000' },
      ...config,
    },
  }, { t, runtime: { transport: tr } });
  return { y, tr };
}

/**
 * @param {Awaited<ReturnType<typeof run>>} env
 * @param {string} code
 */
async function assertNowhere({ y, tr }, code) {
  const needle = new RegExp(`(^|[^A-Za-z])${code}([^A-Za-z]|$)`, 'i');
  assert.ok(tr.requests.length > 0);
  for (const r of tr.requests) {
    const sent = JSON.stringify([r.url, r.headers, r.body]);
    assert.ok(!/country/i.test(sent), 'no country field');
    assert.ok(!sent.includes(`"${code}"`) && !sent.includes(`"${code.toLowerCase()}"`), 'no country code sent');
  }
  for (const table of TABLES) {
    for (const row of await y.db.all(`SELECT * FROM {${table}}`)) {
      for (const v of Object.values(row)) {
        if (typeof v === 'string' && v.length <= 3) {
          assert.ok(!needle.test(v) || v.toUpperCase() !== code, `${table} stores ${v}`);
        }
      }
      assert.ok(!/country/i.test(JSON.stringify(row)), table);
    }
  }
  for (const l of y.runtime.logs) {
    assert.ok(!/country.*(AE|FR)/i.test(l.message), 'log: ' + l.message);
  }
}

test('geo privacy: a request country is used for routing, never sent, stored or logged', async (t) => {
  const env = await run(t, {});
  env.tr.push(200, FakeTransport.ok('Hello from Gemini'));
  const d = (await env.y.post('/chat', { message: 'Hello there' }, { country: 'AE' })).data;
  assert.equal(d.reply, 'Hello from Gemini');
  env.tr.push(200, FakeTransport.ok('I want to know about delivery.'));
  assert.equal((await env.y.post('/handoff', { conversation: d.conversation }, { country: 'AE' })).status, 200);
  await assertNowhere(env, 'AE');
});

test('geo privacy: the host country option and a trusted Cloudflare header behave the same', async (t) => {
  const host = await run(t, { country: () => 'FR' });
  host.tr.push(200, FakeTransport.ok('Groq answer'));
  assert.equal((await host.y.post('/chat', { message: 'Bonjour' })).data.reply, 'Groq answer', 'FR is restricted: Groq');
  await assertNowhere(host, 'FR');

  const cf = await run(t, {}, { geo: { trust_cloudflare: true } });
  cf.tr.push(200, FakeTransport.ok('Hello from Gemini'));
  assert.equal((await cf.y.post('/chat', { message: 'Hello there' }, { headers: { 'cf-ipcountry': 'AE' } })).data.reply, 'Hello from Gemini');
  await assertNowhere(cf, 'AE');
});

test('geo privacy: a throwing country option means unknown and logs only the class name', async (t) => {
  const env = await run(t, { country: () => { throw new TypeError('lookup for 203.0.113.9 failed'); } });
  env.tr.push(200, FakeTransport.ok('Groq answer'));
  assert.equal((await env.y.post('/chat', { message: 'Hello there' })).data.reply, 'Groq answer');
  const logged = env.y.runtime.logs.map((l) => l.message).join('\n');
  assert.ok(logged.includes('TypeError'));
  assert.ok(!logged.includes('203.0.113.9'));
});

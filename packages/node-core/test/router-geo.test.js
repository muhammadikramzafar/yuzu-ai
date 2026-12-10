// @ts-check
// Port of RouterGeoTest (spec/v0.2.md section 4): a Catalog-built Gemini (free, region-restricted)
// then Groq chain over a fake transport; the Gemini free tier is skipped unless the visitor's
// country is known and allowed, and the country is never sent to a provider or stored.
// The three "router geo api" tests drive Yuzu's public API (N5's makeYuzu).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalog, defaultLimits, FakeGate, FakeTransport, freshStore } from './n4-support.js';
import { CallContext } from '../src/ai/call-context.js';
import { Router } from '../src/ai/router.js';
import { makeYuzu, merge } from './n5-support.js';

const GEO_GEMINI = 'gemini-3.5-flash-lite';
const GEO_GROQ = 'openai/gpt-oss-20b';

/** @type {import('../src/providers/provider.js').ChatMessage[]} */
const geoMessages = [{ role: 'user', content: 'Do you deliver to Dubai Marina?' }];

/**
 * Gemini (free plan unless plans says otherwise) then Groq, both keyed, on a fake transport.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} [plans]
 * @param {string} [mode]
 * @param {FakeGate|null} [gate]
 */
async function geoRouter(t, plans = {}, mode = 'free_only', gate = null) {
  const tr = new FakeTransport();
  const env = await freshStore();
  t.after(env.cleanup);
  const entries = await catalog().entries(
    [{ provider: 'gemini', model: GEO_GEMINI }, { provider: 'groq', model: GEO_GROQ }],
    { gemini: { key: 'gemini-test-key' }, groq: { key: 'groq-test-key' } },
    tr,
    { plans, now: env.clock.now },
  );
  const router = new Router(entries, env.store, defaultLimits(), gate, mode, { now: env.clock.now, log: () => {} });
  return { router, t: tr, store: env.store, db: env.db };
}

/** Which providers the transport was asked, by host. @param {FakeTransport} tr */
function geoHosts(tr) {
  return tr.requests.map((r) => (r.url.includes('googleapis') ? 'gemini' : r.url.includes('groq') ? 'groq' : r.url));
}

/**
 * No request body or header carries a country (code or field name).
 * @param {FakeTransport} tr
 * @param {string[]} codes
 */
function geoAssertNoCountry(tr, codes) {
  assert.ok(tr.requests.length > 0, 'requests were made');
  for (const r of tr.requests) {
    const sent = JSON.stringify([r.body, r.headers]).toLowerCase();
    assert.ok(!sent.includes('country'), 'no country field');
    assert.ok(!sent.includes('cf-ipcountry'));
    for (const code of codes) {
      assert.ok(!sent.includes('"' + code.toLowerCase() + '"'), 'no country code ' + code);
    }
  }
}

test('router geo: gemini free entry carries the restriction', async (t) => {
  const { router } = await geoRouter(t);
  const gemini = router.entries()[0];
  assert.equal(gemini.slot(), 'gemini:' + GEO_GEMINI);
  assert.equal(gemini.billing, 'free');
  assert.ok(gemini.restrictedRegions.includes('DE'));
  assert.deepEqual(router.entries()[1].restrictedRegions, [], 'groq is unrestricted');
});

test('router geo: gemini free skipped for DE', async (t) => {
  const { router, t: tr } = await geoRouter(t);
  tr.push(200, FakeTransport.ok('from groq'));
  const r = await router.generate(geoMessages, 'chat', {}, new CallContext(1, 'DE', 'chat'));
  assert.equal(r.text, 'from groq');
  assert.deepEqual(geoHosts(tr), ['groq']);
  for (const code of ['GB', 'CH', 'NO', 'EU', 'HU', 'fr']) {
    tr.requests = [];
    tr.push(200, FakeTransport.ok('from groq'));
    await router.generate(geoMessages, 'chat', {}, new CallContext(1, code, 'chat'));
    assert.deepEqual(geoHosts(tr), ['groq'], code);
  }
});

test('router geo: skipped for unknown', async (t) => {
  const { router, t: tr } = await geoRouter(t);
  for (const ctx of [null, new CallContext(null, null, 'chat'), new CallContext(2, 'XX', 'chat'), new CallContext(2, 'T1', 'chat'), new CallContext(2, 'Germany', 'chat')]) {
    tr.requests = [];
    tr.push(200, FakeTransport.ok('from groq'));
    assert.equal((await router.generate(geoMessages, 'chat', {}, ctx)).text, 'from groq');
    assert.deepEqual(geoHosts(tr), ['groq']);
  }
});

test('router geo: used for AE', async (t) => {
  const { router, t: tr } = await geoRouter(t);
  tr.push(200, FakeTransport.ok('from gemini'));
  assert.equal((await router.generate(geoMessages, 'chat', {}, new CallContext(3, 'AE', 'chat'))).text, 'from gemini');
  assert.deepEqual(geoHosts(tr), ['gemini']);
  // Inherited through within(), as nested helper calls are
  tr.push(200, FakeTransport.ok('ترجمة'));
  await router.within(new CallContext(3, 'sa', 'chat'), () => router.generate(geoMessages, 'translate'));
  assert.deepEqual(geoHosts(tr), ['gemini', 'gemini']);
});

test('router geo: gemini paid plan used for DE', async (t) => {
  const gate = new FakeGate();
  let { router, t: tr } = await geoRouter(t, { gemini: 'paid' }, 'paid_first', gate);
  const gemini = router.entries()[0];
  assert.equal(gemini.billing, 'paid');
  assert.deepEqual(gemini.restrictedRegions, [], 'paid tier: no region limit');
  tr.push(200, FakeTransport.ok('from paid gemini'));
  assert.equal((await router.generate(geoMessages, 'chat', {}, new CallContext(4, 'DE', 'chat'))).text, 'from paid gemini');
  assert.deepEqual(geoHosts(tr), ['gemini']);
  assert.equal(gate.settled.length, 1);
  // On the paid plan in free_only it is never called, wherever the visitor is
  ({ router, t: tr } = await geoRouter(t, { gemini: 'paid' }, 'free_only', new FakeGate()));
  tr.push(200, FakeTransport.ok('from groq'));
  await router.generate(geoMessages, 'chat', {}, new CallContext(4, 'AE', 'chat'));
  assert.deepEqual(geoHosts(tr), ['groq']);
});

test('router geo: skip writes no usage row', async (t) => {
  const { router, t: tr, db } = await geoRouter(t);
  tr.push(200, FakeTransport.ok('from groq'));
  await router.generate(geoMessages, 'chat', {}, new CallContext(5, 'DE', 'chat'));
  const rows = await db.all('SELECT provider, conversation_id FROM {ai_usage}');
  assert.deepEqual(rows.map((r) => ({ provider: r.provider, conversation_id: Number(r.conversation_id) })), [{ provider: 'groq', conversation_id: 5 }]);
  // Only the gemini entry would have been region-restricted: with groq resting, nothing to try
  await router.generate(geoMessages, 'chat', {}, new CallContext(5, 'DE', 'chat'));
  assert.equal(Number(await db.value('SELECT COUNT(*) FROM {ai_usage}')), 2);
});

test('router geo: the country is never sent to a provider or stored', async (t) => {
  const { router, t: tr, db } = await geoRouter(t);
  tr.push(200, FakeTransport.ok('from gemini'));
  await router.generate(geoMessages, 'chat', {}, new CallContext(6, 'AE', 'chat'));
  geoAssertNoCountry(tr, ['AE']);
  const row = (await db.all('SELECT * FROM {ai_usage} ORDER BY id DESC LIMIT 1'))[0] ?? null;
  assert.ok(!String(JSON.stringify(row)).includes('AE'), 'not in the usage row');
});

test('router geo: Node-only: country is never sent to a provider (spec/v0.3.md 19 item 19)', async (t) => {
  // Gemini answers for AE; then Gemini fails so Groq is asked too: both providers' requests checked
  const { router, t: tr, db } = await geoRouter(t);
  tr.push(200, FakeTransport.ok('from gemini'));
  tr.push(500, { error: { message: 'boom' } });
  tr.push(200, FakeTransport.ok('from groq'));
  await router.generate(geoMessages, 'chat', {}, new CallContext(7, 'AE', 'chat'));
  await router.generate(geoMessages, 'chat', {}, new CallContext(7, 'AE', 'chat'));
  assert.deepEqual(geoHosts(tr), ['gemini', 'gemini', 'groq']);
  assert.equal(tr.calls.length, 3);
  const needles = ['"ae"', 'country', 'cf-ipcountry'];
  /** @param {string} where @param {unknown} value */
  const check = (where, value) => {
    const s = (typeof value === 'string' ? value : String(JSON.stringify(value))).toLowerCase();
    for (const n of needles) {
      assert.ok(!s.includes(n), `${n} in ${where}: ${s.slice(0, 200)}`);
    }
  };
  for (const req of tr.calls) {
    check('url', req.url);
    // The query string must not carry the code as a parameter value either
    assert.doesNotMatch(req.url, /[=&?/]ae(?:[&#/]|$)/i, 'no country code in the URL');
    for (const [name, value] of Object.entries(req.headers)) {
      check('header name', name);
      check('header value', value);
      assert.notEqual(String(value).trim().toLowerCase(), 'ae', 'header ' + name);
    }
    check('raw body', req.body ?? '');
  }
  for (const r of tr.requests) {
    check('decoded body', r.body);
  }
  const rows = await db.all('SELECT * FROM {ai_usage}');
  assert.equal(rows.length, 3, 'one usage row per provider call');
  for (const row of rows) {
    for (const [column, value] of Object.entries(row)) {
      assert.ok(String(value ?? '').trim().toUpperCase() !== 'AE', `usage column ${column} is the country`);
      check('usage column ' + column, value);
    }
  }
});

/**
 * PHP geo_yuzu(): the real Yuzu (N5) with the Gemini then Groq chain on a fake transport.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, unknown>} [options]
 * @param {Record<string, unknown>} [config]
 */
async function geoYuzu(t, options = {}, config = {}) {
  const tr = new FakeTransport();
  const y = await makeYuzu({
    keys: { gemini: { key: 'gemini-test-key' }, groq: { key: 'groq-test-key' } },
    ...options,
    config: merge({ chain: [{ provider: 'gemini', model: GEO_GEMINI }, { provider: 'groq', model: GEO_GROQ }] }, config),
  }, { t, runtime: { transport: tr } });
  return { y, tr };
}

/**
 * PHP geo_chat(): POST /chat from the site, with extra headers and the request's host country.
 * @param {Awaited<ReturnType<typeof makeYuzu>>} y
 * @param {Record<string, string>} [headers]
 * @param {string|null} [country]
 */
async function geoChat(y, headers = {}, country = null) {
  return (await y.post('/chat', { message: 'Hello there' }, { headers, ip: '10.0.0.9', country })).data;
}

test('router geo api: Request::$country routes the chat, and is not sent or stored', async (t) => {
  let { y, tr } = await geoYuzu(t);
  tr.push(200, FakeTransport.ok('Hello from Gemini'));
  const d = await geoChat(y, {}, 'ae');
  assert.equal(d.reply, 'Hello from Gemini');
  assert.deepEqual(geoHosts(tr), ['gemini']);
  geoAssertNoCountry(tr, ['AE']);

  ({ y, tr } = await geoYuzu(t));
  tr.push(200, FakeTransport.ok('Hello from Groq'));
  assert.equal((await geoChat(y, {}, 'DE')).reply, 'Hello from Groq');
  assert.deepEqual(geoHosts(tr), ['groq']);
  geoAssertNoCountry(tr, ['DE']);

  // Nothing about the country in conversations, messages or usage rows
  for (const table of ['conversations', 'messages', 'ai_usage']) {
    for (const row of await y.db.all(`SELECT * FROM {${table}}`)) {
      assert.ok(!JSON.stringify(row).includes('"DE"'), table);
    }
  }
});

test('router geo api: core option, host null stops, Cloudflare only when trusted', async (t) => {
  // The option answers: used
  let { y, tr } = await geoYuzu(t, { country: () => 'AE' });
  tr.push(200, FakeTransport.ok('Gemini'));
  await geoChat(y);
  assert.deepEqual(geoHosts(tr), ['gemini']);

  // The option says unknown: Cloudflare is not consulted, even when trusted
  ({ y, tr } = await geoYuzu(t, { country: () => null }, { geo: { trust_cloudflare: true } }));
  tr.push(200, FakeTransport.ok('Groq'));
  await geoChat(y, { 'cf-ipcountry': 'AE' });
  assert.deepEqual(geoHosts(tr), ['groq']);

  // No host source: trusted Cloudflare is used
  ({ y, tr } = await geoYuzu(t, {}, { geo: { trust_cloudflare: true } }));
  tr.push(200, FakeTransport.ok('Gemini'));
  await geoChat(y, { 'cf-ipcountry': 'AE' });
  assert.deepEqual(geoHosts(tr), ['gemini']);
  geoAssertNoCountry(tr, ['AE']);

  // Untrusted Cloudflare header: unknown
  ({ y, tr } = await geoYuzu(t));
  tr.push(200, FakeTransport.ok('Groq'));
  await geoChat(y, { 'cf-ipcountry': 'AE' });
  assert.deepEqual(geoHosts(tr), ['groq']);
});

test("router geo api: the handoff summary is routed with the visitor's country", async (t) => {
  const { y, tr } = await geoYuzu(t, {}, { assistant: { whatsapp: 'https://wa.me/971500000000' } });
  tr.push(200, FakeTransport.ok('Gemini answer'));
  const d = await geoChat(y, {}, 'AE');
  tr.requests = [];
  tr.push(200, FakeTransport.ok('I would like to know about delivery.'));
  const r = await y.post('/handoff', { conversation: d.conversation }, { ip: '10.0.0.9', country: 'AE' });
  assert.equal(r.status, 200);
  assert.deepEqual(geoHosts(tr), ['gemini'], 'summary went to the allowed free tier');
  const row = (await y.db.all("SELECT purpose, conversation_id FROM {ai_usage} WHERE purpose = 'summary'"))[0] ?? null;
  assert.ok(row !== null && Number(row.conversation_id) > 0, 'summary usage row carries the conversation');
});

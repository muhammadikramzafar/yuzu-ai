// Geo routing: Gemini's free tier is tried only for a known country outside the EEA, the UK and
// Switzerland (spec/v0.2.md 4). The country comes only from a trusted source: here CF-IPCountry
// with geo.trust_cloudflare on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, assertPublicError, assertAdminError, postsTo, HOSTS } from './helpers.mjs';

const GEMINI_KEY = 'AIzaConformanceGeminiKey000000001';
const GROQ = 'gsk_conformance0000000000000000key1';
const GEMINI_FREE = { provider: 'gemini', model: 'gemini-3.5-flash-lite' };

async function geminiOnly({ trustCloudflare = false } = {}) {
  const yz = await reset({ keys: { gemini: { key: GEMINI_KEY } } });
  const admin = await yz.adminReady();
  const res = await admin.put('api/ai/chain', { chain: [GEMINI_FREE] });
  assert.equal(res.status, 200, res.text);
  if (trustCloudflare) {
    assert.equal((await admin.put('api/ai', { geo: { trust_cloudflare: true } })).status, 200);
  }
  await yz.clearOutbound();
  return { yz, admin };
}

test('Unknown country: Gemini free is skipped', async () => {
  const { yz } = await geminiOnly();
  const res = await yz.chat('hello');
  assertPublicError(res, 503, 'unavailable');
  assert.equal(postsTo(await yz.outbound(), HOSTS.gemini).length, 0);
});

test('CF-IPCountry is ignored unless geo.trust_cloudflare is on', async () => {
  const { yz } = await geminiOnly();
  assertPublicError(await yz.chat('hello', {}, { headers: { 'CF-IPCountry': 'AE' } }), 503, 'unavailable');
  assert.equal(postsTo(await yz.outbound(), HOSTS.gemini).length, 0);
});

test('Trusted country outside the restricted regions: Gemini free answers', async () => {
  const { yz } = await geminiOnly({ trustCloudflare: true });
  for (const country of ['AE', 'us', 'SA']) {
    const res = await yz.chat('hello', {}, { headers: { 'CF-IPCountry': country } });
    assert.equal(res.status, 200, `${country}: ${res.text}`);
  }
  assert.equal(postsTo(await yz.outbound(), HOSTS.gemini).length, 3);
});

test('Restricted or unknown country codes: Gemini free is skipped', async () => {
  const { yz } = await geminiOnly({ trustCloudflare: true });
  for (const country of ['DE', 'FR', 'GB', 'UK', 'CH', 'NO', 'IS', 'EU', 'GG', 'XX', 'T1', 'ZZ', '', 'A1B']) {
    const res = await yz.chat('hello', {}, { headers: { 'CF-IPCountry': country } });
    assertPublicError(res, 503, 'unavailable');
  }
  assert.equal(postsTo(await yz.outbound(), HOSTS.gemini).length, 0);
});

test('Other providers still answer visitors from anywhere', async () => {
  const yz = await reset({ keys: { gemini: { key: GEMINI_KEY }, groq: { key: GROQ } } });
  const admin = await yz.adminReady();
  await admin.put('api/ai/chain', { chain: [GEMINI_FREE, { provider: 'groq', model: 'openai/gpt-oss-20b' }] });
  await yz.clearOutbound();
  const res = await yz.chat('hello');
  assert.equal(res.status, 200, res.text);
  const out = await yz.outbound();
  assert.equal(postsTo(out, HOSTS.gemini).length, 0);
  assert.equal(postsTo(out, HOSTS.groq).length, 1);
});

test('GET api/ai: Gemini free is geo_only, with a note while no country source is configured', async () => {
  const { admin } = await geminiOnly();
  let ai = await admin.get('api/ai');
  assert.equal(ai.json.geo.source, 'none');
  const entry = ai.json.chain[0];
  assert.equal(entry.provider, 'gemini');
  assert.equal(entry.billing, 'free');
  assert.equal(entry.geo_only, true);
  assert.equal(typeof entry.note, 'string');

  await admin.put('api/ai', { geo: { trust_cloudflare: true } });
  ai = await admin.get('api/ai');
  assert.equal(ai.json.geo.source, 'cloudflare');
  assert.equal(ai.json.chain[0].geo_only, true);
});

test('Gemini on its paid plan is not region-limited', async () => {
  const { yz, admin } = await geminiOnly();
  const keys = (await admin.get('api/keys')).json.providers.find((p) => p.provider === 'gemini');
  assert.deepEqual(keys.geo_restricted, ['EEA', 'UK', 'CH']);
  const plan = await admin.put('api/ai', { plans: { gemini: 'paid' } });
  assert.equal(plan.status, 200, plan.text);
  const after = (await admin.get('api/keys')).json.providers.find((p) => p.provider === 'gemini');
  assert.deepEqual(after.geo_restricted, []);
  // On the paid plan it is a paid entry: still nothing is called in free_only
  assertPublicError(await yz.chat('hello'), 503, 'unavailable');
  assert.equal(postsTo(await yz.outbound(), HOSTS.gemini).length, 0);
});

test('Key test for Gemini free uses the model list, not a completion', async () => {
  const { yz, admin } = await geminiOnly();
  const res = await admin.post('api/keys/test', { provider: 'gemini' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.result.checked_via, 'models');
  assert.equal(postsTo(await yz.outbound(), HOSTS.gemini).length, 0);
  assertAdminError(await admin.post('api/keys/test', { provider: 'gemini', answer: true }), 409, 'paid_off');
});

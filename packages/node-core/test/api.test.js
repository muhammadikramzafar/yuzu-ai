// @ts-check
// Port of packages/php-core/tests/ApiTest.php (same test names).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MockProvider } from '../src/providers/mock-provider.js';
import { fakeTransport, loadFixture } from './support.js';
import { makeYuzu, merge } from './n5-support.js';

/**
 * PHP mock_yuzu(): two mock providers, a WhatsApp and a contact link.
 * @param {{ after(fn: () => unknown): void }} t
 * @param {Record<string, unknown>} [config]
 * @param {boolean} [dev]
 */
export function mockYuzu(t, config = {}, dev = false) {
  return makeYuzu({
    dev,
    providers: [new MockProvider('mock'), new MockProvider('mock-fallback')],
    config: merge({ assistant: { whatsapp: 'https://wa.me/971500000000', contact_url: 'https://example.ae/contact' } }, config),
  }, { t });
}

test('chat from the site origin answers and keeps the conversation', async (t) => {
  const y = await mockYuzu(t);
  const r = await y.post('/chat', { message: 'Hello', page: '/about' }, { ip: '10.0.0.1' });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.match(r.data.conversation, /^[a-f0-9]{32}$/);
  assert.ok(r.data.reply.includes('Test mode'));
  assert.equal(r.headers['Access-Control-Allow-Origin'], 'https://example.ae');
  assert.equal(r.headers['Cache-Control'], 'no-store');

  const r2 = await y.post('/chat', { message: 'Again', conversation: r.data.conversation }, { ip: '10.0.0.1' });
  assert.equal(r2.data.conversation, r.data.conversation);
});

test('fallback works end to end (#429 on the first mock)', async (t) => {
  const y = await mockYuzu(t);
  const r = await y.post('/chat', { message: 'test #429' });
  assert.equal(r.status, 200);
  assert.ok(r.data.reply.includes('mock-fallback'));
});

test('other origins are refused; no origin only in dev mode', async (t) => {
  const y = await mockYuzu(t);
  assert.equal((await y.post('/chat', { message: 'hi' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await y.post('/chat', { message: 'hi' }, { origin: null })).status, 403);
  const evil = await y.post('/chat', { message: 'hi' }, { origin: 'https://evil.example' });
  assert.equal(evil.headers['Access-Control-Allow-Origin'], undefined);

  const dev = await mockYuzu(t, {}, true);
  assert.equal((await dev.post('/chat', { message: 'hi' }, { origin: null })).status, 200);
  assert.equal((await dev.post('/chat', { message: 'hi' }, { origin: 'http://localhost:5173' })).status, 200);
});

test('extra allowed origins work', async (t) => {
  const y = await mockYuzu(t, { allowed_origins: ['https://www.example.ae'] });
  assert.equal((await y.post('/chat', { message: 'hi' }, { origin: 'https://www.example.ae' })).status, 200);
});

test('preflight, 404 and 405', async (t) => {
  const y = await mockYuzu(t);
  const pre = await y.call('OPTIONS', '/chat');
  assert.equal(pre.status, 204);
  assert.equal(pre.headers['Access-Control-Allow-Methods'], 'GET, POST, OPTIONS');
  assert.equal((await y.call('GET', '/nope')).status, 404);
  const r405 = await y.call('GET', '/chat');
  assert.equal(r405.status, 405);
  assert.equal(r405.headers.Allow, 'POST, OPTIONS');
});

test('validation errors use the spec codes, in the message language', async (t) => {
  const y = await mockYuzu(t);
  for (const c of loadFixture('core.json').messages) {
    const message = c.message_repeat ? c.message_repeat.text.repeat(c.message_repeat.times) : c.message;
    const r = await y.post('/chat', { message });
    assert.equal(r.data.ok ? null : r.data.error, c.error, c.name);
  }
  const r = await y.post('/chat', { message: 'ب'.repeat(2001) });
  assert.ok(r.data.message.includes('الرسالة طويلة'));
  assert.ok(r.data.message.includes('2,000'));
  assert.equal(r.data.links[0].url, 'https://wa.me/971500000000');
});

test('per-visitor hourly limit returns 429 with Retry-After', async (t) => {
  const y = await mockYuzu(t, { limits: { per_ip_hour: 2 } });
  assert.equal((await y.post('/chat', { message: 'one' })).status, 200);
  assert.equal((await y.post('/chat', { message: 'two' })).status, 200);
  const r = await y.post('/chat', { message: 'three' });
  assert.equal(r.status, 429);
  assert.equal(r.headers['Retry-After'], '3600');
  assert.equal((await y.post('/chat', { message: 'other visitor' }, { ip: '10.0.0.2' })).status, 200);
});

test('conversation length limit', async (t) => {
  const y = await mockYuzu(t, { limits: { per_conversation: 1 } });
  const c = (await y.post('/chat', { message: 'one' })).data.conversation;
  const r = await y.post('/chat', { message: 'two', conversation: c });
  assert.equal(r.data.error, 'conversation_full');
});

test('visitor IPs are stored hashed, never in plain text', async (t) => {
  const y = await mockYuzu(t);
  await y.post('/chat', { message: 'hi' }, { ip: '203.0.113.9' });
  const dump = JSON.stringify(await y.db.all('SELECT * FROM {conversations}')) + JSON.stringify(await y.db.all('SELECT * FROM {messages}'));
  assert.ok(!dump.includes('203.0.113.9'));
});

test('feedback is always 204 and only counts for the right conversation', async (t) => {
  const y = await mockYuzu(t);
  const d = (await y.post('/chat', { message: 'hi' })).data;
  assert.equal((await y.post('/feedback', { conversation: d.conversation, message_id: d.message_id, value: 'up' })).status, 204);
  assert.equal((await y.post('/feedback', { conversation: '0'.repeat(32), message_id: d.message_id, value: 'down' })).status, 204);
  assert.equal(Number(await y.db.value('SELECT value FROM {feedback} WHERE message_id = ?', [d.message_id])), 1);
});

test('config and health expose no secrets', async (t) => {
  const y = await makeYuzu({ keys: { groq: { key: 'gsk_TOPSECRET' } } }, { t, runtime: { transport: fakeTransport() } });
  const config = await y.call('GET', '/config');
  assert.equal(config.status, 200);
  assert.equal(config.data.ready, true);
  assert.ok(!String(config.body).includes('gsk_TOPSECRET'));
  const health = await y.call('GET', '/health', { origin: null });
  assert.equal(health.status, 200);
  assert.equal(health.data.providers, 2);
  assert.ok(!String(health.body).includes('groq'));
});

test('no providers: not ready, chat answers 503 unavailable', async (t) => {
  const y = await makeYuzu({}, { t });
  assert.equal((await y.call('GET', '/config')).data.ready, false);
  const r = await y.post('/chat', { message: 'hi' });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'unavailable');
});

test('assistant switched off: 503 disabled', async (t) => {
  const y = await mockYuzu(t, { enabled: false });
  assert.equal((await y.post('/chat', { message: 'hi' })).data.error, 'disabled');
});

// Node-only: the widget script, its ETag and HEAD (spec 13)
test('widget.js: served with an ETag from sha256, 304 on match, empty body on HEAD', async (t) => {
  const y = await mockYuzu(t);
  const r = await y.call('GET', '/widget.js', { origin: null });
  assert.equal(r.status, 200);
  assert.equal(r.headers['Cache-Control'], 'public, max-age=300');
  assert.match(r.headers.ETag, /^"[a-f0-9]{32}"$/);
  const again = await y.call('GET', '/widget.js', { origin: null, headers: { 'if-none-match': r.headers.ETag } });
  assert.equal(again.status, 304);
  const head = await y.call('HEAD', '/widget.js', { origin: null });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('a top-level JSON list or invalid JSON reads as an empty request', async (t) => {
  const y = await mockYuzu(t);
  assert.equal((await y.call('POST', '/chat', { raw: '["hi"]' })).data.error, 'invalid');
  assert.equal((await y.call('POST', '/chat', { raw: '{bad' })).data.error, 'invalid');
});

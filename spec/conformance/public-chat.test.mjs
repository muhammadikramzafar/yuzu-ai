// Public API: /chat, /feedback, /config, /health, /widget.js (spec/api.md, spec/week4.md 3-4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  reset, assertShape, assertPublicError, assertNoStore, HEX32,
} from './helpers.mjs';

const CHAT_OK = {
  ok: 'boolean',
  conversation: HEX32,
  message_id: 'integer',
  reply: 'string',
  links: [{ title: 'string', url: 'string' }],
  no_info: 'boolean',
  offer_lead: 'boolean',
};

test('GET /health: shape, no secrets, no-store', async () => {
  const yz = await reset();
  const res = await yz.api('GET', 'health', { origin: null });
  assert.equal(res.status, 200);
  assertShape(res.json, { ok: 'boolean', version: 'string', ready: 'boolean', providers: 'integer' });
  assert.equal(res.json.ok, true);
  assert.equal(res.json.ready, true);
  assert.ok(res.json.providers >= 1);
  assert.deepEqual(Object.keys(res.json).sort(), ['ok', 'providers', 'ready', 'version']);
  assertNoStore(res);
});

test('GET /health: not ready without any AI key', async () => {
  const yz = await reset({ keys: {} });
  const res = await yz.api('GET', 'health', { origin: null });
  assert.equal(res.status, 200);
  assert.equal(res.json.ready, false);
  assert.equal(res.json.providers, 0);
  const config = await yz.api('GET', 'config', { origin: null });
  assert.equal(config.json.ready, false);
  const chat = await yz.chat('hello');
  assertPublicError(chat, 503, 'unavailable');
});

test('GET /config: shape and no secrets', async () => {
  const yz = await reset();
  const res = await yz.api('GET', 'config', { origin: null });
  assert.equal(res.status, 200);
  assertNoStore(res);
  assertShape(res.json, {
    ok: 'boolean',
    version: 'string',
    ready: 'boolean',
    assistant: {
      name: 'string',
      greeting: 'object|array',
      color: /^#[0-9a-fA-F]{6}$/,
      position: /^(right|left)$/,
      theme: /^(auto|light|dark)$/,
      branding: 'boolean',
      starters: { en: ['string'], ar: ['string'] },
      contact: { whatsapp: 'string', url: 'string' },
    },
    limits: { max_input_chars: 'integer' },
    link_hosts: ['string'],
    leads: { enabled: 'boolean', fields: [{ id: 'string', type: 'string', required: 'boolean', label: 'object' }] },
    hours: { enabled: 'boolean' },
    privacy: { require_consent: 'boolean', notice: { en: 'string', ar: 'string' }, policy_url: 'string', chat_days: 'integer' },
    pack: 'string',
  });
  assert.equal(res.json.ready, true);
  assert.equal(res.json.limits.max_input_chars, 2000);
  assert.ok(!res.text.includes('gsk_'), 'a key leaked into /config');
  const ids = res.json.leads.fields.map((f) => f.id);
  assert.deepEqual(ids.slice(0, 2), ['name', 'phone']);
  assert.equal(res.json.leads.fields[0].required, true);
  assert.equal(res.json.leads.fields[1].required, true);
  assert.equal(res.json.leads.fields[1].type, 'phone');
});

test('GET /config: link_hosts lists the site, its www twin, allowed origins and contact links', async () => {
  const yz = await reset({
    config: {
      allowed_origins: ['https://shop.example.com'],
      assistant: { whatsapp: 'https://wa.me/971501234567', contact_url: 'https://help.example.net/contact' },
      privacy: { policy_url: 'https://legal.example.org/privacy' },
    },
  });
  const res = await yz.api('GET', 'config', { origin: null });
  const hosts = res.json.link_hosts;
  for (const h of ['example.ae', 'www.example.ae', 'shop.example.com', 'wa.me', 'help.example.net', 'legal.example.org']) {
    assert.ok(hosts.includes(h), `link_hosts misses ${h}: ${JSON.stringify(hosts)}`);
  }
  assert.equal(res.json.assistant.contact.whatsapp, 'https://wa.me/971501234567');
  assert.equal(res.json.assistant.contact.url, 'https://help.example.net/contact');
});

test('GET /config: theme follows the setting, unknown values fall back to auto', async () => {
  const dark = await reset({ config: { assistant: { theme: 'dark' } } });
  assert.equal((await dark.api('GET', 'config', { origin: null })).json.assistant.theme, 'dark');
  const bogus = await reset({ config: { assistant: { theme: 'neon' } } });
  assert.equal((await bogus.api('GET', 'config', { origin: null })).json.assistant.theme, 'auto');
});

test('POST /chat: answer shape, conversation token kept across messages', async () => {
  const yz = await reset();
  const first = await yz.chat('Do you have villas in Dubai Hills?', { page: '/villas', lang: 'en' });
  assert.equal(first.status, 200, first.text);
  assertShape(first.json, CHAT_OK);
  assert.equal(first.json.ok, true);
  assert.ok(first.json.reply.length > 0);
  assertNoStore(first);

  const second = await yz.chat('And apartments?', { conversation: first.json.conversation });
  assert.equal(second.status, 200);
  assert.equal(second.json.conversation, first.json.conversation);
  assert.ok(second.json.message_id > first.json.message_id);
});

test('POST /chat: validation errors', async () => {
  const yz = await reset();
  assertPublicError(await yz.api('POST', 'chat', { body: {} }), 400, 'invalid');
  assertPublicError(await yz.chat(''), 400, 'invalid');
  assertPublicError(await yz.chat('   \n\t '), 400, 'invalid');
  assertPublicError(await yz.chat('\u0000\u0007'), 400, 'invalid');
  assertPublicError(await yz.api('POST', 'chat', { body: { message: 42 } }), 400, 'invalid');
  assertPublicError(await yz.api('POST', 'chat', { body: 'not json' }), 400, 'invalid');
  assertPublicError(await yz.chat('x'.repeat(2001)), 400, 'too_long');
  assert.equal((await yz.chat('x'.repeat(2000))).status, 200);
});

test('POST /chat: max_input_chars follows the setting', async () => {
  const yz = await reset({ config: { limits: { max_input_chars: 100 } } });
  assert.equal((await yz.api('GET', 'config', { origin: null })).json.limits.max_input_chars, 100);
  assertPublicError(await yz.chat('y'.repeat(101)), 400, 'too_long');
  assert.equal((await yz.chat('y'.repeat(100))).status, 200);
});

test('POST /chat: [[lead]] marker is stripped and offers the lead form', async () => {
  const yz = await reset();
  const res = await yz.chat('Can someone call me back? #lead');
  assert.equal(res.status, 200);
  assert.ok(!res.json.reply.includes('[[lead]]'), 'marker left in the reply');
  assert.equal(res.json.offer_lead, true);
  assert.equal(res.json.no_info, false);
});

test('POST /chat: [[no-info]] marker is stripped and sets no_info', async () => {
  const yz = await reset();
  const res = await yz.chat('What is the price of the moon? #noinfo');
  assert.equal(res.status, 200);
  assert.ok(!res.json.reply.includes('[[no-info]]'), 'marker left in the reply');
  assert.equal(res.json.no_info, true);
  assert.equal(res.json.offer_lead, true, 'leads.offer_on_no_info is on by default');

  const plain = await yz.chat('Hello there');
  assert.equal(plain.json.no_info, false);
  assert.equal(plain.json.offer_lead, false);
});

test('POST /chat: no lead offer for no_info when offer_on_no_info is off or leads are off', async () => {
  const off = await reset({ config: { leads: { offer_on_no_info: false } } });
  assert.equal((await off.chat('Unknown thing #noinfo')).json.offer_lead, false);
  const disabled = await reset({ config: { leads: { enabled: false } } });
  assert.equal((await disabled.chat('Call me #lead')).json.offer_lead, false);
});

test('POST /chat: unavailable when every provider fails, with the conversation token', async () => {
  const yz = await reset();
  const first = await yz.chat('Hello');
  const res = await yz.chat('Please fail #fail', { conversation: first.json.conversation });
  assertPublicError(res, 503, 'unavailable');
  assert.equal(res.json.conversation, first.json.conversation);
  // The unanswered message is not stored: the retry works in the same conversation
  const retry = await yz.chat('Hello again', { conversation: first.json.conversation });
  assert.equal(retry.status, 200);
});

test('POST /chat: unavailable on the first message still returns a conversation token', async () => {
  const yz = await reset();
  const res = await yz.chat('Please fail #fail');
  assertPublicError(res, 503, 'unavailable');
  assert.match(res.json.conversation ?? '', HEX32);
});

test('POST /chat: hourly rate limit (Retry-After 3600)', async () => {
  const yz = await reset({ config: { limits: { per_ip_hour: 2 } } });
  assert.equal((await yz.chat('one')).status, 200);
  assert.equal((await yz.chat('two')).status, 200);
  const res = await yz.chat('three');
  assertPublicError(res, 429, 'rate_limited');
  assert.equal(res.headers.get('retry-after'), '3600');
});

test('POST /chat: daily rate limit (Retry-After 86400)', async () => {
  const yz = await reset({ config: { limits: { per_ip_hour: 10, per_ip_day: 2 } } });
  assert.equal((await yz.chat('one')).status, 200);
  assert.equal((await yz.chat('two')).status, 200);
  const res = await yz.chat('three');
  assertPublicError(res, 429, 'rate_limited');
  assert.equal(res.headers.get('retry-after'), '86400');
});

test('POST /chat: failed answers do not count against the rate limit', async () => {
  const yz = await reset({ config: { limits: { per_ip_hour: 2 } } });
  assert.equal((await yz.chat('fail #fail')).status, 503);
  assert.equal((await yz.chat('fail #fail')).status, 503);
  assert.equal((await yz.chat('one')).status, 200);
  assert.equal((await yz.chat('two')).status, 200);
});

test('POST /chat: conversation_full at the per-conversation limit (visitor messages)', async () => {
  const yz = await reset({ config: { limits: { per_conversation: 2 } } });
  const first = await yz.chat('one');
  assert.equal(first.status, 200);
  const conversation = first.json.conversation;
  assert.equal((await yz.chat('two', { conversation })).status, 200);
  assertPublicError(await yz.chat('three', { conversation }), 400, 'conversation_full');
  // A new conversation is fine
  assert.equal((await yz.chat('four')).status, 200);
});

test('POST /chat: disabled assistant answers 503 disabled', async () => {
  const yz = await reset({ config: { enabled: false } });
  assertPublicError(await yz.chat('hello'), 503, 'disabled');
  assert.equal((await yz.api('GET', 'config', { origin: null })).json.ready, false);
});

test('POST /chat: error links carry the contact links', async () => {
  const yz = await reset({ config: { assistant: { whatsapp: 'https://wa.me/971501234567', contact_url: 'https://example.ae/contact' } } });
  const res = await yz.chat('');
  assertPublicError(res, 400, 'invalid');
  const urls = res.json.links.map((l) => l.url);
  assert.ok(urls.includes('https://wa.me/971501234567'));
  assert.ok(urls.includes('https://example.ae/contact'));
});

test('POST /chat: consent_required until POST /consent when privacy.require_consent is on', async () => {
  const yz = await reset({ config: { privacy: { require_consent: true } } });
  assertPublicError(await yz.chat('hello'), 400, 'consent_required');
  const consent = await yz.api('POST', 'consent', { body: { conversation: null, lang: 'en' } });
  assert.equal(consent.status, 200, consent.text);
  assertShape(consent.json, { ok: 'boolean', conversation: HEX32 });
  const res = await yz.chat('hello', { conversation: consent.json.conversation });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.conversation, consent.json.conversation);
});

test('POST /consent: keeps an existing conversation', async () => {
  const yz = await reset();
  const chat = await yz.chat('hello');
  const res = await yz.api('POST', 'consent', { body: { conversation: chat.json.conversation, lang: 'en' } });
  assert.equal(res.status, 200);
  assert.equal(res.json.conversation, chat.json.conversation);
});

test('POST /feedback: always 204 with no body', async () => {
  const yz = await reset();
  const chat = await yz.chat('hello');
  for (const body of [
    { conversation: chat.json.conversation, message_id: chat.json.message_id, value: 'up' },
    { conversation: chat.json.conversation, message_id: chat.json.message_id, value: 'down' },
    { conversation: '0'.repeat(32), message_id: 999999, value: 'up' },
    { conversation: chat.json.conversation, message_id: chat.json.message_id, value: 'sideways' },
    {},
  ]) {
    const res = await yz.api('POST', 'feedback', { body });
    assert.equal(res.status, 204, JSON.stringify(body));
    assert.equal(res.text, '');
  }
});

test('Unknown route 404 not_found, wrong method 405 method_not_allowed', async () => {
  const yz = await reset();
  assertPublicError(await yz.api('GET', 'nope'), 404, 'not_found');
  const res = await yz.api('GET', 'chat');
  assertPublicError(res, 405, 'method_not_allowed');
  assertPublicError(await yz.api('POST', 'config', { body: {} }), 405, 'method_not_allowed');
  assertNoStore(res);
});

test('OPTIONS preflight from an allowed origin: 204', async () => {
  const yz = await reset();
  const res = await yz.api('OPTIONS', 'chat', { headers: { 'Access-Control-Request-Method': 'POST' } });
  assert.equal(res.status, 204);
});

test('GET /widget.js: any origin, cached 5 minutes, ETag and 304', async () => {
  const yz = await reset();
  const res = await yz.api('GET', 'widget.js', { origin: null });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /javascript/);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('cache-control') ?? '', /public/);
  assert.match(res.headers.get('cache-control') ?? '', /max-age=300/);
  const etag = res.headers.get('etag');
  assert.ok(etag, 'ETag missing');
  assert.ok(res.text.length > 100);

  const again = await yz.api('GET', 'widget.js', { origin: 'https://anywhere.example', headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
  assert.equal(again.text, '');
});

test('GET /widget.js: carries X-Robots-Tag: noindex like every response', async () => {
  const yz = await reset();
  const res = await yz.api('GET', 'widget.js', { origin: null });
  assert.match(res.headers.get('x-robots-tag') ?? '', /noindex/);
});

test('GET /config: working hours block when hours are enabled', async () => {
  const yz = await reset({ config: { hours: { enabled: true, closed_note: { en: 'We reply next morning.' } } } });
  const res = await yz.api('GET', 'config', { origin: null });
  assertShape(res.json.hours, {
    enabled: 'boolean',
    open_now: 'boolean',
    today: 'string|null',
    next_open: 'string|null',
    timezone: 'string',
    closed_note: { en: 'string', ar: 'string' },
  });
  assert.equal(res.json.hours.enabled, true);
  assert.equal(res.json.hours.timezone, 'Asia/Dubai');
  assert.equal(res.json.hours.closed_note.en, 'We reply next morning.');
  if (res.json.hours.next_open !== null) {
    assert.match(res.json.hours.next_open, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  }
});

test('POST /chat: error messages follow the visitor language', async () => {
  const yz = await reset({ config: { limits: { max_input_chars: 100 } } });
  const ar = await yz.chat('مرحبا '.repeat(30), { lang: 'ar' });
  assertPublicError(ar, 400, 'too_long');
  assert.match(ar.json.message, /[؀-ۿ]/, 'Arabic message for an Arabic visitor');
  const en = await yz.chat('hello '.repeat(30), { lang: 'en' });
  assertPublicError(en, 400, 'too_long');
  assert.doesNotMatch(en.json.message, /[؀-ۿ]/);
});

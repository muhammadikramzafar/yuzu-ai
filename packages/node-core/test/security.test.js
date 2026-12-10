// @ts-check
// Port of packages/php-core/tests/SecurityTest.php (same test names); spec/v0.3.md 19 rows 2, 3, 21.
//
// The privacy tests go through the AdminApi (/api/privacy/find, export, erase) as in PHP; the
// core-level privacyMatch() below is AdminApi::privacyMatch() over
// Store.conversationIdsMentioningEmail/Phone and LeadStore.find*, kept for the existing checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/store.js';
import { Phone } from '../src/leads/phone.js';
import { ScriptedProvider } from './n4-support.js';
import { SITE, makeYuzu, merge } from './n5-support.js';
import { AdminClient, ADMIN_PASSWORD } from './n6-support.js';
import { MockProvider } from '../src/providers/mock-provider.js';

/** api_request()'s default visitor address. */
const IP = '10.0.0.1';

/**
 * api_request() for a made app.
 * @param {import('./n5-support.js').Made} y
 * @param {string} path
 * @param {unknown} body
 * @param {string|null} [origin]
 * @param {string} [ip]
 */
function post(y, path, body, origin = SITE, ip = IP) {
  return y.post(path, body, { origin, ip });
}

/**
 * PHP mock_yuzu() (ApiTest.php; api.test.js's mockYuzu, not imported so its tests don't run twice).
 * @param {{ after(fn: () => unknown): void }} t
 * @param {Record<string, unknown>} [config]
 */
function mockYuzu(t, config = {}) {
  return makeYuzu({
    providers: [new MockProvider('mock'), new MockProvider('mock-fallback')],
    config: merge({ assistant: { whatsapp: 'https://wa.me/971500000000', contact_url: 'https://example.ae/contact' } }, config),
  }, { t });
}

/**
 * PHP lead_yuzu() (LeadTest.php), the parts these tests use.
 * @param {{ after(fn: () => unknown): void }} t
 */
function leadYuzu(t) {
  return makeYuzu({
    providers: [new MockProvider('mock')],
    mailer: () => true,
    webhookResolver: () => ['93.184.216.34'],
    config: { site: { name: 'Palm Homes', url: 'https://example.ae' }, assistant: { whatsapp: 'https://wa.me/971500000000' } },
  }, { t });
}

/** PHP lead_body(). @param {Record<string, unknown>} [fields] @param {Record<string, unknown>} [extra] */
function leadBody(fields = {}, extra = {}) {
  return {
    lang: 'en', page: '/listings/123', fields: { name: 'Sara', phone: '050 123 4567', email: 'Sara@Example.com', ...fields }, consent: true, website: '', ...extra,
  };
}

// ------------------------------------------------------------------ rate limits survive /forget

test('security: /forget does not reset the per-IP chat limits (hourly and daily)', async (t) => {
  const y = await mockYuzu(t, { limits: { per_ip_hour: 3, per_ip_day: 100 } });
  let answered = 0;
  for (let i = 0; i < 9; i++) {
    const r = await post(y, '/chat', { message: 'Question ' + i });
    if (r.status === 200) {
      answered++;
      await post(y, '/forget', { conversation: r.data.conversation });
    }
  }
  assert.equal(answered, 3, 'hourly limit counted across forgotten conversations');

  const daily = await mockYuzu(t, { limits: { per_ip_hour: 100, per_ip_day: 2 } });
  answered = 0;
  for (let i = 0; i < 6; i++) {
    const r = await post(daily, '/chat', { message: 'Question ' + i });
    if (r.status === 200) {
      answered++;
      await post(daily, '/forget', { conversation: r.data.conversation });
    } else {
      assert.equal(r.headers['Retry-After'], '86400');
    }
  }
  assert.equal(answered, 2, 'daily limit counted across forgotten conversations');
});

test('security: chat limits are per IP, and a failed answer is not counted', async (t) => {
  const y = await mockYuzu(t, { limits: { per_ip_hour: 1 } });
  assert.equal((await post(y, '/chat', { message: 'one' })).status, 200);
  assert.equal((await post(y, '/chat', { message: 'two' })).status, 429);
  assert.equal((await post(y, '/chat', { message: 'one' }, 'https://example.ae', '10.0.0.2')).status, 200, 'another visitor');

  const yuzu = await makeYuzu({ providers: [new ScriptedProvider('a', ['transient', 'ok'])], config: { site: { name: 'Test Site', url: 'https://example.ae' }, limits: { per_ip_hour: 1 } } }, { t });
  assert.equal((await post(yuzu, '/chat', { message: 'Hello' })).status, 503);
  assert.equal((await post(yuzu, '/chat', { message: 'Hello' })).status, 200, 'the failed try did not use the hour');
});

test('security: /forget does not reset the per-IP lead limit', async (t) => {
  const y = await leadYuzu(t);
  let accepted = 0;
  for (let i = 0; i < 12; i++) {
    const r = await post(y, '/lead', leadBody());
    if (r.status === 200) {
      accepted++;
      await post(y, '/forget', { conversation: r.data.conversation });
    }
  }
  assert.equal(accepted, 5);
});

test('security: invalid lead forms do not use up the lead limit', async (t) => {
  const y = await leadYuzu(t);
  for (let i = 0; i < 8; i++) {
    assert.equal((await post(y, '/lead', leadBody({ phone: '123' }))).status, 422);
  }
  assert.equal((await post(y, '/lead', leadBody())).status, 200);
});

test('security: /forget is rate limited per IP', async (t) => {
  const y = await mockYuzu(t);
  /** @type {number[]} */
  const statuses = [];
  for (let i = 0; i < 40; i++) {
    statuses.push((await post(y, '/forget', { conversation: 'a'.repeat(32) })).status);
  }
  assert.equal(statuses[0], 204);
  assert.ok(statuses.includes(429), 'forget is limited');
  assert.equal((await post(y, '/forget', { conversation: 'a'.repeat(32) }, 'https://example.ae', '10.0.0.7')).status, 204, 'another visitor');
});

// ------------------------------------------------------------------ privacy matching

/**
 * PHP security_chat(): starts a chat from ip with message; returns the conversation token.
 * @param {import('./n5-support.js').Made} y
 * @param {string} message
 * @param {string} ip
 * @returns {Promise<string>}
 */
async function securityChat(y, message, ip) {
  return (await post(y, '/chat', { message }, 'https://example.ae', ip)).data.conversation;
}

/**
 * The matching of AdminApi::privacyMatch() (PHP) for a phone and/or an email: leads by blind
 * index; their conversations are the person's own; other chats that only mention the phone or
 * email are listed apart. Ids newest first, as PHP.
 * @param {import('../src/yuzu.js').Yuzu} yuzu
 * @param {{ phone?: string, email?: string }} body
 */
async function privacyMatch(yuzu, body) {
  const store = yuzu.store();
  const leadStore = yuzu.leads();
  /** @type {Map<number, Record<string, any>>} */
  const leads = new Map();
  /** @type {Set<number>} */
  const mentions = new Set();
  const e164 = body.phone !== undefined ? Phone.normalise(body.phone) : null;
  if (e164 !== null) {
    for (const l of await leadStore.findByPhone(e164)) {
      leads.set(Number(l.id), l);
    }
    for (const cid of await store.conversationIdsMentioningPhone(e164)) {
      mentions.add(cid);
    }
  }
  if (body.email !== undefined) {
    for (const l of await leadStore.findByEmail(body.email)) {
      leads.set(Number(l.id), l);
    }
    for (const cid of await store.conversationIdsMentioningEmail(body.email)) {
      mentions.add(cid);
    }
  }
  /** @type {Set<number>} */
  const conversations = new Set();
  for (const l of leads.values()) {
    if (l.conversation_id !== null) {
      conversations.add(Number(l.conversation_id));
    }
  }
  const desc = (/** @type {number} */ a, /** @type {number} */ b) => b - a;
  return {
    leads: [...leads.keys()].sort(desc),
    conversations: [...conversations].sort(desc),
    mentions: [...mentions].filter((id) => !conversations.has(id)).sort(desc),
  };
}

test('security: privacy email search does not match a longer address that ends with it', async (t) => {
  const y = await leadYuzu(t);
  const ahmad = await securityChat(y, 'Write to me at ahmad@gmail.com please', '10.1.0.1');
  const other = await securityChat(y, 'my mail: x.mad@gmail.com', '10.1.0.2');
  const domain = await securityChat(y, 'try mad@gmail.com.evil.example', '10.1.0.3');
  const mad = await securityChat(y, 'Email MAD@gmail.com, thanks', '10.1.0.4');
  const yuzu = await y.yuzu();

  const f = await privacyMatch(yuzu, { email: 'mad@gmail.com' });
  const ids = [...f.conversations, ...f.mentions];
  const madId = Number((await yuzu.store().conversation(mad))?.id);
  assert.deepEqual(ids, [madId], 'only the whole address matches');
  for (const token of [ahmad, other, domain]) {
    assert.ok((await yuzu.store().conversation(token)) !== null);
  }
});

/**
 * PHP lead_admin(): an admin client that did the setup on a leadYuzu() app.
 * @param {import('./n5-support.js').Made} y
 */
async function adminFor(y) {
  const c = new AdminClient(y);
  await c.json('POST', '/api/setup', { code: await (await y.yuzu()).crypto().setupCode(), password: ADMIN_PASSWORD });
  return c;
}

test('security: privacy email search does not match a longer address that ends with it: export and erase leave bystander chats', async (t) => {
  const y = await leadYuzu(t);
  const c = await adminFor(y);
  const ahmad = await securityChat(y, 'Write to me at ahmad@gmail.com please', '10.1.0.1');
  const other = await securityChat(y, 'my mail: x.mad@gmail.com', '10.1.0.2');
  const domain = await securityChat(y, 'try mad@gmail.com.evil.example', '10.1.0.3');
  const mad = await securityChat(y, 'Email MAD@gmail.com, thanks', '10.1.0.4');
  const yuzu = await y.yuzu();

  const f = await c.json('POST', '/api/privacy/find', { email: 'mad@gmail.com' });
  const found = [...f.conversations.map((/** @type {any} */ x) => x.id), ...(f.mentions ?? []).map((/** @type {any} */ x) => x.id)];
  const madId = Number((await yuzu.store().conversation(mad))?.id);
  assert.deepEqual(found, [madId], 'only the whole address matches');

  const x = await c.call('POST', '/api/privacy/export', { body: { email: 'mad@gmail.com' } });
  assert.ok(!String(x.body).includes('ahmad@gmail.com'), 'bystander chats are never exported');

  await c.json('POST', '/api/privacy/erase', { email: 'mad@gmail.com', confirm: true });
  for (const token of [ahmad, other, domain]) {
    assert.ok((await yuzu.store().conversation(token)) !== null, 'bystander chats are never erased');
  }
});

test('security: privacy phone search finds the number however it was typed', async (t) => {
  const y = await leadYuzu(t);
  const yuzu = await y.yuzu();
  /** @type {number[]} */
  const ids = [];
  const typed = ['call me on 050 123 4567', 'my number 971501234567', 'whatsapp +971-50-123-4567 pls', 'رقمي ٠٥٠١٢٣٤٥٦٧', 'or (050) 1234567.'];
  for (const [i, text] of typed.entries()) {
    ids.push(Number((await yuzu.store().conversation(await securityChat(y, text, '10.2.0.' + i)))?.id));
  }
  /** @type {number[]} */
  const bystanders = [];
  for (const [i, text] of ['call 050 123 4568', 'ref 15012345670', 'id 9715012345678'].entries()) {
    bystanders.push(Number((await yuzu.store().conversation(await securityChat(y, text, '10.3.0.' + i)))?.id));
  }
  const f = await privacyMatch(yuzu, { phone: '+971501234567' });
  const found = [...f.conversations, ...f.mentions].sort((a, b) => a - b);
  assert.deepEqual(found, ids);
  assert.equal(bystanders.length, 3);
});

test('security: chats that only mention the person are listed separately, not exported or erased', async (t) => {
  const y = await leadYuzu(t);
  // Sara's own chat, linked through her lead
  const own = await securityChat(y, 'Do you have villas?', '10.4.0.1');
  await post(y, '/lead', leadBody({}, { conversation: own }), 'https://example.ae', '10.4.0.1');
  // Someone else talking about Sara
  const mention = await securityChat(y, 'My colleague sara@example.com asked me to ask about prices', '10.4.0.2');
  const yuzu = await y.yuzu();
  const ownId = Number((await yuzu.store().conversation(own))?.id);
  const mentionId = Number((await yuzu.store().conversation(mention))?.id);

  const f = await privacyMatch(yuzu, { email: 'sara@example.com' });
  assert.deepEqual(f.conversations, [ownId]);
  assert.deepEqual(f.mentions, [mentionId]);
  assert.equal(f.leads.length, 1);
});

test('security: chats that only mention the person are listed separately, not exported or erased: export and erase', async (t) => {
  const y = await leadYuzu(t);
  const c = await adminFor(y);
  const own = await securityChat(y, 'Do you have villas?', '10.4.0.1');
  await post(y, '/lead', leadBody({}, { conversation: own }), 'https://example.ae', '10.4.0.1');
  const mention = await securityChat(y, 'My colleague sara@example.com asked me to ask about prices', '10.4.0.2');
  const yuzu = await y.yuzu();
  const ownId = Number((await yuzu.store().conversation(own))?.id);
  const mentionId = Number((await yuzu.store().conversation(mention))?.id);
  const col = (/** @type {any[]} */ a) => a.map((x) => x.id);

  const f = await c.json('POST', '/api/privacy/find', { email: 'sara@example.com' });
  assert.deepEqual(col(f.conversations), [ownId]);
  assert.deepEqual(col(f.mentions), [mentionId]);

  const x = await c.call('POST', '/api/privacy/export', { body: { email: 'sara@example.com' } });
  const exported = JSON.parse(String(x.body));
  assert.deepEqual(col(exported.conversations), [ownId]);
  assert.ok(!String(x.body).includes('colleague'));

  const e = await c.json('POST', '/api/privacy/erase', { email: 'sara@example.com', confirm: true });
  assert.equal(e.leads, 1);
  assert.equal(e.conversations, 1);
  assert.deepEqual(col(e.mentions), [mentionId]);
  assert.equal(await yuzu.store().conversation(own), null);
  assert.ok((await yuzu.store().conversation(mention)) !== null, 'mention-only chat left for the admin');
});

test('security: mention matching helpers', () => {
  assert.equal(Store.mentionsEmail('Mail SARA@Example.com.', 'sara@example.com'), true);
  assert.equal(Store.mentionsEmail('<sara@example.com>', 'sara@example.com'), true);
  assert.equal(Store.mentionsEmail('ahmad@gmail.com', 'mad@gmail.com'), false);
  assert.equal(Store.mentionsEmail('a.mad@gmail.com', 'mad@gmail.com'), false);
  assert.equal(Store.mentionsEmail('mad@gmail.company.com', 'mad@gmail.com'), false);
  assert.equal(Store.mentionsEmail('mad@gmail.co', 'mad@gmail.com'), false);

  const n = Phone.normalise;
  assert.equal(Store.mentionsPhone('call 050 123 4567 now', '+971501234567', n), true);
  assert.equal(Store.mentionsPhone('0501234567 or 042345678', '+97142345678', n), true);
  assert.equal(Store.mentionsPhone('nums: 0501234567 0521112222', '+971521112222', n), true);
  assert.equal(Store.mentionsPhone('00971 50 123 4567', '+971501234567', n), true);
  assert.equal(Store.mentionsPhone('1501234567', '+971501234567', n), false);
  assert.equal(Store.mentionsPhone('order 2024-05-01 1234567', '+971501234567', n), false);
});

// Privacy: public /forget (spec/week4.md 4) and the admin privacy tools (spec/week4.md 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, assertShape, assertPublicError, assertAdminError, DATETIME } from './helpers.mjs';

const CONVERSATION_ROW = {
  id: 'integer',
  started_at: DATETIME,
  last_message_at: 'string|null',
  lang: 'string|null',
  start_page: 'string|null',
  message_count: 'integer',
  first_question: 'string|null',
};

const FIND = {
  ok: 'boolean',
  leads: [{ id: 'integer', name: 'string', phone: 'string', email: 'string|null', conversation_id: 'integer|null' }],
  conversations: [CONVERSATION_ROW],
  mentions: [CONVERSATION_ROW],
};

function lead(conversation, fields = {}) {
  return { conversation, lang: 'en', fields: { name: 'Sara', phone: '050 123 4567', email: 'sara@example.com', ...fields }, consent: true, website: '' };
}

// ------------------------------------------------------------------ /forget

test('POST /forget: 204, the conversation and its leads are gone', async () => {
  const yz = await reset();
  const chat = await yz.chat('hello');
  const token = chat.json.conversation;
  assert.equal((await yz.api('POST', 'lead', { body: lead(token) })).status, 200);
  const admin = await yz.adminReady();
  assert.equal((await admin.get('api/conversations')).json.total, 1);

  const res = await yz.api('POST', 'forget', { body: { conversation: token } });
  assert.equal(res.status, 204);
  assert.equal(res.text, '');
  assert.equal((await admin.get('api/conversations')).json.total, 0);
  assert.equal((await admin.get('api/leads')).json.total, 0);

  // The old token starts a new conversation
  const next = await yz.chat('hello again', { conversation: token });
  assert.equal(next.status, 200);
  assert.notEqual(next.json.conversation, token);
});

test('POST /forget: unknown and missing tokens also answer 204', async () => {
  const yz = await reset();
  assert.equal((await yz.api('POST', 'forget', { body: { conversation: '0'.repeat(32) } })).status, 204);
  assert.equal((await yz.api('POST', 'forget', { body: {} })).status, 204);
});

test('POST /forget: 20 per visitor per hour (429, Retry-After 3600)', async () => {
  const yz = await reset();
  for (let i = 0; i < 20; i++) {
    assert.equal((await yz.api('POST', 'forget', { body: { conversation: '0'.repeat(32) } })).status, 204);
  }
  const res = await yz.api('POST', 'forget', { body: { conversation: '0'.repeat(32) } });
  assertPublicError(res, 429, 'rate_limited');
  assert.equal(res.headers.get('retry-after'), '3600');
});

test('POST /forget never resets the /chat limit', async () => {
  const yz = await reset({ config: { limits: { per_ip_hour: 2 } } });
  const one = await yz.chat('one');
  assert.equal((await yz.chat('two', { conversation: one.json.conversation })).status, 200);
  assert.equal((await yz.api('POST', 'forget', { body: { conversation: one.json.conversation } })).status, 204);
  assertPublicError(await yz.chat('three'), 429, 'rate_limited');
});

test('POST /forget never resets the /lead limit', async () => {
  const yz = await reset();
  for (let i = 0; i < 5; i++) {
    const res = await yz.api('POST', 'lead', { body: lead(undefined, { email: '' }) });
    assert.equal(res.status, 200, res.text);
    assert.equal((await yz.api('POST', 'forget', { body: { conversation: res.json.conversation ?? '0'.repeat(32) } })).status, 204);
  }
  assertPublicError(await yz.api('POST', 'lead', { body: lead(undefined, { email: '' }) }), 429, 'rate_limited');
});

// ------------------------------------------------------------------ admin privacy tools

/** A lead in conversation A; conversation B only mentions the email and phone. */
async function seed() {
  const yz = await reset();
  const a = await yz.chat('I want to buy a villa');
  assert.equal((await yz.api('POST', 'lead', { body: lead(a.json.conversation) })).status, 200);
  const b = await yz.chat('My friend is sara@example.com, call her on 971 50 123 4567');
  const c = await yz.chat('Write to ahmad@example.com please');
  const admin = await yz.adminReady();
  const convs = (await admin.get('api/conversations')).json.items;
  const idOf = (q) => convs.find((x) => (x.first_question ?? '').startsWith(q))?.id;
  return { yz, admin, ids: { a: idOf('I want'), b: idOf('My friend'), c: idOf('Write to') } };
}

test('POST api/privacy/find: leads, linked conversations and mentions', async () => {
  const { admin, ids } = await seed();
  const byEmail = await admin.post('api/privacy/find', { email: 'SARA@example.com' });
  assert.equal(byEmail.status, 200, byEmail.text);
  assertShape(byEmail.json, FIND);
  assert.equal(byEmail.json.leads.length, 1);
  assert.deepEqual(byEmail.json.conversations.map((c) => c.id), [ids.a]);
  assert.deepEqual(byEmail.json.mentions.map((c) => c.id), [ids.b]);

  const byPhone = await admin.post('api/privacy/find', { phone: '+971501234567' });
  assert.equal(byPhone.json.leads.length, 1);
  assert.deepEqual(byPhone.json.mentions.map((c) => c.id), [ids.b], 'a phone typed another way is still a mention');

  // A whole address only: mad@example.com is not ahmad@example.com
  const partial = await admin.post('api/privacy/find', { email: 'mad@example.com' });
  assert.equal(partial.status, 200);
  assert.deepEqual(partial.json.leads, []);
  assert.deepEqual(partial.json.mentions, []);

  const ref = (await admin.get('api/leads')).json.items[0].ref;
  const byRef = await admin.post('api/privacy/find', { ref: ref.toLowerCase() });
  assert.equal(byRef.status, 200);
  assert.deepEqual(byRef.json.conversations.map((c) => c.id), [ids.a]);
  assert.equal(byRef.json.leads.length, 1);

  // The conversation list search matches the ref too
  const search = await admin.get('api/conversations?q=' + encodeURIComponent(ref));
  assert.deepEqual(search.json.items.map((c) => c.id), [ids.a]);
});

test('POST api/privacy/find: validation', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  assertAdminError(await admin.post('api/privacy/find', {}), 422, 'invalid');
  const phone = await admin.post('api/privacy/find', { phone: 'abc' });
  assertAdminError(phone, 422, 'invalid');
  assert.ok('phone' in phone.json.fields);
  const email = await admin.post('api/privacy/find', { email: 'not-an-email' });
  assertAdminError(email, 422, 'invalid');
  assert.ok('email' in email.json.fields);
  const ref = await admin.post('api/privacy/find', { ref: 'nope' });
  assertAdminError(ref, 422, 'invalid');
  assert.ok('ref' in ref.json.fields);
});

test('POST api/privacy/export: a JSON download of leads and conversations, never mentions', async () => {
  const { admin, ids } = await seed();
  const res = await admin.post('api/privacy/export', { email: 'sara@example.com' });
  assert.equal(res.status, 200, res.text);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  assert.match(res.headers.get('content-disposition') ?? '', /^attachment/);
  const data = JSON.parse(res.text);
  assertShape(data, {
    leads: [{ id: 'integer', phone: 'string' }],
    conversations: [{ id: 'integer', messages: [{ role: /^(user|assistant)$/, content: 'string', created_at: DATETIME }] }],
  });
  assert.ok(!('mentions' in data));
  assert.deepEqual(data.conversations.map((c) => c.id), [ids.a]);
  assert.ok(!res.text.includes('My friend is'), 'a mention was exported');
});

test('POST api/privacy/erase: needs confirm, deletes leads and conversations, lists mentions', async () => {
  const { admin, ids } = await seed();
  const noConfirm = await admin.post('api/privacy/erase', { email: 'sara@example.com' });
  assertAdminError(noConfirm, 422, 'invalid');
  assert.ok('confirm' in noConfirm.json.fields);

  const res = await admin.post('api/privacy/erase', { email: 'sara@example.com', confirm: true });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', leads: 'integer', conversations: 'integer', mentions: [CONVERSATION_ROW] });
  assert.equal(res.json.leads, 1);
  assert.equal(res.json.conversations, 1);
  assert.deepEqual(res.json.mentions.map((c) => c.id), [ids.b]);

  const after = await admin.post('api/privacy/find', { email: 'sara@example.com' });
  assert.deepEqual(after.json.leads, []);
  assert.deepEqual(after.json.conversations, []);
  // Mentions are not deleted
  assert.equal((await admin.get(`api/conversations/${ids.b}`)).status, 200);
  assertAdminError(await admin.get(`api/conversations/${ids.a}`), 404, 'not_found');
});

test('GET api/privacy/policy-text: en and ar paragraphs naming the providers', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.get('api/privacy/policy-text');
  assert.equal(res.status, 200);
  assertShape(res.json, { ok: 'boolean', en: 'string', ar: 'string' });
  assert.ok(res.json.en.includes('Groq'), res.json.en);
  assert.ok(res.json.ar.length > 0);
});

test('Admin conversations: list and detail shapes', async () => {
  const yz = await reset();
  const chat = await yz.chat('hello #noinfo', { page: '/villas' });
  const admin = await yz.adminReady();
  const list = await admin.get('api/conversations?page=1&per_page=25');
  assert.equal(list.status, 200);
  assertShape(list.json, { ok: 'boolean', items: [CONVERSATION_ROW], total: 'integer', page: 'integer', per_page: 'integer' });
  assert.equal(list.json.per_page, 25);
  const id = list.json.items[0].id;
  const detail = await admin.get(`api/conversations/${id}`);
  assert.equal(detail.status, 200);
  assertShape(detail.json, {
    ok: 'boolean',
    conversation: { id: 'integer' },
    messages: [{ id: 'integer', role: /^(user|assistant)$/, content: 'string', created_at: DATETIME, links: [{ title: 'string', url: 'string' }], no_info: 'boolean', feedback: 'integer|null' }],
  });
  const assistant = detail.json.messages.find((m) => m.role === 'assistant');
  assert.equal(assistant.no_info, true);
  assert.ok(!assistant.content.includes('[[no-info]]'));
  assert.equal(detail.json.messages.length, 2);
  void chat;

  const unanswered = await admin.get('api/unanswered?days=30');
  assert.equal(unanswered.status, 200);
  assertShape(unanswered.json, { ok: 'boolean', items: [{ question: 'string', answer: 'string|null', created_at: DATETIME, conversation_id: 'integer', reason: /^(no_info|down)$/ }] });
  assert.equal(unanswered.json.items.length, 1);

  const del = await admin.del(`api/conversations/${id}`);
  assert.equal(del.status, 200);
  assertAdminError(await admin.get(`api/conversations/${id}`), 404, 'not_found');
});

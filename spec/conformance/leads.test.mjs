// Public API: /lead and /handoff (spec/week4.md 3-4), checked through the admin leads list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, assertShape, assertPublicError, HEX32, DATETIME } from './helpers.mjs';

const WHATSAPP = { assistant: { whatsapp: 'https://wa.me/971501234567' } };

function lead(fields = {}, extra = {}) {
  return { lang: 'en', page: '/villas', fields: { name: 'Sara', phone: '050 123 4567', ...fields }, consent: true, website: '', ...extra };
}

const LEAD_ROW = {
  id: 'integer',
  created_at: DATETIME,
  name: 'string',
  phone: 'string',
  email: 'string|null',
  fields: 'object|array',
  status: /^(new|contacted|closed)$/,
  page: 'string|null',
  lang: 'string',
  conversation_id: 'integer|null',
  ref: 'string|null',
  notified: 'boolean',
};

test('POST /lead: success shape, stored with an E.164 phone', async () => {
  const yz = await reset();
  const chat = await yz.chat('I want a viewing #lead');
  const res = await yz.api('POST', 'lead', { body: lead({ email: 'sara@example.com', message: 'Call after 5' }, { conversation: chat.json.conversation }) });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', lead_id: 'integer', message: 'string' });
  assert.equal(res.json.ok, true);
  assert.ok(res.json.message.includes('Sara'));

  const admin = await yz.adminReady();
  const list = await admin.get('api/leads');
  assert.equal(list.status, 200);
  assertShape(list.json, { ok: 'boolean', items: [LEAD_ROW], total: 'integer', page: 'integer', per_page: 'integer' });
  assert.equal(list.json.total, 1);
  const row = list.json.items[0];
  assert.equal(row.id, res.json.lead_id);
  assert.equal(row.phone, '+971501234567');
  assert.equal(row.email, 'sara@example.com');
  assert.equal(row.status, 'new');
  assert.match(row.ref ?? '', /^YZ-[A-Z0-9]{4}$/);

  const detail = await admin.get(`api/leads/${row.id}`);
  assert.equal(detail.status, 200);
  assertShape(detail.json, { ok: 'boolean', lead: { id: 'integer', message: 'string|null', note: 'string|null', consent_at: DATETIME }, conversation: 'object|null' });
});

test('POST /lead: consent is required', async () => {
  const yz = await reset();
  assertPublicError(await yz.api('POST', 'lead', { body: lead({}, { consent: false }) }), 400, 'consent_required');
  assertPublicError(await yz.api('POST', 'lead', { body: lead({}, { consent: 'yes' }) }), 400, 'consent_required');
  const body = lead();
  delete body.consent;
  assertPublicError(await yz.api('POST', 'lead', { body }), 400, 'consent_required');
});

test('POST /lead: honeypot answers 200 but stores nothing', async () => {
  const yz = await reset();
  const res = await yz.api('POST', 'lead', { body: lead({}, { website: 'http://spam.example' }) });
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  const admin = await yz.adminReady();
  assert.equal((await admin.get('api/leads')).json.total, 0);
});

test('POST /lead: validation answers 422 lead_invalid with fields', async () => {
  const yz = await reset();
  const cases = [
    [{ name: '' }, 'name'],
    [{ phone: '' }, 'phone'],
    [{ phone: '12345' }, 'phone'],
    [{ phone: '+971 59 123 4567' }, 'phone'],
    [{ phone: '+971 50 123 456' }, 'phone'],
    [{ phone: 'call me' }, 'phone'],
    [{ email: 'not-an-email' }, 'email'],
    [{ email: 'a'.repeat(185) + '@x.com' }, 'email'],
    [{ name: 'n'.repeat(81) }, 'name'],
  ];
  for (const [fields, key] of cases) {
    const res = await yz.api('POST', 'lead', { body: lead(fields) });
    assert.equal(res.status, 422, `${JSON.stringify(fields).slice(0, 60)}: ${res.text}`);
    assertShape(res.json, { ok: 'boolean', error: 'string', message: 'string', links: 'array', fields: 'object' });
    assert.equal(res.json.error, 'lead_invalid');
    assert.ok(key in res.json.fields, `${JSON.stringify(fields).slice(0, 60)} should flag ${key}: ${JSON.stringify(res.json.fields)}`);
  }
  // Invalid forms don't count against the hourly lead limit (5)
  assert.equal((await yz.api('POST', 'lead', { body: lead() })).status, 200);
});

test('POST /lead: email required when the setting says so', async () => {
  const yz = await reset({ config: { leads: { fields: { email: 'required' } } } });
  const res = await yz.api('POST', 'lead', { body: lead({ email: '' }) });
  assert.equal(res.status, 422);
  assert.ok('email' in res.json.fields);
});

test('POST /lead: phone normalisation to E.164', async () => {
  const cases = [
    ['050 123 4567', '+971501234567'],
    ['0501234567', '+971501234567'],
    ['501234567', '+971501234567'],
    ['00971 50-123-4567', '+971501234567'],
    ['(04) 123 4567', '+97141234567'],
    ['+44 20 7946 0958', '+442079460958'],
    ['٠٥٠١٢٣٤٥٦٧', '+971501234567'],
    ['971501234567', '+971501234567'],
  ];
  // 5 valid leads per visitor per hour: a fresh instance for each batch
  for (let i = 0; i < cases.length; i += 4) {
    const yz = await reset();
    const batch = cases.slice(i, i + 4);
    for (const [typed] of batch) {
      const res = await yz.api('POST', 'lead', { body: lead({ phone: typed }) });
      assert.equal(res.status, 200, `${typed}: ${res.text}`);
    }
    const admin = await yz.adminReady();
    const items = (await admin.get('api/leads')).json.items;
    const phones = items.map((it) => it.phone).sort();
    assert.deepEqual(phones, batch.map(([, e164]) => e164).sort());
  }
});

test('POST /lead: 5 per visitor per hour (429, Retry-After 3600)', async () => {
  const yz = await reset();
  for (let i = 0; i < 5; i++) {
    const res = await yz.api('POST', 'lead', { body: lead({ name: `Visitor ${i}` }) });
    assert.equal(res.status, 200, res.text);
  }
  const res = await yz.api('POST', 'lead', { body: lead() });
  assertPublicError(res, 429, 'rate_limited');
  assert.equal(res.headers.get('retry-after'), '3600');
});

test('POST /lead: 3 per conversation', async () => {
  const yz = await reset();
  const chat = await yz.chat('hello');
  const conversation = chat.json.conversation;
  for (let i = 0; i < 3; i++) {
    assert.equal((await yz.api('POST', 'lead', { body: lead({}, { conversation }) })).status, 200);
  }
  assertPublicError(await yz.api('POST', 'lead', { body: lead({}, { conversation }) }), 429, 'rate_limited');
});

test('POST /lead: 404 not_found when leads are disabled', async () => {
  const yz = await reset({ config: { leads: { enabled: false } } });
  assertPublicError(await yz.api('POST', 'lead', { body: lead() }), 404, 'not_found');
  const config = await yz.api('GET', 'config', { origin: null });
  assert.equal(config.json.leads.enabled, false);
});

test('POST /chat: no lead offer once a lead was saved in the conversation', async () => {
  const yz = await reset();
  const first = await yz.chat('Call me please #lead');
  assert.equal(first.json.offer_lead, true);
  const conversation = first.json.conversation;
  assert.equal((await yz.api('POST', 'lead', { body: lead({}, { conversation }) })).status, 200);
  const again = await yz.chat('Call me again #lead', { conversation });
  assert.equal(again.status, 200);
  assert.equal(again.json.offer_lead, false);
});

test('POST /lead: pack fields come on top (real_estate)', async () => {
  const yz = await reset({ config: { pack: 'real_estate' } });
  const config = await yz.api('GET', 'config', { origin: null });
  assert.equal(config.json.pack, 'real_estate');
  const interest = config.json.leads.fields.find((f) => f.id === 'interest');
  assert.ok(interest, 'interest field from the pack');
  assert.equal(interest.type, 'choice');
  assert.ok(Array.isArray(interest.options) && interest.options.length > 0);
  const missing = await yz.api('POST', 'lead', { body: lead() });
  assert.equal(missing.status, 422);
  assert.ok('interest' in missing.json.fields);
  const ok = await yz.api('POST', 'lead', { body: lead({ interest: interest.options[0].value }) });
  assert.equal(ok.status, 200, ok.text);
});

// ------------------------------------------------------------------ handoff

test('POST /handoff: WhatsApp link with a ref', async () => {
  const yz = await reset({ config: WHATSAPP });
  const chat = await yz.chat('I want a 4 bedroom villa in Dubai Hills');
  const res = await yz.api('POST', 'handoff', { body: { conversation: chat.json.conversation, lang: 'en' } });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', url: 'string', ref: /^YZ-[A-Z0-9]{4}$/ });
  const url = new URL(res.json.url);
  assert.equal(url.origin + url.pathname, 'https://wa.me/971501234567');
  const text = url.searchParams.get('text') ?? '';
  assert.ok(text.includes(res.json.ref), 'the text carries the ref');
  assert.ok(text.length <= 600, `text is ${text.length} chars`);

  // The same conversation keeps its ref
  const again = await yz.api('POST', 'handoff', { body: { conversation: chat.json.conversation, lang: 'en' } });
  assert.equal(again.json.ref, res.json.ref);
});

test('POST /handoff: works without a conversation (greeting only)', async () => {
  const yz = await reset({ config: WHATSAPP });
  const res = await yz.api('POST', 'handoff', { body: { lang: 'en' } });
  assert.equal(res.status, 200, res.text);
  assert.ok(res.json.url.startsWith('https://wa.me/971501234567'));
});

test('POST /handoff: 404 not_found without a WhatsApp number', async () => {
  const yz = await reset();
  assertPublicError(await yz.api('POST', 'handoff', { body: { lang: 'en' } }), 404, 'not_found');
});

test('POST /handoff: 10 per visitor per hour', async () => {
  const yz = await reset({ config: WHATSAPP });
  for (let i = 0; i < 10; i++) {
    assert.equal((await yz.api('POST', 'handoff', { body: { lang: 'en' } })).status, 200);
  }
  const res = await yz.api('POST', 'handoff', { body: { lang: 'en' } });
  assertPublicError(res, 429, 'rate_limited');
  assert.equal(res.headers.get('retry-after'), '3600');
});

test('POST /consent: creates a conversation token', async () => {
  const yz = await reset();
  const res = await yz.api('POST', 'consent', { body: { conversation: null, lang: 'en' } });
  assert.equal(res.status, 200);
  assertShape(res.json, { ok: 'boolean', conversation: HEX32 });
});

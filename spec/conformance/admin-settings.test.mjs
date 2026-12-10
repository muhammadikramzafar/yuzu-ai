// Admin API: settings, locked paths, facts, packs, leads admin, webhook key (spec/admin-api.md, spec/week4.md 1, 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, assertShape, assertAdminError, DATETIME } from './helpers.mjs';

test('GET api/settings: shape, host-set paths are locked', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.get('api/settings');
  assert.equal(res.status, 200);
  assertShape(res.json, {
    ok: 'boolean',
    settings: {
      enabled: 'boolean',
      site: { name: 'string', url: 'string', description: 'string' },
      assistant: {
        name: 'string', topics: 'string', extra_scope: 'string', contact_url: 'string', whatsapp: 'string',
        greeting: { en: 'string', ar: 'string' }, starters: { en: 'array', ar: 'array' },
        color: 'string', position: 'string', branding: 'boolean',
      },
      allowed_origins: 'array',
      limits: { per_ip_hour: 'integer', per_ip_day: 'integer', per_conversation: 'integer', max_input_chars: 'integer' },
      retention: { chat_days: 'integer' },
    },
    locked: ['string'],
    webhook_key: /^[a-f0-9]{64}$/,
  });
  assert.equal(res.json.settings.site.url, 'https://example.ae');
  for (const path of ['site.url', 'site.name']) {
    assert.ok(res.json.locked.includes(path), `${path} is set by the host config: ${JSON.stringify(res.json.locked)}`);
  }
  assert.ok(!('ai' in res.json.settings) && !('chain' in res.json.settings) && !('keys' in res.json.settings));
});

test('PUT api/settings: locked paths are invalid and keep their value', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.put('api/settings', { site: { url: 'https://other.example' } });
  assertAdminError(res, 422, 'invalid');
  assert.ok('site.url' in res.json.fields, JSON.stringify(res.json.fields));
  assert.equal((await admin.get('api/settings')).json.settings.site.url, 'https://example.ae');
});

test('PUT api/settings: saves a subset and answers like GET', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.put('api/settings', {
    assistant: { color: '#123abc', position: 'left', whatsapp: '+971 50 123 4567', greeting: { en: 'Hello!' }, starters: { en: ['Prices?', 'Viewings?'] } },
    allowed_origins: ['https://shop.example.com'],
    limits: { per_ip_hour: 30 },
  });
  assert.equal(res.status, 200, res.text);
  const s = res.json.settings;
  assert.equal(s.assistant.color, '#123abc');
  assert.equal(s.assistant.position, 'left');
  assert.equal(s.assistant.whatsapp, 'https://wa.me/971501234567', 'a phone number is stored as a wa.me link');
  assert.equal(s.assistant.greeting.en, 'Hello!');
  assert.deepEqual(s.assistant.starters.en, ['Prices?', 'Viewings?']);
  assert.deepEqual(s.allowed_origins, ['https://shop.example.com']);
  assert.equal(s.limits.per_ip_hour, 30);
  assert.equal(s.limits.per_ip_day, 60, 'other leaves unchanged');

  // The public config follows
  const config = await yz.api('GET', 'config', { origin: null });
  assert.equal(config.json.assistant.color, '#123abc');
  assert.equal(config.json.assistant.position, 'left');
  assert.ok(config.json.link_hosts.includes('shop.example.com'));
  // ... and the new allowed origin works
  assert.equal((await yz.chat('hello', {}, { origin: 'https://shop.example.com' })).status, 200);
});

test('PUT api/settings: validation errors keyed by path, nothing saved', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const cases = [
    [{ enabled: 'yes' }, 'enabled'],
    [{ assistant: { color: 'red' } }, 'assistant.color'],
    [{ assistant: { position: 'top' } }, 'assistant.position'],
    [{ assistant: { name: '' } }, 'assistant.name'],
    [{ assistant: { contact_url: 'ftp://example.ae' } }, 'assistant.contact_url'],
    [{ assistant: { whatsapp: 'not a number' } }, 'assistant.whatsapp'],
    [{ assistant: { starters: { en: ['a', 'b', 'c', 'd', 'e'] } } }, 'assistant.starters.en'],
    [{ allowed_origins: ['https://example.com/path'] }, 'allowed_origins'],
    [{ limits: { per_ip_hour: 0 } }, 'limits.per_ip_hour'],
    [{ limits: { per_ip_hour: 501 } }, 'limits.per_ip_hour'],
    [{ limits: { per_conversation: 1 } }, 'limits.per_conversation'],
    [{ limits: { max_input_chars: 99 } }, 'limits.max_input_chars'],
    [{ retention: { chat_days: 366 } }, 'retention.chat_days'],
    [{ retention: { lead_days: 2000 } }, 'retention.lead_days'],
    [{ leads: { notify_email: 'nope' } }, 'leads.notify_email'],
    [{ leads: { webhook_url: 'http://hooks.example.com/x' } }, 'leads.webhook_url'],
    [{ hours: { timezone: 'Mars/Olympus' } }, 'hours.timezone'],
    [{ pack: 'unknown_pack' }, 'pack'],
    [{ privacy: { policy_url: 'javascript:alert(1)' } }, 'privacy.policy_url'],
    [{ unknown: { path: 1 } }, null],
  ];
  for (const [body, key] of cases) {
    const res = await admin.put('api/settings', body);
    assertAdminError(res, 422, 'invalid');
    assertShape(res.json, { fields: 'object' });
    if (key !== null) assert.ok(key in res.json.fields, `${JSON.stringify(body)} should flag ${key}: ${JSON.stringify(res.json.fields)}`);
  }
  // A valid leaf next to an invalid one is not saved either
  const mixed = await admin.put('api/settings', { assistant: { color: '#00ff00', position: 'top' } });
  assertAdminError(mixed, 422, 'invalid');
  assert.notEqual((await admin.get('api/settings')).json.settings.assistant.color, '#00ff00');
});

test('Facts: create, list, update, delete, validation', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const FACT = { id: 'integer', topic: 'string', fact: 'string', lang: 'string', url: 'string|null', always: 'boolean', active: 'boolean', updated_at: DATETIME };
  const created = await admin.post('api/facts', { topic: 'Opening hours', fact: 'We are open 9 to 6, Monday to Friday.', lang: 'en' });
  assert.equal(created.status, 200, created.text);
  assertShape(created.json, { ok: 'boolean', fact: FACT });
  const id = created.json.fact.id;

  const list = await admin.get('api/facts');
  assertShape(list.json, { ok: 'boolean', items: [FACT], total: 'integer', page: 'integer', per_page: 'integer' });
  assert.equal(list.json.total, 1);

  const updated = await admin.put(`api/facts/${id}`, { always: true });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.fact.always, true);
  assert.equal(updated.json.fact.topic, 'Opening hours');

  assertAdminError(await admin.post('api/facts', { topic: '', fact: 'x' }), 422, 'invalid');
  assertAdminError(await admin.post('api/facts', { topic: 'x', fact: 'y', lang: 'fr' }), 422, 'invalid');
  assertAdminError(await admin.post('api/facts', { topic: 'x', fact: 'y', url: 'ftp://x' }), 422, 'invalid');
  assertAdminError(await admin.put('api/facts/999999', { always: true }), 404, 'not_found');

  assert.equal((await admin.del(`api/facts/${id}`)).status, 200);
  assert.equal((await admin.get('api/facts')).json.total, 0);
});

test('Packs list', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.get('api/packs');
  assert.equal(res.status, 200);
  assertShape(res.json, { ok: 'boolean', items: [{ id: 'string', label: 'object', topics: 'string', starters: 'object', lead_fields: 'array' }] });
  const ids = res.json.items.map((p) => p.id);
  for (const id of ['general', 'real_estate']) assert.ok(ids.includes(id), id);
});

test('Leads admin: update status and note, CSV export with injection guard', async () => {
  const yz = await reset();
  const lead = await yz.api('POST', 'lead', {
    body: { lang: 'en', fields: { name: '=HYPERLINK("http://evil")', phone: '050 123 4567' }, consent: true, website: '' },
  });
  assert.equal(lead.status, 200, lead.text);
  const admin = await yz.adminReady();
  const id = lead.json.lead_id;

  const upd = await admin.put(`api/leads/${id}`, { status: 'contacted', note: 'Called on Monday' });
  assert.equal(upd.status, 200, upd.text);
  assert.equal(upd.json.lead.status, 'contacted');
  assertAdminError(await admin.put(`api/leads/${id}`, { status: 'won' }), 422, 'invalid');
  assertAdminError(await admin.put(`api/leads/${id}`, { note: 'n'.repeat(1001) }), 422, 'invalid');

  assert.equal((await admin.get('api/leads?status=contacted')).json.total, 1);
  assert.equal((await admin.get('api/leads?status=new')).json.total, 0);

  const csv = await admin.get('api/leads/export.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition') ?? '', /^attachment/);
  assert.ok(csv.text.startsWith('﻿'), 'UTF-8 BOM');
  assert.ok(csv.text.includes("'=HYPERLINK"), 'a formula cell is prefixed with a quote');

  assert.equal((await admin.del(`api/leads/${id}`)).status, 200);
  assertAdminError(await admin.get(`api/leads/${id}`), 404, 'not_found');
});

test('Webhook key: regenerated as 64 hex, shown in settings', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const before = (await admin.get('api/settings')).json.webhook_key;
  const res = await admin.post('api/leads/webhook-key', {});
  assert.equal(res.status, 200);
  assertShape(res.json, { ok: 'boolean', webhook_key: /^[a-f0-9]{64}$/ });
  assert.notEqual(res.json.webhook_key, before);
  assert.equal((await admin.get('api/settings')).json.webhook_key, res.json.webhook_key);
});

test('Lead test notification: outcome only', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.post('api/leads/test-notify', {});
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, { ok: 'boolean', email: /^(sent|off|failed)$/, webhook: /^(sent|off|failed)$/ });
  assert.equal(res.json.email, 'off');
  assert.equal(res.json.webhook, 'off');
});

test('Paged lists: per_page is capped at 100', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const res = await admin.get('api/conversations?page=1&per_page=1000');
  assert.equal(res.status, 200);
  assert.ok(res.json.per_page <= 100);
});

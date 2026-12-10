// @ts-check
// Direct unit tests of SettingsForm and AiSettingsForm (src/admin/*-form.js): every rule of the
// Settings table and the PUT api/ai table in spec/admin-api.md, unknown and locked paths, the AI
// paths SettingsForm refuses, prototype-pollution paths and the confirm rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SettingsForm } from '../src/admin/settings-form.js';
import { AiSettingsForm } from '../src/admin/ai-settings-form.js';
import { makeYuzu, T0 } from './n5-support.js';
import { makeAdmin } from './n6-support.js';

/**
 * @param {{ after(fn: () => unknown): void }} t
 * @param {Record<string, any>} [config] host config (merged into site "Test Site")
 */
async function forms(t, config = {}) {
  const y = await makeYuzu({ config }, { t });
  const yuzu = await y.yuzu();
  const form = new SettingsForm(yuzu.settings(), yuzu.packs().ids(), { zones: yuzu.zones() });
  /** @type {number[]} */
  const reopened = [];
  const budget = /** @type {any} */ ({ reopen: async () => { reopened.push(1); }, confirmed: () => false });
  const ai = new AiSettingsForm(yuzu.settings(), yuzu.catalog(), budget, yuzu.store(), { now: () => T0 });
  return { y, yuzu, form, ai, reopened, settings: yuzu.settings() };
}

/** Validate one body and return [clean, errors] as plain objects. */
/** @param {SettingsForm} form @param {unknown} body */
function v(form, body) {
  const [clean, errors] = form.validate(body);
  return [{ ...clean }, { ...errors }];
}

const long = (/** @type {number} */ n, c = 'a') => c.repeat(n);

/** { a: { b: value } } for "a.b" */
const nest = (/** @type {string} */ path, /** @type {unknown} */ value) => {
  const body = {};
  path.split('.').reduce((/** @type {any} */ n, k, i, a) => (n[k] = i === a.length - 1 ? value : {}), body);
  return body;
};

// ------------------------------------------------------------------ SettingsForm

test('settings form: valid values for every rule are accepted and normalised', async (t) => {
  const { form } = await forms(t);
  const ok = /** @type {[string, any, any][]} */ ([
    ['enabled', false, false],
    ['site.name', '  A   B  ', 'A B'],
    ['site.url', 'https://example.ae', 'https://example.ae'],
    ['site.description', long(500), long(500)],
    ['assistant.name', long(80), long(80)],
    ['assistant.topics', '', ''],
    ['assistant.extra_scope', long(500), long(500)],
    ['assistant.contact_url', '', ''],
    ['assistant.contact_url', 'http://example.ae/contact', 'http://example.ae/contact'],
    ['assistant.whatsapp', '+971 50 123 4567', 'https://wa.me/971501234567'],
    ['assistant.whatsapp', '', ''],
    ['assistant.greeting.en', long(300), long(300)],
    ['assistant.greeting.ar', 'أهلاً', 'أهلاً'],
    ['assistant.starters.en', ['  Hours?  ', 'Prices'], ['Hours?', 'Prices']],
    ['assistant.starters.ar', [], []],
    ['assistant.color', '#AABBCC', '#aabbcc'],
    ['assistant.position', 'left', 'left'],
    ['assistant.theme', 'dark', 'dark'],
    ['assistant.branding', false, false],
    ['allowed_origins', ['https://www.example.ae/', 'https://shop.example.ae:8443', 'https://www.example.ae'], ['https://www.example.ae', 'https://shop.example.ae:8443']],
    ['limits.per_ip_hour', 500, 500],
    ['limits.per_ip_day', '5000', 5000],
    ['limits.per_conversation', 2, 2],
    ['limits.max_input_chars', 8000, 8000],
    ['retention.chat_days', 365, 365],
    ['retention.lead_days', 1095, 1095],
    ['pack', 'ecommerce', 'ecommerce'],
    ['leads.enabled', true, true],
    ['leads.fields.email', 'required', 'required'],
    ['leads.fields.message', 'off', 'off'],
    ['leads.offer_on_no_info', false, false],
    ['leads.notify_email', 'sales@example.ae', 'sales@example.ae'],
    ['leads.notify_email', '', ''],
    ['leads.webhook_url', 'https://hooks.example.ae/x', 'https://hooks.example.ae/x'],
    ['leads.webhook_url', '', ''],
    ['hours.enabled', true, true],
    ['hours.timezone', 'Asia/Dubai', 'Asia/Dubai'],
    ['hours.closed_dates', ['2026-12-25', '2026-12-02', '2026-12-25'], ['2026-12-02', '2026-12-25']],
    ['hours.closed_note.en', long(400), long(400)],
    ['hours.closed_note.ar', '', ''],
    ['privacy.require_consent', true, true],
    ['privacy.notice.en', long(400), long(400)],
    ['privacy.notice.ar', '', ''],
    ['privacy.policy_url', 'https://example.ae/privacy', 'https://example.ae/privacy'],
    ['privacy.policy_url', '', ''],
  ]);
  for (const [path, value, expected] of ok) {
    const [clean, errors] = v(form, nest(path, value));
    // site.name / site.url are host-set by makeYuzu: those two are checked in the next test
    if (path === 'site.name' || path === 'site.url') {
      assert.equal(errors[path], 'Set in the site configuration; change it there.', path);
      continue;
    }
    assert.deepEqual(errors, {}, path);
    assert.deepEqual(clean[path], expected, path);
  }
});

test('settings form: every rule rejects bad input with the path as the error key', async (t) => {
  const { form } = await forms(t);
  const bad = /** @type {[string, any][]} */ ([
    ['enabled', 'yes'],
    ['assistant.name', long(81)],
    ['assistant.name', ''],
    ['assistant.name', 5],
    ['site.description', long(501)],
    ['assistant.topics', long(501)],
    ['assistant.extra_scope', long(501)],
    ['assistant.contact_url', 'ftp://example.ae'],
    ['assistant.contact_url', 'example.ae'],
    ['assistant.contact_url', 'https://user:pw@example.ae/'],
    ['assistant.contact_url', 'https://example.ae/' + long(300)],
    ['assistant.whatsapp', 'call me maybe'],
    ['assistant.whatsapp', 'http://wa.me/971501234567'],
    ['assistant.whatsapp', '050 123 4567'],
    ['assistant.greeting.en', long(301)],
    ['assistant.greeting.ar', 5],
    ['assistant.starters.en', ['1', '2', '3', '4', '5']],
    ['assistant.starters.en', ['']],
    ['assistant.starters.ar', [long(81)]],
    ['assistant.starters.en', 'Hello'],
    ['assistant.starters.en', { a: 'x' }],
    ['assistant.starters.en', [5]],
    ['assistant.color', 'red'],
    ['assistant.color', '#abc'],
    ['assistant.position', 'top'],
    ['assistant.theme', 'blue'],
    ['assistant.branding', 1],
    ['allowed_origins', ['https://example.ae/path']],
    ['allowed_origins', 'https://example.ae'],
    ['allowed_origins', Array.from({ length: 11 }, (_, i) => `https://e${i}.ae`)],
    ['allowed_origins', ['ftp://example.ae']],
    ['limits.per_ip_hour', 501],
    ['limits.per_ip_hour', 0],
    ['limits.per_ip_day', 5001],
    ['limits.per_ip_day', 0],
    ['limits.per_conversation', 1],
    ['limits.per_conversation', 201],
    ['limits.max_input_chars', 99],
    ['limits.max_input_chars', 8001],
    ['limits.max_input_chars', 2.5],
    ['limits.max_input_chars', 'abc'],
    ['retention.chat_days', 366],
    ['retention.chat_days', 0],
    ['retention.lead_days', 1096],
    ['pack', 'nope'],
    ['pack', 5],
    ['leads.enabled', 'true'],
    ['leads.fields.email', 'maybe'],
    ['leads.fields.message', true],
    ['leads.offer_on_no_info', 0],
    ['leads.notify_email', 'not an email'],
    ['leads.notify_email', 'a@example.ae, b@example.ae'],
    ['leads.notify_email', 5],
    ['leads.webhook_url', 'http://hooks.example.ae/x'],
    ['leads.webhook_url', 'https://localhost/x'],
    ['leads.webhook_url', 'https://10.1.2.3/x'],
    ['leads.webhook_url', 'not a url'],
    ['hours.enabled', 'on'],
    ['hours.timezone', 'Mars/Base'],
    ['hours.timezone', 5],
    ['hours.closed_dates', ['2026-13-45']],
    ['hours.closed_dates', 'x'],
    ['hours.closed_dates', Array.from({ length: 61 }, (_, i) => `2027-01-${String((i % 28) + 1).padStart(2, '0')}`)],
    ['hours.closed_note.en', long(401)],
    ['privacy.require_consent', 'yes'],
    ['privacy.notice.en', long(401)],
    ['privacy.notice.ar', long(401)],
    ['privacy.policy_url', 'ftp://x.ae'],
  ]);
  for (const [path, value] of bad) {
    const [clean, errors] = v(form, nest(path, value));
    assert.deepEqual(Object.keys(clean), [], `${path} = ${JSON.stringify(value)} is not clean`);
    assert.ok(Object.hasOwn(errors, path), `${path} = ${JSON.stringify(value).slice(0, 60)} flagged: ${JSON.stringify(errors)}`);
  }
});

test('settings form: site.name and site.url rules (host config without them)', async (t) => {
  const y = await makeAdmin({ config: {} }, { t });
  const yuzu = await y.yuzu();
  const form = new SettingsForm(yuzu.settings(), yuzu.packs().ids(), { zones: yuzu.zones() });
  assert.deepEqual(form.locked(), []);
  const bad = /** @type {[string, any][]} */ ([
    ['site.name', ''], ['site.name', long(81)], ['site.name', 5],
    ['site.url', 'javascript:alert(1)'], ['site.url', 'ftp://example.ae'], ['site.url', 'https://example.ae/' + long(300)],
    ['site.url', 'https://user:pw@example.ae/'], ['site.url', 'http://localhost/'], ['site.url', 'http://127.0.0.1/'],
    ['site.url', 'http://10.0.0.5/'], ['site.url', 'http://[::1]/'], ['site.url', 'http://169.254.1.1/'],
  ]);
  for (const [path, value] of bad) {
    const [, errors] = v(form, nest(path, value));
    assert.ok(Object.hasOwn(errors, path), `${path} = ${JSON.stringify(value).slice(0, 50)}`);
  }
  const [clean, errors] = v(form, { site: { name: '  Zed   Shop ', url: 'https://example.ae' } });
  assert.deepEqual(errors, {});
  assert.deepEqual(clean, { 'site.name': 'Zed Shop', 'site.url': 'https://example.ae' });
});

test('settings form: hours.week is validated and the error says where', async (t) => {
  const { form } = await forms(t);
  const [clean, errors] = v(form, { hours: { week: { mon: [['09:00', '18:00']], tue: [] } } });
  assert.deepEqual(errors, {});
  assert.ok(Object.hasOwn(clean, 'hours.week'));
  const [c2, e2] = v(form, { hours: { week: { mon: [['18:00', '09:00']] } } });
  assert.deepEqual(Object.keys(c2), []);
  assert.ok(Object.keys(e2).some((k) => k.startsWith('hours.week')), JSON.stringify(e2));
  const [, e3] = v(form, { hours: { week: 'always' } });
  assert.ok(Object.keys(e3).some((k) => k.startsWith('hours.week')));
});

test('settings form: WhatsApp numbers are normalised to wa.me links', () => {
  const cases = /** @type {[string, string][]} */ ([
    ['+971 50 123 4567', 'https://wa.me/971501234567'],
    ['00971-50-123-4567', 'https://wa.me/971501234567'],
    ['(971) 50.123.4567', 'https://wa.me/971501234567'],
    ['https://wa.me/971501234567', 'https://wa.me/971501234567'],
    ['https://wa.me/971501234567/', 'https://wa.me/971501234567'],
    ['', ''],
  ]);
  for (const [i, o] of cases) {
    assert.equal(SettingsForm.whatsapp(i), o, i);
  }
  for (const i of ['050 123 4567', 'http://wa.me/971501234567', 'https://wa.me/abc', '+1 23', 'https://evil.example/971501234567', '+971 50 123 4567 ext']) {
    assert.equal(SettingsForm.whatsapp(i), null, i);
  }
});

test('settings form: unknown paths and non-object bodies are "Unknown setting."', async (t) => {
  const { form } = await forms(t);
  for (const body of [{ nope: 1 }, { assistant: { nope: 1 } }, { assistant: 'x' }, { assistant: ['a'] }, { assistant: { name: { x: 1 } } }]) {
    const [clean, errors] = v(form, body);
    assert.deepEqual(Object.keys(clean), [], JSON.stringify(body));
    assert.ok(Object.keys(errors).length > 0, JSON.stringify(body));
  }
  assert.equal(v(form, { nope: 1 })[1].nope, 'Unknown setting.');
  assert.equal(v(form, [1, 2])[1].settings, 'Unknown setting.');
  assert.equal(v(form, 'x')[1].settings, 'Unknown setting.');
  assert.deepEqual(v(form, {}), [{}, {}]);
});

test('settings form: ai, chain, geo, allow_paid, keys and secret are refused here', async (t) => {
  const { form, settings } = await forms(t);
  for (const k of ['ai', 'chain', 'geo', 'allow_paid', 'keys', 'secret']) {
    const [clean, errors] = v(form, { [k]: k === 'allow_paid' ? true : {} });
    assert.equal(errors[k], 'Change this in AI mode, not here.', k);
    assert.deepEqual(Object.keys(clean), []);
  }
  assert.equal(settings.strictTrue('allow_paid'), false);
  for (const p of SettingsForm.paths()) {
    assert.ok(!/^(ai|chain|geo|allow_paid|keys|secret)(\.|$)/.test(p), p);
  }
});

test('settings form: a host-set path is locked even inside a group; siblings stay editable', async (t) => {
  const { form } = await forms(t, { assistant: { greeting: { en: 'Host hello' } } });
  assert.deepEqual(form.locked(), ['site.name', 'site.url', 'assistant.greeting.en']);
  const [clean, errors] = v(form, { assistant: { greeting: { en: 'Panel hello', ar: 'مرحبا' } } });
  assert.deepEqual(Object.keys(errors), ['assistant.greeting.en']);
  assert.equal(errors['assistant.greeting.en'], 'Set in the site configuration; change it there.');
  assert.deepEqual(clean, { 'assistant.greeting.ar': 'مرحبا' });
});

test('settings form: save writes only changed leaves; values() reads them back', async (t) => {
  const { form, settings } = await forms(t);
  const [clean, errors] = v(form, { assistant: { name: '  Zesty ', color: '#AABBCC' }, limits: { per_ip_hour: 20, max_input_chars: '1000' } });
  assert.deepEqual(errors, {});
  const saved = await form.save(clean);
  assert.deepEqual(saved.sort(), ['assistant.color', 'assistant.name', 'limits.max_input_chars']); // per_ip_hour is already 20
  assert.equal(settings.get('assistant.name'), 'Zesty');
  const values = /** @type {any} */ (form.values());
  assert.equal(values.assistant.color, '#aabbcc');
  assert.equal(values.limits.max_input_chars, 1000);
  assert.deepEqual(values.assistant.starters, { en: [], ar: [] });
  assert.ok(!('allow_paid' in values) && !('chain' in values));
  assert.deepEqual(await form.save(clean), [], 'saving the same values again changes nothing');
});

test('settings form: __proto__, constructor and prototype paths are rejected and pollute nothing', async (t) => {
  const { form, ai, settings } = await forms(t);
  for (const body of [
    JSON.parse('{"__proto__": {"x": 1}}'),
    JSON.parse('{"assistant": {"__proto__": {"x": 1}}}'),
    JSON.parse('{"constructor": {"prototype": {"x": 1}}}'),
    JSON.parse('{"assistant": {"constructor": {"x": 1}}}'),
    JSON.parse('{"prototype": {"x": 1}}'),
    JSON.parse('{"limits": {"__proto__": 5}}'),
  ]) {
    const [clean, errors] = form.validate(body);
    assert.deepEqual(Object.keys(clean), [], JSON.stringify(body));
    assert.ok(Object.keys(errors).length > 0, JSON.stringify(body));
    await form.save(clean);
    assert.equal(/** @type {any} */ ({}).x, undefined);
    assert.equal(/** @type {any} */ (Object.prototype).x, undefined);
    const [c2, e2] = ai.validate(body);
    assert.deepEqual(Object.keys(c2), []);
    assert.ok(Object.keys(e2).length > 0, JSON.stringify(body));
    assert.equal(/** @type {any} */ ({}).x, undefined);
  }
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.equal(settings.get(key + '.x'), null);
  }
  const [, e] = ai.validate(JSON.parse('{"plans": {"__proto__": "paid"}, "prices": {"__proto__:x": {"input": 1, "output": 1}, "constructor": null}}'));
  assert.ok(Object.hasOwn(e, 'plans.__proto__'));
  assert.equal(/** @type {any} */ ({}).paid, undefined);
});

// ------------------------------------------------------------------ AiSettingsForm

/** @param {AiSettingsForm} ai @param {unknown} body */
function av(ai, body) {
  const [clean, errors] = ai.validate(body);
  return [{ ...clean }, { ...errors }];
}

test('ai form: valid values for every rule', async (t) => {
  const { ai } = await forms(t);
  const [clean, errors] = av(ai, {
    mode: 'free_first',
    budget: { monthly_usd: 5.25, notify_email: ' owner@example.ae ' },
    plans: { gemini: 'paid' },
    prices: { 'azure:my-gpt-deploy': { input: 0.05, output: '0.4' } },
    custom: { label: '  Our   server ', self_hosted: true },
    geo: { trust_cloudflare: true },
    confirm: true,
  });
  assert.deepEqual(errors, {});
  assert.equal(clean.mode, 'free_first');
  assert.equal(clean['budget.monthly_usd'], 5.25);
  assert.equal(clean['budget.notify_email'], 'owner@example.ae');
  assert.equal(clean['plans.gemini'], 'paid');
  assert.deepEqual({ ...clean.prices }, { 'azure:my-gpt-deploy': { input: 0.05, output: 0.4 } });
  assert.equal(clean['custom.label'], 'Our server');
  assert.equal(clean['custom.self_hosted'], true);
  assert.equal(clean['geo.trust_cloudflare'], true);
  assert.ok(!('confirm' in clean));
  for (const mode of ['free_only', 'paid_first', 'paid_only']) {
    assert.deepEqual(av(ai, { mode, budget: { monthly_usd: 1 } })[1], {}, mode);
  }
  assert.deepEqual(av(ai, { budget: { notify_email: '' }, mode: 'free_only' })[1], {});
});

test('ai form: every rule rejects bad input', async (t) => {
  const { ai } = await forms(t);
  const bad = /** @type {[string, any][]} */ ([
    ['mode', { mode: 'free' }],
    ['mode', { mode: 5 }],
    ['budget.monthly_usd', { budget: { monthly_usd: -1 } }],
    ['budget.monthly_usd', { budget: { monthly_usd: 10001 } }],
    ['budget.monthly_usd', { budget: { monthly_usd: 1.234 } }],
    ['budget.monthly_usd', { budget: { monthly_usd: '5' } }],
    ['budget.notify_email', { budget: { notify_email: 'nope' } }],
    ['budget.notify_email', { budget: { notify_email: 'a@example.ae;b@example.ae' } }],
    ['budget.notify_email', { budget: { notify_email: 5 } }],
    ['plans.openai', { plans: { openai: 'paid' } }],
    ['plans.nope', { plans: { nope: 'paid' } }],
    ['plans.gemini', { plans: { gemini: 'gold' } }],
    ['prices.nocolon', { prices: { nocolon: { input: 1, output: 1 } } }],
    ['prices.nope:model', { prices: { 'nope:model': { input: 1, output: 1 } } }],
    ['prices.azure:bad model', { prices: { 'azure:bad model': { input: 1, output: 1 } } }],
    ['prices.azure:m', { prices: { 'azure:m': { input: 1, output: 1, extra: 1 } } }],
    ['prices.azure:m.output', { prices: { 'azure:m': { input: 1 } } }],
    ['prices.azure:m.input', { prices: { 'azure:m': { input: -1, output: 1 } } }],
    ['prices.azure:m.output', { prices: { 'azure:m': { input: 1, output: 1001 } } }],
    ['prices.azure:m.input', { prices: { 'azure:m': { input: 0.00001, output: 1 } } }],
    ['prices.azure:m.input', { prices: { 'azure:m': { input: 'abc', output: 1 } } }],
    ['prices', { prices: ['x'] }],
    ['custom.label', { custom: { label: '' } }],
    ['custom.label', { custom: { label: long(41) } }],
    ['custom.self_hosted', { custom: { self_hosted: 'yes' } }],
    ['geo.trust_cloudflare', { geo: { trust_cloudflare: 1 } }],
    ['confirm', { confirm: 'yes' }],
    ['paid_confirmed', { paid_confirmed: true }],
    ['ai', { ai: { mode: 'paid_only' } }],
    ['budget.nope', { budget: { nope: 1 } }],
    ['budget', { budget: ['x'] }],
    ['plans', { plans: ['x'] }],
  ]);
  for (const [path, body] of bad) {
    const [, errors] = av(ai, body);
    assert.ok(Object.hasOwn(errors, path), `${path}: ${JSON.stringify(errors)}`);
  }
});

test('ai form: a paid mode needs a budget above 0', async (t) => {
  const { ai, settings } = await forms(t);
  for (const mode of ['free_first', 'paid_first', 'paid_only']) {
    assert.equal(av(ai, { mode })[1]['budget.monthly_usd'], 'Set a monthly budget above 0 to use paid AI.', mode);
    assert.equal(av(ai, { mode, budget: { monthly_usd: 0 } })[1]['budget.monthly_usd'], 'Set a monthly budget above 0 to use paid AI.');
    assert.deepEqual(av(ai, { mode, budget: { monthly_usd: 0.01 } })[1], {});
  }
  assert.deepEqual(av(ai, { mode: 'free_only' })[1], {});
  await settings.save('ai.mode', 'paid_first');
  await settings.save('ai.budget.monthly_usd', 5);
  assert.equal(av(ai, { budget: { monthly_usd: 0 } })[1]['budget.monthly_usd'], 'Set a monthly budget above 0 to use paid AI.');
});

test('ai form: host-locked paths are read-only', async (t) => {
  const { ai } = await forms(t, { ai: { mode: 'free_first', budget: { monthly_usd: 5 }, custom: { label: 'Host' } }, geo: { trust_cloudflare: true } });
  const locked = ai.locked();
  for (const p of ['mode', 'budget.monthly_usd', 'custom.label', 'geo.trust_cloudflare']) {
    assert.ok(locked.includes(p), p + ' in ' + locked.join());
  }
  const [clean, errors] = av(ai, { mode: 'paid_first', budget: { monthly_usd: 9 }, custom: { label: 'X' }, geo: { trust_cloudflare: false } });
  for (const p of ['mode', 'budget.monthly_usd', 'custom.label', 'geo.trust_cloudflare']) {
    assert.equal(errors[p], 'Set in the site configuration; change it there.', p);
  }
  assert.deepEqual(Object.keys(clean), []);
  assert.deepEqual(av(ai, { budget: { notify_email: 'owner@example.ae' } })[1], {}, 'unlocked siblings stay editable');
});

test('ai form: a host-set allow_paid false locks the mode', async (t) => {
  const { ai } = await forms(t, { allow_paid: false });
  assert.ok(ai.locked().includes('mode'));
  assert.equal(av(ai, { mode: 'free_only' })[1].mode, 'Set in the site configuration; change it there.');
});

test('ai form: confirm rules (needsConfirmation)', async (t) => {
  const a = await forms(t);
  const needs = (/** @type {any} */ body) => a.ai.needsConfirmation(av(a.ai, body)[0]);
  assert.equal(needs({ mode: 'free_only' }), false);
  assert.equal(needs({ budget: { monthly_usd: 5 } }), false, 'free_only: a budget alone needs none');
  assert.equal(needs({ mode: 'free_first', budget: { monthly_usd: 5 } }), true, 'turning paid on');
  assert.equal(needs({ mode: 'paid_only', budget: { monthly_usd: 5 } }), true);

  await a.ai.save(av(a.ai, { mode: 'free_first', budget: { monthly_usd: 5 } })[0], true);
  assert.equal(a.settings.aiMode(), 'free_first');
  assert.equal(a.settings.strictTrue('ai.paid_confirmed'), true);
  assert.equal(a.settings.get('ai.paid_confirmed_budget'), 5);
  assert.equal(needs({ mode: 'paid_first' }), false, 'switching between paid modes');
  assert.equal(needs({ budget: { monthly_usd: 3 } }), false, 'lowering the budget');
  assert.equal(needs({ budget: { monthly_usd: 5 } }), false, 'same budget');
  assert.equal(needs({ budget: { monthly_usd: 5.5 } }), true, 'raising the budget');
  assert.equal(needs({ mode: 'free_only' }), false);
  assert.equal(needs({ custom: { label: 'X' } }), false, 'unrelated change');
});

test('ai form: an invalid confirmation needs a new tick; a host paid_confirmed covers every budget', async (t) => {
  const a = await forms(t);
  await a.settings.save('ai.mode', 'free_first');
  await a.settings.save('ai.budget.monthly_usd', 5);
  assert.equal(a.ai.needsConfirmation(av(a.ai, { budget: { monthly_usd: 4 } })[0]), true, 'paid stored but never confirmed');
  assert.equal(a.ai.needsConfirmation(av(a.ai, { mode: 'paid_first' })[0]), true);
  const h = await forms(t, { ai: { paid_confirmed: true } });
  await h.settings.save('ai.mode', 'free_first');
  await h.settings.save('ai.budget.monthly_usd', 5);
  assert.equal(h.ai.needsConfirmation(av(h.ai, { budget: { monthly_usd: 500 } })[0]), false);
  const f = await forms(t, { ai: { paid_confirmed: true } });
  assert.equal(f.ai.needsConfirmation(av(f.ai, { mode: 'free_first', budget: { monthly_usd: 5 } })[0]), true, 'turning paid on still needs the tick');
});

test('ai form: save stores the confirmation, ai_confirmed_at, clears it for free_only and reopens the budget', async (t) => {
  const a = await forms(t);
  await a.ai.save(av(a.ai, { mode: 'paid_first', budget: { monthly_usd: 5 } })[0], true);
  assert.equal(a.reopened.length, 1, 'confirm reopens');
  assert.equal(a.settings.get('ai.paid_confirmed_budget'), 5);
  assert.equal(await a.yuzu.store().meta('ai_confirmed_at'), '2026-12-08 12:00:00');

  await a.ai.save(av(a.ai, { budget: { monthly_usd: 4 } })[0], false);
  assert.equal(a.reopened.length, 1, 'lowering the budget does not reopen');
  await a.ai.save(av(a.ai, { budget: { monthly_usd: 8 } })[0], true);
  assert.equal(a.reopened.length, 2, 'a raise reopens');
  assert.equal(a.settings.get('ai.paid_confirmed_budget'), 8);

  const raised = await forms(t);
  await raised.ai.save(av(raised.ai, { mode: 'free_first', budget: { monthly_usd: 5 } })[0], false);
  assert.equal(raised.settings.strictTrue('ai.paid_confirmed'), false, 'without confirm nothing is confirmed');
  assert.equal(raised.reopened.length, 1, 'a budget increase reopens even without confirm');

  await a.ai.save(av(a.ai, { mode: 'free_only' })[0], true);
  assert.equal(a.settings.strictTrue('ai.paid_confirmed'), false);
  assert.equal(a.settings.aiMode(), 'free_only');
});

test('ai form: prices merge, null removes, removed entries are really gone; at most 50', async (t) => {
  const a = await forms(t);
  await a.ai.save(av(a.ai, { prices: { 'azure:a': { input: 1, output: 2 }, 'azure:b': { input: 3, output: 4 } } })[0], false);
  assert.deepEqual(Object.keys(/** @type {any} */ (a.ai.values()).prices), ['azure:a', 'azure:b']);
  const [clean, errors] = av(a.ai, { prices: { 'azure:a': null, 'azure:c': { input: 0.5, output: 0.25 } } });
  assert.deepEqual(errors, {});
  await a.ai.save(clean, false);
  assert.deepEqual({ ...(/** @type {any} */ (a.ai.values()).prices) }, { 'azure:b': { input: 3, output: 4 }, 'azure:c': { input: 0.5, output: 0.25 } });
  const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`azure:m${i}`, { input: 1, output: 1 }]));
  assert.equal(av(a.ai, { prices: many })[1].prices, 'Use at most 50 prices.');
});

test('ai form: values() shape and plans only for billing "plan" providers', async (t) => {
  const { ai } = await forms(t);
  const values = /** @type {any} */ (ai.values());
  assert.deepEqual(Object.keys(values), ['mode', 'budget', 'plans', 'prices', 'custom', 'geo']);
  assert.equal(values.mode, 'free_only');
  assert.deepEqual(Object.keys(values.budget), ['monthly_usd', 'notify_email', 'confirmed', 'confirmed_budget_usd', 'host_confirmed']);
  assert.ok(Object.hasOwn(values.plans, 'gemini'));
  assert.ok(Object.hasOwn(values.plans, 'groq'));
  assert.ok(!Object.hasOwn(values.plans, 'openai'));
  assert.ok(!Object.hasOwn(values.plans, 'openrouter'));
  assert.deepEqual(ai.planProviders().sort(), Object.keys(values.plans).sort());
  assert.equal(AiSettingsForm.usd('2.5'), 2.5);
  assert.equal(AiSettingsForm.usd(-1), 0);
  assert.equal(AiSettingsForm.usd('abc'), 0);
});

test('ai form: chain rules', async (t) => {
  const { ai } = await forms(t);
  const ok = ai.validateChain([{ provider: 'groq', model: 'openai/gpt-oss-20b' }, { provider: 'groq', model: 'some/paid-model', enabled: false }]);
  assert.deepEqual({ ...ok.errors }, {});
  assert.deepEqual(ok.chain, [
    { provider: 'groq', model: 'openai/gpt-oss-20b', enabled: true },
    { provider: 'groq', model: 'some/paid-model', enabled: false },
  ]);
  assert.deepEqual(ok.warnings, ['groq:some/paid-model: Not known to be free on the free plan: it will be skipped']);
  assert.deepEqual({ ...ai.validateChain([]).errors }, {});
  const err = (/** @type {any} */ c) => ({ ...ai.validateChain(c).errors });
  assert.ok(err('x').chain);
  assert.ok(err({ a: 1 }).chain);
  assert.ok(err(Array.from({ length: 21 }, (_, i) => ({ provider: 'groq', model: 'm' + i }))).chain);
  assert.ok(err([5])['chain.0']);
  assert.ok(err([{ provider: 'nope', model: 'x' }])['chain.0.provider']);
  assert.ok(err([{ provider: 'groq', model: 'bad model!' }])['chain.0.model']);
  assert.ok(err([{ provider: 'groq', model: 'x', enabled: 'yes' }])['chain.0.enabled']);
  assert.ok(err([{ provider: 'groq', model: 'x', extra: 1 }])['chain.0.extra']);
  assert.ok(err([{ provider: 'groq', model: 'x' }, { provider: 'groq', model: 'x' }])['chain.1.model']);
  const locked = await forms(t, { chain: [{ provider: 'groq', model: 'openai/gpt-oss-20b' }] });
  assert.ok(locked.ai.locked().includes('chain'));
  assert.equal(locked.ai.validateChain([]).errors.chain, 'Set in the site configuration; change it there.');
});

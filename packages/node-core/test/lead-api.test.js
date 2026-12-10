// @ts-check
// Port of packages/php-core/tests/LeadTest.php (same test names), the parts not in lead.test.js
// (phone) or hours.test.js (hours): packs, synonyms, prompt, /config, /lead, /chat, /forget,
// /handoff, storage and cleanup. The "admin …" tests use n6-support.js (AdminClient).
//
// PHP's lead_yuzu() is leadYuzu(); api_request(method, path, body, origin, ip) is y.call/y.post
// with { origin, ip }. Every y.post() is one PHP request (a fresh scope); `await y.yuzu()` is
// $yuzu for the direct calls (settings, leads(), store()).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MockProvider } from '../src/providers/mock-provider.js';
import { PromptBuilder } from '../src/chat/prompt-builder.js';
import { createYuzu } from '../src/app.js';
import { Index } from '../src/knowledge/index.js';
import { Synonyms } from '../src/knowledge/synonyms.js';
import { Notifier } from '../src/leads/notifier.js';
import { Phone } from '../src/leads/phone.js';
import { Packs } from '../src/packs/packs.js';
import { Schema } from '../src/store/schema.js';
import { dbNow } from '../src/store/database.js';
import { Crypto } from '../src/support/crypto.js';
import { Hours } from '../src/support/hours.js';
import { Text } from '../src/support/text.js';
import { rawUrlEncode } from '../src/support/scrub.js';
import { fakeTransport, fileResources } from './support.js';
import { openDatabase } from './store-support.js';
import { ScriptedProvider } from './n4-support.js';
import { AdminClient, ADMIN_PASSWORD } from './n6-support.js';
import { AdminApi } from '../src/admin/admin-api.js';
import { ReplyProvider, SITE, TEST_SECRET, makeYuzu, merge } from './n5-support.js';

/** @typedef {{ to: string, subject: string, body: string, headers: Record<string, string> }} Mail */

/** api_request()'s default visitor address. */
const IP = '10.0.0.1';

/**
 * PHP lead_yuzu(): a mock provider, a recording transport and mailer, a public webhook resolver,
 * site "Palm Homes" with a WhatsApp link.
 * @param {{ after(fn: () => unknown): void }} t
 * @param {Record<string, unknown>} [config]
 * @param {Record<string, any>} [options] createYuzu options; `transport` goes to the runtime
 */
async function leadYuzu(t, config = {}, options = {}) {
  /** @type {Mail[]} */
  const mails = [];
  const { transport = fakeTransport({ status: 200 }), ...rest } = options;
  const y = await makeYuzu({
    providers: [new MockProvider('mock')],
    mailer: (/** @type {string} */ to, /** @type {string} */ subject, /** @type {string} */ body, /** @type {Record<string, string>} */ headers) => {
      mails.push({ to, subject, body, headers });
      return true;
    },
    webhookResolver: () => ['93.184.216.34'],
    ...rest,
    config: merge({
      site: { name: 'Palm Homes', url: 'https://example.ae' },
      assistant: { whatsapp: 'https://wa.me/971500000000' },
    }, config),
  }, { t, runtime: { transport } });
  /**
   * api_request() through the app.
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {string|null} [origin]
   * @param {string} [ip]
   */
  const api = (method, path, body = null, origin = SITE, ip = IP) => y.call(method, path, { origin, ip, raw: body === null ? '' : JSON.stringify(body) });
  return { ...y, mails, transport, api };
}

/**
 * PHP lead_body().
 * @param {Record<string, unknown>} [fields]
 * @param {Record<string, unknown>} [extra]
 */
function leadBody(fields = {}, extra = {}) {
  return {
    lang: 'en',
    page: '/listings/123',
    fields: { name: 'Sara', phone: '050 123 4567', email: 'Sara@Example.com', ...fields },
    consent: true,
    website: '',
    ...extra,
  };
}

/** The system prompt template the app uses (PHP: PromptBuilder's default file). */
const TEMPLATE = /** @type {string} */ (await fileResources().text('prompts/system.txt'));

/**
 * PHP new PromptBuilder($yuzu->settings(), null, $yuzu->pack()), on the app's clock.
 * @param {import('../src/yuzu.js').Yuzu} yuzu
 */
function promptFor(yuzu) {
  return new PromptBuilder(yuzu.settings(), TEMPLATE, yuzu.pack(), { now: yuzu.runtime().now, zones: yuzu.zones() });
}

/** @param {string} url the wa.me link */
function waText(url) {
  return decodeURIComponent(url.slice(url.indexOf('?text=') + 6));
}

// ------------------------------------------------------------------ packs and synonyms

test('packs: general and real estate load; real estate is complete', async () => {
  const packs = await Packs.load(fileResources());
  assert.deepEqual(packs.ids(), ['general', 'ecommerce', 'real_estate']);
  const general = /** @type {Record<string, any>} */ (packs.get('general'));
  assert.equal(general.prompt, '');
  assert.deepEqual(general.lead_fields, []);
  assert.equal(/** @type {Record<string, any>} */ (packs.get('nope')).id, 'general', 'unknown falls back to general');

  const re = /** @type {Record<string, any>} */ (packs.get('real_estate'));
  assert.deepEqual(re.lead_fields.map((/** @type {any} */ f) => f.id), ['interest', 'property_type', 'area', 'bedrooms', 'budget', 'timeframe']);
  assert.deepEqual(re.lead_fields[0].options.map((/** @type {any} */ o) => o.value), ['buy', 'rent', 'sell', 'invest', 'off_plan']);
  assert.equal(re.lead_fields[0].required, true);
  assert.deepEqual(re.lead_fields[3].options.map((/** @type {any} */ o) => o.value), ['studio', '1', '2', '3', '4', '5+']);
  assert.equal(re.starters.en.length, 4);
  assert.equal(re.starters.ar.length, 4);
  assert.ok(re.synonyms.length >= 40, 'about 40 synonym groups');
  for (const needle of ['RERA', 'Trakheesi', 'Golden Visa', 'mortgage', 'viewing or a callback']) {
    assert.ok(re.prompt.includes(needle), needle);
  }
  for (const f of re.lead_fields) {
    assert.ok(Text.isArabic(f.label.ar), f.id + ' has an Arabic label');
  }
});

test('packs: malformed fields are dropped, at most 6, built-in ids reserved', () => {
  const p = /** @type {Record<string, any>} */ (Packs.normalise({
    id: 'test',
    lead_fields: [
      { id: 'phone', type: 'text' },
      { id: 'Bad-Id', type: 'text' },
      { id: 'x', type: 'select' },
      { id: 'c', type: 'choice', options: [] },
      { id: 'a1', type: 'text' }, { id: 'b', type: 'text', max: 9999 }, { id: 'd', type: 'text' },
      { id: 'e', type: 'text' }, { id: 'f', type: 'text' }, { id: 'g', type: 'text' }, { id: 'h', type: 'text' },
    ],
    synonyms: [['only'], ['A', 'b'], 'x'],
  }));
  assert.deepEqual(p.lead_fields.map((/** @type {any} */ f) => f.id), ['b', 'd', 'e', 'f', 'g', 'h']);
  assert.equal(p.lead_fields[0].max, 80);
  assert.deepEqual(p.synonyms, [['a', 'b']]);
  assert.equal(Packs.normalise({ id: '../etc' }), null);
});

/**
 * PHP synonym_index().
 * @param {{ after(fn: () => unknown): void }} t
 * @param {Synonyms|null} synonyms
 */
async function synonymIndex(t, synonyms) {
  const y = await makeYuzu({}, { t });
  const index = new Index(y.db, synonyms, { now: y.runtime.now });
  await index.put('https://palm.ae/jvc', 'Jumeirah Village Circle', 'en', [
    { heading: 'Studios', text: 'Studio apartments in Jumeirah Village Circle, close to the park, from AED 450,000.' },
  ]);
  await index.put('https://palm.ae/marina', 'Dubai Marina', 'en', [
    { heading: 'Sea views', text: 'One and two bedroom flats with sea views in Dubai Marina.' },
  ]);
  await index.put('https://palm.ae/about', 'About us', 'en', [
    { heading: 'Team', text: 'Our agents are RERA certified and work across Dubai.' },
  ]);
  return index;
}

/** The real estate pack's synonyms. */
async function realEstateSynonyms() {
  return new Synonyms(/** @type {any} */ ((await Packs.load(fileResources())).get('real_estate')).synonyms);
}

test('synonyms: pack synonyms find pages by abbreviations and Arabic names', async (t) => {
  const synonyms = await realEstateSynonyms();
  const plain = await synonymIndex(t, null);
  const expanded = await synonymIndex(t, synonyms);

  assert.deepEqual((await plain.search('jvc')).map((i) => i.url), [], 'no match without synonyms');
  let r = await expanded.search('jvc');
  assert.equal(r[0].url, 'https://palm.ae/jvc');
  assert.equal(r[0].score, 1.0, 'the abbreviation fully covers the question');

  assert.equal((await expanded.search('قرية جميرا الدائرية'))[0].url, 'https://palm.ae/jvc', 'Arabic community name');
  assert.equal((await expanded.search('شقة في دبي مارينا'))[0].url, 'https://palm.ae/marina', 'Arabic name and term');

  // "studio in jvc": two groups (studio, jvc), both covered by the JVC page
  r = await expanded.search('studio in jvc');
  assert.equal(r[0].url, 'https://palm.ae/jvc');
  assert.equal(r[0].score, 1.0);
  // Without synonyms the same page covers only "studio" of the two terms
  assert.ok((await plain.search('studio in jvc'))[0].score < 1.0);

  // A multi-word name and its abbreviation count as one question term, not three
  r = await expanded.search('jumeirah village circle studio');
  assert.equal(r[0].score, 1.0);
});

test('synonyms: queries without synonym matches score exactly as before', async (t) => {
  const plain = await synonymIndex(t, null);
  const expanded = await synonymIndex(t, await realEstateSynonyms());
  for (const q of ['sea views', 'agents certified', 'park']) {
    const a = (await plain.search(q)).map((i) => [i.url, i.score]);
    const b = (await expanded.search(q)).map((i) => [i.url, i.score]);
    assert.deepEqual(a, b, q);
  }
  const s = new Synonyms([['dubai marina', 'marina'], ['jvc', 'jumeirah village circle']]);
  assert.deepEqual(s.expand(['dubai', 'marina', 'flat']), [[['dubai', 'marina'], ['marina']], [['flat']]], 'longest entry wins');
  assert.deepEqual(new Synonyms([['dubailand', 'dubai land']]).expand(['land', 'dubai']), [[['land']], [['dubai']]], 'terms must be in order');
});

test('yuzu: the chosen pack adds its synonyms to the site search', async (t) => {
  const yuzu = await (await makeYuzu({ config: { pack: 'real_estate' } }, { t })).yuzu();
  await yuzu.index().put('https://palm.ae/jlt', 'Jumeirah Lake Towers offices', 'en', [{ heading: '', text: 'Fitted offices for rent.' }]);
  assert.equal((await yuzu.index().search('JLT office'))[0].url, 'https://palm.ae/jlt');
});

// ------------------------------------------------------------------ prompt

test('prompt: business rules, hours and the lead rule appear only when on', async (t) => {
  const yuzu = await (await makeYuzu({ config: {
    pack: 'real_estate',
    hours: { enabled: true, week: { sat: [['10:00', '14:00']] } },
  } }, { t })).yuzu();
  const prompt = promptFor(yuzu).build('## Fact', '/');
  assert.ok(prompt.includes('BUSINESS RULES\n- Prices, availability'));
  assert.ok(prompt.indexOf('\nBUSINESS RULES\n') > prompt.indexOf('\nSAFETY\n') && prompt.indexOf('\nBUSINESS RULES\n') < prompt.indexOf('\nSITE FACTS\n'), 'after SAFETY');
  assert.ok(prompt.includes('Opening hours (Asia/Dubai time):'));
  assert.ok(prompt.includes('Right now:'));
  assert.ok(prompt.includes('[[lead]]'));
  assert.ok(prompt.includes('properties for sale and rent'), 'pack topics used while the owner kept the default');
  assert.ok(!prompt.includes('{{'));

  // PHP's make_yuzu() replaces the whole config here (array_merge), so this site has no address
  const plain = await (await makeYuzu({ config: { site: { name: '', url: '' }, leads: { enabled: false } } }, { t })).yuzu();
  const p = promptFor(plain).build('## Fact', '/');
  assert.ok(!p.includes('BUSINESS RULES'));
  assert.ok(!p.includes('Opening hours'));
  assert.ok(!p.includes('[[lead]]'));
  assert.ok(!p.includes('\n\n\n'));
  assert.ok(p.includes('The visitor is on /.\n\nWHAT YOU HELP WITH'), 'no blank line left by the hours placeholder');
  assert.ok(p.includes('official source.\n\nSITE FACTS'));

  const own = await (await makeYuzu({ config: { pack: 'real_estate', assistant: { topics: 'our villas' } } }, { t })).yuzu();
  assert.ok(promptFor(own).build('', '/').includes('our villas'), "the owner's own topics win");
});

// ------------------------------------------------------------------ /config

test('config: leads, hours, privacy, pack and pack starters', async (t) => {
  const yuzu = await leadYuzu(t, { pack: 'real_estate', leads: { fields: { email: 'required', message: 'off' } }, privacy: { policy_url: 'https://example.ae/privacy' } });
  let d = (await yuzu.api('GET', '/config')).data;
  assert.equal(d.pack, 'real_estate');
  assert.equal(d.assistant.site_name, 'Palm Homes');
  assert.equal(d.leads.enabled, true);
  assert.deepEqual(d.leads.fields.map((/** @type {any} */ f) => f.id), ['name', 'phone', 'email', 'interest', 'property_type', 'area', 'bedrooms', 'budget', 'timeframe']);
  assert.equal(d.leads.fields[2].required, true);
  assert.equal(d.leads.fields[1].label.ar, 'رقم الجوال');
  assert.deepEqual(Object.keys(d.hours), ['enabled', 'open_now', 'today', 'next_open', 'timezone', 'closed_note']);
  assert.equal(d.hours.open_now, true, 'hours off = always open');
  assert.deepEqual(d.privacy, { require_consent: false, notice: { en: '', ar: '' }, policy_url: 'https://example.ae/privacy', chat_days: 30 });
  assert.equal(d.assistant.starters.ar.length, 4, 'pack starters fill empty starters');

  const off = await leadYuzu(t, { leads: { enabled: false }, assistant: { starters: { en: ['Mine?'] } } });
  d = (await off.api('GET', '/config')).data;
  assert.deepEqual(d.leads, { enabled: false, fields: [] });
  assert.deepEqual(d.assistant.starters, { en: ['Mine?'], ar: [] });
  assert.equal(d.pack, 'general');
});

// ------------------------------------------------------------------ /lead

test('lead: saved encrypted at rest, with blind indexes and consent', async (t) => {
  const y = await leadYuzu(t, { pack: 'real_estate' });
  const conv = (await y.api('POST', '/chat', { message: 'Hi' })).data.conversation;
  const r = await y.api('POST', '/lead', leadBody({ interest: 'buy', area: 'JVC', message: 'Call after 5 please' }, { conversation: conv }));
  assert.equal(r.status, 200, String(r.body));
  const d = r.data;
  assert.equal(d.ok, true);
  assert.ok(Number.isInteger(d.lead_id));
  assert.equal(d.conversation, conv);
  assert.equal(d.message, 'Thanks Sara! The team will contact you soon.');

  const yuzu = await y.yuzu();
  const raw = /** @type {Record<string, any>} */ (await yuzu.store().db().one('SELECT * FROM {leads} WHERE id = ?', [d.lead_id]));
  const dump = JSON.stringify(raw);
  // Long enough needles that random ciphertext can't contain them by chance
  for (const plain of ['501234567', 'Sara@Example', 'Call after 5', '"buy"', '"JVC"']) {
    assert.ok(!dump.includes(plain), 'no plaintext ' + plain);
  }
  assert.ok(String(raw.phone_enc).startsWith('v1:'));
  assert.equal(await yuzu.crypto().decrypt(raw.phone_enc, 'lead:name'), null, 'bound to its field');
  assert.equal(await yuzu.crypto().decrypt(raw.phone_enc, 'lead:phone'), '+971501234567');
  assert.equal(raw.phone_hash, await yuzu.leads().phoneHash('+971501234567'));
  assert.equal(raw.email_hash, await yuzu.leads().emailHash('sara@example.com'), 'email hashed lower-case');
  assert.equal(raw.consent_version, 'v1');
  assert.ok(raw.consent_at !== null);

  const lead = /** @type {Record<string, any>} */ (await yuzu.leads().get(d.lead_id));
  assert.deepEqual(lead.fields, { interest: 'buy', area: 'JVC' });
  assert.equal(lead.email, 'Sara@Example.com');
  assert.equal(lead.page, '/listings/123');
  assert.match(String(lead.ref), /^YZ-[A-HJ-NP-Z2-9]{4}$/, 'conversation got a ref');
  assert.equal(lead.notified, false, 'no email, webhook or callback set up');
  assert.equal((await yuzu.leads().findByPhone(/** @type {string} */ (Phone.normalise('+971 50 123 4567')))).length, 1);
  assert.equal((await yuzu.leads().findByEmail('SARA@example.COM')).length, 1);
});

test('lead: without a conversation a consented one is created', async (t) => {
  const y = await leadYuzu(t);
  const d = (await y.api('POST', '/lead', leadBody({}, { conversation: null }))).data;
  assert.equal(d.ok, true);
  const yuzu = await y.yuzu();
  const c = await yuzu.store().conversation(d.conversation);
  assert.ok(c !== null && c.consent_at !== null);
  assert.equal(/** @type {any} */ (await yuzu.leads().get(d.lead_id)).conversation_id, Number(c.id));
});

test('lead: consent, honeypot, validation messages and leads switched off', async (t) => {
  const y = await leadYuzu(t, { pack: 'real_estate' });
  let r = await y.api('POST', '/lead', leadBody({ interest: 'buy' }, { consent: false }));
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'consent_required');
  assert.equal((await y.api('POST', '/lead', leadBody({ interest: 'buy' }, { consent: 'yes' }))).data.error, 'consent_required');

  r = await y.api('POST', '/lead', leadBody({ interest: 'buy' }, { website: 'http://spam.example' }));
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(Number(await y.db.value('SELECT COUNT(*) FROM {leads}')), 0, 'honeypot stores nothing');
  assert.deepEqual(y.mails, [], 'and sends nothing');

  r = await y.api('POST', '/lead', leadBody({ name: '', phone: '059 123 4567', email: 'nope', interest: 'steal', area: 'a'.repeat(81) }, { lang: 'ar' }));
  assert.equal(r.status, 422);
  const d = r.data;
  assert.equal(d.error, 'lead_invalid');
  assert.deepEqual(Object.keys(d.fields), ['name', 'phone', 'email', 'interest', 'area']);
  assert.ok(d.fields.phone.includes('رقم جوال'));
  assert.ok(Text.isArabic(d.message));
  assert.equal((await y.api('POST', '/lead', leadBody())).data.fields.interest, 'Please choose one of the options.', 'required pack field');
  assert.equal(Number(await y.db.value('SELECT COUNT(*) FROM {leads}')), 0);

  const off = await leadYuzu(t, { leads: { enabled: false } });
  assert.equal((await off.api('POST', '/lead', leadBody())).status, 404);
  assert.equal((await y.api('POST', '/lead', leadBody(), 'https://evil.example')).status, 403, 'origin rules as /chat');
});

test('lead: email off/required and message limits', async (t) => {
  const y = await leadYuzu(t, { leads: { fields: { email: 'required', message: 'off' } } });
  assert.deepEqual(Object.keys((await y.api('POST', '/lead', leadBody({ email: '' }))).data.fields), ['email']);
  assert.deepEqual(Object.keys((await y.api('POST', '/lead', leadBody({ email: 'a'.repeat(180) + '@example.com' }))).data.fields), ['email']);
  const d = (await y.api('POST', '/lead', leadBody({ message: 'ignored' }))).data;
  assert.equal(/** @type {any} */ (await (await y.yuzu()).leads().get(d.lead_id)).message, null, 'message off: not stored');

  const y2 = await leadYuzu(t);
  const r = await y2.api('POST', '/lead', leadBody({ email: '', message: 'm'.repeat(501) }));
  assert.deepEqual(Object.keys(r.data.fields), ['message']);
});

test('lead: 3 per conversation and 5 per visitor per hour', async (t) => {
  const y = await leadYuzu(t);
  const conv = (await y.api('POST', '/chat', { message: 'Hi' })).data.conversation;
  for (let i = 0; i < 3; i++) {
    assert.equal((await y.api('POST', '/lead', leadBody({}, { conversation: conv }))).status, 200);
  }
  let r = await y.api('POST', '/lead', leadBody({}, { conversation: conv }));
  assert.equal(r.status, 429);
  assert.equal(r.data.error, 'rate_limited');

  assert.equal((await y.api('POST', '/lead', leadBody())).status, 200);
  assert.equal((await y.api('POST', '/lead', leadBody())).status, 200);
  r = await y.api('POST', '/lead', leadBody());
  assert.equal(r.status, 429, '6th from the same visitor within the hour');
  assert.equal(r.headers['Retry-After'], '3600');
  assert.equal((await y.api('POST', '/lead', leadBody(), 'https://example.ae', '10.9.9.9')).status, 200, 'another visitor');
});

test('lead: outside working hours the answer says when the team opens', async (t) => {
  const y = await leadYuzu(t, { hours: { enabled: true, week: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } } });
  await (await y.yuzu()).settings().save('hours.closed_dates', []);
  let d = (await y.api('POST', '/lead', leadBody())).data;
  assert.equal(d.message, 'Thanks Sara! The team will contact you soon.', 'never opens within 14 days: plain thanks');

  // "tomorrow" in Dubai on the test clock (PHP: the real clock)
  const dubaiNow = new Date(y.runtime.now() + 4 * 3600 * 1000);
  // getUTCDay(): 0 = Sunday; Hours.DAYS starts on Monday, so today is DAYS[(d + 6) % 7] and tomorrow DAYS[d]
  const tomorrow = Hours.DAYS[dubaiNow.getUTCDay()];
  /** @type {Record<string, string[][]>} */
  const week = Object.fromEntries(Hours.DAYS.map((day) => [day, []]));
  week[tomorrow] = [['09:00', '17:00']];
  const closed = await leadYuzu(t, { hours: { enabled: true, week } });
  d = (await closed.api('POST', '/lead', leadBody({}, { lang: 'ar' }))).data;
  assert.ok(d.message.includes('سيتواصل معك الفريق عند بدء الدوام'), d.message);
  assert.ok(d.message.includes('9:00'));
});

test('lead: email notification is plain text and header-injection safe', async (t) => {
  const y = await leadYuzu(t, { pack: 'real_estate', leads: { notify_email: 'sales@example.ae' } });
  const d = (await y.api('POST', '/lead', leadBody({ name: 'Sara\r\nBcc: victim@example.com', interest: 'off_plan', message: '<b>hi</b>' }))).data;
  assert.equal(d.ok, true, JSON.stringify(d));
  assert.equal(y.mails.length, 1);
  const mail = y.mails[0];
  assert.equal(mail.to, 'sales@example.ae');
  assert.equal(mail.subject, 'New lead from your website assistant - Ref ' + /** @type {any} */ (await (await y.yuzu()).leads().get(d.lead_id)).ref);
  assert.equal(mail.headers['Content-Type'], 'text/plain; charset=UTF-8');
  for (const [k, v] of Object.entries(mail.headers)) {
    assert.doesNotMatch(k + v, /[\r\n]/, 'no CR/LF in headers');
  }
  assert.ok(!mail.body.includes('\r'));
  assert.ok(mail.body.includes('Phone: +971501234567'));
  assert.ok(mail.body.includes('I want to: Buy off-plan'), 'choice shown with its label');
  assert.ok(mail.body.includes('Page: https://example.ae/listings/123'));
  assert.ok(mail.body.includes('<b>hi</b>'), 'plain text, as typed');
  assert.ok(!mail.body.includes('\nBcc:'), 'name was cleaned to one line');

  assert.equal(Notifier.headerSafe('Sara\r\nBcc: victim@example.com'), 'Sara Bcc: victim@example.com');
});

test('lead: signed webhook, on_lead callback, and failures never fail the request', async (t) => {
  const transport = fakeTransport({ status: 200 });
  /** @type {unknown[]} */
  const seen = [];
  const y = await leadYuzu(t, { leads: { webhook_url: 'https://hooks.example.com/yuzu' } }, {
    transport,
    onLead: (/** @type {Record<string, unknown>} */ lead) => {
      seen.push(lead.phone);
    },
  });
  let d = (await y.api('POST', '/lead', leadBody())).data;
  assert.equal(d.ok, true);
  assert.equal(transport.calls.length, 1);
  const post = transport.calls[0];
  assert.equal(post.url, 'https://hooks.example.com/yuzu');
  assert.equal(post.timeoutMs, 5000);
  const h = post.headers;
  const yuzu = await y.yuzu();
  assert.equal(h['X-Yuzu-Signature'], 't=' + h['X-Yuzu-Timestamp'] + ',v1=' + await Crypto.sign(await yuzu.crypto().webhookKey(), h['X-Yuzu-Timestamp'], h['X-Yuzu-Delivery'], String(post.body)));
  const body = JSON.parse(String(post.body));
  assert.equal(body.event, 'lead.created');
  assert.equal(body.lead.phone, '+971501234567');
  assert.deepEqual(body.site, { name: 'Palm Homes', url: 'https://example.ae' });
  assert.deepEqual(seen, ['+971501234567']);
  assert.equal(/** @type {any} */ (await yuzu.leads().get(d.lead_id)).notified, true);

  // A failing webhook and a throwing callback: still 200, notified stays false
  const bad = await leadYuzu(t, { leads: { webhook_url: 'https://hooks.example.com/yuzu' } }, {
    transport: fakeTransport({ status: 500 }),
    onLead: () => {
      throw new Error('host bug');
    },
  });
  d = (await bad.api('POST', '/lead', leadBody())).data;
  assert.equal(d.ok, true);
  assert.equal(/** @type {any} */ (await (await bad.yuzu()).leads().get(d.lead_id)).notified, false);
});

test('webhook: https only and never to private, loopback or link-local addresses', async (t) => {
  const y = await leadYuzu(t, {}, { webhookResolver: (/** @type {string} */ host) => ({
    'internal.example.com': ['10.0.0.5'],
    'mixed.example.com': ['93.184.216.34', '127.0.0.1'],
    'v6.example.com': ['fd00::1'],
    'nowhere.example.com': [],
  })[host] ?? ['93.184.216.34'] });
  const n = (await y.yuzu()).notifier();
  assert.equal(await n.checkUrl('https://hooks.example.com/x'), null);
  assert.equal(await n.checkUrl('http://hooks.example.com/x'), 'not https');
  assert.equal(await n.checkUrl('https://user:pw@hooks.example.com/x'), 'not https');
  for (const url of ['https://127.0.0.1/x', 'https://10.1.2.3/', 'https://172.16.0.1/', 'https://172.31.255.255/', 'https://192.168.1.1/', 'https://169.254.169.254/latest/meta-data',
    'https://[::1]/', 'https://[fc00::1]/', 'https://[::ffff:127.0.0.1]/', 'https://localhost/', 'https://internal.example.com/', 'https://mixed.example.com/', 'https://v6.example.com/', 'https://0.0.0.0/']) {
    assert.equal(await n.checkUrl(url), 'blocked', url);
  }
  assert.equal(await n.checkUrl('https://nowhere.example.com/'), 'unresolved');
  assert.equal(Notifier.privateIp('172.32.0.1'), false);
  assert.equal(Notifier.privateIp('8.8.8.8'), false);
  assert.equal(Notifier.privateIp('2001:4860:4860::8888'), false);

  const tr = fakeTransport({ status: 200 });
  const blocked = await leadYuzu(t, { leads: { webhook_url: 'https://internal.example.com/hook' } }, { transport: tr, webhookResolver: () => ['192.168.0.10'] });
  assert.equal((await blocked.api('POST', '/lead', leadBody())).data.ok, true);
  assert.deepEqual(tr.calls, [], 'nothing sent to a private address');
});

// ------------------------------------------------------------------ /chat: lead marker and consent gate

test('chat: [[lead]] is removed and offers the form until a lead is saved', async (t) => {
  const y = await leadYuzu(t);
  let d = (await y.api('POST', '/chat', { message: 'Can someone call me? #lead' })).data;
  assert.ok(!d.reply.includes('[[lead]]'));
  assert.equal(d.offer_lead, true);
  assert.equal(d.no_info, false);
  const plain = (await y.api('POST', '/chat', { message: 'Opening hours?', conversation: d.conversation })).data;
  assert.equal(plain.offer_lead, false);

  assert.equal((await y.api('POST', '/lead', leadBody({}, { conversation: d.conversation }))).status, 200);
  assert.equal((await y.api('POST', '/chat', { message: 'Call me #lead', conversation: d.conversation })).data.offer_lead, false, 'already saved');

  const noInfo = (await y.api('POST', '/chat', { message: 'Boats? #noinfo' })).data;
  assert.equal(noInfo.no_info, true);
  assert.equal(noInfo.offer_lead, true, 'offer_on_no_info');

  const quiet = await leadYuzu(t, { leads: { offer_on_no_info: false } });
  assert.equal((await quiet.api('POST', '/chat', { message: 'Boats? #noinfo' })).data.offer_lead, false);
  assert.equal((await quiet.api('POST', '/chat', { message: 'Call me #lead' })).data.offer_lead, true);

  const off = await leadYuzu(t, { leads: { enabled: false } });
  d = (await off.api('POST', '/chat', { message: 'Call me #lead' })).data;
  assert.equal(d.offer_lead, false);
  assert.ok(!d.reply.includes('[[lead]]'));
});

test('chat: with require_consent a consented conversation is needed', async (t) => {
  const y = await leadYuzu(t, { privacy: { require_consent: true } });
  const r = await y.api('POST', '/chat', { message: 'Hi' });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'consent_required');
  assert.equal(Number(await y.db.value('SELECT COUNT(*) FROM {messages}')), 0);

  const c = (await y.api('POST', '/consent', { conversation: null, lang: 'en' })).data;
  assert.equal(c.ok, true);
  assert.equal((await y.api('POST', '/chat', { message: 'Hi', conversation: c.conversation })).status, 200);

  // Consenting an existing conversation keeps its token; a fresh one (New chat) needs consent again
  const again = (await y.api('POST', '/consent', { conversation: c.conversation })).data;
  assert.equal(again.conversation, c.conversation);
  const other = (await (await leadYuzu(t)).api('POST', '/chat', { message: 'Hi' })).data.conversation;
  assert.equal((await y.api('POST', '/chat', { message: 'Hi', conversation: other })).data.error, 'consent_required');
  assert.equal((await y.api('POST', '/consent', { conversation: null }, 'https://evil.example')).status, 403);
});

// ------------------------------------------------------------------ /forget

test('forget: deletes the conversation, its messages and its leads; unknown tokens 204', async (t) => {
  const y = await leadYuzu(t);
  const conv = (await y.api('POST', '/chat', { message: 'Hi' })).data.conversation;
  await y.api('POST', '/lead', leadBody({}, { conversation: conv }));
  const keep = (await y.api('POST', '/lead', leadBody({ name: 'Omar' }, { conversation: null }))).data.lead_id;

  assert.equal((await y.api('POST', '/forget', { conversation: conv })).status, 204);
  const yuzu = await y.yuzu();
  assert.equal(await yuzu.store().conversation(conv), null);
  assert.equal(Number(await y.db.value('SELECT COUNT(*) FROM {messages}')), 0);
  assert.deepEqual((await y.db.all('SELECT id FROM {leads}')).map((row) => Number(row.id)), [keep], "another visitor's lead stays");
  assert.equal((await y.api('POST', '/forget', { conversation: 'a'.repeat(32) })).status, 204);
  assert.equal((await y.api('POST', '/forget', {})).status, 204);
});

// ------------------------------------------------------------------ /handoff

test('handoff: WhatsApp link with an AI summary of the visitor messages and a ref', async (t) => {
  const provider = new ReplyProvider('text', "**I'm looking for a 2-bedroom flat in JVC** to rent.\n[[no-info]]");
  const y = await leadYuzu(t, {}, { providers: [provider] });
  const conv = (await y.api('POST', '/chat', { message: 'Do you have 2 bed flats in JVC for rent?' })).data.conversation;
  const d = (await y.api('POST', '/handoff', { conversation: conv, lang: 'en' })).data;
  assert.equal(d.ok, true);
  assert.match(d.ref, /^YZ-[A-HJ-NP-Z2-9]{4}$/);
  assert.ok(d.url.startsWith('https://wa.me/971500000000?text='));
  const text = waText(d.url);
  assert.equal(text, "Hello Palm Homes!\n\nI'm looking for a 2-bedroom flat in JVC to rent.\n\nRef: " + d.ref);

  const last = provider.messages.length - 1;
  assert.equal(provider.options[last].max_tokens, 120, 'summary uses a small token budget');
  assert.ok(provider.messages[last][1].content.includes('Do you have 2 bed flats'));
  assert.ok(!provider.messages[last][1].content.includes("I'm looking"), "only the visitor's messages");
  assert.equal(await y.db.value('SELECT purpose FROM {ai_usage} ORDER BY id DESC LIMIT 1'), 'summary');

  // The ref is stored and stable
  assert.equal((await y.api('POST', '/handoff', { conversation: conv })).data.ref, d.ref);
  assert.equal(await y.db.value('SELECT ref FROM {conversations} WHERE token = ?', [conv]), d.ref);
});

test('handoff: falls back to the last question, greeting only without a chat, Arabic, limits', async (t) => {
  const failing = new ScriptedProvider('down', ['server_error']);
  const y = await leadYuzu(t, {}, { providers: [new ReplyProvider('text', 'ok'), failing] });
  const conv = (await y.api('POST', '/chat', { message: 'مرحبا، أبحث عن فيلا في دبي هيلز ' + 'ب'.repeat(300) })).data.conversation;
  // Make the summary fail: only the failing provider is left
  const broken = createYuzu({
    secret: TEST_SECRET, database: y.db, runtime: y.runtime, providers: [failing],
    config: { site: { name: 'Palm Homes', url: 'https://example.ae' }, assistant: { whatsapp: 'https://wa.me/971500000000' } },
  });
  const { YuzuRequest } = await import('../src/http/request.js');
  const res = await broken.api(new YuzuRequest({
    method: 'POST', path: '/handoff', headers: { 'content-type': 'application/json', origin: SITE }, body: JSON.stringify({ conversation: conv }), ip: IP,
  }));
  const d = JSON.parse(String(res.body));
  const text = waText(d.url);
  assert.ok(text.startsWith('مرحباً Palm Homes!'), 'conversation language');
  assert.ok(text.includes('أبحث عن فيلا في دبي هيلز'));
  assert.ok(text.includes('…'), 'last question cut to 200 characters');
  assert.ok(text.includes('(Ref): ' + d.ref));
  assert.ok([...text].length <= 600);

  const none = (await y.api('POST', '/handoff', { conversation: null, lang: 'en' })).data;
  assert.equal(none.ref, null);
  assert.equal(none.url, 'https://wa.me/971500000000?text=' + rawUrlEncode('Hello Palm Homes!'));
  assert.equal((await y.api('POST', '/handoff', { conversation: 'f'.repeat(32) })).data.ref, null, 'unknown token');

  const noWa = await leadYuzu(t, { assistant: { whatsapp: '' } });
  assert.equal((await noWa.api('POST', '/handoff', { conversation: null })).status, 404);

  const limited = await leadYuzu(t);
  for (let i = 0; i < 10; i++) {
    assert.equal((await limited.api('POST', '/handoff', {})).status, 200);
  }
  assert.equal((await limited.api('POST', '/handoff', {})).status, 429);
});

// ------------------------------------------------------------------ storage

test('migration 3: repeatable, ref unique with many NULLs, FK sets leads free', async (t) => {
  const y = await leadYuzu(t);
  const db = y.db;
  assert.equal(await new Schema(db).migrate(), Schema.VERSION);
  assert.equal(await new Schema(db).migrate(), Schema.VERSION, 'running again is safe');
  const store = (await y.yuzu()).store();
  const a = await store.createConversation(null, null, 'en');
  const b = await store.createConversation(null, null, 'en');
  assert.equal(Number(await db.value('SELECT COUNT(*) FROM {conversations} WHERE ref IS NULL')), 2);
  const ref = /** @type {string} */ (await store.conversationRef(Number(a.id)));
  await assert.rejects(db.run('UPDATE {conversations} SET ref = ? WHERE id = ?', [ref, b.id]));
  assert.equal(await store.conversationRef(Number(a.id)), ref);
  assert.equal((await store.conversationByRef(ref.replace('-', '').toLowerCase()))?.ref ?? null, ref);

  const id = (await y.api('POST', '/lead', leadBody({}, { conversation: a.token }))).data.lead_id;
  await db.run('DELETE FROM {conversations} WHERE id = ?', [a.id]);
  assert.equal(await db.value('SELECT conversation_id FROM {leads} WHERE id = ?', [id]), null, 'ON DELETE SET NULL');
});

test('migration 3 upgrades a version 2 database', async (t) => {
  const { db, cleanup } = await openDatabase('sqlite');
  t.after(cleanup);
  // PHP migrates to the latest and drops what migration 3 added; Node builds version 2 directly
  assert.equal(await new Schema(db).migrate(2), 2);
  await db.insert('conversations', { token: 'a'.repeat(32), message_count: 0, created_at: dbNow(Date.now()), last_message_at: dbNow(Date.now()) });
  assert.equal(await new Schema(db).version(), 2);
  assert.equal(await new Schema(db).migrate(), Schema.VERSION);
  assert.equal(await db.value('SELECT ref FROM {conversations}'), null);
  assert.equal(Number(await db.value('SELECT COUNT(*) FROM {leads}')), 0);
});

test('cleanup deletes leads older than retention.lead_days', async (t) => {
  const y = await leadYuzu(t, { retention: { lead_days: 30 } });
  const old = (await y.api('POST', '/lead', leadBody())).data.lead_id;
  const fresh = (await y.api('POST', '/lead', leadBody({ name: 'Omar' }))).data.lead_id;
  await y.db.run('UPDATE {leads} SET created_at = ? WHERE id = ?', [dbNow(y.runtime.now(), -31 * 86400), old]);
  const yuzu = await y.yuzu();
  const result = await yuzu.cleanup();
  assert.equal(result[3], 1);
  assert.equal(await yuzu.leads().get(old), null);
  assert.ok((await yuzu.leads().get(fresh)) !== null);
});

// ------------------------------------------------------------------ admin (package N6)

/**
 * PHP lead_admin(): leadYuzu() plus an admin client that did the setup (right code, test password).
 * @param {{ after(fn: () => unknown): void }} t
 * @param {Record<string, unknown>} [config]
 * @param {Record<string, any>} [options]
 */
async function leadAdmin(t, config = {}, options = {}) {
  const y = await leadYuzu(t, config, options);
  const c = new AdminClient(y);
  await c.json('POST', '/api/setup', { code: await (await y.yuzu()).crypto().setupCode(), password: ADMIN_PASSWORD });
  return { y, c };
}

/** @param {any[]} items */
const ids = (items) => items.map((/** @type {any} */ i) => i.id);

test('admin leads: list, filters, search by ref, phone, email and name; detail, update, delete', async (t) => {
  const { y, c } = await leadAdmin(t, { pack: 'real_estate' });
  const yuzu = await y.yuzu();
  const conv = (await y.api('POST', '/chat', { message: 'Villas?' })).data.conversation;
  const sara = (await y.api('POST', '/lead', leadBody({ interest: 'buy' }, { conversation: conv }))).data.lead_id;
  const omar = (await y.api('POST', '/lead', leadBody({ name: 'Omar Al Hashimi', phone: '+44 7700 900123', email: '', interest: 'rent' }))).data.lead_id;

  const list = await c.json('GET', '/api/leads');
  assert.equal(list.total, 2);
  assert.deepEqual(ids(list.items), [omar, sara]);
  assert.deepEqual(Object.keys(list.items[0]), ['id', 'created_at', 'name', 'phone', 'email', 'fields', 'status', 'page', 'lang', 'conversation_id', 'ref', 'notified']);
  assert.deepEqual(list.items[0].fields, { interest: 'rent' });

  const ref = (await yuzu.leads().get(sara)).ref;
  const q = async (/** @type {string} */ s) => ids((await c.json('GET', '/api/leads?q=' + encodeURIComponent(s))).items);
  assert.deepEqual(await q(ref.toLowerCase()), [sara], 'by ref');
  assert.deepEqual(await q('0501234567'), [sara], 'by phone');
  assert.deepEqual(await q('+447700900123'), [omar]);
  assert.deepEqual(await q('SARA@example.com'), [sara], 'by email');
  assert.deepEqual(await q('hashimi'), [omar], 'part of a name');
  assert.equal((await c.json('GET', '/api/leads?q=nobody')).total, 0);
  assert.equal((await c.call('GET', '/api/leads?status=deleted')).status, 422);

  const d = await c.json('GET', '/api/leads/' + sara);
  assert.equal(d.lead.name, 'Sara');
  assert.equal(conv !== '', true);
  assert.equal(d.conversation.ref, ref);
  assert.ok(Object.hasOwn(d.lead, 'consent_at') && d.lead.consent_at !== null);

  const u = await c.json('PUT', '/api/leads/' + sara, { status: 'contacted', note: 'Called, wants a viewing on Sat' });
  assert.equal(u.lead.status, 'contacted');
  assert.equal(u.lead.note, 'Called, wants a viewing on Sat');
  assert.equal((await c.call('PUT', '/api/leads/' + sara, { body: { status: 'won' } })).status, 422);
  assert.equal((await c.call('PUT', '/api/leads/' + sara, { body: { note: 'n'.repeat(1001) } })).status, 422);
  assert.equal((await c.call('PUT', '/api/leads/' + sara, { body: { name: 'x' } })).status, 422);
  assert.equal((await c.json('PUT', '/api/leads/' + sara, { note: '' })).lead.note, null);
  assert.deepEqual(ids((await c.json('GET', '/api/leads?status=contacted')).items), [sara]);
  assert.deepEqual(ids((await c.json('GET', '/api/leads?status=new')).items), [omar]);

  // Conversation detail and search by ref
  const cid = (await yuzu.leads().get(sara)).conversation_id;
  const cd = (await c.json('GET', '/api/conversations/' + cid)).conversation;
  assert.equal(cd.ref, ref);
  assert.deepEqual(cd.leads, [sara]);
  assert.deepEqual(ids((await c.json('GET', '/api/conversations?q=' + encodeURIComponent(ref))).items), [cid]);

  assert.equal((await c.call('DELETE', '/api/leads/' + omar)).status, 200);
  assert.equal((await c.call('GET', '/api/leads/' + omar)).status, 404);
  assert.equal((await c.call('DELETE', '/api/leads/' + omar)).status, 404);
  assert.equal((await new AdminClient(y).call('GET', '/api/leads')).status, 401, 'needs a login');
});

test('admin leads: CSV export with BOM, labels and formula injection neutralised', async (t) => {
  const { y, c } = await leadAdmin(t, { pack: 'real_estate' });
  await y.api('POST', '/lead', leadBody({ name: '=HYPERLINK("http://evil.example","x")', interest: 'off_plan', area: '@SUM(A1)', message: '-2+3\nline two' }));
  await y.api('POST', '/lead', leadBody({ name: 'Omar', interest: 'buy' }));
  const r = await c.call('GET', '/api/leads/export.csv');
  assert.equal(r.status, 200);
  assert.equal(r.headers['Content-Type'], 'text/csv; charset=utf-8');
  assert.ok(r.headers['Content-Disposition'].includes('attachment; filename="yuzu-leads-'));
  const body = typeof r.body === 'string' ? r.body : new TextDecoder().decode(r.body);
  assert.ok(body.startsWith('﻿'), 'BOM');
  const csv = body.slice(1);
  const header = csv.slice(0, csv.indexOf('\n'));
  const cells = [...header.matchAll(/"((?:[^"]|"")*)"|([^,]+)/g)].map((m) => (m[1] ?? m[2]).replaceAll('""', '"'));
  assert.deepEqual(cells, ['ID', 'Received (UTC)', 'Status', 'Name', 'Phone', 'Email', 'I want to', 'Property type', 'Area or community', 'Bedrooms', 'Budget (AED)', 'Timeframe', 'Message', 'Page', 'Language', 'Ref', 'Note', 'Consent (UTC)']);
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes("'@SUM(A1)"));
  assert.ok(csv.includes("'+971501234567"));
  assert.ok(csv.includes('"\'-2+3\nline two"'));
  assert.ok(csv.includes('Buy off-plan'));
  assert.equal(AdminApi.csvCell('\tx'), "'\tx");
  assert.equal(AdminApi.csvCell('\rx'), "'\rx");
  assert.equal(AdminApi.csvCell('Sara'), 'Sara');
  assert.equal(AdminApi.csvCell(null), '');
  const closed = (await c.call('GET', '/api/leads/export.csv?status=closed')).body;
  assert.equal(String(closed).split('\n').length - 1, 1, 'header only');
});

test('admin packs and test-notify', async (t) => {
  const transport = fakeTransport({ status: 404 });
  const { y, c } = await leadAdmin(t, { leads: { notify_email: 'sales@example.ae', webhook_url: 'https://hooks.example.com/x' } }, { transport });
  const yuzu = await y.yuzu();
  const p = await c.json('GET', '/api/packs');
  assert.deepEqual(ids(p.items), ['general', 'ecommerce', 'real_estate']);
  assert.deepEqual(Object.keys(p.items[1]), ['id', 'label', 'topics', 'starters', 'lead_fields']);

  const d = await c.json('POST', '/api/leads/test-notify');
  assert.equal(d.email, 'sent');
  assert.equal(d.webhook, 'failed', 'no reason: not a network probe');
  assert.equal(d.webhook_key, await yuzu.crypto().webhookKey());
  assert.ok(y.mails[0].subject.includes('[Test]'));
  assert.equal(JSON.parse(String(transport.calls[0].body)).event, 'lead.test');
  assert.equal(Number(await y.db.value('SELECT COUNT(*) FROM {leads}')), 0, 'test data is not stored');

  const { c: off } = await leadAdmin(t);
  const o = await off.json('POST', '/api/leads/test-notify');
  assert.deepEqual([o.ok, o.email, o.webhook], [true, 'off', 'off']);
  assert.deepEqual(Object.keys(o).slice(0, 3), ['ok', 'email', 'webhook']);
});

test('admin privacy: find, export and erase by phone, email or ref; policy text', async (t) => {
  const { y, c } = await leadAdmin(t);
  const yuzu = await y.yuzu();
  const conv = (await y.api('POST', '/chat', { message: 'My email is sara@example.com, call me' })).data.conversation;
  const sara = (await y.api('POST', '/lead', leadBody({}, { conversation: conv }))).data.lead_id;
  const omarConv = (await y.api('POST', '/chat', { message: 'Hello' })).data.conversation;
  const omar = (await y.api('POST', '/lead', leadBody({ name: 'Omar', phone: '052 222 3333', email: '' }, { conversation: omarConv }))).data.lead_id;

  let f = await c.json('POST', '/api/privacy/find', { phone: '+971 50 123 4567' });
  assert.deepEqual(ids(f.leads), [sara]);
  assert.equal(f.conversations.length, 1);
  f = await c.json('POST', '/api/privacy/find', { email: 'sara@example.com' });
  assert.deepEqual(ids(f.leads), [sara]);
  const ref = (await yuzu.leads().get(omar)).ref;
  assert.deepEqual(ids((await c.json('POST', '/api/privacy/find', { ref })).leads), [omar]);
  assert.equal((await c.call('POST', '/api/privacy/find', { body: {} })).status, 422);
  assert.equal((await c.call('POST', '/api/privacy/find', { body: { phone: 'abc' } })).status, 422);
  assert.equal((await c.call('POST', '/api/privacy/find', { body: { ref: 'YZ-0000' } })).status, 422);

  const x = await c.call('POST', '/api/privacy/export', { body: { phone: '0501234567' } });
  assert.equal(x.status, 200);
  assert.ok(x.headers['Content-Disposition'].includes('attachment; filename="yuzu-privacy-export-'));
  const data = JSON.parse(String(x.body));
  assert.equal(data.leads[0].name, 'Sara');
  assert.equal(data.conversations[0].messages[0].content, 'My email is sara@example.com, call me');

  assert.equal((await c.call('POST', '/api/privacy/erase', { body: { phone: '0501234567' } })).status, 422, 'needs confirm');
  const e = await c.json('POST', '/api/privacy/erase', { phone: '0501234567', confirm: true });
  assert.deepEqual(e, { ok: true, leads: 1, conversations: 1, mentions: [] });
  assert.equal(await yuzu.leads().get(sara), null);
  assert.equal(await yuzu.store().conversation(conv), null);
  assert.ok((await yuzu.leads().get(omar)) !== null, 'others untouched');
  assert.ok((await yuzu.store().conversation(omarConv)) !== null);

  const p = await c.json('GET', '/api/privacy/policy-text');
  assert.ok(p.en.includes('Palm Homes'));
  assert.ok(p.en.includes('30 days'));
  assert.ok(p.en.includes('365 days'));
  assert.ok(p.en.includes('mock'), 'AI providers in the chain');
  assert.ok(p.ar.includes('حذف محادثتي'));
});

test('admin settings: pack, leads, hours, privacy and lead retention rules', async (t) => {
  const { y, c } = await leadAdmin(t);
  const yuzu = await y.yuzu();
  const s = await c.json('GET', '/api/settings');
  assert.equal(s.settings.pack, 'general');
  assert.deepEqual(s.settings.leads, { enabled: true, fields: { email: 'optional', message: 'optional' }, offer_on_no_info: true, notify_email: '', webhook_url: '' });
  assert.equal(s.settings.hours.week.length ?? Object.keys(s.settings.hours.week).length, 7);
  assert.equal(s.settings.retention.lead_days, 365);
  assert.equal(s.webhook_key, await yuzu.crypto().webhookKey());

  const saved = (await c.json('PUT', '/api/settings', {
    pack: 'real_estate',
    leads: { fields: { email: 'required' }, notify_email: ' sales@example.ae ', webhook_url: 'https://hooks.example.com/x' },
    hours: { enabled: true, timezone: 'Asia/Riyadh', week: { sun: [['09:00', '17:00']] }, closed_dates: ['2026-12-25', '2026-12-02', '2026-12-25'], closed_note: { ar: 'عطلة' } },
    privacy: { require_consent: true, notice: { en: 'We keep chats.' }, policy_url: 'https://example.ae/privacy' },
    retention: { lead_days: 90 },
  })).settings;
  assert.equal(saved.pack, 'real_estate');
  assert.equal(saved.leads.fields.email, 'required');
  assert.equal(saved.leads.fields.message, 'optional');
  assert.equal(saved.leads.notify_email, 'sales@example.ae');
  assert.deepEqual(saved.hours.week.sun, [['09:00', '17:00']]);
  assert.deepEqual(saved.hours.week.mon, [], 'days not sent are closed');
  assert.deepEqual(saved.hours.closed_dates, ['2026-12-02', '2026-12-25']);
  assert.equal(saved.hours.timezone, 'Asia/Riyadh');
  assert.equal(saved.privacy.require_consent, true);
  assert.equal(saved.retention.lead_days, 90);
  const fresh = createYuzu({ secret: TEST_SECRET, database: y.db, runtime: y.runtime, providers: [new MockProvider('mock')] });
  const fy = await fresh.scope();
  assert.equal(fy.pack().id, 'real_estate');
  assert.deepEqual(fy.settings().get('hours.week.sun'), [['09:00', '17:00']]);

  /** @type {Record<string, any>} */
  const bad = {
    pack: { pack: 'cars' },
    'leads.fields.email': { leads: { fields: { email: 'maybe' } } },
    'leads.notify_email': { leads: { notify_email: 'a@b.c\r\nBcc: x@y.z' } },
    'leads.webhook_url': { leads: { webhook_url: 'http://hooks.example.com' } },
    'hours.timezone': { hours: { timezone: 'Mars/Olympus' } },
    'hours.week.fri.0': { hours: { week: { fri: [['22:00', '02:00']] } } },
    'hours.week.mon.1': { hours: { week: { mon: [['09:00', '13:00'], ['12:00', '18:00']] } } },
    'hours.week.tue.0': { hours: { week: { tue: [['9am', '5pm']] } } },
    'hours.week.funday': { hours: { week: { funday: [] } } },
    'hours.week': { hours: { week: 'always' } },
    'hours.closed_dates': { hours: { closed_dates: ['2026-02-30'] } },
    'hours.closed_note.en': { hours: { closed_note: { en: 'x'.repeat(401) } } },
    'privacy.notice.ar': { privacy: { notice: { ar: 'x'.repeat(401) } } },
    'privacy.policy_url': { privacy: { policy_url: 'javascript:alert(1)' } },
    'retention.lead_days': { retention: { lead_days: 1096 } },
    'privacy.require_consent': { privacy: { require_consent: 'yes' } },
  };
  for (const [path, body] of Object.entries(bad)) {
    const d = await c.json('PUT', '/api/settings', body, 422);
    assert.ok(d.fields && Object.hasOwn(d.fields, path), path + ': ' + JSON.stringify(d.fields));
  }
  for (const url of ['https://127.0.0.1/x', 'https://localhost/x', 'https://[::1]/x', 'https://192.168.1.10/hook']) {
    const d = await c.json('PUT', '/api/settings', { leads: { webhook_url: url } }, 422);
    assert.ok(Object.hasOwn(d.fields, 'leads.webhook_url'), url);
  }
  const many = Array.from({ length: 61 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
  const d = await c.json('PUT', '/api/settings', { hours: { closed_dates: many } }, 422);
  assert.ok(Object.hasOwn(d.fields, 'hours.closed_dates'), 'at most 60');
});

test('admin overview counts leads this week', async (t) => {
  const { y, c } = await leadAdmin(t);
  await y.api('POST', '/lead', leadBody());
  assert.equal((await c.json('GET', '/api/overview')).week.leads, 1);
});

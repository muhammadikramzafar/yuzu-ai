// @ts-check
// Port of packages/php-core/tests/RegressionTest.php (same test names): fixes from the first code
// review (v0.1) and the first deploys. Two tests are PHP-specific and ported as their nearest Node
// equivalent (see the comments on "transaction inside a host transaction …" and "prompt template:
// system.txt by default …").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createYuzu } from '../src/app.js';
import { MISSING_TEMPLATE, PromptBuilder } from '../src/chat/prompt-builder.js';
import { CallbackSource } from '../src/knowledge/callback-source.js';
import { Item } from '../src/knowledge/item.js';
import { KnowledgeBase } from '../src/knowledge/knowledge-base.js';
import { cleanTranslation } from '../src/knowledge/query-translator.js';
import { MockProvider } from '../src/providers/mock-provider.js';
import { Schema } from '../src/store/schema.js';
import { Crypto } from '../src/support/crypto.js';
import { Text } from '../src/support/text.js';
import { REPO_DIR, fakeTransport, fileResources } from './support.js';
import { openDatabase } from './store-support.js';
import { ScriptedProvider } from './n4-support.js';
import { ReplyProvider, SITE, TEST_SECRET, makeYuzu, merge } from './n5-support.js';

/** api_request()'s default visitor address. */
const IP = '10.0.0.1';

/** The system prompt template the app uses (PHP: PromptBuilder's default file). */
const TEMPLATE = /** @type {string} */ (await fileResources().text('prompts/system.txt'));

/**
 * PHP mock_yuzu() (ApiTest.php).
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
 * api_request(method, path, body, origin, ip).
 * @param {import('./n5-support.js').Made} y
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @param {string|null} [origin]
 * @param {string} [ip]
 */
function request(y, method, path, body = null, origin = SITE, ip = IP) {
  return y.call(method, path, { origin, ip, raw: body === null ? '' : JSON.stringify(body) });
}

test('allow_paid given as the string "false" (or "1") does not turn paid AI on', async (t) => {
  for (const value of ['false', 'true', '1', 1, 'yes']) {
    const y = await makeYuzu({ config: { allow_paid: value }, keys: { groq: { key: 'k' } } }, { t, runtime: { transport: fakeTransport() } });
    await (await y.yuzu()).settings().save('chain', [{ provider: 'groq', model: 'some-paid-model' }]);
    const fresh = createYuzu({ secret: TEST_SECRET, database: y.db, runtime: y.runtime, config: { allow_paid: value }, keys: { groq: { key: 'k' } } });
    assert.deepEqual(await (await fresh.scope()).providers(), [], 'allow_paid=' + JSON.stringify(value));
  }
});

test('string booleans are parsed, not cast', async (t) => {
  const yuzu = await (await makeYuzu({ config: { enabled: 'false', assistant: { branding: 'off' } } }, { t })).yuzu();
  assert.equal(yuzu.settings().bool('enabled', true), false);
  assert.equal(yuzu.settings().bool('assistant.branding', true), false);
  assert.equal(yuzu.settings().bool('missing', true), true);
});

test('saving a whole settings group keeps the defaults it does not mention', async (t) => {
  const { db, cleanup } = await openDatabase('sqlite');
  t.after(cleanup);
  const app = createYuzu({ secret: TEST_SECRET, database: db, runtime: (await makeYuzu({}, { t })).runtime });
  await app.install();
  const yuzu = await app.scope();
  await yuzu.settings().save('limits', { per_ip_hour: 10 });
  await yuzu.settings().save('limits.per_ip_day', 70);
  const again = await app.scope();
  assert.equal(again.settings().int('limits.per_ip_hour'), 10);
  assert.equal(again.settings().int('limits.per_ip_day'), 70);
  assert.equal(again.settings().int('limits.total_timeout'), 40);
});

test('an interrupted install can be run again', async (t) => {
  const { db, cleanup } = await openDatabase('sqlite');
  t.after(cleanup);
  // Simulate a half-finished first install: some tables and one index exist, no version recorded
  await db.run('CREATE TABLE {conversations} (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, ip_hash TEXT, start_page TEXT, lang TEXT, message_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_message_at TEXT NOT NULL)');
  await db.run('CREATE INDEX {conversations}_last ON {conversations} (last_message_at)');
  const schema = new Schema(db);
  assert.equal(await schema.version(), 0);
  assert.equal(await schema.migrate(), Schema.VERSION);
  assert.equal(await schema.version(), Schema.VERSION);
});

test('IPv6 visitors share one limit per /64 network', async () => {
  const c = await Crypto.create(TEST_SECRET);
  assert.equal(await c.hashIp('2001:db8:1:2::1'), await c.hashIp('2001:db8:1:2:ffff:ffff:ffff:ffff'));
  assert.notEqual(await c.hashIp('2001:db8:1:2::1'), await c.hashIp('2001:db8:1:3::1'));
  assert.notEqual(await c.hashIp('10.0.0.1'), await c.hashIp('10.0.0.2'), 'IPv4 stays per address');
});

test('default ports are ignored when matching origins', () => {
  assert.equal(Text.origin('https://x.com:443'), 'https://x.com');
  assert.equal(Text.origin('http://x.com:80'), 'http://x.com');
  assert.equal(Text.origin('https://x.com:8443'), 'https://x.com:8443');
});

test('an encrypted key moved to another setting name does not decrypt', async () => {
  const c = await Crypto.create(TEST_SECRET);
  const enc = await c.encrypt('gsk_x', 'keys.groq.key');
  assert.equal(await c.decrypt(enc, 'keys.groq.key'), 'gsk_x');
  assert.equal(await c.decrypt(enc, 'keys.openrouter.key'), null);
});

test('a nearly-full facts block skips an item instead of leaving a stub', async () => {
  const kb = new KnowledgeBase([new CallbackSource(() => [
    new Item('First', 'x'.repeat(980), null, 1.0, true),
    new Item('Title that would be cut', 'y'.repeat(500), null, 0.9, true),
  ])]);
  const facts = (await kb.retrieve('q', null, 'en', 1000)).facts;
  assert.ok(!facts.includes('## Ti'));
});

test('a chat no provider could answer is not stored, so a retry is not counted twice', async (t) => {
  const y = await makeYuzu({ providers: [new ScriptedProvider('a', ['transient', 'ok'])] }, { t });
  const r = await request(y, 'POST', '/chat', { message: 'Hello' });
  assert.equal(r.status, 503);
  const token = r.data.conversation;
  const store = (await y.yuzu()).store();
  assert.equal(Number((await store.conversation(token))?.message_count), 0);
  const r2 = await request(y, 'POST', '/chat', { message: 'Hello', conversation: token });
  assert.equal(r2.status, 200);
  assert.equal(Number((await store.conversation(token))?.message_count), 1);
});

test('daily limit answers Retry-After 86400, hourly limit 3600', async (t) => {
  const hourly = await mockYuzu(t, { limits: { per_ip_hour: 1, per_ip_day: 10 } });
  await request(hourly, 'POST', '/chat', { message: 'one' });
  assert.equal((await request(hourly, 'POST', '/chat', { message: 'two' })).headers['Retry-After'], '3600');
  const daily = await mockYuzu(t, { limits: { per_ip_hour: 10, per_ip_day: 1 } });
  await request(daily, 'POST', '/chat', { message: 'one' });
  assert.equal((await request(daily, 'POST', '/chat', { message: 'two' })).headers['Retry-After'], '86400');
});

test('production: same-origin requests without an Origin header (browsers omit it on GET) are allowed', async (t) => {
  const y = await mockYuzu(t);
  /**
   * @param {string} method
   * @param {string} path
   * @param {Record<string, string>} [headers]
   * @param {unknown} [body]
   */
  const noOrigin = (method, path, headers = {}, body = null) => y.call(method, path, {
    origin: null, headers, ip: '10.0.0.9', raw: body === null ? '' : JSON.stringify(body),
  });
  // GET /config: public, so allowed even without Origin or Sec-Fetch-Site
  assert.equal((await noOrigin('GET', '/config')).status, 200);
  // Same-origin marker set by the browser
  assert.equal((await noOrigin('POST', '/chat', { 'sec-fetch-site': 'same-origin' }, { message: 'Hi' })).status, 200);
  // No Origin and no browser marker: still refused for chat in production
  assert.equal((await noOrigin('POST', '/chat', {}, { message: 'Hi' })).status, 403);
  assert.equal((await noOrigin('POST', '/chat', { 'sec-fetch-site': 'cross-site' }, { message: 'Hi' })).status, 403);
  // A foreign Origin is still refused even with a forged-looking marker
  assert.equal((await request(y, 'POST', '/chat', { message: 'Hi' }, 'https://evil.example')).status, 403);
});

test('the www / non-www twin of the site address is allowed; other subdomains are not', async (t) => {
  const y = await mockYuzu(t); // site.url https://example.ae
  assert.equal((await request(y, 'GET', '/config', null, 'https://www.example.ae')).status, 200);
  assert.equal((await request(y, 'GET', '/config', null, 'https://shop.example.ae')).status, 403);
  assert.equal((await request(y, 'POST', '/chat', { message: 'Hi' }, 'http://www.example.ae')).status, 403); // scheme must match
  const www = await mockYuzu(t, { site: { url: 'https://www.example.ae' } });
  assert.equal((await request(www, 'POST', '/chat', { message: 'Hi' }, 'https://example.ae')).status, 200);
});

// PHP: a host that opened its own PDO transaction keeps it; Yuzu's transactions inside it become
// savepoints. Node hosts never share a connection handle with Yuzu (spec 7.1), so the nearest
// equivalent is an outer Database.transaction() standing in for the host's: the inner ones are
// savepoints, a failing inner one rolls back alone, and the outer one decides. (database.test.js
// covers nesting on every store.)
test('transaction inside a host transaction uses a savepoint and leaves the host in charge', async (t) => {
  const y = await makeYuzu({}, { t });
  const db = y.db;
  await assert.rejects(db.transaction(async (host) => {
    await host.transaction((d) => d.run("INSERT INTO {meta} (name, value) VALUES ('a', '1')"));
    try {
      await host.transaction(async (d) => {
        await d.run("INSERT INTO {meta} (name, value) VALUES ('b', '2')");
        throw new Error('inner failure');
      });
    } catch {
      // the host carries on
    }
    assert.equal(await host.value("SELECT value FROM {meta} WHERE name = 'a'"), '1', 'host transaction still open');
    assert.equal(await host.value("SELECT value FROM {meta} WHERE name = 'b'"), null);
    throw new Error('the host decides: everything is undone');
  }), /the host decides/);
  assert.equal(await db.value("SELECT value FROM {meta} WHERE name = 'a'"), null);
});

test('page URL: a site in a sub-folder does not repeat the path', async (t) => {
  const yuzu = await (await makeYuzu({ config: { site: { name: 'Sub', url: 'http://localhost:8090/projects/app/' } } }, { t })).yuzu();
  const prompt = new PromptBuilder(yuzu.settings(), TEMPLATE, {}, { now: yuzu.runtime().now }).build('', '/projects/app/work');
  assert.ok(prompt.includes('http://localhost:8090/projects/app/work'));
  assert.ok(!prompt.includes('/projects/app/projects/app'));
});

test('theme: auto by default, light or dark when set, anything else is auto', async (t) => {
  assert.equal((await request(await makeYuzu({}, { t }), 'GET', '/config')).data.assistant.theme, 'auto');
  const dark = await makeYuzu({ config: { site: { url: 'https://example.ae' }, assistant: { theme: 'dark' } } }, { t });
  assert.equal((await request(dark, 'GET', '/config')).data.assistant.theme, 'dark');
  const bad = await makeYuzu({ config: { site: { url: 'https://example.ae' }, assistant: { theme: 'neon' } } }, { t });
  assert.equal((await request(bad, 'GET', '/config')).data.assistant.theme, 'auto');
});

// Pilot (v0.1): an Arabic question about services got the "Custom PHP" chips of the question before.

/**
 * A site with an English project page and an Arabic services page.
 * @param {{ after(fn: () => unknown): void }} t
 */
async function chipsYuzu(t) {
  const y = await mockYuzu(t);
  const index = (await y.yuzu()).index();
  await index.put('https://example.ae/projects/custom-php', 'Custom PHP projects', 'en', [
    { heading: 'Custom PHP', text: 'Custom PHP web applications built for clients: booking portals, dashboards and APIs.' },
  ]);
  await index.put('https://example.ae/ar/services', 'خدماتنا', 'ar', [
    { heading: 'الخدمات', text: 'الخدمات: تصميم المواقع، المتاجر الإلكترونية، تحسين محركات البحث.' },
  ]);
  return y;
}

/**
 * The chip URLs of one chat reply.
 * @param {Record<string, any>} data
 * @returns {string[]}
 */
function chipUrls(data) {
  return (data.links ?? []).map((/** @type {{ url: string }} */ l) => l.url);
}

test('link chips follow the latest question, not the one before', async (t) => {
  const y = await chipsYuzu(t);
  const first = (await request(y, 'POST', '/chat', { message: 'Show me your Custom PHP projects' })).data;
  assert.deepEqual(chipUrls(first), ['https://example.ae/projects/custom-php']);

  const second = (await request(y, 'POST', '/chat', { message: 'ما هي الخدمات؟', conversation: first.conversation })).data;
  assert.deepEqual(chipUrls(second), ['https://example.ae/ar/services'], 'a self-contained question keeps no chips from the previous one');
});

test('a follow-up that matches nothing on its own keeps the chips of the topic', async (t) => {
  const y = await chipsYuzu(t);
  const first = (await request(y, 'POST', '/chat', { message: 'Show me your Custom PHP projects' })).data;
  const more = (await request(y, 'POST', '/chat', { message: 'tell me more', conversation: first.conversation })).data;
  assert.deepEqual(chipUrls(more), ['https://example.ae/projects/custom-php']);
});

// muhammadikram.dev deploy (v0.1): *.md files were left out, so the prompt template was missing.

// PHP looks for resources/prompts/system.txt and falls back to an old system.md. Node reads only
// the resource prompts/system.txt (spec 5.3: a synced copy of spec/prompts/system.txt; no system.md
// ever shipped in the npm package), so the nearest equivalent checks that the app takes its
// template from that resource.
test('prompt template: system.txt by default, the old system.md when only that one is there', async (t) => {
  assert.equal(TEMPLATE, readFileSync(join(REPO_DIR, 'spec', 'prompts', 'system.txt'), 'utf8'), 'the synced copy');
  const base = fileResources();
  const provider = new ReplyProvider('text', 'ok');
  const y = await makeYuzu({ providers: [provider] }, { t, runtime: { resources: {
    text: async (/** @type {string} */ path) => (path === 'prompts/system.txt' ? 'New template for {{site_name}}' : base.text(path)),
    bytes: base.bytes,
  } } });
  assert.equal((await request(y, 'POST', '/chat', { message: 'Hi' })).status, 200);
  assert.equal(provider.messages[0][0].content, 'New template for Test Site');
});

test('prompt template missing: the error says the deploy probably left it out', async (t) => {
  const yuzu = await (await makeYuzu({}, { t })).yuzu();
  assert.throws(() => new PromptBuilder(yuzu.settings(), null), (e) => {
    assert.ok(e instanceof Error);
    assert.equal(e.message, MISSING_TEMPLATE);
    assert.ok(e.message.includes('system.txt'));
    assert.ok(e.message.includes('deployed'));
    return true;
  });
  assert.throws(() => new PromptBuilder(yuzu.settings(), ''), { message: MISSING_TEMPLATE });

  // The app: an empty template fails the request with the generic 500, never the details
  const y = await makeYuzu({ providers: [new MockProvider('mock')], promptText: '' }, { t });
  const r = await request(y, 'POST', '/chat', { message: 'Hi' });
  assert.equal(r.status, 500);
  assert.equal(r.data.error, 'server_error');
  assert.ok(!String(r.body).includes('deployed'));
  assert.ok(y.runtime.logs.some((l) => l.level === 'error'), 'logged');
});

test('translation clean-up trims quotes as whole characters: an Arabic word ending in ث survives', () => {
  assert.equal(cleanTranslation('بحث'), 'بحث');
  assert.equal(cleanTranslation('«بحث عن فلل»'), 'بحث عن فلل');
  assert.equal(cleanTranslation('  "Villas in   Dubai Hills"  '), 'Villas in Dubai Hills');
  assert.equal(cleanTranslation('<b>x</b>  y'), 'x y');
});

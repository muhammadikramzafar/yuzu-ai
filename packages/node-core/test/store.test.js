// @ts-check
// Port of StoreTest plus the Store methods other PHP tests exercise through Yuzu (facts, admin
// lists, refs, privacy search, rate-limit counters, settings), on every store.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_KINDS, disposeMiniflare, openDatabase, skipReason } from './store-support.js';
import { TEST_SECRET } from './support.js';
import { Schema } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import { dbNow } from '../src/store/database.js';
import { phpInt } from '../src/support/php.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';

after(disposeMiniflare);

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);

/**
 * @param {import('./store-support.js').StoreKind} kind
 * @param {import('../src/store/store.js').StoreOptions} [opts]
 */
async function fresh(kind, opts = {}) {
  const opened = await openDatabase(kind);
  await new Schema(opened.db).migrate();
  let clock = NOW;
  const store = new Store(opened.db, { now: () => clock, ...opts });
  return { ...opened, store, /** @param {number} ms */ advance: (ms) => { clock += ms; }, now: () => clock };
}

/** Test normaliser standing in for N5's Phone.normalise: UAE numbers only. @param {string} s */
function uaePhone(s) {
  const d = s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0)).replace(/[^\d+]/g, '');
  if (/^05\d{8}$/.test(d)) {
    return '+971' + d.slice(1);
  }
  if (/^\+?9715\d{8}$/.test(d)) {
    return '+' + d.replace(/^\+/, '');
  }
  return null;
}

for (const kind of ALL_KINDS) {
  const skip = skipReason(kind) ?? false;
  /** @param {string} name @param {(env: Awaited<ReturnType<typeof fresh>>) => Promise<void>} fn @param {import('../src/store/store.js').StoreOptions} [opts] */
  const t = (name, fn, opts) => test(`${name} [${kind}]`, { skip }, async () => {
    const env = await fresh(kind, opts);
    try {
      await fn(env);
    } finally {
      await env.cleanup();
    }
  });

  t('conversation, history order and message count', async ({ store }) => {
    const c = await store.createConversation('h', '/', 'en');
    assert.match(c.token, /^[a-f0-9]{32}$/);
    await store.addMessage(c.id, 'user', 'one', { ip_hash: 'h' });
    await store.addMessage(c.id, 'assistant', 'two');
    await store.addMessage(c.id, 'user', 'three', { ip_hash: 'h' });
    assert.deepEqual((await store.history(c.id, 10)).map((m) => m.content), ['one', 'two', 'three']);
    assert.deepEqual((await store.history(c.id, 2)).map((m) => m.content), ['two', 'three']);
    assert.deepEqual(await store.history(c.id, 0), []);
    assert.equal(phpInt((await store.conversation(c.token))?.message_count), 2);
    assert.equal(await store.conversation('not-a-token'), null);
    // removeMessage undoes the count of a user message only
    const m = await store.addMessage(c.id, 'user', 'four');
    await store.removeMessage(c.id, m);
    assert.equal(phpInt((await store.conversation(c.token))?.message_count), 2);
    await store.removeMessage(c.id, 99999);
  });

  t('feedback only on an assistant message of the same conversation', async ({ store }) => {
    const a = await store.createConversation(null, null, null);
    const b = await store.createConversation(null, null, null);
    const user = await store.addMessage(a.id, 'user', 'q');
    const reply = await store.addMessage(a.id, 'assistant', 'r');
    assert.equal(await store.feedback(a.id, reply, 1), true);
    assert.equal(await store.feedback(b.id, reply, 1), false, 'other conversation');
    assert.equal(await store.feedback(a.id, user, 1), false, 'user message');
    assert.equal(await store.feedback(a.id, reply, -5), true, 'replaced');
    const msgs = await store.conversationMessages(a.id);
    assert.deepEqual(msgs.map((x) => (x.feedback === null ? null : phpInt(x.feedback))), [null, -1]);
  });

  t('state expires', async ({ store, advance }) => {
    await store.setState('cooldown:x', '1', 60);
    assert.equal(await store.state('cooldown:x'), '1');
    assert.equal(await store.stateExpiry('cooldown:x'), Math.floor(NOW / 1000) + 60);
    advance(61_000);
    assert.equal(await store.state('cooldown:x'), null);
    assert.equal(await store.stateExpiry('cooldown:x'), null);
    await store.setState('cooldown:y', 'v', 0); // at least 1 second
    assert.equal(await store.state('cooldown:y'), 'v');
    await store.clearState('cooldown:y');
    assert.equal(await store.state('cooldown:y'), null);
  });

  t('hit counts in a fixed window from the first hit; unhit takes one back; concurrent hits are all counted', async ({ store, advance }) => {
    assert.equal(await store.hit('rl:a', 60), 1);
    assert.equal(await store.hit('rl:a', 60), 2);
    const expiry = await store.stateExpiry('rl:a');
    advance(30_000);
    assert.equal(await store.hit('rl:a', 60), 3);
    assert.equal(await store.stateExpiry('rl:a'), expiry, 'the window is not extended');
    assert.equal(await store.hits('rl:a'), 3);
    await store.unhit('rl:a');
    assert.equal(await store.hits('rl:a'), 2);
    assert.equal(await store.stateExpiry('rl:a'), expiry);
    advance(31_000);
    assert.equal(await store.hits('rl:a'), 0);
    await store.unhit('rl:a'); // expired: nothing to take back
    assert.equal(await store.hit('rl:a', 60), 1, 'a new window');
    assert.equal(await store.stateExpiry('rl:a'), Math.floor(NOW / 1000) + 61 + 60);
    const counts = await Promise.all(Array.from({ length: 20 }, () => store.hit('rl:b', 60)));
    assert.equal(await store.hits('rl:b'), 20, 'atomic: no hit lost');
    assert.deepEqual([...counts].sort((x, y) => x - y), Array.from({ length: 20 }, (_, i) => i + 1));
    await store.unhit('rl:none');
    assert.equal(await store.hits('rl:none'), 0);
  });

  t('cleanup deletes old chats with their messages, keeps new ones', async ({ store, db }) => {
    const old = await store.createConversation(null, null, null);
    await store.addMessage(old.id, 'user', 'old');
    const neu = await store.createConversation(null, null, null);
    await store.addMessage(neu.id, 'user', 'new');
    await db.run('UPDATE {conversations} SET last_message_at = ? WHERE id = ?', [dbNow(NOW, -40 * 86400), old.id]);
    const [chats] = await store.cleanup(30, 180);
    assert.equal(chats, 1);
    assert.equal(await store.conversation(old.token), null);
    assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {messages}')), 1, 'messages of the old chat are deleted too');
  });

  t('cleanup (v5) settles stale budget holds as spent and keeps the four-part answer', async ({ store, db }) => {
    const month = '2026-12';
    const unix = Math.floor(NOW / 1000);
    await db.insert('ai_budget', { month, spent_micros: 100, reserved_micros: 800, updated_at: dbNow(NOW) });
    await db.insert('ai_holds', { month, slot: 'openai:gpt-x', micros: 500, created_at: unix - 3600 });
    await db.insert('ai_holds', { month, slot: 'openai:gpt-x', micros: 300, created_at: unix });
    const result = await store.cleanup(30, 180);
    assert.equal(result.length, 4);
    assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {ai_holds}')), 1, 'the fresh hold stays');
    assert.equal(phpInt(await db.value('SELECT spent_micros FROM {ai_budget}')), 600);
    assert.equal(phpInt(await db.value('SELECT reserved_micros FROM {ai_budget}')), 300);
    assert.equal(phpInt(await db.value('SELECT estimated_calls FROM {ai_costs} WHERE provider = ? AND model = ?', ['openai', 'gpt-x'])), 1);
  });

  t('settings: a Map in PHP order (length, then name); Settings.load reads it; empty Map before install', async ({ store }) => {
    await store.saveSetting('limits.per_ip_hour', '20');
    await store.saveSetting('limits', '{"per_ip_day":50}');
    await store.saveSetting('a_b', '"x"');
    await store.saveSetting('a.c', '"y"');
    await store.saveSetting('keys.groq.key', 'enc', true);
    const rows = await store.settings();
    assert.ok(rows instanceof Map);
    // PHP's ORDER BY LENGTH(name), name: byte order on SQLite, D1 and Postgres (COLLATE "C");
    // MySQL's utf8mb4_unicode_ci puts "_" before "." (the PHP core reads the same order there).
    // Names of equal length are never a path and its parent, so the layering is the same.
    assert.deepEqual([...rows.keys()], kind === 'mysql'
      ? ['a_b', 'a.c', 'limits', 'keys.groq.key', 'limits.per_ip_hour']
      : ['a.c', 'a_b', 'limits', 'keys.groq.key', 'limits.per_ip_hour']);
    assert.deepEqual(rows.get('keys.groq.key'), { value: 'enc', encrypted: true });
    assert.deepEqual(rows.get('limits'), { value: '{"per_ip_day":50}', encrypted: false });
    assert.equal(await store.setting('a_b'), '"x"');
    await store.deleteSetting('a_b');
    assert.equal(await store.setting('a_b'), null);
    const crypto = await Crypto.create(TEST_SECRET);
    const settings = await Settings.load(store, crypto, {});
    assert.equal(settings.int('limits.per_ip_hour'), 20);
    assert.equal(settings.int('limits.per_ip_day'), 50);
    await settings.save('site.name', 'متجر');
    await settings.saveKey('groq', 'key', 'gsk_test_key_123456');
    const again = await Settings.load(store, crypto, {});
    assert.equal(again.get('site.name'), 'متجر');
    assert.deepEqual(await again.credential('groq', 'key'), { source: 'panel', value: 'gsk_test_key_123456' });
  });

  t('facts: add, list with escaped search, update, delete, counts', async ({ store }) => {
    const a = await store.addFact('Delivery', 'Free over 100% of AED_100', 'en', null, true, 2);
    const b = await store.createFact({ topic: 'Hours', fact: 'Open 9 to 5', lang: 'en', url: 'https://x.ae/h', always: false, active: false });
    assert.deepEqual((await store.activeFacts()).map((f) => phpInt(f.id)), [a]);
    assert.equal(await store.countFacts(), 1);
    assert.equal(await store.countFacts(false), 2);
    let list = await store.facts(0, 10);
    assert.equal(list.total, 2);
    assert.deepEqual(list.items.map((f) => phpInt(f.id)), [b, a]);
    list = await store.facts(0, 10, '100%');
    assert.deepEqual(list.items.map((f) => phpInt(f.id)), [a], '% is literal');
    assert.equal((await store.facts(0, 10, 'AED_1')).total, 1, '_ is literal');
    assert.equal((await store.facts(0, 10, 'AEDx1')).total, 0);
    assert.equal((await store.facts(0, 10, 'delivery')).total, 1, 'case-insensitive');
    assert.equal((await store.facts(1, 0)).items.length, 1, 'limit at least 1, offset applied');
    await store.updateFact(b, { active: true, topic: 'Opening hours' });
    const f = await store.fact(b);
    assert.equal(f?.topic, 'Opening hours');
    assert.equal(phpInt(f?.active), 1);
    assert.equal(f?.fact, 'Open 9 to 5', 'untouched');
    assert.equal(await store.deleteFact(b), true);
    assert.equal(await store.deleteFact(b), false);
    assert.equal(await store.fact(b), null);
  });

  t('conversations: admin list with search, ref and filters; by id and ref; delete', async ({ store, db }) => {
    const a = await store.createConversation(null, '/', 'en');
    await store.addMessage(a.id, 'user', 'Where is 50% off?');
    const ans = await store.addMessage(a.id, 'assistant', 'No info', { no_info: 1 });
    const b = await store.createConversation(null, '/ar/', 'ar');
    await store.addMessage(b.id, 'user', 'مرحبا');
    const rb = await store.addMessage(b.id, 'assistant', 'أهلاً');
    await store.feedback(b.id, rb, -1);
    const ref = await store.conversationRef(a.id);
    assert.match(ref, /^YZ-[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(await store.conversationRef(a.id), ref, 'stable');
    assert.equal(Store.normaliseRef(' ' + ref.toLowerCase().replace('-', ' - ') + ' '), ref);
    assert.equal(Store.normaliseRef(ref.slice(3)), ref);
    // A code that itself starts with YZ (seen in CI as YZ-YZZF)
    assert.equal(Store.normaliseRef('YZZF'), 'YZ-YZZF');
    assert.equal(Store.normaliseRef('yz-yzzf'), 'YZ-YZZF');
    assert.equal(Store.normaliseRef('YZYZZF'), 'YZ-YZZF');
    assert.equal(Store.normaliseRef('YZZ'), null);
    assert.equal(Store.normaliseRef('YZ-IO10'), null);
    assert.equal(phpInt((await store.conversationByRef(ref.replace('-', '')))?.id), a.id);
    assert.equal(await store.conversationByRef('nope'), null);

    let list = await store.conversations(0, 20);
    assert.equal(list.total, 2);
    assert.deepEqual(list.items.map((c) => phpInt(c.id)).sort(), [a.id, b.id].sort());
    list = await store.conversations(0, 20, '50%');
    assert.deepEqual(list.items.map((c) => phpInt(c.id)), [a.id]);
    assert.equal(list.items[0].first_question, 'Where is 50% off?');
    list = await store.conversations(0, 20, ref);
    assert.deepEqual(list.items.map((c) => phpInt(c.id)), [a.id]);
    assert.deepEqual((await store.conversations(0, 20, '', 'unanswered')).items.map((c) => phpInt(c.id)), [a.id]);
    assert.deepEqual((await store.conversations(0, 20, '', 'down')).items.map((c) => phpInt(c.id)), [b.id]);
    const one = await store.conversationById(b.id);
    assert.equal(phpInt(one?.down), 1);
    assert.equal(phpInt(one?.unanswered), 0);

    const since = dbNow(NOW, -3600);
    const un = await store.unanswered(since);
    assert.deepEqual(un.map((r) => phpInt(r.id)).sort(), [ans, rb].sort());
    assert.equal(un.find((r) => phpInt(r.id) === ans)?.question, 'Where is 50% off?');
    const act = await store.activitySince(since);
    assert.deepEqual(Object.keys(act), ['conversations', 'messages', 'unanswered', 'thumbs_up', 'thumbs_down', 'chat_answers', 'chat_fallbacks', 'leads']);
    assert.equal(act.conversations, 2);
    assert.equal(act.messages, 2);
    assert.equal(act.unanswered, 1);
    assert.equal(act.thumbs_down, 1);
    assert.equal(await store.chatFromPageSince(since), false, 'pages are set on messages, not here');
    await store.addMessage(b.id, 'user', 'q', { page: '/ar/' });
    assert.equal(await store.chatFromPageSince(since), true);
    assert.equal(await store.conversationsSince(since), 2);

    await store.setConsent(b.id);
    assert.equal((await store.conversationById(b.id))?.consent_at, dbNow(NOW));
    assert.equal(await store.deleteConversation(b.id), true);
    assert.equal(await store.deleteConversation(b.id), false);
    assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {messages} WHERE conversation_id = ?', [b.id])), 0);
    assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {feedback}')), 0);
  });

  t('privacy search: whole email addresses only, phones in any format', async ({ store }) => {
    const a = await store.createConversation(null, null, null);
    await store.addMessage(a.id, 'user', 'mail me: Mad@Gmail.com please');
    const b = await store.createConversation(null, null, null);
    await store.addMessage(b.id, 'user', 'I am ahmad@gmail.com.');
    const c = await store.createConversation(null, null, null);
    await store.addMessage(c.id, 'user', 'رقمي ٠٥٠ ١٢٣ ٤٥٦٧ شكرا');
    const d = await store.createConversation(null, null, null);
    await store.addMessage(d.id, 'user', 'call +971-50-123-4567 or 0521112222');
    assert.deepEqual(await store.conversationIdsMentioningEmail('mad@gmail.com'), [a.id]);
    assert.deepEqual(await store.conversationIdsMentioningEmail('ahmad@gmail.com'), [b.id]);
    assert.deepEqual(await store.conversationIdsMentioningEmail('  '), []);
    assert.deepEqual(await store.conversationIdsMentioningPhone('+971501234567'), [d.id, c.id], 'newest first');
    assert.deepEqual(await store.conversationIdsMentioningPhone('+971521112222'), [d.id]);
    assert.deepEqual(await store.conversationIdsMentioningPhone('+97150'), []);
    assert.deepEqual(await store.conversationIdsMentioningPhone('+971501234567', 1), [d.id]);
    assert.equal(Store.mentionsEmail('x mad@gmail.com.au', 'mad@gmail.com'), false);
    assert.equal(Store.mentionsEmail('(mad@gmail.com)', 'mad@gmail.com'), true);
    assert.equal(Store.mentionsEmail('a.mad@gmail.com', 'mad@gmail.com'), false);
  }, { normalisePhone: uaePhone });

  t('site index: documents list, existence, crawl activity, meta', async ({ store, db }) => {
    const now = dbNow(NOW);
    const doc = await db.insert('documents', { url: 'https://x.ae/a_b', title: 'About 100%', created_at: now });
    await db.insert('chunks', { document_id: doc, seq: 0, text: 'hello', length: 5 });
    await db.insert('documents', { url: 'https://x.ae/z', title: 'Zed', created_at: now });
    const list = await store.documents(0, 10, '100%');
    assert.equal(list.total, 1);
    assert.equal(phpInt(list.items[0].chunks), 1);
    assert.equal((await store.documents(0, 10)).total, 2);
    assert.equal(await store.documentExists('https://x.ae/z'), true);
    assert.equal(await store.documentExists('https://x.ae/Z'), false);
    assert.equal(await store.lastCrawlActivity(), null);
    await db.insert('crawl_queue', { url: 'https://x.ae/', updated_at: now });
    assert.equal(await store.lastCrawlActivity(), now);
    await store.setMeta('crawl_started', 'x');
    assert.equal(await store.meta('crawl_started'), 'x');
    assert.equal(await store.meta('nope'), null);
  });
}

test('privacy phone search needs the phone normaliser (N5 wires Phone.normalise)', async () => {
  const { store, cleanup } = await fresh('sqlite');
  try {
    await assert.rejects(store.conversationIdsMentioningPhone('+971501234567'), /normalisePhone/);
  } finally {
    await cleanup();
  }
});

test('settings() is an empty Map before install', async () => {
  const opened = await openDatabase('sqlite');
  try {
    const rows = await new Store(opened.db).settings();
    assert.ok(rows instanceof Map);
    assert.equal(rows.size, 0);
  } finally {
    await opened.cleanup();
  }
});

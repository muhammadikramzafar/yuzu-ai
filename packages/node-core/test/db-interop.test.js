// @ts-check
// Same data across the cores (spec/v0.3.md invariant 2, 7.4): a database written by the PHP core
// is read and written by the Node core, and the other way round, with the same install secret.
// Covers schema v5, settings (plain and an encrypted key), leads (encrypted fields and blind
// indexes), conversations, usage rows, budget rows and rate-limit counters.
//
// SQLite: PHP creates a file and Node opens it; Node creates a file and PHP opens it.
// MySQL: both cores against one database and prefix, writing and reading in turn.
// The PHP half is test/php/db-tool.php.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crossCoreSkip, openDatabase, php, phpSpec, SQLITE_DRIVER } from './store-support.js';
import { TEST_SECRET } from './support.js';
import { sqlite } from '../src/runtime/node/sqlite.js';
import { Schema } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { Budget } from '../src/ai/budget.js';
import { BudgetMailer } from '../src/ai/budget-mailer.js';
import { ChainEntry } from '../src/ai/chain-entry.js';
import { CallContext } from '../src/ai/call-context.js';
import { Price } from '../src/ai/price.js';
import { Result } from '../src/providers/result.js';
import { dbNow } from '../src/store/database.js';
import { phpInt } from '../src/support/php.js';

/** @typedef {import('../src/store/database.js').Database} Database */

const PAID = { site: { name: 'Interop' }, ai: { mode: 'paid_only', paid_confirmed: true, budget: { monthly_usd: 1, notify_email: 'owner@example.ae' } } };
const month = () => new Date().toISOString().slice(0, 7);

/**
 * What the Node core writes (the mirror of db-tool.php `write`).
 * @param {Database} db
 */
async function nodeWrite(db) {
  const crypto = await Crypto.create(TEST_SECRET);
  const store = new Store(db);
  const settings = await Settings.load(store, crypto, PAID);
  await settings.save('site.name', 'متجر Node');
  await settings.save('limits.per_ip_hour', 44);
  await settings.saveKey('openai', 'key', 'sk-node-written-key-0002');
  const conv = await store.createConversation('hash-node', '/en/', 'en');
  await store.addMessage(conv.id, 'user', 'Do you open on Friday?', { page: '/en/', ip_hash: 'hash-node' });
  const reply = await store.addMessage(conv.id, 'assistant', 'Yes, 2 pm to 10 pm.', { provider: 'openai', model: 'gpt-x' });
  await store.feedback(conv.id, reply, -1);
  const ref = await store.conversationRef(conv.id);
  // A lead as Leads\LeadStore::create() writes it (N5 ports LeadStore; the row format is PHP's)
  const now = dbNow(Date.now());
  /** @param {string} field @param {string} plain */
  const enc = (field, plain) => crypto.encrypt(plain, 'lead:' + field);
  const lead = await db.insert('leads', {
    conversation_id: conv.id,
    name_enc: await enc('name', 'Omar Node'),
    phone_enc: await enc('phone', '+971509876543'),
    email_enc: await enc('email', 'Node@Example.ae'),
    message_enc: await enc('message', 'صباح الخير'),
    fields_json_enc: await enc('fields', JSON.stringify({ size: 'XL' })),
    phone_hash: await crypto.blindIndex('phone', '+971509876543'),
    email_hash: await crypto.blindIndex('email', 'node@example.ae'),
    status: 'new',
    note: null,
    page: '/en/',
    lang: 'en',
    consent_at: now,
    consent_version: 'v1',
    notified: 0,
    ip_hash: 'hash-node',
    created_at: now,
    updated_at: now,
  });
  const budget = new Budget(db, settings, new BudgetMailer(settings, async () => true));
  const entry = new ChainEntry({ slot: () => 'node:m', provider: () => 'node', model: () => 'm', generate: async () => new Result() }, 'paid', new Price(1, 2, 'owner'));
  const hold = await budget.reserve(entry, 100, 200);
  assert.ok(hold);
  const r = new Result();
  r.ok = true;
  r.status = 'ok';
  r.httpStatus = 200;
  r.provider = 'node';
  r.model = 'm';
  r.inputTokens = 100;
  r.outputTokens = 100;
  r.totalTokens = 200;
  r.latencyMs = 380;
  r.billing = 'paid';
  r.costMicros = 300;
  await budget.settle(hold, r, 300);
  await budget.reserve(entry, 10, 10); // left open (33 micros)
  await store.logUsage(r, 'chat', false, new CallContext(conv.id, 'AE', 'chat'));
  for (let i = 0; i < 3; i++) {
    await store.hit('rl:node', 3600);
  }
  await store.addFact('Hours', 'Open daily', 'en');
  return { conversation: conv.id, token: conv.token, ref, lead, reply };
}

/**
 * The Node core reads what the PHP core wrote (db-tool.php `write`).
 * @param {Database} db
 * @param {any} ids
 */
async function nodeReadsPhp(db, ids) {
  const crypto = await Crypto.create(TEST_SECRET);
  const store = new Store(db);
  const settings = await Settings.load(store, crypto, {});
  assert.equal(settings.get('site.name'), 'متجر PHP');
  assert.equal(settings.int('limits.per_ip_hour'), 33);
  assert.deepEqual(await settings.credential('groq', 'key'), { source: 'panel', value: 'gsk_php_written_key_0001' });

  const conv = await store.conversation(ids.token);
  assert.equal(phpInt(conv?.id), ids.conversation);
  assert.equal(phpInt(conv?.message_count), 1);
  assert.equal(phpInt((await store.conversationByRef(ids.ref))?.id), ids.conversation);
  assert.deepEqual(await store.history(ids.conversation, 10), [
    { role: 'user', content: 'كم سعر التوصيل؟' },
    { role: 'assistant', content: 'Free over 100 AED.' },
  ]);
  const msgs = await store.conversationMessages(ids.conversation);
  assert.equal(phpInt(msgs[1].feedback), 1);

  const row = await db.one('SELECT * FROM {leads} WHERE id = ?', [ids.lead]);
  assert.ok(row);
  /** @param {string} field @param {unknown} stored */
  const dec = (field, stored) => crypto.decrypt(String(stored), 'lead:' + field);
  assert.equal(await dec('name', row.name_enc), 'سارة PHP');
  assert.equal(await dec('phone', row.phone_enc), '+971501234567');
  assert.equal(await dec('email', row.email_enc), 'Sara@Example.ae');
  assert.equal(await dec('message', row.message_enc), 'Call me after 5');
  assert.deepEqual(JSON.parse(String(await dec('fields', row.fields_json_enc))), { city: 'دبي' });
  assert.equal(await dec('name', row.phone_enc), null, 'AAD binds each field');
  assert.equal(row.phone_hash, await crypto.blindIndex('phone', '+971501234567'));
  assert.equal(row.email_hash, await crypto.blindIndex('email', 'sara@example.ae'));
  assert.equal(row.consent_version, 'v1');

  const usage = await store.usageByProvider(dbNow(Date.now(), -3600));
  assert.deepEqual(usage.find((u) => u.provider === 'php'), {
    provider: 'php', model: 'mock', calls: 1, ok: 1, tokens: 150, avg_latency_ms: 420, fallbacks: 0, cost_micros: 200, billing: 'paid', estimated: 0,
  });
  assert.deepEqual((await store.monthCosts(month())).find((c) => c.provider === 'php'), {
    month: month(), provider: 'php', model: 'mock', calls: 1, input_tokens: 100, output_tokens: 50, cost_micros: 200, estimated_calls: 0,
  });
  assert.equal(await store.hits('rl:interop'), 2);
  assert.equal(await store.hit('rl:interop', 3600), 3, 'Node continues the PHP counter in its window');
}

/**
 * What PHP read back from the Node core's rows (db-tool.php `read`).
 * @param {any} got
 * @param {any} ids
 * @param {{ spent: number, reserved: number }} budget
 */
function checkPhpRead(got, ids, budget) {
  assert.equal(got.site_name, 'متجر Node');
  assert.equal(got.per_ip_hour, 44);
  assert.deepEqual(got.key, { source: 'panel', value: 'sk-node-written-key-0002' });
  assert.ok(got.settings_order.indexOf('site.name') < got.settings_order.indexOf('keys.openai.key'));
  assert.deepEqual({ ...got.lead, created_at: undefined, updated_at: undefined, consent_at: undefined }, {
    id: ids.lead,
    created_at: undefined,
    updated_at: undefined,
    name: 'Omar Node',
    phone: '+971509876543',
    email: 'Node@Example.ae',
    message: 'صباح الخير',
    fields: { size: 'XL' },
    status: 'new',
    note: null,
    page: '/en/',
    lang: 'en',
    conversation_id: ids.conversation,
    ref: ids.ref,
    notified: false,
    consent_at: undefined,
    consent_version: 'v1',
  });
  assert.match(got.lead.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.deepEqual(got.lead_by_phone, [ids.lead]);
  assert.deepEqual(got.lead_by_email, [ids.lead], 'the email blind index is case-insensitive in both cores');
  assert.deepEqual(got.conversation, { id: ids.conversation, message_count: 1, lang: 'en' });
  assert.equal(got.by_ref, ids.conversation);
  assert.deepEqual(got.history, [{ role: 'user', content: 'Do you open on Friday?' }, { role: 'assistant', content: 'Yes, 2 pm to 10 pm.' }]);
  assert.deepEqual(got.messages, [['user', 'Do you open on Friday?', null], ['assistant', 'Yes, 2 pm to 10 pm.', -1]]);
  assert.deepEqual(got.usage.find((/** @type {any} */ u) => u.provider === 'node'), {
    provider: 'node', model: 'm', calls: 1, ok: 1, tokens: 200, avg_latency_ms: 380, fallbacks: 0, cost_micros: 300, billing: 'paid', estimated: 0,
  });
  assert.deepEqual(got.month_costs.find((/** @type {any} */ c) => c.provider === 'node'), {
    month: month(), provider: 'node', model: 'm', calls: 1, input_tokens: 100, output_tokens: 100, cost_micros: 300, estimated_calls: 0,
  });
  assert.equal(got.status.spent_micros, budget.spent);
  assert.equal(got.status.reserved_micros, budget.reserved);
  assert.equal(got.status.month, month());
  assert.equal(got.hits, 3);
  assert.equal(got.facts, 1);
}

test('db interop [sqlite]: a file made by the PHP core works in Node, and a file made by Node works in PHP', { skip: crossCoreSkip('sqlite') }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-interop-'));
  try {
    // PHP creates the file, migrates and writes; Node opens it and reads
    const phpFile = join(dir, 'php-made.sqlite');
    assert.deepEqual(await php('migrate', { driver: 'sqlite', file: phpFile }), { version: 5 });
    const phpIds = await php('write', { driver: 'sqlite', file: phpFile });
    const a = await sqlite(phpFile, { driver: SQLITE_DRIVER });
    try {
      assert.equal(await new Schema(a).version(), 5);
      assert.equal(await new Schema(a).migrate(), 5, 'nothing to migrate');
      await nodeReadsPhp(a, phpIds);
      const nodeIds = await nodeWrite(a); // Node writes into PHP's file too
      checkPhpRead(await php('read', { driver: 'sqlite', file: phpFile, ids: nodeIds }), nodeIds, { spent: 200 + 300, reserved: 33 + 33 });
    } finally {
      await a.close();
    }

    // Node creates the file; PHP reads it
    const nodeFile = join(dir, 'node-made.sqlite');
    const b = await sqlite(nodeFile, { driver: SQLITE_DRIVER });
    try {
      await new Schema(b).migrate();
      const ids = await nodeWrite(b);
      await b.close();
      assert.deepEqual(await php('migrate', { driver: 'sqlite', file: nodeFile }), { version: 5 });
      checkPhpRead(await php('read', { driver: 'sqlite', file: nodeFile, ids }), ids, { spent: 300, reserved: 33 });
    } finally {
      await b.close().catch(() => {});
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('db interop [mysql]: both cores against one database and prefix', { skip: crossCoreSkip('mysql') }, async () => {
  const o = await openDatabase('mysql');
  try {
    const spec = phpSpec('mysql', o);
    assert.deepEqual(await php('migrate', spec), { version: 5 });
    const phpIds = await php('write', spec);
    assert.equal(await new Schema(o.db).migrate(), 5);
    await nodeReadsPhp(o.db, phpIds);
    const nodeIds = await nodeWrite(o.db);
    checkPhpRead(await php('read', { ...spec, ids: nodeIds }), nodeIds, { spent: 200 + 300, reserved: 33 + 33 });
  } finally {
    await o.cleanup();
  }
});

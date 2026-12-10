// @ts-check
// Ports of LeadTest.php's tests that need no Yuzu or Api (phone), plus LeadStore tests on every
// store: encryption at rest per field, blind indexes, searches, status, update/delete, export.
// The API-level LeadTest ports are in lead-api.test.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_KINDS, disposeMiniflare, openDatabase, skipReason } from './store-support.js';
import { TEST_SECRET } from './support.js';
import { Schema } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import { dbNow } from '../src/store/database.js';
import { Crypto } from '../src/support/crypto.js';
import { Phone } from '../src/leads/phone.js';
import { LeadStore } from '../src/leads/lead-store.js';

after(disposeMiniflare);

// ------------------------------------------------------------------ phone numbers

test('phone: UAE and international formats become E.164', () => {
  /** @type {Record<string, string>} */
  const cases = {
    '050 123 4567': '+971501234567',
    '0501234567': '+971501234567',
    '50 123 4567': '+971501234567',
    '+971 50 123 4567': '+971501234567',
    '+971-50-123-4567': '+971501234567',
    '(050) 123-4567': '+971501234567',
    '00971501234567': '+971501234567',
    '971501234567': '+971501234567',
    '٠٥٠١٢٣٤٥٦٧': '+971501234567',
    '058 999 0000': '+971589990000',
    '04 123 4567': '+97141234567',
    '+971 4 123 4567': '+97141234567',
    '97141234567': '+97141234567',
    '+44 7700 900123': '+447700900123',
    '0044 7700 900123': '+447700900123',
    '+1 (415) 555-0100': '+14155550100',
    '+91 98765 43210': '+919876543210',
  };
  for (const [input, out] of Object.entries(cases)) {
    assert.equal(Phone.normalise(input), out, input);
  }
});

test('phone: invalid numbers are refused', () => {
  const bad = [
    '', 'call me', '+971 59 123 4567', '059 123 4567', '+971 50 123 456', '+971 50 123 45678', '050 123 456',
    '+12345', '1234567', '+1234567890123456', '0123', '01 123 4567', '+971 1 123 4567', '+0 501234567',
    '050 123 4567 ext 2', '++971501234567', '+971 50 123 4567; DROP', '5'.repeat(50),
  ];
  for (const input of bad) {
    assert.equal(Phone.normalise(input), null, input);
  }
});

test('phone: the 40-byte limit counts UTF-8 bytes, as PHP strlen', () => {
  // 10 Arabic digits are 20 bytes; 20 of them (40 bytes) pass the length check, 21 don't
  assert.equal(Phone.normalise('٠'.repeat(19) + '١'), null, 'too many digits, but checked by the pattern');
  assert.equal(Phone.normalise(' '.repeat(30) + '0501234567'), '+971501234567', 'leading spaces are trimmed first');
  assert.equal(Phone.normalise('-'.repeat(30) + '0501234567'), '+971501234567', '40 bytes');
  assert.equal(Phone.normalise('-'.repeat(31) + '0501234567'), null, '41 bytes');
  assert.equal(Phone.normalise('＋971 50 123 4567'), '+971501234567', 'fullwidth plus');
  assert.equal(Phone.normalise('۰۵۰ ۱۲۳ ۴۵۶۷'), '+971501234567', 'Persian digits');
  assert.equal(Phone.normalise('050 123‑' + '4567'), '+971501234567', 'NBSP and non-breaking hyphen');
});

// ------------------------------------------------------------------ LeadStore on every store

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const LEAD_KEYS = ['id', 'created_at', 'updated_at', 'name', 'phone', 'email', 'message', 'fields', 'status', 'note', 'page', 'lang',
  'conversation_id', 'ref', 'notified', 'consent_at', 'consent_version'];

/**
 * @param {Partial<import('../src/leads/lead-store.js').NewLead>} [over]
 * @returns {import('../src/leads/lead-store.js').NewLead}
 */
function newLead(over = {}) {
  return {
    conversation_id: null,
    name: 'Sara',
    phone: '+971501234567',
    email: 'Sara@Example.com',
    message: 'Call after 5 please',
    fields: { interest: 'buy', area: 'JVC' },
    page: '/listings/123',
    lang: 'en',
    ip_hash: 'iphash',
    consent_at: dbNow(NOW),
    ...over,
  };
}

/** @param {import('./store-support.js').StoreKind} kind */
async function fresh(kind) {
  const opened = await openDatabase(kind);
  await new Schema(opened.db).migrate();
  let clock = NOW;
  const now = () => clock;
  const crypto = await Crypto.create(TEST_SECRET);
  const store = new Store(opened.db, { now, normalisePhone: Phone.normalise });
  const leads = new LeadStore(opened.db, crypto, { now });
  return { ...opened, store, leads, crypto, /** @param {number} ms */ advance: (ms) => { clock += ms; } };
}

for (const kind of ALL_KINDS) {
  const skip = skipReason(kind) ?? false;
  /** @param {string} name @param {(env: Awaited<ReturnType<typeof fresh>>) => Promise<void>} fn */
  const t = (name, fn) => test(`${name} [${kind}]`, { skip }, async () => {
    const env = await fresh(kind);
    try {
      await fn(env);
    } finally {
      await env.cleanup();
    }
  });

  t('lead store: encrypted at rest, each value bound to its field, with blind indexes', async ({ db, leads, crypto, store }) => {
    const conv = await store.createConversation('h', '/', 'en');
    const id = await leads.create(newLead({ conversation_id: conv.id, name: 'سارة المنصوري' }));
    assert.equal(typeof id, 'number');
    const raw = /** @type {Record<string, any>} */ (await db.one('SELECT * FROM {leads} WHERE id = ?', [id]));
    const dump = JSON.stringify(raw);
    for (const plain of ['501234567', 'Sara@Example', 'Call after 5', '"buy"', '"JVC"', 'المنصوري', 'interest']) {
      assert.ok(!dump.includes(plain), 'no plaintext ' + plain);
    }
    for (const col of ['name_enc', 'phone_enc', 'email_enc', 'message_enc', 'fields_json_enc']) {
      assert.ok(String(raw[col]).startsWith('v1:'), col);
    }
    // AAD binding: a value only decrypts as its own field
    assert.equal(await crypto.decrypt(raw.phone_enc, 'lead:name'), null);
    assert.equal(await crypto.decrypt(raw.phone_enc, 'lead:phone'), '+971501234567');
    assert.equal(await crypto.decrypt(raw.fields_json_enc, 'lead:fields'), '{"interest":"buy","area":"JVC"}');
    await db.run('UPDATE {leads} SET name_enc = ?, email_enc = ? WHERE id = ?', [raw.phone_enc, raw.message_enc, id]);
    const moved = await leads.get(id);
    assert.equal(moved?.name, null, 'a value moved to another field does not decrypt');
    assert.equal(moved?.email, null);
    assert.equal(moved?.phone, '+971501234567');

    // Blind indexes: phone as E.164, email trimmed and lower-cased
    assert.equal(raw.phone_hash, await crypto.blindIndex('phone', '+971501234567'));
    assert.equal(raw.phone_hash, await leads.phoneHash('+971501234567'));
    assert.equal(raw.email_hash, await crypto.blindIndex('email', 'sara@example.com'));
    assert.equal(raw.email_hash, await leads.emailHash('  SARA@example.COM '));
    assert.match(String(raw.phone_hash), /^[a-f0-9]{64}$/);

    // The row as PHP's LeadStore::create() writes it
    assert.equal(raw.status, 'new');
    assert.equal(raw.note, null);
    assert.equal(raw.consent_version, 'v1');
    assert.equal(raw.consent_at, dbNow(NOW));
    assert.equal(Number(raw.notified), 0);
    assert.equal(raw.created_at, dbNow(NOW));
    assert.equal(raw.updated_at, dbNow(NOW));
    assert.equal(raw.ip_hash, 'iphash');
    assert.equal(raw.page, '/listings/123');
    assert.equal(Number(raw.conversation_id), conv.id);
  });

  t('lead store: optional values stay NULL; decrypted leads have PHP keys, order and types', async ({ db, leads, store }) => {
    const conv = await store.createConversation('h', '/', 'ar');
    const ref = await store.conversationRef(conv.id);
    const id = await leads.create(newLead({ conversation_id: conv.id, email: null, message: '', fields: [], page: null, consent_at: null, ip_hash: null, lang: 'ar' }));
    const raw = /** @type {Record<string, any>} */ (await db.one('SELECT * FROM {leads} WHERE id = ?', [id]));
    for (const col of ['email_enc', 'message_enc', 'fields_json_enc', 'email_hash', 'consent_at', 'consent_version', 'page', 'ip_hash']) {
      assert.equal(raw[col], null, col);
    }
    const lead = /** @type {Record<string, unknown>} */ (await leads.get(id));
    assert.deepEqual(Object.keys(lead), LEAD_KEYS);
    assert.deepEqual(lead, {
      id, created_at: dbNow(NOW), updated_at: dbNow(NOW), name: 'Sara', phone: '+971501234567', email: null, message: null,
      fields: [], status: 'new', note: null, page: null, lang: 'ar', conversation_id: conv.id, ref, notified: false,
      consent_at: null, consent_version: null,
    });
    assert.equal(await leads.get(id + 1000), null);
    // Unicode stays unescaped in the encrypted fields JSON, as PHP writes it
    const id2 = await leads.create(newLead({ fields: { area: 'نخلة جميرا', url: 'a/b' } }));
    const raw2 = /** @type {Record<string, any>} */ (await db.one('SELECT fields_json_enc FROM {leads} WHERE id = ?', [id2]));
    const crypto = await Crypto.create(TEST_SECRET);
    assert.equal(await crypto.decrypt(raw2.fields_json_enc, 'lead:fields'), '{"area":"نخلة جميرا","url":"a/b"}');
    assert.deepEqual((await leads.get(id2))?.fields, { area: 'نخلة جميرا', url: 'a/b' });
  });

  t('lead store: list and search by ref, phone in any format, email in any case, name, status', async ({ leads, store, advance }) => {
    const conv = await store.createConversation('h', '/', 'en');
    const ref = /** @type {string} */ (await store.conversationRef(conv.id));
    const sara = await leads.create(newLead({ conversation_id: conv.id }));
    advance(1000);
    const omar = await leads.create(newLead({ name: 'Omar Al Hashimi', phone: '+97142345678', email: 'omar@example.ae' }));
    advance(1000);
    const layla = await leads.create(newLead({ name: 'ليلى سارة', phone: '+447700900123', email: null }));

    let r = await leads.list(0, 50);
    assert.equal(r.total, 3);
    assert.deepEqual(r.items.map((l) => l.id), [layla, omar, sara], 'newest first');
    r = await leads.list(1, 1);
    assert.deepEqual(r.items.map((l) => l.id), [omar]);
    assert.equal(r.total, 3);
    r = await leads.list(-5, 0);
    assert.deepEqual(r.items.map((l) => l.id), [layla], 'offset ≥ 0 and limit ≥ 1, as PHP');

    // ref, with or without the dash, any case
    for (const q of [ref, ref.toLowerCase(), ref.replace('-', ''), ' ' + ref + ' ']) {
      assert.deepEqual((await leads.list(0, 50, q)).items.map((l) => l.id), [sara], q);
    }
    // phone however typed
    for (const q of ['050 123 4567', '+971-50-123-4567', '٠٥٠١٢٣٤٥٦٧', '00971501234567']) {
      r = await leads.list(0, 50, q);
      assert.deepEqual(r.items.map((l) => l.id), [sara], q);
      assert.equal(r.total, 1);
    }
    assert.deepEqual((await leads.list(0, 50, '04 234 5678')).items.map((l) => l.id), [omar]);
    // email in any case
    assert.deepEqual((await leads.list(0, 50, 'OMAR@Example.AE')).items.map((l) => l.id), [omar]);
    assert.deepEqual((await leads.list(0, 50, 'nobody@example.ae')).items, []);
    // name: part of the decrypted name, case-insensitive, Arabic too
    assert.deepEqual((await leads.list(0, 50, 'sara')).items.map((l) => l.id), [sara]);
    assert.deepEqual((await leads.list(0, 50, 'HASHIMI')).items.map((l) => l.id), [omar]);
    r = await leads.list(0, 50, 'سارة');
    assert.deepEqual(r.items.map((l) => l.id), [layla]);
    assert.equal(r.total, 1);
    r = await leads.list(0, 50, 'a');
    assert.equal(r.total, 2, 'Sara and Omar (Latin a)');
    r = await leads.list(1, 1, 'a');
    assert.deepEqual(r.items.map((l) => l.id), [sara], 'name search pages after filtering');
    assert.equal(r.total, 2);

    // status filter (unknown status = all)
    await leads.update(omar, { status: 'contacted' });
    assert.deepEqual((await leads.list(0, 50, '', 'contacted')).items.map((l) => l.id), [omar]);
    assert.deepEqual((await leads.list(0, 50, '', 'new')).items.map((l) => l.id), [layla, sara]);
    assert.equal((await leads.list(0, 50, '', 'bogus')).total, 3);
    assert.equal((await leads.list(0, 50, 'sara', 'contacted')).total, 0, 'name search inside the status filter');
    assert.equal((await leads.list(0, 50, '+971 4 234 5678', 'new')).total, 0);

    // finders
    assert.deepEqual((await leads.findByPhone(/** @type {string} */ (Phone.normalise('+971 50 123 4567')))).map((l) => l.id), [sara]);
    assert.deepEqual((await leads.findByEmail('SARA@example.COM')).map((l) => l.id), [sara]);
    assert.deepEqual((await leads.findByConversation(conv.id)).map((l) => l.id), [sara]);
    assert.equal((await leads.findByConversation(conv.id))[0].ref, ref);
  });

  t('lead store: update, notified, delete and per-conversation helpers', async ({ leads, store, advance }) => {
    const conv = await store.createConversation('h', '/', 'en');
    const a = await leads.create(newLead({ conversation_id: conv.id }));
    const b = await leads.create(newLead({ conversation_id: conv.id, name: 'Second' }));
    const other = await leads.create(newLead());
    assert.deepEqual(await leads.idsForConversation(conv.id), [a, b]);
    assert.equal(await leads.countForConversation(conv.id), 2);
    assert.equal(await leads.countForConversation(conv.id + 99), 0);

    advance(60_000);
    await leads.update(a, { status: 'closed', note: 'Called back' });
    let lead = await leads.get(a);
    assert.equal(lead?.status, 'closed');
    assert.equal(lead?.note, 'Called back');
    assert.equal(lead?.updated_at, dbNow(NOW + 60_000));
    assert.equal(lead?.created_at, dbNow(NOW));
    await leads.update(a, { status: 'archived' });
    assert.equal((await leads.get(a))?.status, 'closed', 'unknown status ignored');
    advance(60_000);
    await leads.update(a, {});
    assert.equal((await leads.get(a))?.updated_at, dbNow(NOW + 60_000), 'nothing to change: not touched');
    await leads.update(a, { note: null });
    lead = await leads.get(a);
    assert.equal(lead?.note, null);
    assert.equal(lead?.status, 'closed');
    assert.equal(lead?.updated_at, dbNow(NOW + 120_000));

    assert.equal((await leads.get(b))?.notified, false);
    await leads.setNotified(b);
    assert.equal((await leads.get(b))?.notified, true);

    assert.equal(await leads.delete(other), true);
    assert.equal(await leads.delete(other), false);
    assert.equal(await leads.get(other), null);
    assert.equal(await leads.deleteForConversation(conv.id), 2);
    assert.equal(await leads.countForConversation(conv.id), 0);
    assert.equal((await leads.list(0, 10)).total, 0);
  });

  t('lead store: export is newest first, filtered by status, capped', async ({ leads, advance }) => {
    const ids = [];
    for (let i = 0; i < 5; i++) {
      ids.push(await leads.create(newLead({ name: 'Lead ' + i, fields: { n: String(i) } })));
      advance(1000);
    }
    await leads.update(ids[1], { status: 'contacted' });
    await leads.update(ids[3], { status: 'contacted' });
    const all = await leads.export();
    assert.deepEqual(all.map((l) => l.id), [...ids].reverse());
    assert.deepEqual(all.map((l) => l.name), ['Lead 4', 'Lead 3', 'Lead 2', 'Lead 1', 'Lead 0']);
    assert.deepEqual(all[0].fields, { n: '4' });
    assert.deepEqual(Object.keys(all[0]), LEAD_KEYS);
    assert.deepEqual((await leads.export('contacted')).map((l) => l.id), [ids[3], ids[1]]);
    assert.deepEqual((await leads.export('all', 2)).map((l) => l.id), [ids[4], ids[3]]);
    assert.deepEqual((await leads.export('nonsense', 0)).map((l) => l.id), [ids[4]], 'max at least 1; unknown status = all');
  });
}

test('lead store: name search looks at the newest 5000 leads only [sqlite]', async () => {
  const env = await fresh('sqlite');
  try {
    const { db, leads, crypto } = env;
    // Rows written directly (same ciphertext reused: it is bound to the field, not the row)
    const name = await crypto.encrypt('Filler Person', 'lead:name');
    const phone = await crypto.encrypt('+971501234567', 'lead:phone');
    const hash = await leads.phoneHash('+971501234567');
    const now = dbNow(NOW);
    /** @param {string} nameEnc */
    const row = (nameEnc) => ({ conversation_id: null, name_enc: nameEnc, phone_enc: phone, phone_hash: hash, status: 'new', lang: 'en', notified: 0, created_at: now, updated_at: now });
    await db.transaction(async (tx) => {
      await tx.insert('leads', row(await crypto.encrypt('Zed Oldest', 'lead:name')));
      for (let i = 0; i < LeadStore.NAME_SEARCH_LIMIT; i++) {
        await tx.insert('leads', row(name));
      }
    });
    assert.equal((await leads.list(0, 10, 'zed')).total, 0, 'the oldest lead is beyond the newest 5000');
    const id = await leads.create(newLead({ name: 'Zed Newest' }));
    const r = await leads.list(0, 10, 'ZED');
    assert.deepEqual(r.items.map((l) => l.id), [id]);
    assert.equal(r.total, 1);
    assert.equal((await leads.list(0, 10)).total, LeadStore.NAME_SEARCH_LIMIT + 2);
  } finally {
    await env.cleanup();
  }
});

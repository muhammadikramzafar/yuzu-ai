// @ts-check
/**
 * Leads across cores (spec/v0.3.md 8.3 item 3, leads part; 19 row 12), with the same secret:
 * (a) PHP installs a SQLite file and creates leads with its own LeadStore; Node's LeadStore reads
 *     them (get, list with each kind of search, export, findByPhone/findByEmail) and gets exactly
 *     what PHP reads;
 * (b) Node creates leads in that file and in a file Node installed; PHP reads and exports them
 *     with identical values;
 * (c) the same on MySQL/MariaDB with YUZU_TEST_MYSQL (one database, a prefix per test).
 * Plus the notification bytes: the same lead gives the same email and webhook body in both cores,
 * and checkUrl() gives the same answers.
 *
 * Skips without PHP (YUZU_PHP); see test/interop/support.js.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { NO_PHP, mysqlConfig, phpAvailable, runPhp } from './support.js';
import { REPO_DIR, fakeTransport, memorySettingsStore } from '../support.js';
import { dropTables } from '../store-support.js';
import { sqlite } from '../../src/runtime/node/sqlite.js';
import { mysql } from '../../src/runtime/node/mysql.js';
import { Schema } from '../../src/store/schema.js';
import { Store } from '../../src/store/store.js';
import { Settings } from '../../src/config/settings.js';
import { Crypto } from '../../src/support/crypto.js';
import { LeadStore } from '../../src/leads/lead-store.js';
import { LeadForm } from '../../src/leads/lead-form.js';
import { Notifier } from '../../src/leads/notifier.js';

/** @typedef {import('../../src/store/database.js').Database} Database */

const SECRET = 'c0f0e2a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d';
const skipPhp = phpAvailable() ? false : NO_PHP;
const mysqlCfg = mysqlConfig();
const skipMysql = skipPhp || (mysqlCfg === null ? 'set YUZU_TEST_MYSQL=mysql://… to run the MySQL interop test' : (phpAvailable(['pdo_mysql', 'openssl', 'mbstring']) ? false : 'PHP without pdo_mysql'));

/**
 * @typedef {object} LeadInput
 * @property {boolean} conversation
 * @property {string} name
 * @property {string} phone
 * @property {string|null} email
 * @property {string|null} message
 * @property {Record<string, string>} fields
 * @property {string|null} page
 * @property {string} lang
 * @property {string|null} ip_hash
 * @property {string|null} consent_at
 * @property {string} [status]
 * @property {string|null} [note]
 */

/**
 * The leads each core writes (names prefixed per core).
 * @param {string} who
 * @returns {LeadInput[]}
 */
function leadsOf(who) {
  return [
    { conversation: true, name: who + ' Sara Al Mansoori', phone: '+971501234567', email: 'Sara@Example.com', message: 'Call after 5 please', fields: { interest: 'buy', area: 'JVC' }, page: '/listings/123', lang: 'en', ip_hash: 'h1', consent_at: '2026-12-09 12:00:00' },
    { conversation: false, name: 'سارة المنصوري ' + who, phone: '+97142345678', email: null, message: 'مرحبا 😀 أريد فيلا\nشكراً', fields: { area: 'نخلة جميرا', budget: '٢٬٠٠٠٬٠٠٠ / AED' }, page: null, lang: 'ar', ip_hash: null, consent_at: null },
    { conversation: true, name: who + ' Omar "O\'Brien" <b>', phone: '+447700900123', email: 'omar@example.ae', message: null, fields: {}, page: '/en/', lang: 'en', ip_hash: 'h3', consent_at: '2026-12-09 12:00:00', status: 'contacted', note: 'Called\nback' },
  ];
}

/**
 * Node's twin of leads.php "create".
 * @param {Database} db
 * @param {LeadInput[]} list
 */
async function nodeCreate(db, list) {
  const crypto = await Crypto.create(SECRET);
  const store = new Store(db);
  const leads = new LeadStore(db, crypto);
  /** @type {number[]} */
  const ids = [];
  /** @type {(string|null)[]} */
  const refs = [];
  for (const lead of list) {
    let conversation = null;
    if (lead.conversation) {
      conversation = (await store.createConversation('interop', '/', lead.lang)).id;
      refs.push(await store.conversationRef(conversation));
    } else {
      refs.push(null);
    }
    const id = await leads.create({ ...lead, conversation_id: conversation });
    /** @type {{ status?: string, note?: string|null }} */
    const changes = {};
    if (lead.status !== undefined) {
      changes.status = lead.status;
    }
    if (lead.note !== undefined) {
      changes.note = lead.note;
    }
    await leads.update(id, changes);
    ids.push(id);
  }
  return { ids, refs };
}

/**
 * @typedef {{ ids: number[], queries: string[], statuses: string[], phones: string[], emails: string[] }} ReadSpec
 */

/**
 * Node's twin of leads.php "read".
 * @param {Database} db
 * @param {ReadSpec} spec
 */
async function nodeRead(db, spec) {
  const leads = new LeadStore(db, await Crypto.create(SECRET));
  const out = {
    get: /** @type {unknown[]} */ ([]),
    list: /** @type {unknown[]} */ ([]),
    status: /** @type {unknown[]} */ ([]),
    export: await leads.export(),
    export_contacted: await leads.export('contacted'),
    export_max: await leads.export('all', 2),
    phone: /** @type {unknown[]} */ ([]),
    email: /** @type {unknown[]} */ ([]),
  };
  for (const id of spec.ids) {
    out.get.push(await leads.get(id));
  }
  for (const q of spec.queries) {
    out.list.push(await leads.list(0, 50, q));
  }
  for (const s of spec.statuses) {
    out.status.push(await leads.list(0, 50, '', s));
  }
  for (const p of spec.phones) {
    out.phone.push(await leads.findByPhone(p));
  }
  for (const e of spec.emails) {
    out.email.push(await leads.findByEmail(e));
  }
  return JSON.parse(JSON.stringify(out));
}

/**
 * The read spec for a set of created leads (every kind of search).
 * @param {number[]} ids
 * @param {(string|null)[]} refs
 * @returns {ReadSpec}
 */
function readSpec(ids, refs) {
  const ref = /** @type {string} */ (refs.find((r) => r !== null));
  return {
    ids: [...ids, 999999],
    queries: ['', ref, ref.toLowerCase().replace('-', ''), '050 123 4567', '٠٥٠١٢٣٤٥٦٧', '+44 7700 900123', 'SARA@EXAMPLE.COM', ' omar@example.ae ',
      'سارة', 'omar', 'O\'BRIEN', 'nobody', 'nobody@example.ae'],
    statuses: ['new', 'contacted', 'closed', 'bogus'],
    phones: ['+971501234567', '+97142345678', '+15550000000'],
    emails: ['sara@example.com', 'OMAR@example.ae', 'x@example.ae'],
  };
}

/**
 * Checks a read against the leads that were written (values, not only equality between cores).
 * @param {any} read
 * @param {LeadInput[]} list
 * @param {number[]} ids
 * @param {(string|null)[]} refs
 */
function checkValues(read, list, ids, refs) {
  list.forEach((lead, i) => {
    const got = read.get[i];
    assert.ok(got, 'lead ' + ids[i] + ' read');
    assert.deepEqual(Object.keys(got), ['id', 'created_at', 'updated_at', 'name', 'phone', 'email', 'message', 'fields', 'status', 'note', 'page', 'lang',
      'conversation_id', 'ref', 'notified', 'consent_at', 'consent_version']);
    assert.equal(got.id, ids[i]);
    assert.equal(got.name, lead.name);
    assert.equal(got.phone, lead.phone);
    assert.equal(got.email, lead.email);
    assert.equal(got.message, lead.message);
    assert.deepEqual(got.fields, Object.keys(lead.fields).length === 0 ? [] : lead.fields);
    assert.equal(got.page, lead.page);
    assert.equal(got.lang, lead.lang);
    assert.equal(got.ref, refs[i]);
    assert.equal(typeof got.conversation_id, lead.conversation ? 'number' : 'object');
    assert.equal(got.status, lead.status ?? 'new');
    assert.equal(got.note, lead.note ?? null);
    assert.equal(got.notified, false);
    assert.equal(got.consent_at, lead.consent_at);
    assert.equal(got.consent_version, lead.consent_at !== null ? 'v1' : null);
    assert.match(got.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  });
  assert.equal(read.get[list.length], null, 'unknown id');
}

/** @param {{ sqlite: string } | { mysql: object }} db @param {string} prefix @param {object[]} ops */
function php(db, prefix, ops) {
  return runPhp('leads.php', { secret: SECRET, db, prefix, ops });
}

/**
 * Both cores read the same database and must agree; returns PHP's read.
 * @param {Database} nodeDb
 * @param {{ sqlite: string } | { mysql: object }} phpDb
 * @param {string} prefix
 * @param {ReadSpec} spec
 */
async function bothRead(nodeDb, phpDb, prefix, spec) {
  const [phpRead] = php(phpDb, prefix, [{ op: 'read', ...spec }]);
  const mine = await nodeRead(nodeDb, spec);
  for (const key of Object.keys(phpRead)) {
    assert.deepEqual(mine[key], phpRead[key], 'Node and PHP read the same ' + key);
  }
  assert.deepEqual(mine, phpRead);
  return phpRead;
}

test('leads interop [sqlite]: PHP writes, Node reads; Node writes, PHP reads and exports', { skip: skipPhp }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-leads-'));
  try {
    // (a) PHP installs and creates leads with its own LeadStore
    const phpFile = join(dir, 'php-made.sqlite');
    const phpDb = { sqlite: phpFile };
    const phpLeads = leadsOf('PHP');
    const [installed, created] = php(phpDb, 'yuzu_', [{ op: 'install' }, { op: 'create', leads: phpLeads }]);
    assert.equal(installed.version, Schema.VERSION);
    const a = await sqlite(phpFile);
    try {
      let spec = readSpec(created.ids, created.refs);
      let read = await bothRead(a, phpDb, 'yuzu_', spec);
      checkValues(read, phpLeads, created.ids, created.refs);
      // every kind of search found something, in both cores
      assert.deepEqual(read.list[1].items.map((/** @type {any} */ l) => l.id), [created.ids[0]], 'ref');
      assert.deepEqual(read.list[2].items.map((/** @type {any} */ l) => l.id), [created.ids[0]], 'ref without the dash');
      assert.deepEqual(read.list[3].items.map((/** @type {any} */ l) => l.id), [created.ids[0]], 'phone');
      assert.deepEqual(read.list[4].items.map((/** @type {any} */ l) => l.id), [created.ids[0]], 'phone in Arabic digits');
      assert.deepEqual(read.list[6].items.map((/** @type {any} */ l) => l.id), [created.ids[0]], 'email');
      assert.deepEqual(read.list[8].items.map((/** @type {any} */ l) => l.id), [created.ids[1]], 'Arabic name');
      assert.deepEqual(read.list[9].items.map((/** @type {any} */ l) => l.id), [created.ids[2]], 'name');
      assert.equal(read.export.length, 3);
      assert.deepEqual(read.export_contacted.map((/** @type {any} */ l) => l.id), [created.ids[2]]);

      // (b) Node writes into PHP's file; both read everything the same
      const mine = await nodeCreate(a, leadsOf('Node'));
      spec = readSpec([...created.ids, ...mine.ids], [...created.refs, ...mine.refs]);
      read = await bothRead(a, phpDb, 'yuzu_', spec);
      checkValues({ get: read.get.slice(3) }, leadsOf('Node'), mine.ids, mine.refs);
      assert.equal(read.export.length, 6);
      assert.deepEqual(read.export.map((/** @type {any} */ l) => l.id), [...created.ids, ...mine.ids].reverse());
      assert.deepEqual(read.list[3].items.map((/** @type {any} */ l) => l.id), [mine.ids[0], created.ids[0]], 'phone search finds both cores\' leads');
    } finally {
      await a.close();
    }

    // (b) Node installs its own file and writes; PHP reads and exports
    const nodeFile = join(dir, 'node-made.sqlite');
    const b = await sqlite(nodeFile);
    try {
      await new Schema(b).migrate();
      const list = leadsOf('Node');
      const mine = await nodeCreate(b, list);
      const read = await bothRead(b, { sqlite: nodeFile }, 'yuzu_', readSpec(mine.ids, mine.refs));
      checkValues(read, list, mine.ids, mine.refs);
      assert.deepEqual(read.export.map((/** @type {any} */ l) => l.name), list.map((l) => l.name).reverse());
      assert.deepEqual(read.list[10].items.map((/** @type {any} */ l) => l.id), [mine.ids[2]], 'PHP finds Node\'s lead by name');
    } finally {
      await b.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('leads interop [mysql]: both cores on one database and prefix', { skip: skipMysql }, async () => {
  const cfg = /** @type {NonNullable<typeof mysqlCfg>} */ (mysqlCfg);
  const prefix = 'li' + randomBytes(4).toString('hex') + '_';
  const db = await mysql(cfg.url, { prefix });
  try {
    const phpDb = { mysql: cfg.php };
    const phpLeads = leadsOf('PHP');
    const [installed, created] = php(phpDb, prefix, [{ op: 'install' }, { op: 'create', leads: phpLeads }]);
    assert.equal(installed.version, Schema.VERSION);
    let read = await bothRead(db, phpDb, prefix, readSpec(created.ids, created.refs));
    checkValues(read, phpLeads, created.ids, created.refs);

    const mine = await nodeCreate(db, leadsOf('Node'));
    read = await bothRead(db, phpDb, prefix, readSpec([...created.ids, ...mine.ids], [...created.refs, ...mine.refs]));
    checkValues({ get: read.get.slice(3) }, leadsOf('Node'), mine.ids, mine.refs);
    assert.equal(read.export.length, 6);
    assert.deepEqual(read.list[9].items.map((/** @type {any} */ l) => l.name), ['Node Omar "O\'Brien" <b>', 'PHP Omar "O\'Brien" <b>']);
  } finally {
    await dropTables(db, prefix).catch(() => {});
    await db.close();
  }
});

test('leads interop: the same lead gives the same email and webhook body; checkUrl agrees', { skip: skipPhp }, async () => {
  const config = {
    site: { name: 'Palm Homes', url: 'https://example.ae/' },
    leads: { notify_email: ' sales@example.ae ', webhook_url: 'https://hooks.example.com/yuzu' },
  };
  const lead = {
    id: 12, created_at: '2026-12-09 12:00:00', updated_at: '2026-12-09 12:00:00', name: 'سارة "Sara" <b>', phone: '+971501234567',
    email: 'Sara@Example.com', message: 'Hello\u0007 there\nsecond line / slash 😀', fields: { interest: 'off_plan', area: 'Palm/JVC', unknown_field: 'x' },
    status: 'new', note: null, page: '/ar/عقارات?x=1', lang: 'ar', conversation_id: 3, ref: 'YZ-AB2C', notified: false,
    consent_at: '2026-12-09 12:00:00', consent_version: 'v1',
  };
  const resolve = {
    'hooks.example.com': ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'],
    'internal.example.com': ['10.0.0.5'],
    'mixed.example.com': ['93.184.216.34', '::ffff:127.0.0.1'],
    'localhost.': ['127.0.0.1'],
  };
  const urls = ['https://hooks.example.com/yuzu', 'http://hooks.example.com/', 'https://user:pw@hooks.example.com/', 'https://user@hooks.example.com/',
    'https://hooks.example.com:8443/x', 'https://hooks.example.com:99999/', 'https://:443/x', '//hooks.example.com/x', 'HTTPS://HOOKS.example.com/x',
    'https://0/x', 'https://localhost/', 'https://a.localhost/', 'https://localhost./', 'https://internal.example.com/', 'https://mixed.example.com/',
    'https://nowhere.example.com/', 'https://93.184.216.34/x', 'https://[2606:4700::1111]/x', 'https://[::ffff:127.0.0.1]/', 'https://[::1]/',
    'https://hooks.example.com/a b', 'https://hooks.example.com/"x"', 'https://hooks.example.com/\\', 'https://hooks.example.com/<x>', 'not a url', '',
    'https://hooks.example.com#frag', 'https://hooks.example.com?q=1'];
  const [phpOut] = runPhp('leads.php', { secret: SECRET, ops: [{ op: 'notify', config, pack: 'real_estate', lead, urls, resolve, mail_from: 'yuzu@example.ae' }] });

  const crypto = await Crypto.create(SECRET);
  const settings = await Settings.load(memorySettingsStore(), crypto, config);
  const pack = JSON.parse(readFileSync(join(REPO_DIR, 'spec', 'packs', 'real_estate.json'), 'utf8'));
  /** @type {unknown[]} */
  const mails = [];
  const transport = fakeTransport({ status: 200 });
  const notifier = new Notifier(settings, crypto, transport, new LeadForm(settings, pack), {
    mailer: (to, subject, body, headers) => { mails.push({ to, subject, headers, body }); return true; },
    resolver: (host) => /** @type {Record<string, string[]>} */ (resolve)[host] ?? [],
  }, 'yuzu@example.ae');
  assert.equal(await notifier.sendEmail(lead, false), phpOut.email);
  assert.equal(await notifier.sendWebhook(lead, 'lead.created'), phpOut.webhook);
  assert.deepEqual(mails[0], phpOut.mail, 'the same email');
  assert.equal(transport.calls[0].body, phpOut.webhook_body, 'the same webhook body, byte for byte');
  assert.deepEqual(Object.keys(transport.calls[0].headers), phpOut.webhook_headers);
  /** @type {(string|null)[]} */
  const checks = [];
  for (const url of urls) {
    checks.push(await notifier.checkUrl(url));
  }
  assert.deepEqual(checks, phpOut.check_url);
});

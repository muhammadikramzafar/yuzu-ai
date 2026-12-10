// @ts-check
/**
 * Settings and Defaults: port of packages/php-core/tests/SettingsTest.php (same test names first),
 * plus the pure-Settings cases of SharedTypesTest, RouterV2Test, BudgetTest and RegressionTest, and
 * the JS-only rules (no aliasing, prototype pollution: spec/v0.3.md 19 items 11 and 35).
 * Expected trees in the "PHP parity" tests were produced by the PHP Settings class (PHP 8.2).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Settings } from '../src/config/settings.js';
import { Defaults } from '../src/config/defaults.js';
import { Crypto } from '../src/support/crypto.js';
import { InvalidArgumentError } from '../src/support/errors.js';
import { phpJsonEncode, JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE } from '../src/support/json.js';

const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const FLAGS = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES;

/** json_encode(Defaults::all(), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) from PHP 8.2. */
const PHP_DEFAULTS_JSON =
  '{"enabled":true,"site":{"name":"this website","url":"","description":""},"assistant":{"name":"Yuzu","topics":"its products, services, content and how to get in touch","extra_scope":"","contact_url":"","whatsapp":"","greeting":{"en":"Hi! How can I help you today?","ar":"مرحباً! كيف أقدر أساعدك اليوم؟"},"starters":{"en":[],"ar":[]},"color":"#FACC15","position":"right","theme":"auto","branding":true},"allowed_origins":[],"chain":[],"ai":{"mode":"free_only","budget":{"monthly_usd":0,"notify_email":""},"paid_confirmed":false,"paid_confirmed_budget":0,"plans":{"groq":"free","cloudflare":"free","gemini":"free","sambanova":"free"},"prices":[],"custom":{"label":"Custom endpoint","self_hosted":false,"allow_private":false}},"geo":{"trust_cloudflare":false},"limits":{"max_input_chars":2000,"max_output_tokens":1200,"temperature":0.4,"history_messages":6,"max_facts_chars":7000,"connect_timeout":5,"timeout":25,"total_timeout":40,"per_ip_hour":20,"per_ip_day":60,"per_conversation":30,"per_provider_day":900,"cooldown_rate_limit":60,"cooldown_broken":3600},"pack":"general","leads":{"enabled":true,"fields":{"email":"optional","message":"optional"},"offer_on_no_info":true,"notify_email":"","webhook_url":""},"hours":{"enabled":false,"timezone":"Asia/Dubai","week":{"mon":[["09:00","18:00"]],"tue":[["09:00","18:00"]],"wed":[["09:00","18:00"]],"thu":[["09:00","18:00"]],"fri":[["09:00","18:00"]],"sat":[],"sun":[]},"closed_dates":[],"closed_note":{"en":"","ar":""}},"privacy":{"require_consent":false,"notice":{"en":"","ar":""},"policy_url":""},"crawl":{"allow_private":false},"retention":{"chat_days":30,"usage_days":180,"lead_days":365}}';

/** @typedef {import('../src/config/settings.js').SettingsRow} SettingsRow */

/** In-memory SettingsStore over a Map, ordered like `ORDER BY LENGTH(name), name`. */
class MemoryStore {
  /** @type {Map<string, SettingsRow>} */
  rows = new Map();

  /** @returns {Promise<Map<string, SettingsRow>>} */
  async settings() {
    const sorted = [...this.rows].sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    return new Map(sorted.map(([n, r]) => [n, { ...r }]));
  }

  /** @param {string} name @param {string} value @param {boolean} [encrypted] */
  async saveSetting(name, value, encrypted = false) {
    this.rows.set(name, { value, encrypted });
  }

  /** @param {string} name */
  async deleteSetting(name) {
    this.rows.delete(name);
  }

  /** Raw stored value (PHP: SELECT value FROM {settings} WHERE name = ?). @param {string} name */
  value(name) {
    return this.rows.get(name)?.value ?? null;
  }
}

/**
 * A Settings over `store` (new MemoryStore by default).
 * @param {{ store?: MemoryStore, config?: Record<string, unknown>, keys?: Record<string, Record<string, string>>, env?: Record<string, string>, secret?: string, rows?: Array<[string, string]> }} [o]
 */
async function make(o = {}) {
  const store = o.store ?? new MemoryStore();
  for (const [name, value] of o.rows ?? []) {
    await store.saveSetting(name, value);
  }
  const crypto = await Crypto.create(o.secret ?? TEST_SECRET);
  const settings = await Settings.load(store, crypto, o.config ?? {}, o.keys ?? {}, o.env ?? {});
  return { settings, store, crypto };
}

/** PHP json_encode of a value (flags as Settings::save). @param {unknown} v */
const enc = (v) => phpJsonEncode(v, FLAGS);

// ---- Ported from SettingsTest.php ------------------------------------------------------------

test('defaults < admin panel < host config', async () => {
  const config = { limits: { per_ip_hour: 5 } };
  const { settings: yuzu, store } = await make({ config });
  assert.equal(yuzu.int('limits.per_ip_hour'), 5);
  assert.equal(yuzu.int('limits.per_ip_day'), 60, 'untouched defaults stay');

  await yuzu.save('limits.per_ip_hour', 9);
  const again = (await make({ store, config })).settings;
  assert.equal(again.int('limits.per_ip_hour'), 5, 'code wins over an earlier panel value');
  assert.equal(yuzu.int('limits.per_ip_hour'), 5, 'saving a locked path does not change the live value');

  await yuzu.save('limits.per_ip_day', 70);
  const third = (await make({ store, config })).settings;
  assert.equal(third.int('limits.per_ip_day'), 70, 'the panel still wins over defaults');
});

test('keys saved in the panel are encrypted at rest and decrypted for use', async () => {
  const { settings, store } = await make();
  await settings.saveKey('groq', 'key', 'gsk_PANELKEY');
  const raw = String(store.value('keys.groq.key'));
  assert.ok(!raw.includes('gsk_PANELKEY'));
  assert.equal(store.rows.get('keys.groq.key')?.encrypted, true);
  assert.equal((await settings.credentials(['groq'])).groq.key, 'gsk_PANELKEY');

  await settings.saveKey('groq', 'key', '');
  assert.deepEqual(await settings.credentials(['groq']), {});
  assert.equal(store.rows.has('keys.groq.key'), false);
});

test('a key cannot be saved through the plain settings path', async () => {
  const { settings, store } = await make();
  for (const path of ['keys.groq.key', 'keys', 'secret', 'secret.admin']) {
    await assert.rejects(settings.save(path, 'x'), InvalidArgumentError, path);
  }
  assert.equal(store.rows.size, 0);
});

test('environment variable beats host option beats panel', async () => {
  const store = new MemoryStore();
  const keys = { groq: { key: 'gsk_HOST' } };
  const { settings } = await make({ store, keys });
  await settings.saveKey('groq', 'key', 'gsk_PANEL');
  assert.equal((await settings.credentials(['groq'])).groq.key, 'gsk_HOST');
  const withEnv = (await make({ store, keys, env: { YUZU_GROQ_KEY: 'gsk_ENV' } })).settings;
  assert.equal((await withEnv.credentials(['groq'])).groq.key, 'gsk_ENV');
  assert.deepEqual(await withEnv.credential('groq', 'key'), { source: 'env', value: 'gsk_ENV' });
  assert.deepEqual(await settings.credential('groq', 'key'), { source: 'host', value: 'gsk_HOST' });
  const panelOnly = (await make({ store })).settings;
  assert.deepEqual(await panelOnly.credential('groq', 'key'), { source: 'panel', value: 'gsk_PANEL' });
  assert.deepEqual(await panelOnly.credential('groq', 'account'), { source: 'none', value: null });
});

test('a wrong secret makes stored keys unreadable, not leaked', async () => {
  const store = new MemoryStore();
  const { settings } = await make({ store });
  await settings.saveKey('groq', 'key', 'gsk_PANEL');
  const other = (await make({ store, secret: 'q'.repeat(64) })).settings;
  assert.deepEqual(await other.credentials(['groq']), {});
});

test('the secret is required', async () => {
  // PHP checks the Yuzu "secret" option; in Node that check is createYuzu()'s (N5). Here: Crypto,
  // which Settings needs, refuses a missing or short secret.
  await assert.rejects(Crypto.create(''), InvalidArgumentError);
  await assert.rejects(Crypto.create('short'), InvalidArgumentError);
});

// ---- Defaults (SharedTypesTest.php) ----------------------------------------------------------

test('Defaults: v0.2 ai and geo tree, no allow_paid default', () => {
  const d = /** @type {any} */ (Defaults.all());
  assert.equal(Object.hasOwn(d, 'allow_paid'), false);
  assert.equal(d.ai.mode, 'free_only');
  assert.deepEqual(d.ai.budget, { monthly_usd: 0, notify_email: '' });
  assert.equal(d.ai.paid_confirmed, false);
  assert.equal(d.ai.paid_confirmed_budget, 0);
  assert.deepEqual(d.ai.plans, { groq: 'free', cloudflare: 'free', gemini: 'free', sambanova: 'free' });
  assert.deepEqual(d.ai.prices, []);
  assert.deepEqual(d.ai.custom, { label: 'Custom endpoint', self_hosted: false, allow_private: false });
  assert.deepEqual(d.geo, { trust_cloudflare: false });
});

test('Defaults: same keys and order as PHP, fresh tree each call', () => {
  assert.deepEqual(Object.keys(Defaults.all()), [
    'enabled', 'site', 'assistant', 'allowed_origins', 'chain', 'ai', 'geo', 'limits', 'pack', 'leads',
    'hours', 'privacy', 'crawl', 'retention',
  ]);
  const a = /** @type {any} */ (Defaults.all());
  a.limits.per_ip_hour = 1;
  a.hours.week.mon[0][0] = '00:00';
  a.assistant.starters.en.push('x');
  const b = /** @type {any} */ (Defaults.all());
  assert.equal(b.limits.per_ip_hour, 20);
  assert.equal(b.hours.week.mon[0][0], '09:00');
  assert.deepEqual(b.assistant.starters, { en: [], ar: [] });
  // Byte for byte what PHP's json_encode(Defaults::all()) gives (checked against PHP 8.2)
  assert.equal(enc(b), PHP_DEFAULTS_JSON);
});

test('Free-only guard unchanged without an allow_paid default', async () => {
  const { settings } = await make();
  assert.equal(settings.strictTrue('allow_paid'), false, 'unset reads as off');
  assert.equal(settings.get('allow_paid'), null);
  for (const value of [false, 'true', 1]) {
    const s = (await make({ config: { allow_paid: value } })).settings;
    assert.equal(s.strictTrue('allow_paid'), false, String(value));
  }
});

// ---- paidLocked() / aiMode() (RouterV2Test.php, BudgetTest.php, RegressionTest.php) ----------

test('allow_paid false locks free_only', async () => {
  const paid = { ai: { mode: 'paid_only', paid_confirmed: true, budget: { monthly_usd: 5 } } };
  for (const lock of [false, 'false', 0, '1', null]) {
    const s = (await make({ config: Settings.merge(paid, { allow_paid: lock }) })).settings;
    assert.equal(s.paidLocked(), true, String(lock));
    assert.equal(s.aiMode(), 'free_only', String(lock));
  }
  // Saved in the panel, a false locks too
  const { settings } = await make({ config: paid });
  assert.equal(settings.aiMode(), 'paid_only');
  await settings.save('allow_paid', false);
  assert.equal(settings.paidLocked(), true);
  assert.equal(settings.aiMode(), 'free_only');
});

test('allow_paid true alone does not enable paid, and does not lock', async () => {
  const s = (await make({ config: { allow_paid: true } })).settings;
  assert.equal(s.paidLocked(), false);
  assert.equal(s.aiMode(), 'free_only');
  const p = (await make({ config: { allow_paid: true, ai: { mode: 'paid_only' } } })).settings;
  assert.equal(p.aiMode(), 'paid_only');
  // A panel value other than a real false does not lock (only host config is strict)
  const { settings } = await make();
  await settings.save('allow_paid', 'false');
  assert.equal(settings.paidLocked(), false);
});

test('aiMode: known modes from any layer; unknown or non-string values read as free_only', async () => {
  for (const mode of Settings.AI_MODES) {
    assert.equal((await make({ config: { ai: { mode } } })).settings.aiMode(), mode);
  }
  for (const mode of ['everything', 'PAID_ONLY', '', 1, null, ['paid_only']]) {
    assert.equal((await make({ config: { ai: { mode } } })).settings.aiMode(), 'free_only', String(mode));
  }
  const { settings } = await make({ rows: [['ai.mode', '"free_first"']] });
  assert.equal(settings.aiMode(), 'free_first');
  assert.ok(Object.isFrozen(Settings.AI_MODES));
});

// ---- get / int / bool / strictTrue -----------------------------------------------------------

test('get: nested paths, missing paths and the default', async () => {
  const { settings } = await make({ config: { site: { name: 'Shop' }, x: { n: null } } });
  assert.equal(settings.get('site.name'), 'Shop');
  assert.equal(settings.get('site.url'), '');
  assert.equal(settings.get('site.nope'), null);
  assert.equal(settings.get('site.nope', 'd'), 'd');
  assert.equal(settings.get('site.name.deeper', 'd'), 'd', 'a scalar has no children');
  assert.equal(settings.get('x.n', 'd'), null, 'a set null is returned, not the default');
  assert.equal(settings.get('hours.week.mon.0.1'), '18:00', 'list indexes');
  assert.equal(settings.get('hours.week.mon.1', 'd'), 'd');
  assert.equal(settings.get('hours.week.mon.length', 'd'), 'd', 'array properties are not keys');
  assert.equal(settings.get('site.constructor', 'd'), 'd', 'inherited properties are not keys');
  assert.equal(settings.get('toString', 'd'), 'd');
  assert.deepEqual(settings.get('assistant.greeting'), { en: 'Hi! How can I help you today?', ar: 'مرحباً! كيف أقدر أساعدك اليوم؟' });
});

test('int: PHP (int) casts', async () => {
  const { settings } = await make({ config: { a: '12abc', b: 'abc', c: 3.99, d: true, e: [1], f: [], g: ' 7', h: '1e3' } });
  assert.equal(settings.int('a'), 12);
  assert.equal(settings.int('b'), 0);
  assert.equal(settings.int('c'), 3);
  assert.equal(settings.int('d'), 1);
  assert.equal(settings.int('e'), 1);
  assert.equal(settings.int('f'), 0);
  assert.equal(settings.int('g'), 7);
  assert.equal(settings.int('h'), 1000);
  assert.equal(settings.int('missing'), 0);
  assert.equal(settings.int('missing', 9), 9);
});

test('bool: FILTER_VALIDATE_BOOLEAN with the default for anything else', async () => {
  const config = { yes: 'yes', off: 'off', maybe: 'maybe', list: [1], obj: { a: 1 }, one: 1, zero: 0, empty: '', t: true, sp: ' On ', n: null };
  const { settings } = await make({ config });
  assert.equal(settings.bool('yes'), true);
  assert.equal(settings.bool('off', true), false);
  assert.equal(settings.bool('maybe'), false);
  assert.equal(settings.bool('maybe', true), true);
  assert.equal(settings.bool('list', true), true);
  assert.equal(settings.bool('list', false), false);
  assert.equal(settings.bool('obj', true), true);
  assert.equal(settings.bool('one'), true);
  assert.equal(settings.bool('zero', true), false);
  assert.equal(settings.bool('empty', true), false);
  assert.equal(settings.bool('t'), true);
  assert.equal(settings.bool('sp'), true);
  assert.equal(settings.bool('n', true), false, 'null is "" for the filter: false');
  assert.equal(settings.bool('missing', true), true);
  assert.equal(settings.bool('enabled'), true);
});

test('strictTrue: only a real boolean true', async () => {
  const { settings } = await make({ config: { a: true, b: 1, c: 'true', d: 'yes', e: [true] } });
  assert.equal(settings.strictTrue('a'), true);
  for (const p of ['b', 'c', 'd', 'e', 'missing']) {
    assert.equal(settings.strictTrue(p), false, p);
  }
});

// ---- Layering and stored rows ----------------------------------------------------------------

test('stored rows: "null" is applied, invalid JSON and encrypted rows are skipped', async () => {
  const store = new MemoryStore();
  await store.saveSetting('newkey', 'null');
  await store.saveSetting('site.url', ' null ');
  await store.saveSetting('site', 'not json');
  await store.saveSetting('pack', '');
  await store.saveSetting('enabled', 'fals');
  await store.saveSetting('site.name', '"\\ud800"');
  await store.saveSetting('assistant.name', '"Bot"', true);
  await store.saveSetting('keysx', '1');
  await store.saveSetting('keys.groq.key', '"x"');
  await store.saveSetting('secret.a', '1');
  const { settings } = await make({ store });
  const all = /** @type {any} */ (settings.all());
  assert.equal(Object.hasOwn(all, 'newkey'), true);
  assert.equal(all.newkey, null);
  assert.equal(all.site.url, null);
  assert.equal(all.site.name, 'this website', 'a lone surrogate is a JSON error in PHP');
  assert.equal(all.pack, 'general');
  assert.equal(all.enabled, true);
  assert.equal(all.assistant.name, 'Yuzu', 'encrypted rows never enter the tree');
  assert.equal(all.keysx, 1);
  assert.equal(Object.hasOwn(all, 'keys'), false);
  assert.equal(Object.hasOwn(all, 'secret'), false);
});

test('host-set paths are never overridden by stored rows, other paths are', async () => {
  const config = { ai: { plans: { groq: 'paid' } } };
  const rows = /** @type {Array<[string, string]>} */ ([
    ['ai.plans.groq', '"free"'],
    ['ai.plans', '{"gemini":"paid"}'],
    ['ai.plans.gemini', '"paid"'],
  ]);
  const { settings } = await make({ config, rows });
  assert.deepEqual(settings.get('ai.plans'), { groq: 'paid', cloudflare: 'free', gemini: 'paid', sambanova: 'free' });
  assert.equal(settings.hostSets('ai.plans.groq'), true);
  assert.equal(settings.hostSets('ai.plans'), true);
  assert.equal(settings.hostSets('ai'), true);
  assert.equal(settings.hostSets('ai.plans.gemini'), false);
  assert.equal(settings.hostSets('limits'), false);
  // PHP: a panel row may extend a host list at an index the host does not set
  const list = (await make({ config: { a: [1, 2] }, rows: [['a.2', '3'], ['a.0', '{"k":1}']] })).settings;
  assert.deepEqual(list.get('a'), [1, 2, 3]);
});

/**
 * PHP parity: stored rows → part of all(), as json_encode gives it (expected values from PHP 8.2).
 * @type {Array<[Array<[string, string]>, Record<string, unknown>, string, string]>}
 */
const PARITY = [
  [[['limits', '[1,2]']], {}, 'limits', '[1,2]'],
  [[['limits', '{}']], {}, 'limits', '[]'],
  [[['limits', '[]'], ['limits.per_ip_hour', '3']], {}, 'limits', '{"per_ip_hour":3}'],
  [[['chain', '{"a":1}']], {}, 'chain', '{"a":1}'],
  [[['hours.week.mon.0', '["10:00","11:00"]']], {}, 'hours.week.mon', '[["10:00","11:00"]]'],
  [[['hours.week.mon.5', '1']], {}, 'hours.week.mon', '{"0":["09:00","18:00"],"5":1}'],
  [[['hours.week.mon.1', '1']], {}, 'hours.week.mon', '[["09:00","18:00"],1]'],
  [[['hours.week.mon.x', '1']], {}, 'hours.week.mon', '{"0":["09:00","18:00"],"x":1}'],
  [[['hours.week.sat.0', '["a"]']], {}, 'hours.week.sat', '[["a"]]'],
  [[['site.name.x', '"a"']], {}, 'site', '{"name":{"x":"a"},"url":"","description":""}'],
  [[['ai.prices', '{"a:b":{"input":1}}']], {}, 'ai.prices', '{"a:b":{"input":1}}'],
  [[], { chain: { x: 1 } }, 'chain', '{"x":1}'],
  [[['limits.per_ip_day', '7']], { limits: [] }, 'limits', '{"per_ip_day":7}'],
  [[['limits.per_ip_day', '7']], { limits: {} }, 'limits', '{"per_ip_day":7}'],
  [[['hours.week', '{"mon":[]}']], {}, 'hours.week.mon', '[]'],
  [[['assistant.starters', '{"en":["a"]}']], {}, 'assistant.starters', '{"en":["a"],"ar":[]}'],
  [[['hours.week.mon', '{"0":["1","2"]}']], {}, 'hours.week.mon', '[["1","2"]]'],
  [[['hours.week.mon', '{"1":["1","2"]}']], {}, 'hours.week.mon', '{"1":["1","2"]}'],
  [[['', '5']], {}, '', '5'],
  [
    [['site', '{"name":"N","extra":{"a":1}}'], ['site.extra', '{"b":2}'], ['site.extra.a', '{"c":3}']],
    {}, 'site', '{"name":"N","url":"","description":"","extra":{"a":{"c":3},"b":2}}',
  ],
  [[['limits', '{"per_ip_hour":5}']], {}, 'limits.per_ip_day', '60'],
];

test('PHP parity: setPath merge rules on load', async () => {
  for (const [rows, config, path, expected] of PARITY) {
    const { settings } = await make({ rows, config });
    assert.equal(enc(settings.get(path)), expected, JSON.stringify(rows) + ' ' + JSON.stringify(config));
  }
});

test('PHP parity: save() sequence, live tree and reloaded tree', async () => {
  const config = { site: { name: 'H' } };
  const { settings, store } = await make({ config });
  await settings.save('limits', { per_ip_hour: 3 });
  assert.equal(settings.int('limits.per_ip_day'), 60, 'saving one group keeps the defaults it does not mention');
  await settings.save('limits', []);
  await settings.save('site.name', 'P');
  await settings.save('site', { url: 'u', name: 'Q' });
  await settings.save('chain', [{ provider: 'groq' }]);
  await settings.save('chain', { a: 1 });
  await settings.save('hours.week.mon.3', 1);
  await settings.save('x.y.z', 'é/');
  const expected = {
    site: '{"name":"H","url":"","description":""}',
    limits: '[]',
    chain: '{"a":1}',
    'hours.week.mon': '{"0":["09:00","18:00"],"3":1}',
    x: '{"y":{"z":"é/"}}',
  };
  const reloaded = (await make({ store, config })).settings;
  for (const [path, json] of Object.entries(expected)) {
    assert.equal(enc(settings.get(path)), json, path);
    assert.equal(enc(reloaded.get(path)), json, 'reloaded ' + path);
  }
  assert.equal(store.value('site'), '{"url":"u","name":"Q"}');
  assert.equal(store.value('x.y.z'), '"é/"', 'JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES');
  assert.equal(store.value('limits'), '[]');
});

test('merge(): lists replace, associative arrays merge, an empty array replaces', () => {
  /** @type {Array<[any, any, string]>} */
  const cases = [
    [[1, 2], [3], '[3,2]'],
    [{ a: { b: 1 } }, { a: { c: 2 } }, '{"a":{"b":1,"c":2}}'],
    [{ a: { b: 1 } }, { a: [] }, '{"a":[]}'],
    [{ a: { b: 1 } }, { a: {} }, '{"a":[]}'],
    [{ a: [] }, { a: { x: 1 } }, '{"a":{"x":1}}'],
    [{ a: [1, 2] }, { a: { x: 1 } }, '{"a":{"x":1}}'],
    [{ a: { x: 1 } }, { a: [5] }, '{"a":[5]}'],
    [[1, 2], { x: 1 }, '{"0":1,"1":2,"x":1}'],
    [{ a: { b: { c: 1, d: 2 } } }, { a: { b: { c: null } } }, '{"a":{"b":{"c":null,"d":2}}}'],
    [{ a: null }, { a: { x: 1 } }, '{"a":{"x":1}}'],
  ];
  for (const [base, over, expected] of cases) {
    assert.equal(enc(Settings.merge(base, over)), expected, JSON.stringify([base, over]));
  }
  // PHP gives {"a":1,"0":9,"1":8}: JS objects put integer-like keys first (same entries)
  assert.deepEqual(Settings.merge({ a: 1 }, [9, 8]), { a: 1, 0: 9, 1: 8 });
  // Neither argument is changed, and the result shares nothing with them
  const base = { a: { b: [1] } };
  const over = { a: { c: { d: 1 } } };
  const out = /** @type {any} */ (Settings.merge(base, over));
  out.a.b.push(2);
  out.a.c.d = 2;
  assert.deepEqual(base, { a: { b: [1] } });
  assert.deepEqual(over, { a: { c: { d: 1 } } });
});

// ---- credentials() ---------------------------------------------------------------------------

test('credentials: names or provider => fields; env names; field filter', async () => {
  const env = { YUZU_OPENAI_COMPAT_KEY: '  sk-env  ', YUZU_CLOUDFLARE_ACCOUNT: 'acc', YUZU_GROQ_KEY: '   ' };
  const keys = { groq: { key: ' gsk_HOST ', account: '' }, cloudflare: { key: 'cf' } };
  const { settings } = await make({ env, keys });
  assert.deepEqual(await settings.credentials(['groq', 'cloudflare', 'openai-compat', 'none']), {
    groq: { key: 'gsk_HOST' },
    cloudflare: { key: 'cf', account: 'acc' },
    'openai-compat': { key: 'sk-env' },
  });
  assert.deepEqual(await settings.credentials({ 'openai-compat': ['key'], cloudflare: 'account', groq: ['Key', 'a-b', 'x'.repeat(21), 'key'] }), {
    'openai-compat': { key: 'sk-env' },
    cloudflare: { account: 'acc' },
    groq: { key: 'gsk_HOST' },
  });
  assert.deepEqual(await settings.credentials(new Map([['cloudflare', ['key']]])), { cloudflare: { key: 'cf' } });
  assert.deepEqual(await settings.credentials([]), {});
  assert.deepEqual(await settings.credential('openai-compat', 'key'), { source: 'env', value: 'sk-env' });
  // Non-ASCII runs become one "_" (PHP's /[^a-z0-9]+/i is ASCII-only)
  const s2 = (await make({ env: { YUZU_A_B_KEY: 'v', YUZU_CAF__KEY: 'w' } })).settings;
  assert.equal((await s2.credential('a.ü-b', 'key')).value, 'v');
  assert.equal((await s2.credential('café', 'key')).value, 'w');
  // Inherited properties of the host keys object are never read
  const s3 = (await make()).settings;
  assert.deepEqual(await s3.credential('constructor', 'name'), { source: 'none', value: null });
  assert.deepEqual(await s3.credentials({ constructor: ['name'], __proto__x: ['key'] }), {});
});

// ---- No aliasing and prototype pollution (spec 19 items 11, 35) -------------------------------

test('host config objects passed in are not mutated by save(), and copies are returned', async () => {
  const config = { limits: { per_ip_hour: 5 }, chain: [{ provider: 'groq' }] };
  const snapshot = structuredClone(config);
  const { settings } = await make({ config });
  // Paths under host-set groups that the host does not set itself go into the live tree
  await settings.save('limits.per_ip_day', 1);
  await settings.save('chain.0.model', 'x');
  await settings.save('chain.1', { provider: 'gemini' });
  await settings.save('limits', { per_ip_hour: 9 });
  assert.deepEqual(config, snapshot);
  assert.equal(settings.int('limits.per_ip_day'), 1);
  assert.equal(settings.int('limits.per_ip_hour'), 5, 'host-set path keeps the host value');
  assert.deepEqual(settings.get('chain'), [{ provider: 'groq', model: 'x' }, { provider: 'gemini' }]);

  const value = { a: { b: 1 } };
  await settings.save('mine', value);
  value.a.b = 2;
  assert.equal(settings.get('mine.a.b'), 1, 'a saved value is copied');
  const got = /** @type {any} */ (settings.get('mine'));
  got.a.b = 3;
  /** @type {any} */ (settings.all()).mine.a.b = 4;
  /** @type {any} */ (settings.hostConfig()).limits.per_ip_hour = 99;
  assert.equal(settings.get('mine.a.b'), 1);
  assert.equal(settings.int('limits.per_ip_hour'), 5);
  assert.deepEqual(settings.hostConfig(), snapshot);
});

test('prototype pollution: host config, stored rows and save() paths', async () => {
  const config = JSON.parse('{"__proto__": {"x": 1}, "site": {"constructor": {"polluted": 1}, "name": "S"}}');
  const store = new MemoryStore();
  await store.saveSetting('__proto__.x', '1');
  await store.saveSetting('site.__proto__.polluted', '1');
  await store.saveSetting('constructor.prototype.polluted', '1');
  await store.saveSetting('limits', '{"__proto__": {"polluted": 1}, "per_ip_hour": 4}');
  const { settings } = await make({ store, config });
  assert.equal(settings.get('site.name'), 'S');
  assert.equal(settings.int('limits.per_ip_hour'), 4);
  assert.equal(settings.hostSets('__proto__'), false);
  await assert.rejects(settings.save('__proto__.polluted', 1), InvalidArgumentError);
  await assert.rejects(settings.save('a.constructor.b', 1), InvalidArgumentError);
  await assert.rejects(settings.save('prototype', 1), InvalidArgumentError);
  assert.equal(store.rows.has('__proto__.polluted'), false, 'nothing stored');
  await settings.save('limits', JSON.parse('{"__proto__": {"polluted": 1}, "per_ip_day": 3}'));
  assert.equal(settings.int('limits.per_ip_day'), 3);
  const merged = Settings.merge({}, JSON.parse('{"__proto__": {"polluted": 1}, "a": {"constructor": {"x": 1}}}'));
  assert.deepEqual(merged, { a: {} });
  const all = settings.all();
  assert.equal(Object.getPrototypeOf(all), Object.prototype);
  assert.equal(/** @type {any} */ ({}).x, undefined);
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  assert.equal(/** @type {any} */ (Object.prototype).polluted, undefined);
});

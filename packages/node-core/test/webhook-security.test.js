// @ts-check
// Port of WebhookSecurityTest.php (the Notifier, WebhookKey, IpGuard and mask parts) and of
// LeadTest.php's "webhook: https only …", plus the runtime rules of spec/v0.3.md 5.4: pinned on
// Node, unpinned after the DNS check on a Worker (no private egress), refused with neither.
//
// Not ported here: "admin login: global failure cap …" (the admin package; PasswordAuth tests are
// N1's), "curl transport: a pinned request to a refused address never succeeds" (the Node
// transport's own pinning tests cover it). "admin test-notify …" goes through the AdminApi
// (n6-support.js); Notifier.test() itself is covered in notifier.test.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeTransport, loadFixture, memorySettingsStore, TEST_SECRET } from './support.js';
import { disposeMiniflare, openDatabase } from './store-support.js';
import { Settings } from '../src/config/settings.js';
import { Crypto } from '../src/support/crypto.js';
import { IpGuard } from '../src/support/ip-guard.js';
import { timingSafeEqual } from '../src/support/php.js';
import { Schema } from '../src/store/schema.js';
import { Store } from '../src/store/store.js';
import { LeadForm } from '../src/leads/lead-form.js';
import { Notifier } from '../src/leads/notifier.js';
import { WebhookKey } from '../src/leads/webhook-key.js';
import { AdminClient, ADMIN_PASSWORD } from './n6-support.js';
import { makeYuzu } from './n5-support.js';

after(disposeMiniflare);

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);

/**
 * @param {Record<string, unknown>} [config]
 * @param {import('../src/leads/notifier.js').NotifierOptions & { status?: number, transport?: import('../src/http/transport.js').Transport }} [opts]
 */
async function setup(config = {}, opts = {}) {
  const crypto = await Crypto.create(TEST_SECRET);
  const settings = await Settings.load(memorySettingsStore(), crypto, Settings.merge({ site: { name: 'Palm Homes', url: 'https://example.ae' } }, config));
  const transport = opts.transport ?? fakeTransport({ status: opts.status ?? 200 });
  /** @type {{ level: string, message: string }[]} */
  const logs = [];
  const { status: _s, transport: _t, ...rest } = opts;
  const notifier = new Notifier(settings, crypto, transport, new LeadForm(settings, {}), {
    mailer: () => true,
    resolver: (host) => ({
      'internal.example.com': ['10.0.0.5'],
      'mixed.example.com': ['93.184.216.34', '127.0.0.1'],
      'v6.example.com': ['fd00::1'],
      'nowhere.example.com': [],
    })[host] ?? ['93.184.216.34'],
    now: () => NOW,
    log: (level, message) => logs.push({ level, message }),
    ...rest,
  });
  return { notifier, transport: /** @type {ReturnType<typeof fakeTransport>} */ (transport), crypto, logs, settings };
}

/**
 * A receiver's check, as spec/week4.md describes it.
 * @param {Record<string, string>} headers
 * @param {string} body
 * @param {string} key
 * @param {number} [nowSec]
 */
async function webhookSignatureOk(headers, body, key, nowSec = Math.floor(NOW / 1000)) {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(headers['X-Yuzu-Signature'] ?? '');
  if (m === null) {
    return false;
  }
  return m[1] === headers['X-Yuzu-Timestamp']
    && Math.abs(nowSec - Number(m[1])) <= 300
    && timingSafeEqual(await Crypto.sign(key, m[1], headers['X-Yuzu-Delivery'] ?? '', body), m[2]);
}

test('ip guard: IPv6 forms that carry loopback or private IPv4, 6to4, Teredo and reserved ranges', () => {
  for (const ip of ['::127.0.0.1', '::ffff:0:127.0.0.1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:0:8.8.8.8', '::8.8.8.8',
    '2002:7f00:1::', '2002:0808:0808::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001::1', '64:ff9b::8.8.8.8', '64:ff9b:1::1',
    '100::1', 'fec0::1', 'fe80::1%eth0', '::', '::1', 'ff02::1', '192.0.2.1', '198.51.100.7', '203.0.113.9', '255.255.255.255',
    '[::1]', 'not an ip', '']) {
    assert.equal(IpGuard.isPrivate(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '93.184.216.34', '::ffff:8.8.8.8', '2001:4860:4860::8888', '2606:4700::1111', '[2606:4700::1111]']) {
    assert.equal(IpGuard.isPrivate(ip), false, ip);
    assert.equal(IpGuard.isPublic(ip), true, ip);
  }
  assert.equal(Notifier.privateIp('::127.0.0.1'), true, 'Notifier delegates to IpGuard');
});

test('webhook: blocks IPv6 forms of private addresses from DNS', async () => {
  const { notifier } = await setup({}, {
    resolver: (host) => ({
      'compat.example.com': ['::127.0.0.1'],
      'siit.example.com': ['::ffff:0:127.0.0.1'],
      'sixto4.example.com': ['2002:c0a8:0101::1'],
      'teredo.example.com': ['2001:0:4136:e378:8000:63bf:3fff:fdd2'],
    })[host] ?? ['93.184.216.34'],
  });
  for (const h of ['compat', 'siit', 'sixto4', 'teredo']) {
    assert.equal(await notifier.checkUrl('https://' + h + '.example.com/x'), 'blocked', h);
  }
});

test('webhook: https only and never to private, loopback or link-local addresses', async () => {
  const { notifier: n } = await setup();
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

  const blocked = await setup({ leads: { webhook_url: 'https://internal.example.com/hook' } }, { resolver: () => ['192.168.0.10'] });
  assert.equal(await blocked.notifier.sendWebhook({ id: 1, name: 'Sara' }, 'lead.created'), 'failed: blocked');
  assert.deepEqual(blocked.transport.calls, [], 'nothing sent to a private address');
  assert.deepEqual(blocked.logs, [{ level: 'error', message: 'lead webhook refused (blocked)' }]);
});

test('webhook: URLs that are not plain https are refused before any DNS lookup', async () => {
  /** @type {string[]} */
  const looked = [];
  const { notifier } = await setup({}, { resolver: (h) => { looked.push(h); return ['93.184.216.34']; } });
  for (const url of ['https://hooks.example.com/a b', 'https://hooks.example.com/<x>', "https://hooks.example.com/'", 'https://hooks.example.com/\\x',
    'https://hooks.example.com/"', 'ftp://hooks.example.com/', 'https:///x', 'https://:443/x', '//hooks.example.com/x', 'https://user@hooks.example.com/',
    'https://hooks.example.com:99999/', 'not a url', 'HTTPS://0/x']) {
    assert.equal(await notifier.checkUrl(url), 'not https', url);
  }
  assert.equal(await notifier.checkUrl('HTTPS://Hooks.Example.COM/x'), null, 'scheme and host are case-insensitive');
  assert.deepEqual(looked, ['hooks.example.com']);
  assert.equal(await notifier.checkUrl('https://a.localhost/'), 'blocked');
  assert.equal(await notifier.checkUrl('https://LOCALHOST./'), null, 'as PHP: only "localhost" and "*.localhost"; the resolver decides the rest');
});

test('webhook: no resolver resolves nothing (fail closed)', async () => {
  const { notifier, transport } = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } }, { resolver: null });
  assert.equal(await notifier.checkUrl('https://hooks.example.com/x'), 'unresolved');
  assert.equal(await notifier.sendWebhook({ id: 1 }, 'lead.created'), 'failed: unresolved');
  assert.deepEqual(transport.calls, []);
  const throwing = await setup({}, { resolver: async () => { throw new Error('SERVFAIL'); } });
  assert.equal(await throwing.notifier.checkUrl('https://hooks.example.com/x'), 'unresolved');
  // An IP-literal host needs no resolver
  assert.equal(await notifier.checkUrl('https://93.184.216.34/x'), null);
});

test('webhook: timestamped, replay-safe signature and a pinned connection', async () => {
  const { notifier, transport, crypto } = await setup({ leads: { webhook_url: 'https://hooks.example.com:8443/yuzu' } }, {
    resolver: () => ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'],
  });
  assert.equal(await notifier.sendWebhook({ id: 1, name: 'Sara' }, 'lead.created'), 'sent');
  assert.equal(transport.calls.length, 1);
  const req = transport.calls[0];
  assert.equal(req.method, 'POST');
  assert.equal(req.url, 'https://hooks.example.com:8443/yuzu');
  assert.equal(req.timeoutMs, 5000);
  assert.equal(req.connectTimeoutMs, 5000);
  assert.deepEqual(req.pin, ['hooks.example.com:8443:93.184.216.34,[2606:2800:220:1:248:1893:25c8:1946]']);
  assert.equal(typeof req.checkIp, 'function');
  const checkIp = /** @type {(ip: string) => boolean} */ (req.checkIp);
  assert.equal(checkIp('127.0.0.1'), false);
  assert.equal(checkIp('93.184.216.34'), true);

  const h = req.headers;
  assert.deepEqual(Object.keys(h), ['Content-Type', 'User-Agent', 'X-Yuzu-Event', 'X-Yuzu-Timestamp', 'X-Yuzu-Delivery', 'X-Yuzu-Signature']);
  assert.equal(h['Content-Type'], 'application/json');
  assert.equal(h['User-Agent'], 'Yuzu-Webhook/1');
  assert.equal(h['X-Yuzu-Event'], 'lead.created');
  assert.equal(h['X-Yuzu-Timestamp'], String(Math.floor(NOW / 1000)));
  assert.match(h['X-Yuzu-Delivery'], /^[a-f0-9]{32}$/);
  const key = await crypto.webhookKey();
  const body = /** @type {string} */ (req.body);
  assert.ok(await webhookSignatureOk(h, body, key), 'signature over timestamp.delivery.body');
  assert.ok(!(await webhookSignatureOk(h, body + ' ', key)), 'body changed');
  const otherId = (h['X-Yuzu-Delivery'].startsWith('f') ? 'e' : 'f') + h['X-Yuzu-Delivery'].slice(1);
  assert.ok(!(await webhookSignatureOk({ ...h, 'X-Yuzu-Delivery': otherId }, body, key)), 'delivery id is signed');
  assert.ok(!(await webhookSignatureOk(h, body, key, Math.floor(NOW / 1000) + 301)), 'older than 5 minutes');
  assert.equal(await Notifier.sign('k', '1', 'd', 'b'), await Crypto.sign('k', '1', 'd', 'b'));
  assert.equal(body, '{"event":"lead.created","lead":{"id":1,"created_at":"","ref":null,"name":"Sara","phone":null,"email":null,"message":null,"fields":{},"page":null,"page_url":null,"lang":null,"consent_at":null},"site":{"name":"Palm Homes","url":"https://example.ae"}}');

  // A second delivery gets its own id
  await notifier.sendWebhook({ id: 1 }, 'lead.created');
  assert.notEqual(transport.calls[0].headers['X-Yuzu-Delivery'], transport.calls[1].headers['X-Yuzu-Delivery']);

  // An IP-literal host is not pinned (nothing to resolve) but the address is still checked
  const lit = await setup({ leads: { webhook_url: 'https://93.184.216.34/hook' } });
  assert.equal(await lit.notifier.sendWebhook({ id: 1 }, 'lead.created'), 'sent');
  assert.equal(lit.transport.calls[0].pin, undefined);
  assert.equal(typeof lit.transport.calls[0].checkIp, 'function');
});

test('webhook: plain Transport implementations still work (no pinning)', async () => {
  // Node has one Transport interface; the unpinned path is the Worker's (no private egress).
  const { notifier, transport, crypto, logs } = await setup({ leads: { webhook_url: 'https://hooks.example.com/yuzu' } }, {
    capabilities: { pinning: false, privateEgress: false },
  });
  assert.equal(await notifier.sendWebhook({ id: 1 }, 'lead.created'), 'sent');
  const req = transport.calls[0];
  assert.equal(req.pin, undefined, 'a Worker transport refuses pin');
  assert.equal(req.checkIp, undefined, 'and checkIp');
  assert.equal(req.timeoutMs, 5000);
  assert.ok(await webhookSignatureOk(req.headers, /** @type {string} */ (req.body), await crypto.webhookKey()));
  assert.deepEqual(logs, []);
});

test('webhook: on a Worker (no pinning, no private egress) the DNS check still refuses private addresses', async () => {
  for (const [url, ips, why] of /** @type {[string, string[], string][]} */ ([
    ['https://internal.example.com/x', ['10.0.0.5'], 'blocked'],
    ['https://hooks.example.com/x', ['93.184.216.34', '169.254.169.254'], 'blocked'],
    ['https://127.0.0.1/x', [], 'blocked'],
    ['https://nowhere.example.com/x', [], 'unresolved'],
    ['http://hooks.example.com/x', ['93.184.216.34'], 'not https'],
  ])) {
    const { notifier, transport } = await setup({ leads: { webhook_url: url } }, { resolver: () => ips, capabilities: { pinning: false, privateEgress: false } });
    assert.equal(await notifier.sendWebhook({ id: 1 }, 'lead.created'), 'failed: ' + why, url);
    assert.deepEqual(transport.calls, [], url);
  }
});

test('webhook: a runtime that can neither pin nor is cut off from private networks refuses to send', async () => {
  const { notifier, transport, logs } = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } }, {
    capabilities: { pinning: false, privateEgress: true },
  });
  assert.equal(await notifier.sendWebhook({ id: 1, name: 'Sara' }, 'lead.created'), 'failed: unpinnable');
  assert.deepEqual(transport.calls, []);
  assert.deepEqual(logs, [{ level: 'error', message: 'lead webhook refused (unpinnable)' }]);
  assert.deepEqual(await notifier.test(), { email: 'off', webhook: 'failed' });
});

test('webhook: status codes, timeouts and a throwing transport', async () => {
  for (const [status, expected] of /** @type {[number, string][]} */ ([[200, 'sent'], [204, 'sent'], [299, 'sent'], [301, 'failed: 301'], [404, 'failed: 404'], [500, 'failed: 500']])) {
    const { notifier } = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } }, { status });
    assert.equal(await notifier.sendWebhook({ id: 1 }, 'lead.created'), expected, String(status));
  }
  const timeout = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } }, { transport: fakeTransport({ status: 0, timedOut: true, error: 'timed out' }) });
  assert.equal(await timeout.notifier.sendWebhook({ id: 1 }, 'lead.created'), 'failed: timeout');
  const refused = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } }, { transport: fakeTransport({ status: 0, error: 'address not allowed' }) });
  assert.equal(await refused.notifier.sendWebhook({ id: 1 }, 'lead.created'), 'failed: network');
  const throwing = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' } }, { transport: { send: async () => { throw new Error('boom'); } } });
  assert.equal(await throwing.notifier.sendWebhook({ id: 1 }, 'lead.created'), 'failed: network');
  assert.deepEqual(throwing.logs, [{ level: 'error', message: 'lead webhook failed (network)' }]);
});

test('webhook: the body is PHP json_encode output (unescaped slashes and Unicode, fields always an object)', async () => {
  const { notifier, transport } = await setup({ leads: { webhook_url: 'https://hooks.example.com/x' }, site: { url: 'https://example.ae/' } });
  const lead = {
    id: '12', created_at: '2026-12-09 12:00:00', ref: 'YZ-AB2C', name: 'سارة 😀', phone: '+971501234567', email: 'a/b@example.ae',
    message: 'line\nbreak "quoted" \u2028', fields: { interest: 'buy', area: 'Palm/Jumeirah' }, page: '/ar/عقارات', lang: 'ar', consent_at: '2026-12-09 12:00:00',
  };
  await notifier.sendWebhook(lead, 'lead.created');
  assert.equal(transport.calls[0].body,
    '{"event":"lead.created","lead":{"id":12,"created_at":"2026-12-09 12:00:00","ref":"YZ-AB2C","name":"سارة 😀","phone":"+971501234567",'
    + '"email":"a/b@example.ae","message":"line\\nbreak \\"quoted\\" \\u2028","fields":{"interest":"buy","area":"Palm/Jumeirah"},'
    + '"page":"/ar/عقارات","page_url":"https://example.ae/ar/عقارات","lang":"ar","consent_at":"2026-12-09 12:00:00"},'
    + '"site":{"name":"Palm Homes","url":"https://example.ae/"}}');
  await notifier.sendWebhook({ id: 2, fields: ['x'] }, 'lead.test');
  assert.ok(String(transport.calls[1].body).includes('"fields":{"0":"x"}'), 'a list becomes an object, as PHP (object)');
});

test('webhook: signatures match the PHP vectors in crypto.json', async () => {
  const data = loadFixture('crypto.json');
  assert.ok(data.webhook_sign.length > 0);
  for (const v of data.webhook_sign) {
    assert.equal(await Notifier.sign(v.key, v.timestamp, v.delivery, v.body), v.hex, JSON.stringify(v));
  }
  const crypto = await Crypto.create(data.secret);
  assert.equal(await crypto.webhookKey(), data.webhook_key);
  // The full header, with a fixed clock and delivery id
  const settings = await Settings.load(memorySettingsStore(), crypto, { leads: { webhook_url: 'https://hooks.example.com/x' } });
  const v = data.webhook_sign[0];
  const transport = fakeTransport({ status: 200 });
  const notifier = new Notifier(settings, crypto, transport, new LeadForm(settings, {}), {
    resolver: () => ['93.184.216.34'],
    now: () => Number(v.timestamp) * 1000 + 999,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => Number.parseInt(v.delivery.slice(i * 2, i * 2 + 2), 16)),
    webhookKey: () => v.key,
  });
  await notifier.sendWebhook({}, 'lead.created');
  const h = transport.calls[0].headers;
  assert.equal(h['X-Yuzu-Timestamp'], v.timestamp);
  assert.equal(h['X-Yuzu-Delivery'], v.delivery);
  assert.equal(h['X-Yuzu-Signature'], 't=' + v.timestamp + ',v1=' + await Crypto.sign(v.key, v.timestamp, v.delivery, String(transport.calls[0].body)));
});

test('admin test-notify answers only sent/off/failed, never the reason', async (t) => {
  /** @type {[number, string, string[]|null][]} */
  const cases = [[404, 'https://hooks.example.com/x', null], [200, 'https://internal.example.com/x', ['10.0.0.5']], [200, 'https://nowhere.example.com/x', []]];
  for (const [status, url, ips] of cases) {
    const y = await makeYuzu({
      mailer: () => true,
      webhookResolver: () => ips ?? ['93.184.216.34'],
      config: { site: { name: 'Palm Homes', url: 'https://example.ae' }, leads: { webhook_url: url } },
    }, { t, runtime: { transport: fakeTransport({ status }) } });
    const c = new AdminClient(y);
    await c.json('POST', '/api/setup', { code: await (await y.yuzu()).crypto().setupCode(), password: ADMIN_PASSWORD });
    assert.equal((await c.json('POST', '/api/leads/test-notify')).webhook, 'failed', url);
  }
});

test('webhook key: derived until regenerated, then a stored random key used for signing', async () => {
  const o = await openDatabase('sqlite');
  try {
    await new Schema(o.db).migrate();
    const crypto = await Crypto.create(TEST_SECRET);
    const store = new Store(o.db);
    const wk = new WebhookKey(store, crypto);
    const derived = await crypto.webhookKey();
    assert.equal(await wk.get(), derived);
    assert.equal(await wk.source(), 'derived');

    const fresh = await wk.regenerate();
    assert.match(fresh, /^[a-f0-9]{64}$/);
    assert.notEqual(fresh, derived);
    assert.equal(await wk.get(), fresh);
    assert.equal(await wk.source(), 'stored');
    const raw = String(await store.setting(WebhookKey.SETTING));
    assert.ok(!raw.includes(fresh), 'stored encrypted');
    assert.equal(await crypto.decrypt(raw, WebhookKey.SETTING), fresh, 'bound to its setting name');
    assert.equal(await crypto.decrypt(raw, 'keys.groq.key'), null);
    const settings = await Settings.load(store, crypto, { leads: { webhook_url: 'https://hooks.example.com/x' } });
    assert.equal(Object.hasOwn(settings.all(), 'secret'), false, 'not in the settings tree');

    // Signing uses the new key
    const transport = fakeTransport({ status: 200 });
    const notifier = new Notifier(settings, crypto, transport, new LeadForm(settings, {}), {
      mailer: () => true, resolver: () => ['93.184.216.34'], webhookKey: () => wk.get(), now: () => NOW,
    });
    await notifier.test();
    const post = transport.calls[transport.calls.length - 1];
    assert.ok(await webhookSignatureOk(post.headers, String(post.body), fresh), 'signed with the regenerated key');
    assert.ok(!(await webhookSignatureOk(post.headers, String(post.body), derived)));

    const again = await wk.regenerate();
    assert.notEqual(again, fresh, 'each regenerate makes a new key');

    // A stored value that is not a key (or doesn't decrypt) falls back to the derived key
    await store.saveSetting(WebhookKey.SETTING, await crypto.encrypt('not-a-key', WebhookKey.SETTING), true);
    assert.equal(await wk.get(), derived);
    assert.equal(await wk.source(), 'stored', 'as PHP: it decrypts');
    await store.saveSetting(WebhookKey.SETTING, 'v1:garbage', true);
    assert.equal(await wk.get(), derived);
    assert.equal(await wk.source(), 'derived');

    // The random source is the runtime's
    const fixed = new WebhookKey(store, crypto, { randomBytes: (n) => new Uint8Array(n).fill(0xab) });
    assert.equal(await fixed.regenerate(), 'ab'.repeat(32));
    assert.equal(await fixed.get(), 'ab'.repeat(32));
  } finally {
    await o.cleanup();
  }
});

test('crypto mask shows only the last 4 characters', () => {
  assert.equal(Crypto.mask('gsk_abcdefghijklmnopqrstuvwxyz'), '…wxyz');
  assert.equal(Crypto.mask('abcd'), '••••');
  assert.equal(Crypto.mask('abcdefghijkl'), '••••••••', 'short keys show nothing');
});

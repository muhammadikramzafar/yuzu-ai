// @ts-check
// The Worker runtime and entry (spec/v0.3.md 5.1, 5.2, 5.4, 12.2, 14.6, 16): FetchTransport
// against a local server, the DoH resolver with a fake fetch, assets resources, the Cloudflare
// mailer, createWorker() in Node with a stand-in app, and the Worker entry running in workerd
// (Miniflare) with a local D1 database.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  FetchTransport, dohResolver, assetsResources, cloudflareMailer, buildRawEmail, encodeHeaderValue,
  workerRuntime, workerEnvStrings, createWorker, d1, PINNING_NOT_SUPPORTED,
} from '../src/runtime/worker/index.js';
import { get, post, send } from '../src/http/transport.js';
import { TEST_SECRET } from './support.js';
import { workerModules, REPO_ROOT } from './n7-support.js';

/** @param {http.RequestListener} handler */
async function httpServer(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  return { server, port: /** @type {import('node:net').AddressInfo} */ (server.address()).port };
}

describe('FetchTransport', () => {
  /** @type {http.Server} */
  let server;
  let port = 0;
  /** @type {{ method?: string, body: string, headers: http.IncomingHttpHeaders }[]} */
  const got = [];
  before(async () => {
    ({ server, port } = await httpServer((req, res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        got.push({ method: req.method, body: Buffer.concat(chunks).toString(), headers: req.headers });
        if (req.url === '/redirect') {
          res.writeHead(301, { Location: '/elsewhere' });
          res.end();
        } else if (req.url === '/big') {
          res.end(Buffer.alloc(200_000, 0x61));
        } else if (req.url === '/gzip') {
          res.writeHead(200, { 'Content-Encoding': 'gzip' });
          res.end(zlib.gzipSync('decoded by fetch'));
        } else if (req.url === '/slow') {
          // never answers
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Test': 'yes' });
          res.end('{"ok":true}');
        }
      });
    }));
  });
  after(() => {
    server.closeAllConnections();
    return new Promise((r) => server.close(() => r(undefined)));
  });

  test('refuses pin and checkIp: pinning not supported', async () => {
    const t = new FetchTransport({ fetch: async () => { throw new Error('must not fetch'); } });
    const a = await get(t, `http://127.0.0.1:${port}/`, {}, 2, 5, 1000, { pin: ['x:80:1.2.3.4'] });
    const b = await get(t, `http://127.0.0.1:${port}/`, {}, 2, 5, 1000, { checkIp: () => true });
    assert.deepEqual([a.status, a.error], [0, PINNING_NOT_SUPPORTED]);
    assert.deepEqual([b.status, b.error], [0, PINNING_NOT_SUPPORTED]);
  });

  test('GET: status, lower-case headers, body, bytes', async () => {
    const r = await get(new FetchTransport(), `http://127.0.0.1:${port}/`, { 'User-Agent': 'YuzuBot/test' }, 2, 5);
    assert.equal(r.status, 200);
    assert.equal(r.headers['x-test'], 'yes');
    assert.equal(r.body, '{"ok":true}');
    assert.ok(/** @type {any} */ (r).bytes instanceof Uint8Array);
    assert.equal(got[got.length - 1].headers['user-agent'], 'YuzuBot/test');
  });

  test('POST sends the body', async () => {
    const r = await post(new FetchTransport(), `http://127.0.0.1:${port}/p`, { 'Content-Type': 'application/json' }, '{"a":1}', 2, 5);
    assert.equal(r.status, 200);
    assert.equal(got[got.length - 1].body, '{"a":1}');
    assert.equal(/** @type {any} */ (r).bytes, undefined);
  });

  test('redirects are not followed (redirect: manual)', async () => {
    const n = got.length;
    const r = await get(new FetchTransport(), `http://127.0.0.1:${port}/redirect`, {}, 2, 5);
    assert.equal(r.status, 301);
    assert.equal(r.headers.location, '/elsewhere');
    assert.equal(got.length, n + 1);
  });

  test('maxBytes caps the decoded body', async () => {
    const r = await get(new FetchTransport(), `http://127.0.0.1:${port}/big`, {}, 2, 5, 1234);
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 1234);
    const p = await send(new FetchTransport(), 'POST', `http://127.0.0.1:${port}/big`, {}, '', 2, 5, { maxBytes: 99 });
    assert.equal(p.body.length, 99);
    const g = await get(new FetchTransport(), `http://127.0.0.1:${port}/gzip`, {}, 2, 5);
    assert.equal(g.body, 'decoded by fetch');
  });

  test('the total timeout applies (timedOut)', async () => {
    const r = await send(new FetchTransport(), 'GET', `http://127.0.0.1:${port}/slow`, {}, null, 1, 0.3);
    assert.equal(r.status, 0);
    assert.equal(r.timedOut, true);
  });

  test('http and https only', async () => {
    assert.equal((await get(new FetchTransport(), 'file:///etc/passwd', {}, 2, 5)).error, 'cURL error 1');
  });
});

describe('dohResolver', () => {
  /**
   * @param {Record<string, unknown>} answers "name type" → JSON body (or a number: HTTP status)
   * @param {string[]} [asked]
   * @returns {typeof fetch}
   */
  const fakeFetch = (answers, asked = []) => /** @type {typeof fetch} */ (async (input, init) => {
    const url = new URL(String(input));
    asked.push(url.href + ' ' + new Headers(init?.headers).get('accept'));
    const key = url.searchParams.get('name') + ' ' + url.searchParams.get('type');
    const a = answers[key];
    if (typeof a === 'number') {
      return new Response('', { status: a });
    }
    if (a === 'throw') {
      throw new TypeError('network');
    }
    return new Response(JSON.stringify(a ?? { Status: 3 }), { headers: { 'content-type': 'application/dns-json' } });
  });

  test('A then AAAA from the JSON API; CNAMEs and junk skipped; duplicates removed', async () => {
    /** @type {string[]} */
    const asked = [];
    const resolve = dohResolver({
      fetch: fakeFetch({
        'shop.example.com A': { Status: 0, Answer: [{ type: 5, data: 'cdn.example.net.' }, { type: 1, data: '203.0.113.9' }, { type: 1, data: '203.0.113.9' }, { type: 1, data: 'nope' }] },
        'shop.example.com AAAA': { Status: 0, Answer: [{ type: 28, data: '2001:DB8::1' }] },
      }, asked),
    });
    assert.deepEqual(await resolve('Shop.Example.com.'), ['203.0.113.9', '2001:db8::1']);
    assert.ok(asked.includes('https://cloudflare-dns.com/dns-query?name=shop.example.com&type=A application/dns-json'));
    assert.ok(asked.includes('https://cloudflare-dns.com/dns-query?name=shop.example.com&type=AAAA application/dns-json'));
  });

  test('literals and localhost never leave the Worker; failures give []', async () => {
    /** @type {string[]} */
    const asked = [];
    const resolve = dohResolver({ fetch: fakeFetch({ 'down.example A': 503, 'down.example AAAA': 'throw', 'nx.example A': { Status: 3 } }, asked) });
    assert.deepEqual(await resolve('10.0.0.1'), ['10.0.0.1']);
    assert.deepEqual(await resolve('::1'), []);
    assert.deepEqual(await resolve('localhost'), ['127.0.0.1']);
    assert.deepEqual(await resolve('a b'), []);
    assert.equal(asked.length, 0);
    assert.deepEqual(await resolve('down.example'), []);
    assert.deepEqual(await resolve('nx.example'), []);
  });

  test('a slow DoH answer times out (3 s by default; here 50 ms)', async () => {
    const resolve = dohResolver({
      timeoutMs: 50,
      fetch: /** @type {typeof fetch} */ ((_input, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })),
    });
    const started = Date.now();
    assert.deepEqual(await resolve('slow.example'), []);
    assert.ok(Date.now() - started < 1000);
  });
});

describe('assetsResources', () => {
  test('reads through env.ASSETS with checked paths', async () => {
    /** @type {string[]} */
    const asked = [];
    const r = assetsResources({
      async fetch(input) {
        const url = input instanceof Request ? input.url : String(input);
        asked.push(url);
        return url.endsWith('/providers.json') ? new Response('{"groq":{}}') : new Response('', { status: 404 });
      },
    });
    assert.equal(await r.text('providers.json'), '{"groq":{}}');
    assert.equal(await r.bytes('missing.json'), null);
    await assert.rejects(() => r.text('../secret.json'));
    assert.deepEqual(asked, ['https://assets.invalid/providers.json', 'https://assets.invalid/missing.json']);
    assert.equal(await assetsResources(undefined).text('providers.json'), null);
  });
});

describe('cloudflareMailer', () => {
  test('builds an RFC 5322 plain-text message and sends an EmailMessage', async () => {
    /** @type {{ from: string, to: string, raw: string }[]} */
    const sent = [];
    class FakeEmailMessage {
      /** @param {string} from @param {string} to @param {string} raw */
      constructor(from, to, raw) {
        Object.assign(this, { from, to, raw });
      }
    }
    const mailer = cloudflareMailer({ async send(m) { sent.push(/** @type {any} */ (m)); } }, {
      from: 'fallback@example.ae',
      EmailMessage: FakeEmailMessage,
      now: () => Date.UTC(2026, 11, 9, 10, 0, 0),
      randomBytes: (n) => new Uint8Array(n).fill(0xab),
    });
    const ok = await mailer('owner@example.ae', 'عميل جديد\r\nBcc: x@evil.test', 'Line 1\nسطر 2', {
      'Content-Type': 'text/plain; charset=UTF-8', 'X-Mailer': 'Yuzu', From: 'yuzu@example.ae',
    });
    assert.equal(ok, true);
    assert.equal(sent.length, 1);
    const { from, to, raw } = sent[0];
    assert.equal(from, 'yuzu@example.ae');
    assert.equal(to, 'owner@example.ae');
    assert.match(raw, /^From: yuzu@example\.ae\r\n/);
    assert.match(raw, /\r\nTo: owner@example\.ae\r\n/);
    assert.match(raw, /\r\nSubject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=/);
    assert.match(raw, /\r\nDate: Wed, 09 Dec 2026 10:00:00 \+0000\r\n/);
    assert.match(raw, /\r\nMessage-ID: <abababababababababababababababab@example\.ae>\r\n/);
    assert.match(raw, /\r\nMIME-Version: 1\.0\r\nContent-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n/);
    assert.match(raw, /\r\nX-Mailer: Yuzu\r\n/);
    assert.doesNotMatch(raw, /\r\nBcc:/);
    const body = raw.split('\r\n\r\n')[1].replace(/\r\n/g, '');
    assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'Line 1\r\nسطر 2');
    const subject = /Subject: ((?:=\?UTF-8\?B\?[^?]+\?=(?:\r\n )?)+)/.exec(raw)?.[1] ?? '';
    const decoded = [...subject.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8')).join('');
    assert.equal(decoded, 'عميل جديد Bcc: x@evil.test');
  });

  test('encoded words stay within 75 characters; ASCII is unchanged', () => {
    assert.equal(encodeHeaderValue('Plain subject'), 'Plain subject');
    const long = encodeHeaderValue('ملخص الميزانية '.repeat(10));
    for (const word of long.split('\r\n ')) {
      assert.ok(word.length <= 75, word);
    }
  });

  test('no sender: false and a hint; a failing send: false', async () => {
    /** @type {string[]} */
    const logs = [];
    const noFrom = cloudflareMailer({ async send() {} }, { from: '', log: (_l, m) => logs.push(m), EmailMessage: class {} });
    assert.equal(await noFrom('a@example.ae', 'S', 'B', {}), false);
    const failing = cloudflareMailer({ async send() { throw new Error('not verified'); } }, { from: 'y@example.ae', log: (_l, m) => logs.push(m), EmailMessage: class {} });
    assert.equal(await failing('a@example.ae', 'S', 'B'), false);
    assert.equal(logs.length, 2);
    assert.doesNotMatch(logs.join(' '), /not verified/);
    assert.throws(() => cloudflareMailer(/** @type {any} */ (null), { from: 'y@example.ae' }), TypeError);
  });

  test('buildRawEmail folds the base64 body at 76 characters', () => {
    const raw = buildRawEmail({ from: 'a@b.c', to: 'd@e.f', subject: 's', body: 'x'.repeat(500), date: 0, messageId: '<1@b.c>' });
    for (const line of raw.split('\r\n\r\n')[1].split('\r\n')) {
      assert.ok(line.length <= 76);
    }
  });
});

describe('workerRuntime and createWorker (in Node, stand-in app)', () => {
  test('the Worker runtime: no pinning, no private egress, env strings without YUZU_DEV', () => {
    const rt = workerRuntime({ env: { YUZU_DEV: '1', YUZU_GROQ_KEY: 'gsk_x', DB: {}, N: 3 } });
    assert.equal(rt.name, 'worker');
    assert.deepEqual(rt.capabilities, { pinning: false, privateEgress: false });
    assert.deepEqual({ ...rt.env }, { YUZU_GROQ_KEY: 'gsk_x' });
    assert.ok(rt.transport instanceof FetchTransport);
    assert.equal(Object.isFrozen(workerEnvStrings({})), true);
  });

  /**
   * @returns {{ create: (o: Record<string, any>) => any, made: Record<string, any>[], calls: any[], apps: any[] }}
   */
  function standIn() {
    /** @type {Record<string, any>[]} */
    const made = [];
    /** @type {any[]} */
    const calls = [];
    /** @type {any[]} */
    const apps = [];
    return {
      made,
      calls,
      apps,
      create(o) {
        made.push(o);
        const app = {
          installs: 0,
          async install() {
            app.installs++;
            return 5;
          },
          async scheduled(/** @type {unknown} */ opts) {
            calls.push(['scheduled', opts]);
            return {};
          },
          async handle(/** @type {Request} */ request, /** @type {any} */ info) {
            calls.push(['handle', new URL(request.url).pathname, info]);
            if (new URL(request.url).pathname === '/yuzu/throw') {
              throw new RangeError('detail');
            }
            return new Response('ok');
          },
        };
        apps.push(app);
        return app;
      },
    };
  }

  const fakeDb = { prepare() { return {}; }, async batch() { return []; } };

  test('a missing or short secret answers 500 with a plain-text hint and nothing else', async () => {
    const s = standIn();
    const worker = createWorker({ createYuzu: s.create });
    const r = await worker.fetch(new Request('https://example.ae/yuzu/health'), { YUZU_SECRET: 'short', DB: fakeDb });
    assert.equal(r.status, 500);
    assert.match(r.headers.get('content-type') ?? '', /^text\/plain/);
    assert.match(await r.text(), /YUZU_SECRET/);
    const noDb = await worker.fetch(new Request('https://example.ae/yuzu/health'), { YUZU_SECRET: TEST_SECRET });
    assert.match(await noDb.text(), /D1/);
    assert.equal(s.made.length, 0);
  });

  test('env → options (16.4): config layering, paths, prefix, dev off, mailer, country source', async () => {
    const s = standIn();
    const worker = createWorker({
      createYuzu: s.create,
      config: (env) => ({ site: { name: env.YUZU_SITE_NAME }, assistant: { name: 'Bot' } }),
      options: () => ({ onLead: 'kept' }),
    });
    const env = {
      YUZU_SECRET: TEST_SECRET, DB: fakeDb, YUZU_DEV: '1', YUZU_TABLE_PREFIX: 'cf_',
      YUZU_SITE_URL: 'https://acme.ae', YUZU_SITE_NAME: '', YUZU_CONFIG: '{"limits":{"per_hour":5},"site":{"name":"From JSON"}}',
      YUZU_PUBLIC_PATH: '/chat/', MAIL: { async send() {} }, YUZU_MAIL_FROM: 'yuzu@acme.ae',
    };
    const r = await worker.fetch(new Request('https://acme.ae/chat/health', { headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env);
    assert.equal(await r.text(), 'ok');
    const o = s.made[0];
    assert.equal(o.secret, TEST_SECRET);
    assert.equal(o.dev, false);
    assert.equal(o.database.prefix, 'cf_');
    assert.equal(o.runtime.env.YUZU_DEV, undefined);
    assert.deepEqual(o.config, { limits: { per_hour: 5 }, site: { name: 'From JSON', url: 'https://acme.ae' }, assistant: { name: 'Bot' } });
    assert.equal(o.publicPath, '/chat/');
    assert.equal(o.adminPath, '/yuzu-admin/');
    assert.equal(typeof o.mailer, 'function');
    assert.equal(o.mailFrom, 'yuzu@acme.ae');
    assert.equal(o.onLead, 'kept');
    assert.equal(o.country({ country: 'AE' }), 'AE');
    assert.deepEqual(s.calls[0], ['handle', '/chat/health', { ip: '203.0.113.9', https: true, country: null }]);
  });

  test('one app per env object; install once per isolate; a throw is the generic 500', async () => {
    const s = standIn();
    const worker = createWorker({ createYuzu: s.create });
    const env = { YUZU_SECRET: TEST_SECRET, DB: fakeDb };
    await worker.fetch(new Request('https://a.ae/yuzu/x'), env);
    await worker.fetch(new Request('https://a.ae/yuzu/y'), env);
    assert.equal(s.made.length, 1);
    assert.equal(s.apps[0].installs, 1);
    const r = await worker.fetch(new Request('https://a.ae/yuzu/throw'), env);
    assert.equal(r.status, 500);
    const body = await r.json();
    assert.deepEqual(body, { ok: false, error: 'server_error', message: 'Something went wrong. Please try again.' });
    await worker.fetch(new Request('https://a.ae/yuzu/x'), { ...env });
    assert.equal(s.made.length, 2);
  });

  test('a forged or missing CF-Connecting-IP never becomes a strange address', async () => {
    const s = standIn();
    const worker = createWorker({ createYuzu: s.create });
    const env = { YUZU_SECRET: TEST_SECRET, DB: fakeDb };
    await worker.fetch(new Request('https://a.ae/yuzu/x'), env);
    await worker.fetch(new Request('https://a.ae/yuzu/x', { headers: { 'CF-Connecting-IP': '<script>' } }), env);
    assert.equal(s.calls[0][2].ip, '0.0.0.0');
    assert.equal(s.calls[1][2].ip, '0.0.0.0');
  });

  test('scheduled(): */5 runs crawl steps without clean-up; the daily trigger the full run; waitUntil used', async () => {
    const s = standIn();
    const worker = createWorker({ createYuzu: s.create });
    const env = { YUZU_SECRET: TEST_SECRET, DB: fakeDb };
    /** @type {Promise<unknown>[]} */
    const waited = [];
    const ctx = { waitUntil: (/** @type {Promise<unknown>} */ p) => waited.push(p) };
    await worker.scheduled({ cron: '*/5 * * * *' }, env, ctx);
    await worker.scheduled({ cron: '17 3 * * *' }, env, ctx);
    assert.equal(waited.length, 2);
    assert.deepEqual(s.calls.map((c) => c[1]), [{ budgetSeconds: 25, crawl: true, cleanup: false }, { budgetSeconds: 25 }]);
  });

  test('d1 is re-exported from ./worker', () => {
    assert.equal(typeof d1, 'function');
  });
});

describe('the Worker entry in workerd (Miniflare) with a local D1', () => {
  /** @type {any} */
  let mf;
  const modulesRoot = REPO_ROOT; // node_modules (htmlparser2) sits at the repo root

  /**
   * @param {string} entry file under test/
   * @param {Record<string, string>} [bindings]
   */
  async function start(entry, bindings = {}) {
    const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
    const modules = workerModules(fileURLToPath(new URL('./' + entry, import.meta.url)));
    return new Miniflare(convertV4MiniflareOptions(/** @type {any} */ ({
      modules,
      modulesRoot,
      compatibilityDate: '2026-12-01',
      bindings: { YUZU_SECRET: TEST_SECRET, YUZU_DEV: '1', YUZU_SITE_NAME: 'Acme', ...bindings },
      d1Databases: { DB: 'yuzu-worker-test-' + Date.now() },
      serviceBindings: {
        // stands in for the static-assets binding: the package's resources/ folder
        ASSETS: async (/** @type {Request} */ req) => {
          const path = new URL(req.url).pathname.slice(1);
          if (!/^[a-z0-9_\-/]+\.[a-z0-9]+$/.test(path) || path.includes('..')) {
            return new Response('', { status: 404 });
          }
          try {
            return new Response(await readFile(fileURLToPath(new URL('../resources/' + path, import.meta.url))));
          } catch {
            return new Response('', { status: 404 });
          }
        },
      },
    })));
  }

  before(async () => {
    mf = await start('worker-entry.js');
  });
  after(async () => {
    await mf?.dispose();
  });

  test('install() migrates D1 once; runtime, env, IP, country and headers reach the app', async () => {
    const r = await mf.dispatchFetch('https://acme.ae/yuzu/state', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.9', Origin: 'https://acme.ae', 'Sec-Fetch-Site': 'same-origin', Cookie: 'a=1; b=2', 'X-Yuzu-CSRF': 'tok' },
      body: 'x'.repeat(100_000),
      cf: { country: 'ae' },
    });
    assert.equal(r.status, 200);
    const s = await r.json();
    assert.equal(s.schema, 5);
    assert.ok(s.tables.includes('yuzu_settings'));
    assert.equal(s.installs, 1);
    assert.deepEqual(s.info, { ip: '203.0.113.9', https: true, country: 'AE' });
    assert.equal(s.hostCountry, 'AE');
    assert.equal(s.dev, false);
    assert.equal(s.envDev, null);
    assert.deepEqual(s.capabilities, { pinning: false, privateEgress: false });
    assert.equal(s.runtime, 'worker');
    assert.deepEqual(s.site, { name: 'Acme' });
    assert.equal(s.providers, true);
    assert.deepEqual(s.headers, { origin: 'https://acme.ae', cookie: 'a=1; b=2', csrf: 'tok', site: 'same-origin' });
    assert.equal(s.bodyLength, 65536);
    const again = await (await mf.dispatchFetch('https://acme.ae/yuzu/state')).json();
    assert.equal(again.installs, 1);
  });

  test('Set-Cookie headers stay separate, with their flags', async () => {
    const r = await mf.dispatchFetch('https://acme.ae/yuzu-admin/api/login', { method: 'POST' });
    assert.deepEqual(r.headers.getSetCookie(), [
      'yuzu_admin=abc; Path=/yuzu-admin/; HttpOnly; SameSite=Strict; Secure',
      'yuzu_csrf=xyz; Path=/yuzu-admin/; SameSite=Strict',
    ]);
  });

  test('a throw is the generic 500 without details', async () => {
    const r = await mf.dispatchFetch('https://acme.ae/yuzu-admin/throw');
    assert.equal(r.status, 500);
    const body = await r.text();
    assert.doesNotMatch(body, /detail/);
    assert.equal(JSON.parse(body).message, 'Something went wrong on the server. Try again.');
  });

  test('Cron Triggers reach scheduled()', async () => {
    const worker = await mf.getWorker();
    await worker.scheduled({ cron: '*/5 * * * *' });
    const s = await (await mf.dispatchFetch('https://acme.ae/yuzu/state')).json();
    assert.deepEqual(s.scheduled, [{ budgetSeconds: 25, crawl: true, cleanup: false }]);
  });

  test('without a secret every request answers the setup hint', async () => {
    const bare = await start('worker-entry.js', { YUZU_SECRET: '' });
    try {
      const r = await bare.dispatchFetch('https://acme.ae/yuzu/state');
      assert.equal(r.status, 500);
      assert.match(await r.text(), /wrangler secret put YUZU_SECRET/);
    } finally {
      await bare.dispose();
    }
  });

  const realEntry = existsSync(fileURLToPath(new URL('../src/app.js', import.meta.url)));
  test('the real createYuzu in workerd: /health and the admin session', { skip: realEntry ? false : 'src/app.js (package N5) is not there yet' }, async () => {
    const real = await start('worker-entry-real.js', { YUZU_SITE_URL: 'https://acme.ae' });
    try {
      const health = await real.dispatchFetch('https://acme.ae/yuzu/health');
      assert.equal(health.status, 200);
      const h = await health.json();
      assert.equal(h.ok, true);
      if (existsSync(fileURLToPath(new URL('../src/admin/admin-api.js', import.meta.url)))) { // N6
        const session = await real.dispatchFetch('https://acme.ae/yuzu-admin/api/session');
        assert.equal(session.status, 200);
        assert.equal((await session.json()).setup_needed, true);
      }
      const big = await real.dispatchFetch('https://acme.ae/yuzu/chat', { method: 'POST', headers: { Origin: 'https://acme.ae', 'Content-Type': 'application/json' }, body: '{' + 'a'.repeat(1_048_576) });
      assert.equal(big.status, 400);
      assert.equal((await big.json()).error, 'invalid');
    } finally {
      await real.dispose();
    }
  });
});

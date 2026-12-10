// @ts-check
// The host adapters (spec/v0.3.md 14.2–14.5, 19 items 30, 31, 39): node:http, Express, Fastify
// and Next.js route handlers, each with a real server on an ephemeral port (Next: route handlers
// called with Web Requests, as Next.js does; `next` itself is not installed). Each one is checked
// for routing, the client address rules, header pass-through, the 64 KiB cut, Set-Cookie,
// HEAD and the generic 500. They run against a stand-in app (test/n7-support.js) and, once
// package N5's createYuzu exists, against the real one.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import Fastify from 'fastify';
import { createRequestListener, serve } from '../src/adapters/http.js';
import { yuzuExpress } from '../src/adapters/express.js';
import { yuzuFastify } from '../src/adapters/fastify.js';
import { yuzuRoute, yuzuCron } from '../src/adapters/next.js';
import { clientInfo, proxyTrust, normalisePath } from '../src/adapters/common.js';
import { fakeApp, rawRequest, bigBody } from './n7-support.js';
import { TEST_SECRET } from './support.js';

const BROWSER_HEADERS = {
  Origin: 'https://acme.ae',
  'Sec-Fetch-Site': 'same-origin',
  Cookie: ['yuzu_admin=abc.def', 'other=1'],
  'X-Yuzu-CSRF': 'csrf-token-1',
  'Content-Type': 'application/json',
};

/**
 * Starts a host with the adapter in front of `app`; returns the port and a stop function.
 * @typedef {{ port: number, stop: () => Promise<void> }} Host
 * @typedef {(app: any, opts?: Record<string, any>) => Promise<Host>} HostFactory
 */

/** @param {http.Server} server */
function listen(server) {
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(/** @type {import('node:net').AddressInfo} */ (server.address()).port)));
}
/** @param {http.Server} server */
function stopServer(server) {
  server.closeAllConnections();
  return new Promise((r) => server.close(() => r(undefined)));
}

/** @type {Record<'http'|'express'|'fastify', HostFactory>} */
const hosts = {
  async http(app, opts = {}) {
    const server = http.createServer(createRequestListener(app, {
      ...opts,
      fallthrough: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('host page');
      },
    }));
    const port = await listen(server);
    return { port: Number(port), stop: () => stopServer(server) };
  },
  async express(app, opts = {}) {
    const host = express();
    if (opts.trustProxy !== undefined) {
      host.set('trust proxy', opts.trustProxy);
    }
    if (opts.parserFirst) {
      host.use(express.json());
    }
    host.use(yuzuExpress(app));
    host.use(express.json());
    host.post('/api/echo', (req, res) => {
      res.json({ host: true, body: req.body });
    });
    host.get('/{*rest}', (_req, res) => {
      res.type('text/plain').send('host page');
    });
    const server = http.createServer(host);
    const port = await listen(server);
    return { port: Number(port), stop: () => stopServer(server) };
  },
  async fastify(app, opts = {}) {
    const host = Fastify({ trustProxy: opts.trustProxy ?? false });
    await host.register(yuzuFastify, { yuzu: app });
    host.post('/api/echo', async (req) => ({ host: true, body: req.body }));
    host.get('/*', async (_req, reply) => reply.type('text/plain').send('host page'));
    await host.listen({ port: 0, host: '127.0.0.1' });
    const addr = /** @type {import('node:net').AddressInfo} */ (host.server.address());
    return { port: addr.port, stop: () => host.close() };
  },
};

for (const [name, start] of /** @type {[keyof typeof hosts, HostFactory][]} */ (Object.entries(hosts))) {
  describe(`${name} adapter`, () => {
    const app = fakeApp();
    /** @type {Host} */
    let h;
    before(async () => {
      h = await start(app);
    });
    after(() => h.stop());

    test('routes publicPath, adminPath and the bare admin path to Yuzu; the rest stays the host\'s', async () => {
      const pub = await rawRequest(h.port, { path: '/yuzu/health' });
      assert.equal(pub.status, 200);
      assert.equal(JSON.parse(pub.body).path, '/health');
      const adm = await rawRequest(h.port, { path: '/yuzu-admin/api/session' });
      assert.equal(JSON.parse(adm.body).path, '/api/session');
      const bare = await rawRequest(h.port, { path: '/yuzu-admin' });
      assert.equal(bare.status, 301);
      assert.equal(bare.headers.location, '/yuzu-admin/');
      const other = await rawRequest(h.port, { path: '/about' });
      assert.equal(other.body, 'host page');
      const lookalike = await rawRequest(h.port, { path: '/yuzu-other/x' });
      assert.equal(lookalike.body, 'host page');
    });

    test('install() runs once for all requests', () => {
      assert.equal(app.installs, 1);
    });

    test('the client address is the socket\'s; X-Forwarded-For is ignored by default', async () => {
      const r = await rawRequest(h.port, { path: '/yuzu/ip', headers: { 'X-Forwarded-For': '198.51.100.7', 'X-Real-IP': '198.51.100.8' } });
      assert.equal(JSON.parse(r.body).ip, '127.0.0.1');
      assert.equal(JSON.parse(r.body).https, false);
    });

    test('headers pass through exactly: Origin, Sec-Fetch-Site, Cookie, X-Yuzu-CSRF', async () => {
      await rawRequest(h.port, { method: 'POST', path: '/yuzu-admin/api/x', headers: BROWSER_HEADERS, body: '{"a":1}' });
      const seen = app.seen[app.seen.length - 1];
      assert.equal(seen.headers.origin, 'https://acme.ae');
      assert.equal(seen.headers['sec-fetch-site'], 'same-origin');
      assert.equal(seen.headers.cookie, 'yuzu_admin=abc.def; other=1');
      assert.equal(seen.headers['x-yuzu-csrf'], 'csrf-token-1');
      assert.equal(seen.headers.host, `127.0.0.1:${h.port}`);
      assert.equal(seen.json, true);
    });

    test('Set-Cookie: each cookie a separate header with its flags', async () => {
      const r = await rawRequest(h.port, { method: 'POST', path: '/yuzu-admin/api/login', headers: BROWSER_HEADERS, body: '{}' });
      assert.deepEqual(r.setCookies, [
        'yuzu_admin=abc.def; Path=/yuzu-admin/; HttpOnly; SameSite=Strict; Secure',
        'yuzu_csrf=xyz; Path=/yuzu-admin/; SameSite=Strict',
      ]);
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
    });

    test('the body is cut at 64 KiB: a 1 MB body reaches Yuzu as 65,536 bytes, not JSON', async () => {
      const r = await rawRequest(h.port, { method: 'POST', path: '/yuzu/chat', headers: { 'Content-Type': 'application/json' }, body: bigBody(1_048_576) });
      assert.equal(r.status, 200);
      const seen = app.seen[app.seen.length - 1];
      assert.equal(seen.bodyLength, 65536);
      assert.equal(seen.json, false);
      assert.notEqual(r.headers.connection, 'close'); // the rest was read and dropped: the connection stays usable
    });

    test('a 32 MB body is not buffered (memory stays flat)', async () => {
      global.gc?.();
      const before = process.memoryUsage().arrayBuffers;
      const r = await rawRequest(h.port, { method: 'POST', path: '/yuzu/chat', headers: { 'Content-Type': 'text/plain' }, body: bigBody(32 * 1_048_576) });
      assert.equal(r.status, 200);
      assert.equal(app.seen[app.seen.length - 1].bodyLength, 65536);
      const grew = process.memoryUsage().arrayBuffers - before;
      assert.ok(grew < 16 * 1_048_576, `arrayBuffers grew by ${grew}`);
    });

    test('HEAD: the GET\'s headers, no body', async () => {
      const r = await rawRequest(h.port, { method: 'HEAD', path: '/yuzu/widget.js' });
      assert.equal(r.status, 200);
      assert.equal(r.headers['x-yuzu-echo'], '/widget.js');
      assert.equal(r.body, '');
    });

    test('a throw is the generic 500 (no details); the log has the class only', async () => {
      const r = await rawRequest(h.port, { path: '/yuzu/throw' });
      assert.equal(r.status, 500);
      assert.deepEqual(JSON.parse(r.body), { ok: false, error: 'server_error', message: 'Something went wrong. Please try again.' });
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.ok(app.logs.some((l) => l.message.includes('RangeError')));
      assert.ok(!app.logs.some((l) => l.message.includes('secret detail')));
    });

    test('query strings and encoded paths reach Yuzu as sent', async () => {
      await rawRequest(h.port, { path: '/yuzu/x%20y/a?b=1&c[]=2' });
      const seen = app.seen[app.seen.length - 1];
      assert.equal(seen.path, '/x%20y/a');
      assert.match(seen.url, /\?b=1&c\[\]=2$/);
    });

    test('the host\'s own JSON routes keep working', async () => {
      const r = await rawRequest(h.port, { method: 'POST', path: '/api/echo', headers: { 'Content-Type': 'application/json' }, body: '{"x":1}' });
      if (name === 'http') {
        assert.equal(r.body, 'host page');
      } else {
        assert.deepEqual(JSON.parse(r.body), { host: true, body: { x: 1 } });
      }
    });
  });
}

describe('client address behind a proxy', () => {
  test('http: trustProxy true takes the right-most X-Forwarded-For hop and X-Forwarded-Proto', async () => {
    const app = fakeApp();
    const h = await hosts.http(app, { trustProxy: true });
    try {
      const r = await rawRequest(h.port, { path: '/yuzu/ip', headers: { 'X-Forwarded-For': '6.6.6.6, 203.0.113.9', 'X-Forwarded-Proto': 'https' } });
      assert.deepEqual([JSON.parse(r.body).ip, JSON.parse(r.body).https], ['203.0.113.9', true]);
    } finally {
      await h.stop();
    }
  });

  test('http: a proxy list skips trusted hops from the right; an untrusted peer is never believed', async () => {
    const app = fakeApp();
    const trusted = await hosts.http(app, { trustProxy: ['127.0.0.1', '10.0.0.0/8'] });
    const untrusted = await hosts.http(app, { trustProxy: ['10.0.0.0/8'] });
    try {
      const a = await rawRequest(trusted.port, { path: '/yuzu/ip', headers: { 'X-Forwarded-For': '6.6.6.6, 203.0.113.9, 10.1.2.3' } });
      assert.equal(JSON.parse(a.body).ip, '203.0.113.9');
      const b = await rawRequest(untrusted.port, { path: '/yuzu/ip', headers: { 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Proto': 'https' } });
      assert.deepEqual([JSON.parse(b.body).ip, JSON.parse(b.body).https], ['127.0.0.1', false]);
    } finally {
      await trusted.stop();
      await untrusted.stop();
    }
  });

  test('http: ipHeader reads a header the proxy sets; garbage falls back to the socket', async () => {
    const app = fakeApp();
    const h = await hosts.http(app, { ipHeader: 'cf-connecting-ip' });
    try {
      const a = await rawRequest(h.port, { path: '/yuzu/ip', headers: { 'CF-Connecting-IP': ' 2001:db8::7 ' } });
      assert.equal(JSON.parse(a.body).ip, '2001:db8::7');
      const b = await rawRequest(h.port, { path: '/yuzu/ip', headers: { 'CF-Connecting-IP': 'not-an-ip' } });
      assert.equal(JSON.parse(b.body).ip, '127.0.0.1');
    } finally {
      await h.stop();
    }
  });

  test('http: an invalid trustProxy entry throws (never silently trusts everyone)', () => {
    assert.throws(() => createRequestListener(fakeApp(), { trustProxy: ['10.0.0.0/33'] }), TypeError);
    assert.throws(() => createRequestListener(fakeApp(), { trustProxy: ['proxy.local'] }), TypeError);
  });

  test('express: req.ip follows Express\'s trust proxy setting', async () => {
    const app = fakeApp();
    const h = await hosts.express(app, { trustProxy: 'loopback' });
    try {
      const r = await rawRequest(h.port, { path: '/yuzu/ip', headers: { 'X-Forwarded-For': '6.6.6.6, 203.0.113.9', 'X-Forwarded-Proto': 'https' } });
      assert.deepEqual([JSON.parse(r.body).ip, JSON.parse(r.body).https], ['203.0.113.9', true]);
    } finally {
      await h.stop();
    }
  });

  test('fastify: request.ip follows Fastify\'s trustProxy', async () => {
    const app = fakeApp();
    const h = await hosts.fastify(app, { trustProxy: '127.0.0.1' });
    try {
      const r = await rawRequest(h.port, { path: '/yuzu/ip', headers: { 'X-Forwarded-For': '6.6.6.6, 203.0.113.9', 'X-Forwarded-Proto': 'https' } });
      assert.deepEqual([JSON.parse(r.body).ip, JSON.parse(r.body).https], ['203.0.113.9', true]);
    } finally {
      await h.stop();
    }
  });

  test('clientInfo and proxyTrust units', () => {
    const headers = { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' };
    assert.equal(clientInfo({ socketIp: '::ffff:10.0.0.2', encrypted: false, headers }, { trustProxy: ['10.0.0.0/8'] }).ip, '2.2.2.2');
    assert.equal(clientInfo({ socketIp: '10.0.0.2', encrypted: false, headers }, {}).ip, '10.0.0.2');
    assert.equal(clientInfo({ socketIp: '10.0.0.2', encrypted: false, headers: { 'x-forwarded-for': 'junk' } }, { trustProxy: true }).ip, '10.0.0.2');
    assert.equal(proxyTrust(['fd00::/8']).peer('fd12::1'), true);
    assert.equal(proxyTrust(['fd00::/8']).peer('fe80::1'), false);
    assert.equal(normalisePath('chat', '/yuzu/'), '/chat/');
  });
});

describe('express: a body parser mounted first', () => {
  test('req.body is re-serialised and a warning is logged once', async () => {
    const app = fakeApp();
    const h = await hosts.express(app, { parserFirst: true });
    try {
      await rawRequest(h.port, { method: 'POST', path: '/yuzu/chat', headers: { 'Content-Type': 'application/json' }, body: '{"message":"hi"}' });
      await rawRequest(h.port, { method: 'POST', path: '/yuzu/chat', headers: { 'Content-Type': 'application/json' }, body: '{"message":"again"}' });
      assert.equal(app.seen[0].json, true);
      assert.equal(app.seen[0].bodyLength, '{"message":"hi"}'.length);
      assert.equal(app.logs.filter((l) => l.message.includes('mount yuzuExpress() before express.json()')).length, 1);
    } finally {
      await h.stop();
    }
  });
});

describe('serve()', () => {
  test('listens, answers, closes; no scheduler timer of its own', async () => {
    const app = fakeApp();
    const s = await serve(app, { port: 0, host: '127.0.0.1' });
    try {
      assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
      const r = await rawRequest(s.port, { path: '/yuzu/health' });
      assert.equal(r.status, 200);
      const other = await rawRequest(s.port, { path: '/elsewhere' });
      assert.equal(other.status, 404);
      assert.deepEqual(app.scheduledCalls, []);
    } finally {
      await s.close();
    }
    assert.equal(s.server.listening, false);
  });
});

describe('Next.js route handlers', () => {
  test('yuzuRoute: ip option, https from the URL, headers and cookies, body cut', async () => {
    const app = fakeApp();
    const { GET, POST, HEAD } = yuzuRoute(app, { ip: (req) => req.headers.get('x-real-ip') });
    const r = await POST(new Request('https://acme.ae/yuzu-admin/api/login', {
      method: 'POST',
      headers: { 'X-Real-IP': '203.0.113.9', Origin: 'https://acme.ae', 'Sec-Fetch-Site': 'same-origin', Cookie: 'a=1; b=2', 'X-Yuzu-CSRF': 't' },
      body: '{"password":"x"}',
    }));
    assert.equal(r.status, 200);
    assert.equal(r.headers.getSetCookie().length, 2);
    assert.match(r.headers.getSetCookie()[0], /HttpOnly; SameSite=Strict; Secure$/);
    const seen = app.seen[0];
    assert.deepEqual(seen.info, { ip: '203.0.113.9', https: true });
    assert.deepEqual([seen.headers.origin, seen.headers['sec-fetch-site'], seen.headers.cookie, seen.headers['x-yuzu-csrf']], ['https://acme.ae', 'same-origin', 'a=1; b=2', 't']);

    await POST(new Request('http://acme.ae/yuzu/chat', { method: 'POST', body: 'x'.repeat(1_048_576) }));
    assert.equal(app.seen[1].bodyLength, 65536);
    assert.equal(app.seen[1].info.https, false);

    const head = await HEAD(new Request('https://acme.ae/yuzu/widget.js', { method: 'HEAD' }));
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal((await GET(new Request('https://acme.ae/yuzu/throw'))).status, 500);
    assert.equal(app.installs, 1);
  });

  test('yuzuRoute: an invalid ip falls back to 0.0.0.0; no ip off Vercel warns once; VERCEL=1 reads x-real-ip', async () => {
    const app = fakeApp();
    const bad = yuzuRoute(app, { ip: () => 'nonsense' });
    await bad.GET(new Request('https://acme.ae/yuzu/ip'));
    assert.equal(app.seen[0].info.ip, '0.0.0.0');

    const saved = process.env.VERCEL;
    try {
      delete process.env.VERCEL;
      const none = yuzuRoute(app);
      await none.GET(new Request('https://acme.ae/yuzu/ip', { headers: { 'X-Real-IP': '203.0.113.9' } }));
      await none.GET(new Request('https://acme.ae/yuzu/ip'));
      assert.equal(app.seen[1].info.ip, '0.0.0.0');
      assert.equal(app.logs.filter((l) => l.message.includes('no `ip` option')).length, 1);

      process.env.VERCEL = '1';
      const vercel = yuzuRoute(app);
      await vercel.GET(new Request('https://acme.ae/yuzu/ip', { headers: { 'X-Real-IP': '203.0.113.9' } }));
      assert.equal(app.seen[3].info.ip, '203.0.113.9');
    } finally {
      if (saved === undefined) {
        delete process.env.VERCEL;
      } else {
        process.env.VERCEL = saved;
      }
    }
  });

  test('yuzuRoute: the handlers refuse the Edge runtime (no process.versions.node)', async () => {
    const { GET } = yuzuRoute(fakeApp(), { ip: () => '1.2.3.4' });
    const versions = process.versions;
    Object.defineProperty(process, 'versions', { value: {}, configurable: true });
    try {
      await assert.rejects(() => GET(new Request('https://acme.ae/yuzu/health')), /Node\.js runtime/);
    } finally {
      Object.defineProperty(process, 'versions', { value: versions, configurable: true });
    }
  });

  test('yuzuCron: Bearer secret checked; wrong, missing or unset secret never runs', async () => {
    const app = fakeApp();
    const { GET } = yuzuCron(app, { secret: 'cron-secret-0123456789', budgetSeconds: 40 });
    assert.equal((await GET(new Request('https://acme.ae/api/yuzu-cron'))).status, 401);
    assert.equal((await GET(new Request('https://acme.ae/api/yuzu-cron', { headers: { Authorization: 'Bearer wrong' } }))).status, 401);
    const ok = await GET(new Request('https://acme.ae/api/yuzu-cron', { headers: { Authorization: 'Bearer cron-secret-0123456789' } }));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.deepEqual(app.scheduledCalls, [{ budgetSeconds: 40, crawl: true }]);
    const unset = yuzuCron(app, { secret: undefined });
    assert.equal((await unset.GET(new Request('https://acme.ae/api/yuzu-cron', { headers: { Authorization: 'Bearer ' } }))).status, 401);
    assert.equal(app.scheduledCalls.length, 1);
  });
});

// ------------------------------------------------------------------------------------------
// The real createYuzu (package N5), once it exists

const hasApp = existsSync(fileURLToPath(new URL('../src/app.js', import.meta.url)));
// The admin API is package N6's; until it exists the admin routes answer 500
const hasAdmin = existsSync(fileURLToPath(new URL('../src/admin/admin-api.js', import.meta.url)));

describe('adapters with the real createYuzu', { skip: hasApp ? false : 'src/app.js (package N5) is not there yet' }, () => {
  /** @type {any} */
  let yuzu;
  /** @type {any} */
  let db;

  before(async () => {
    const { createYuzu } = await import(/** @type {string} */ ('../src/app.js'));
    const { sqlite } = await import('../src/runtime/node/sqlite.js');
    const { testRuntime, fileResources } = await import('./support.js');
    db = await sqlite(':memory:');
    yuzu = createYuzu({
      secret: TEST_SECRET,
      database: db,
      runtime: testRuntime({ resources: fileResources(), realSleep: true }),
      config: { site: { name: 'Acme', url: 'https://acme.ae' } },
    });
  });
  after(async () => {
    await yuzu?.close?.();
  });

  for (const [name, start] of /** @type {[keyof typeof hosts, HostFactory][]} */ (Object.entries(hosts))) {
    test(`${name}: health, admin session, origin rules and the body cut`, async () => {
      const h = await start(yuzu);
      try {
        const health = await rawRequest(h.port, { path: '/yuzu/health' });
        assert.equal(health.status, 200);
        assert.equal(JSON.parse(health.body).ok, true);
        if (hasAdmin) {
          const session = await rawRequest(h.port, { path: '/yuzu-admin/api/session' });
          assert.equal(session.status, 200);
          assert.equal(JSON.parse(session.body).setup_needed, true);
        }
        const big = await rawRequest(h.port, { method: 'POST', path: '/yuzu/chat', headers: { Origin: 'https://acme.ae', 'Content-Type': 'application/json' }, body: bigBody(1_048_576) });
        assert.equal(big.status, 400);
        assert.equal(JSON.parse(big.body).error, 'invalid');
      } finally {
        await h.stop();
      }
    });
  }

  test('next: health through yuzuRoute', async () => {
    const { GET } = yuzuRoute(yuzu, { ip: () => '203.0.113.9' });
    const r = await GET(new Request('https://acme.ae/yuzu/health'));
    assert.equal(r.status, 200);
  });
});

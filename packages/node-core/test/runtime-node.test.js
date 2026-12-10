// @ts-check
// The Node runtime (spec/v0.3.md 5.1, 5.2, 5.3, 12.2): NodeTransport against local http and https
// servers (pinning, connected-address check, SNI/Host, TLS verification, redirects, size caps,
// content decoding, timeouts), the resolver, resources, the logger and the SMTP mailer.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { NodeTransport, parsePins, nodeRuntime, nodeResolver, nodeResources, smtpMailer, prefixed, sqlite, mysql, postgres } from '../src/runtime/node/index.js';
import { get, post, send } from '../src/http/transport.js';
import { selfSignedCert } from './n7-support.js';

/**
 * @param {http.RequestListener} handler
 * @returns {Promise<{ server: http.Server, port: number, connections: () => number }>}
 */
async function httpServer(handler) {
  let connections = 0;
  const server = http.createServer(handler);
  server.on('connection', () => connections++);
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const addr = /** @type {net.AddressInfo} */ (server.address());
  return { server, port: addr.port, connections: () => connections };
}

/** @param {http.Server} server */
function close(server) {
  server.closeAllConnections();
  return new Promise((r) => server.close(() => r(undefined)));
}

/** A transport whose DNS must never be used. */
const noDns = new NodeTransport({ lookup: async () => { throw new Error('DNS must not be queried'); } });

describe('NodeTransport over http', () => {
  /** @type {Awaited<ReturnType<typeof httpServer>>} */
  let srv;
  /** @type {{ method?: string, url?: string, headers: http.IncomingHttpHeaders, body: string }[]} */
  const got = [];

  before(async () => {
    srv = await httpServer((req, res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        got.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
        const u = req.url ?? '/';
        if (u === '/redirect') {
          res.writeHead(302, { Location: 'http://127.0.0.1:1/elsewhere' });
          res.end('moved');
        } else if (u === '/headers') {
          res.writeHead(200, [
            ['Content-Type', 'text/plain'], ['X-Robots-Tag', 'googlebot: nofollow'], ['X-Robots-Tag', 'noindex'],
            ['Vary', 'Accept'], ['Vary', 'Origin'], ['X-Spaced', '  v  '],
          ].flat());
          res.end('ok');
        } else if (u === '/big') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(Buffer.alloc(100_000, 0x62));
        } else if (u === '/gzip') {
          res.writeHead(200, { 'Content-Encoding': 'gzip' });
          res.end(zlib.gzipSync('hello gzip'));
        } else if (u === '/deflate') {
          res.writeHead(200, { 'Content-Encoding': 'deflate' });
          res.end(zlib.deflateSync('hello zlib deflate'));
        } else if (u === '/rawdeflate') {
          res.writeHead(200, { 'Content-Encoding': 'deflate' });
          res.end(zlib.deflateRawSync('hello raw deflate'));
        } else if (u === '/bomb') {
          res.writeHead(200, { 'Content-Encoding': 'gzip' });
          res.end(zlib.gzipSync(Buffer.alloc(20_000_000)));
        } else if (u === '/br') {
          res.writeHead(200, { 'Content-Encoding': 'br' });
          res.end(zlib.brotliCompressSync('x'));
        } else if (u === '/slow') {
          // never answers
        } else if (u === '/latin1') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=iso-8859-1' });
          res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, url: u }));
        }
      });
    });
  });
  after(() => close(srv.server));

  test('GET: status, lower-case headers, body and bytes', async () => {
    const r = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/hello?x=1`, { 'User-Agent': 'YuzuBot/test' }, 2, 5);
    assert.equal(r.status, 200);
    assert.equal(r.error, null);
    assert.equal(r.timedOut, false);
    assert.equal(r.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(r.body), { ok: true, url: '/hello?x=1' });
    assert.ok(/** @type {any} */ (r).bytes instanceof Uint8Array);
    const last = got[got.length - 1];
    assert.equal(last.headers['user-agent'], 'YuzuBot/test');
    assert.equal(last.headers['accept-encoding'], 'gzip, deflate');
  });

  test('no user-agent is sent unless the caller sets one', async () => {
    await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/ua`, {}, 2, 5);
    assert.equal(got[got.length - 1].headers['user-agent'], undefined);
  });

  test('POST sends the body; no bytes on POST responses', async () => {
    const r = await post(new NodeTransport(), `http://127.0.0.1:${srv.port}/post`, { 'Content-Type': 'application/json' }, '{"a":"é"}', 2, 5);
    assert.equal(r.status, 200);
    const last = got[got.length - 1];
    assert.equal(last.method, 'POST');
    assert.equal(last.body, '{"a":"é"}');
    assert.equal(last.headers['content-length'], String(Buffer.byteLength('{"a":"é"}')));
    assert.equal(/** @type {any} */ (r).bytes, undefined);
  });

  test('redirects are not followed: the 3xx comes back with its location', async () => {
    const before = got.length;
    const r = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/redirect`, {}, 2, 5);
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, 'http://127.0.0.1:1/elsewhere');
    assert.equal(got.length, before + 1);
  });

  test('repeated headers: ", " joined; X-Robots-Tag "\\n" joined as CurlTransport; values trimmed', async () => {
    const r = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/headers`, {}, 2, 5);
    assert.equal(r.headers['x-robots-tag'], 'googlebot: nofollow\nnoindex');
    assert.equal(r.headers.vary, 'Accept, Origin');
    assert.equal(r.headers['x-spaced'], 'v');
  });

  test('maxBytes cuts the body, keeps the status and reports no error', async () => {
    const r = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/big`, {}, 2, 5, 1000);
    assert.equal(r.status, 200);
    assert.equal(r.error, null);
    assert.equal(r.body.length, 1000);
    assert.equal(/** @type {any} */ (r).bytes.length, 1000);
    const zero = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/big`, {}, 2, 5, 0);
    assert.equal(zero.status, 200);
    assert.equal(zero.body, '');
  });

  test('POST responses are capped too (memory guard)', async () => {
    const r = await send(new NodeTransport(), 'POST', `http://127.0.0.1:${srv.port}/big`, {}, '', 2, 5, { maxBytes: 500 });
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 500);
  });

  test('gzip, zlib deflate and raw deflate are decoded', async () => {
    const t = new NodeTransport();
    assert.equal((await get(t, `http://127.0.0.1:${srv.port}/gzip`, {}, 2, 5)).body, 'hello gzip');
    assert.equal((await get(t, `http://127.0.0.1:${srv.port}/deflate`, {}, 2, 5)).body, 'hello zlib deflate');
    assert.equal((await get(t, `http://127.0.0.1:${srv.port}/rawdeflate`, {}, 2, 5)).body, 'hello raw deflate');
  });

  test('maxBytes caps the decoded body (a gzip bomb stops at the cap)', async () => {
    const started = Date.now();
    const r = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/bomb`, {}, 2, 5, 5000);
    assert.equal(r.status, 200);
    assert.equal(/** @type {any} */ (r).bytes.length, 5000);
    assert.ok(Date.now() - started < 3000);
  });

  test('an encoding we did not offer fails as cURL error 61', async () => {
    const r = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/br`, {}, 2, 5);
    assert.equal(r.status, 0);
    assert.equal(r.error, 'cURL error 61');
  });

  test('bytes keep a non-UTF-8 body; body is its UTF-8 reading', async () => {
    const r = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/latin1`, {}, 2, 5);
    assert.deepEqual([.../** @type {any} */ (r).bytes], [0x63, 0x61, 0x66, 0xe9]);
    assert.equal(r.body, 'caf�');
  });

  test('the total timeout ends a stalled exchange (timedOut, cURL error 28)', async () => {
    const started = Date.now();
    const r = await send(new NodeTransport(), 'GET', `http://127.0.0.1:${srv.port}/slow`, {}, null, 1, 0.3);
    assert.equal(r.status, 0);
    assert.equal(r.timedOut, true);
    assert.equal(r.error, 'cURL error 28');
    assert.ok(Date.now() - started < 2000);
  });

  test('a refused connection is cURL error 7; ftp:// is cURL error 1; garbage is cURL error 3', async () => {
    const probe = net.createServer();
    await new Promise((r) => probe.listen(0, '127.0.0.1', () => r(undefined)));
    const port = /** @type {net.AddressInfo} */ (probe.address()).port;
    await new Promise((r) => probe.close(() => r(undefined)));
    assert.equal((await get(new NodeTransport(), `http://127.0.0.1:${port}/`, {}, 2, 5)).error, 'cURL error 7');
    assert.equal((await get(new NodeTransport(), 'ftp://127.0.0.1/', {}, 2, 5)).error, 'cURL error 1');
    assert.equal((await get(new NodeTransport(), 'not a url', {}, 2, 5)).error, 'cURL error 3');
  });

  test('no proxy: HTTP_PROXY / HTTPS_PROXY / NODE_USE_ENV_PROXY are ignored', async () => {
    const saved = { ...process.env };
    process.env.HTTP_PROXY = 'http://127.0.0.1:1';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:1';
    process.env.http_proxy = 'http://127.0.0.1:1';
    process.env.NODE_USE_ENV_PROXY = '1';
    try {
      const r = await get(new NodeTransport(), `http://127.0.0.1:${srv.port}/direct`, {}, 2, 5);
      assert.equal(r.status, 200);
    } finally {
      for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'NODE_USE_ENV_PROXY']) {
        if (saved[k] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = saved[k];
        }
      }
    }
  });
});

describe('NodeTransport pinning and the connected-address check', () => {
  /** @type {Awaited<ReturnType<typeof httpServer>>} */
  let srv;
  /** @type {http.IncomingHttpHeaders[]} */
  const seen = [];
  before(async () => {
    srv = await httpServer((req, res) => {
      seen.push(req.headers);
      res.end('pinned ok');
    });
  });
  after(() => close(srv.server));

  test('pin: connects to the pinned address without DNS; Host is the URL host', async () => {
    const r = await get(noDns, `http://hooks.example.test:${srv.port}/x`, {}, 2, 5, 2_000_000, {
      pin: [`hooks.example.test:${srv.port}:127.0.0.1`],
      checkIp: (ip) => ip === '127.0.0.1',
    });
    assert.equal(r.status, 200);
    assert.equal(r.body, 'pinned ok');
    assert.equal(seen[seen.length - 1].host, `hooks.example.test:${srv.port}`);
  });

  test('checkIp refusing the pinned address: "address not allowed", nothing reaches the server', async () => {
    const before = srv.connections();
    const r = await get(noDns, `http://hooks.example.test:${srv.port}/x`, {}, 2, 5, 2_000_000, {
      pin: [`hooks.example.test:${srv.port}:127.0.0.1`],
      checkIp: () => false,
    });
    assert.deepEqual([r.status, r.error, r.timedOut], [0, 'address not allowed', false]);
    assert.equal(srv.connections(), before);
  });

  test('the connected address is checked again after connecting, before sending', async () => {
    /** @type {string[]} */
    const asked = [];
    const r = await get(noDns, `http://hooks.example.test:${srv.port}/x`, {}, 2, 5, 2_000_000, {
      pin: [`hooks.example.test:${srv.port}:127.0.0.1`],
      checkIp: (ip) => {
        asked.push(ip);
        return true;
      },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(asked, ['127.0.0.1', '127.0.0.1']); // the candidate, then socket.remoteAddress
  });

  test('a pin for another host: the URL host is resolved, and an address outside the pins is refused', async () => {
    const before = srv.connections();
    const t = new NodeTransport({ lookup: async () => ['127.0.0.1'] });
    const r = await get(t, `http://real.example.test:${srv.port}/x`, {}, 2, 5, 2_000_000, {
      pin: [`other.example.test:${srv.port}:203.0.113.9`],
    });
    assert.equal(r.error, 'address not allowed');
    assert.equal(srv.connections(), before);
  });

  test('a pin with no readable address allows nothing', async () => {
    const r = await get(noDns, `http://hooks.example.test:${srv.port}/x`, {}, 2, 5, 2_000_000, { pin: [`hooks.example.test:${srv.port}:not-an-ip`] });
    assert.equal(r.error, 'address not allowed');
  });

  test('checkIp without pin (IP-literal URL): the same connect check runs', async () => {
    const before = srv.connections();
    const refused = await get(noDns, `http://127.0.0.1:${srv.port}/x`, {}, 2, 5, 2_000_000, { checkIp: () => false });
    assert.equal(refused.error, 'address not allowed');
    assert.equal(srv.connections(), before);
    const allowed = await get(noDns, `http://127.0.0.1:${srv.port}/x`, {}, 2, 5, 2_000_000, { checkIp: (ip) => ip === '127.0.0.1' });
    assert.equal(allowed.status, 200);
  });

  test('a throwing checkIp refuses', async () => {
    const r = await get(noDns, `http://127.0.0.1:${srv.port}/x`, {}, 2, 5, 2_000_000, { checkIp: () => { throw new Error('x'); } });
    assert.equal(r.error, 'address not allowed');
  });

  test('parsePins reads CURLOPT_RESOLVE entries, IPv6 in brackets', () => {
    const p = parsePins(['Example.COM:443:203.0.113.9,[2001:db8::1]', 'bad', 'x:80:nope']);
    assert.deepEqual(p.map.get('example.com:443'), ['203.0.113.9', '2001:db8::1']);
    assert.equal(p.map.has('x:80'), false);
    assert.equal(p.all.length, 2);
  });
});

describe('NodeTransport over https', () => {
  const pair = selfSignedCert({ dns: ['yuzu.test'], cn: 'yuzu.test' });
  /** @type {https.Server} */
  let server;
  let port = 0;
  /** @type {{ servername: string|false|undefined, host: string|undefined }[]} */
  const seen = [];

  before(async () => {
    server = https.createServer({ key: pair.key, cert: pair.cert }, (req, res) => {
      seen.push({ servername: /** @type {import('node:tls').TLSSocket} */ (req.socket).servername, host: req.headers.host });
      res.end('tls ok');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
    port = /** @type {net.AddressInfo} */ (server.address()).port;
  });
  after(() => {
    server.closeAllConnections();
    return new Promise((r) => server.close(() => r(undefined)));
  });

  test('pinned https: SNI and Host are the URL host, the certificate is verified', async () => {
    const t = new NodeTransport({ ca: pair.cert, lookup: async () => { throw new Error('no DNS'); } });
    const r = await get(t, `https://yuzu.test:${port}/`, {}, 2, 5, 2_000_000, { pin: [`yuzu.test:${port}:127.0.0.1`], checkIp: () => true });
    assert.equal(r.status, 200, String(r.error));
    assert.equal(r.body, 'tls ok');
    assert.deepEqual(seen[seen.length - 1], { servername: 'yuzu.test', host: `yuzu.test:${port}` });
  });

  test('TLS verification is on: an untrusted certificate fails (cURL error 60)', async () => {
    const r = await get(noDns, `https://yuzu.test:${port}/`, {}, 2, 5, 2_000_000, { pin: [`yuzu.test:${port}:127.0.0.1`] });
    assert.equal(r.status, 0);
    assert.equal(r.error, 'cURL error 60');
  });

  test('a certificate for another name fails, even pinned to the right address', async () => {
    const t = new NodeTransport({ ca: pair.cert });
    const r = await get(t, `https://wrong.test:${port}/`, {}, 2, 5, 2_000_000, { pin: [`wrong.test:${port}:127.0.0.1`] });
    assert.equal(r.status, 0);
    assert.equal(r.error, 'cURL error 60');
  });
});

describe('nodeResolver', () => {
  test('localhost is never looked up; literals; duplicates removed, IPv4 first', async () => {
    /** @type {string[]} */
    const asked = [];
    const resolve = nodeResolver({
      lookup4: async (h) => {
        asked.push('4:' + h);
        return ['203.0.113.9', '203.0.113.9'];
      },
      resolve6: async (h) => {
        asked.push('6:' + h);
        return ['2001:db8::1'];
      },
    });
    assert.deepEqual(await resolve('localhost'), ['127.0.0.1']);
    assert.deepEqual(await resolve('app.localhost'), ['127.0.0.1']);
    assert.deepEqual(await resolve('203.0.113.7'), ['203.0.113.7']);
    assert.deepEqual(await resolve('2001:db8::5'), []);
    assert.deepEqual(asked, []);
    assert.deepEqual(await resolve('Example.COM.'), ['203.0.113.9', '2001:db8::1']);
    assert.deepEqual(asked, ['4:example.com', '6:example.com']);
  });

  test('failures give [] (fail closed)', async () => {
    const resolve = nodeResolver({ lookup4: async () => { throw new Error('ENOTFOUND'); }, resolve6: async () => { throw new Error('ENODATA'); } });
    assert.deepEqual(await resolve('nowhere.invalid'), []);
    assert.deepEqual(await resolve(''), []);
  });

  test('the default resolver answers localhost from the system without a query', async () => {
    assert.deepEqual(await nodeResolver()('localhost'), ['127.0.0.1']);
  });
});

describe('nodeResources and nodeRuntime', () => {
  test('reads the synced resources; missing is null; bad paths throw', async () => {
    const r = nodeResources();
    const providers = await r.text('providers.json');
    assert.ok(providers !== null && providers.includes('groq'));
    assert.ok((await r.bytes('admin/fonts/archivo-latin.woff2'))?.length);
    assert.equal(await r.text('missing.json'), null);
    await assert.rejects(() => r.text('../package.json'));
    await assert.rejects(() => r.text('/etc/passwd.txt'));
  });

  test('nodeRuntime: name, capabilities, env, log prefix', async () => {
    /** @type {string[]} */
    const lines = [];
    const rt = nodeRuntime({ log: (level, m) => lines.push(level + ' ' + m), env: { YUZU_DEV: '1' } });
    assert.equal(rt.name, 'node');
    assert.deepEqual(rt.capabilities, { pinning: true, privateEgress: true });
    assert.equal(rt.env.YUZU_DEV, '1');
    assert.ok(rt.transport instanceof NodeTransport);
    assert.equal(rt.randomBytes(16).length, 16);
    rt.log('warn', 'hello');
    rt.log('error', 'Yuzu: already prefixed');
    assert.deepEqual(lines, ['warn Yuzu: hello', 'error Yuzu: already prefixed']);
    assert.equal(nodeRuntime().env, process.env);
    assert.equal(prefixed('Yuzu admin: x'), 'Yuzu admin: x');
  });

  test('the Node drivers are re-exported from ./node', () => {
    assert.equal(typeof sqlite, 'function');
    assert.equal(typeof mysql, 'function');
    assert.equal(typeof postgres, 'function');
  });
});

describe('smtpMailer', () => {
  /**
   * A minimal SMTP server: records each message's envelope and data.
   * @returns {Promise<{ port: number, mails: { from: string, to: string[], data: string }[], close: () => Promise<void> }>}
   */
  async function smtpServer() {
    /** @type {{ from: string, to: string[], data: string }[]} */
    const mails = [];
    const server = net.createServer((socket) => {
      let buffer = '';
      let inData = false;
      let current = { from: '', to: /** @type {string[]} */ ([]), data: '' };
      socket.write('220 test ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          if (inData) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end === -1) {
              return;
            }
            current.data = buffer.slice(0, end);
            buffer = buffer.slice(end + 5);
            inData = false;
            mails.push(current);
            current = { from: '', to: [], data: '' };
            socket.write('250 queued\r\n');
            continue;
          }
          const nl = buffer.indexOf('\r\n');
          if (nl === -1) {
            return;
          }
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 2);
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') {
            socket.write('250-test\r\n250 8BITMIME\r\n');
          } else if (cmd === 'MAIL') {
            current.from = line;
            socket.write('250 ok\r\n');
          } else if (cmd === 'RCPT') {
            current.to.push(line);
            socket.write('250 ok\r\n');
          } else if (cmd === 'DATA') {
            inData = true;
            socket.write('354 go\r\n');
          } else if (cmd === 'QUIT') {
            socket.end('221 bye\r\n');
          } else {
            socket.write('250 ok\r\n');
          }
        }
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
    return {
      port: /** @type {net.AddressInfo} */ (server.address()).port,
      mails,
      close: () => new Promise((r) => server.close(() => r(undefined))),
    };
  }

  test('sends over SMTP with the From header, X-Mailer kept, CR/LF removed', async () => {
    const smtp = await smtpServer();
    try {
      const mailer = smtpMailer(`smtp://127.0.0.1:${smtp.port}`);
      const ok = await mailer('owner@example.ae', 'New lead - Ref A1\r\nBcc: x@evil.test', 'Hello\nبيت', {
        'Content-Type': 'text/plain; charset=UTF-8', 'MIME-Version': '1.0', 'X-Mailer': 'Yuzu', From: 'yuzu@example.ae',
      });
      assert.equal(ok, true);
      assert.equal(smtp.mails.length, 1);
      const m = smtp.mails[0];
      assert.match(m.from, /<yuzu@example\.ae>/);
      assert.match(m.to[0], /<owner@example\.ae>/);
      assert.match(m.data, /^X-Mailer: Yuzu$/m);
      assert.match(m.data, /^Subject: New lead - Ref A1 Bcc: x@evil\.test$/m);
      assert.doesNotMatch(m.data, /^Bcc:/m);
    } finally {
      await smtp.close();
    }
  });

  test('the from option is the default sender', async () => {
    const smtp = await smtpServer();
    try {
      const ok = await smtpMailer({ url: `smtp://127.0.0.1:${smtp.port}`, from: 'Yuzu <noreply@example.ae>' })('a@example.ae', 'S', 'B', {});
      assert.equal(ok, true);
      assert.match(smtp.mails[0].from, /<noreply@example\.ae>/);
    } finally {
      await smtp.close();
    }
  });

  test('failures return false and log the class only; a missing nodemailer says how to install it, once', async () => {
    /** @type {string[]} */
    const logs = [];
    const refused = smtpMailer({ url: 'smtp://127.0.0.1:1', log: (l, m) => logs.push(m) });
    assert.equal(await refused('a@example.ae', 'S', 'B'), false);
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0], /127\.0\.0\.1/);

    logs.length = 0;
    const missing = smtpMailer({
      url: 'smtp://127.0.0.1:1',
      log: (l, m) => logs.push(m),
      load: async () => { throw Object.assign(new Error('Cannot find package'), { code: 'ERR_MODULE_NOT_FOUND' }); },
    });
    assert.equal(await missing('a@example.ae', 'S', 'B'), false);
    assert.equal(await missing('a@example.ae', 'S', 'B'), false);
    assert.deepEqual(logs, ['Install nodemailer to send email: npm install nodemailer']);
  });

  test('only smtp:// and smtps:// URLs', () => {
    assert.throws(() => smtpMailer('http://example.ae'), TypeError);
  });
});

// @ts-check
/**
 * Test helpers for package N7 (runtimes and adapters): a self-signed certificate made in memory
 * (no key file in the repository, no openssl), a raw HTTP client that keeps every header line,
 * a fake YuzuApp, and the module list Miniflare needs to run src/ in workerd.
 */

import crypto from 'node:crypto';
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve as resolvePath, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromWebRequest } from '../src/http/request.js';

// ------------------------------------------------------------------------------- certificate

/**
 * @param {number} tag
 * @param {Buffer} content
 * @returns {Buffer}
 */
function der(tag, content) {
  const len = content.length;
  /** @type {number[]} */
  let head;
  if (len < 0x80) {
    head = [tag, len];
  } else {
    const bytes = [];
    for (let n = len; n > 0; n >>= 8) {
      bytes.unshift(n & 0xff);
    }
    head = [tag, 0x80 | bytes.length, ...bytes];
  }
  return Buffer.concat([Buffer.from(head), content]);
}

/** @param {...Buffer} items */
const seq = (...items) => der(0x30, Buffer.concat(items));

/** @param {string} oid */
function oid(oid) {
  const parts = oid.split('.').map(Number);
  /** @type {number[]} */
  const out = [parts[0] * 40 + parts[1]];
  for (const p of parts.slice(2)) {
    const stack = [p & 0x7f];
    for (let n = p >> 7; n > 0; n >>= 7) {
      stack.unshift((n & 0x7f) | 0x80);
    }
    out.push(...stack);
  }
  return der(0x06, Buffer.from(out));
}

/** @param {Date} d */
function utcTime(d) {
  const s = d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z';
  return der(0x17, Buffer.from(s, 'ascii'));
}

/** @param {string} cn */
function name(cn) {
  return seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from(cn, 'utf8')))));
}

/**
 * A self-signed ECDSA P-256 certificate for the given DNS names and IP addresses, valid for a day
 * around now. Generated per test run: no private key is ever stored.
 * @param {{ dns?: string[], ips?: string[], cn?: string }} opts
 * @returns {{ key: string, cert: string }}
 */
export function selfSignedCert(opts) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const sigAlg = seq(oid('1.2.840.10045.4.3.2'));
  const now = Date.now();
  /** @type {Buffer[]} */
  const altNames = [];
  for (const d of opts.dns ?? []) {
    altNames.push(der(0x82, Buffer.from(d, 'ascii')));
  }
  for (const ip of opts.ips ?? []) {
    altNames.push(der(0x87, Buffer.from(ip.split('.').map(Number))));
  }
  const san = seq(oid('2.5.29.17'), der(0x04, seq(...altNames)));
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    // Serial: positive, and never a leading 0x00 (DER forbids that padding; 1 run in 512 failed)
    der(0x02, crypto.randomBytes(8).map((b, i) => (i === 0 ? (b & 0x3f) | 0x40 : b))),
    sigAlg,
    name(opts.cn ?? 'Yuzu test'),
    seq(utcTime(new Date(now - 86_400_000)), utcTime(new Date(now + 86_400_000))),
    name(opts.cn ?? 'Yuzu test'),
    spki,
    der(0xa3, seq(san)),
  );
  const signature = crypto.sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const certDer = seq(tbs, sigAlg, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const pem = '-----BEGIN CERTIFICATE-----\n' + (certDer.toString('base64').match(/.{1,64}/g) ?? []).join('\n') + '\n-----END CERTIFICATE-----\n';
  return { key: /** @type {string} */ (privateKey.export({ type: 'pkcs8', format: 'pem' })), cert: pem };
}

// -------------------------------------------------------------------------------- raw client

/**
 * @typedef {object} RawResponse
 * @property {number} status
 * @property {string[]} rawHeaders
 * @property {import('node:http').IncomingHttpHeaders} headers
 * @property {string} body
 * @property {string[]} setCookies
 */

/**
 * An HTTP request with exact control over the headers, keeping every response header line.
 * @param {number} port
 * @param {{ method?: string, path?: string, headers?: Record<string, string|string[]>, body?: string|Buffer|AsyncIterable<Buffer> }} [opts]
 * @returns {Promise<RawResponse>}
 */
export function rawRequest(port, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path ?? '/', headers: opts.headers ?? {} }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        /** @type {string[]} */
        const setCookies = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          if (res.rawHeaders[i].toLowerCase() === 'set-cookie') {
            setCookies.push(res.rawHeaders[i + 1]);
          }
        }
        resolve({ status: res.statusCode ?? 0, rawHeaders: res.rawHeaders, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), setCookies });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    const body = opts.body;
    if (body === undefined || typeof body === 'string' || Buffer.isBuffer(body)) {
      req.end(body);
    } else {
      (async () => {
        for await (const chunk of body) {
          if (!req.write(chunk)) {
            await new Promise((r) => req.once('drain', r));
          }
        }
        req.end();
      })().catch(reject);
    }
  });
}

/**
 * Chunks of a large body, produced as they are sent (the test itself holds one chunk at a time).
 * @param {number} total bytes
 * @param {number} [chunk]
 * @returns {AsyncIterable<Buffer>}
 */
export async function* bigBody(total, chunk = 65536) {
  const block = Buffer.alloc(chunk, 0x61);
  block[0] = 0x7b; // '{'
  for (let sent = 0; sent < total; sent += chunk) {
    yield sent + chunk <= total ? block : block.subarray(0, total - sent);
  }
}

// ---------------------------------------------------------------------------------- fake app

/**
 * @typedef {object} Seen
 * @property {string} method
 * @property {string} path the YuzuRequest path (after basePath)
 * @property {string} url
 * @property {{ ip: string, https: boolean, country?: string|null }} info
 * @property {Record<string, string>} headers
 * @property {number} bodyLength
 * @property {boolean} json whether the body parsed as JSON
 */

/**
 * A YuzuApp stand-in with spec 14.1's handle() behaviour where adapters can see it: routes
 * publicPath/* and adminPath/*, 301 for the bare admin path, 404 JSON otherwise; login sets two
 * cookies with flags; /yuzu/throw throws; HEAD answers the GET's headers.
 * @param {{ publicPath?: string, adminPath?: string }} [opts]
 */
export function fakeApp(opts = {}) {
  const publicPath = opts.publicPath ?? '/yuzu/';
  const adminPath = opts.adminPath ?? '/yuzu-admin/';
  /** @type {Seen[]} */
  const seen = [];
  /** @type {{ level: string, message: string }[]} */
  const logs = [];
  const app = {
    publicPath,
    adminPath,
    installs: 0,
    scheduledCalls: /** @type {unknown[]} */ ([]),
    seen,
    logs,
    runtime: { log: (/** @type {string} */ level, /** @type {string} */ message) => logs.push({ level, message }) },
    async install() {
      app.installs++;
      return 5;
    },
    async scheduled(/** @type {unknown} */ o) {
      app.scheduledCalls.push(o);
      return { ok: true };
    },
    async close() {},
    /**
     * @param {Request} request
     * @param {{ ip: string, https: boolean, country?: string|null }} info
     */
    async handle(request, info) {
      const url = new URL(request.url);
      const raw = url.pathname;
      const admin = raw.startsWith(adminPath);
      if (raw === adminPath.slice(0, -1)) {
        return new Response(null, { status: 301, headers: { Location: adminPath } });
      }
      if (!admin && !raw.startsWith(publicPath)) {
        return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
      }
      const req = await fromWebRequest(request, { basePath: admin ? adminPath : publicPath, ip: info.ip, https: info.https, country: info.country ?? null });
      /** @type {Record<string, string>} */
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) {
        headers[k] = v;
      }
      const data = req.json();
      seen.push({
        method: req.method,
        path: req.path,
        url: request.url,
        info,
        headers,
        bodyLength: new TextEncoder().encode(req.body).length,
        json: !Array.isArray(data) && Object.keys(data).length > 0,
      });
      if (req.path === '/throw') {
        throw new RangeError('secret detail that must not leak');
      }
      /** @type {Headers} */
      const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Yuzu-Echo': req.path });
      if (admin && req.path === '/api/login') {
        h.append('Set-Cookie', 'yuzu_admin=abc.def; Path=/yuzu-admin/; HttpOnly; SameSite=Strict; Secure');
        h.append('Set-Cookie', 'yuzu_csrf=xyz; Path=/yuzu-admin/; SameSite=Strict');
      }
      const body = JSON.stringify({ ok: true, path: req.path, ip: req.ip, https: req.https, bodyLength: seen[seen.length - 1].bodyLength });
      return new Response(req.method === 'HEAD' ? null : body, { status: 200, headers: h });
    },
  };
  return app;
}

// ------------------------------------------------------------------------- workerd modules

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = resolvePath(PACKAGE_DIR, '..', '..');

/**
 * The package entry for a bare specifier ("htmlparser2", "entities/decode"), resolved with the
 * import conditions workerd bundles use.
 * @param {string} spec
 * @param {string} fromDir
 * @returns {string|null}
 */
function resolveBare(spec, fromDir) {
  const parts = spec.split('/');
  const pkg = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  const sub = '.' + spec.slice(pkg.length);
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const pdir = join(dir, 'node_modules', pkg);
    if (existsSync(join(pdir, 'package.json'))) {
      const meta = JSON.parse(readFileSync(join(pdir, 'package.json'), 'utf8'));
      /** @param {unknown} e @returns {string|null} */
      const pick = (e) => {
        if (typeof e === 'string') {
          return e;
        }
        if (e && typeof e === 'object' && !Array.isArray(e)) {
          const o = /** @type {Record<string, unknown>} */ (e);
          for (const c of ['workerd', 'worker', 'import', 'module', 'default']) {
            if (c in o) {
              const r = pick(o[c]);
              if (r !== null) {
                return r;
              }
            }
          }
        }
        return null;
      };
      let target = null;
      if (meta.exports !== undefined) {
        const ex = meta.exports;
        const map = typeof ex === 'string' || Object.keys(ex).some((k) => !k.startsWith('.')) ? { '.': ex } : ex;
        target = pick(map[sub]);
      } else if (sub === '.') {
        target = meta.module ?? meta.main ?? 'index.js';
      } else {
        target = sub;
      }
      return target === null ? null : join(pdir, target);
    }
    if (dirname(dir) === dir) {
      return null;
    }
  }
}

/**
 * Every ES module reachable from `entry` (static imports, re-exports and literal dynamic imports
 * that exist), for Miniflare's `modules` option. Bare specifiers are rewritten to relative paths,
 * since workerd doesn't look in node_modules.
 * @param {string} entry absolute path
 * @returns {{ type: 'ESModule', path: string, contents: string }[]}
 */
export function workerModules(entry) {
  /** @type {Map<string, string>} */
  const done = new Map();
  const queue = [resolvePath(entry)];
  const re = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\2/g;
  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.shift());
    if (done.has(file)) {
      continue;
    }
    const source = readFileSync(file, 'utf8');
    // Only code lines: JSDoc and comments mention imports that aren't real
    const code = source.split('\n').map((line) => {
      const t = line.trim();
      if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) {
        return line;
      }
      return line.replace(re, (m, lead, q, spec) => {
      if (spec.startsWith('node:') || spec.startsWith('cloudflare:')) {
        return m;
      }
      /** @type {string|null} */
      let target;
      let replacement = spec;
      if (spec.startsWith('.') || spec.startsWith('/')) {
        target = resolvePath(dirname(file), spec);
      } else {
        target = resolveBare(spec, dirname(file));
        if (target !== null) {
          let rel = relative(dirname(file), target).split(sep).join('/');
          if (!rel.startsWith('.')) {
            rel = './' + rel;
          }
          replacement = rel;
        }
      }
      if (target !== null && existsSync(target)) {
        queue.push(target);
      }
        return lead + q + replacement + q;
      });
    }).join('\n');
    done.set(file, code);
  }
  return [...done].map(([path, contents]) => ({ type: /** @type {'ESModule'} */ ('ESModule'), path, contents }));
}

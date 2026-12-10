// @ts-check
/**
 * The admin shell and its static files (package N6; spec/v0.3.md 13 and 19 items 22 and 26):
 * bytes equal to packages/admin, PHP's ETag formula, 304, HEAD, fixed font names (no traversal),
 * the shell's CSP and frame headers. The byte-for-byte comparison with the PHP core's answers is
 * in test/interop/admin-interop.test.js.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { REPO_DIR } from './support.js';
import { makeYuzu } from './n5-support.js';
import { YuzuRequest } from '../src/http/request.js';

/**
 * @param {import('./n5-support.js').Made} y
 * @param {string} method
 * @param {string} path
 * @param {Record<string, string>} [headers]
 */
async function get(y, method, path, headers = {}) {
  return y.app.admin(new YuzuRequest({ method, path, headers: { host: 'admin.test', ...headers }, body: '', ip: '203.0.113.9' }));
}

/** @param {Uint8Array|string} b */
const bytes = (b) => (typeof b === 'string' ? new TextEncoder().encode(b) : b);

const FILES = /** @type {const} */ ([
  ['/admin.js', 'packages/admin/src/admin.js', 'application/javascript; charset=utf-8', 'public, max-age=300'],
  ['/admin.css', 'packages/admin/src/admin.css', 'text/css; charset=utf-8', 'public, max-age=300'],
  ['/fonts/archivo-latin.woff2', 'packages/admin/fonts/archivo-latin.woff2', 'font/woff2', 'public, max-age=31536000, immutable'],
  ['/fonts/space-grotesk-latin.woff2', 'packages/admin/fonts/space-grotesk-latin.woff2', 'font/woff2', 'public, max-age=31536000, immutable'],
  ['/fonts/jetbrains-mono-latin.woff2', 'packages/admin/fonts/jetbrains-mono-latin.woff2', 'font/woff2', 'public, max-age=31536000, immutable'],
]);

test('admin assets: bytes, types and ETags equal the panel sources', async (t) => {
  const y = await makeYuzu({}, { t });
  for (const [path, source, type, cache] of FILES) {
    const want = readFileSync(join(REPO_DIR, source));
    const r = await get(y, 'GET', path);
    assert.equal(r.status, 200, path);
    assert.deepEqual(Buffer.from(bytes(r.body)), want, path + ' bytes');
    assert.equal(r.headers['Content-Type'], type);
    assert.equal(r.headers['Cache-Control'], cache);
    assert.equal(r.headers['X-Content-Type-Options'], 'nosniff');
    const etag = '"' + createHash('sha256').update(want).digest('hex').slice(0, 32) + '"';
    assert.equal(r.headers.ETag, etag, path + ' ETag is PHP\'s formula');

    const again = await get(y, 'GET', path, { 'if-none-match': etag });
    assert.equal(again.status, 304);
    assert.equal(bytes(again.body).length, 0);
    const head = await get(y, 'HEAD', path);
    assert.equal(head.status, 200);
    assert.equal(head.headers.ETag, etag);
    assert.equal(bytes(head.body).length, 0, 'HEAD has no body');
    const post = await get(y, 'POST', path);
    assert.equal(post.status, 405);
    assert.equal(post.headers.Allow, 'GET, HEAD');
  }
});

test('admin assets: only the three fonts are served (no traversal)', async (t) => {
  const y = await makeYuzu({}, { t });
  for (const name of ['../admin.js', '..%2Fadmin.js', '..\\admin.js', 'OFL.txt', 'archivo-latin.woff', 'ARCHIVO-LATIN.woff2', '../../providers.json', 'archivo-latin.woff2/', '%2e%2e/admin.css', 'x.woff2']) {
    const r = await get(y, 'GET', '/fonts/' + name);
    assert.equal(r.status, name === 'archivo-latin.woff2/' ? 200 : 404, name);
  }
  const traversal = await get(y, 'GET', '/../providers.json');
  assert.equal(traversal.status, 404);
  assert.equal(traversal.headers['Cache-Control'], 'no-store');
});

test('admin shell: CSP without inline scripts, frame headers, config and versioned assets', async (t) => {
  const y = await makeYuzu({ publicPath: '/yuzu/', adminPath: '/yuzu-admin/' }, { t });
  for (const path of ['/', '/index.html', '']) {
    const r = await get(y, 'GET', path);
    assert.equal(r.status, 200, path);
    const csp = r.headers['Content-Security-Policy'];
    assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    assert.equal(r.headers['X-Frame-Options'], 'DENY');
    assert.equal(r.headers['Referrer-Policy'], 'same-origin');
    assert.equal(r.headers['Cache-Control'], 'no-store');
    const html = String(r.body);
    const js = createHash('sha256').update(readFileSync(join(REPO_DIR, 'packages/admin/src/admin.js'))).digest('hex').slice(0, 12);
    const css = createHash('sha256').update(readFileSync(join(REPO_DIR, 'packages/admin/src/admin.css'))).digest('hex').slice(0, 12);
    assert.ok(html.includes('<script src="/yuzu-admin/admin.js?v=' + js + '" defer></script>'));
    assert.ok(html.includes('<link rel="stylesheet" href="/yuzu-admin/admin.css?v=' + css + '">'));
    assert.ok(html.includes('<script type="application/json" id="yuzu-admin-config">{"api":"/yuzu-admin/api/","public_api":"/yuzu/","auth":"password","version":"'));
    assert.ok(!/<script>/.test(html), 'no inline script');
  }
  const head = await get(y, 'HEAD', '/');
  assert.equal(head.status, 200);
  assert.equal(bytes(head.body).length, 0);
  assert.equal((await get(y, 'POST', '/')).status, 405);
});

test('admin shell: an absolute public API adds its origin to script-src and connect-src; config is escaped', async (t) => {
  const y = await makeYuzu({ publicPath: '/yuzu/' }, { t });
  const yuzu = await y.yuzu();
  const admin = await yuzu.admin({ public_api: 'https://api.example.ae/yuzu/?a=<b>&c=\'d"' });
  const r = await admin.handle(new YuzuRequest({ method: 'GET', path: '/', headers: { host: 'admin.test' } }));
  const csp = r.headers['Content-Security-Policy'];
  assert.ok(csp.includes("script-src 'self' https://api.example.ae;"));
  assert.ok(csp.includes("connect-src 'self' https://api.example.ae;"));
  const html = String(r.body);
  assert.ok(html.includes('"public_api":"https://api.example.ae/yuzu/?a=\\u003Cb\\u003E\\u0026c=\\u0027d\\u0022"'), 'JSON_HEX_* escaping');
});

// Origin and CORS rules of the public API (spec/api.md "Origin rules").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, assertPublicError, assertNoStore, varyHasOrigin } from './helpers.mjs';

function assertCors(res, origin) {
  assert.equal(res.headers.get('access-control-allow-origin'), origin);
  assert.ok(varyHasOrigin(res), 'Vary: Origin');
  const methods = (res.headers.get('access-control-allow-methods') ?? '').split(',').map((m) => m.trim());
  for (const m of ['GET', 'POST', 'OPTIONS']) assert.ok(methods.includes(m), `Allow-Methods has ${m}`);
  assert.match(res.headers.get('access-control-allow-headers') ?? '', /content-type/i);
  assert.equal(res.headers.get('access-control-max-age'), '600');
}

function assertNoCors(res) {
  assert.equal(res.headers.get('access-control-allow-origin'), null, 'no Access-Control-Allow-Origin for a refused origin');
}

test('Allowed origin (site.url) gets CORS headers', async () => {
  const yz = await reset();
  const res = await yz.chat('hello', {}, { origin: 'https://example.ae' });
  assert.equal(res.status, 200);
  assertCors(res, 'https://example.ae');
});

test('The www twin of site.url is allowed', async () => {
  const yz = await reset();
  const res = await yz.chat('hello', {}, { origin: 'https://www.example.ae' });
  assert.equal(res.status, 200, res.text);
  assertCors(res, 'https://www.example.ae');
});

test('The bare twin of a www site.url is allowed', async () => {
  const yz = await reset({ config: { site: { url: 'https://www.example.ae' } } });
  const res = await yz.chat('hello', {}, { origin: 'https://example.ae' });
  assert.equal(res.status, 200, res.text);
  assertCors(res, 'https://example.ae');
});

test('allowed_origins are allowed', async () => {
  const yz = await reset({ config: { allowed_origins: ['https://shop.example.com'] } });
  const res = await yz.chat('hello', {}, { origin: 'https://shop.example.com' });
  assert.equal(res.status, 200, res.text);
  assertCors(res, 'https://shop.example.com');
});

test('A foreign origin is refused with 403 forbidden_origin', async () => {
  const yz = await reset();
  for (const origin of ['https://evil.example', 'http://example.ae', 'https://example.ae.evil.example', 'https://sub.example.ae', 'https://example.ae:8443']) {
    const res = await yz.chat('hello', {}, { origin });
    assertPublicError(res, 403, 'forbidden_origin');
    assertNoCors(res);
    assert.ok(varyHasOrigin(res), `Vary: Origin on the refusal for ${origin}`);
    assertNoStore(res);
  }
});

test('Origin "null" is refused', async () => {
  const yz = await reset();
  const res = await yz.chat('hello', {}, { origin: 'null' });
  assertPublicError(res, 403, 'forbidden_origin');
  assertNoCors(res);
});

test('No Origin: POST routes are refused unless Sec-Fetch-Site is same-origin', async () => {
  const yz = await reset();
  assertPublicError(await yz.chat('hello', {}, { origin: null }), 403, 'forbidden_origin');
  for (const path of ['feedback', 'lead', 'handoff', 'forget', 'consent']) {
    assertPublicError(await yz.api('POST', path, { origin: null, body: {} }), 403, 'forbidden_origin');
  }
  const cross = await yz.chat('hello', {}, { origin: null, headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assertPublicError(cross, 403, 'forbidden_origin');

  const same = await yz.chat('hello', {}, { origin: null, headers: { 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(same.status, 200, same.text);
  assertNoCors(same);
});

test('No Origin: GET /config and GET /health are allowed', async () => {
  const yz = await reset();
  const config = await yz.api('GET', 'config', { origin: null });
  assert.equal(config.status, 200);
  assertNoCors(config);
  const health = await yz.api('GET', 'health', { origin: null });
  assert.equal(health.status, 200);
});

test('GET /config with an allowed Origin gets CORS headers; a foreign one is refused', async () => {
  const yz = await reset();
  const ok = await yz.api('GET', 'config', { origin: 'https://www.example.ae' });
  assert.equal(ok.status, 200);
  assertCors(ok, 'https://www.example.ae');
  const bad = await yz.api('GET', 'config', { origin: 'https://evil.example' });
  assertPublicError(bad, 403, 'forbidden_origin');
});

test('OPTIONS preflight: 204 with CORS headers for an allowed origin, 403 for others', async () => {
  const yz = await reset();
  const ok = await yz.api('OPTIONS', 'chat', {
    origin: 'https://example.ae',
    headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });
  assert.equal(ok.status, 204);
  assertCors(ok, 'https://example.ae');
  const bad = await yz.api('OPTIONS', 'chat', { origin: 'https://evil.example', headers: { 'Access-Control-Request-Method': 'POST' } });
  assert.equal(bad.status, 403);
  assertNoCors(bad);
});

test('Every public response carries no-store and noindex', async () => {
  const yz = await reset();
  for (const res of [
    await yz.api('GET', 'config', { origin: null }),
    await yz.api('GET', 'health', { origin: null }),
    await yz.chat('hello'),
    await yz.chat(''),
    await yz.chat('hello', {}, { origin: 'https://evil.example' }),
    await yz.api('GET', 'missing'),
  ]) {
    assertNoStore(res);
  }
});

// Admin API: session, setup code, login, cookie, CSRF, headers (spec/admin-api.md "Who may use it").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, assertShape, assertAdminError, PASSWORD, ADMIN } from './helpers.mjs';

const SESSION = {
  ok: 'boolean',
  auth: 'string',
  authenticated: 'boolean',
  setup_needed: 'boolean',
  user: 'any',
  csrf: 'string|null',
  version: 'string',
  public_api: 'string',
};

function adminCookie(res) {
  return (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith('yuzu_admin='));
}

function assertApiHeaders(res) {
  assert.match(res.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('x-robots-tag') ?? '', /noindex/);
}

test('GET api/session before setup', async () => {
  const yz = await reset();
  const res = await yz.admin().get('api/session');
  assert.equal(res.status, 200);
  assertShape(res.json, SESSION);
  assert.equal(res.json.auth, 'password');
  assert.equal(res.json.authenticated, false);
  assert.equal(res.json.setup_needed, true);
  assert.equal(res.json.user, null);
  assert.equal(res.json.csrf, null);
  assertApiHeaders(res);
});

test('Protected routes answer 401 unauthorized without a session', async () => {
  const yz = await reset();
  const admin = yz.admin();
  for (const path of ['api/overview', 'api/keys', 'api/ai', 'api/settings', 'api/usage', 'api/leads', 'api/conversations']) {
    assertAdminError(await admin.get(path), 401, 'unauthorized');
  }
  assertAdminError(await admin.put('api/settings', { enabled: false }), 401, 'unauthorized');
});

test('Setup: wrong code, short password, then success with a loosely typed code', async () => {
  const yz = await reset();
  const admin = yz.admin();
  assertAdminError(await admin.post('api/setup', { code: 'AAAA-BBBB-CCCC', password: PASSWORD }), 401, 'wrong_code');

  const short = await admin.post('api/setup', { code: yz.setupCode, password: 'short' });
  assertAdminError(short, 422, 'invalid');
  assertShape(short.json, { fields: { password: 'string' } });

  const loose = ' ' + yz.setupCode.replaceAll('-', '').toLowerCase() + ' ';
  const res = await admin.post('api/setup', { code: loose, password: PASSWORD });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, SESSION);
  assert.equal(res.json.authenticated, true);
  assert.equal(res.json.setup_needed, false);
  assert.equal(typeof res.json.csrf, 'string');
  assert.ok(res.json.csrf.length >= 16);

  const session = await admin.get('api/session');
  assert.equal(session.json.authenticated, true);
  assert.equal(session.json.csrf, res.json.csrf);

  assertAdminError(await yz.admin().post('api/setup', { code: yz.setupCode, password: PASSWORD }), 409, 'setup_done');
});

test('Session cookie flags: HttpOnly, SameSite=Strict, Path is the admin path', async () => {
  const yz = await reset();
  const res = await yz.admin().post('api/setup', { code: yz.setupCode, password: PASSWORD });
  const cookie = adminCookie(res);
  assert.ok(cookie, 'yuzu_admin cookie set');
  const attrs = cookie.split(';').map((a) => a.trim().toLowerCase());
  assert.ok(attrs.includes('httponly'), cookie);
  assert.ok(attrs.includes('samesite=strict'), cookie);
  const path = attrs.find((a) => a.startsWith('path='))?.slice(5);
  const adminPath = ADMIN.pathname.toLowerCase();
  assert.ok(path === adminPath || path + '/' === adminPath, `cookie Path ${path} should be ${adminPath}`);
  // Plain http here, so no Secure flag is expected (it is required on HTTPS only)
});

test('Login: wrong password, right password, logout ends the session', async () => {
  const yz = await reset();
  await yz.adminReady();
  const admin = yz.admin();
  assertAdminError(await admin.post('api/login', { password: 'not-the-password' }), 401, 'wrong_password');
  const res = await admin.post('api/login', { password: PASSWORD });
  assert.equal(res.status, 200, res.text);
  assertShape(res.json, SESSION);
  assert.equal(res.json.authenticated, true);
  assert.ok(adminCookie(res));

  const before = { ...Object.fromEntries(admin.cookies) };
  assert.equal((await admin.get('api/overview')).status, 200);
  const out = await admin.post('api/logout', {});
  assert.equal(out.status, 200);
  assert.equal(out.json.ok, true);

  // The old cookie value no longer works, even if a client keeps sending it
  admin.cookies = new Map(Object.entries(before));
  assertAdminError(await admin.get('api/overview'), 401, 'unauthorized');
});

test('Login is rate limited after 5 failures (429 with Retry-After)', async () => {
  const yz = await reset();
  await yz.adminReady();
  const admin = yz.admin();
  for (let i = 0; i < 5; i++) {
    assertAdminError(await admin.post('api/login', { password: 'wrong-password-' + i }), 401, 'wrong_password');
  }
  const res = await admin.post('api/login', { password: 'wrong-password-x' });
  assertAdminError(res, 429, 'rate_limited');
  assert.match(res.headers.get('retry-after') ?? '', /^\d+$/);
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  // Even the right password waits until the window ends
  assertAdminError(await admin.post('api/login', { password: PASSWORD }), 429, 'rate_limited');
});

test('Setup codes are rate limited too', async () => {
  const yz = await reset();
  const admin = yz.admin();
  for (let i = 0; i < 5; i++) {
    assertAdminError(await admin.post('api/setup', { code: 'AAAA-BBBB-CCC' + i, password: PASSWORD }), 401, 'wrong_code');
  }
  assertAdminError(await admin.post('api/setup', { code: 'AAAA-BBBB-CCCZ', password: PASSWORD }), 429, 'rate_limited');
});

test('CSRF: writes need X-Yuzu-CSRF', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  assertAdminError(await admin.put('api/settings', { enabled: true }, { csrf: false }), 403, 'forbidden');
  assertAdminError(await admin.put('api/settings', { enabled: true }, { csrf: false, headers: { 'X-Yuzu-CSRF': 'wrong-token' } }), 403, 'forbidden');
  assertAdminError(await admin.post('api/logout', {}, { csrf: false }), 403, 'forbidden');
  const ok = await admin.put('api/settings', { enabled: true });
  assert.equal(ok.status, 200, ok.text);
  // Reads need none
  assert.equal((await admin.get('api/settings', { csrf: false })).status, 200);
});

test('A foreign Origin is refused on writes, also with a valid CSRF token, and on login', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const evil = { Origin: 'https://evil.example' };
  assertAdminError(await admin.put('api/settings', { enabled: true }, { headers: evil }), 403, 'forbidden');
  assertAdminError(await yz.admin().post('api/login', { password: PASSWORD }, { headers: evil }), 403, 'forbidden');
  // The admin's own origin is fine
  const own = await admin.put('api/settings', { enabled: true }, { headers: { Origin: ADMIN.origin } });
  assert.equal(own.status, 200, own.text);
});

test('Password change: wrong current password, then other sessions end', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  const other = yz.admin();
  assert.equal((await other.post('api/login', { password: PASSWORD })).status, 200);

  assertAdminError(await admin.post('api/password', { current: 'nope-nope-nope', password: 'new-password-123' }), 401, 'wrong_password');
  const short = await admin.post('api/password', { current: PASSWORD, password: 'short' });
  assertAdminError(short, 422, 'invalid');

  const res = await admin.post('api/password', { current: PASSWORD, password: 'new-password-123' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assertAdminError(await other.get('api/overview'), 401, 'unauthorized');
  assertAdminError(await yz.admin().post('api/login', { password: PASSWORD }), 401, 'wrong_password');
  assert.equal((await yz.admin().post('api/login', { password: 'new-password-123' })).status, 200);
});

test('Unknown admin route 404, wrong method 405', async () => {
  const yz = await reset();
  const admin = await yz.adminReady();
  assertAdminError(await admin.get('api/nothing-here'), 404, 'not_found');
  const res = await admin.del('api/settings');
  assertAdminError(res, 405, 'method_not_allowed');
  assertAdminError(await admin.get('api/leads/999999'), 404, 'not_found');
});

test('Panel shell headers: CSP without inline scripts, no framing', async () => {
  const yz = await reset();
  const res = await yz.admin().get('');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'same-origin');
  const csp = res.headers.get('content-security-policy') ?? '';
  const scriptSrc = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src')) ?? '';
  assert.match(scriptSrc, /'self'/);
  assert.ok(!scriptSrc.includes("'unsafe-inline'"), scriptSrc);
  assert.match(res.headers.get('x-robots-tag') ?? '', /noindex/);
});

test('admin.js and admin.css: cacheable with an ETag, 304 on If-None-Match', async () => {
  const yz = await reset();
  const admin = yz.admin();
  for (const file of ['admin.js', 'admin.css']) {
    const res = await admin.get(file);
    assert.equal(res.status, 200, file);
    const etag = res.headers.get('etag');
    assert.ok(etag, `${file} ETag`);
    const again = await admin.get(file, { headers: { 'If-None-Match': etag } });
    assert.equal(again.status, 304, file);
  }
});

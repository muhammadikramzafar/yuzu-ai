// Shared helpers for the Yuzu HTTP conformance suite. No dependencies: fetch, node:assert.
//
//   YUZU_CONFORMANCE_URL    public API base, e.g. http://127.0.0.1:8799/yuzu/   (required)
//   YUZU_CONFORMANCE_ADMIN  admin base: a path on the same origin or a full URL (default /yuzu-admin/)
//   YUZU_CONFORMANCE_CONTROL test-only control base (default /__yuzu_test/ on the same origin)
//
// Every test works on its own server instance (header X-Yuzu-Test-Instance), created by reset().

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const raw = process.env.YUZU_CONFORMANCE_URL;
if (!raw) {
  throw new Error('Set YUZU_CONFORMANCE_URL to the public API base, e.g. http://127.0.0.1:8799/yuzu/');
}

export const PUBLIC = new URL(raw.endsWith('/') ? raw : raw + '/');
export const ADMIN = new URL(withSlash(process.env.YUZU_CONFORMANCE_ADMIN ?? '/yuzu-admin/'), PUBLIC);
export const CONTROL = new URL(withSlash(process.env.YUZU_CONFORMANCE_CONTROL ?? '/__yuzu_test/'), PUBLIC);

/** The fixture site every instance is configured for (host config site.url). */
export const SITE = 'https://example.ae';
export const PASSWORD = 'conformance-password-1';

export const HEX32 = /^[a-f0-9]{32}$/;
export const DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function withSlash(s) {
  return s.endsWith('/') ? s : s + '/';
}

/** Low-level request. Returns { status, headers, text, json }. */
export async function request(url, { method = 'GET', headers = {}, body } = {}) {
  const init = { method, headers: { ...headers }, redirect: 'manual' };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!Object.keys(init.headers).some((h) => h.toLowerCase() === 'content-type')) {
      init.headers['Content-Type'] = 'application/json';
    }
  }
  const res = await fetch(url, init);
  // Keep a byte order mark (CSV exports start with one); res.text() would drop it
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
  let json = null;
  if (text !== '' && (res.headers.get('content-type') ?? '').includes('json')) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, headers: res.headers, text, json };
}

let counter = 0;

/**
 * A fresh server instance: empty database, the default host config (site.url https://example.ae)
 * merged with `config`, and the given AI keys saved as panel keys (default: one Groq key).
 */
export async function reset({ config = {}, keys } = {}) {
  const id = `t${process.pid}-${++counter}-${randomBytes(3).toString('hex')}`;
  const body = { config };
  if (keys !== undefined) body.keys = keys;
  const res = await request(new URL('reset', CONTROL), { method: 'POST', headers: { 'X-Yuzu-Test-Instance': id }, body });
  assert.equal(res.status, 200, `reset failed: ${res.status} ${res.text}`);
  assert.equal(res.json?.ok, true);
  assert.equal(typeof res.json.setup_code, 'string');
  return new Instance(id, res.json);
}

export class Instance {
  constructor(id, info) {
    this.id = id;
    this.setupCode = info.setup_code;
  }

  /** Public API call. Sends Origin: https://example.ae unless `origin` is given (null = none). */
  api(method, path, { body, headers = {}, origin = SITE } = {}) {
    const h = { 'X-Yuzu-Test-Instance': this.id, ...headers };
    if (origin !== null) h.Origin = origin;
    return request(new URL(path.replace(/^\//, ''), PUBLIC), { method, headers: h, body });
  }

  chat(message, extra = {}, opts = {}) {
    return this.api('POST', 'chat', { ...opts, body: { message, ...extra } });
  }

  /** Outgoing requests the server made (AI providers, model lists, crawler), oldest first. */
  async outbound() {
    const res = await request(new URL('outbound', CONTROL), { headers: { 'X-Yuzu-Test-Instance': this.id } });
    assert.equal(res.status, 200);
    return res.json.requests;
  }

  async clearOutbound() {
    const res = await request(new URL('outbound', CONTROL), { method: 'DELETE', headers: { 'X-Yuzu-Test-Instance': this.id } });
    assert.equal(res.status, 200);
  }

  /** A new admin client (own cookie jar) for this instance. */
  admin() {
    return new AdminClient(this);
  }

  /** An admin client that has completed setup and holds a session and its CSRF token. */
  async adminReady() {
    const admin = this.admin();
    const res = await admin.post('api/setup', { code: this.setupCode, password: PASSWORD });
    assert.equal(res.status, 200, `setup failed: ${res.text}`);
    return admin;
  }
}

/** Admin API client with a cookie jar; sends X-Yuzu-CSRF on writes once it knows the token. */
export class AdminClient {
  constructor(instance) {
    this.instance = instance;
    this.cookies = new Map();
    this.csrf = null;
  }

  async send(method, path, { body, headers = {}, csrf = true } = {}) {
    const h = { 'X-Yuzu-Test-Instance': this.instance.id, ...headers };
    if (this.cookies.size > 0) {
      h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    if (csrf && this.csrf && method !== 'GET' && method !== 'HEAD') {
      h['X-Yuzu-CSRF'] = this.csrf;
    }
    const res = await request(new URL(path.replace(/^\//, ''), ADMIN), { method, headers: h, body });
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = /max-age=0\b/i.test(line) || value === '' || value === 'deleted';
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    if (res.json && typeof res.json.csrf === 'string') {
      this.csrf = res.json.csrf;
    } else if (res.json && res.json.ok === true && 'csrf' in res.json && res.json.csrf === null) {
      this.csrf = null;
    }
    return res;
  }

  get(path, opts) {
    return this.send('GET', path, opts);
  }

  post(path, body = {}, opts = {}) {
    return this.send('POST', path, { ...opts, body });
  }

  put(path, body = {}, opts = {}) {
    return this.send('PUT', path, { ...opts, body });
  }

  del(path, opts) {
    return this.send('DELETE', path, opts);
  }
}

// ------------------------------------------------------------------ shape checks

const TYPES = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  array: (v) => Array.isArray(v),
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  null: (v) => v === null,
  any: () => true,
};

/**
 * Asserts that `value` has every key of `shape` with the given type. A type is a name above,
 * several joined with "|" ("string|null"), a RegExp (a string matching it), a nested shape object,
 * or [shape] for an array whose items all match `shape`. Extra keys are allowed.
 */
export function assertShape(value, shape, where = 'body') {
  if (shape instanceof RegExp) {
    assert.ok(typeof value === 'string' && shape.test(value), `${where}: ${JSON.stringify(value)} does not match ${shape}`);
    return;
  }
  if (typeof shape === 'string') {
    const ok = shape.split('|').some((t) => {
      assert.ok(t in TYPES, `unknown type ${t}`);
      return TYPES[t](value);
    });
    assert.ok(ok, `${where}: expected ${shape}, got ${JSON.stringify(value)}`);
    return;
  }
  if (Array.isArray(shape)) {
    assert.ok(Array.isArray(value), `${where}: expected an array, got ${JSON.stringify(value)}`);
    value.forEach((item, i) => assertShape(item, shape[0], `${where}[${i}]`));
    return;
  }
  assert.ok(TYPES.object(value), `${where}: expected an object, got ${JSON.stringify(value)}`);
  for (const [key, type] of Object.entries(shape)) {
    assert.ok(key in value, `${where}: missing key "${key}" in ${JSON.stringify(value).slice(0, 300)}`);
    assertShape(value[key], type, `${where}.${key}`);
  }
}

/** A public API error (spec/api.md "Error shape") with this status and code. */
export function assertPublicError(res, status, code) {
  assert.equal(res.status, status, `expected ${status} ${code}, got ${res.status}: ${res.text}`);
  assertShape(res.json, { ok: 'boolean', error: 'string', message: 'string', links: [{ title: 'string', url: 'string' }] });
  assert.equal(res.json.ok, false);
  assert.equal(res.json.error, code);
}

/** An admin API error (spec/admin-api.md "Responses") with this status and code. */
export function assertAdminError(res, status, code) {
  assert.equal(res.status, status, `expected ${status} ${code}, got ${res.status}: ${res.text}`);
  assertShape(res.json, { ok: 'boolean', error: 'string', message: 'string' });
  assert.equal(res.json.ok, false);
  assert.equal(res.json.error, code);
}

/** Cache-Control: no-store and X-Robots-Tag: noindex (every public and admin API response). */
export function assertNoStore(res) {
  assert.match(res.headers.get('cache-control') ?? '', /no-store/, 'Cache-Control: no-store');
  assert.match(res.headers.get('x-robots-tag') ?? '', /noindex/, 'X-Robots-Tag: noindex');
}

/** True when the comma-separated Vary header names Origin. */
export function varyHasOrigin(res) {
  return (res.headers.get('vary') ?? '').split(',').some((v) => v.trim().toLowerCase() === 'origin');
}

/** Outgoing POSTs (completions) to a host. */
export function postsTo(requests, host) {
  return requests.filter((r) => r.method === 'POST' && r.host === host);
}

export const HOSTS = {
  groq: 'api.groq.com',
  anthropic: 'api.anthropic.com',
  openai: 'api.openai.com',
  gemini: 'generativelanguage.googleapis.com',
  qwen: 'dashscope-intl.aliyuncs.com',
};

/** Admin: run a crawl of the fixture site to the end. */
export async function crawlSite(admin) {
  const start = await admin.post('api/knowledge/crawl', { max_pages: 20 });
  assert.equal(start.status, 200, start.text);
  let step;
  for (let i = 0; i < 20; i++) {
    step = await admin.post('api/knowledge/crawl/step', {});
    assert.equal(step.status, 200, step.text);
    if (step.json.step.done) break;
  }
  assert.equal(step.json.step.done, true, 'crawl did not finish');
  return step;
}

/** Admin: turn a paid mode on with a confirmed budget. */
export async function enablePaid(admin, mode = 'paid_only', monthly = 5) {
  const res = await admin.put('api/ai', { mode, budget: { monthly_usd: monthly }, confirm: true });
  assert.equal(res.status, 200, res.text);
  return res;
}

// @ts-check
/**
 * The conformance test servers' shared contract (spec/conformance/README.md, spec/v0.3.md 20.3):
 * the fixed secret, the default host config and keys, the fixture website, the deterministic AI
 * providers and model lists of tools/conformance-server.php, and the instance rules.
 *
 * Pure JavaScript with no Node API, so the Node server (test/conformance-server.js) and the Worker
 * server (templates/cloudflare/test/conformance-worker.js, in workerd) use the same module.
 * test/conformance-fixture.test.js runs PHP's ConformanceTransport next to this one and compares
 * every answer, byte for byte where PHP's are bytes.
 *
 * Test code only: nothing here is part of the package's src/.
 */

import { parseUrlComponent } from '../src/support/parse-url.js';

export const CONFORMANCE_SECRET = 'c0f0e2a1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e';
export const CONFORMANCE_PUBLIC_IP = '93.184.215.14';
/** @type {Record<string, Record<string, string>>} */
export const CONFORMANCE_DEFAULT_KEYS = { groq: { key: 'gsk_conformance0000000000000000key1' } };
export const INSTANCE_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const PUBLIC_PATH = '/yuzu/';
export const ADMIN_PATH = '/yuzu-admin/';
export const CONTROL_PATH = '/__yuzu_test/';

/** Host config every instance starts from; a reset's "config" is merged over it. */
export function defaultConfig() {
  return {
    site: { name: 'Conformance Site', url: 'https://example.ae', description: 'A fixture site for the Yuzu conformance suite.' },
  };
}

/**
 * Objects merged key by key; lists and scalars replace (the README's reset rule). Prototype
 * segments are skipped.
 * @param {unknown} base
 * @param {unknown} over
 * @returns {unknown}
 */
export function mergeConfig(base, over) {
  if (!isObject(base) || !isObject(over)) {
    return over === undefined ? base : over;
  }
  /** @type {Record<string, unknown>} */
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      continue;
    }
    out[k] = Object.hasOwn(base, k) ? mergeConfig(base[k], v) : v;
  }
  return out;
}

/**
 * @param {unknown} x
 * @returns {x is Record<string, unknown>}
 */
export function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

/**
 * The reset body's config and keys, as PHP reads them (`is_array` checks; a list counts too).
 * @param {unknown} body
 * @returns {{ config: Record<string, unknown>, keys: Record<string, Record<string, string>> }}
 */
export function resetState(body) {
  const b = isObject(body) ? body : {};
  const config = isObject(b.config) ? b.config : Array.isArray(b.config) ? listToObject(b.config) : {};
  /** @type {Record<string, Record<string, string>>} */
  let keys = CONFORMANCE_DEFAULT_KEYS;
  if (isObject(b.keys) || Array.isArray(b.keys)) {
    keys = {};
    for (const [provider, fields] of Object.entries(b.keys)) {
      /** @type {Record<string, string>} */
      const f = {};
      if (isObject(fields) || Array.isArray(fields)) {
        for (const [field, value] of Object.entries(fields)) {
          f[field] = phpStringish(value);
        }
      } else if (fields !== null && fields !== undefined) {
        f['0'] = phpStringish(fields);
      }
      keys[provider] = f;
    }
  }
  return { config, keys };
}

/** @param {unknown[]} list */
function listToObject(list) {
  /** @type {Record<string, unknown>} */
  const out = {};
  list.forEach((v, i) => {
    out[String(i)] = v;
  });
  return out;
}

/**
 * PHP's (string) cast of a JSON value, for key values.
 * @param {unknown} v
 * @returns {string}
 */
function phpStringish(v) {
  if (v === true) {
    return '1';
  }
  if (v === false || v === null || v === undefined) {
    return '';
  }
  return String(v);
}

/**
 * The fixture website served to the crawler, byte for byte as tools/conformance-server.php's
 * conformance_site().
 * @returns {Map<string, { status: number, type: string, body: string }>}
 */
export function conformanceSite() {
  /** @param {string} title @param {string} body */
  const page = (title, body) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + title
    + '</title><meta name="description" content="' + title + ' at Conformance Site"></head><body><header><nav><a href="/">Home</a> <a href="/villas">Villas</a> <a href="/contact">Contact</a></nav></header><main><h1>'
    + title + '</h1>' + body + '</main><footer>Conformance Site, Dubai</footer></body></html>';
  const html = 'text/html; charset=utf-8';
  return new Map([
    ['https://example.ae/robots.txt', { status: 200, type: 'text/plain', body: 'User-agent: *\nDisallow: /private\nSitemap: https://example.ae/sitemap.xml\n' }],
    ['https://example.ae/sitemap.xml', { status: 200, type: 'application/xml', body: '<?xml version="1.0" encoding="UTF-8"?>'
      + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
      + '<url><loc>https://example.ae/</loc></url><url><loc>https://example.ae/villas</loc></url>'
      + '<url><loc>https://example.ae/contact</loc></url><url><loc>https://example.ae/private/secret</loc></url></urlset>' }],
    ['https://example.ae/', { status: 200, type: html, body: page('Conformance Site real estate', '<p>Conformance Site helps families find villas and apartments in Dubai. We list homes for sale and rent across Dubai Hills, Dubai Marina and Jumeirah Village Circle.</p><p>Our team arranges viewings seven days a week and explains every step of the buying process.</p>') }],
    ['https://example.ae/villas', { status: 200, type: html, body: page('Dubai Hills villas', '<p>We have four bedroom villas in Dubai Hills Estate with private gardens and pools. Prices for Dubai Hills villas start from 4.2 million dirhams.</p><p>Each Dubai Hills villa comes with two covered parking spaces and access to the community park and golf course.</p>') }],
    ['https://example.ae/contact', { status: 200, type: html, body: page('Contact the Conformance Site team', '<p>Call or message the Conformance Site sales team on WhatsApp. Our office in Business Bay is open Monday to Friday from nine to six.</p><p>Email sales at example.ae for brochures and floor plans.</p>') }],
    ['https://example.ae/private/secret', { status: 200, type: html, body: page('Private page', '<p>This page is disallowed by robots.txt and must never be indexed by the crawler.</p>') }],
  ]);
}

const SITE = conformanceSite();
const encoder = new TextEncoder();

/**
 * @typedef {object} Exchange
 * @property {'GET'|'POST'|string} method
 * @property {string} url
 * @property {Record<string, string>} headers
 * @property {string|null} body
 * @property {number} [maxBytes]  GET only (default 2,000,000)
 *
 * @typedef {object} Outbound   one entry of GET /__yuzu_test/outbound
 * @property {string} method
 * @property {string} url
 * @property {string} host
 * @property {string|null} model
 *
 * @typedef {object} FakeAnswer
 * @property {number} status
 * @property {Record<string, string>} headers
 * @property {string} body
 * @property {Uint8Array} bytes
 * @property {Outbound} log
 */

/**
 * PHP's ConformanceTransport::post() and get(): the answer to one outgoing request, and its log
 * entry. Nothing reaches the network.
 * @param {Exchange} req
 * @returns {FakeAnswer}
 */
export function fakeExchange(req) {
  const host = String(parseUrlComponent(req.url, 'host') ?? '');
  if (req.method.toUpperCase() === 'POST') {
    /** @type {unknown} */
    let json = null;
    try {
      json = JSON.parse(req.body ?? '');
    } catch {
      json = null;
    }
    const data = isObject(json) ? json : {};
    const model = data.model === undefined || data.model === null ? null : phpStringish(data.model);
    const log = { method: 'POST', url: req.url, host, model };
    if (badKey(req.headers)) {
      return answer(401, { error: { message: 'Invalid API key', type: 'invalid_request_error' } }, log);
    }
    let last = '';
    const messages = Array.isArray(data.messages) ? data.messages : isObject(data.messages) ? Object.values(data.messages) : [];
    for (const m of messages) {
      if (isObject(m) && (m.role ?? '') === 'user') {
        const content = m.content ?? '';
        last = typeof content === 'string' ? content : JSON.stringify(content);
      }
    }
    if (last.includes('#fail')) {
      return answer(500, { error: { message: 'Simulated server error' } }, log);
    }
    let text = 'This is a mock answer from the conformance server.';
    if (last.includes('#noinfo')) {
      text = "I don't have that information.\n[[no-info]]";
    }
    if (last.includes('#lead')) {
      text += '\n\nI can pass your details to the team.\n[[lead]]';
    }
    const modelText = data.model === undefined || data.model === null ? '' : phpStringish(data.model);
    if (req.url.includes('api.anthropic.com')) {
      return answer(200, {
        id: 'msg_conformance', type: 'message', role: 'assistant', model: modelText,
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1200, output_tokens: 80 },
      }, log);
    }
    return answer(200, {
      id: 'chatcmpl-conformance', object: 'chat.completion', model: modelText,
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 },
    }, log);
  }

  const log = { method: 'GET', url: req.url, host, model: null };
  const page = SITE.get(req.url);
  if (page !== undefined) {
    const bytes = encoder.encode(page.body).subarray(0, Math.max(0, req.maxBytes ?? 2_000_000));
    return { status: page.status, headers: { 'content-type': page.type }, body: new TextDecoder().decode(bytes), bytes, log };
  }
  if (host === 'example.ae' || host === 'www.example.ae') {
    return { status: 404, headers: { 'content-type': 'text/html' }, body: 'Not found', bytes: encoder.encode('Not found'), log };
  }
  // Any other host is an AI provider's model list
  if (badKey(req.headers)) {
    return answer(401, { error: { message: 'Invalid API key' } }, log);
  }
  const ids = ['conformance-model-a', 'conformance-model-b'];
  return answer(200, {
    object: 'list',
    data: ids.map((id) => ({ id, object: 'model', display_name: id })),
    models: ids.map((id) => ({ name: id })),
    result: ids.map((id) => ({ name: id })),
    success: true,
    has_more: false,
  }, log);
}

/**
 * @param {Record<string, string>} headers
 * @returns {boolean}
 */
function badKey(headers) {
  for (const [name, value] of Object.entries(headers ?? {})) {
    const n = name.toLowerCase();
    if ((n === 'authorization' || n === 'x-api-key' || n === 'api-key') && String(value).includes('invalid')) {
      return true;
    }
  }
  return false;
}

/**
 * @param {number} status
 * @param {unknown} body
 * @param {Outbound} log
 * @returns {FakeAnswer}
 */
function answer(status, body, log) {
  const text = JSON.stringify(body);
  return { status, headers: { 'content-type': 'application/json' }, body: text, bytes: encoder.encode(text), log };
}

/**
 * The table prefix of an instance on a shared MySQL, Postgres or D1 database: `t` + the first 8
 * hex of sha256(instance) + `_` (spec 20.3).
 * @param {string} instance
 * @returns {Promise<string>}
 */
export async function instancePrefix(instance) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(instance)));
  let hex = '';
  for (const b of digest.subarray(0, 4)) {
    hex += b.toString(16).padStart(2, '0');
  }
  return 't' + hex + '_';
}

/**
 * A control-route JSON answer, as conformance_json() sends it.
 * @param {number} status
 * @param {unknown} body
 * @returns {Response}
 */
export function controlJson(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export const NOT_RESET = { ok: false, error: 'not_reset', message: 'POST /__yuzu_test/reset first' };

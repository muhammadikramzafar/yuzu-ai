// @ts-check
/**
 * N5 test helpers: makeYuzu() is PHP's make_yuzu() (tests/support.php): a Yuzu app on a fresh
 * SQLite file with the test secret, host config site "Test Site" at https://example.ae, the
 * bundled resources and a test runtime. `call()` sends one public API request.
 */

import { createYuzu } from '../src/app.js';
import { YuzuRequest } from '../src/http/request.js';
import { TEST_SECRET, fileResources, testRuntime } from './support.js';
import { openDatabase } from './store-support.js';

export { TEST_SECRET };
export const SITE = 'https://example.ae';
export const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);

/**
 * Deep merge for host config (objects key by key; lists and scalars replace).
 * @param {any} a
 * @param {any} b
 * @returns {any}
 */
export function merge(a, b) {
  if (a === null || typeof a !== 'object' || Array.isArray(a) || b === null || typeof b !== 'object' || Array.isArray(b)) {
    return b;
  }
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = Object.hasOwn(a, k) ? merge(a[k], v) : v;
  }
  return out;
}

/**
 * @typedef {object} Made
 * @property {import('../src/app.js').YuzuApp} app
 * @property {ReturnType<typeof testRuntime>} runtime
 * @property {import('../src/store/database.js').Database} db
 * @property {() => Promise<import('../src/yuzu.js').Yuzu>} yuzu
 * @property {(method: string, path: string, opts?: CallOptions) => Promise<Reply>} call
 * @property {(path: string, body?: unknown, opts?: CallOptions) => Promise<Reply>} post
 * @property {() => Promise<void>} close
 */

/**
 * @typedef {object} CallOptions
 * @property {Record<string, string>} [headers]
 * @property {string|null} [origin]   default SITE; null = no Origin header
 * @property {string} [ip]
 * @property {string|null} [country]
 * @property {string} [raw]           raw body text
 */

/**
 * @typedef {object} Reply
 * @property {number} status
 * @property {Readonly<Record<string, string>>} headers
 * @property {any} data
 * @property {string|Uint8Array} body
 */

/**
 * @param {Record<string, any>} [options] createYuzu options; `config` is merged into the default host config
 * @param {{ t?: { after(fn: () => unknown): void }, now?: number, runtime?: Record<string, any>, kind?: import('./store-support.js').StoreKind }} [env]
 * @returns {Promise<Made>}
 */
export async function makeYuzu(options = {}, env = {}) {
  const runtime = testRuntime({ resources: fileResources(), now: env.now ?? T0, ...(env.runtime ?? {}) });
  const opened = await openDatabase(env.kind ?? 'sqlite');
  const { config, ...rest } = options;
  const app = createYuzu({
    secret: TEST_SECRET,
    database: opened.db,
    runtime,
    ...rest,
    config: merge({ site: { name: 'Test Site', url: SITE } }, config ?? {}),
  });
  await app.install();

  /** @type {Made['call']} */
  const call = async (method, path, opts = {}) => {
    /** @type {Record<string, string>} */
    const headers = { 'content-type': 'application/json', ...(opts.headers ?? {}) };
    const origin = opts.origin === undefined ? SITE : opts.origin;
    if (origin !== null) {
      headers.origin = origin;
    }
    const res = await app.api(new YuzuRequest({
      method,
      path,
      headers,
      body: opts.raw ?? '',
      ip: opts.ip ?? '203.0.113.9',
      country: opts.country ?? null,
    }));
    let data = null;
    if (typeof res.body === 'string' && res.body !== '') {
      try {
        data = JSON.parse(res.body);
      } catch {
        data = null;
      }
    }
    return { status: res.status, headers: res.headers, data, body: res.body };
  };
  let closed = false;
  const close = async () => {
    if (!closed) {
      closed = true;
      await opened.cleanup();
    }
  };
  env.t?.after(close);
  return {
    app,
    runtime,
    db: opened.db,
    yuzu: () => app.scope(),
    call,
    post: (path, body = {}, opts = {}) => call('POST', path, { ...opts, raw: JSON.stringify(body) }),
    close,
  };
}

/**
 * The completion an OpenAI-compatible provider sends (PHP FakeTransport::ok()).
 * @param {string} text
 */
export function okCompletion(text) {
  return {
    choices: [{ message: { content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

/**
 * A provider whose replies are given per call (text, or a function of the messages); records messages.
 */
export class ReplyProvider {
  /**
   * @param {string} name
   * @param {string | ((messages: { role: string, content: string }[]) => string|null)} reply null = fail
   */
  constructor(name, reply) {
    this.name = name;
    this.reply = reply;
    /** @type {{ role: string, content: string }[][]} */
    this.messages = [];
    /** @type {Record<string, unknown>[]} */
    this.options = [];
  }

  /**
   * @param {{ role: string, content: string }[]} messages
   * @param {Record<string, unknown>} [options]
   */
  async generate(messages, options = {}) {
    const { Result } = await import('../src/providers/result.js');
    this.messages.push(messages);
    this.options.push(options);
    const text = typeof this.reply === 'function' ? this.reply(messages) : this.reply;
    const r = new Result();
    r.provider = this.name;
    r.model = 'm';
    r.ok = text !== null;
    r.status = r.ok ? 'ok' : 'error';
    r.text = text ?? '';
    return r;
  }

  slot() {
    return this.name + ':m';
  }

  provider() {
    return this.name;
  }

  model() {
    return 'm';
  }
}

// @ts-check
/**
 * N6 test helpers: ports of the admin helpers in packages/php-core/tests/AdminTest.php
 * (AdminClient, admin_yuzu(), admin_client()) on top of makeYuzu() from n5-support.js.
 *
 * Like PHP, requests use Host "admin.test" and, for writes, Origin "http://admin.test" (https
 * requests: "https://admin.test"). The client keeps the session cookie and the CSRF token from the
 * last answer (PHP AdminClient::call): `cookie` is the "yuzu_admin=..." part of Set-Cookie (null
 * after logout) and `csrf` the "csrf" member of the last JSON answer that had one.
 */

import { YuzuRequest } from '../src/http/request.js';
import { FakeTransport } from './n4-support.js';
import { TEST_SECRET, T0, makeYuzu } from './n5-support.js';
import { createYuzu } from '../src/app.js';
import { fileResources, testRuntime } from './support.js';
import { openDatabase } from './store-support.js';

export { FakeTransport };
export const ADMIN_HOST = 'admin.test';
export const ADMIN_PASSWORD = 'correct horse battery';

/**
 * @typedef {object} AdminOptions
 * @property {string|null} [origin]   undefined = same-origin default on writes; null = no Origin header
 * @property {Record<string, string|null>} [headers] extra headers; a null value removes a default one
 * @property {unknown} [body]         JSON-encoded unless `raw` is given
 * @property {string} [raw]           raw body text
 * @property {string|null} [cookie]   undefined = this client's cookie; null = none
 * @property {string|null} [csrf]     undefined = this client's token; null = none
 * @property {string} [ip]
 * @property {boolean} [https]
 */

/**
 * @typedef {object} AdminReply
 * @property {number} status
 * @property {Readonly<Record<string, string>>} headers
 * @property {any} data               the parsed JSON body (null when not JSON)
 * @property {string|Uint8Array} body
 */

/** A browser-like admin client: keeps the cookie and the CSRF token (PHP AdminClient). */
export class AdminClient {
  /**
   * @param {{ app: import('../src/app.js').YuzuApp }} y
   * @param {string} [ip]
   */
  constructor(y, ip = '10.1.1.1') {
    this.y = y;
    this.ip = ip;
    /** @type {string|null} */
    this.cookie = null;
    /** @type {string|null} */
    this.csrf = null;
    /** @type {AdminReply|null} */
    this.last = null;
  }

  /**
   * PHP AdminClient::call($method, $path, $body, $headers) as one options object.
   * @param {string} method
   * @param {string} path e.g. '/api/session'
   * @param {AdminOptions} [o]
   * @returns {Promise<AdminReply>}
   */
  async call(method, path, o = {}) {
    const https = o.https ?? false;
    const write = method !== 'GET' && method !== 'HEAD';
    /** @type {Record<string, string>} */
    const h = { host: ADMIN_HOST, 'content-type': 'application/json' };
    const origin = o.origin === undefined ? (write ? (https ? 'https://' : 'http://') + ADMIN_HOST : null) : o.origin;
    if (origin !== null && (write || o.origin !== undefined)) {
      h.origin = origin;
    }
    const csrf = o.csrf === undefined ? this.csrf : o.csrf;
    if (write && csrf !== null) {
      h['x-yuzu-csrf'] = csrf;
    }
    const cookie = o.cookie === undefined ? this.cookie : o.cookie;
    if (cookie !== null) {
      h.cookie = 'other=1; ' + cookie;
    }
    for (const [k, v] of Object.entries(o.headers ?? {})) {
      if (v === null) {
        delete h[k.toLowerCase()];
      } else {
        h[k.toLowerCase()] = v;
      }
    }
    const body = o.raw ?? (o.body === undefined || o.body === null ? '' : JSON.stringify(o.body));
    const res = await this.y.app.admin(new YuzuRequest({ method, path, headers: h, body, ip: o.ip ?? this.ip, https }));
    const set = res.headers['Set-Cookie'];
    if (set !== undefined) {
      this.cookie = set.split(';')[0];
      if (this.cookie === 'yuzu_admin=') {
        this.cookie = null;
      }
    }
    /** @type {any} */
    let data = null;
    if (typeof res.body === 'string' && res.body !== '') {
      try {
        data = JSON.parse(res.body);
      } catch {
        data = null;
      }
    }
    if (data !== null && typeof data === 'object' && !Array.isArray(data) && Object.hasOwn(data, 'csrf')) {
      this.csrf = data.csrf;
    }
    return (this.last = { status: res.status, headers: res.headers, data, body: res.body });
  }

  /**
   * PHP AdminClient::json(): call, assert the status (default 200), return the parsed answer.
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {number} [status]
   * @returns {Promise<any>}
   */
  async json(method, path, body, status = 200) {
    const r = await this.call(method, path, { body });
    if (r.status !== status) {
      throw new Error(`${method} ${path}: expected ${status}, got ${r.status} ${String(r.body)}`);
    }
    return r.data ?? {};
  }
}

/**
 * @typedef {import('./n5-support.js').Made & {
 *   client: AdminClient,
 *   newClient: (ip?: string) => AdminClient,
 *   admin: (method: string, path: string, o?: AdminOptions) => Promise<AdminReply>,
 *   login: (password?: string) => Promise<any>,
 *   transport: FakeTransport,
 * }} AdminMade
 */

/**
 * makeYuzu() with the host config REPLACED by options.config (PHP array_merge of make_yuzu's defaults).
 * @param {Record<string, any>} options
 * @param {NonNullable<Parameters<typeof makeYuzu>[1]>} env
 * @returns {Promise<import('./n5-support.js').Made>}
 */
async function makeYuzuReplacingConfig(options, env) {
  const runtime = testRuntime({ resources: fileResources(), now: env.now ?? T0, ...(env.runtime ?? {}) });
  const opened = await openDatabase(env.kind ?? 'sqlite');
  const app = createYuzu({ secret: TEST_SECRET, database: opened.db, runtime, ...options });
  await app.install();
  let closed = false;
  const close = async () => {
    if (!closed) {
      closed = true;
      await opened.cleanup();
    }
  };
  env.t?.after(close);
  // call()/post() (the public API) are not used by the admin tests with a replaced config
  const notUsed = async () => {
    throw new Error('call()/post() are not available when config is replaced');
  };
  return { app, runtime, db: opened.db, yuzu: () => app.scope(), call: notUsed, post: notUsed, close };
}

/**
 * PHP admin_yuzu() + admin_client(): a Yuzu app with a FakeTransport (y.transport, also
 * y.runtime.transport) and a default client. As in PHP `options.config` REPLACES the default host
 * config (array_merge), so `config: {}` means no site.name / site.url.
 * @param {Record<string, any>} [options] createYuzu options
 * @param {Parameters<typeof makeYuzu>[1]} [env]
 * @returns {Promise<AdminMade>}
 */
export async function makeAdmin(options = {}, env = {}) {
  const transport = env.runtime?.transport ?? new FakeTransport();
  const opts = { admin: { crawler: { delay_ms: 0 } }, ...options };
  const runtimeEnv = { ...env, runtime: { ...(env.runtime ?? {}), transport } };
  const y = Object.hasOwn(opts, 'config') ? await makeYuzuReplacingConfig(opts, runtimeEnv) : await makeYuzu(opts, runtimeEnv);
  const client = new AdminClient(y);
  return Object.assign(y, {
    client,
    transport,
    newClient: (/** @type {string} */ ip) => new AdminClient(y, ip),
    admin: (/** @type {string} */ method, /** @type {string} */ path, /** @type {AdminOptions} */ o = {}) => client.call(method, path, o),
    /**
     * Setup with the right code (PHP admin_client()), or a login when setup is done.
     * @param {string} [password]
     */
    async login(password = ADMIN_PASSWORD) {
      const code = await (await y.yuzu()).crypto().setupCode();
      return client.json('POST', '/api/setup', { code, password });
    },
  });
}

// The conformance control routes on the Worker (spec/v0.3.md 18.3, 20.3). Test only: never deploy.
//
// It follows spec/conformance/README.md and packages/node-core/test/conformance-server.js: the real
// createWorker() (the template's entry) per instance, one local D1 database, instance tables
// t<8 hex of sha256(instance)>_, a fake outgoing fetch (fixture site, mock providers, DoH answering
// 93.184.215.14) that records every request for GET /__yuzu_test/outbound.
//
//   wrangler dev -c templates/cloudflare/test/wrangler.test.toml --local --port 8797
//   or: node packages/node-core/test/conformance-worker-host.js   (the same module in Miniflare)

import { createWorker } from '@yuzu-ai/core/worker';
import {
  ADMIN_PATH, CONFORMANCE_PUBLIC_IP, CONFORMANCE_SECRET, CONTROL_PATH, INSTANCE_PATTERN, NOT_RESET, PUBLIC_PATH,
  controlJson, defaultConfig, fakeExchange, instancePrefix, mergeConfig, resetState,
} from '../../../packages/node-core/test/conformance-fixture.js';
import { Crypto } from '../../../packages/node-core/src/support/crypto.js';
import { createYuzu } from '../../../packages/node-core/src/app.js';

/** @typedef {{ worker: ReturnType<typeof createWorker>, env: Record<string, unknown>, app: any, outbound: any[] }} Instance */

/** @type {Map<string, Instance>} */
const instances = new Map();
let setupCodePromise = null;

/** @param {Record<string, unknown>} env */
async function wipe(env, prefix) {
  const db = /** @type {any} */ (env.DB);
  const like = prefix.replace(/_/g, '\\_') + '%';
  const rows = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? ESCAPE '\\'").bind(like).all()).results;
  let left = rows.map((r) => String(r.name)).filter((n) => /^[A-Za-z0-9_]+$/.test(n) && n.startsWith(prefix));
  for (let pass = 0; left.length > 0 && pass < 10; pass++) {
    const failed = [];
    for (const name of left) {
      try {
        await db.prepare('DROP TABLE IF EXISTS "' + name + '"').run();
      } catch {
        failed.push(name);
      }
    }
    left = failed;
  }
  if (left.length > 0) {
    throw new Error('could not drop the tables of the instance');
  }
}

/**
 * The fake fetch of one instance: DoH answers the public address, everything else is a fixture
 * exchange that is logged.
 * @param {any[]} outbound
 * @returns {typeof fetch}
 */
function fakeFetch(outbound) {
  return async (input, init = {}) => {
    const req = input instanceof Request ? input : null;
    const url = req ? req.url : String(input);
    if (url.startsWith('https://cloudflare-dns.com/dns-query')) {
      const type = new URL(url).searchParams.get('type');
      const name = new URL(url).searchParams.get('name');
      return Response.json({ Status: 0, Answer: type === 'A' ? [{ name, type: 1, TTL: 60, data: CONFORMANCE_PUBLIC_IP }] : [] });
    }
    const method = (init.method ?? req?.method ?? 'GET').toUpperCase();
    /** @type {Record<string, string>} */
    const headers = {};
    new Headers(init.headers ?? req?.headers ?? {}).forEach((v, k) => {
      headers[k] = v;
    });
    const body = typeof init.body === 'string' ? init.body : null;
    const a = fakeExchange({ method, url, headers, body });
    outbound.push(a.log);
    return new Response(a.bytes, { status: a.status, headers: a.headers });
  };
}

/** @param {string} id @param {Record<string, unknown>} baseEnv @param {unknown} body */
async function reset(id, baseEnv, body) {
  const old = instances.get(id);
  instances.delete(id);
  const prefix = await instancePrefix(id);
  await wipe(baseEnv, prefix);
  const state = resetState(body);
  const config = mergeConfig(defaultConfig(), state.config);
  /** @type {any[]} */
  const outbound = [];
  /** @type {Instance} */
  const inst = { worker: null, env: null, app: null, outbound };
  const worker = createWorker({
    config: () => /** @type {Record<string, unknown>} */ (config),
    fetch: fakeFetch(outbound),
    publicPath: PUBLIC_PATH,
    adminPath: ADMIN_PATH,
    options: () => ({
      mailer: async () => true,
      webhookResolver: () => [CONFORMANCE_PUBLIC_IP],
      crawlResolver: () => [CONFORMANCE_PUBLIC_IP],
    }),
    createYuzu: (options) => {
      // The conformance contract has no country source unless a test sets one, like the PHP
      // reference server. Miniflare fills in request.cf.country, so drop the Worker's built-in
      // source here (the option and the per-request country); worker-runtime.test.js covers
      // request.cf.country itself.
      const { country: _builtIn, ...rest } = /** @type {Record<string, unknown>} */ (options);
      const app = createYuzu(rest);
      const handle = app.handle.bind(app);
      inst.app = Object.assign(Object.create(Object.getPrototypeOf(app)), app, {
        handle: (/** @type {Request} */ req, /** @type {Record<string, unknown>} */ meta = {}) => handle(req, { ...meta, country: null }),
      });
      return inst.app;
    },
  });
  inst.worker = worker;
  // A fresh env object per instance: the Worker builds its app once per env object
  inst.env = { ...baseEnv, YUZU_SECRET: CONFORMANCE_SECRET, YUZU_TABLE_PREFIX: prefix };
  delete inst.env.YUZU_DEV;
  // Builds the app and installs the schema
  const warm = await worker.fetch(new Request('https://example.ae' + PUBLIC_PATH + 'health'), inst.env);
  if (warm.status !== 200) {
    throw new Error('instance did not start: ' + warm.status + ' ' + await warm.text());
  }
  const yuzu = await inst.app.scope();
  for (const [provider, fields] of Object.entries(state.keys)) {
    for (const [field, value] of Object.entries(fields)) {
      await yuzu.settings().saveKey(provider, field, value);
    }
  }
  outbound.length = 0;
  instances.set(id, inst);
  void old;
  setupCodePromise ??= Crypto.create(CONFORMANCE_SECRET).then((c) => c.setupCode());
  return { ok: true, instance: id, setup_code: await setupCodePromise, public_api: PUBLIC_PATH, admin: ADMIN_PATH };
}

export default {
  /** @param {Request} request @param {Record<string, unknown>} env @param {any} ctx */
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const id = request.headers.get('x-yuzu-test-instance') ?? 'default';
    if (!INSTANCE_PATTERN.test(id)) {
      return controlJson(400, { ok: false, error: 'bad_instance' });
    }
    try {
      if (url.pathname.startsWith(CONTROL_PATH)) {
        const route = url.pathname.slice(CONTROL_PATH.length);
        if (route === 'reset' && request.method === 'POST') {
          /** @type {unknown} */
          let json = null;
          try {
            json = JSON.parse(await request.text());
          } catch {
            json = null;
          }
          return controlJson(200, await reset(id, env, json));
        }
        if (route === 'outbound' && request.method === 'GET') {
          return controlJson(200, { ok: true, requests: instances.get(id)?.outbound ?? [] });
        }
        if (route === 'outbound' && request.method === 'DELETE') {
          const inst = instances.get(id);
          if (inst) {
            inst.outbound.length = 0;
          }
          return controlJson(200, { ok: true });
        }
        return controlJson(404, { ok: false, error: 'not_found' });
      }
      const inst = instances.get(id);
      if (!inst) {
        return controlJson(409, NOT_RESET);
      }
      if (!url.pathname.startsWith(PUBLIC_PATH) && !url.pathname.startsWith(ADMIN_PATH.slice(0, -1))) {
        return controlJson(404, { ok: false, error: 'not_found' });
      }
      return await inst.worker.fetch(request, inst.env, ctx);
    } catch (e) {
      console.error('conformance worker: ' + (e instanceof Error ? e.stack : String(e)));
      return controlJson(500, { ok: false, error: 'server_error' });
    }
  },
};

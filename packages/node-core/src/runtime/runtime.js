// @ts-check
/**
 * The Runtime object (spec/v0.3.md 5.1): everything platform-specific the shared core needs.
 * The shared core never imports node:*, cloudflare:* or a driver; it receives a Runtime.
 *
 * Implementations: nodeRuntime() (`@yuzu-ai/core/node`, N7), the Worker's (built inside
 * createWorker(), N7) and testRuntime() below.
 */

import { InvalidArgumentError } from '../support/errors.js';
import { noResponse } from '../http/transport.js';

/** @typedef {import('../http/transport.js').Transport} Transport */
/** @typedef {import('../http/transport.js').OutRequest} OutRequest */
/** @typedef {import('../http/transport.js').OutResponse} OutResponse */

/**
 * Read-only bundled files under `resources/` (synced copies, spec/v0.3.md 2.1). Paths are
 * relative and checked with checkResourcePath() before the runtime is asked. null = missing.
 * @typedef {{ text(path: string): Promise<string|null>, bytes(path: string): Promise<Uint8Array|null> }} Resources
 */

/** @typedef {'error'|'warn'|'info'} LogLevel */

/**
 * @typedef {object} RuntimeCapabilities
 * @property {boolean} pinning        the transport can connect to given addresses and check the connected one
 * @property {boolean} privateEgress  outgoing requests can reach private, loopback or link-local addresses
 */

/**
 * @typedef {object} Runtime
 * @property {'node'|'worker'|'test'} name
 * @property {() => number} now                              epoch milliseconds
 * @property {(ms: number) => Promise<void>} sleep
 * @property {(n: number) => Uint8Array} randomBytes        crypto.getRandomValues
 * @property {Transport} transport                           outgoing HTTP (5.2)
 * @property {(host: string) => Promise<string[]>} resolve    A + AAAA addresses, [] when unresolved
 * @property {Resources} resources                           read-only bundled files (5.3)
 * @property {Readonly<Record<string, string|undefined>>} env YUZU_* lookups (keys, dev)
 * @property {(level: LogLevel, message: string) => void} log
 * @property {RuntimeCapabilities} capabilities
 */

/** Resource paths: relative, lower-case segments, known extensions (spec/v0.3.md 5.3). */
export const RESOURCE_PATH = /^[a-z0-9_\-]+(\/[a-z0-9_\-]+)*\.(json|txt|js|css|woff2)$/;

/**
 * Throws InvalidArgumentError unless `path` is an allowed resource path (no "..", no absolute path).
 * @param {string} path
 * @returns {string} the path
 */
export function checkResourcePath(path) {
  if (typeof path !== 'string' || !RESOURCE_PATH.test(path)) {
    throw new InvalidArgumentError('Yuzu: invalid resource path');
  }
  return path;
}

/**
 * Random bytes from WebCrypto (crypto.getRandomValues; at most 65,536 per call, so chunked).
 * @param {number} n
 * @returns {Uint8Array}
 */
export function webRandomBytes(n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) {
    crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  }
  return out;
}

/**
 * A scripted transport for tests: records every request in `calls` and answers with `script`
 * (a function, or a list of answers used in order; the last one repeats). Answers may omit
 * fields: status 200, empty headers and body, no error by default. Without a script every
 * request fails with `{ status: 0, error: 'no route (test transport)' }`.
 * @typedef {Partial<OutResponse> | ((req: OutRequest) => Partial<OutResponse> | Promise<Partial<OutResponse>>)} ScriptStep
 * @typedef {Transport & { calls: OutRequest[] }} FakeTransport
 * @param {ScriptStep | ScriptStep[]} [script]
 * @returns {FakeTransport}
 */
export function fakeTransport(script) {
  /** @type {OutRequest[]} */
  const calls = [];
  let step = 0;
  return {
    calls,
    async send(req) {
      calls.push(req);
      /** @type {ScriptStep|undefined} */
      let next;
      if (Array.isArray(script)) {
        next = script[Math.min(step, script.length - 1)];
        step++;
      } else {
        next = script;
      }
      if (next === undefined) {
        return noResponse('no route (test transport)');
      }
      const answer = typeof next === 'function' ? await next(req) : next;
      return {
        status: answer.status ?? 200,
        headers: answer.headers ?? {},
        body: answer.body ?? '',
        error: answer.error ?? null,
        timedOut: answer.timedOut ?? false,
      };
    },
  };
}

/**
 * In-memory resources for tests: paths → text or bytes.
 * @param {Record<string, string|Uint8Array>} files
 * @returns {Resources}
 */
export function memoryResources(files) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8');
  return {
    async text(path) {
      checkResourcePath(path);
      const f = Object.prototype.hasOwnProperty.call(files, path) ? files[path] : undefined;
      if (f === undefined) {
        return null;
      }
      return typeof f === 'string' ? f : decoder.decode(f);
    },
    async bytes(path) {
      checkResourcePath(path);
      const f = Object.prototype.hasOwnProperty.call(files, path) ? files[path] : undefined;
      if (f === undefined) {
        return null;
      }
      return typeof f === 'string' ? encoder.encode(f) : f;
    },
  };
}

/**
 * @typedef {object} TestRuntimeOptions
 * @property {number} [now]              start of the fake clock (epoch ms; default 2026-12-08T00:00:00Z)
 * @property {boolean} [realSleep]       sleep() really waits (default: it only advances the clock)
 * @property {(n: number) => Uint8Array} [randomBytes]
 * @property {Transport} [transport]     default fakeTransport() with no script
 * @property {Record<string, string[]> | ((host: string) => Promise<string[]>|string[])} [resolve]
 * @property {Resources} [resources]     default: empty memoryResources()
 * @property {Record<string, string|undefined>} [env]
 * @property {Partial<RuntimeCapabilities>} [capabilities] default pinning and privateEgress true (like Node)
 */

/**
 * @typedef {Runtime & {
 *   logs: { level: LogLevel, message: string }[],
 *   advance(ms: number): void,
 *   setNow(ms: number): void,
 * }} TestRuntime
 */

/**
 * A Runtime for tests: a controllable clock, a scripted transport, a host map for DNS,
 * in-memory resources, an env object and a log collector.
 * @param {TestRuntimeOptions} [opts]
 * @returns {TestRuntime}
 */
export function testRuntime(opts = {}) {
  let clock = opts.now ?? Date.UTC(2026, 11, 8, 0, 0, 0);
  /** @type {{ level: LogLevel, message: string }[]} */
  const logs = [];
  const resolveOpt = opts.resolve;
  return {
    name: 'test',
    now: () => clock,
    async sleep(ms) {
      if (opts.realSleep) {
        await new Promise((r) => setTimeout(r, ms));
      }
      clock += Math.max(0, ms);
    },
    randomBytes: opts.randomBytes ?? webRandomBytes,
    transport: opts.transport ?? fakeTransport(),
    async resolve(host) {
      if (typeof resolveOpt === 'function') {
        return [...(await resolveOpt(host))];
      }
      if (resolveOpt && Object.prototype.hasOwnProperty.call(resolveOpt, host)) {
        return [...resolveOpt[host]];
      }
      return [];
    },
    resources: opts.resources ?? memoryResources({}),
    env: Object.freeze({ ...(opts.env ?? {}) }),
    log(level, message) {
      logs.push({ level, message });
    },
    capabilities: { pinning: true, privateEgress: true, ...(opts.capabilities ?? {}) },
    logs,
    advance(ms) {
      clock += ms;
    },
    setNow(ms) {
      clock = ms;
    },
  };
}

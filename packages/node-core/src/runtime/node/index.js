// @ts-check
/**
 * `@yuzu-ai/core/node`: the Node runtime (spec/v0.3.md 5.1), the SMTP mailer (12.2) and the
 * Node storage drivers (7.1, package N2).
 *
 *   import { createYuzu } from '@yuzu-ai/core';
 *   import { nodeRuntime, sqlite } from '@yuzu-ai/core/node';
 *   const yuzu = createYuzu({ secret, database: await sqlite('/var/lib/yuzu/yuzu.sqlite'), runtime: nodeRuntime() });
 */

import { webRandomBytes } from '../runtime.js';
import { NodeTransport } from './transport.js';
import { nodeResolver } from './resolver.js';
import { nodeResources } from './resources.js';

export { NodeTransport, parsePins, ADDRESS_NOT_ALLOWED, POST_MAX_BYTES, CURL } from './transport.js';
export { nodeResolver } from './resolver.js';
export { nodeResources, RESOURCES_URL } from './resources.js';
export { smtpMailer } from './mail.js';
export { sqlite } from './sqlite.js';
export { mysql, mysqlConfig } from './mysql.js';
export { postgres } from './postgres.js';

/** @typedef {import('../runtime.js').Runtime} Runtime */
/** @typedef {import('../runtime.js').Resources} Resources */
/** @typedef {import('../runtime.js').LogLevel} LogLevel */
/** @typedef {import('../../http/transport.js').Transport} Transport */

/**
 * @typedef {object} NodeRuntimeOptions
 * @property {Readonly<Record<string, string|undefined>>} [env] default process.env (YUZU_* keys, YUZU_DEV)
 * @property {Transport} [transport] default new NodeTransport()
 * @property {import('./transport.js').NodeTransportOptions} [transportOptions] for the default transport (e.g. `ca`)
 * @property {(host: string) => Promise<string[]>} [resolve] default nodeResolver()
 * @property {Resources} [resources] default nodeResources() (the package's resources/ folder)
 * @property {(level: LogLevel, message: string) => void} [log] default console.error / console.warn / console.info with "Yuzu: "
 * @property {() => number} [now] default Date.now
 */

/**
 * The PHP `error_log('Yuzu: …')` format: one "Yuzu: " prefix (not doubled when the message has one).
 * @param {string} message
 * @returns {string}
 */
export function prefixed(message) {
  const m = String(message);
  return m.startsWith('Yuzu: ') || m.startsWith('Yuzu ') ? m : 'Yuzu: ' + m;
}

/**
 * The default logger: errors to console.error, warnings to console.warn, the rest to console.info.
 * @param {LogLevel} level
 * @param {string} message
 */
export function consoleLog(level, message) {
  const line = prefixed(message);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

/**
 * The Node runtime: NodeTransport (pinning, connected-address check), the system resolver,
 * the package's resources, process.env. Capabilities: pinning and private egress.
 * @param {NodeRuntimeOptions} [opts]
 * @returns {Runtime}
 */
export function nodeRuntime(opts = {}) {
  const log = opts.log ?? consoleLog;
  return {
    name: 'node',
    now: opts.now ?? (() => Date.now()),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
    randomBytes: webRandomBytes,
    transport: opts.transport ?? new NodeTransport(opts.transportOptions),
    resolve: opts.resolve ?? nodeResolver(),
    resources: opts.resources ?? nodeResources(),
    env: opts.env ?? process.env,
    log: (level, message) => log(level, prefixed(message)),
    capabilities: { pinning: true, privateEgress: true },
  };
}

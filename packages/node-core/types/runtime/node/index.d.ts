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
export function prefixed(message: string): string;
/**
 * The default logger: errors to console.error, warnings to console.warn, the rest to console.info.
 * @param {LogLevel} level
 * @param {string} message
 */
export function consoleLog(level: LogLevel, message: string): void;
/**
 * The Node runtime: NodeTransport (pinning, connected-address check), the system resolver,
 * the package's resources, process.env. Capabilities: pinning and private egress.
 * @param {NodeRuntimeOptions} [opts]
 * @returns {Runtime}
 */
export function nodeRuntime(opts?: NodeRuntimeOptions): Runtime;
export { nodeResolver } from "./resolver.js";
export { smtpMailer } from "./mail.js";
export { sqlite } from "./sqlite.js";
export { postgres } from "./postgres.js";
export type Runtime = import("../runtime.js").Runtime;
export type Resources = import("../runtime.js").Resources;
export type LogLevel = import("../runtime.js").LogLevel;
export type Transport = import("../../http/transport.js").Transport;
export type NodeRuntimeOptions = {
    /**
     * default process.env (YUZU_* keys, YUZU_DEV)
     */
    env?: Readonly<Record<string, string | undefined>> | undefined;
    /**
     * default new NodeTransport()
     */
    transport?: import("../../http/transport.js").Transport | undefined;
    /**
     * for the default transport (e.g. `ca`)
     */
    transportOptions?: import("./transport.js").NodeTransportOptions | undefined;
    /**
     * default nodeResolver()
     */
    resolve?: ((host: string) => Promise<string[]>) | undefined;
    /**
     * default nodeResources() (the package's resources/ folder)
     */
    resources?: import("../runtime.js").Resources | undefined;
    /**
     * default console.error / console.warn / console.info with "Yuzu: "
     */
    log?: ((level: LogLevel, message: string) => void) | undefined;
    /**
     * default Date.now
     */
    now?: (() => number) | undefined;
};
export { NodeTransport, parsePins, ADDRESS_NOT_ALLOWED, POST_MAX_BYTES, CURL } from "./transport.js";
export { nodeResources, RESOURCES_URL } from "./resources.js";
export { mysql, mysqlConfig } from "./mysql.js";

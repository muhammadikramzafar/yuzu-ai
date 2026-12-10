/**
 * Throws InvalidArgumentError unless `path` is an allowed resource path (no "..", no absolute path).
 * @param {string} path
 * @returns {string} the path
 */
export function checkResourcePath(path: string): string;
/**
 * Random bytes from WebCrypto (crypto.getRandomValues; at most 65,536 per call, so chunked).
 * @param {number} n
 * @returns {Uint8Array}
 */
export function webRandomBytes(n: number): Uint8Array;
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
export function fakeTransport(script?: ScriptStep | ScriptStep[]): FakeTransport;
/**
 * In-memory resources for tests: paths → text or bytes.
 * @param {Record<string, string|Uint8Array>} files
 * @returns {Resources}
 */
export function memoryResources(files: Record<string, string | Uint8Array>): Resources;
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
export function testRuntime(opts?: TestRuntimeOptions): TestRuntime;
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
export const RESOURCE_PATH: RegExp;
/**
 * A scripted transport for tests: records every request in `calls` and answers with `script`
 * (a function, or a list of answers used in order; the last one repeats). Answers may omit
 * fields: status 200, empty headers and body, no error by default. Without a script every
 * request fails with `{ status: 0, error: 'no route (test transport)' }`.
 */
export type ScriptStep = Partial<OutResponse> | ((req: OutRequest) => Partial<OutResponse> | Promise<Partial<OutResponse>>);
/**
 * A scripted transport for tests: records every request in `calls` and answers with `script`
 * (a function, or a list of answers used in order; the last one repeats). Answers may omit
 * fields: status 200, empty headers and body, no error by default. Without a script every
 * request fails with `{ status: 0, error: 'no route (test transport)' }`.
 */
export type FakeTransport = Transport & {
    calls: OutRequest[];
};
export type TestRuntimeOptions = {
    /**
     * start of the fake clock (epoch ms; default 2026-12-08T00:00:00Z)
     */
    now?: number | undefined;
    /**
     * sleep() really waits (default: it only advances the clock)
     */
    realSleep?: boolean | undefined;
    randomBytes?: ((n: number) => Uint8Array) | undefined;
    /**
     * default fakeTransport() with no script
     */
    transport?: import("../http/transport.js").Transport | undefined;
    resolve?: Record<string, string[]> | ((host: string) => Promise<string[]> | string[]) | undefined;
    /**
     * default: empty memoryResources()
     */
    resources?: Resources | undefined;
    env?: Record<string, string | undefined> | undefined;
    /**
     * default pinning and privateEgress true (like Node)
     */
    capabilities?: Partial<RuntimeCapabilities> | undefined;
};
export type TestRuntime = Runtime & {
    logs: {
        level: LogLevel;
        message: string;
    }[];
    advance(ms: number): void;
    setNow(ms: number): void;
};
export type Transport = import("../http/transport.js").Transport;
export type OutRequest = import("../http/transport.js").OutRequest;
export type OutResponse = import("../http/transport.js").OutResponse;
/**
 * Read-only bundled files under `resources/` (synced copies, spec/v0.3.md 2.1). Paths are
 * relative and checked with checkResourcePath() before the runtime is asked. null = missing.
 */
export type Resources = {
    text(path: string): Promise<string | null>;
    bytes(path: string): Promise<Uint8Array | null>;
};
export type LogLevel = "error" | "warn" | "info";
export type RuntimeCapabilities = {
    /**
     * the transport can connect to given addresses and check the connected one
     */
    pinning: boolean;
    /**
     * outgoing requests can reach private, loopback or link-local addresses
     */
    privateEgress: boolean;
};
export type Runtime = {
    name: "node" | "worker" | "test";
    /**
     * epoch milliseconds
     */
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    /**
     * crypto.getRandomValues
     */
    randomBytes: (n: number) => Uint8Array;
    /**
     * outgoing HTTP (5.2)
     */
    transport: Transport;
    /**
     * A + AAAA addresses, [] when unresolved
     */
    resolve: (host: string) => Promise<string[]>;
    /**
     * read-only bundled files (5.3)
     */
    resources: Resources;
    /**
     * YUZU_* lookups (keys, dev)
     */
    env: Readonly<Record<string, string | undefined>>;
    log: (level: LogLevel, message: string) => void;
    capabilities: RuntimeCapabilities;
};

/** @typedef {import('../runtime.js').Runtime} Runtime */
/** @typedef {import('../runtime.js').Resources} Resources */
/** @typedef {import('./resources.js').AssetsBinding} AssetsBinding */
/**
 * The Worker `env`: bindings and string vars/secrets.
 * @typedef {Record<string, unknown>} WorkerEnv
 */
/**
 * The part of YuzuApp (spec 14.1) the Worker uses.
 * @typedef {object} WorkerApp
 * @property {(request: Request, info: { ip: string, https: boolean, country?: string|null }) => Promise<Response>} handle
 * @property {() => Promise<number>} install
 * @property {(opts?: Record<string, unknown>) => Promise<object>} scheduled
 */
/**
 * @typedef {object} WorkerOptions
 * @property {Record<string, unknown> | ((env: WorkerEnv) => Record<string, unknown>)} [config] host config,
 *   merged over the env-derived config (objects key by key)
 * @property {Record<string, Record<string, string>> | ((env: WorkerEnv) => Record<string, Record<string, string>>)} [keys]
 * @property {string} [publicPath] default env.YUZU_PUBLIC_PATH, else '/yuzu/'
 * @property {string} [adminPath] default env.YUZU_ADMIN_PATH, else '/yuzu-admin/'
 * @property {(env: WorkerEnv) => Record<string, unknown>} [options] any other createYuzu() options (sources, onLead…)
 * @property {(options: Record<string, unknown>) => WorkerApp} [createYuzu] default: the core's createYuzu (tests may pass a fake)
 * @property {typeof fetch} [fetch] outgoing fetch (default globalThis.fetch)
 */
/**
 * @typedef {object} WorkerRuntimeOptions
 * @property {WorkerEnv} env
 * @property {typeof fetch} [fetch]
 * @property {Resources} [resources] default assetsResources(env.ASSETS)
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 */
/**
 * The string vars and secrets of env, without YUZU_DEV (dev mode is impossible on a Worker).
 * @param {WorkerEnv} env
 * @returns {Readonly<Record<string, string|undefined>>}
 */
export function workerEnvStrings(env: WorkerEnv): Readonly<Record<string, string | undefined>>;
/**
 * The Worker runtime (5.1): FetchTransport, DoH resolver, assets resources, env strings,
 * console logging. Capabilities: no pinning, no private egress.
 * @param {WorkerRuntimeOptions} opts
 * @returns {Runtime}
 */
export function workerRuntime(opts: WorkerRuntimeOptions): Runtime;
/**
 * The createYuzu() options for an env (16.4).
 * @param {WorkerEnv} env
 * @param {WorkerOptions} options
 * @param {Runtime} runtime
 * @returns {Record<string, unknown>}
 */
export function workerAppOptions(env: WorkerEnv, options: WorkerOptions, runtime: Runtime): Record<string, unknown>;
/**
 * @typedef {{ waitUntil(p: Promise<unknown>): void }} ExecutionContext
 * @typedef {{ cron?: string, scheduledTime?: number }} ScheduledController
 */
/**
 * The Worker: `{ fetch, scheduled }` (spec 14.6).
 * @param {WorkerOptions} [options]
 * @returns {{ fetch(request: Request, env: WorkerEnv, ctx?: ExecutionContext): Promise<Response>,
 *   scheduled(controller: ScheduledController, env: WorkerEnv, ctx?: ExecutionContext): Promise<void> }}
 */
export function createWorker(options?: WorkerOptions): {
    fetch(request: Request, env: WorkerEnv, ctx?: ExecutionContext): Promise<Response>;
    scheduled(controller: ScheduledController, env: WorkerEnv, ctx?: ExecutionContext): Promise<void>;
};
export { assetsResources } from "./resources.js";
export { d1 } from "../../store/drivers/d1.js";
export type Runtime = import("../runtime.js").Runtime;
export type Resources = import("../runtime.js").Resources;
export type AssetsBinding = import("./resources.js").AssetsBinding;
/**
 * The Worker `env`: bindings and string vars/secrets.
 */
export type WorkerEnv = Record<string, unknown>;
/**
 * The part of YuzuApp (spec 14.1) the Worker uses.
 */
export type WorkerApp = {
    handle: (request: Request, info: {
        ip: string;
        https: boolean;
        country?: string | null;
    }) => Promise<Response>;
    install: () => Promise<number>;
    scheduled: (opts?: Record<string, unknown>) => Promise<object>;
};
export type WorkerOptions = {
    /**
     * host config,
     * merged over the env-derived config (objects key by key)
     */
    config?: Record<string, unknown> | ((env: WorkerEnv) => Record<string, unknown>) | undefined;
    keys?: Record<string, Record<string, string>> | ((env: WorkerEnv) => Record<string, Record<string, string>>) | undefined;
    /**
     * default env.YUZU_PUBLIC_PATH, else '/yuzu/'
     */
    publicPath?: string | undefined;
    /**
     * default env.YUZU_ADMIN_PATH, else '/yuzu-admin/'
     */
    adminPath?: string | undefined;
    /**
     * any other createYuzu() options (sources, onLead…)
     */
    options?: ((env: WorkerEnv) => Record<string, unknown>) | undefined;
    /**
     * default: the core's createYuzu (tests may pass a fake)
     */
    createYuzu?: ((options: Record<string, unknown>) => WorkerApp) | undefined;
    /**
     * outgoing fetch (default globalThis.fetch)
     */
    fetch?: typeof fetch | undefined;
};
export type WorkerRuntimeOptions = {
    env: WorkerEnv;
    fetch?: typeof fetch | undefined;
    /**
     * default assetsResources(env.ASSETS)
     */
    resources?: import("../runtime.js").Resources | undefined;
    log?: ((level: "error" | "warn" | "info", message: string) => void) | undefined;
};
export type ExecutionContext = {
    waitUntil(p: Promise<unknown>): void;
};
export type ScheduledController = {
    cron?: string;
    scheduledTime?: number;
};
export { FetchTransport, PINNING_NOT_SUPPORTED, readBodyCapped } from "./transport.js";
export { dohResolver, DOH_ENDPOINT } from "./doh.js";
export { cloudflareMailer, buildRawEmail, encodeHeaderValue } from "./mail.js";

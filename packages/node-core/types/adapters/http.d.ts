/** @typedef {import('./common.js').YuzuAppLike} YuzuAppLike */
/** @typedef {import('./common.js').TrustProxy} TrustProxy */
/**
 * @typedef {object} ListenerOptions
 * @property {TrustProxy} [trustProxy] default false: the socket address only
 * @property {string} [ipHeader] a client-address header your proxy sets, e.g. 'cf-connecting-ip'
 * @property {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void} [fallthrough]
 *   handles non-Yuzu paths; default: Yuzu answers them (404 JSON)
 * @property {string} [publicPath] default app.publicPath, else '/yuzu/'
 * @property {string} [adminPath] default app.adminPath, else '/yuzu-admin/'
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 * @property {boolean} [install] run app.install() once before the first request (default true)
 */
/**
 * @param {YuzuAppLike} app
 * @param {ListenerOptions} [opts]
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void}
 */
export function createRequestListener(app: YuzuAppLike, opts?: ListenerOptions): (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;
/**
 * @typedef {ListenerOptions & { port?: number, host?: string, server?: import('node:http').ServerOptions }} ServeOptions
 */
/**
 * @typedef {object} YuzuServer
 * @property {import('node:http').Server} server
 * @property {number} port the bound port (useful with port 0)
 * @property {string} host
 * @property {string} url e.g. http://127.0.0.1:8080/
 * @property {() => Promise<void>} close stops accepting, ends idle connections, waits for the rest
 */
/**
 * Starts a node:http server for the app (the CLI's `yuzu serve` and the Docker image).
 * Resolves once it listens.
 * @param {YuzuAppLike} app
 * @param {ServeOptions} [opts]
 * @returns {Promise<YuzuServer>}
 */
export function serve(app: YuzuAppLike, opts?: ServeOptions): Promise<YuzuServer>;
export type YuzuAppLike = import("./common.js").YuzuAppLike;
export type TrustProxy = import("./common.js").TrustProxy;
export type ListenerOptions = {
    /**
     * default false: the socket address only
     */
    trustProxy?: import("./common.js").TrustProxy | undefined;
    /**
     * a client-address header your proxy sets, e.g. 'cf-connecting-ip'
     */
    ipHeader?: string | undefined;
    /**
     * handles non-Yuzu paths; default: Yuzu answers them (404 JSON)
     */
    fallthrough?: ((req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void) | undefined;
    /**
     * default app.publicPath, else '/yuzu/'
     */
    publicPath?: string | undefined;
    /**
     * default app.adminPath, else '/yuzu-admin/'
     */
    adminPath?: string | undefined;
    log?: ((level: "error" | "warn" | "info", message: string) => void) | undefined;
    /**
     * run app.install() once before the first request (default true)
     */
    install?: boolean | undefined;
};
export type ServeOptions = ListenerOptions & {
    port?: number;
    host?: string;
    server?: import("node:http").ServerOptions;
};
export type YuzuServer = {
    server: import("node:http").Server;
    /**
     * the bound port (useful with port 0)
     */
    port: number;
    host: string;
    /**
     * e.g. http://127.0.0.1:8080/
     */
    url: string;
    /**
     * stops accepting, ends idle connections, waits for the rest
     */
    close: () => Promise<void>;
};

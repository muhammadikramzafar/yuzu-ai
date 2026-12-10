/** @typedef {import('./common.js').YuzuAppLike} YuzuAppLike */
/**
 * The fields of an Express request the middleware reads (structural; Express 4 and 5).
 * @typedef {import('node:http').IncomingMessage & { ip?: string, secure?: boolean, originalUrl?: string, body?: unknown, _body?: boolean }} ExpressRequest
 */
/**
 * @typedef {object} ExpressOptions
 * @property {string} [publicPath] default app.publicPath, else '/yuzu/'
 * @property {string} [adminPath] default app.adminPath, else '/yuzu-admin/'
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log]
 * @property {boolean} [install] run app.install() once before the first request (default true)
 */
/**
 * @param {YuzuAppLike} app
 * @param {ExpressOptions} [opts]
 * @returns {(req: ExpressRequest, res: import('node:http').ServerResponse, next: (err?: unknown) => void) => void}
 */
export function yuzuExpress(app: YuzuAppLike, opts?: ExpressOptions): (req: ExpressRequest, res: import("node:http").ServerResponse, next: (err?: unknown) => void) => void;
export type YuzuAppLike = import("./common.js").YuzuAppLike;
/**
 * The fields of an Express request the middleware reads (structural; Express 4 and 5).
 */
export type ExpressRequest = import("node:http").IncomingMessage & {
    ip?: string;
    secure?: boolean;
    originalUrl?: string;
    body?: unknown;
    _body?: boolean;
};
export type ExpressOptions = {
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

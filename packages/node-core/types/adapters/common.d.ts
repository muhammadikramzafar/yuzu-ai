/**
 * The part of YuzuApp (spec 14.1) the adapters use. `publicPath`/`adminPath` are read when the
 * app exposes them; adapter options win.
 * @typedef {object} YuzuAppLike
 * @property {(request: Request, info: { ip: string, https: boolean, country?: string|null }) => Promise<Response>} handle
 * @property {() => Promise<number>} [install]
 * @property {(opts?: { budgetSeconds?: number, crawl?: boolean, recrawlDays?: number }) => Promise<object>} [scheduled]
 * @property {() => Promise<void>} [close]
 * @property {string} [publicPath]
 * @property {string} [adminPath]
 * @property {{ log?: (level: 'error'|'warn'|'info', message: string) => void }} [runtime]
 */
/** @typedef {(level: 'error'|'warn'|'info', message: string) => void} Log */
/**
 * @typedef {object} PathOptions
 * @property {string} [publicPath] default: app.publicPath, else '/yuzu/'
 * @property {string} [adminPath] default: app.adminPath, else '/yuzu-admin/'
 */
/**
 * @typedef {object} YuzuPaths
 * @property {string} publicPath '/yuzu/'
 * @property {string} adminPath '/yuzu-admin/'
 * @property {string} adminBare '/yuzu-admin'
 */
/**
 * '/' + path without surrounding slashes + '/'.
 * @param {unknown} p
 * @param {string} fallback
 * @returns {string}
 */
export function normalisePath(p: unknown, fallback: string): string;
/**
 * @param {YuzuAppLike} app
 * @param {PathOptions} [opts]
 * @returns {YuzuPaths}
 */
export function yuzuPaths(app: YuzuAppLike, opts?: PathOptions): YuzuPaths;
/**
 * Whether a raw URL path belongs to Yuzu: under the public or admin path, or the bare admin path
 * (which Yuzu answers with a 301 to the slashed one).
 * @param {string} pathname
 * @param {YuzuPaths} paths
 * @returns {boolean}
 */
export function isYuzuPath(pathname: string, paths: YuzuPaths): boolean;
/**
 * The raw path of a request target ("/a/b?x" → "/a/b"; an absolute-form target → its path).
 * @param {string} target
 * @returns {string}
 */
export function targetPath(target: string): string;
/**
 * The logger: the app's runtime log when it has one, else console.error with "Yuzu: ".
 * @param {YuzuAppLike} app
 * @param {Log} [log]
 * @returns {Log}
 */
export function loggerFor(app: YuzuAppLike, log?: Log): Log;
/**
 * The generic 500 an adapter answers when the app throws (spec 19 item 39): the PHP API's body
 * and headers, never the error's text.
 * @param {boolean} admin
 * @returns {Response}
 */
export function serverError(admin: boolean): Response;
/**
 * Runs app.install() once per app (shared by every adapter on it); a failed run is retried on the
 * next request. A no-op when the app has no install().
 * @param {YuzuAppLike} app
 * @returns {Promise<void>}
 */
export function installOnce(app: YuzuAppLike): Promise<void>;
/**
 * Calls app.handle() after install-once; a throw becomes the generic 500 and one log line with
 * the error's class (never its message, which may carry request data).
 * @param {YuzuAppLike} app
 * @param {Request} request
 * @param {{ ip: string, https: boolean, country?: string|null }} info
 * @param {YuzuPaths} paths
 * @param {Log} log
 * @param {{ install?: boolean }} [opts]
 * @returns {Promise<Response>}
 */
export function callApp(app: YuzuAppLike, request: Request, info: {
    ip: string;
    https: boolean;
    country?: string | null;
}, paths: YuzuPaths, log: Log, opts?: {
    install?: boolean;
}): Promise<Response>;
/**
 * Reads a Node request body, keeping the first `cap` bytes (64 KiB, spec 6.1). The rest is read
 * and dropped as it arrives (never buffered), up to `discardLimit` more bytes, so the connection
 * can be reused; past that it resolves early and the connection is closed after the response
 * (lingerIfUnread). Resolves when the body ends or that limit is reached.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [cap]
 * @param {number} [discardLimit]
 * @returns {Promise<Uint8Array>}
 */
export function readNodeBody(req: import("node:http").IncomingMessage, cap?: number, discardLimit?: number): Promise<Uint8Array>;
/**
 * When the request body was left unread (longer than the 64 KiB kept plus DISCARD_LIMIT): once
 * the response is sent, the server half-closes the connection, keeps reading and dropping what
 * the client still sends for up to LINGER_MS, then closes it. Closing at once would make the
 * client see a reset instead of the answer; reading it all would let anyone stream forever.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export function lingerIfUnread(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): void;
/**
 * Headers from Node's rawHeaders, every value appended (Headers joins repeats as fetch does:
 * ", ", and "; " for cookie).
 * @param {string[]} raw
 * @returns {Headers}
 */
export function headersFromRaw(raw: string[]): Headers;
/**
 * A Host header value safe to put in a URL, else 'localhost'.
 * @param {string|undefined} host
 * @returns {string}
 */
export function urlHost(host: string | undefined): string;
/**
 * Builds the Web Request for a Node request.
 * @param {{ method: string, target: string, rawHeaders: string[], https: boolean, body: Uint8Array|null }} r
 * @returns {Request}
 */
export function webRequest(r: {
    method: string;
    target: string;
    rawHeaders: string[];
    https: boolean;
    body: Uint8Array | null;
}): Request;
/**
 * Writes a Web Response to a Node ServerResponse: status, every header as given (each Set-Cookie
 * separately), and the body (none for HEAD).
 * @param {import('node:http').ServerResponse} res
 * @param {Response} response
 * @param {string} method
 * @returns {Promise<void>}
 */
export function writeNodeResponse(res: import("node:http").ServerResponse, response: Response, method: string): Promise<void>;
/**
 * @param {TrustProxy|undefined} trust
 * @returns {{ peer: (ip: string) => boolean, hop: ((ip: string) => boolean)|null }}
 *   peer: whether the connecting peer is a trusted proxy; hop: whether an X-Forwarded-For entry is
 *   (null = take the right-most entry, the `true` mode)
 */
export function proxyTrust(trust: TrustProxy | undefined): {
    peer: (ip: string) => boolean;
    hop: ((ip: string) => boolean) | null;
};
/**
 * The client address and scheme for a Node request (spec 14.2).
 * @param {{ socketIp: string, encrypted: boolean, headers: import('node:http').IncomingHttpHeaders }} r
 * @param {{ trustProxy?: TrustProxy, ipHeader?: string }} opts
 * @returns {{ ip: string, https: boolean }}
 */
export function clientInfo(r: {
    socketIp: string;
    encrypted: boolean;
    headers: import("node:http").IncomingHttpHeaders;
}, opts: {
    trustProxy?: TrustProxy;
    ipHeader?: string;
}): {
    ip: string;
    https: boolean;
};
/** How much of an over-long body is read and dropped before the connection is closed instead. */
export const DISCARD_LIMIT: 1048576;
/** How long the rest of an abandoned body is read and dropped after the response (lingering close). */
export const LINGER_MS: 2000;
/**
 * The part of YuzuApp (spec 14.1) the adapters use. `publicPath`/`adminPath` are read when the
 * app exposes them; adapter options win.
 */
export type YuzuAppLike = {
    handle: (request: Request, info: {
        ip: string;
        https: boolean;
        country?: string | null;
    }) => Promise<Response>;
    install?: (() => Promise<number>) | undefined;
    scheduled?: ((opts?: {
        budgetSeconds?: number;
        crawl?: boolean;
        recrawlDays?: number;
    }) => Promise<object>) | undefined;
    close?: (() => Promise<void>) | undefined;
    publicPath?: string | undefined;
    adminPath?: string | undefined;
    runtime?: {
        log?: (level: "error" | "warn" | "info", message: string) => void;
    } | undefined;
};
export type Log = (level: "error" | "warn" | "info", message: string) => void;
export type PathOptions = {
    /**
     * default: app.publicPath, else '/yuzu/'
     */
    publicPath?: string | undefined;
    /**
     * default: app.adminPath, else '/yuzu-admin/'
     */
    adminPath?: string | undefined;
};
export type YuzuPaths = {
    /**
     * '/yuzu/'
     */
    publicPath: string;
    /**
     * '/yuzu-admin/'
     */
    adminPath: string;
    /**
     * '/yuzu-admin'
     */
    adminBare: string;
};
/**
 * Who may set X-Forwarded-For / the IP header:
 * - false (default): nobody; the client address is the socket's.
 * - true: the peer that connected (one hop). Only for a server that can be reached through the
 *   proxy alone (bound to 127.0.0.1 or a private network behind it).
 * - a list of addresses and CIDR ranges of your own proxies, e.g. ['127.0.0.1', '10.0.0.0/8']:
 *   the right-most X-Forwarded-For entries that are trusted proxies are skipped, and the first
 *   one that isn't is the client. Never list '0.0.0.0/0' or '::/0' (that trusts everyone, and
 *   a visitor could pick their own address to dodge rate limits).
 * - a function (ip) => boolean deciding per address.
 */
export type TrustProxy = boolean | string[] | ((ip: string) => boolean);

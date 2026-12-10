/**
 * Port of Yuzu\Admin\CallbackAuth: authentication supplied by the host. The host decides who is an
 * admin and issues and checks the CSRF token.
 *
 *   new CallbackAuth(
 *     async (req) => (await session(req))?.isAdmin ? 'Ada' : null,
 *     async (req) => csrfFor(req),
 *     async (req) => checkCsrf(req, req.header('x-yuzu-csrf') ?? ''),
 *   );
 *
 * Each callback may return its value or a Promise of it.
 */
/** @typedef {import('../http/request.js').YuzuRequest} YuzuRequest */
/** @typedef {import('./auth.js').Auth} Auth */
/**
 * @template T
 * @typedef {(request: YuzuRequest) => T | Promise<T>} HostCallback
 */
/**
 * @implements {Auth}
 */
export class CallbackAuth implements Auth {
    /**
     * @param {HostCallback<string|null|undefined>} user the admin's display name, or null when not an admin
     * @param {HostCallback<string|null|undefined>} csrfToken the token the panel must send as X-Yuzu-CSRF
     * @param {HostCallback<boolean>} csrfValid true when the request carries a valid token
     */
    constructor(user: HostCallback<string | null | undefined>, csrfToken: HostCallback<string | null | undefined>, csrfValid: HostCallback<boolean>);
    /** @returns {'host'} */
    mode(): "host";
    /**
     * The host's answer when it is a non-empty string, else null.
     * @param {YuzuRequest} request
     * @returns {Promise<string|null>}
     */
    user(request: YuzuRequest): Promise<string | null>;
    /**
     * Null when nobody is logged in; else the host's token when it is a non-empty string.
     * @param {YuzuRequest} request
     * @returns {Promise<string|null>}
     */
    csrfToken(request: YuzuRequest): Promise<string | null>;
    /**
     * True only for a logged-in admin and a callback answer of exactly `true`.
     * @param {YuzuRequest} request
     * @returns {Promise<boolean>}
     */
    csrfValid(request: YuzuRequest): Promise<boolean>;
    #private;
}
export type YuzuRequest = import("../http/request.js").YuzuRequest;
export type Auth = import("./auth.js").Auth;
export type HostCallback<T> = (request: YuzuRequest) => T | Promise<T>;

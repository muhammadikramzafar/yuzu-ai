// @ts-check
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
export class CallbackAuth {
  /** @type {HostCallback<unknown>} */
  #user;
  /** @type {HostCallback<unknown>} */
  #csrfToken;
  /** @type {HostCallback<unknown>} */
  #csrfValid;

  /**
   * @param {HostCallback<string|null|undefined>} user the admin's display name, or null when not an admin
   * @param {HostCallback<string|null|undefined>} csrfToken the token the panel must send as X-Yuzu-CSRF
   * @param {HostCallback<boolean>} csrfValid true when the request carries a valid token
   */
  constructor(user, csrfToken, csrfValid) {
    if (typeof user !== 'function' || typeof csrfToken !== 'function' || typeof csrfValid !== 'function') {
      throw new TypeError('Yuzu: CallbackAuth needs three functions: user, csrfToken, csrfValid');
    }
    this.#user = user;
    this.#csrfToken = csrfToken;
    this.#csrfValid = csrfValid;
  }

  /** @returns {'host'} */
  mode() {
    return 'host';
  }

  /**
   * The host's answer when it is a non-empty string, else null.
   * @param {YuzuRequest} request
   * @returns {Promise<string|null>}
   */
  async user(request) {
    const user = await this.#user(request);
    return typeof user === 'string' && user !== '' ? user : null;
  }

  /**
   * Null when nobody is logged in; else the host's token when it is a non-empty string.
   * @param {YuzuRequest} request
   * @returns {Promise<string|null>}
   */
  async csrfToken(request) {
    if ((await this.user(request)) === null) {
      return null;
    }
    const token = await this.#csrfToken(request);
    return typeof token === 'string' && token !== '' ? token : null;
  }

  /**
   * True only for a logged-in admin and a callback answer of exactly `true`.
   * @param {YuzuRequest} request
   * @returns {Promise<boolean>}
   */
  async csrfValid(request) {
    return (await this.user(request)) !== null && (await this.#csrfValid(request)) === true;
  }
}

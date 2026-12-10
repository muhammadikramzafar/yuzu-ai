// @ts-check
/**
 * Port of Yuzu\Admin\PasswordAuth (spec/admin-api.md, spec/v0.3.md 8.2): the built-in admin login.
 * A setup code derived from the install secret claims the panel once, then a password (bcrypt,
 * PHP's password_hash format) opens a 12-hour session.
 *
 * The session cookie is "v1.<expiry>.<nonce>.<mac>", signed with the secret and with a fingerprint
 * of the stored password hash, so changing the password ends every session. The CSRF token is a
 * keyed hash of the session nonce. Failed logins are limited per IP hash (5 per 15 minutes) and,
 * against guessing from many addresses, globally: after 50 failures from anyone in 15 minutes every
 * attempt must wait a progressive delay (1 s, doubling every 10 further failures, at most 30 s)
 * after the last failure.
 *
 * Cookies, the stored hash and the {state} rows are byte for byte the PHP core's, so a cookie issued
 * by one core is accepted by the other on the same database, and the limits count across cores.
 */

import { utf8, toHex, timingSafeEqual } from '../support/bytes.js';
import { byteLength, mbStrlen, phpExplode, phpInt, phpRtrim, phpTrim } from '../support/php.js';
import { hash as bcryptHash, needsRehash, verify as bcryptVerify, DEFAULT_COST } from '../support/bcrypt.js';

/** @typedef {import('../http/request.js').YuzuRequest} YuzuRequest */
/** @typedef {import('./auth.js').Auth} Auth */
/** @typedef {import('../support/crypto.js').Crypto} Crypto */

/**
 * The part of N2's Store that PasswordAuth uses (same names and meaning as PHP's Store; times in
 * epoch seconds). Every method is async.
 * @typedef {object} AuthStore
 * @property {(name: string) => Promise<string|null>} state                 value of an unexpired {state} row
 * @property {(name: string) => Promise<number|null>} stateExpiry           expires_at of an unexpired row
 * @property {(name: string, value: string, ttlSeconds: number) => Promise<void>} setState
 * @property {(name: string) => Promise<void>} clearState
 * @property {(name: string, windowSeconds: number) => Promise<number>} hit  count one, keeping the window; returns the count
 * @property {(name: string) => Promise<string|null>} setting                one stored setting's raw value
 * @property {(name: string, value: string, encrypted?: boolean) => Promise<void>} saveSetting
 */

/**
 * The parts of the Runtime PasswordAuth uses (default: the real clock and crypto.getRandomValues).
 * @typedef {object} AuthClock
 * @property {() => number} now                         epoch milliseconds
 * @property {(n: number) => Uint8Array} randomBytes
 */

/**
 * The outcome of setup(), login() and changePassword(): `error` is null on success, then `cookie`
 * is the whole Set-Cookie header value and `value` the cookie's value.
 * @typedef {{ error: string|null, cookie: string|null, value: string|null }} AuthResult
 */

/** @typedef {{ expires: number, nonce: string }} Session */

const SESSION_RE = /^v1\.(\d{1,12})\.([a-f0-9]{32})\.([a-f0-9]{64})$/;
const GLOBAL_KEY = 'admin_login:all';
const GLOBAL_LAST = 'admin_login:all_last';
const SETTING = 'secret.admin_password';
const USER = 'admin';

/**
 * @param {string} error
 * @returns {AuthResult}
 */
const fail = (error) => ({ error, cookie: null, value: null });

/**
 * Lower-case hex SHA-256 of the UTF-8 bytes of `s` (PHP hash('sha256', $s)).
 * @param {string} s
 * @returns {Promise<string>}
 */
async function sha256Hex(s) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', /** @type {Uint8Array<ArrayBuffer>} */ (utf8(s)))));
}

/**
 * The built-in admin login (PHP Yuzu\Admin\PasswordAuth). Implements the Auth interface.
 * @implements {Auth}
 */
export class PasswordAuth {
  static COOKIE = 'yuzu_admin';
  static SESSION_SECONDS = 43200;
  static MIN_PASSWORD = 10;
  static MAX_PASSWORD = 200;
  static MAX_FAILURES = 5;
  static FAILURE_WINDOW = 900;
  static GLOBAL_FAILURES = 50;
  static GLOBAL_MAX_DELAY = 30;

  /** @type {AuthStore} */
  #store;
  /** @type {Crypto} */
  #crypto;
  /** @type {string} */
  #cookiePath;
  /** @type {AuthClock} */
  #clock;

  /**
   * @param {AuthStore} store N2's Store (or anything with the AuthStore methods)
   * @param {Crypto} crypto
   * @param {string} [cookiePath] the admin path; the cookie's Path is it without a trailing slash
   * @param {Partial<AuthClock>|null} [runtime] the Runtime (now, randomBytes); default the real clock
   */
  constructor(store, crypto, cookiePath = '/', runtime = null) {
    this.#store = store;
    this.#crypto = crypto;
    this.#cookiePath = cookiePath;
    this.#clock = {
      now: runtime?.now ?? (() => Date.now()),
      randomBytes: runtime?.randomBytes ?? ((n) => globalThis.crypto.getRandomValues(new Uint8Array(n))),
    };
  }

  /** @returns {'password'} */
  mode() {
    return 'password';
  }

  /**
   * True until the first password is set.
   * @returns {Promise<boolean>}
   */
  async setupNeeded() {
    return (await this.#hash()) === null;
  }

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<string|null>}
   */
  async user(request) {
    return (await this.#session(request)) !== null ? USER : null;
  }

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<string|null>}
   */
  async csrfToken(request) {
    const session = await this.#session(request);
    return session === null ? null : this.#crypto.hmac('admin-csrf', session.nonce);
  }

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<boolean>}
   */
  async csrfValid(request) {
    const expected = await this.csrfToken(request);
    const sent = request.header('x-yuzu-csrf');
    return expected !== null && typeof sent === 'string' && sent !== '' && timingSafeEqual(expected, sent);
  }

  /**
   * Seconds this visitor must wait before trying again (0 = may try).
   * @param {YuzuRequest} request
   * @returns {Promise<number>}
   */
  async retryAfter(request) {
    const name = await this.#failureKey(request);
    const count = phpInt(await this.#store.state(name));
    const own = count < PasswordAuth.MAX_FAILURES ? 0 : Math.max(1, phpInt(await this.#store.stateExpiry(name)) - this.#time());
    return Math.max(own, await this.globalRetryAfter());
  }

  /**
   * Seconds anyone must wait because of failures from all addresses (0 = may try).
   * @returns {Promise<number>}
   */
  async globalRetryAfter() {
    const count = phpInt(await this.#store.state(GLOBAL_KEY));
    if (count < PasswordAuth.GLOBAL_FAILURES) {
      return 0;
    }
    const delay = Math.min(PasswordAuth.GLOBAL_MAX_DELAY, 2 ** Math.min(5, Math.trunc((count - PasswordAuth.GLOBAL_FAILURES) / 10)));
    const last = phpInt(await this.#store.state(GLOBAL_LAST));
    return Math.max(0, last + delay - this.#time());
  }

  /**
   * Claims the panel with the setup code and sets the first password.
   * @param {YuzuRequest} request
   * @param {string} code
   * @param {string} password
   * @returns {Promise<AuthResult>}
   */
  async setup(request, code, password) {
    if (!(await this.setupNeeded())) {
      return fail('setup_done');
    }
    if ((await this.retryAfter(request)) > 0) {
      return fail('rate_limited');
    }
    if (!(await this.#crypto.setupCodeMatches(code))) {
      await this.#recordFailure(request);
      return fail('wrong_code');
    }
    if (!PasswordAuth.passwordOk(password)) {
      return fail('invalid');
    }
    await this.#savePassword(password);
    await this.#clearFailures(request);
    return this.#issue(request, this.#nonce(), this.#time() + PasswordAuth.SESSION_SECONDS);
  }

  /**
   * @param {YuzuRequest} request
   * @param {string} password
   * @returns {Promise<AuthResult>}
   */
  async login(request, password) {
    if ((await this.retryAfter(request)) > 0) {
      return fail('rate_limited');
    }
    const hash = await this.#hash();
    if (hash === null || password === '' || byteLength(password) > 4096 || !(await bcryptVerify(password, hash))) {
      await this.#recordFailure(request);
      return fail('wrong_password');
    }
    if (needsRehash(hash)) {
      await this.#savePassword(password);
    }
    await this.#clearFailures(request);
    return this.#issue(request, this.#nonce(), this.#time() + PasswordAuth.SESSION_SECONDS);
  }

  /**
   * Changes the password. Every session ends (the cookie fingerprint changes); this one gets a
   * fresh cookie with the same nonce, so its CSRF token stays valid.
   * @param {YuzuRequest} request
   * @param {string} current
   * @param {string} password
   * @returns {Promise<AuthResult>}
   */
  async changePassword(request, current, password) {
    const session = await this.#session(request);
    if (session === null) {
      return fail('unauthorized');
    }
    if ((await this.retryAfter(request)) > 0) {
      return fail('rate_limited');
    }
    const hash = await this.#hash();
    if (hash === null || byteLength(current) > 4096 || !(await bcryptVerify(current, hash))) {
      await this.#recordFailure(request);
      return fail('wrong_password');
    }
    if (!PasswordAuth.passwordOk(password)) {
      return fail('invalid');
    }
    await this.#savePassword(password);
    return this.#issue(request, session.nonce, session.expires);
  }

  /**
   * Ends this session (also server-side, so a copied cookie stops working); returns the Set-Cookie
   * header value that clears the cookie.
   * @param {YuzuRequest} request
   * @returns {Promise<string>}
   */
  async logout(request) {
    const session = await this.#session(request);
    if (session !== null) {
      await this.#store.setState('admin_logout:' + session.nonce, '1', Math.max(1, session.expires - this.#time()));
    }
    return this.#cookieHeader('', 0, request.https);
  }

  /**
   * 10 to 200 characters (code points, as mb_strlen counts). A NUL character is refused too:
   * bcrypt would silently end the password there (PHP 8.1 to 8.3 accept it; stricter, never looser).
   * @param {string} password
   * @returns {boolean}
   */
  static passwordOk(password) {
    if (typeof password !== 'string' || password.includes('\0')) {
      return false;
    }
    const len = mbStrlen(password);
    return len >= PasswordAuth.MIN_PASSWORD && len <= PasswordAuth.MAX_PASSWORD;
  }

  /**
   * The value of cookie `name` in a Cookie header, or null (PHP's readCookie: the first pair whose
   * trimmed name matches exactly).
   * @param {string} header
   * @param {string} name
   * @returns {string|null}
   */
  static readCookie(header, name) {
    for (const pair of phpExplode(';', header)) {
      const parts = phpExplode('=', phpTrim(pair), 2);
      if (parts.length === 2 && parts[0] === name) {
        return parts[1];
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ internals

  /** @returns {number} epoch seconds (PHP time()) */
  #time() {
    return Math.floor(this.#clock.now() / 1000);
  }

  /** @returns {string} 32 hex characters (PHP bin2hex(random_bytes(16))) */
  #nonce() {
    return toHex(this.#clock.randomBytes(16));
  }

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<Session|null>}
   */
  async #session(request) {
    const value = PasswordAuth.readCookie(request.header('cookie') ?? '', PasswordAuth.COOKIE);
    const m = value === null ? null : SESSION_RE.exec(value);
    if (m === null) {
      return null;
    }
    const hash = await this.#hash();
    if (hash === null) {
      return null;
    }
    const expires = Number(m[1]);
    if (!timingSafeEqual(await this.#mac(expires, m[2], hash), m[3]) || expires <= this.#time()) {
      return null;
    }
    if ((await this.#store.state('admin_logout:' + m[2])) !== null) {
      return null;
    }
    return { expires, nonce: m[2] };
  }

  /**
   * @param {YuzuRequest} request
   * @param {string} nonce
   * @param {number} expires
   * @returns {Promise<AuthResult>}
   */
  async #issue(request, nonce, expires) {
    const value = 'v1.' + expires + '.' + nonce + '.' + (await this.#mac(expires, nonce, (await this.#hash()) ?? ''));
    return { error: null, cookie: this.#cookieHeader(value, Math.max(1, expires - this.#time()), request.https), value };
  }

  /**
   * @param {number} expires
   * @param {string} nonce
   * @param {string} hash
   * @returns {Promise<string>}
   */
  async #mac(expires, nonce, hash) {
    return this.#crypto.hmac('admin-session', expires + '.' + nonce + '.' + (await sha256Hex(hash)));
  }

  /**
   * @param {string} value
   * @param {number} maxAge
   * @param {boolean} secure
   * @returns {string}
   */
  #cookieHeader(value, maxAge, secure) {
    const trimmed = phpRtrim(this.#cookiePath, '/');
    const path = trimmed === '' ? '/' : trimmed;
    return PasswordAuth.COOKIE + '=' + value + '; Path=' + path + '; Max-Age=' + maxAge
      + '; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : '');
  }

  /** @returns {Promise<string|null>} */
  async #hash() {
    const hash = await this.#store.setting(SETTING);
    return hash !== null && hash !== '' ? hash : null;
  }

  /**
   * @param {string} password
   * @returns {Promise<void>}
   */
  async #savePassword(password) {
    await this.#store.saveSetting(SETTING, await bcryptHash(password, DEFAULT_COST, { randomBytes: this.#clock.randomBytes }));
  }

  /**
   * @param {YuzuRequest} request
   * @returns {Promise<string>}
   */
  async #failureKey(request) {
    return 'admin_login:' + (await this.#crypto.hashIp(request.ip));
  }

  /**
   * Counts a failure for this address (its window starts at its first failure) and globally (the
   * delay runs from the last failure). Store.hit() does PHP's read, add one, keep the window; N2's
   * store makes it atomic.
   * @param {YuzuRequest} request
   */
  async #recordFailure(request) {
    await this.#store.hit(await this.#failureKey(request), PasswordAuth.FAILURE_WINDOW);
    await this.#store.hit(GLOBAL_KEY, PasswordAuth.FAILURE_WINDOW);
    await this.#store.setState(GLOBAL_LAST, String(this.#time()), PasswordAuth.FAILURE_WINDOW);
  }

  /** @param {YuzuRequest} request */
  async #clearFailures(request) {
    await this.#store.clearState(await this.#failureKey(request));
  }
}

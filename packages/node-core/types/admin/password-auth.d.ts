/**
 * The built-in admin login (PHP Yuzu\Admin\PasswordAuth). Implements the Auth interface.
 * @implements {Auth}
 */
export class PasswordAuth implements Auth {
    static COOKIE: string;
    static SESSION_SECONDS: number;
    static MIN_PASSWORD: number;
    static MAX_PASSWORD: number;
    static MAX_FAILURES: number;
    static FAILURE_WINDOW: number;
    static GLOBAL_FAILURES: number;
    static GLOBAL_MAX_DELAY: number;
    /**
     * 10 to 200 characters (code points, as mb_strlen counts). A NUL character is refused too:
     * bcrypt would silently end the password there (PHP 8.1 to 8.3 accept it; stricter, never looser).
     * @param {string} password
     * @returns {boolean}
     */
    static passwordOk(password: string): boolean;
    /**
     * The value of cookie `name` in a Cookie header, or null (PHP's readCookie: the first pair whose
     * trimmed name matches exactly).
     * @param {string} header
     * @param {string} name
     * @returns {string|null}
     */
    static readCookie(header: string, name: string): string | null;
    /**
     * @param {AuthStore} store N2's Store (or anything with the AuthStore methods)
     * @param {Crypto} crypto
     * @param {string} [cookiePath] the admin path; the cookie's Path is it without a trailing slash
     * @param {Partial<AuthClock>|null} [runtime] the Runtime (now, randomBytes); default the real clock
     */
    constructor(store: AuthStore, crypto: Crypto, cookiePath?: string, runtime?: Partial<AuthClock> | null);
    /** @returns {'password'} */
    mode(): "password";
    /**
     * True until the first password is set.
     * @returns {Promise<boolean>}
     */
    setupNeeded(): Promise<boolean>;
    /**
     * @param {YuzuRequest} request
     * @returns {Promise<string|null>}
     */
    user(request: YuzuRequest): Promise<string | null>;
    /**
     * @param {YuzuRequest} request
     * @returns {Promise<string|null>}
     */
    csrfToken(request: YuzuRequest): Promise<string | null>;
    /**
     * @param {YuzuRequest} request
     * @returns {Promise<boolean>}
     */
    csrfValid(request: YuzuRequest): Promise<boolean>;
    /**
     * Seconds this visitor must wait before trying again (0 = may try).
     * @param {YuzuRequest} request
     * @returns {Promise<number>}
     */
    retryAfter(request: YuzuRequest): Promise<number>;
    /**
     * Seconds anyone must wait because of failures from all addresses (0 = may try).
     * @returns {Promise<number>}
     */
    globalRetryAfter(): Promise<number>;
    /**
     * Claims the panel with the setup code and sets the first password.
     * @param {YuzuRequest} request
     * @param {string} code
     * @param {string} password
     * @returns {Promise<AuthResult>}
     */
    setup(request: YuzuRequest, code: string, password: string): Promise<AuthResult>;
    /**
     * @param {YuzuRequest} request
     * @param {string} password
     * @returns {Promise<AuthResult>}
     */
    login(request: YuzuRequest, password: string): Promise<AuthResult>;
    /**
     * Changes the password. Every session ends (the cookie fingerprint changes); this one gets a
     * fresh cookie with the same nonce, so its CSRF token stays valid.
     * @param {YuzuRequest} request
     * @param {string} current
     * @param {string} password
     * @returns {Promise<AuthResult>}
     */
    changePassword(request: YuzuRequest, current: string, password: string): Promise<AuthResult>;
    /**
     * Ends this session (also server-side, so a copied cookie stops working); returns the Set-Cookie
     * header value that clears the cookie.
     * @param {YuzuRequest} request
     * @returns {Promise<string>}
     */
    logout(request: YuzuRequest): Promise<string>;
    #private;
}
export type YuzuRequest = import("../http/request.js").YuzuRequest;
export type Auth = import("./auth.js").Auth;
export type Crypto = import("../support/crypto.js").Crypto;
/**
 * The part of N2's Store that PasswordAuth uses (same names and meaning as PHP's Store; times in
 * epoch seconds). Every method is async.
 */
export type AuthStore = {
    /**
     * value of an unexpired {state} row
     */
    state: (name: string) => Promise<string | null>;
    /**
     * expires_at of an unexpired row
     */
    stateExpiry: (name: string) => Promise<number | null>;
    setState: (name: string, value: string, ttlSeconds: number) => Promise<void>;
    clearState: (name: string) => Promise<void>;
    /**
     * count one, keeping the window; returns the count
     */
    hit: (name: string, windowSeconds: number) => Promise<number>;
    /**
     * one stored setting's raw value
     */
    setting: (name: string) => Promise<string | null>;
    saveSetting: (name: string, value: string, encrypted?: boolean) => Promise<void>;
};
/**
 * The parts of the Runtime PasswordAuth uses (default: the real clock and crypto.getRandomValues).
 */
export type AuthClock = {
    /**
     * epoch milliseconds
     */
    now: () => number;
    randomBytes: (n: number) => Uint8Array;
};
/**
 * The outcome of setup(), login() and changePassword(): `error` is null on success, then `cookie`
 * is the whole Set-Cookie header value and `value` the cookie's value.
 */
export type AuthResult = {
    error: string | null;
    cookie: string | null;
    value: string | null;
};
export type Session = {
    expires: number;
    nonce: string;
};

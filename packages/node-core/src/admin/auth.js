// @ts-check
/**
 * Port of Admin\Auth (interface): who may use the admin panel. Built in: PasswordAuth (N1).
 * Hosts with their own login use CallbackAuth (N1). Methods are async in Node (PasswordAuth reads
 * the store and verifies HMACs with WebCrypto).
 */

/** @typedef {import('../http/request.js').YuzuRequest} YuzuRequest */

/**
 * @typedef {object} Auth
 * @property {() => 'password'|'host'} mode                       'password' (built-in login) or 'host' (the host's own login)
 * @property {(request: YuzuRequest) => Promise<string|null>} user  the logged-in admin's display name, or null
 * @property {(request: YuzuRequest) => Promise<string|null>} csrfToken  the X-Yuzu-CSRF token for writes, or null when not logged in
 * @property {(request: YuzuRequest) => Promise<boolean>} csrfValid  the request carries a valid CSRF token for this session
 */

export {};

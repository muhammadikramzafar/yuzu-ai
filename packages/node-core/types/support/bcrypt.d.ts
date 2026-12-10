/**
 * PHP crypt() for a bcrypt setting (`$2a$`, `$2b$`, `$2x$` or `$2y$`, cost 04 to 15, 22 salt characters;
 * anything after them is ignored, as crypt does). Null where PHP would return "*0" or where the
 * cost is above MAX_COST. The salt in the result is canonical: the low 4 bits of its last character
 * are cleared, as crypt_blowfish does.
 * @param {string} password
 * @param {string} setting
 * @returns {Promise<string|null>}
 */
export function crypt(password: string, setting: string): Promise<string | null>;
/**
 * A new `$2y$` hash of `password` (PHP password_hash with PASSWORD_BCRYPT).
 * @param {string} password
 * @param {number} [cost] 4 to 15, default 10
 * @param {{ randomBytes?: (n: number) => Uint8Array }} [options] salt source (default crypto.getRandomValues)
 * @returns {Promise<string>}
 * @throws {InvalidArgumentError} (as a rejection) for a cost out of range or a password containing
 *   a NUL character (crypt would silently cut the password there)
 */
export function hash(password: string, cost?: number, options?: {
    randomBytes?: (n: number) => Uint8Array;
}): Promise<string>;
/**
 * PHP password_verify() for bcrypt hashes: true when `password` matches `stored` exactly (the whole
 * 60-character string, compared in constant time). False for anything that isn't a `$2a$`, `$2b$`,
 * `$2x$` or `$2y$` hash with a cost of 04 to 15, or that has a non-canonical salt (PHP rejects those too).
 * @param {string} password
 * @param {string} stored
 * @returns {Promise<boolean>}
 */
export function verify(password: string, stored: string): Promise<boolean>;
/**
 * True when `stored` should be replaced by a fresh hash on the next login: it isn't a well-formed
 * `$2y$` hash, or its cost is below 10. (PHP 8.4 also rehashes cost 10 to its own default, 12;
 * spec 8.2.)
 * @param {string} stored
 * @returns {boolean}
 */
export function needsRehash(stored: string): boolean;
/**
 * The cost of a well-formed bcrypt hash, or null.
 * @param {string} stored
 * @returns {number|null}
 */
export function costOf(stored: string): number | null;
/** Cost of new hashes (PHP 8.1 to 8.3 PASSWORD_DEFAULT; every PHP version verifies it). */
export const DEFAULT_COST: 10;
/** Lowest cost accepted (crypt_blowfish's minimum). */
export const MIN_COST: 4;
/** Highest cost accepted. PHP would take minutes above this; a stored hash never needs more. */
export const MAX_COST: 15;
/** Rounds of the key schedule between two yields to the event loop. */
export const YIELD_EVERY: 64;

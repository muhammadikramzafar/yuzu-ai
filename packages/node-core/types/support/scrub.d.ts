/**
 * PHP rawurlencode() (RFC 3986) over UTF-8 bytes: everything except A-Z a-z 0-9 - _ . ~ is %XX.
 * @param {string} s
 * @returns {string}
 */
export function rawUrlEncode(s: string): string;
/**
 * PHP urlencode(): like rawurlencode, but a space is "+" and "~" is encoded.
 * @param {string} s
 * @returns {string}
 */
export function urlEncode(s: string): string;
/**
 * The UTF-8 bytes of s as a string of code units 0–255, so a JavaScript RegExp **without** the
 * `u` flag sees what PCRE sees without /u: one character per byte (`.` and `{n}` count bytes;
 * `i` folds ASCII only, because non-u case folding never maps a code unit >= 128 to ASCII). Used
 * for PHP patterns that have no /u (provider error text, catalog patterns).
 * @param {string} s
 * @returns {string}
 */
export function binaryString(s: string): string;
export class Scrub {
    static MAX: number;
    /**
     * @param {string} text
     * @param {unknown[]} [secrets] every credential value of the provider (key, account, …); non-strings are skipped
     * @returns {string}
     */
    static secrets(text: string, secrets?: unknown[]): string;
}

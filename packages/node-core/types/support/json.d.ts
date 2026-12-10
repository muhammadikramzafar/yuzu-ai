/**
 * PHP json_encode($value, $flags): the same bytes as PHP for JSON data (strings, numbers,
 * booleans, null, arrays, plain objects, Maps). Returns false where PHP fails (a lone surrogate,
 * which PHP sees as invalid UTF-8; NaN/INF; depth over 512).
 *
 * - "/" is written as "\/" unless JSON_UNESCAPED_SLASHES;
 * - non-ASCII as \uXXXX (lower-case hex, surrogate pairs) unless JSON_UNESCAPED_UNICODE;
 * - U+2028/U+2029 always escaped unless JSON_UNESCAPED_LINE_TERMINATORS;
 * - safe integers as integers; other numbers as PHP floats (1e25 → 1.0e+25, 0.1 → 0.1);
 * - arrays, and plain objects or Maps whose keys are 0..n-1, as lists; an empty {} as [].
 * @param {unknown} value
 * @param {number} [flags]
 * @returns {string|false}
 */
export function phpJsonEncode(value: unknown, flags?: number): string | false;
/**
 * PHP json_decode($s, true): the decoded value, or null on any failure (syntax, 512 or more
 * nested arrays/objects, a lone surrogate such as "\ud800": JSON_ERROR_UTF16). Objects come back
 * as plain objects (JSON.parse keeps "__proto__" as an own key, so the result is safe to read;
 * never merge it into another object without safeKey()).
 * As in PHP, a valid "null" also gives null. The integer literal -0 decodes to 0 (a PHP int has no
 * negative zero), while -0.0 and -0e0 stay -0 (PHP floats); this uses JSON.parse's source text
 * (reviver context), and only runs when the text contains "-0".
 * @param {string} s
 * @returns {unknown}
 */
export function phpJsonDecode(s: string): unknown;
export const JSON_HEX_TAG: 1;
export const JSON_HEX_AMP: 2;
export const JSON_HEX_APOS: 4;
export const JSON_HEX_QUOT: 8;
export const JSON_FORCE_OBJECT: 16;
export const JSON_UNESCAPED_SLASHES: 64;
export const JSON_UNESCAPED_UNICODE: 256;
export const JSON_PRESERVE_ZERO_FRACTION: 1024;
export const JSON_UNESCAPED_LINE_TERMINATORS: 2048;
/** PHP's default depth for json_encode and json_decode. */
export const JSON_MAX_DEPTH: 512;

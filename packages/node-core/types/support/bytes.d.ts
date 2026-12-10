/**
 * UTF-8 bytes of a string (lone surrogates become U+FFFD, as TextEncoder does).
 * @param {string} s
 * @returns {Uint8Array}
 */
export function utf8(s: string): Uint8Array;
/**
 * Decodes UTF-8 with replacement characters for invalid sequences (what PHP's /u PCRE and
 * json_decode effectively see once the bytes are valid text).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function utf8Decode(bytes: Uint8Array): string;
/**
 * Decodes UTF-8 strictly: null when the bytes are not valid UTF-8 (PHP's json_decode fails there).
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
export function utf8DecodeStrict(bytes: Uint8Array): string | null;
/**
 * Lower-case hex of bytes (PHP bin2hex).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function toHex(bytes: Uint8Array): string;
/**
 * Bytes of a hex string (PHP hex2bin); null for odd length or a non-hex character.
 * @param {string} hex
 * @returns {Uint8Array|null}
 */
export function fromHex(hex: string): Uint8Array | null;
/**
 * Concatenates byte arrays.
 * @param {...Uint8Array} parts
 * @returns {Uint8Array}
 */
export function concatBytes(...parts: Uint8Array[]): Uint8Array;
/**
 * Standard base64 with padding (PHP base64_encode).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function base64Encode(bytes: Uint8Array): string;
/**
 * PHP `base64_decode($s, true)`, exactly (ext/standard/base64.c, strict mode):
 * - any character outside the alphabet, '=' and ASCII whitespace fails; whitespace is skipped;
 * - padding: at most 2 '=', only at the end (characters after '=' other than '=' and whitespace fail);
 * - a lone final character (length ≡ 1 mod 4 after removing padding) fails;
 * - when padding is present, its count must complete the last group (e.g. "QQ=" fails, "QQ==" works);
 * - missing padding is accepted ("QQ" decodes to "A");
 * - non-zero unused bits in the last character are accepted (PHP doesn't check them).
 * Input is a JS string; characters above U+00FF fail (their UTF-8 bytes would be outside the alphabet).
 * @param {string} s
 * @returns {Uint8Array|null}
 */
export function phpBase64DecodeStrict(s: string): Uint8Array | null;
/**
 * Constant-time equality (PHP hash_equals): the time depends only on the length of `known`.
 * Strings are compared as UTF-8 bytes.
 * @param {string|Uint8Array} known
 * @param {string|Uint8Array} user
 * @returns {boolean}
 */
export function timingSafeEqual(known: string | Uint8Array, user: string | Uint8Array): boolean;

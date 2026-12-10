/**
 * Bytes as a string of code units 0..255 (for byte-level regular expressions).
 * @param {Uint8Array} bytes
 * @param {number} [max]
 * @returns {string}
 */
export function latin1View(bytes: Uint8Array, max?: number): string;
/**
 * mb_check_encoding($bytes, 'UTF-8') then the decoded text, or null when invalid.
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
export function strictUtf8(bytes: Uint8Array): string | null;
/**
 * mb_convert_encoding($bytes, 'UTF-8', $label): the text, or null when mbstring doesn't know the
 * label (PHP throws a ValueError) or this runtime can't decode it.
 * @param {Uint8Array} bytes
 * @param {string} label as written (compared in lower case)
 * @returns {string|null}
 */
export function convertBytes(bytes: Uint8Array, label: string): string | null;
/**
 * Extractor::toUtf8(): page bytes to text.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function toUtf8(bytes: Uint8Array): string;

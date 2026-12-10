/**
 * PHP inet_pton(): 4 or 16 bytes, or null (PHP false). The string is cut at a NUL character,
 * as the C call sees it. A ':' makes it IPv6, else a '.' makes it IPv4, else it fails.
 * @param {string} ip
 * @returns {Uint8Array|null}
 */
export function inetPton(ip: string): Uint8Array | null;
/**
 * PHP inet_ntop() (glibc output): dotted quad for 4 bytes; for 16 bytes lower-case hex groups
 * without leading zeros, the longest run (≥ 2) of zero groups as "::" (the first on a tie), and
 * "::a.b.c.d" / "::ffff:a.b.c.d" for IPv4-compatible and IPv4-mapped addresses. null for any
 * other length.
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
export function inetNtop(bytes: Uint8Array): string | null;
/**
 * filter_var($ip, FILTER_VALIDATE_IP) without flags: the address when it is a valid IPv4 or
 * IPv6 address, else null (PHP false). PHP's own parser agrees with inetPton() on the forms
 * Yuzu meets (no zone ids, no leading zeros in IPv4).
 * @param {string} ip
 * @returns {string|null}
 */
export function phpValidateIp(ip: string): string | null;
/**
 * An IPv4-mapped IPv6 address (::ffff:a.b.c.d, any textual form) as its IPv4 form; any other
 * input unchanged. Used by fromWebRequest() and Crypto.hashIp() (spec/v0.3.md 22 item 2).
 * @param {string} ip
 * @returns {string}
 */
export function unmapIpv4(ip: string): string;

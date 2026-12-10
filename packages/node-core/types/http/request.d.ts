/**
 * @typedef {object} FromWebRequestOptions
 * @property {string} [basePath] the URL prefix Yuzu is mounted under, e.g. "/yuzu"
 * @property {string} [ip] the client address the adapter trusts; default '0.0.0.0'
 * @property {boolean} [https] default false
 * @property {string|null} [country] default null
 */
/**
 * Converts a Web Request mounted at basePath (spec 6.1, rules 1–7; every adapter goes through here).
 *
 * - path: the raw path text of `request.url` (between the authority and `?`/`#`), not
 *   percent-decoded and not re-parsed with `new URL()`. Note the Request constructor has already
 *   serialised the URL once (dot segments resolved, spaces and non-ASCII percent-encoded, `\` → `/`
 *   for http(s)): what was sent on the wire before that is not recoverable here. As in PHP's
 *   parse_url(), a path starting with `//` loses its first segment (read as an authority).
 * - basePath (trailing slashes removed) is stripped when the path starts with it, as PHP's
 *   str_starts_with(): base "/yuzu" also strips from "/yuzu-admin" ("/-admin").
 * - headers: lower-case names, repeats as Headers joins them (", "; undici joins `cookie` with "; ").
 * - body: at most 65,536 bytes; the stream is cancelled once the cap is reached. Invalid UTF-8
 *   is kept as text with U+FFFD and makes json() answer {}.
 * - query: parseQuery() of the raw query string.
 * @param {Request} request
 * @param {FromWebRequestOptions} [opts]
 * @returns {Promise<YuzuRequest>}
 */
export function fromWebRequest(request: Request, opts?: FromWebRequestOptions): Promise<YuzuRequest>;
/**
 * PHP parse_str() / $_GET of a raw query string (without the "?"):
 * `a=1&a=2` → { a: '2' }; `a[]=1&a[]=2` → { a: ['1', '2'] }; `a[x]=1` → { a: { x: '1' } };
 * '.' and ' ' in top-level names become '_'; '+' and %XX decoded as urldecode(); bracket keys
 * nest (`a[x][y]`), up to 64 levels (deeper drops the whole variable); at most 1,000 variables
 * (the rest ignored); names cut at a NUL; empty names skipped; an unterminated '[' turns into '_'.
 *
 * Differences from PHP, by design: names or keys `__proto__`, `constructor`, `prototype` drop the
 * variable; objects are null-prototype; integer-like keys of a non-list array come first in
 * JavaScript order; invalid UTF-8 after decoding becomes U+FFFD.
 * @param {string} qs
 * @returns {Record<string, unknown>}
 */
export function parseQuery(qs: string): Record<string, unknown>;
/** PHP reads php://input with this limit (Request::fromGlobals). */
export const MAX_BODY_BYTES: 65536;
/**
 * An incoming request. Immutable (frozen), like PHP's readonly properties.
 */
export class YuzuRequest {
    /**
     * @param {YuzuRequestInit} init
     */
    constructor(init: YuzuRequestInit);
    /** @type {string} */
    method: string;
    /** @type {string} */
    path: string;
    /** @type {Readonly<Record<string, string>>} lower-case names (null-prototype object) */
    headers: Readonly<Record<string, string>>;
    /** @type {string} */
    body: string;
    /** @type {string} */
    ip: string;
    /** @type {Readonly<Record<string, unknown>>} */
    query: Readonly<Record<string, unknown>>;
    /** @type {boolean} */
    https: boolean;
    /** @type {string|null} */
    country: string | null;
    /**
     * A header by name (case-insensitive), null when absent.
     * @param {string} name
     * @returns {string|null}
     */
    header(name: string): string | null;
    /**
     * The JSON body: the decoded object or array (a top-level JSON list is returned as the array,
     * where field lookups find nothing, as in PHP), or {} when the body is not JSON, is a JSON
     * scalar, nests deeper than 512, or its bytes were not valid UTF-8 (PHP's json_decode fails).
     * @returns {Record<string, unknown>|unknown[]}
     */
    json(): Record<string, unknown> | unknown[];
    #private;
}
export type FromWebRequestOptions = {
    /**
     * the URL prefix Yuzu is mounted under, e.g. "/yuzu"
     */
    basePath?: string | undefined;
    /**
     * the client address the adapter trusts; default '0.0.0.0'
     */
    ip?: string | undefined;
    /**
     * default false
     */
    https?: boolean | undefined;
    /**
     * default null
     */
    country?: string | null | undefined;
};
export type YuzuRequestInit = {
    method: string;
    path: string;
    /**
     * names are lower-cased on construction
     */
    headers?: Record<string, string> | undefined;
    body?: string | undefined;
    /**
     * default '0.0.0.0'
     */
    ip?: string | undefined;
    /**
     * the parsed query string (parseQuery), default {}
     */
    query?: Record<string, unknown> | undefined;
    /**
     * whether the request came over HTTPS, default false
     */
    https?: boolean | undefined;
    /**
     * ISO 3166-1 alpha-2 from a trusted host source; null = not set
     */
    country?: string | null | undefined;
};
/**
 * A PHP array while parsing: insertion-ordered keys and the next free index. Integer-like keys
 * ("5", "-3") are already in PHP's canonical decimal form, so one Map key stands for one PHP key.
 */
export type PhpArray = {
    map: Map<string, PhpValue>;
    next: bigint | null;
};
/**
 * A PHP array while parsing: insertion-ordered keys and the next free index. Integer-like keys
 * ("5", "-3") are already in PHP's canonical decimal form, so one Map key stands for one PHP key.
 */
export type PhpValue = string | PhpArray;

/**
 * Builds a Web Response. Each `Set-Cookie` entry (any case) is appended, never joined: PHP code
 * puts one cookie per Set-Cookie header value (AdminApi login/logout). Other names are set, so a
 * later entry differing only in case replaces an earlier one, as PHP's header() does.
 * With `head`, the same headers and an empty body; 204, 205 and 304 always have a null body.
 * @param {YuzuResponse} r
 * @param {{ head?: boolean }} [opts]
 * @returns {Response}
 */
export function toWebResponse(r: YuzuResponse, opts?: {
    head?: boolean;
}): Response;
export class YuzuResponse {
    /**
     * A JSON response (`Content-Type: application/json; charset=utf-8`); the body is
     * JSON.stringify(data) (spec 3.4: clients parse it, PHP's escaping differences don't matter).
     * @param {number} status
     * @param {Record<string, unknown>|unknown[]} data
     * @returns {YuzuResponse}
     */
    static json(status: number, data: Record<string, unknown> | unknown[]): YuzuResponse;
    /**
     * 204 with no headers and no body.
     * @returns {YuzuResponse}
     */
    static noContent(): YuzuResponse;
    /**
     * @param {number} status
     * @param {Readonly<Record<string, string>>} [headers] names keep the case given
     * @param {string|Uint8Array} [body]
     */
    constructor(status: number, headers?: Readonly<Record<string, string>>, body?: string | Uint8Array);
    /** @type {number} */
    status: number;
    /** @type {Readonly<Record<string, string>>} */
    headers: Readonly<Record<string, string>>;
    /** @type {string|Uint8Array} */
    body: string | Uint8Array;
    /**
     * A copy with one header added or replaced (exact-name match, as array_merge).
     * @param {string} name
     * @param {string} value
     * @returns {YuzuResponse}
     */
    withHeader(name: string, value: string): YuzuResponse;
    /**
     * A copy with headers added or replaced (exact-name match, as array_merge).
     * @param {Readonly<Record<string, string>>} headers
     * @returns {YuzuResponse}
     */
    withHeaders(headers: Readonly<Record<string, string>>): YuzuResponse;
    /**
     * The body decoded as JSON when it is an object or array (a list comes back as an array),
     * else null. A Uint8Array body must be valid UTF-8.
     * @returns {Record<string, unknown>|unknown[]|null}
     */
    data(): Record<string, unknown> | unknown[] | null;
}

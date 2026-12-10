/** Port of Crawl\Url. */
export class Url {
    /**
     * Resolves `href` against `base` (RFC 3986). Null for anything that is not http(s): mailto:,
     * tel:, javascript:, data:, empty or broken values.
     * @param {string} base
     * @param {string} href
     * @returns {string|null}
     */
    static resolve(base: string, href: string): string | null;
    /**
     * One form per page: lower-case scheme and host, no fragment, no default port, no user info,
     * query dropped (or, with `keepQuery`, only tracking parameters dropped), spaces percent-encoded.
     * The trailing slash is kept as given. Null if not http(s).
     * @param {string} url
     * @param {boolean} [keepQuery]
     * @returns {string|null}
     */
    static normalize(url: string, keepQuery?: boolean): string | null;
    /**
     * strtolower(parse_url($url, PHP_URL_HOST)), '' when there is none.
     * @param {string} url
     * @returns {string}
     */
    static host(url: string): string;
    /**
     * Path plus "?query" (if any), the part robots.txt rules and exclude patterns look at.
     * @param {string} url
     * @returns {string}
     */
    static pathAndQuery(url: string): string;
    /**
     * The www / non-www twin of a host.
     * @param {string} host
     * @returns {string}
     */
    static twin(host: string): string;
    /**
     * Removes "." and ".." segments (Url::removeDots).
     * @param {string} path
     * @returns {string}
     */
    static removeDots(path: string): string;
}

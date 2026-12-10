/** @typedef {[boolean, string]} Rule [allow, pattern] */
/** Port of Crawl\Robots. */
export class Robots {
    /** Steps the matcher may take for one rule before it gives up (PHP: pcre.backtrack_limit). */
    static matchLimit: number;
    /**
     * @param {string} text robots.txt
     * @param {string} [agent]
     * @returns {Robots}
     */
    static parse(text: string, agent?: string): Robots;
    /**
     * @param {unknown} a
     * @returns {Robots}
     */
    static fromArray(a: unknown): Robots;
    /**
     * Whether `pattern` matches the rawurldecoded path (both as bytes). Null when the matcher gave
     * up (the PCRE error case of PHP).
     * @param {string} pattern
     * @param {string} subject binary string (rawurldecoded path)
     * @returns {boolean|null}
     */
    static matches(pattern: string, subject: string): boolean | null;
    /**
     * @param {Rule[]} [rules]
     * @param {string[]} [sitemaps]
     */
    constructor(rules?: Rule[], sitemaps?: string[]);
    /** @type {readonly Rule[]} */
    rules: readonly Rule[];
    /** @type {readonly string[]} */
    sitemapList: readonly string[];
    /**
     * @param {string} path the URL path with its query, e.g. "/shop?page=2"
     * @returns {boolean}
     */
    allowed(path: string): boolean;
    /** @returns {string[]} */
    sitemaps(): string[];
    /** @returns {{ r: Rule[], s: string[] }} */
    toArray(): {
        r: Rule[];
        s: string[];
    };
}
/**
 * [allow, pattern]
 */
export type Rule = [boolean, string];

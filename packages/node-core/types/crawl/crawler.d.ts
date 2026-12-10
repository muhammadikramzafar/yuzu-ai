/**
 * A PHP-style pattern ("#…#flags") as a RegExp; RegExps pass through. Flags i, m, s, u, x are
 * mapped (x drops whitespace and comments); an invalid pattern never matches, as preg_match()
 * returning false.
 * @param {RegExp|string} p
 * @returns {RegExp|null}
 */
export function phpPattern(p: RegExp | string): RegExp | null;
/** @typedef {import('../store/database.js').Database} Database */
/** @typedef {import('../knowledge/index.js').Index} Index */
/** @typedef {import('../http/transport.js').Transport} Transport */
/** @typedef {import('../http/transport.js').OutResponse} OutResponse */
/** @typedef {OutResponse & { bytes?: Uint8Array }} CrawlResponse */
/**
 * What the crawler needs from the runtime (a full Runtime fits).
 * @typedef {object} CrawlRuntime
 * @property {() => number} now
 * @property {(ms: number) => Promise<void>} sleep
 * @property {(host: string) => Promise<string[]>} resolve
 * @property {{ pinning: boolean, privateEgress: boolean }} capabilities
 */
/**
 * @typedef {object} CrawlerOptions
 * @property {string} site_url
 * @property {boolean} [allow_private]
 * @property {((host: string) => string[]|Promise<string[]>)|null} [resolver]
 * @property {number} [max_pages]
 * @property {number} [max_depth]
 * @property {string} [user_agent]
 * @property {number} [delay_ms]
 * @property {number} [connect_timeout]
 * @property {number} [timeout]
 * @property {number} [max_bytes]
 * @property {(RegExp|string)[]} [exclude] RegExps, or PHP-style patterns such as "#/shop/#i"
 * @property {boolean} [keep_query]
 */
/** @typedef {{ done: boolean, processed: number, indexed: number, errors: number, skipped: number, queued: number }} StepResult */
export const USER_AGENT: "YuzuBot/0.2 (+https://github.com/muhammadikramzafar/yuzu-ai)";
export const DEFAULT_EXCLUDE: readonly RegExp[];
/** Port of Crawl\Crawler. */
export class Crawler {
    /**
     * True when an X-Robots-Tag value says noindex (or none) for every bot or for yuzubot.
     * @param {string} value
     * @returns {boolean}
     */
    static headerNoindex(value: string): boolean;
    /**
     * Root element name and its <loc> values. Documents with a DOCTYPE or ENTITY declaration are
     * refused before parsing (no sitemap needs a DTD: this stops entity expansion), and so are
     * documents that are not well-formed XML (as DOMDocument::loadXML).
     * @param {Uint8Array|string} input
     * @returns {[string, string[]]}
     */
    static parseSitemap(input: Uint8Array | string): [string, string[]];
    /**
     * @param {Database} db
     * @param {Index} index
     * @param {Transport} transport
     * @param {CrawlerOptions} options
     * @param {CrawlRuntime} runtime
     */
    constructor(db: Database, index: Index, transport: Transport, options: CrawlerOptions, runtime: CrawlRuntime);
    db: import("../store/database.js").Database;
    index: import("../knowledge/index.js").Index;
    transport: import("../http/transport.js").Transport;
    runtime: CrawlRuntime;
    /** @type {string} */
    siteUrl: string;
    host: string;
    /** @type {Set<string>} */
    hosts: Set<string>;
    scheme: string;
    /** @type {number|null} */
    port: number | null;
    allowPrivate: boolean;
    /** @type {(host: string) => Promise<unknown>} */
    resolver: (host: string) => Promise<unknown>;
    /** @type {Map<string, string|null>} host => why it may not be fetched (null: allowed) */
    hostChecks: Map<string, string | null>;
    /** @type {Map<string, string[]>} host => the checked addresses the transport is pinned to */
    hostIps: Map<string, string[]>;
    maxPages: number;
    maxDepth: number;
    userAgent: string;
    delayMs: number;
    connectTimeout: number;
    timeout: number;
    maxBytes: number;
    /** @type {(RegExp|null)[]} */
    exclude: (RegExp | null)[];
    keepQuery: boolean;
    /** @type {Robots|null} */
    robotsCache: Robots | null;
    fetchedOnce: boolean;
    /** @returns {string} */
    now(): string;
    /**
     * Starts a new crawl: empties the queue, reads robots.txt and the sitemaps, and queues the home
     * page plus the sitemap URLs (at most max_pages in all).
     * @returns {Promise<{ queued: number, sitemaps: number, started_at: string }>}
     */
    start(): Promise<{
        queued: number;
        sitemaps: number;
        started_at: string;
    }>;
    /**
     * Processes queued URLs until the time budget is used (always at least one).
     * @param {number} [budgetSeconds]
     * @returns {Promise<StepResult>}
     */
    step(budgetSeconds?: number): Promise<StepResult>;
    /** @returns {Promise<Record<string, unknown> & { state: string, started_at: string|null, finished_at: string|null, total: number }>} */
    status(): Promise<Record<string, unknown> & {
        state: string;
        started_at: string | null;
        finished_at: string | null;
        total: number;
    }>;
    /**
     * @param {string} url
     * @param {number} depth
     * @param {number} attempts
     * @returns {Promise<string>} 'indexed' | 'skipped' | 'errors' | 'retry'
     */
    processPage(url: string, depth: number, attempts: number): Promise<string>;
    /**
     * The response body as bytes, cut at max_bytes.
     * @param {CrawlResponse} res
     * @returns {Uint8Array}
     */
    bodyBytes(res: CrawlResponse): Uint8Array;
    /**
     * GET with redirects followed by hand: at most 3 hops, each one only to the site's own hosts,
     * not excluded and allowed by robots.txt.
     * @param {string} url
     * @returns {Promise<{ response: CrawlResponse, url: string, skip: string|null }>}
     */
    fetch(url: string): Promise<{
        response: CrawlResponse;
        url: string;
        skip: string | null;
    }>;
    /**
     * @param {string} url
     * @returns {Promise<CrawlResponse>}
     */
    get(url: string): Promise<CrawlResponse>;
    /**
     * Null when the host may be fetched; else 'unresolved' or why not. Every address the host
     * resolves to must be public, unless allow_private is on. Cached per host.
     * @param {string} host
     * @returns {Promise<string|null>}
     */
    hostCheck(host: string): Promise<string | null>;
    /**
     * Adds a URL if it is on this site, new, and the queue has room.
     * @param {string} url
     * @param {number} depth
     * @param {string} source
     * @param {boolean} [ignoreCap]
     * @returns {Promise<boolean>}
     */
    enqueue(url: string, depth: number, source: string, ignoreCap?: boolean): Promise<boolean>;
    /**
     * @param {string} url
     * @param {number} depth
     * @param {string} source
     * @param {string} status
     */
    insertRow(url: string, depth: number, source: string, status: string): Promise<void>;
    /**
     * @param {string} url
     * @param {string} status
     * @param {string|null} error
     * @returns {Promise<string>}
     */
    mark(url: string, status: string, error: string | null): Promise<string>;
    /**
     * @param {string|null} [status]
     * @returns {Promise<number>}
     */
    count(status?: string | null): Promise<number>;
    /** Removes pages not seen in this run, then records the finish. */
    finish(): Promise<void>;
    /**
     * The URL on this site's origin, or null. The twin host is folded into the site host; on an
     * https site an http URL is folded into https; an http site may also reach https. Any other
     * scheme or port is another service: refused. `url` must be normalised.
     * @param {string|null} url
     * @returns {string|null}
     */
    sameSite(url: string | null): string | null;
    /**
     * @param {string} url
     * @returns {boolean}
     */
    excluded(url: string): boolean;
    /** @returns {string} */
    origin(): string;
    /** @returns {Promise<Robots>} */
    robots(): Promise<Robots>;
    /**
     * Parsed robots.txt, from the {meta} cache unless `fresh`.
     * @param {boolean} fresh
     * @returns {Promise<Robots>}
     */
    loadRobots(fresh: boolean): Promise<Robots>;
    /**
     * Reads sitemaps (and the child sitemaps of an index) into the queue.
     * @param {string[]} urls
     * @param {{ n: number }} read sitemaps read (in/out)
     * @returns {Promise<number>} page URLs found (queued or already there)
     */
    readSitemaps(urls: string[], read: {
        n: number;
    }): Promise<number>;
    /**
     * @param {string} name
     * @returns {Promise<string|null>}
     */
    getMeta(name: string): Promise<string | null>;
    /**
     * @param {string} name
     * @param {string} value
     */
    setMeta(name: string, value: string): Promise<void>;
}
export type Database = import("../store/database.js").Database;
export type Index = import("../knowledge/index.js").Index;
export type Transport = import("../http/transport.js").Transport;
export type OutResponse = import("../http/transport.js").OutResponse;
export type CrawlResponse = OutResponse & {
    bytes?: Uint8Array;
};
/**
 * What the crawler needs from the runtime (a full Runtime fits).
 */
export type CrawlRuntime = {
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    resolve: (host: string) => Promise<string[]>;
    capabilities: {
        pinning: boolean;
        privateEgress: boolean;
    };
};
export type CrawlerOptions = {
    site_url: string;
    allow_private?: boolean | undefined;
    resolver?: ((host: string) => string[] | Promise<string[]>) | null | undefined;
    max_pages?: number | undefined;
    max_depth?: number | undefined;
    user_agent?: string | undefined;
    delay_ms?: number | undefined;
    connect_timeout?: number | undefined;
    timeout?: number | undefined;
    max_bytes?: number | undefined;
    /**
     * RegExps, or PHP-style patterns such as "#/shop/#i"
     */
    exclude?: (string | RegExp)[] | undefined;
    keep_query?: boolean | undefined;
};
export type StepResult = {
    done: boolean;
    processed: number;
    indexed: number;
    errors: number;
    skipped: number;
    queued: number;
};
import { Robots } from './robots.js';

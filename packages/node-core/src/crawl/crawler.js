// @ts-check
/**
 * Port of Crawl\Crawler (packages/php-core/src/Crawl/Crawler.php): crawls one website into the
 * Index, in short steps (the admin panel calls step() until it reports done).
 *
 * start() seeds {crawl_queue} from the sitemaps and the home page; step() fetches queued pages in
 * order of depth, honouring robots.txt, and indexes them. Only the site's own origin is ever
 * fetched: its host (and the www / non-www twin), its scheme (an http site may move to https) and
 * its port. Hosts that resolve to private, loopback, link-local or unique-local addresses are
 * refused unless allow_private is set (forced off when the runtime has no private egress, as on
 * Workers; spec/v0.3.md 5.4). Where the runtime can pin (Node), every request connects to exactly
 * the addresses that were checked, and the connected address is checked again.
 *
 * Node-specific points (spec/v0.3-notes/N3.md):
 * - the page body is read from the transport's `bytes` (raw, decoded content) when it provides
 *   them, so the charset rules of PHP apply; else from the UTF-8 `body`;
 * - a body longer than max_bytes is cut here as well (stricter: a transport that ignores
 *   maxBytes can't hand a gzip bomb's output to the parser);
 * - time comes from runtime.now(), the delay between requests from runtime.sleep().
 */

import { Url } from './url.js';
import { Robots } from './robots.js';
import { Extractor } from './extractor.js';
import { convertBytes, strictUtf8, latin1View } from './charset.js';
import { parseXml, elements, textContent, localName } from './html.js';
import { send as sendVia } from '../http/transport.js';
import { dbNow } from '../store/database.js';
import { IpGuard } from '../support/ip-guard.js';
import { phpValidateIp } from '../support/inet.js';
import { InvalidArgumentError, errorClass } from '../support/errors.js';
import { parseUrl } from '../support/parse-url.js';
import { phpJsonEncode, phpJsonDecode, JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE } from '../support/json.js';
import { utf8 } from '../support/bytes.js';
import { asciiLower, byteLength, mbSubstr, phpInt, phpString, phpTrim } from '../support/php.js';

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

export const USER_AGENT = 'YuzuBot/0.2 (+https://github.com/muhammadikramzafar/yuzu-ai)';

export const DEFAULT_EXCLUDE = Object.freeze([
  /\/wp-(?:admin|login|json)/i,
  /\/(?:cart|checkout|my-account|account|login|register|logout)(?:[/?.]|$)/i,
  /add-to-cart/i,
  /\/feed(?:[/?]|$)/i,
  /\/tag\//i,
  /\/author\//i,
  /\/search(?:[/?]|$)/i,
  /[?&]s=/,
  /\/page\/[0-9]+/i,
  /\/cdn-cgi\//i,
  /\.(?:pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?|css|js|xml|json|txt)(?:\?|$)/i,
]);

const MAX_REDIRECTS = 3;
const MAX_CHILD_SITEMAPS = 20;
const MAX_ATTEMPTS = 2;
const PRIVATE = 'private address (allow_private is off)';

/**
 * A PHP-style pattern ("#…#flags") as a RegExp; RegExps pass through. Flags i, m, s, u, x are
 * mapped (x drops whitespace and comments); an invalid pattern never matches, as preg_match()
 * returning false.
 * @param {RegExp|string} p
 * @returns {RegExp|null}
 */
export function phpPattern(p) {
  if (p instanceof RegExp) {
    return p;
  }
  const s = String(p);
  if (s.length < 2) {
    return null;
  }
  const open = s[0];
  const close = ({ '(': ')', '[': ']', '{': '}', '<': '>' })[open] ?? open;
  const end = s.lastIndexOf(close);
  if (end <= 0 || /[A-Za-z0-9\\\s]/.test(open)) {
    return null;
  }
  let body = s.slice(1, end);
  const mods = s.slice(end + 1);
  if (/[^imsuxUD]/.test(mods)) {
    return null;
  }
  if (mods.includes('x')) {
    body = body.replace(/\\#/g, '\u0000').replace(/#[^\n]*/g, '').replace(/\s+/g, '').replace(/\u0000/g, '\\#');
  }
  try {
    return new RegExp(body, [...new Set(mods.replace(/[xUD]/g, ''))].join(''));
  } catch {
    return null;
  }
}

/** Port of Crawl\Crawler. */
export class Crawler {
  /**
   * @param {Database} db
   * @param {Index} index
   * @param {Transport} transport
   * @param {CrawlerOptions} options
   * @param {CrawlRuntime} runtime
   */
  constructor(db, index, transport, options, runtime) {
    this.db = db;
    this.index = index;
    this.transport = transport;
    this.runtime = runtime;
    const site = Url.normalize(phpString(options.site_url ?? ''), false);
    if (site === null) {
      throw new InvalidArgumentError('Yuzu crawler: site_url must be an http(s) URL');
    }
    /** @type {string} */
    this.siteUrl = site;
    this.host = Url.host(site);
    /** @type {Set<string>} */
    this.hosts = new Set([this.host, Url.twin(this.host)]);
    const p = /** @type {import('../support/parse-url.js').ParsedUrl} */ (parseUrl(site));
    this.scheme = p.scheme ?? '';
    /** @type {number|null} */
    this.port = p.port ?? null;
    this.allowPrivate = options.allow_private === true && runtime.capabilities.privateEgress;
    const resolver = options.resolver;
    /** @type {(host: string) => Promise<unknown>} */
    this.resolver = typeof resolver === 'function' ? async (h) => resolver(h) : (h) => runtime.resolve(h);
    /** @type {Map<string, string|null>} host => why it may not be fetched (null: allowed) */
    this.hostChecks = new Map();
    /** @type {Map<string, string[]>} host => the checked addresses the transport is pinned to */
    this.hostIps = new Map();
    this.maxPages = Math.max(1, phpInt(options.max_pages ?? 200));
    this.maxDepth = Math.max(0, phpInt(options.max_depth ?? 4));
    this.userAgent = phpString(options.user_agent ?? USER_AGENT);
    this.delayMs = Math.max(0, phpInt(options.delay_ms ?? 300));
    this.connectTimeout = Math.max(1, phpInt(options.connect_timeout ?? 5));
    this.timeout = Math.max(1, phpInt(options.timeout ?? 15));
    this.maxBytes = Math.max(10_000, phpInt(options.max_bytes ?? 2_000_000));
    /** @type {(RegExp|null)[]} */
    this.exclude = (Array.isArray(options.exclude) ? options.exclude : options.exclude !== undefined ? [options.exclude] : DEFAULT_EXCLUDE).map(phpPattern);
    this.keepQuery = Boolean(options.keep_query ?? false);
    /** @type {Robots|null} */
    this.robotsCache = null;
    this.fetchedOnce = false;
  }

  /** @returns {string} */
  now() {
    return dbNow(this.runtime.now());
  }

  /**
   * Starts a new crawl: empties the queue, reads robots.txt and the sitemaps, and queues the home
   * page plus the sitemap URLs (at most max_pages in all).
   * @returns {Promise<{ queued: number, sitemaps: number, started_at: string }>}
   */
  async start() {
    await this.db.run('DELETE FROM {crawl_queue}');
    const startedAt = this.now();
    await this.setMeta('crawl_started_at', startedAt);
    await this.setMeta('crawl_finished_at', '');
    await this.setMeta('crawl_state', 'running');

    const robots = await this.loadRobots(true);
    await this.enqueue(this.siteUrl, 0, 'seed');

    const read = { n: 0 };
    const roots = robots.sitemaps();
    const found = roots.length > 0 ? await this.readSitemaps(roots, read) : 0;
    if (found === 0) {
      for (const path of ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml']) {
        if ((await this.readSitemaps([this.origin() + path], read)) > 0) {
          break;
        }
      }
    }
    return { queued: await this.count('queued'), sitemaps: read.n, started_at: startedAt };
  }

  /**
   * Processes queued URLs until the time budget is used (always at least one).
   * @param {number} [budgetSeconds]
   * @returns {Promise<StepResult>}
   */
  async step(budgetSeconds = 20.0) {
    const began = this.runtime.now();
    const counts = { processed: 0, indexed: 0, errors: 0, skipped: 0 };
    /** @type {Set<string>} URLs that failed in this step wait for the next one */
    const tried = new Set();

    if ((await this.getMeta('crawl_state')) !== 'running') {
      return { done: true, ...counts, queued: await this.count('queued') };
    }
    const order = this.db.dialect === 'postgres' ? 'url COLLATE "C"' : 'url';
    for (;;) {
      if (counts.processed > 0 && (this.runtime.now() - began) / 1000 >= budgetSeconds) {
        break;
      }
      /** @type {Record<string, unknown>|null} */
      let row = null;
      for (const r of await this.db.all(`SELECT url, depth, attempts FROM {crawl_queue} WHERE status = 'queued' ORDER BY depth, updated_at, ${order} LIMIT 50`)) {
        if (!tried.has(phpString(r.url))) {
          row = r;
          break;
        }
      }
      if (row === null) {
        break;
      }
      counts.processed++;
      const url = phpString(row.url);
      const attempts = phpInt(row.attempts);
      if (attempts >= MAX_ATTEMPTS) {
        // Still queued after its last attempt: an earlier request died while processing it
        await this.mark(url, 'error', 'failed while processing');
        counts.errors++;
        continue;
      }
      // Count the attempt first, so a page that kills the request is given up on
      await this.db.run('UPDATE {crawl_queue} SET attempts = ?, updated_at = ? WHERE url = ?', [attempts + 1, this.now(), url]);
      /** @type {string} */
      let result;
      try {
        result = await this.processPage(url, phpInt(row.depth), attempts);
      } catch (e) {
        result = await this.mark(url, 'error', 'internal error: ' + errorClass(e));
      }
      if (result === 'retry') {
        tried.add(url);
      } else if (result === 'indexed' || result === 'errors' || result === 'skipped') {
        counts[result]++;
      }
    }
    const queued = await this.count('queued');
    const done = queued === 0;
    if (done) {
      await this.finish();
    }
    return { done, ...counts, queued };
  }

  /** @returns {Promise<Record<string, unknown> & { state: string, started_at: string|null, finished_at: string|null, total: number }>} */
  async status() {
    /** @type {Record<string, number>} */
    const by = { queued: 0, done: 0, error: 0, skipped: 0 };
    for (const r of await this.db.all('SELECT status, COUNT(*) AS n FROM {crawl_queue} GROUP BY status')) {
      by[phpString(r.status)] = phpInt(r.n);
    }
    const started = await this.getMeta('crawl_started_at');
    const finished = await this.getMeta('crawl_finished_at');
    return {
      state: (await this.getMeta('crawl_state')) ?? 'idle',
      started_at: started !== null && started !== '' ? started : null,
      finished_at: finished !== null && finished !== '' ? finished : null,
      total: Object.values(by).reduce((a, b) => a + b, 0),
      ...by,
    };
  }

  // ---------------------------------------------------------------- one page

  /**
   * @param {string} url
   * @param {number} depth
   * @param {number} attempts
   * @returns {Promise<string>} 'indexed' | 'skipped' | 'errors' | 'retry'
   */
  async processPage(url, depth, attempts) {
    if (this.excluded(url)) {
      return this.mark(url, 'skipped', 'excluded');
    }
    // A page the host indexes itself (its own source) stays the host's: crawling it would take it over
    const owner = await this.db.value('SELECT source FROM {documents} WHERE url = ?', [url]);
    if (owner !== null && owner !== undefined && owner !== 'crawl') {
      return this.mark(url, 'skipped', 'indexed by host');
    }
    if (!(await this.robots()).allowed(Url.pathAndQuery(url))) {
      return this.mark(url, 'skipped', 'robots.txt');
    }

    const fetched = await this.fetch(url);
    if (fetched.skip !== null) {
      return this.mark(url, 'skipped', fetched.skip);
    }
    const res = fetched.response;
    const final = fetched.url;
    const status = res.status;

    if (status === 404 || status === 410) {
      await this.index.remove(url);
      await this.index.remove(final);
      return this.mark(url, 'error', 'HTTP ' + status);
    }
    if (status !== 200) {
      const error = status === 0 ? (res.timedOut ? 'timeout' : 'network error: ' + mbSubstr(phpString(res.error), 0, 150)) : 'HTTP ' + status;
      if (attempts + 1 < MAX_ATTEMPTS) {
        await this.db.run('UPDATE {crawl_queue} SET attempts = ?, error = ?, updated_at = ? WHERE url = ?', [attempts + 1, error, this.now(), url]);
        return 'retry';
      }
      await this.db.run('UPDATE {crawl_queue} SET attempts = ? WHERE url = ?', [attempts + 1, url]);
      return this.mark(url, 'error', error);
    }

    const type = asciiLower(res.headers['content-type'] ?? '');
    /** @type {Uint8Array|string} */
    let body = this.bodyBytes(res);
    if (type !== '' ? !/text\/html|application\/xhtml\+xml/.test(type) : !startsWithTag(body)) {
      return this.mark(url, 'skipped', 'not html');
    }
    const cm = /charset[ \t\n\x0B\f\r]*=[ \t\n\x0B\f\r]*["']?([A-Za-z0-9_\-]+)/.exec(type);
    if (cm && cm[1] !== 'utf-8' && cm[1] !== 'utf8' && strictUtf8(body) === null) {
      const converted = convertBytes(body, cm[1]);
      if (converted !== null) {
        body = converted; // unknown charset: the extractor guesses
      }
    }

    // A redirect inside the site: the page is indexed under where it ended up
    let pageUrl = url;
    if (final !== url) {
      const existing = await this.db.value('SELECT status FROM {crawl_queue} WHERE url = ?', [final]);
      await this.index.remove(url);
      if (existing !== null && existing !== undefined && existing !== 'queued') {
        return this.mark(url, 'skipped', 'redirect');
      }
      await this.mark(url, 'skipped', 'redirect');
      if (existing === null || existing === undefined) {
        await this.insertRow(final, depth, 'link', 'queued');
      }
      pageUrl = final;
    }

    const page = Extractor.extract(body, pageUrl);

    // The X-Robots-Tag header counts the same as <meta name="robots"> (or "yuzubot")
    if (page.noindex || Crawler.headerNoindex(res.headers['x-robots-tag'] ?? '')) {
      await this.index.remove(pageUrl);
      return this.mark(pageUrl, 'skipped', 'noindex');
    }

    if (page.canonical !== null) {
      const canonical = this.sameSite(Url.normalize(page.canonical, this.keepQuery));
      if (canonical !== null && canonical !== pageUrl) {
        await this.index.remove(pageUrl);
        // Replaces this page, so it may go over max_pages by one
        await this.enqueue(canonical, depth, 'link', true);
        return this.mark(pageUrl, 'skipped', 'canonical');
      }
    }

    if (page.chunks.length === 0) {
      await this.index.remove(pageUrl);
      return this.mark(pageUrl, 'skipped', 'no text');
    }

    await this.index.put(pageUrl, page.title, page.lang, page.chunks, 'crawl', page.description);
    await this.mark(pageUrl, 'done', null);

    if (!page.nofollow && depth + 1 <= this.maxDepth) {
      for (const link of page.links) {
        if ((await this.count()) >= this.maxPages) {
          break;
        }
        if (!this.excluded(link)) {
          await this.enqueue(link, depth + 1, 'link');
        }
      }
    }
    return 'indexed';
  }

  /**
   * The response body as bytes, cut at max_bytes.
   * @param {CrawlResponse} res
   * @returns {Uint8Array}
   */
  bodyBytes(res) {
    const bytes = res.bytes instanceof Uint8Array ? res.bytes : utf8(res.body ?? '');
    return bytes.length > this.maxBytes ? bytes.subarray(0, this.maxBytes) : bytes;
  }

  /**
   * GET with redirects followed by hand: at most 3 hops, each one only to the site's own hosts,
   * not excluded and allowed by robots.txt.
   * @param {string} url
   * @returns {Promise<{ response: CrawlResponse, url: string, skip: string|null }>}
   */
  async fetch(url) {
    let current = url;
    for (let hop = 0; ; hop++) {
      const blocked = await this.hostCheck(Url.host(current));
      if (blocked !== null && blocked !== 'unresolved') {
        return { response: noResponse(blocked), url: current, skip: blocked };
      }
      const res = await this.get(current);
      const location = res.headers.location;
      if (res.status < 300 || res.status >= 400 || location === undefined) {
        return { response: res, url: current, skip: null };
      }
      if (hop >= MAX_REDIRECTS) {
        return { response: res, url: current, skip: 'too many redirects' };
      }
      const resolved = Url.resolve(current, location);
      const target = resolved !== null ? this.sameSite(Url.normalize(resolved, this.keepQuery)) : null;
      if (target === null) {
        return { response: res, url: current, skip: 'redirect to another site' };
      }
      if (target === current) {
        return { response: res, url: current, skip: 'redirect loop' };
      }
      if (hop === 0 && target !== url && (await this.db.value('SELECT 1 FROM {crawl_queue} WHERE url = ?', [target])) !== null) {
        // Already queued or crawled under its own URL: no need to fetch it twice
        return { response: res, url: current, skip: 'redirect to a known page' };
      }
      if (this.excluded(target) || !(await this.robots()).allowed(Url.pathAndQuery(target))) {
        return { response: res, url: current, skip: 'redirect to an excluded page' };
      }
      current = target;
    }
  }

  /**
   * @param {string} url
   * @returns {Promise<CrawlResponse>}
   */
  async get(url) {
    if (this.fetchedOnce && this.delayMs > 0) {
      await this.runtime.sleep(this.delayMs);
    }
    if (this.sameSite(Url.normalize(url, true)) !== url) {
      // Never reached: every caller checks first. Kept as the last line of defence.
      return noResponse('host not allowed');
    }
    const host = Url.host(url);
    const blocked = await this.hostCheck(host);
    if (blocked !== null) {
      return noResponse(blocked === 'unresolved' ? 'could not resolve host' : blocked);
    }
    this.fetchedOnce = true;
    const headers = {
      'User-Agent': this.userAgent,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5',
      'Accept-Language': '*',
    };
    const ips = this.hostIps.get(host);
    /** @type {CrawlResponse} */
    let res;
    if (this.runtime.capabilities.pinning && ips !== undefined) {
      // Connect to exactly the addresses checked above (no second lookup: DNS rebinding)
      const port = parseUrl(url)?.port || (url.startsWith('https:') ? 443 : 80);
      const list = ips.map((ip) => (ip.includes(':') ? '[' + ip + ']' : ip));
      res = await sendVia(this.transport, 'GET', url, headers, null, this.connectTimeout, this.timeout, {
        pin: [host.replace(/^\[+|\]+$/g, '') + ':' + port + ':' + list.join(',')],
        checkIp: (ip) => IpGuard.isPublic(ip),
        maxBytes: this.maxBytes,
      });
    } else {
      // Without pinning (Workers) the name is resolved again by the platform: the check above still
      // stops a host whose DNS points at a private address (and Workers can't reach one anyway)
      res = await sendVia(this.transport, 'GET', url, headers, null, this.connectTimeout, this.timeout, { maxBytes: this.maxBytes });
    }
    /** @type {Record<string, string>} */
    const lower = {};
    for (const [k, v] of Object.entries(res.headers ?? {})) {
      lower[asciiLower(k)] = v;
    }
    return { ...res, headers: lower };
  }

  /**
   * True when an X-Robots-Tag value says noindex (or none) for every bot or for yuzubot.
   * @param {string} value
   * @returns {boolean}
   */
  static headerNoindex(value) {
    // Directives that carry a value after a colon, so they are not read as bot names
    const valued = ['unavailable_after', 'max-snippet', 'max-image-preview', 'max-video-preview'];
    for (const line of asciiLower(value).split(/\r\n|\r|\n/)) {
      /** @type {string|null} */
      let bot = null;
      for (let part of line.split(',')) {
        part = phpTrim(part);
        const m = /^([a-z0-9._-]+)[ \t\n\x0B\f\r]*:[ \t\n\x0B\f\r]*([\s\S]*)$/.exec(part);
        if (m && !valued.includes(m[1])) {
          bot = m[1];
          part = phpTrim(m[2]);
        }
        if ((bot === null || bot === 'yuzubot') && (part === 'noindex' || part === 'none')) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Null when the host may be fetched; else 'unresolved' or why not. Every address the host
   * resolves to must be public, unless allow_private is on. Cached per host.
   * @param {string} host
   * @returns {Promise<string|null>}
   */
  async hostCheck(host) {
    if (this.hostChecks.has(host)) {
      return /** @type {string|null} */ (this.hostChecks.get(host));
    }
    const bare = host.replace(/^[\[\]]+|[\[\]]+$/g, '');
    /** @type {string|null} */
    let reason = null;
    if (this.allowPrivate) {
      reason = null;
    } else if (bare === 'localhost' || bare.endsWith('.localhost')) {
      reason = PRIVATE;
    } else {
      /** @type {unknown[]} */
      let ips;
      if (phpValidateIp(bare) !== null) {
        ips = [bare];
      } else {
        const r = await this.resolver(bare);
        ips = Array.isArray(r) ? r : r === null || r === undefined ? [] : [r];
      }
      if (ips.length === 0) {
        reason = 'unresolved';
      }
      for (const ip of ips) {
        if (typeof ip !== 'string' || IpGuard.isPrivate(ip)) {
          reason = PRIVATE;
          break;
        }
      }
      if (reason === null) {
        this.hostIps.set(host, ips.map((ip) => String(ip).replace(/^[\[\]]+|[\[\]]+$/g, '')));
      }
    }
    // A failed lookup is retried on the next request, not cached
    if (reason !== 'unresolved') {
      this.hostChecks.set(host, reason);
    }
    return reason;
  }

  // ---------------------------------------------------------------- queue

  /**
   * Adds a URL if it is on this site, new, and the queue has room.
   * @param {string} url
   * @param {number} depth
   * @param {string} source
   * @param {boolean} [ignoreCap]
   * @returns {Promise<boolean>}
   */
  async enqueue(url, depth, source, ignoreCap = false) {
    const norm = this.sameSite(Url.normalize(url, this.keepQuery));
    if (norm === null || byteLength(norm) > 500 || this.excluded(norm)) {
      return false;
    }
    if (!ignoreCap && (await this.count()) >= this.maxPages) {
      return false;
    }
    if ((await this.db.value('SELECT 1 FROM {crawl_queue} WHERE url = ?', [norm])) !== null) {
      return false;
    }
    await this.insertRow(norm, depth, source, 'queued');
    return true;
  }

  /**
   * @param {string} url
   * @param {number} depth
   * @param {string} source
   * @param {string} status
   */
  async insertRow(url, depth, source, status) {
    await this.db.insert('crawl_queue', { url, depth, source, status, attempts: 0, error: null, updated_at: this.now() });
  }

  /**
   * @param {string} url
   * @param {string} status
   * @param {string|null} error
   * @returns {Promise<string>}
   */
  async mark(url, status, error) {
    await this.db.run('UPDATE {crawl_queue} SET status = ?, error = ?, updated_at = ? WHERE url = ?', [status, error !== null ? mbSubstr(error, 0, 255) : null, this.now(), url]);
    return status === 'done' ? 'indexed' : status === 'error' ? 'errors' : 'skipped';
  }

  /**
   * @param {string|null} [status]
   * @returns {Promise<number>}
   */
  async count(status = null) {
    return status === null
      ? phpInt(await this.db.value('SELECT COUNT(*) FROM {crawl_queue}'))
      : phpInt(await this.db.value('SELECT COUNT(*) FROM {crawl_queue} WHERE status = ?', [status]));
  }

  /** Removes pages not seen in this run, then records the finish. */
  async finish() {
    const done = (await this.db.all("SELECT url FROM {crawl_queue} WHERE status = 'done'")).map((r) => phpString(r.url));
    // A run that indexed nothing (site down, everything blocked) keeps the old index
    if (done.length > 0) {
      await this.index.removeExcept(done, 'crawl');
    }
    await this.setMeta('crawl_finished_at', this.now());
    await this.setMeta('crawl_state', 'finished');
  }

  // ---------------------------------------------------------------- rules

  /**
   * The URL on this site's origin, or null. The twin host is folded into the site host; on an
   * https site an http URL is folded into https; an http site may also reach https. Any other
   * scheme or port is another service: refused. `url` must be normalised.
   * @param {string|null} url
   * @returns {string|null}
   */
  sameSite(url) {
    if (url === null) {
      return null;
    }
    const p = parseUrl(url);
    if (p === null || p.scheme === undefined || p.host === undefined) {
      return null;
    }
    const host = asciiLower(p.host);
    if (!this.hosts.has(host)) {
      return null;
    }
    let scheme = asciiLower(p.scheme);
    const port = p.port ?? null;
    if (port !== this.port) {
      return null;
    }
    if (port !== null) {
      if (scheme !== this.scheme) {
        return null;
      }
    } else if (scheme !== this.scheme) {
      if (this.scheme === 'https') {
        scheme = 'https';
      } else if (scheme !== 'https') {
        return null;
      }
    }
    const prefix = p.scheme.length + 3 + p.host.length + (port !== null ? (':' + port).length : 0);
    return scheme + '://' + this.host + (port !== null ? ':' + port : '') + url.slice(prefix);
  }

  /**
   * @param {string} url
   * @returns {boolean}
   */
  excluded(url) {
    const target = Url.pathAndQuery(url);
    return this.exclude.some((re) => re !== null && (re.lastIndex = 0, re.test(target)));
  }

  /** @returns {string} */
  origin() {
    const p = /** @type {import('../support/parse-url.js').ParsedUrl} */ (parseUrl(this.siteUrl));
    return p.scheme + '://' + p.host + (p.port !== undefined ? ':' + p.port : '');
  }

  /** @returns {Promise<Robots>} */
  async robots() {
    if (this.robotsCache === null) {
      this.robotsCache = await this.loadRobots(false);
    }
    return this.robotsCache;
  }

  /**
   * Parsed robots.txt, from the {meta} cache unless `fresh`.
   * @param {boolean} fresh
   * @returns {Promise<Robots>}
   */
  async loadRobots(fresh) {
    if (!fresh) {
      const data = phpJsonDecode((await this.getMeta('crawl_robots')) ?? '');
      if (data !== null && typeof data === 'object') {
        this.robotsCache = Robots.fromArray(data);
        return this.robotsCache;
      }
    }
    const fetched = await this.fetch(this.origin() + '/robots.txt');
    const res = fetched.response;
    const robots = fetched.skip === null && res.status === 200 ? Robots.parse(res.body ?? '') : new Robots();
    const json = phpJsonEncode(robots.toArray(), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    await this.setMeta('crawl_robots', json === false ? '' : json);
    this.robotsCache = robots;
    return robots;
  }

  // ---------------------------------------------------------------- sitemaps

  /**
   * Reads sitemaps (and the child sitemaps of an index) into the queue.
   * @param {string[]} urls
   * @param {{ n: number }} read sitemaps read (in/out)
   * @returns {Promise<number>} page URLs found (queued or already there)
   */
  async readSitemaps(urls, read) {
    let found = 0;
    const pending = [...urls];
    /** @type {Set<string>} */
    const seen = new Set();
    let children = 0;
    while (pending.length > 0 && (await this.count()) < this.maxPages) {
      const sitemap = /** @type {string} */ (pending.shift());
      const resolved = Url.resolve(this.origin() + '/', sitemap);
      const norm = resolved !== null ? this.sameSite(Url.normalize(resolved, true)) : null;
      if (norm === null || seen.has(norm) || /\.gz(?:\?|$)/i.test(norm)) {
        continue;
      }
      seen.add(norm);
      const fetched = await this.fetch(norm);
      const res = fetched.response;
      if (fetched.skip !== null || res.status !== 200) {
        continue;
      }
      const bytes = this.bodyBytes(res);
      // A gzip file (".xml.gz" served as is) is skipped, as PHP; without raw bytes the second byte
      // 0x8B arrives as U+FFFD
      if ((bytes[0] === 0x1f && bytes[1] === 0x8b) || (res.bytes === undefined && (res.body ?? '').startsWith('\x1f�'))) {
        continue;
      }
      read.n++;
      const [kind, locs] = Crawler.parseSitemap(bytes);
      if (kind === 'sitemapindex') {
        for (const loc of locs) {
          if (children >= MAX_CHILD_SITEMAPS) {
            break;
          }
          children++;
          pending.push(loc);
        }
      } else if (kind === 'urlset') {
        for (const loc of locs) {
          if ((await this.count()) >= this.maxPages) {
            break;
          }
          const page = this.sameSite(Url.normalize(loc, this.keepQuery));
          if (page === null) {
            continue;
          }
          found++;
          await this.enqueue(page, 1, 'sitemap');
        }
      }
    }
    return found;
  }

  /**
   * Root element name and its <loc> values. Documents with a DOCTYPE or ENTITY declaration are
   * refused before parsing (no sitemap needs a DTD: this stops entity expansion), and so are
   * documents that are not well-formed XML (as DOMDocument::loadXML).
   * @param {Uint8Array|string} input
   * @returns {[string, string[]]}
   */
  static parseSitemap(input) {
    const raw = typeof input === 'string' ? input : latin1View(input);
    if (phpTrim(raw) === '') {
      return ['', []];
    }
    const upper = raw.toUpperCase();
    if (upper.includes('<!DOCTYPE') || upper.includes('<!ENTITY')) {
      return ['', []];
    }
    /** @type {string|null} */
    let xml;
    if (typeof input === 'string') {
      xml = input;
    } else {
      const decl = /^(?:\xEF\xBB\xBF)?<\?xml[^>]*?encoding[ \t\r\n]*=[ \t\r\n]*["']([A-Za-z0-9._\-]+)["']/.exec(raw);
      const label = decl !== null ? decl[1].toLowerCase() : 'utf-8';
      xml = label === 'utf-8' || label === 'utf8' ? strictUtf8(input) : convertBytes(input, label);
    }
    if (xml === null) {
      return ['', []];
    }
    const root = parseXml(xml);
    if (root === null) {
      return ['', []];
    }
    const kind = asciiLower(localName(root.name));
    /** @type {string[]} */
    const locs = [];
    for (const el of [root, ...elements(root)]) {
      if (localName(el.name) !== 'loc') {
        continue;
      }
      const parent = el.parent !== null ? asciiLower(localName(el.parent.name)) : '';
      if ((kind === 'urlset' && parent === 'url') || (kind === 'sitemapindex' && parent === 'sitemap')) {
        const v = phpTrim(textContent(el));
        if (v !== '') {
          locs.push(v);
        }
      }
    }
    return [kind, locs];
  }

  // ---------------------------------------------------------------- meta

  /**
   * @param {string} name
   * @returns {Promise<string|null>}
   */
  async getMeta(name) {
    const v = await this.db.value('SELECT value FROM {meta} WHERE name = ?', [name]);
    return v !== null && v !== undefined ? phpString(v) : null;
  }

  /**
   * @param {string} name
   * @param {string} value
   */
  async setMeta(name, value) {
    await this.db.replace('meta', { name, value });
  }
}

/**
 * preg_match('/^\s*</', $body) on bytes (ASCII whitespace).
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
function startsWithTag(bytes) {
  for (const b of bytes) {
    if (b === 0x3c) {
      return true;
    }
    if (b !== 0x20 && (b < 0x09 || b > 0x0d)) {
      return false;
    }
  }
  return false;
}

/**
 * @param {string} error
 * @returns {CrawlResponse}
 */
function noResponse(error) {
  return { status: 0, headers: {}, body: '', error, timedOut: false };
}

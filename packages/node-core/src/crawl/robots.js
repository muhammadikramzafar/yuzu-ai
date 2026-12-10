// @ts-check
/**
 * Port of Crawl\Robots (packages/php-core/src/Crawl/Robots.php): robots.txt rules for one site
 * (RFC 9309). The YuzuBot group if there is one, else the "*" group; the longest matching rule
 * wins, Allow wins a tie, "*" and "$" wildcards work.
 *
 * Matching. PHP turns each rule into a PCRE pattern (no /u, so it compares bytes) and matches the
 * rawurldecoded path. Here the same comparison runs on the UTF-8 bytes of both, with a small
 * wildcard matcher instead of a regular expression (V8 has no backtracking limit; a pattern with
 * many "*" would be exponential). It has PCRE's semantics for the pattern PHP builds: "*" is `.*`
 * (any bytes except "\n"), a final "$" also matches before a final "\n" (no D flag). PHP fails
 * closed when PCRE gives up (pcre.backtrack_limit): the matcher counts its steps and gives up
 * after `Robots.matchLimit` (default 1,000,000, PHP's default limit), with the same rule: a
 * Disallow rule that can't be checked blocks the path; an Allow rule that can't be checked is
 * ignored. The matcher is memoised, so real rules use a few hundred steps at most.
 */

import { asciiLower, phpTrim, phpArrayUnique, phpBool, phpString } from '../support/php.js';
import { rawurldecodeBinary } from '../support/parse-url.js';

/** @typedef {[boolean, string]} Rule [allow, pattern] */

/** Port of Crawl\Robots. */
export class Robots {
  /** Steps the matcher may take for one rule before it gives up (PHP: pcre.backtrack_limit). */
  static matchLimit = 1_000_000;

  /**
   * @param {Rule[]} [rules]
   * @param {string[]} [sitemaps]
   */
  constructor(rules = [], sitemaps = []) {
    /** @type {readonly Rule[]} */
    this.rules = rules;
    /** @type {readonly string[]} */
    this.sitemapList = sitemaps;
  }

  /**
   * @param {string} text robots.txt
   * @param {string} [agent]
   * @returns {Robots}
   */
  static parse(text, agent = 'yuzubot') {
    agent = asciiLower(agent);
    /** @type {Map<string, Rule[]>} agent => rules */
    const groups = new Map();
    /** @type {string[]} */
    const sitemaps = [];
    /** @type {string[]} agents of the group being read */
    let current = [];
    let inRules = false; // a rule line ends the list of User-agent lines

    for (const rawLine of text.split(/\r\n|\r|\n/)) {
      // preg_replace('/#.*$/', '', $line): no "\n" can be left in a line
      const hash = rawLine.indexOf('#');
      const line = phpTrim(hash === -1 ? rawLine : rawLine.slice(0, hash));
      if (line === '' || !line.includes(':')) {
        continue;
      }
      const colon = line.indexOf(':');
      let field = phpTrim(line.slice(0, colon));
      const value = phpTrim(line.slice(colon + 1));
      field = asciiLower(field);
      if (field === 'sitemap') {
        if (value !== '') {
          sitemaps.push(value);
        }
        continue;
      }
      if (field === 'user-agent') {
        if (inRules) {
          current = [];
          inRules = false;
        }
        const name = asciiLower(value);
        current.push(name);
        if (!groups.has(name)) {
          groups.set(name, []);
        }
        continue;
      }
      if (field === 'allow' || field === 'disallow') {
        inRules = true;
        if (value === '') {
          continue; // "Disallow:" with nothing allows everything
        }
        for (const name of current) {
          /** @type {Rule[]} */ (groups.get(name)).push([field === 'allow', value]);
        }
      }
    }

    const unique = phpArrayUnique(sitemaps);
    for (const [name, groupRules] of groups) {
      if (name !== '*' && agent.startsWith(name)) {
        return new Robots(groupRules, unique);
      }
    }
    return new Robots(groups.get('*') ?? [], unique);
  }

  /**
   * @param {string} path the URL path with its query, e.g. "/shop?page=2"
   * @returns {boolean}
   */
  allowed(path) {
    if (path === '' || path[0] !== '/') {
      path = '/' + path;
    }
    let best = -1;
    let allow = true;
    const subject = rawurldecodeBinary(path);
    for (const [isAllow, pattern] of this.rules) {
      const match = Robots.matches(pattern, subject);
      if (match === null) {
        // The matcher gave up: fail closed. A Disallow rule that can't be checked blocks the
        // path; an Allow rule is ignored.
        if (isAllow) {
          continue;
        }
        return false;
      }
      if (!match) {
        continue;
      }
      const len = new TextEncoder().encode(pattern).length; // strlen
      if (len > best || (len === best && isAllow)) {
        best = len;
        allow = isAllow;
      }
    }
    return allow;
  }

  /** @returns {string[]} */
  sitemaps() {
    return [...this.sitemapList];
  }

  /** @returns {{ r: Rule[], s: string[] }} */
  toArray() {
    return { r: this.rules.map((r) => /** @type {Rule} */ ([r[0], r[1]])), s: [...this.sitemapList] };
  }

  /**
   * @param {unknown} a
   * @returns {Robots}
   */
  static fromArray(a) {
    /** @type {Rule[]} */
    const rules = [];
    const obj = /** @type {Record<string, unknown>} */ (a !== null && typeof a === 'object' ? a : {});
    for (const r of arrayValues(own(obj, 'r') ?? [])) {
      if (r !== null && typeof r === 'object') {
        const v0 = own(/** @type {Record<string, unknown>} */ (r), '0');
        const v1 = own(/** @type {Record<string, unknown>} */ (r), '1');
        if (v0 !== undefined && v0 !== null && v1 !== undefined && v1 !== null) {
          rules.push([phpBool(v0), phpString(v1)]);
        }
      }
    }
    return new Robots(rules, arrayValues(own(obj, 's') ?? []).map((v) => phpString(v)));
  }

  /**
   * Whether `pattern` matches the rawurldecoded path (both as bytes). Null when the matcher gave
   * up (the PCRE error case of PHP).
   * @param {string} pattern
   * @param {string} subject binary string (rawurldecoded path)
   * @returns {boolean|null}
   */
  static matches(pattern, subject) {
    const anchored = pattern.endsWith('$');
    if (anchored) {
      pattern = pattern.slice(0, -1);
    }
    // Runs of "*" mean the same as one
    pattern = pattern.replace(/\*{2,}/g, '*');
    const pieces = pattern.split('*').map((p) => rawurldecodeBinary(p));
    return wildcardMatch(pieces, subject, anchored, Robots.matchLimit);
  }
}

/**
 * Regex `^P0.*P1.*…Pk` (with `$` when anchored; `.` = any byte but "\n"): does it match?
 * Null when more than `limit` steps were needed.
 * @param {string[]} pieces literal pieces
 * @param {string} s
 * @param {boolean} anchored
 * @param {number} limit
 * @returns {boolean|null}
 */
function wildcardMatch(pieces, s, anchored, limit) {
  if (!pieces.some((p) => p.includes('\n'))) {
    return greedyMatch(pieces, s, anchored, limit);
  }
  let steps = 0;
  const n = s.length;
  /** @type {Set<number>} failed (piece, position) states */
  const failed = new Set();
  const key = (/** @type {number} */ i, /** @type {number} */ pos) => i * (n + 1) + pos;

  /**
   * Piece i placed exactly at pos, then the rest.
   * @param {number} i
   * @param {number} pos
   * @returns {boolean|null}
   */
  const at = (i, pos) => {
    if (++steps > limit) {
      return null;
    }
    const piece = pieces[i];
    if (!s.startsWith(piece, pos)) {
      return false;
    }
    const end = pos + piece.length;
    if (i === pieces.length - 1) {
      // PCRE "$" without D: the end, or before a final "\n"
      return !anchored || end === n || (end === n - 1 && s[n - 1] === '\n');
    }
    return after(i + 1, end);
  };

  /**
   * Piece i placed anywhere from `from` on, with no "\n" in between (the `.*` before it).
   * @param {number} i
   * @param {number} from
   * @returns {boolean|null}
   */
  const after = (i, from) => {
    const k = key(i, from);
    if (failed.has(k)) {
      return false;
    }
    for (let pos = from; pos <= n; pos++) {
      const r = at(i, pos);
      if (r === null) {
        return null;
      }
      if (r) {
        return true;
      }
      if (pos < n && s[pos] === '\n') {
        break; // `.` does not match "\n"
      }
    }
    failed.add(k);
    return false;
  };

  return at(0, 0);
}

/**
 * wildcardMatch() when no piece holds a "\n": each middle piece at its earliest place is optimal
 * (an exchange argument), so the match is found in one pass. Steps are the characters looked at.
 * @param {string[]} pieces
 * @param {string} s
 * @param {boolean} anchored
 * @param {number} limit
 * @returns {boolean|null}
 */
function greedyMatch(pieces, s, anchored, limit) {
  const n = s.length;
  let steps = pieces[0].length;
  if (!s.startsWith(pieces[0])) {
    return steps > limit ? null : false;
  }
  let pos = pieces[0].length;
  const k = pieces.length - 1;
  // the end of the line the wildcards may cover ("." does not match "\n")
  const nl = s.indexOf('\n', pos);
  const lineEnd = nl === -1 ? n : nl;
  if (k === 0) {
    return !anchored || pos === n || (pos === n - 1 && s[n - 1] === '\n');
  }
  for (let i = 1; i < k; i++) {
    const at = s.indexOf(pieces[i], pos);
    steps += (at === -1 ? n : at) - pos + pieces[i].length;
    if (steps > limit) {
      return null;
    }
    if (at === -1 || at > lineEnd) {
      return false;
    }
    pos = at + pieces[i].length;
  }
  const last = pieces[k];
  if (!anchored) {
    const at = s.indexOf(last, pos);
    steps += (at === -1 ? n : at) - pos + last.length;
    if (steps > limit) {
      return null;
    }
    return at !== -1 && at <= lineEnd;
  }
  steps += n - pos;
  if (steps > limit) {
    return null;
  }
  // "$": the last piece ends at the end, or before a final "\n"
  for (const end of [n, n - 1]) {
    const start = end - last.length;
    if (start >= pos && start <= lineEnd && s.startsWith(last, start) && (end === n || s[n - 1] === '\n')) {
      return true;
    }
  }
  return false;
}

/**
 * Values of a decoded JSON array or object ((array) cast for iteration).
 * @param {unknown} x
 * @returns {unknown[]}
 */
function arrayValues(x) {
  if (Array.isArray(x)) {
    return x;
  }
  if (x !== null && typeof x === 'object') {
    return Object.values(x);
  }
  return x === null || x === undefined ? [] : [x];
}

/**
 * An own property of a decoded JSON value (arrays by index), or undefined.
 * @param {Record<string, unknown>|unknown[]} o
 * @param {string} k
 * @returns {unknown}
 */
function own(o, k) {
  return Object.hasOwn(o, k) ? /** @type {any} */ (o)[k] : undefined;
}

// @ts-check
/**
 * Port of Knowledge\Synonyms (packages/php-core/src/Knowledge/Synonyms.php): search synonyms from
 * the business pack ("jvc" = "jumeirah village circle" = "قرية جميرا الدائرية"), used on the query
 * side only. A query term (or a run of terms such as "dubai marina") that matches one entry becomes
 * one query group whose alternatives are all the group's entries, so expanding a query never
 * dilutes how much of the question a page covers. Pinned by spec/fixtures/search.json
 * (synonyms_expand).
 */

import { Tokens } from './tokens.js';

/** @typedef {string[][][]} Groups groups => alternatives => terms */

/** Port of Knowledge\Synonyms. */
export class Synonyms {
  /**
   * @param {unknown[]} [raw] groups of equivalent phrases, any language (a pack's `synonyms`)
   */
  constructor(raw = []) {
    /** @type {unknown[]} */
    this.raw = Array.isArray(raw) ? raw : [];
    /** @type {Groups|null} */
    this.cached = null;
  }

  /**
   * Query terms grouped: each group is a list of alternatives, each alternative a list of terms
   * that must all be present. Without synonyms every term is its own group: [[[term]], ...].
   * @param {string[]} queryTerms unique terms in question order (Tokens.of)
   * @returns {Groups}
   */
  expand(queryTerms) {
    const groups = this.groups();
    const n = queryTerms.length;
    /** @type {boolean[]} */
    const taken = new Array(n).fill(false);
    /** @type {Map<number, string[][]>} start position => group alternatives */
    const found = new Map();

    // Every (group, entry) that matches a run of query terms; longest entries win
    /** @type {[number, number, number][]} [length, start, group] */
    const candidates = [];
    groups.forEach((alternatives, g) => {
      for (const alt of alternatives) {
        const len = alt.length;
        for (let i = 0; i + len <= n; i++) {
          let same = true;
          for (let k = 0; k < len; k++) {
            if (queryTerms[i + k] !== alt[k]) {
              same = false;
              break;
            }
          }
          if (same) {
            candidates.push([len, i, g]);
          }
        }
      }
    });
    // usort by [$b[0], $a[1]] <=> [$a[0], $b[1]]: length descending, then start ascending (stable)
    candidates.sort((a, b) => (b[0] !== a[0] ? b[0] - a[0] : a[1] - b[1]));
    for (const [len, start, g] of candidates) {
      let free = true;
      for (let k = start; k < start + len; k++) {
        if (taken[k]) {
          free = false;
          break;
        }
      }
      if (!free) {
        continue;
      }
      for (let k = start; k < start + len; k++) {
        taken[k] = true;
      }
      found.set(start, groups[g]);
    }

    /** @type {Groups} */
    const out = [];
    for (let i = 0; i < n; i++) {
      const f = found.get(i);
      if (f !== undefined) {
        out.push(f);
      } else if (!taken[i]) {
        out.push([[queryTerms[i]]]);
      }
    }
    return out;
  }

  /** @returns {Groups} */
  groups() {
    if (this.cached !== null) {
      return this.cached;
    }
    /** @type {Groups} */
    const groups = [];
    for (const entries of this.raw) {
      /** @type {string[][]} */
      const alternatives = [];
      for (const entry of castArray(entries)) {
        const terms = typeof entry === 'string' ? Tokens.of(entry) : [];
        if (terms.length > 0 && !alternatives.some((a) => a.length === terms.length && a.every((t, i) => t === terms[i]))) {
          alternatives.push(terms);
        }
      }
      if (alternatives.length >= 2) {
        groups.push(alternatives);
      }
    }
    this.cached = groups;
    return groups;
  }
}

/**
 * PHP (array) cast of a decoded JSON value, for iteration.
 * @param {unknown} x
 * @returns {unknown[]}
 */
function castArray(x) {
  if (Array.isArray(x)) {
    return x;
  }
  if (x !== null && typeof x === 'object') {
    return Object.values(x);
  }
  return x === null || x === undefined ? [] : [x];
}

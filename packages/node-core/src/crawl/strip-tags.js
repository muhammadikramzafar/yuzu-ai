// @ts-check
/**
 * PHP strip_tags($s) with no allowed tags (ext/standard/string.c, php_strip_tags_ex, PHP 8),
 * and html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8'). Both run on text that came from
 * pages (JSON-LD values) or from a provider (translations). The state machine works on ASCII
 * characters only, so code units behave as PHP's bytes.
 */

import { Tokenizer } from 'htmlparser2';

/**
 * @param {string} c
 * @returns {boolean}
 */
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f';

/**
 * PHP strip_tags($s).
 * @param {string} s
 * @returns {string}
 */
export function phpStripTags(s) {
  let out = '';
  let state = 0;
  let depth = 0;
  /** @type {string} */
  let inQ = '';
  let lc = '';
  let br = 0;
  let isXml = false;
  const n = s.length;
  for (let p = 0; p < n; p++) {
    const c = s[p];
    const prev = p > 0 ? s[p - 1] : '';
    if (c === '\0') {
      continue;
    }
    if (state === 0) {
      if (c === '<') {
        if (inQ) {
          continue;
        }
        if (isSpace(s[p + 1] ?? '')) {
          out += c;
          continue;
        }
        lc = '<';
        state = 1;
      } else if (c === '>') {
        if (depth) {
          depth--;
          continue;
        }
        if (inQ) {
          continue;
        }
        out += c;
      } else {
        out += c;
      }
    } else if (state === 1) {
      if (c === '<') {
        if (inQ) {
          continue;
        }
        if (isSpace(s[p + 1] ?? '')) {
          continue;
        }
        depth++;
      } else if (c === '>') {
        if (depth) {
          depth--;
          continue;
        }
        if (inQ) {
          continue;
        }
        lc = '>';
        if (isXml && prev === '-') {
          continue;
        }
        inQ = '';
        state = 0;
        isXml = false;
      } else if (c === '"' || c === "'") {
        if (p !== 0 && (!inQ || c === inQ)) {
          inQ = inQ ? '' : c;
        }
      } else if (c === '!') {
        if (prev === '<') {
          state = 3;
          lc = c;
        }
      } else if (c === '?') {
        if (prev === '<') {
          br = 0;
          state = 2;
        }
      }
    } else if (state === 2) {
      if (c === '(') {
        if (lc !== '"' && lc !== "'") {
          lc = '(';
          br++;
        }
      } else if (c === ')') {
        if (lc !== '"' && lc !== "'") {
          lc = ')';
          br--;
        }
      } else if (c === '>') {
        if (depth) {
          depth--;
          continue;
        }
        if (inQ) {
          continue;
        }
        if (!br && lc !== '"' && prev === '?') {
          inQ = '';
          state = 0;
        }
      } else if (c === '"' || c === "'") {
        if (p >= 1 && prev !== '\\') {
          if (lc === c) {
            lc = '';
          } else if (lc !== '\\') {
            lc = c;
          }
        }
        if (p !== 0 && (!inQ || c === inQ)) {
          inQ = inQ ? '' : c;
        }
      } else if ((c === 'l' || c === 'L') && p > 4 && (s[p - 1] === 'm' || s[p - 1] === 'M') && (s[p - 2] === 'x' || s[p - 2] === 'X') && s[p - 3] === '?' && s[p - 4] === '<') {
        state = 1;
        isXml = true;
      }
    } else if (state === 3) {
      if (c === '>') {
        if (depth) {
          depth--;
          continue;
        }
        if (inQ) {
          continue;
        }
        inQ = '';
        state = 0;
      } else if (c === '"' || c === "'") {
        if (p !== 0 && prev !== '\\' && (!inQ || c === inQ)) {
          inQ = inQ ? '' : c;
        }
      } else if (c === '-') {
        if (p >= 2 && prev === '-' && s[p - 2] === '!') {
          state = 4;
        }
      } else if ((c === 'E' || c === 'e') && p > 6 && /^doctyp$/i.test(s.slice(p - 6, p))) {
        state = 1;
      }
    } else if (c === '>' && !inQ && p >= 2 && prev === '-' && s[p - 2] === '-') {
      // state 4: inside <!-- -->
      inQ = '';
      state = 0;
    }
  }
  return out;
}

/** @type {Map<string, string|null>} */
const namedCache = new Map();

/**
 * One HTML5 named entity "&name;" (with the semicolon), or null when unknown. Decoded with
 * htmlparser2's tokenizer (the WHATWG table, which PHP's ENT_HTML5 table is built from), and only
 * when the entity takes the whole "&name;" (no legacy prefix matches).
 * @param {string} name
 * @returns {string|null}
 */
function named(name) {
  const cached = namedCache.get(name);
  if (cached !== undefined) {
    return cached;
  }
  const token = '&' + name + ';';
  let result = '';
  let text = false;
  let lastEnd = -1;
  const tok = new Tokenizer({ xmlMode: false, decodeEntities: true }, /** @type {any} */ ({
    ontext() { text = true; },
    /** @param {number} cp @param {number} end */
    ontextentity(cp, end) {
      result += String.fromCodePoint(cp);
      lastEnd = end;
    },
    onattribdata() {}, onattribentity() {}, onattribend() {}, onattribname() {}, oncdata() {}, onclosetag() {},
    oncomment() {}, ondeclaration() {}, onend() {}, onopentagend() {}, onopentagname() {}, onprocessinginstruction() {},
    onselfclosingtag() {},
  }));
  tok.write(token);
  tok.end();
  // Decoded only when the whole "&name;" was one entity (some stand for two code points)
  const value = !text && lastEnd === token.length && result !== '' ? result : null;
  if (namedCache.size < 4096) {
    namedCache.set(name, value);
  }
  return value;
}

/**
 * PHP's unicode_cp_is_allowed() for ENT_HTML5 (and 0x0D refused for HTML5).
 * @param {number} cp
 * @returns {boolean}
 */
function allowedHtml5(cp) {
  return (cp >= 0x20 && cp <= 0x7e)
    || (cp >= 0x09 && cp <= 0x0c && cp !== 0x0b)
    || (cp >= 0xa0 && cp <= 0xd7ff)
    || (cp >= 0xe000 && cp <= 0x10ffff && (cp & 0xffff) < 0xfffe && (cp < 0xfdd0 || cp > 0xfdef));
}

/**
 * PHP html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8'): named HTML5 entities and numeric
 * references, each with its semicolon; anything else stays as written.
 * @param {string} s
 * @returns {string}
 */
export function phpHtmlEntityDecode(s) {
  if (!s.includes('&')) {
    return s;
  }
  return s.replace(/&(?:#([xX][0-9A-Fa-f]+|[0-9]+);|([A-Za-z0-9]+);)/g, (whole, num, name) => {
    if (num !== undefined) {
      const hex = num[0] === 'x' || num[0] === 'X';
      const digits = (hex ? num.slice(1) : num).replace(/^0+/, '');
      if (digits.length > 8) {
        return whole;
      }
      const cp = digits === '' ? 0 : parseInt(digits, hex ? 16 : 10);
      if (cp > 0x10ffff || !allowedHtml5(cp)) {
        return whole;
      }
      return String.fromCodePoint(cp);
    }
    const v = named(name);
    return v === null ? whole : v;
  });
}

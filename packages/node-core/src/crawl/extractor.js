// @ts-check
/**
 * Port of Crawl\Extractor (packages/php-core/src/Crawl/Extractor.php): turns an HTML page into
 * what the index needs: title, description, language, canonical URL, robots flags, text chunks
 * split by heading, and the page's links. Structured data (JSON-LD) for listings, products and
 * businesses becomes a compact "Details" chunk. Each XPath query of the PHP code is the equivalent
 * traversal here (document order, first match where PHP takes item(0)) over the libxml2-shaped
 * tree of crawl/html.js. Pinned by spec/fixtures/extract.json.
 */

import { Url } from './url.js';
import { toUtf8 } from './charset.js';
import { parseHtml, documentElement, elements, find, textContent, attr, hasAttr, remove } from './html.js';
import { phpStripTags, phpHtmlEntityDecode } from './strip-tags.js';
import {
  PCRE, mbStrlen, mbSubstr, mbStrrpos, phpTrim, phpString, phpFloat, phpIsNumeric, phpNumberFormat, phpIsList, phpBool,
  asciiLower, asciiUpper, phpExplode,
} from '../support/php.js';
import { phpJsonDecode } from '../support/json.js';

/** @typedef {import('./html.js').HNode} HNode */
/**
 * @typedef {object} ExtractedPage
 * @property {string} title
 * @property {string|null} description
 * @property {string|null} lang
 * @property {string|null} canonical
 * @property {boolean} noindex
 * @property {boolean} nofollow
 * @property {{ heading: string, text: string }[]} chunks
 * @property {string[]} links
 */

export const MIN_CHUNK = 500;
export const MAX_CHUNK = 900;
const TINY = 25;
const MAX_DETAILS = 5;

/** Removed before reading text. */
const NOISE_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'form', 'button', 'nav', 'header', 'footer', 'aside', 'select', 'dialog', 'object', 'embed', 'canvas']);
/** Visitor-written content (comments, reviews): never indexed. Ids exactly, classes as whole class names. */
const UGC_IDS = ['comments', 'respond', 'reviews'];
const UGC_CLASSES = ['comment', 'comments-area', 'comment-list', 'woocommerce-Reviews', 'wp-block-comments'];
/** Elements read as whole blocks of text. */
const BLOCKS = new Set(['p', 'dd', 'dt', 'blockquote', 'pre', 'figcaption', 'address', 'h4', 'h5', 'h6', 'caption', 'summary', 'legend']);
/** Elements whose text runs on inside the surrounding block. */
const INLINE = new Set(['a', 'span', 'strong', 'em', 'b', 'i', 'u', 's', 'small', 'mark', 'code', 'abbr', 'time', 'label', 'sup', 'sub', 'q', 'cite', 'bdi', 'bdo', 'kbd', 'var', 'data', 'font', 'del', 'ins', 'big', 'tt', 'wbr']);
const BLOCK_CHILD = new Set(['h1', 'h2', 'h3', 'p', 'li', 'div', 'table', 'section']);
const JSONLD_TYPES = new Set(['product', 'offer', 'aggregateoffer', 'realestatelisting', 'residence', 'apartment', 'house', 'singlefamilyresidence', 'apartmentcomplex', 'accommodation', 'place', 'localbusiness', 'organization', 'realestateagent', 'store', 'hotel', 'restaurant']);

const S = PCRE.U_SPACE_CHARS;
const CLEAN = new RegExp(`[${S}\\u200B\\uFEFF]+`, 'gu');
const SITE_NAME = new RegExp(`^([^\\n]{3,}?)[${S}]+(?:\\||-|–|—|·|»)[${S}]+([^|\\-–—·»\\n]{2,60})$`, 'u');
const SENTENCES = new RegExp(`(?<=[.!?؟。])[${S}]+`, 'u');
// '(<meta[^>]+charset\s*=\s*["\']?)[\w\-]+' with /i (no /u: ASCII)
const META_CHARSET = /(<meta[^>]+charset[ \t\n\x0B\f\r]*=[ \t\n\x0B\f\r]*["']?)[A-Za-z0-9_\-]+/gi;
const ASCII_SPACES = /[ \t\n\x0B\f\r]+/;

/** Port of Crawl\Extractor. */
export class Extractor {
  /**
   * @param {string|Uint8Array} html page bytes (any charset) or text
   * @param {string} url
   * @returns {ExtractedPage}
   */
  static extract(html, url) {
    const doc = load(html);
    const all = elements(doc);
    const first = (/** @type {string} */ tag) => all.find((e) => e.name === tag) ?? null;

    let base = url;
    const baseEl = all.find((e) => e.name === 'base' && hasAttr(e, 'href'));
    if (baseEl !== undefined) {
      const r = Url.resolve(url, attr(baseEl, 'href'));
      if (r !== null) {
        base = r;
      }
    }

    const robots = asciiLower(all.filter((e) => e.name === 'meta' && hasAttr(e, 'name') && ['robots', 'yuzubot'].includes(translateLower(attr(e, 'name'), 'ROBTSYUZ')))
      .map((e) => attr(e, 'content')).join(','));
    const root = documentElement(doc);
    /** @type {string|null} */
    let lang = root !== null && root.name === 'html' && hasAttr(root, 'lang') ? attr(root, 'lang') : null;
    if (lang === null) {
      const h = all.find((e) => e.name === 'html' && hasAttr(e, 'lang'));
      lang = h !== undefined ? attr(h, 'lang') : null;
    }
    const lm = lang !== null ? /^[a-z]{2}/i.exec(phpTrim(lang)) : null;
    lang = lm !== null ? asciiLower(lm[0]) : null;

    /** @type {string|null} */
    let canonical = null;
    for (const link of all) {
      if (link.name !== 'link' || !hasAttr(link, 'href')) {
        continue;
      }
      const rels = asciiLower(phpTrim(attr(link, 'rel'))).split(ASCII_SPACES);
      if (rels.includes('canonical')) {
        canonical = Url.resolve(base, attr(link, 'href'));
        break;
      }
    }

    const titleEl = first('title');
    let title = clean(titleEl !== null ? textContent(titleEl) : '');
    title = title !== '' ? stripSiteName(title) : '';
    if (title === '') {
      title = clean(metaContent(all, 'og:title') ?? '');
    }
    if (title === '') {
      const h1 = first('h1');
      title = clean(h1 !== null ? textContent(h1) : '');
    }
    const description = clean(metaContent(all, 'description') ?? metaContent(all, 'og:description') ?? '');

    // Links come from the whole page (menus included) before noise is removed
    /** @type {Set<string>} */
    const links = new Set();
    for (const a of all) {
      if (a.name !== 'a' || !hasAttr(a, 'href')) {
        continue;
      }
      if (asciiLower(attr(a, 'rel')).includes('nofollow')) {
        continue;
      }
      const abs = Url.resolve(base, attr(a, 'href'));
      if (abs !== null) {
        links.add(phpExplode('#', abs, 2)[0]);
      }
    }

    // Structured data before scripts are removed
    /** @type {Set<string>} */
    const details = new Set();
    for (const script of all) {
      if (script.name !== 'script' || !hasAttr(script, 'type')) {
        continue;
      }
      if (asciiLower(phpTrim(phpExplode(';', attr(script, 'type'))[0])) === 'application/ld+json') {
        for (const d of Extractor.jsonLdDetails(textContent(script))) {
          details.add(d);
        }
      }
    }

    removeNoise(doc);
    const contentRoot = findContentRoot(doc);

    let chunks = contentRoot !== null ? chunk(contentRoot) : [];
    for (const d of [...details].slice(0, MAX_DETAILS)) {
      chunks.push({ heading: 'Details', text: d });
    }
    if (chunks.length > 1) {
      chunks = chunks.filter((c) => mbStrlen(c.heading + ' ' + c.text) >= TINY);
    }

    return {
      title,
      description: description !== '' ? description : null,
      lang,
      canonical,
      noindex: /\b(noindex|none)\b/.test(robots),
      nofollow: /\b(nofollow|none)\b/.test(robots),
      chunks,
      links: [...links],
    };
  }

  /**
   * One compact "Key: value; ..." line per useful JSON-LD item.
   * @param {string} json
   * @returns {string[]}
   */
  static jsonLdDetails(json) {
    json = phpTrim(json);
    // preg_replace('/^\s*<!--|-->\s*$/', '', $json): no /u, so ASCII spaces; $ also before a final "\n"
    json = json.replace(/^[ \t\n\x0B\f\r]*<!--|-->[ \t\n\x0B\f\r]*$/g, '');
    let data = jsonDecode64(json);
    if (!isArray(data)) {
      // Common breakage: raw newlines/tabs inside strings, trailing commas
      const fixed = json.replace(/[\r\n\t]/g, ' ').replace(/,[ \t\n\x0B\f\r]*([}\]])/g, '$1');
      data = jsonDecode64(fixed);
    }
    if (!isArray(data)) {
      return [];
    }
    /** @type {Record<string, unknown>[]} */
    const nodes = [];
    collect(data, nodes, true, 0);
    /** @type {Set<string>} */
    const out = new Set();
    for (const n of nodes) {
      const line = describe(n);
      if (line !== '') {
        out.add(line);
      }
    }
    return [...out];
  }
}

// ---------------------------------------------------------------- loading

/**
 * Extractor::load(): bytes to text (toUtf8), the declared charset neutralised as PHP does, then
 * the libxml2-shaped tree.
 * @param {string|Uint8Array} html
 * @returns {HNode}
 */
function load(html) {
  let text = typeof html === 'string' ? (html.startsWith('﻿') ? html.slice(1) : html) : toUtf8(html);
  text = text.replace(META_CHARSET, '$1utf-8');
  return parseHtml(text !== '' ? text : '<html></html>');
}

// ---------------------------------------------------------------- head

/**
 * XPath translate(s, "ABC", "abc") for the upper-case letters given.
 * @param {string} s
 * @param {string} upper
 * @returns {string}
 */
function translateLower(s, upper) {
  let out = '';
  for (const c of s) {
    out += upper.includes(c) ? c.toLowerCase() : c;
  }
  return out;
}

/**
 * @param {HNode[]} all
 * @param {string} name
 * @returns {string|null}
 */
function metaContent(all, name) {
  for (const m of all) {
    if (m.name !== 'meta' || !hasAttr(m, 'content')) {
      continue;
    }
    const n = attr(m, 'name');
    const key = asciiLower(phpTrim(phpBool(n) ? n : attr(m, 'property')));
    if (key === name && phpTrim(attr(m, 'content')) !== '') {
      return attr(m, 'content');
    }
  }
  return null;
}

/**
 * "Villa 12 | Acme Homes" -> "Villa 12" (only the last part, and only when short).
 * @param {string} title
 * @returns {string}
 */
function stripSiteName(title) {
  const m = SITE_NAME.exec(title);
  return m !== null ? phpTrim(m[1]) : title;
}

// ---------------------------------------------------------------- body

/**
 * @param {HNode} el
 * @param {string} name
 * @param {string} needle
 * @returns {boolean}
 */
function attrContains(el, name, needle) {
  return attr(el, name).includes(needle);
}

/** @param {HNode} doc */
function removeNoise(doc) {
  const lowered = (/** @type {HNode} */ e, /** @type {string} */ name) => translateLower(attr(e, name), 'COKIENSTGDPR');
  /** @type {((e: HNode) => boolean)[]} */
  const queries = [
    (e) => NOISE_TAGS.has(e.name),
    (e) => ['navigation', 'banner', 'contentinfo', 'dialog', 'alertdialog'].includes(attr(e, 'role')) && hasAttr(e, 'role'),
    (e) => (hasAttr(e, 'aria-hidden') && attr(e, 'aria-hidden') === 'true') || hasAttr(e, 'hidden'),
    // Cookie / consent banners: matched by id or class, and only when short
    (e) => ['cookie', 'consent', 'gdpr'].some((w) => lowered(e, 'id').includes(w) || lowered(e, 'class').includes(w))
      || attrContains(e, 'id', 'onetrust') || attrContains(e, 'class', 'onetrust'),
    (e) => (hasAttr(e, 'itemprop') && attr(e, 'itemprop') === 'review')
      || UGC_IDS.some((id) => hasAttr(e, 'id') && attr(e, 'id') === id)
      || UGC_CLASSES.some((c) => (' ' + normalizeSpace(attr(e, 'class')) + ' ').includes(' ' + c + ' ')),
  ];
  queries.forEach((test, i) => {
    // The node list is taken first (document order), then each node removed
    const list = elements(doc).filter(test);
    for (const n of list) {
      if (n.parent === null) {
        continue;
      }
      if (i === 4 && (n.name === 'html' || n.name === 'body')) {
        continue;
      }
      if (i === 3 && (['html', 'body', 'main', 'article'].includes(n.name) || mbStrlen(textContent(n)) > 1500)) {
        continue;
      }
      remove(n);
    }
  });
}

/**
 * XPath normalize-space().
 * @param {string} s
 * @returns {string}
 */
function normalizeSpace(s) {
  return s.split(/[ \t\r\n]+/).filter((p) => p !== '').join(' ');
}

/**
 * @param {HNode} doc
 * @returns {HNode|null}
 */
function findContentRoot(doc) {
  const all = elements(doc);
  const main = all.find((e) => e.name === 'main') ?? all.find((e) => hasAttr(e, 'role') && attr(e, 'role') === 'main');
  if (main !== undefined) {
    return main;
  }
  /** @type {HNode|null} */
  let best = null;
  let bestLen = -1;
  for (const a of all) {
    if (a.name !== 'article') {
      continue;
    }
    const len = mbStrlen(phpTrim(textContent(a)));
    if (len > bestLen) {
      best = a;
      bestLen = len;
    }
  }
  if (best !== null && bestLen > 0) {
    return best;
  }
  return all.find((e) => e.name === 'body') ?? documentElement(doc);
}

/**
 * @typedef {object} ChunkState
 * @property {[string, string[]][]} sections
 * @property {string} heading
 * @property {string[]} blocks
 * @property {string} inline
 */

/**
 * @param {HNode} root
 * @returns {{ heading: string, text: string }[]}
 */
function chunk(root) {
  /** @type {ChunkState} */
  const state = { sections: [], heading: '', blocks: [], inline: '' };
  walk(root, state);
  flushInline(state);
  flushSection(state);

  /** @type {{ heading: string, text: string }[]} */
  const chunks = [];
  for (const [heading, blocks] of state.sections) {
    for (const text of pack(blocks)) {
      chunks.push({ heading, text });
    }
  }
  if (chunks.length === 0) {
    // Only headings on the page: keep them, rather than nothing
    const headings = state.sections.map((s) => s[0]).filter((h) => phpBool(h));
    if (headings.length > 0) {
      chunks.push({ heading: '', text: headings.join('\n') });
    }
  }
  return chunks;
}

/**
 * @param {HNode} n
 * @param {ChunkState} state
 */
function walk(n, state) {
  for (const child of n.children) {
    if (child.type === 'text' || child.type === 'cdata') {
      state.inline += child.data;
      continue;
    }
    if (child.type !== 'element') {
      continue;
    }
    const tag = child.name;
    if (tag === 'br') {
      state.inline += ' ';
    } else if (INLINE.has(tag)) {
      // Inline elements may still hold block children (e.g. a card link around a heading)
      if (hasBlockChild(child)) {
        walk(child, state);
      } else {
        state.inline += spaced(child);
      }
    } else if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      flushInline(state);
      flushSection(state);
      state.heading = mbSubstr(clean(spaced(child)), 0, 250);
    } else if (BLOCKS.has(tag)) {
      flushInline(state);
      addBlock(state, spaced(child));
    } else if (tag === 'li') {
      flushInline(state);
      addBlock(state, ownText(child), '- ');
      for (const sub of child.children) {
        if (sub.type !== 'element') {
          continue;
        }
        if (['ul', 'ol', 'dl', 'table'].includes(sub.name) || ((sub.name === 'div' || sub.name === 'p') && hasBlockChild(sub))) {
          walk(sub, state);
          flushInline(state);
        }
      }
    } else if (tag === 'tr') {
      flushInline(state);
      /** @type {string[]} */
      const cells = [];
      for (const cell of child.children) {
        if (cell.type === 'element' && (cell.name === 'td' || cell.name === 'th')) {
          const t = clean(textContent(cell));
          if (t !== '') {
            cells.push(t);
          }
        }
      }
      addBlock(state, cells.join(' | '));
    } else if (tag === 'img') {
      continue;
    } else {
      // Containers (div, section, ul, table, ...): their text is its own block
      flushInline(state);
      walk(child, state);
      flushInline(state);
    }
  }
}

/**
 * Text of an element with a space at <br> and between adjacent child elements. Comments and
 * processing instructions add their own text here, as DOMNode::textContent does in PHP.
 * @param {HNode} n
 * @returns {string}
 */
function spaced(n) {
  let out = '';
  let prevElement = false;
  for (const c of n.children) {
    if (c.type === 'element') {
      if (c.name === 'br') {
        out += ' ';
        prevElement = false;
        continue;
      }
      const t = spaced(c);
      if (prevElement && t !== '') {
        out += ' ';
      }
      out += t;
      prevElement = true;
    } else {
      out += textContent(c);
      prevElement = false;
    }
  }
  return out;
}

/**
 * @param {HNode} el
 * @returns {boolean}
 */
function hasBlockChild(el) {
  return elements(el).some((d) => BLOCK_CHILD.has(d.name));
}

/**
 * Text of a list item without its nested lists.
 * @param {HNode} li
 * @returns {string}
 */
function ownText(li) {
  let text = '';
  for (const c of li.children) {
    if (c.type === 'element' && ['ul', 'ol', 'dl', 'table', 'div', 'p'].includes(c.name)) {
      if (c.name === 'p' || c.name === 'div') {
        // p/div inside li are usually the item's own text
        if (!hasBlockChild(c)) {
          text += ' ' + textContent(c);
        }
      }
      continue;
    }
    text += textContent(c);
  }
  return text;
}

/**
 * @param {ChunkState} state
 * @param {string} text
 * @param {string} [prefix]
 */
function addBlock(state, text, prefix = '') {
  text = clean(text);
  if (text !== '') {
    state.blocks.push(prefix + text);
  }
}

/** @param {ChunkState} state */
function flushInline(state) {
  if (phpTrim(state.inline) !== '') {
    addBlock(state, state.inline);
  }
  state.inline = '';
}

/** @param {ChunkState} state */
function flushSection(state) {
  if (state.blocks.length > 0 || state.heading !== '') {
    state.sections.push([state.heading, state.blocks]);
  }
  state.blocks = [];
}

/**
 * Packs blocks into chunks of about MIN_CHUNK..MAX_CHUNK characters, breaking only between
 * blocks or sentences; a small last piece is merged into the one before.
 * @param {string[]} blocks
 * @returns {string[]}
 */
function pack(blocks) {
  /** @type {string[]} */
  const pieces = [];
  for (const b of blocks) {
    for (const p of mbStrlen(b) > MAX_CHUNK ? splitLong(b) : [b]) {
      pieces.push(p);
    }
  }
  /** @type {string[]} */
  const chunks = [];
  let cur = '';
  for (const p of pieces) {
    if (cur === '') {
      cur = p;
    } else if (mbStrlen(cur) >= MIN_CHUNK || mbStrlen(cur) + 1 + mbStrlen(p) > MAX_CHUNK) {
      chunks.push(cur);
      cur = p;
    } else {
      cur += '\n' + p;
    }
  }
  if (cur !== '') {
    const last = chunks.length - 1;
    if (last >= 0 && mbStrlen(cur) < 200 && mbStrlen(chunks[last]) + 1 + mbStrlen(cur) <= MAX_CHUNK + 200) {
      chunks[last] += '\n' + cur;
    } else {
      chunks.push(cur);
    }
  }
  return chunks;
}

/**
 * Pieces of at most MAX_CHUNK characters, cut at sentence ends where possible.
 * @param {string} text
 * @returns {string[]}
 */
function splitLong(text) {
  let sentences = text.split(SENTENCES).filter((s) => s !== '');
  if (sentences.length === 0) {
    sentences = [text];
  }
  /** @type {string[]} */
  const out = [];
  let cur = '';
  for (let s of sentences) {
    while (mbStrlen(s) > MAX_CHUNK) {
      // One huge "sentence": cut at the last space before the limit
      const head = mbSubstr(s, 0, MAX_CHUNK);
      const space = mbStrrpos(head, ' ');
      const cut = space !== null && space > MIN_CHUNK / 2 ? space : MAX_CHUNK;
      if (cur !== '') {
        out.push(cur);
        cur = '';
      }
      out.push(phpTrim(mbSubstr(s, 0, cut)));
      s = phpTrim(mbSubstr(s, cut));
    }
    if (cur !== '' && mbStrlen(cur) + 1 + mbStrlen(s) > MAX_CHUNK) {
      out.push(cur);
      cur = s;
    } else {
      cur = cur === '' ? s : cur + ' ' + s;
    }
  }
  if (cur !== '') {
    out.push(cur);
  }
  return out;
}

/**
 * @param {string} s
 * @returns {string}
 */
function clean(s) {
  return phpTrim(s.replaceAll(' ', ' ').replace(CLEAN, ' '));
}

// ---------------------------------------------------------------- JSON-LD

/** PHP json_decode($json, true, 64): 63 nested levels decode, 64 fail. */
const JSON_DEPTH = 64;

/**
 * @param {string} s
 * @returns {unknown}
 */
function jsonDecode64(s) {
  let depth = 0;
  let max = 0;
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (c === '\\') {
        i++;
      } else if (c === '"') {
        inString = false;
      }
    } else if (c === '"') {
      inString = true;
    } else if (c === '[' || c === '{') {
      depth++;
      max = Math.max(max, depth);
    } else if (c === ']' || c === '}') {
      depth--;
    }
  }
  if (max >= JSON_DEPTH) {
    return null;
  }
  return phpJsonDecode(s);
}

/**
 * is_array() of a decoded JSON value.
 * @param {unknown} x
 * @returns {x is Record<string, unknown>|unknown[]}
 */
function isArray(x) {
  return x !== null && typeof x === 'object';
}

/**
 * $a[$k] ?? null on a decoded JSON value (own properties only).
 * @param {unknown} a
 * @param {string|number} k
 * @returns {unknown}
 */
function get(a, k) {
  if (!isArray(a)) {
    return null;
  }
  const key = String(k);
  if (!Object.hasOwn(a, key)) {
    return null;
  }
  const v = /** @type {any} */ (a)[key];
  return v === undefined ? null : v;
}

/**
 * isset($a[$k]).
 * @param {unknown} a
 * @param {string} k
 * @returns {boolean}
 */
function isset(a, k) {
  return get(a, k) !== null;
}

/**
 * Values of a decoded array or object ((array) cast / foreach).
 * @param {unknown} x
 * @returns {unknown[]}
 */
function values(x) {
  if (Array.isArray(x)) {
    return x;
  }
  if (isArray(x)) {
    return Object.values(x);
  }
  return x === null ? [] : [x];
}

/**
 * @param {unknown} data
 * @param {Record<string, unknown>[]} nodes
 * @param {boolean} topLevel
 * @param {number} depth
 */
function collect(data, nodes, topLevel, depth) {
  if (!isArray(data) || depth > 6 || nodes.length >= 20) {
    return;
  }
  if (phpIsList(data)) {
    for (const d of values(data)) {
      collect(d, nodes, topLevel, depth + 1);
    }
    return;
  }
  const obj = /** @type {Record<string, unknown>} */ (data);
  if (isset(obj, '@graph')) {
    collect(obj['@graph'], nodes, true, depth + 1);
  }
  const t = types(obj);
  const wanted = t.some((x) => JSONLD_TYPES.has(x));
  const isOffer = t.some((x) => x === 'offer' || x === 'aggregateoffer');
  const business = isset(obj, 'openingHours') || isset(obj, 'openingHoursSpecification') || (isset(obj, 'address') && isset(obj, 'telephone'));
  if ((wanted && (!isOffer || topLevel)) || (t.length > 0 && business)) {
    nodes.push(obj);
    // Offers and addresses are described with their parent; things it is "about" are not
    for (const k of ['about', 'mainEntity', 'itemOffered', 'containsPlace', 'department', 'subOrganization']) {
      if (isset(obj, k)) {
        collect(obj[k], nodes, false, depth + 1);
      }
    }
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (isArray(v) && k !== '@context') {
      collect(v, nodes, false, depth + 1);
    }
  }
}

/**
 * Lower-case schema.org type names.
 * @param {Record<string, unknown>} n
 * @returns {string[]}
 */
function types(n) {
  const t = get(n, '@type') ?? [];
  /** @type {string[]} */
  const out = [];
  for (const one of values(t)) {
    if (typeof one === 'string') {
      out.push(asciiLower(one.replace(/^[^\n]*[/:]/, '')));
    }
  }
  return out;
}

/**
 * preg_replace('/(?<=[a-z])(?=[A-Z])/', ' ', preg_replace('#^.*[/:]#', '', $s))
 * @param {string} s
 * @returns {string}
 */
function words(s) {
  return s.replace(/^[^\n]*[/:]/, '').replace(/(?<=[a-z])(?=[A-Z])/g, ' ');
}

/**
 * @param {Record<string, unknown>} n
 * @returns {string}
 */
function describe(n) {
  const t = types(n);
  const isOrg = t.some((x) => x === 'organization' || x === 'place');
  /** @type {string[]} */
  const parts = [];
  /**
   * @param {string} label
   * @param {string|null} value
   */
  const add = (label, value) => {
    const v = value !== null ? clean(phpHtmlEntityDecode(phpStripTags(value))) : '';
    if (v !== '') {
      parts.push(label + ': ' + mbSubstr(v, 0, 300));
    }
  };

  add('Name', str(get(n, 'name') ?? get(n, 'headline')));
  const type = get(n, '@type');
  const typeName = isArray(type) ? get(type, 0) : type;
  if (typeof typeName === 'string' && !['thing', 'webpage'].includes(asciiLower(typeName))) {
    add('Type', words(typeName));
  }
  add('Price', price(n));
  add('Availability', availability(n));
  add('Brand', str(get(n, 'brand')));
  add('SKU', str(get(n, 'sku')));
  add('Bedrooms', str(get(n, 'numberOfBedrooms') ?? get(n, 'numberOfRooms')));
  add('Bathrooms', str(get(n, 'numberOfBathroomsTotal') ?? get(n, 'numberOfFullBathrooms')));
  add('Size', quantity(get(n, 'floorSize')));
  add('Address', address(get(n, 'address') ?? get(get(n, 'itemOffered'), 'address')));
  add('Telephone', str(get(n, 'telephone')));
  add('Email', str(get(n, 'email')));
  add('Opening hours', hours(n));
  if (!isOrg || parts.length > 1) {
    const d = get(n, 'description');
    add('Description', typeof d === 'string' ? mbSubstr(d, 0, 300) : null);
  }

  // A bare name (e.g. the publisher of an article) is not worth a chunk
  const useful = parts.filter((p) => !p.startsWith('Name: ') && !p.startsWith('Type: ') && !p.startsWith('Description: '));
  if (useful.length === 0) {
    return '';
  }
  return mbSubstr(parts.join('; '), 0, MAX_CHUNK);
}

/**
 * @param {unknown} v
 * @returns {string|null}
 */
function str(v) {
  if (typeof v === 'string' || typeof v === 'number') {
    return phpString(v);
  }
  if (isArray(v)) {
    if (phpIsList(v)) {
      /** @type {string[]} */
      const vals = [];
      for (const x of values(v)) {
        const s = str(x);
        if (s !== null && s !== '' && !vals.includes(s)) {
          vals.push(s);
        }
      }
      return vals.length > 0 ? vals.join(', ') : null;
    }
    return str(get(v, 'name') ?? get(v, 'value') ?? get(v, '@value'));
  }
  return null;
}

/**
 * @param {unknown} amount
 * @param {unknown} currency
 * @returns {string|null}
 */
function money(amount, currency) {
  let a = str(amount);
  if (a === null || a === '') {
    return null;
  }
  const num = a.replaceAll(',', '').replaceAll(' ', '');
  if (phpIsNumeric(num)) {
    const f = phpFloat(num);
    const decimals = num.includes('.') && f !== Math.floor(f) ? 2 : 0;
    a = phpNumberFormat(f, decimals);
  }
  const c = str(currency);
  return phpTrim(a + ' ' + (c ?? ''));
}

/**
 * @param {unknown} n
 * @returns {string|null}
 */
function price(n) {
  if (isset(n, 'price')) {
    return money(get(n, 'price'), get(n, 'priceCurrency'));
  }
  if (isset(n, 'lowPrice')) {
    const low = money(get(n, 'lowPrice'), get(n, 'priceCurrency'));
    const high = isset(n, 'highPrice') ? money(get(n, 'highPrice'), get(n, 'priceCurrency')) : null;
    return high !== null && high !== low ? phpString(low) + ' to ' + high : low;
  }
  const spec = get(n, 'priceSpecification');
  if (isArray(spec)) {
    const ps = phpIsList(spec) ? (get(spec, 0) ?? []) : spec;
    if (isArray(ps) && isset(ps, 'price')) {
      return money(get(ps, 'price'), get(ps, 'priceCurrency'));
    }
  }
  const offers = get(n, 'offers');
  if (isArray(offers)) {
    const list = phpIsList(offers) ? values(offers) : [offers];
    /** @type {Set<string>} */
    const prices = new Set();
    for (const o of list.slice(0, 5)) {
      if (isArray(o)) {
        const p = price(o);
        if (p !== null) {
          prices.add(p);
        }
      }
    }
    return prices.size > 0 ? [...prices].join(', ') : null;
  }
  return null;
}

/**
 * @param {Record<string, unknown>} n
 * @returns {string|null}
 */
function availability(n) {
  let a = get(n, 'availability');
  const offers = get(n, 'offers');
  if (a === null && isArray(offers)) {
    const o = phpIsList(offers) ? (get(offers, 0) ?? []) : offers;
    a = isArray(o) ? get(o, 'availability') : null;
  }
  const s = str(a);
  return s !== null ? words(s) : null;
}

/**
 * @param {unknown} q
 * @returns {string|null}
 */
function quantity(q) {
  if (!isArray(q)) {
    return str(q);
  }
  const v = str(get(q, 'value'));
  if (v === null) {
    return null;
  }
  let unit = str(get(q, 'unitText'));
  if (unit === null) {
    const code = asciiUpper(phpString(str(get(q, 'unitCode') ?? '')));
    unit = code === 'FTK' ? 'sq ft' : code === 'MTK' ? 'sq m' : str(get(q, 'unitCode'));
  }
  return phpTrim(v + ' ' + (unit ?? ''));
}

/**
 * @param {unknown} a
 * @returns {string|null}
 */
function address(a) {
  if (!isArray(a)) {
    return str(a);
  }
  if (phpIsList(a)) {
    return address(get(a, 0));
  }
  /** @type {string[]} */
  const parts = [];
  for (const k of ['streetAddress', 'addressLocality', 'addressRegion', 'postalCode', 'addressCountry']) {
    const v = str(get(a, k));
    if (v !== null && v !== '' && !parts.includes(v)) {
      parts.push(v);
    }
  }
  return parts.length > 0 ? parts.join(', ') : str(get(a, 'name'));
}

/**
 * @param {Record<string, unknown>} n
 * @returns {string|null}
 */
function hours(n) {
  const h = str(get(n, 'openingHours'));
  if (h !== null && h !== '') {
    return h;
  }
  const spec = get(n, 'openingHoursSpecification');
  if (!isArray(spec)) {
    return null;
  }
  /** @type {string[]} */
  const out = [];
  for (const s of phpIsList(spec) ? values(spec) : [spec]) {
    if (!isArray(s)) {
      continue;
    }
    const days = values(get(s, 'dayOfWeek') ?? []).map((d) => phpString(d).replace(/^[^\n]*[/:]/, ''));
    const time = phpTrim((str(get(s, 'opens')) ?? '') + '-' + (str(get(s, 'closes')) ?? ''), '-');
    const line = phpTrim(days.join(', ') + ' ' + time);
    if (line !== '') {
      out.push(line);
    }
  }
  return out.length > 0 ? out.slice(0, 7).join('; ') : null;
}


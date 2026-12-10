// @ts-check
/**
 * Port of Knowledge\Tokens (packages/php-core/src/Knowledge/Tokens.php): turns text into search
 * terms, the same way for pages and questions: lower case, Arabic spelling variants unified, stop
 * words removed, and a light stemmer for English and Arabic so "villas" finds "villa" and "الفلل"
 * finds "فلل". Pinned by spec/fixtures/search.json (normalise_arabic, terms, stem).
 *
 * Porting notes (spec/v0.3.md 9.1):
 * - terms are counted in a Map: insertion order is first occurrence, integer-like terms
 *   ("2026") included (a plain object would move them to the front);
 * - `\p{Arabic}` is PCRE2 10.40+'s Script_Extensions (PCRE.U_ARABIC, spec/v0.3-notes/F.md);
 * - `strtr()` with single-code-point keys is a per-code-point map.
 */

import { PCRE, mbStrlen, mbSubstr } from '../support/php.js';

const STOP = new Set([
  // English
  'the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'from', 'is', 'are', 'was',
  'were', 'be', 'been', 'do', 'does', 'did', 'you', 'your', 'yours', 'i', 'me', 'my', 'we', 'our', 'us', 'they',
  'their', 'what', 'which', 'who', 'whom', 'how', 'when', 'where', 'why', 'can', 'could', 'will', 'would',
  'should', 'with', 'about', 'have', 'has', 'had', 'it', 'its', 'this', 'that', 'these', 'those', 'there',
  'here', 'as', 'if', 'so', 'not', 'no', 'any', 'some', 'all', 'please', 'tell', 'know', 'want', 'need',
  'get', 'got', 'hi', 'hello', 'thanks', 'thank', 'also', 'just', 'than', 'then', 'into', 'more', 'most',
  // Arabic (already normalised: ا for أ/إ/آ, ه for ة, ي for ى)
  'في', 'من', 'علي', 'الي', 'عن', 'ما', 'ماذا', 'هل', 'هي', 'هو', 'و', 'او', 'كيف', 'مع', 'لكم', 'عندكم',
  'انا', 'نحن', 'انت', 'انتم', 'هذا', 'هذه', 'ذلك', 'تلك', 'التي', 'الذي', 'الذين', 'كان', 'كانت', 'يكون',
  'لا', 'لم', 'لن', 'ان', 'قد', 'كل', 'بعض', 'اي', 'اين', 'متي', 'لماذا', 'كم', 'ثم', 'او', 'بين', 'عند',
  'لدي', 'لديكم', 'لديك', 'ممكن', 'اريد', 'ابي', 'ابغي', 'شو', 'وش', 'ايش', 'لو', 'يا', 'مرحبا', 'شكرا',
]);

/** strtr() table of normaliseArabic (every key is one code point). */
export const ARABIC_MAP = Object.freeze(/** @type {Record<string, string>} */ ({
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ة': 'ه', 'ى': 'ي', 'ؤ': 'و', 'ئ': 'ي',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
}));

const MARKS = /[ً-ٰٟـ]/gu;
const MAP_KEYS = new RegExp('[' + Object.keys(ARABIC_MAP).join('') + ']', 'gu');
const SPLIT = /[^\p{L}\p{N}]+/u;
const ARABIC = new RegExp(PCRE.U_ARABIC, 'u');
const ASCII_WORD = /^[a-z]+$/; // '/^[a-z]+$/' without /u ($ also before a final "\n": none in a term)
const ES_SUFFIX = /(ss|x|ch|sh)es$/;

const AR_PREFIXES = ['وال', 'بال', 'كال', 'فال', 'لل', 'ال'];
const AR_SUFFIXES = ['ها', 'ان', 'ات', 'ون', 'ين', 'يه', 'كم', 'هم', 'نا', 'ه', 'ي'];

/** Port of Knowledge\Tokens. */
export class Tokens {
  /**
   * Unique terms of a text, in order of first occurrence.
   * @param {string} text
   * @returns {string[]}
   */
  static of(text) {
    return [...Tokens.terms(text).keys()];
  }

  /**
   * Terms with their counts (for indexing).
   * @param {string} text
   * @returns {Map<string, number>}
   */
  static terms(text) {
    const lower = Tokens.normaliseArabic(text).toLowerCase();
    /** @type {Map<string, number>} */
    const out = new Map();
    for (const part of lower.split(SPLIT)) {
      if (part === '' || STOP.has(part)) {
        continue;
      }
      const w = Tokens.stem(part);
      const len = mbStrlen(w);
      if (len < 2 || STOP.has(w) || len > 64) {
        continue;
      }
      out.set(w, (out.get(w) ?? 0) + 1);
    }
    return out;
  }

  /**
   * @param {string} w
   * @returns {string}
   */
  static stem(w) {
    if (ARABIC.test(w)) {
      return stemArabic(w);
    }
    if (!ASCII_WORD.test(w)) {
      return w; // numbers, mixed, other scripts: as is
    }
    const len = w.length; // ASCII: bytes = characters
    if (len > 4 && w.endsWith('ies')) {
      return w.slice(0, -3) + 'y';
    }
    if (len > 4 && ES_SUFFIX.test(w)) {
      return w.slice(0, -2);
    }
    if (len > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
      return w.slice(0, -1);
    }
    if (len > 5 && w.endsWith('ing')) {
      return w.slice(0, -3);
    }
    if (len > 4 && w.endsWith('ed') && !w.endsWith('eed')) {
      return w.slice(0, -2);
    }
    return w;
  }

  /**
   * Arabic spelling variants that mean the same word: alef forms, ta marbuta, alef maqsura, hamza
   * seats, tatweel and diacritics; Arabic-Indic and Persian digits to 0-9.
   * @param {string} text
   * @returns {string}
   */
  static normaliseArabic(text) {
    return text.replace(MARKS, '').replace(MAP_KEYS, (c) => ARABIC_MAP[c]);
  }

  /**
   * Share of the question's terms found in the text (0..1).
   * @param {string[]} query
   * @param {string[]} text
   * @returns {number}
   */
  static overlap(query, text) {
    if (query.length === 0 || text.length === 0) {
      return 0.0;
    }
    const set = new Set(text);
    let hits = 0;
    for (const w of query) {
      if (set.has(w)) {
        hits++;
      }
    }
    return hits / query.length;
  }
}

/**
 * Light Arabic stemming: common prefixes (و، ال، بال، لل...) and suffixes (ات، ون، ين، ها...).
 * Lengths in code points (mb_strlen); str_starts_with/str_ends_with compare bytes, which for
 * valid UTF-8 is the same as comparing code units.
 * @param {string} w
 * @returns {string}
 */
function stemArabic(w) {
  if (mbStrlen(w) > 3 && w.startsWith('و')) {
    w = mbSubstr(w, 1);
  }
  for (const prefix of AR_PREFIXES) {
    if (w.startsWith(prefix) && mbStrlen(w) - mbStrlen(prefix) >= 2) {
      w = mbSubstr(w, mbStrlen(prefix));
      break;
    }
  }
  for (const suffix of AR_SUFFIXES) {
    if (w.endsWith(suffix) && mbStrlen(w) - mbStrlen(suffix) >= 2) {
      w = mbSubstr(w, 0, mbStrlen(w) - mbStrlen(suffix));
      break;
    }
  }
  return w;
}

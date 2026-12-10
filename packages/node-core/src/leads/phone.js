// @ts-check
/**
 * Port of Yuzu\Leads\Phone: phone numbers as visitors type them, turned into E.164
 * ("+971501234567"). Local UAE formats (050 123 4567, 50 123 4567, 04 123 4567) get +971; "00"
 * becomes "+". UAE mobiles must be +9715[0-8] and 7 more digits; UAE landlines +971[2-9] and 7
 * more. Pinned by spec/fixtures/phone.json.
 */

import { byteLength, phpTrim, PCRE } from '../support/php.js';

/** strtr() map: Arabic-Indic and Extended Arabic-Indic digits, fullwidth plus. */
const DIGIT_MAP = /** @type {Readonly<Record<string, string>>} */ (Object.freeze({
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '＋': '+',
}));
const DIGIT_RE = /[٠-٩۰-۹＋]/gu;

/**
 * PHP's /[\s\x{00A0}\x{2000}-\x{200F}\-\x{2010}-\x{2015}.\/()\[\]]+/u. PCRE2's UCP `\s` also
 * matches U+0085 (NEL) and U+180E (PCRE2 10.40, PHP 8.2 checked), which PCRE.U_SPACE_CHARS lacks,
 * so both are listed here explicitly.
 */
const FORMATTING = new RegExp('[' + PCRE.U_SPACE_CHARS + '\\u0085\\u180E\\u00A0\\u2000-\\u200F\\-\\u2010-\\u2015.\\/()\\[\\]]+', 'gu');

export class Phone {
  /**
   * E.164 form, or null when it is not a usable number.
   * @param {string} input
   * @returns {string|null}
   */
  static normalise(input) {
    if (typeof input !== 'string') {
      return null;
    }
    let s = phpTrim(input).replace(DIGIT_RE, (c) => DIGIT_MAP[c] ?? c);
    if (s === '' || byteLength(s) > 40) {
      return null;
    }
    // Spaces (incl. no-break), dashes, dots, slashes and brackets are formatting only
    s = s.replace(FORMATTING, '');
    // No /u in PHP: \d is ASCII; "$" would also match before a final "\n", which the line above removed
    if (!/^\+?[0-9]+$/.test(s)) {
      return null;
    }

    if (s.startsWith('00')) {
      s = '+' + s.slice(2);
    } else if (!s.startsWith('+')) {
      const m = /^0(5[0-9]{8})$/.exec(s) ?? /^0([2-9][0-9]{7})$/.exec(s) ?? /^(5[0-9]{8})$/.exec(s);
      if (m !== null) {
        s = '+971' + m[1];
      } else if (/^[1-9][0-9]{9,14}$/.test(s)) {
        s = '+' + s; // full international number typed without "+" (971501234567)
      } else {
        return null;
      }
    }

    if (!/^\+[1-9][0-9]{7,14}$/.test(s)) {
      return null;
    }
    if (s.startsWith('+971')) {
      const national = s.slice(4);
      if (national !== '' && national[0] === '5') {
        return /^5[0-8][0-9]{7}$/.test(national) ? s : null;
      }
      return /^[2-9][0-9]{7}$/.test(national) ? s : null;
    }
    return s;
  }
}

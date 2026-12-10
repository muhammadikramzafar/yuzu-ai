// @ts-check
/**
 * Page bytes to text, as the PHP Extractor's toUtf8() and the Crawler's content-type conversion do
 * (spec/v0.3.md 10.2). PHP converts with mbstring; here:
 * - valid UTF-8 stays UTF-8 (a leading BOM is removed);
 * - else the `<meta … charset=…>` label (PHP's regex, whole document) picks the decoder, with
 *   null, iso-8859-1, latin1 and us-ascii read as Windows-1252, as PHP does;
 * - only labels mbstring knows are decoded (others fall back to Windows-1252, as PHP's ValueError
 *   path does: windows-1256 is not an mbstring encoding, so PHP reads such pages as Windows-1252,
 *   and so does Node);
 * - Windows-1252 and ISO-8859-1 are decoded with built-in tables (Workers lack some labels), other
 *   multi-byte encodings with TextDecoder; mbstring writes "?" for invalid input where WHATWG
 *   writes U+FFFD, so U+FFFD from a decoder becomes "?".
 */

/** 0x80-0x9F of Windows-1252 (mbstring and WHATWG agree: undefined bytes map to U+0081 etc.). */
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];

/**
 * mbstring encoding names (lower case) → how to decode them here. 'cp1252' and 'latin1' are the
 * built-in tables; anything else is a WHATWG label. Labels mbstring knows that WHATWG doesn't
 * (utf-32, ucs-2, armscii-8, cp850, jis, ...) are missing: such pages fall back to Windows-1252
 * (a documented divergence, spec/v0.3-notes/N3.md).
 * @type {Record<string, string>}
 */
const LABELS = Object.assign(Object.create(null), {
  'utf-8': 'utf-8', utf8: 'utf-8',
  'windows-1252': 'cp1252', cp1252: 'cp1252',
  'iso8859-1': 'latin1',
  'windows-1251': 'windows-1251', cp1251: 'windows-1251', 'cp-1251': 'windows-1251',
  'windows-1254': 'windows-1254', cp1254: 'windows-1254', 'cp-1254': 'windows-1254',
  'koi8-r': 'koi8-r', koi8r: 'koi8-r', 'koi8-u': 'koi8-u', koi8u: 'koi8-u',
  cp866: 'ibm866', 'cp-866': 'ibm866', ibm866: 'ibm866', 'ibm-866': 'ibm866',
  sjis: 'shift_jis', 'shift-jis': 'shift_jis', ms_kanji: 'shift_jis', 'x-sjis': 'shift_jis', 'sjis-win': 'shift_jis',
  cp932: 'shift_jis', ms932: 'shift_jis', 'windows-31j': 'shift_jis', 'sjis-ms': 'shift_jis',
  'euc-jp': 'euc-jp', eucjp: 'euc-jp', euc_jp: 'euc-jp', 'x-euc-jp': 'euc-jp', 'eucjp-win': 'euc-jp', 'eucjp-ms': 'euc-jp',
  'iso-2022-jp': 'iso-2022-jp',
  'euc-kr': 'euc-kr', euckr: 'euc-kr', euc_kr: 'euc-kr', 'x-euc-kr': 'euc-kr', uhc: 'euc-kr', cp949: 'euc-kr',
  gbk: 'gbk', cp936: 'gbk', 'cp-936': 'gbk', gb2312: 'gbk', 'euc-cn': 'gbk', euccn: 'gbk', euc_cn: 'gbk', 'x-euc-cn': 'gbk', 'cn-gb': 'gbk',
  gb18030: 'gb18030', 'gb-18030': 'gb18030', 'gb-18030-2000': 'gb18030',
  'big-5': 'big5', 'big-five': 'big5', bigfive: 'big5', 'cn-big5': 'big5', cp950: 'big5',
  'utf-16': 'utf-16le', utf16: 'utf-16le', 'utf-16le': 'utf-16le', 'utf-16be': 'utf-16be',
  latin2: 'iso-8859-2', latin3: 'iso-8859-3', latin4: 'iso-8859-4', latin5: 'windows-1254', latin6: 'iso-8859-10',
  latin8: 'iso-8859-14', cyrillic: 'iso-8859-5', arabic: 'iso-8859-6', greek: 'iso-8859-7', hebrew: 'iso-8859-8',
});
for (const n of [2, 3, 4, 5, 6, 7, 8, 10, 13, 14, 15, 16]) {
  LABELS['iso-8859-' + n] = 'iso-8859-' + n;
  LABELS['iso8859-' + n] = 'iso-8859-' + n;
}
LABELS['iso-8859-9'] = 'windows-1254';
LABELS['iso8859-9'] = 'windows-1254';

const META = /<meta[^>]+charset[ \t\n\x0B\f\r]*=[ \t\n\x0B\f\r]*["']?([A-Za-z0-9_\-]+)/i;
const fatal = new TextDecoder('utf-8', { fatal: true });

/**
 * Bytes as a string of code units 0..255 (for byte-level regular expressions).
 * @param {Uint8Array} bytes
 * @param {number} [max]
 * @returns {string}
 */
export function latin1View(bytes, max = bytes.length) {
  let out = '';
  const end = Math.min(max, bytes.length);
  for (let i = 0; i < end; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(end, i + 8192)));
  }
  return out;
}

/**
 * mb_check_encoding($bytes, 'UTF-8') then the decoded text, or null when invalid.
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
export function strictUtf8(bytes) {
  try {
    return fatal.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function cp1252(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += String.fromCharCode(b >= 0x80 && b < 0xa0 ? CP1252_HIGH[b - 0x80] : b);
  }
  return out;
}

/**
 * mb_convert_encoding($bytes, 'UTF-8', $label): the text, or null when mbstring doesn't know the
 * label (PHP throws a ValueError) or this runtime can't decode it.
 * @param {Uint8Array} bytes
 * @param {string} label as written (compared in lower case)
 * @returns {string|null}
 */
export function convertBytes(bytes, label) {
  const how = LABELS[label.toLowerCase()];
  if (how === undefined) {
    return null;
  }
  if (how === 'cp1252') {
    return cp1252(bytes);
  }
  if (how === 'latin1') {
    return latin1View(bytes);
  }
  try {
    return new TextDecoder(how).decode(bytes).replace(/�/g, '?');
  } catch {
    return null;
  }
}

/**
 * Extractor::toUtf8(): page bytes to text.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function toUtf8(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bytes = bytes.subarray(3);
  }
  const text = strictUtf8(bytes);
  if (text !== null) {
    return text;
  }
  const m = META.exec(latin1View(bytes));
  let charset = m ? m[1].toLowerCase() : null;
  if (charset === null || charset === 'iso-8859-1' || charset === 'latin1' || charset === 'us-ascii') {
    charset = 'windows-1252';
  }
  const converted = convertBytes(bytes, charset);
  if (converted === null || converted === '') {
    return cp1252(bytes);
  }
  return converted;
}

/**
 * PHP strlen(): UTF-8 byte length.
 * @param {string} s
 * @returns {number}
 */
export function byteLength(s: string): number;
/**
 * Code points of a string (astral characters are one element, as in mb_* functions).
 * @param {string} s
 * @returns {string[]}
 */
export function codePoints(s: string): string[];
/**
 * PHP mb_strlen() (UTF-8): number of code points.
 * @param {string} s
 * @returns {number}
 */
export function mbStrlen(s: string): number;
/**
 * PHP mb_substr($s, $start, $length) (UTF-8, PHP 8 semantics): code point offsets; a negative
 * start counts from the end; a negative length leaves that many characters off the end;
 * null length = to the end.
 * @param {string} s
 * @param {number} start
 * @param {number|null} [length]
 * @returns {string}
 */
export function mbSubstr(s: string, start: number, length?: number | null): string;
/**
 * PHP mb_strrpos($haystack, $needle, $offset): position (in code points) of the last
 * occurrence, or null (PHP false). A negative offset stops the search that many characters
 * from the end, as PHP. Throws InvalidArgumentError when the offset is outside the string
 * (PHP throws ValueError).
 * @param {string} haystack
 * @param {string} needle
 * @param {number} [offset]
 * @returns {number|null}
 */
export function mbStrrpos(haystack: string, needle: string, offset?: number): number | null;
/**
 * PHP trim($s[, $chars]). Without $chars only " \t\n\r\0\x0B" are stripped (JS trim() also strips
 * NBSP, U+FEFF, U+2028…). Character lists support PHP's "a..z" ranges. Lists are matched per code
 * point (callers use ASCII lists, where that equals PHP's per-byte matching).
 * @param {string} s
 * @param {string} [chars]
 * @returns {string}
 */
export function phpTrim(s: string, chars?: string): string;
/**
 * PHP ltrim().
 * @param {string} s
 * @param {string} [chars]
 * @returns {string}
 */
export function phpLtrim(s: string, chars?: string): string;
/**
 * PHP rtrim().
 * @param {string} s
 * @param {string} [chars]
 * @returns {string}
 */
export function phpRtrim(s: string, chars?: string): string;
/**
 * PHP 8 strtolower(): ASCII only.
 * @param {string} s
 * @returns {string}
 */
export function asciiLower(s: string): string;
/**
 * PHP 8 strtoupper(): ASCII only.
 * @param {string} s
 * @returns {string}
 */
export function asciiUpper(s: string): string;
/**
 * PHP 8 ucfirst(): ASCII only.
 * @param {string} s
 * @returns {string}
 */
export function asciiUcfirst(s: string): string;
/**
 * PHP strcmp() / `<=>` on strings: compares UTF-8 bytes. Returns -1, 0 or 1.
 * (UTF-8 byte order equals code point order, which differs from JS `<` on UTF-16 units.)
 * @param {string} a
 * @param {string} b
 * @returns {-1|0|1}
 */
export function phpStrcmp(a: string, b: string): -1 | 0 | 1;
/**
 * PHP explode($delimiter, $string, $limit): with a positive limit the last piece keeps the rest
 * (JS split() drops it); a negative limit removes that many pieces from the end; 0 counts as 1.
 * Throws InvalidArgumentError for an empty delimiter (PHP ValueError).
 * @param {string} delimiter
 * @param {string} s
 * @param {number} [limit]
 * @returns {string[]}
 */
export function phpExplode(delimiter: string, s: string, limit?: number): string[];
/**
 * PHP number_format($num, $decimals, $decPoint, $thousandsSep). Rounds with phpRound(); "-0" is
 * written as "0", as PHP 8.
 * @param {number} num
 * @param {number} [decimals]
 * @param {string} [decPoint]
 * @param {string} [thousandsSep]
 * @returns {string}
 */
export function phpNumberFormat(num: number, decimals?: number, decPoint?: string, thousandsSep?: string): string;
/**
 * True for a plain object (object literal, JSON.parse result or Object.create(null)).
 * @param {unknown} x
 * @returns {x is Record<string, unknown>}
 */
export function isPlainObject(x: unknown): x is Record<string, unknown>;
/**
 * PHP (int) cast: '12abc' → 12, 'abc' → 0, ' 7' → 7, '1e3' → 1000, '0x1A' → 0, true → 1,
 * null → 0, 3.99 → 3, NaN/INF → 0; a non-empty array → 1, an empty one → 0.
 * @param {unknown} x
 * @returns {number}
 */
export function phpInt(x: unknown): number;
/**
 * PHP (float) cast.
 * @param {unknown} x
 * @returns {number}
 */
export function phpFloat(x: unknown): number;
/**
 * A float as PHP's (string) cast writes it (precision = 14, zend_gcvt): 0.1 + 0.2 → '0.3',
 * 1.0 → '1', 1e25 → '1.0E+25', 0.00001 → '1.0E-5', -0.0 → '-0', 1/3 → '0.33333333333333'.
 * @param {number} d
 * @returns {string}
 */
export function phpFloatToString(d: number): string;
/**
 * zend_gcvt()/smart_str_append_double() layout of a float with `precision` significant digits
 * (0 = shortest round-trip digits, as serialize_precision -1 with 17 as the layout width).
 * @param {number} d
 * @param {number} precision
 * @param {'E'|'e'} expChar
 * @returns {string}
 */
export function gcvt(d: number, precision: number, expChar: "E" | "e"): string;
/**
 * PHP (string) cast: true → '1', false/null → '', integers as digits, floats with
 * phpFloatToString(), arrays → 'Array'. A JS number that is a safe integer is taken as a PHP int.
 * @param {unknown} x
 * @returns {string}
 */
export function phpString(x: unknown): string;
/**
 * PHP (bool) cast: '' and '0' are false, 0 and 0.0 are false, empty arrays are false, null is
 * false; everything else (NaN, '0.0', ' ', 'false') is true.
 * @param {unknown} x
 * @returns {boolean}
 */
export function phpBool(x: unknown): boolean;
/**
 * PHP round($x, $places) with half away from zero, after PHP's pre-rounding of the scaled value
 * to 15 significant digits (so round(1.955, 2) = 1.96 and round(0.285, 2) = 0.29, as PHP).
 * @param {number} x
 * @param {number} [places]
 * @returns {number}
 */
export function phpRound(x: number, places?: number): number;
/**
 * PHP is_numeric(): numbers, and strings that are entirely numeric (leading and trailing
 * whitespace allowed; no hex, no "1e", no "."); booleans and null are not numeric.
 * @param {unknown} x
 * @returns {boolean}
 */
export function phpIsNumeric(x: unknown): boolean;
/**
 * PHP filter_var($x, FILTER_VALIDATE_INT[, ['options' => ['min_range' =>…, 'max_range' =>…]]]):
 * the int, or null (PHP false). Whitespace " \t\r\v\n" around is allowed; "+"/"-" sign; no
 * leading zeros ("01" fails, "0" and "-0" pass); no fraction or exponent; 64-bit range.
 * @param {unknown} x
 * @param {{ min?: number, max?: number }} [range]
 * @returns {number|null}
 */
export function phpValidateInt(x: unknown, range?: {
    min?: number;
    max?: number;
}): number | null;
/**
 * PHP filter_var($x, FILTER_VALIDATE_FLOAT): the float, or null (PHP false).
 * As PHP, a non-string scalar is cast to string first (phpString: a float with 14 significant
 * digits, so 0.1 + 0.2 gives 0.3 and INF fails), and an integer string is read as an int, then
 * made a float ("-0" → 0, while "-0.0" → -0).
 * @param {unknown} x
 * @returns {number|null}
 */
export function phpValidateFloat(x: unknown): number | null;
/**
 * PHP filter_var($x, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE): true for
 * "1", "true", "on", "yes"; false for "0", "false", "off", "no", ""; null otherwise
 * (case-insensitive, surrounding whitespace allowed). Arrays give null.
 * @param {unknown} x
 * @returns {boolean|null}
 */
export function phpValidateBool(x: unknown): boolean | null;
/**
 * PHP array_is_list() for the JS shapes of a PHP array: arrays are lists; a plain object or Map
 * is a list when its keys are exactly 0, 1, … n-1 in order (an empty one is a list).
 * Scalars give false.
 * @param {unknown} x
 * @returns {boolean}
 */
export function phpIsList(x: unknown): boolean;
/**
 * False for keys that must never be used on a plain object built from user data
 * (`__proto__`, `constructor`, `prototype`: spec/v0.3.md 19, item 35).
 * @param {unknown} key
 * @returns {boolean}
 */
export function safeKey(key: unknown): boolean;
/**
 * PHP array_unique() on a list of strings: the first occurrence is kept (string comparison).
 * @template T
 * @param {T[]} list
 * @returns {T[]}
 */
export function phpArrayUnique<T>(list: T[]): T[];
/**
 * gmdate('Y-m-d H:i:s', $sec): the stored UTC time format.
 * @param {number} sec Unix seconds
 * @returns {string}
 */
export function utcStamp(sec: number): string;
/**
 * strtotime($stamp . ' UTC') for a stored stamp "YYYY-MM-DD HH:MM:SS" (or "YYYY-MM-DD",
 * "YYYY-MM-DD HH:MM"): Unix seconds, or null when it isn't one (PHP false).
 * @param {string} stamp
 * @returns {number|null}
 */
export function parseUtcStamp(stamp: string): number | null;
/**
 * Unix seconds from a runtime clock in milliseconds (time()).
 * @param {number} ms
 * @returns {number}
 */
export function unixSeconds(ms: number): number;
/**
 * preg_split($pattern, $s, -1, PREG_SPLIT_NO_EMPTY): split, then drop empty pieces.
 * @param {RegExp} pattern
 * @param {string} s
 * @returns {string[]}
 */
export function splitNoEmpty(pattern: RegExp, s: string): string[];
export { timingSafeEqual } from "./bytes.js";
/**
 * PCRE classes as pattern source for `u`/`v`-flag JS regular expressions. `*_CHARS` are the
 * class contents (to combine inside another class), the others complete classes or assertions.
 * U_ = PHP pattern with /u (UTF + UCP); A_ = PHP pattern without /u (ASCII).
 */
export const PCRE: Readonly<{
    /** `\s` with /u: PCRE2 UCP space (JS `\s` also matches U+FEFF) */
    U_SPACE_CHARS: "\\t\\n\\x0B\\f\\r\\p{Z}";
    U_SPACE: "[\\t\\n\\x0B\\f\\r\\p{Z}]";
    U_NOT_SPACE: "[^\\t\\n\\x0B\\f\\r\\p{Z}]";
    /** `\d` with /u */
    U_DIGIT: "\\p{Nd}";
    /** `\w` with /u */
    U_WORD_CHARS: "\\p{L}\\p{N}_";
    U_WORD: "[\\p{L}\\p{N}_]";
    U_NOT_WORD: "[^\\p{L}\\p{N}_]";
    /** `\b` with /u, at the start and at the end of a word */
    U_WORD_START: "(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_])";
    U_WORD_END: "(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_])";
    /** `\b` with /u (either side) */
    U_BOUNDARY: "(?:(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_])|(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_]))";
    /**
     * `\p{Arabic}`. PCRE2 10.40+ (bundled with PHP 8.2+, and the system PCRE2 of current Linux
     * distributions) matches script names by Script_Extensions, so Common-script characters used
     * by Arabic (tatweel U+0640, Arabic comma U+060C, U+061F question mark…) match too. The spec's
     * `\p{Script=Arabic}` is the pre-10.40 behaviour (spec/v0.3-notes/F.md).
     */
    U_ARABIC: "\\p{Script_Extensions=Arabic}";
    /** `\s` without /u */
    A_SPACE_CHARS: " \\t\\n\\x0B\\f\\r";
    A_SPACE: "[ \\t\\n\\x0B\\f\\r]";
    A_NOT_SPACE: "[^ \\t\\n\\x0B\\f\\r]";
    /** `\d` without /u */
    A_DIGIT: "[0-9]";
    /** `\w` without /u */
    A_WORD_CHARS: "A-Za-z0-9_";
    A_WORD: "[A-Za-z0-9_]";
    A_NOT_WORD: "[^A-Za-z0-9_]";
    /** PCRE `$` without the D flag: the end, or before a final "\n" */
    END: "(?=\\n?$)";
}>;

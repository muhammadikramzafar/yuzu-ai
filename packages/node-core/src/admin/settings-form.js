// @ts-check
/**
 * Port of Yuzu\Admin\SettingsForm (packages/php-core/src/Admin/SettingsForm.php).
 *
 * The settings the admin panel may edit, and their rules (spec/admin-api.md, "Settings").
 * Everything is validated before anything is saved; only changed leaves are saved.
 *
 * JavaScript-specific rules:
 * - `clean` and `errors` from validate() are null-prototype objects keyed by setting path, in
 *   PHP's insertion order (an integer-like key such as "0", which can only be an unknown path,
 *   is moved to the front by JavaScript; a Map as input keeps its order while flattening).
 * - `__proto__`, `constructor` and `prototype` path segments are unknown paths (spec/v0.3.md 19,
 *   item 35): RULES is a Map, so they never match a rule or a group.
 * - PHP is_int(): a JSON number that is integral counts as an int (JSON.parse can't tell 2 from
 *   2.0).
 * - Regular expressions follow spec 3.2: patterns without /u use ASCII classes; PCRE's `$`
 *   also matches before a final "\n" (PCRE.END); `/i` without /u uses explicit ASCII classes.
 */

import { Hours } from '../support/hours.js';
import { IpGuard } from '../support/ip-guard.js';
import { Text } from '../support/text.js';
import { Notifier } from '../leads/notifier.js';
import { phpValidateEmail } from '../support/email.js';
import { phpValidateIp } from '../support/inet.js';
import { parseUrl } from '../support/parse-url.js';
import { phpJsonEncode } from '../support/json.js';
import {
  PCRE,
  asciiLower,
  isPlainObject,
  mbStrlen,
  phpArrayUnique,
  phpInt,
  phpIsList,
  phpStrcmp,
  phpString,
  phpTrim,
} from '../support/php.js';

/** @typedef {import('../config/settings.js').Settings} Settings */
/** @typedef {[string, ...unknown[]]} Rule rule name and its arguments */

/** path => [rule, ...arguments] (PHP order). */
const RULES = /** @type {Map<string, Rule>} */ (new Map([
  ['enabled', ['bool']],
  ['site.name', ['line', 1, 80]],
  ['site.url', ['url', false]],
  ['site.description', ['text', 0, 500]],
  ['assistant.name', ['line', 1, 80]],
  ['assistant.topics', ['text', 0, 500]],
  ['assistant.extra_scope', ['text', 0, 500]],
  ['assistant.contact_url', ['url', true]],
  ['assistant.whatsapp', ['whatsapp']],
  ['assistant.greeting.en', ['text', 0, 300]],
  ['assistant.greeting.ar', ['text', 0, 300]],
  ['assistant.starters.en', ['starters', 4, 80]],
  ['assistant.starters.ar', ['starters', 4, 80]],
  ['assistant.color', ['color']],
  ['assistant.position', ['choice', ['right', 'left']]],
  ['assistant.theme', ['choice', ['auto', 'light', 'dark']]],
  ['assistant.branding', ['bool']],
  ['allowed_origins', ['origins', 10]],
  ['limits.per_ip_hour', ['int', 1, 500]],
  ['limits.per_ip_day', ['int', 1, 5000]],
  ['limits.per_conversation', ['int', 2, 200]],
  ['limits.max_input_chars', ['int', 100, 8000]],
  ['retention.chat_days', ['int', 1, 365]],
  ['retention.lead_days', ['int', 1, 1095]],
  ['pack', ['pack']],
  ['leads.enabled', ['bool']],
  ['leads.fields.email', ['choice', ['optional', 'required', 'off']]],
  ['leads.fields.message', ['choice', ['optional', 'required', 'off']]],
  ['leads.offer_on_no_info', ['bool']],
  ['leads.notify_email', ['email']],
  ['leads.webhook_url', ['https']],
  ['hours.enabled', ['bool']],
  ['hours.timezone', ['timezone']],
  ['hours.week', ['week']],
  ['hours.closed_dates', ['dates', 60]],
  ['hours.closed_note.en', ['text', 0, 400]],
  ['hours.closed_note.ar', ['text', 0, 400]],
  ['privacy.require_consent', ['bool']],
  ['privacy.notice.en', ['text', 0, 400]],
  ['privacy.notice.ar', ['text', 0, 400]],
  ['privacy.policy_url', ['url', true]],
]));

/** Top-level groups that are never settings here: AiSettingsForm owns them (and RULES must never list them). */
const AI_PATHS = Object.freeze(['ai', 'chain', 'geo', 'allow_paid', 'keys', 'secret']);

const LOCKED = 'Set in the site configuration; change it there.';
const URL_ERROR = 'Enter a full address, like https://example.com';
const WHATSAPP_ERROR = 'Enter a phone number like +971 50 123 4567, or a https://wa.me/ link.';
const HTTPS_ERROR = 'Enter an https:// address, or leave it empty.';

// '/\s+/u'
const U_SPACES = new RegExp(PCRE.U_SPACE + '+', 'gu');
// '/^-?\d{1,9}$/' (no /u; the value is trimmed first)
const INT_TEXT = new RegExp('^-?[0-9]{1,9}' + PCRE.END, 'u');
// '/^#[0-9a-fA-F]{6}$/'
const COLOR = new RegExp('^#[0-9a-fA-F]{6}' + PCRE.END, 'u');
// The PHP source has a literal line feed inside the class: '/[<LF>,;]/'
const EMAIL_SEPARATORS = /[\n,;]/u;
// '/[\s<>"\'\\\\]/' (no /u)
const URL_BAD_CHARS = new RegExp('[' + PCRE.A_SPACE_CHARS + '<>"\'\\\\]', 'u');
// '~^https?://~i' (no /u: ASCII case folding only)
const HTTP_PREFIX = /^[Hh][Tt][Tt][Pp][Ss]?:\/\//u;
// '~^https://wa\.me/(\d{6,15})/?$~i'
const WA_LINK = new RegExp('^[Hh][Tt][Tt][Pp][Ss]://[Ww][Aa]\\.[Mm][Ee]/([0-9]{6,15})/?' + PCRE.END, 'u');
// '/^\+?[\d\s\-().]{6,30}$/'
const PHONE = new RegExp('^\\+?[0-9' + PCRE.A_SPACE_CHARS + '\\-().]{6,30}' + PCRE.END, 'u');
// '/\D+/'
const NON_DIGITS = /[^0-9]+/gu;

export class SettingsForm {
  /** @type {Settings} */
  #settings;
  /** @type {string[]} */
  #packs;
  /** @type {Set<string>|undefined} */
  #zones;

  /**
   * @param {Settings} settings
   * @param {string[]} [packs] known pack ids
   * @param {{ zones?: Set<string>|null }} [options] zones: the valid time-zone names
   *   (resources/timezones.json, yuzu.zones()); without them Hours.validZone() asks Intl
   */
  constructor(settings, packs = ['general'], { zones } = {}) {
    this.#settings = settings;
    this.#packs = [...packs];
    this.#zones = zones ?? undefined;
  }

  /**
   * The editable setting paths, in order.
   * @returns {string[]}
   */
  static paths() {
    return [...RULES.keys()];
  }

  /**
   * The editable settings as a nested object, with their current values (same shape and key
   * order as PHP).
   * @returns {Record<string, unknown>}
   */
  values() {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [path, rule] of RULES) {
      let value = this.#settings.get(path);
      switch (rule[0]) {
        case 'bool':
          value = this.#settings.bool(path, true);
          break;
        case 'week':
          value = Hours.normaliseWeek(value);
          break;
        case 'int':
          value = phpInt(value);
          break;
        case 'dates':
        case 'starters':
        case 'origins':
          value = (isArr(value) ? arrValues(value) : []).filter((v) => typeof v === 'string');
          break;
        default:
          value = isScalar(value) ? phpString(value) : '';
      }
      setPath(out, path, value);
    }
    return out;
  }

  /**
   * Paths set by the host config: shown read-only, refused on save.
   * @returns {string[]}
   */
  locked() {
    return SettingsForm.paths().filter((p) => this.#settings.hostSets(p));
  }

  /**
   * Validates a (partial) settings tree.
   * @param {unknown} input the request body (a plain object, or a Map to keep key order)
   * @returns {[Record<string, unknown>, Record<string, string>]} [path => clean value, path => error]
   */
  validate(input) {
    /** @type {Map<string, unknown>} */
    const leaves = new Map();
    /** @type {Record<string, string>} */
    const errors = Object.create(null);
    this.#flatten(input, '', leaves, errors);
    const locked = new Set(this.locked());
    /** @type {Record<string, unknown>} */
    const clean = Object.create(null);
    for (const [path, value] of leaves) {
      const rule = /** @type {Rule} */ (RULES.get(path));
      if (locked.has(path)) {
        errors[path] = LOCKED;
        continue;
      }
      if (rule[0] === 'week') {
        const { week, error, where } = Hours.validateWeek(value);
        if (week === null) {
          // The panel highlights the range at fault: hours.week.<day>.<n>
          errors[path + (where !== '' ? '.' + where : '')] = phpString(error);
        } else {
          clean[path] = week;
        }
        continue;
      }
      if (rule[0] === 'pack') {
        if (typeof value !== 'string' || !this.#packs.includes(value)) {
          errors[path] = 'Choose one of: ' + this.#packs.join(', ') + '.';
        } else {
          clean[path] = value;
        }
        continue;
      }
      let [result, error] = this.#check(rule, value);
      if (error === null && path === 'site.url' && typeof result === 'string'
        && !this.#settings.strictTrue('crawl.allow_private') && privateHost(result)) {
        error = 'This address is on a private network. Enter the public address of the website.';
      }
      if (error !== null) {
        errors[path] = error;
      } else {
        clean[path] = result;
      }
    }
    return [clean, errors];
  }

  /**
   * Saves the leaves that differ from the current values.
   * @param {Record<string, unknown>|Map<string, unknown>} clean from validate()
   * @returns {Promise<string[]>} saved paths
   */
  async save(clean) {
    /** @type {string[]} */
    const saved = [];
    const list = clean instanceof Map ? [...clean.entries()] : Object.entries(clean);
    for (const [path, value] of list) {
      const current = this.#settings.get(path);
      if (jsonEncode(current) === jsonEncode(value)) {
        continue;
      }
      await this.#settings.save(path, value);
      saved.push(path);
    }
    return saved;
  }

  /**
   * @param {unknown} node
   * @param {string} prefix
   * @param {Map<string, unknown>} leaves
   * @param {Record<string, string>} errors
   */
  #flatten(node, prefix, leaves, errors) {
    if (!isArr(node) || (!isEmpty(node) && phpIsList(node))) {
      errors[prefix === '' ? 'settings' : prefix] = 'Unknown setting.';
      return;
    }
    for (const [key, value] of arrEntries(node)) {
      const path = prefix === '' ? key : prefix + '.' + key;
      if (AI_PATHS.includes(path)) {
        // Money and routing switches change only through PUT api/ai and api/ai/chain (spec/v0.2.md 2.1, 7)
        errors[path] = 'Change this in AI mode, not here.';
        continue;
      }
      if (RULES.has(path)) {
        leaves.set(path, value);
        continue;
      }
      let isGroup = false;
      for (const p of RULES.keys()) {
        if (p.startsWith(path + '.')) {
          isGroup = true;
          break;
        }
      }
      if (isGroup && isArr(value) && (isEmpty(value) || !phpIsList(value))) {
        this.#flatten(value, path, leaves, errors);
      } else {
        errors[path] = 'Unknown setting.';
      }
    }
  }

  /**
   * One rule (PHP check(), with the error returned instead of set by reference).
   * @param {Rule} rule
   * @param {unknown} value
   * @returns {[unknown, string|null]} [value, error]
   */
  #check(rule, value) {
    switch (rule[0]) {
      case 'bool':
        return [value, typeof value === 'boolean' ? null : 'Choose on or off.'];

      case 'int': {
        const [min, max] = /** @type {[number, number]} */ (rule.slice(1));
        if (typeof value === 'string' && INT_TEXT.test(phpTrim(value))) {
          value = phpInt(phpTrim(value));
        }
        if (!isInt(value) || /** @type {number} */ (value) < min || /** @type {number} */ (value) > max) {
          return [value, `Enter a whole number from ${min} to ${max}.`];
        }
        return [value, null];
      }

      case 'line':
      case 'text': {
        const [min, max] = /** @type {[number, number]} */ (rule.slice(1));
        if (typeof value !== 'string') {
          return [value, 'Enter text.'];
        }
        let s = Text.clean(value);
        if (rule[0] === 'line') {
          s = phpTrim(s.replace(U_SPACES, ' '));
        }
        const len = mbStrlen(s);
        if (len < min || len > max) {
          return [s, min > 0 ? `Enter ${min} to ${max} characters.` : `Use at most ${max} characters.`];
        }
        return [s, null];
      }

      case 'url': {
        if (typeof value !== 'string') {
          return [value, URL_ERROR];
        }
        const s = phpTrim(value);
        if (s === '' && rule[1]) {
          return ['', null];
        }
        // Length first (same error either way), so the checks below see at most 300 characters
        if (mbStrlen(s) > 300 || !isUrl(s)) {
          return [s, URL_ERROR];
        }
        return [s, null];
      }

      case 'whatsapp': {
        if (typeof value !== 'string') {
          return [value, WHATSAPP_ERROR];
        }
        const s = phpTrim(value);
        const normal = SettingsForm.whatsapp(s);
        if (normal === null) {
          return [s, WHATSAPP_ERROR];
        }
        return [normal, null];
      }

      case 'starters': {
        const [most, chars] = /** @type {[number, number]} */ (rule.slice(1));
        if (!isArr(value) || (!isEmpty(value) && !phpIsList(value))) {
          return [value, 'Enter a list of questions.'];
        }
        const items = arrValues(value);
        if (items.length > most) {
          return [value, `Use at most ${most} questions.`];
        }
        /** @type {string[]} */
        const out = [];
        for (const raw of items) {
          const item = typeof raw === 'string' ? phpTrim(Text.clean(raw).replace(U_SPACES, ' ')) : null;
          if (item === null || item === '' || mbStrlen(item) > chars) {
            return [value, `Each question needs 1 to ${chars} characters.`];
          }
          out.push(item);
        }
        return [out, null];
      }

      case 'color':
        if (typeof value !== 'string' || !COLOR.test(value)) {
          return [value, 'Enter a colour like #f5a623.'];
        }
        return [asciiLower(value), null];

      case 'choice': {
        const choices = /** @type {string[]} */ (rule[1]);
        if (typeof value !== 'string' || !choices.includes(value)) {
          return [value, 'Choose ' + choices.join(' or ') + '.'];
        }
        return [value, null];
      }

      case 'email': {
        if (typeof value !== 'string') {
          return [value, 'Enter an email address, or leave it empty.'];
        }
        const s = phpTrim(value);
        if (s !== '' && (mbStrlen(s) > 190 || phpValidateEmail(s) === null || EMAIL_SEPARATORS.test(s))) {
          return [s, 'Enter one email address, like sales@example.com, or leave it empty.'];
        }
        return [s, null];
      }

      case 'https': {
        if (typeof value !== 'string') {
          return [value, HTTPS_ERROR];
        }
        const s = phpTrim(value);
        if (s === '') {
          return ['', null];
        }
        if (mbStrlen(s) > 300 || !isUrl(s)) {
          return [s, HTTPS_ERROR];
        }
        const p = parseUrl(s);
        if (asciiLower(p?.scheme ?? '') !== 'https') {
          return [s, HTTPS_ERROR];
        }
        const host = asciiLower(phpTrim(p?.host ?? '', '[]'));
        if (host === 'localhost' || host.endsWith('.localhost') || (phpValidateIp(host) !== null && Notifier.privateIp(host))) {
          return [s, 'The webhook must be a public address, not a local or private one.'];
        }
        return [s, null];
      }

      case 'timezone':
        if (typeof value !== 'string' || !Hours.validZone(value, this.#zones)) {
          return [value, 'Choose a time zone, like Asia/Dubai.'];
        }
        return [value, null];

      case 'week': {
        // validate() handles weeks itself (to report where); kept for parity with PHP check()
        const { week, error } = Hours.validateWeek(value);
        return [week ?? value, error];
      }

      case 'dates': {
        const most = /** @type {number} */ (rule[1]);
        if (!isArr(value) || (!isEmpty(value) && !phpIsList(value))) {
          return [value, 'Enter a list of dates.'];
        }
        const items = arrValues(value);
        if (items.length > most) {
          return [value, `Use at most ${most} dates.`];
        }
        for (const d of items) {
          if (typeof d !== 'string' || !Hours.validDate(d)) {
            return [value, 'Dates look like 2026-12-02.'];
          }
        }
        const dates = /** @type {string[]} */ (phpArrayUnique(items));
        dates.sort(phpStrcmp);
        return [dates, null];
      }

      case 'origins': {
        const most = /** @type {number} */ (rule[1]);
        if (!isArr(value) || (!isEmpty(value) && !phpIsList(value))) {
          return [value, 'Enter a list of addresses.'];
        }
        const items = arrValues(value);
        if (items.length > most) {
          return [value, `Use at most ${most} addresses.`];
        }
        /** @type {string[]} */
        const out = [];
        for (const item of items) {
          const origin = typeof item === 'string' ? originOf(item) : null;
          if (origin === null) {
            return [value, 'Each entry must be like https://www.example.com (no path).'];
          }
          out.push(origin);
        }
        return [phpArrayUnique(out), null];
      }
    }
    return [value, 'Unknown setting.'];
  }

  /**
   * "", a wa.me link, or a phone number turned into a wa.me link; null when it is neither.
   * @param {string} value
   * @returns {string|null}
   */
  static whatsapp(value) {
    if (value === '') {
      return '';
    }
    // Both patterns are bounded and anchored; a longer value can't match either
    if (value.length > 64) {
      return null;
    }
    const m = WA_LINK.exec(value);
    if (m !== null) {
      return 'https://wa.me/' + m[1];
    }
    if (PHONE.test(value)) {
      let digits = value.replace(NON_DIGITS, '');
      if (digits.startsWith('00')) {
        digits = digits.slice(2);
      }
      if (digits.length >= 6 && digits.length <= 15 && digits[0] !== '0') {
        return 'https://wa.me/' + digits;
      }
    }
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/**
 * True for localhost and private, loopback, link-local or unique-local IP literals: the
 * crawler would refuse them anyway (host names are checked when crawling, after DNS).
 * @param {string} url
 * @returns {boolean}
 */
function privateHost(url) {
  const host = asciiLower(phpTrim(parseUrl(url)?.host ?? '', '[]'));
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true;
  }
  return phpValidateIp(host) !== null && IpGuard.isPrivate(host);
}

/**
 * PHP SettingsForm::url(): an http(s) URL with a host and no user info.
 * @param {string} value
 * @returns {boolean}
 */
function isUrl(value) {
  if (URL_BAD_CHARS.test(value)) {
    return false;
  }
  const p = parseUrl(value);
  if (p === null) {
    return false;
  }
  const scheme = asciiLower(p.scheme ?? '');
  return (scheme === 'http' || scheme === 'https')
    && !empty(p.host) && p.user === undefined && p.pass === undefined
    && HTTP_PREFIX.test(value);
}

/**
 * PHP SettingsForm::origin(): scheme://host[:port] of a URL without path, query or fragment.
 * @param {string} value
 * @returns {string|null}
 */
function originOf(value) {
  value = phpTrim(value);
  const p = parseUrl(value);
  if (p === null || p.query !== undefined || p.fragment !== undefined || p.user !== undefined
    || (p.path !== undefined && p.path !== '' && p.path !== '/')) {
    return null;
  }
  return isUrl(value) ? Text.origin(value) : null;
}

/**
 * PHP empty() on a parse_url component.
 * @param {string|undefined} s
 * @returns {boolean}
 */
function empty(s) {
  return s === undefined || s === '' || s === '0';
}

/**
 * PHP is_array() on decoded JSON: an array, a plain object or a Map.
 * @param {unknown} x
 * @returns {x is unknown[]|Record<string, unknown>|Map<unknown, unknown>}
 */
function isArr(x) {
  return Array.isArray(x) || isPlainObject(x) || x instanceof Map;
}

/**
 * True for an empty PHP array.
 * @param {unknown[]|Record<string, unknown>|Map<unknown, unknown>} x
 * @returns {boolean}
 */
function isEmpty(x) {
  return arrEntries(x).length === 0;
}

/**
 * foreach ($x as $k => $v), keys as strings.
 * @param {unknown[]|Record<string, unknown>|Map<unknown, unknown>} x
 * @returns {Array<[string, unknown]>}
 */
function arrEntries(x) {
  if (Array.isArray(x)) {
    return x.map((v, i) => [String(i), v]);
  }
  if (x instanceof Map) {
    return [...x.entries()].map(([k, v]) => [String(k), v]);
  }
  return Object.entries(x);
}

/**
 * array_values($x).
 * @param {unknown[]|Record<string, unknown>|Map<unknown, unknown>} x
 * @returns {unknown[]}
 */
function arrValues(x) {
  return arrEntries(x).map(([, v]) => v);
}

/**
 * PHP is_int() for a decoded JSON value: an integral number.
 * @param {unknown} x
 * @returns {x is number}
 */
function isInt(x) {
  return typeof x === 'number' && Number.isInteger(x);
}

/**
 * PHP is_scalar().
 * @param {unknown} x
 * @returns {boolean}
 */
function isScalar(x) {
  return typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean';
}

/**
 * json_encode() (default flags) for "did it change" comparisons.
 * @param {unknown} x
 * @returns {string|false}
 */
function jsonEncode(x) {
  return phpJsonEncode(x);
}

/**
 * SettingsForm::set(): writes a value at a dotted path, creating groups.
 * @param {Record<string, unknown>} tree
 * @param {string} path
 * @param {unknown} value
 */
function setPath(tree, path, value) {
  const parts = path.split('.');
  /** @type {Record<string, unknown>} */
  let node = tree;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!isPlainObject(node[part])) {
      node[part] = {};
    }
    node = /** @type {Record<string, unknown>} */ (node[part]);
  }
  node[parts[parts.length - 1]] = value;
}

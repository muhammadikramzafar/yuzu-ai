// @ts-check
/**
 * Port of Yuzu\Config\Settings (packages/php-core/src/Config/Settings.php).
 *
 * Yuzu's settings, in layers (later wins):
 *   1. built-in defaults (Defaults.all())
 *   2. what the owner saved in the admin panel (settings table)
 *   3. what the host passes in code ("config" option): these paths are locked
 *      in the panel, so a value saved there earlier never overrides them
 * API keys follow their own order: environment variable (runtime.env), then host "keys" option,
 * then the encrypted value saved in the admin panel.
 *
 * JavaScript-specific rules (spec/v0.3.md 3.4, 19 items 11 and 35):
 * - The settings tree is made of arrays (PHP lists), plain objects (associative arrays) and
 *   scalars. An empty `{}` is an empty PHP array, so it is a list, as in PHP.
 * - No aliasing: PHP arrays are values. Host config is deep-copied on load; values are copied when
 *   they enter the tree; get(), all() and hostConfig() return copies.
 * - Prototype pollution: save() and setPath reject a `__proto__`, `constructor` or `prototype`
 *   path segment (InvalidArgumentError); stored rows with such a name are skipped on load; merge()
 *   and the copies skip such keys.
 */

import { Defaults } from './defaults.js';
import { InvalidArgumentError } from '../support/errors.js';
import { asciiUpper, isPlainObject, phpInt, phpIsList, phpString, phpTrim, phpValidateBool, safeKey } from '../support/php.js';
import { JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE, phpJsonDecode, phpJsonEncode } from '../support/json.js';

/**
 * One row of the settings table.
 * @typedef {object} SettingsRow
 * @property {string} value     JSON text, or ciphertext when encrypted
 * @property {boolean} encrypted
 */

/**
 * What Settings needs from the Store (packages/node-core/src/store/store.js satisfies it).
 * `settings()` returns every row keyed by name, ordered like PHP's `ORDER BY LENGTH(name), name`
 * (shorter names first, so "limits" is applied before "limits.per_ip_hour"), and an empty Map when
 * the table does not exist yet.
 * @typedef {object} SettingsStore
 * @property {() => Promise<Map<string, SettingsRow>>} settings
 * @property {(name: string, value: string, encrypted?: boolean) => Promise<void>} saveSetting
 * @property {(name: string) => Promise<void>} deleteSetting
 */

/**
 * What Settings needs from Crypto (packages/node-core/src/support/crypto.js satisfies it).
 * `decrypt()` gives null when the value can't be decrypted (wrong secret, tampered).
 * @typedef {object} SettingsCrypto
 * @property {(plain: string, context?: string) => Promise<string>} encrypt
 * @property {(stored: string, context?: string) => Promise<string|null>} decrypt
 */

/**
 * One credential and where it comes from.
 * @typedef {object} Credential
 * @property {'env'|'host'|'panel'|'none'} source
 * @property {string|null} value
 */

/**
 * Host "keys" option: provider => { key: ..., account: ... }.
 * @typedef {Record<string, Record<string, string>>} HostKeys
 */

/**
 * Credential fields per provider for credentials(): a list of provider names (fields key and
 * account), or provider => fields (plain object or Map).
 * @typedef {string[]|Record<string, string[]|string>|Map<string, string[]|string>} ProviderFields
 */

/**
 * The environment lookups (runtime.env): YUZU_<PROVIDER>_<FIELD>.
 * @typedef {Readonly<Record<string, string|undefined>>} SettingsEnv
 */

/** @typedef {unknown[]|Record<string, unknown>} PhpArray */

/** The settings of one Yuzu instance. Build it with `await Settings.load(...)`. */
export class Settings {
  /** The AI modes (spec/v0.2.md 2.1); any other stored value reads as free_only. */
  static AI_MODES = Object.freeze(['free_only', 'free_first', 'paid_first', 'paid_only']);

  /** @type {Record<string, unknown>} */
  #values;
  /** @type {Record<string, unknown>} */
  #hostConfig;
  /** @type {SettingsStore} */
  #store;
  /** @type {SettingsCrypto} */
  #crypto;
  /** @type {HostKeys} */
  #hostKeys;
  /** @type {SettingsEnv} */
  #env;

  /**
   * Internal: use Settings.load(), which reads the stored rows first (PHP's constructor does it
   * synchronously).
   * @param {SettingsStore} store
   * @param {SettingsCrypto} crypto
   * @param {Record<string, unknown>} hostConfig
   * @param {HostKeys} hostKeys
   * @param {SettingsEnv} env
   * @param {Map<string, SettingsRow>} rows what store.settings() returned
   */
  constructor(store, crypto, hostConfig, hostKeys, env, rows) {
    this.#store = store;
    this.#crypto = crypto;
    this.#hostKeys = hostKeys;
    this.#env = env;
    const host = copyValue(hostConfig);
    this.#hostConfig = isArr(host) ? toObject(host) : {};
    let values = /** @type {Record<string, unknown>} */ (Settings.merge(Defaults.all(), this.#hostConfig));
    for (const [name, row] of rows) {
      if (row.encrypted || reserved(name) || !safePath(name) || this.hostSets(name)) {
        continue;
      }
      const decoded = jsonDecode(row.value);
      if (decoded.ok) {
        values = /** @type {Record<string, unknown>} */ (setPath(values, name, decoded.value, true));
      }
    }
    this.#values = values;
  }

  /**
   * Reads the stored settings and builds the layered tree.
   * @param {SettingsStore} store
   * @param {SettingsCrypto} crypto
   * @param {Record<string, unknown>} [hostConfig] the host's "config" option (copied, never changed)
   * @param {HostKeys} [hostKeys] provider => { key: ..., account: ... }
   * @param {SettingsEnv} [env] runtime.env, for YUZU_<PROVIDER>_<FIELD>
   * @returns {Promise<Settings>}
   */
  static async load(store, crypto, hostConfig = {}, hostKeys = {}, env = {}) {
    return new Settings(store, crypto, hostConfig, hostKeys, env, await store.settings());
  }

  /**
   * The value at a dotted path (a copy), or `fallback` when the path is missing.
   * @param {string} path
   * @param {unknown} [fallback]
   * @returns {unknown}
   */
  get(path, fallback = null) {
    const found = lookup(this.#values, path);
    return found.found ? copyValue(found.value) : fallback;
  }

  /**
   * PHP (int) of the value.
   * @param {string} path
   * @param {number} [fallback]
   * @returns {number}
   */
  int(path, fallback = 0) {
    return phpInt(this.get(path, fallback));
  }

  /**
   * Accepts true/false, 1/0 and "true"/"false"/"yes"/"no"/"on"/"off"; anything else gives `fallback`.
   * @param {string} path
   * @param {boolean} [fallback]
   * @returns {boolean}
   */
  bool(path, fallback = false) {
    const value = this.get(path, fallback);
    if (typeof value === 'boolean') {
      return value;
    }
    return phpValidateBool(value) ?? fallback;
  }

  /**
   * True only for a real boolean true: used for switches that cost money (allow_paid).
   * @param {string} path
   * @returns {boolean}
   */
  strictTrue(path) {
    return this.get(path) === true;
  }

  /**
   * The whole tree (a copy).
   * @returns {Record<string, unknown>}
   */
  all() {
    return /** @type {Record<string, unknown>} */ (copyValue(this.#values));
  }

  /**
   * Saves a non-secret setting (admin panel). Value is stored as JSON.
   * @param {string} path
   * @param {unknown} value
   * @returns {Promise<void>}
   * @throws {InvalidArgumentError} for keys.* / secret.* paths and unsafe path segments
   */
  async save(path, value) {
    if (reserved(path)) {
      throw new InvalidArgumentError('Yuzu: API keys and secrets are not plain settings');
    }
    assertSafePath(path);
    const json = phpJsonEncode(value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    await this.#store.saveSetting(path, json === false ? '' : json);
    if (!this.hostSets(path)) {
      this.#values = /** @type {Record<string, unknown>} */ (setPath(this.#values, path, value, true));
    }
  }

  /**
   * Saves one credential (e.g. provider "groq", field "key"), encrypted. Empty value removes it.
   * @param {string} provider
   * @param {string} field
   * @param {string} value
   * @returns {Promise<void>}
   */
  async saveKey(provider, field, value) {
    const name = 'keys.' + provider + '.' + field;
    value = phpTrim(value);
    if (value === '') {
      await this.#store.deleteSetting(name);
      return;
    }
    await this.#store.saveSetting(name, await this.#crypto.encrypt(value, name), true);
  }

  /**
   * What the host passed in code ("config" option), as a copy; the admin panel shows these paths
   * read-only.
   * @returns {Record<string, unknown>}
   */
  hostConfig() {
    return /** @type {Record<string, unknown>} */ (copyValue(this.#hostConfig));
  }

  /**
   * True when the host config sets this dotted path.
   * @param {string} path
   * @returns {boolean}
   */
  hostSets(path) {
    return lookup(this.#hostConfig, path).found;
  }

  /**
   * One credential and where it comes from: env, host, panel or none.
   * The value is for server-side use only: never send it to a browser.
   * @param {string} provider
   * @param {string} field
   * @param {Map<string, SettingsRow>|null} [stored] store.settings(), when the caller has it already
   * @returns {Promise<Credential>}
   */
  async credential(provider, field, stored = null) {
    const env = this.#env[
      'YUZU_' + asciiUpper(provider.replace(/[^A-Za-z0-9]+/gu, '_')) + '_' + asciiUpper(field)
    ];
    if (typeof env === 'string' && phpTrim(env) !== '') {
      return { source: 'env', value: phpTrim(env) };
    }
    const host = own(own(this.#hostKeys, provider), field);
    if (typeof host === 'string' && phpTrim(host) !== '') {
      return { source: 'host', value: phpTrim(host) };
    }
    stored ??= await this.#store.settings();
    const name = 'keys.' + provider + '.' + field;
    const row = stored.get(name);
    if (row !== undefined && row !== null) {
      const value = await this.#crypto.decrypt(row.value, name);
      if (typeof value === 'string' && phpTrim(value) !== '') {
        return { source: 'panel', value: phpTrim(value) };
      }
    }
    return { source: 'none', value: null };
  }

  /**
   * Credentials per provider, from env > host option > admin panel. Fields must match
   * ^[a-z_]{1,20}$; provider and field names `__proto__`, `constructor` and `prototype` are
   * skipped (spec 19 item 35).
   * @param {ProviderFields} providers provider names (fields key and account, as in v0.1), or
   *   provider => credential fields (Catalog.providerFields())
   * @returns {Promise<Record<string, Record<string, string>>>}
   */
  async credentials(providers) {
    const stored = await this.#store.settings();
    /** @type {Map<string, unknown>} */
    const fieldsOf = new Map();
    if (phpIsList(providers)) {
      for (const p of entries(providers).map(([, v]) => v)) {
        fieldsOf.set(phpString(p), ['key', 'account']);
      }
    } else {
      for (const [p, fields] of entries(providers)) {
        fieldsOf.set(p, fields);
      }
    }
    /** @type {Record<string, Record<string, string>>} */
    const out = {};
    for (const [provider, fields] of fieldsOf) {
      if (!safeKey(provider)) {
        continue;
      }
      for (const f of arrayCast(fields)) {
        const field = phpString(f);
        // PHP's $ also matches before a final "\n" (spec 3.2)
        if (!/^[a-z_]{1,20}\n?$/u.test(field) || !safeKey(field)) {
          continue;
        }
        const value = (await this.credential(provider, field, stored)).value;
        if (value !== null) {
          out[provider] ??= {};
          out[provider][field] = value;
        }
      }
    }
    return out;
  }

  /**
   * Legacy hard off: the host config sets `allow_paid` to anything but true, or it reads as a
   * real false from any layer (spec/v0.2.md 2.1). `allow_paid: true` does nothing on its own.
   * @returns {boolean}
   */
  paidLocked() {
    if (this.hostSets('allow_paid') && this.get('allow_paid') !== true) {
      return true;
    }
    return this.get('allow_paid') === false;
  }

  /**
   * The effective AI mode: `ai.mode` when it is a known mode, else free_only; always free_only
   * while paidLocked(). Whether paid calls may actually run is BudgetGate.paidAllowed()'s call.
   * @returns {string}
   */
  aiMode() {
    const mode = this.get('ai.mode', 'free_only');
    if (this.paidLocked() || typeof mode !== 'string' || !Settings.AI_MODES.includes(mode)) {
      return 'free_only';
    }
    return mode;
  }

  /**
   * PHP Settings::merge(): `over` into `base`, recursively where both sides are associative
   * (non-list) arrays; anything else (lists, scalars, an empty array on either side) replaces.
   * Returns a new tree; neither argument is changed. `__proto__`, `constructor` and `prototype`
   * keys of `over` are skipped.
   * @param {PhpArray} base
   * @param {PhpArray|Map<string, unknown>} over
   * @returns {PhpArray}
   */
  static merge(base, over) {
    const copy = copyValue(base);
    if (!isArr(copy)) {
      throw new TypeError('Settings.merge(): base must be an array or a plain object');
    }
    return mergeOwned(copy, over);
  }
}

// ---------------------------------------------------------------------------------------------
// PHP array helpers over the tree's JS shapes
// ---------------------------------------------------------------------------------------------

/**
 * PHP is_array() for the tree: an array or a plain object.
 * @param {unknown} x
 * @returns {x is PhpArray}
 */
function isArr(x) {
  return Array.isArray(x) || isPlainObject(x);
}

/**
 * True for an empty PHP array ([] or {}).
 * @param {PhpArray} x
 * @returns {boolean}
 */
function isEmptyArr(x) {
  return Array.isArray(x) ? x.length === 0 : Object.keys(x).length === 0;
}

/**
 * The list index a PHP key names ("0", "12"; not "01" or "-1"), or -1.
 * @param {string} key
 * @returns {number}
 */
function indexOf(key) {
  return /^(?:0|[1-9][0-9]{0,14})$/u.test(key) ? Number(key) : -1;
}

/**
 * Key/value pairs of an array, plain object or Map (keys as strings).
 * @param {unknown} x
 * @returns {Array<[string, unknown]>}
 */
function entries(x) {
  if (Array.isArray(x)) {
    return x.map((v, i) => [String(i), v]);
  }
  if (x instanceof Map) {
    return [...x].map(([k, v]) => [String(k), v]);
  }
  if (x !== null && typeof x === 'object') {
    return Object.entries(x);
  }
  return [];
}

/**
 * PHP (array) cast, values only: an array gives its values, null nothing, a scalar [scalar].
 * @param {unknown} x
 * @returns {unknown[]}
 */
function arrayCast(x) {
  if (x === null || x === undefined) {
    return [];
  }
  if (Array.isArray(x) || x instanceof Map || isPlainObject(x)) {
    return entries(x).map(([, v]) => v);
  }
  return [x];
}

/**
 * array_key_exists($key, $node) for an array or plain object, and the value.
 * @param {unknown} node
 * @param {string} key
 * @returns {{ found: boolean, value: unknown }}
 */
function child(node, key) {
  if (Array.isArray(node)) {
    const i = indexOf(key);
    return i >= 0 && i < node.length ? { found: true, value: node[i] } : { found: false, value: undefined };
  }
  if (isPlainObject(node) && Object.hasOwn(/** @type {object} */ (node), key)) {
    return { found: true, value: /** @type {Record<string, unknown>} */ (node)[key] };
  }
  return { found: false, value: undefined };
}

/**
 * Own property of a plain object or Map entry, else undefined (never inherited ones).
 * @param {unknown} x
 * @param {string} key
 * @returns {unknown}
 */
function own(x, key) {
  if (x instanceof Map) {
    return x.get(key);
  }
  if (x !== null && typeof x === 'object' && !Array.isArray(x) && Object.hasOwn(x, key)) {
    return /** @type {Record<string, unknown>} */ (x)[key];
  }
  return undefined;
}

/**
 * Walks a dotted path as Settings::get()/hostSets() do.
 * @param {unknown} tree
 * @param {string} path
 * @returns {{ found: boolean, value: unknown }}
 */
function lookup(tree, path) {
  let node = tree;
  for (const part of path.split('.')) {
    const next = child(node, part);
    if (!next.found) {
      return next;
    }
    node = next.value;
  }
  return { found: true, value: node };
}

/**
 * A list turned into the equivalent plain object (keys "0", "1", …).
 * @param {PhpArray} x
 * @returns {Record<string, unknown>}
 */
function toObject(x) {
  if (!Array.isArray(x)) {
    return x;
  }
  /** @type {Record<string, unknown>} */
  const out = {};
  x.forEach((v, i) => {
    out[String(i)] = v;
  });
  return out;
}

/**
 * $node[$key] = $value on an owned array or plain object; returns the node (a list becomes a
 * plain object when the key is not its next or an existing index, as in PHP).
 * @param {PhpArray} node
 * @param {string} key a safe key
 * @param {unknown} value
 * @returns {PhpArray}
 */
function assign(node, key, value) {
  if (Array.isArray(node)) {
    const i = indexOf(key);
    if (i >= 0 && i <= node.length) {
      node[i] = value;
      return node;
    }
    node = toObject(node);
  }
  node[key] = value;
  return node;
}

/**
 * Deep copy of a settings value: arrays and plain objects are copied (Maps become plain objects),
 * unsafe keys dropped; anything else is returned as is.
 * @param {unknown} x
 * @returns {unknown}
 */
function copyValue(x) {
  if (Array.isArray(x)) {
    return x.map(copyValue);
  }
  if (isPlainObject(x) || x instanceof Map) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of entries(x)) {
      if (safeKey(k)) {
        out[k] = copyValue(v);
      }
    }
    return out;
  }
  return x;
}

/**
 * Settings::merge() on a tree this module owns (changed in place where possible).
 * @param {PhpArray} base
 * @param {unknown} over
 * @returns {PhpArray}
 */
function mergeOwned(base, over) {
  for (const [k, v] of entries(over)) {
    if (!safeKey(k)) {
      continue;
    }
    const b = child(base, k).value;
    if (isArr(v) && b !== null && b !== undefined && isArr(b) && !phpIsList(v) && !phpIsList(b)) {
      base = assign(base, k, mergeOwned(b, v));
    } else {
      base = assign(base, k, copyValue(v));
    }
  }
  return base;
}

/** Names kept out of the settings tree: API keys (keys.*) and admin secrets (secret.*). @param {string} name */
function reserved(name) {
  return name.startsWith('keys.') || name.startsWith('secret.') || name === 'keys' || name === 'secret';
}

/** False when a dotted path has a `__proto__`, `constructor` or `prototype` segment. @param {string} path */
function safePath(path) {
  return path.split('.').every((part) => safeKey(part));
}

/** @param {string} path */
function assertSafePath(path) {
  if (!safePath(path)) {
    throw new InvalidArgumentError('Yuzu: unknown setting path');
  }
}

/**
 * json_decode($s, true) plus the json_last_error() === JSON_ERROR_NONE check: a valid "null" is ok.
 * @param {string} s
 * @returns {{ ok: boolean, value: unknown }}
 */
function jsonDecode(s) {
  if (/^[ \t\n\r]*null[ \t\n\r]*$/u.test(s)) {
    return { ok: true, value: null };
  }
  const value = phpJsonDecode(s);
  return { ok: value !== null, value };
}

/**
 * Settings::setPath() on the owned tree: returns the (possibly replaced) tree. With `merge`, an
 * associative array is merged into what is already there, so saving one group (e.g. "limits")
 * keeps the defaults it doesn't mention.
 * @param {PhpArray} values
 * @param {string} path
 * @param {unknown} value
 * @param {boolean} [merge]
 * @returns {PhpArray}
 */
function setPath(values, path, value, merge = false) {
  assertSafePath(path);
  return setIn(values, path.split('.'), 0, value, merge);
}

/**
 * @param {PhpArray} node
 * @param {string[]} parts
 * @param {number} i
 * @param {unknown} value
 * @param {boolean} merge
 * @returns {PhpArray}
 */
function setIn(node, parts, i, value, merge) {
  // PHP: if (!isset($node[$part]) || !is_array($node[$part])) $node[$part] = [];
  const current = child(node, parts[i]).value;
  /** @type {PhpArray} */
  let next = current !== null && current !== undefined && isArr(current) ? current : [];
  if (i + 1 < parts.length) {
    next = setIn(next, parts, i + 1, value, merge);
    return assign(node, parts[i], next);
  }
  if (merge && isArr(value) && !isEmptyArr(value) && !phpIsList(value) && (isEmptyArr(next) || !phpIsList(next))) {
    return assign(node, parts[i], mergeOwned(next, value));
  }
  return assign(node, parts[i], copyValue(value));
}

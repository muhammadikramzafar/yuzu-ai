// @ts-check
/**
 * Port of Packs\Packs: business-type packs (synced copies of spec/packs/*.json): extra prompt
 * rules, starter questions, lead form fields and search synonyms. Packs are normalised, so a
 * malformed entry is dropped instead of breaking the chat.
 *
 * Node differences (spec/v0.3.md 5.3): resources can't be listed, so `Packs.load(resources)`
 * reads the bundled files named in `Packs.FILES` (a test keeps it equal to spec/packs/), once per
 * resources object. Hosts pass their own packs as parsed data: `new Packs([pack, …])` (the `packs`
 * option, which replaces PHP's `packs_dir`).
 */

import { mbStrlen, phpArrayUnique, phpTrim } from '../support/php.js';

/** @typedef {import('../runtime/runtime.js').Resources} Resources */

/** @typedef {{ en: string, ar: string }} Label */

/**
 * @typedef {object} LeadField
 * @property {string} id
 * @property {'choice'|'text'} type
 * @property {boolean} required
 * @property {Label} label
 * @property {number} [max]                               text fields
 * @property {{ value: string, label: Label }[]} [options] choice fields
 */

/**
 * @typedef {object} Pack
 * @property {string} id
 * @property {Label} label
 * @property {string} topics
 * @property {string} prompt
 * @property {{ en: string[], ar: string[] }} starters
 * @property {LeadField[]} lead_fields
 * @property {string[][]} synonyms
 */

const MAX_LEAD_FIELDS = 6;

/** @type {WeakMap<Resources, Promise<Packs>>} */
const LOADED = new WeakMap();

export class Packs {
  static DEFAULT = 'general';

  /** The bundled pack files (resources/packs/<name>.json). @type {readonly string[]} */
  static FILES = Object.freeze(['ecommerce', 'general', 'real_estate']);

  /**
   * @param {readonly unknown[]} [packs] parsed pack data; each is normalised, invalid ones are dropped
   * @param {readonly (string|null)[]} [names] file names (without .json) of each pack: a pack whose id
   *   differs from its file name is dropped, as in PHP; null = no file name check
   */
  constructor(packs = [], names = []) {
    /** @type {Map<string, Pack>} */
    const byId = new Map();
    packs.forEach((data, i) => {
      if (data === null || typeof data !== 'object') {
        return;
      }
      const pack = Packs.normalise(/** @type {Record<string, unknown>} */ (data));
      const name = names[i] ?? null;
      if (pack !== null && (name === null || pack.id === name)) {
        byId.set(pack.id, pack);
      }
    });
    if (!byId.has(Packs.DEFAULT)) {
      byId.set(Packs.DEFAULT, /** @type {Pack} */ (Packs.normalise({ id: Packs.DEFAULT, label: { en: 'General', ar: 'عام' } })));
    }
    // "general" first, then by id (PHP: [$a !== DEFAULT, $a] <=> [...], ids are [a-z_] only)
    const ids = [...byId.keys()].sort((a, b) => {
      const da = a !== Packs.DEFAULT ? 1 : 0;
      const db = b !== Packs.DEFAULT ? 1 : 0;
      return da !== db ? da - db : (a < b ? -1 : a > b ? 1 : 0);
    });
    /** @private @readonly @type {Map<string, Pack>} */
    this.packs = new Map(ids.map((id) => [id, deepFreeze(/** @type {Pack} */ (byId.get(id)))]));
  }

  /**
   * The bundled packs, read once per resources object. A file that is missing or not JSON is
   * skipped, as PHP skips it.
   * @param {Resources} resources runtime.resources
   * @returns {Promise<Packs>}
   */
  static load(resources) {
    let p = LOADED.get(resources);
    if (p === undefined) {
      p = (async () => {
        /** @type {unknown[]} */
        const list = [];
        /** @type {string[]} */
        const names = [];
        for (const name of Packs.FILES) {
          const text = await resources.text('packs/' + name + '.json');
          if (text === null) {
            continue;
          }
          try {
            list.push(JSON.parse(text));
            names.push(name);
          } catch {
            // not JSON: skipped
          }
        }
        return new Packs(list, names);
      })();
      p.catch(() => LOADED.delete(resources));
      LOADED.set(resources, p);
    }
    return p;
  }

  /**
   * id => pack, "general" first.
   * @returns {Map<string, Pack>}
   */
  all() {
    return new Map(this.packs);
  }

  /** @returns {string[]} */
  ids() {
    return [...this.packs.keys()];
  }

  /**
   * @param {string} id
   * @returns {boolean}
   */
  has(id) {
    return this.packs.has(id);
  }

  /**
   * The pack, or the general one when id is unknown.
   * @param {string} id
   * @returns {Pack}
   */
  get(id) {
    return this.packs.get(id) ?? /** @type {Pack} */ (this.packs.get(Packs.DEFAULT));
  }

  /**
   * @param {Record<string, unknown>} d
   * @returns {Pack|null}
   */
  static normalise(d) {
    const id = field(d, 'id');
    if (typeof id !== 'string' || !/^[a-z_]{1,32}$/u.test(id)) {
      return null;
    }
    /** @type {{ en: string[], ar: string[] }} */
    const starters = { en: [], ar: [] };
    for (const lang of /** @type {const} */ (['en', 'ar'])) {
      for (const s of arrayCast(field(field(d, 'starters'), lang))) {
        if (typeof s === 'string' && phpTrim(s) !== '' && mbStrlen(s) <= 80 && starters[lang].length < 4) {
          starters[lang].push(phpTrim(s));
        }
      }
    }
    /** @type {LeadField[]} */
    const fields = [];
    const seen = new Set(['name', 'phone', 'email', 'message']);
    for (const f of arrayCast(field(d, 'lead_fields'))) {
      const leadField = f !== null && typeof f === 'object' ? leadFieldOf(/** @type {Record<string, unknown>} */ (f)) : null;
      if (leadField !== null && !seen.has(leadField.id) && fields.length < MAX_LEAD_FIELDS) {
        seen.add(leadField.id);
        fields.push(leadField);
      }
    }
    /** @type {string[][]} */
    const synonyms = [];
    for (const group of arrayCast(field(d, 'synonyms'))) {
      if (group === null || typeof group !== 'object') {
        continue;
      }
      const terms = phpArrayUnique(arrayCast(group)
        .map((t) => (typeof t === 'string' ? phpTrim(t.toLowerCase()) : ''))
        .filter((t) => t !== '' && mbStrlen(t) <= 80));
      if (terms.length >= 2) {
        synonyms.push(terms);
      }
    }
    const topics = field(d, 'topics');
    const prompt = field(d, 'prompt');
    return {
      id,
      label: labelOf(field(d, 'label'), id),
      topics: typeof topics === 'string' ? phpTrim(topics) : '',
      prompt: typeof prompt === 'string' ? phpTrim(prompt) : '',
      starters,
      lead_fields: fields,
      synonyms,
    };
  }
}

/**
 * @param {Record<string, unknown>} f
 * @returns {LeadField|null}
 */
function leadFieldOf(f) {
  const id = field(f, 'id');
  const type = field(f, 'type');
  if (typeof id !== 'string' || !/^[a-z_]{1,32}$/u.test(id) || (type !== 'choice' && type !== 'text')) {
    return null;
  }
  /** @type {LeadField} */
  const out = { id, type, required: field(f, 'required') === true, label: labelOf(field(f, 'label'), id) };
  if (type === 'text') {
    const max = field(f, 'max') ?? 80;
    // is_int(): a JSON 80.0 is a PHP float, but JavaScript can't tell it from 80 (spec/v0.3-notes/N4.md)
    out.max = Number.isInteger(max) && /** @type {number} */ (max) >= 1 && /** @type {number} */ (max) <= 500 ? /** @type {number} */ (max) : 80;
    return out;
  }
  /** @type {{ value: string, label: Label }[]} */
  const options = [];
  for (const o of arrayCast(field(f, 'options'))) {
    const value = o !== null && typeof o === 'object' ? field(o, 'value') : null;
    if (typeof value === 'string' && value !== '' && mbStrlen(value) <= 40) {
      options.push({ value, label: labelOf(field(o, 'label'), value) });
    }
  }
  if (options.length === 0) {
    return null;
  }
  out.options = options;
  return out;
}

/**
 * @param {unknown} label
 * @param {string} fallback
 * @returns {Label}
 */
function labelOf(label, fallback) {
  const en0 = field(label, 'en');
  const ar0 = field(label, 'ar');
  const en = typeof en0 === 'string' && en0 !== '' ? en0 : fallback;
  const ar = typeof ar0 === 'string' && ar0 !== '' ? ar0 : en;
  return { en, ar };
}

/**
 * $x[$k] ?? null on decoded JSON (own keys only; strings are not indexed by name).
 * @param {unknown} x
 * @param {string} k
 * @returns {unknown}
 */
function field(x, k) {
  return x !== null && typeof x === 'object' && Object.hasOwn(x, k) ? /** @type {Record<string, unknown>} */ (x)[k] : null;
}

/**
 * PHP's (array) cast as a list of values (null → [], object → values, scalar → [scalar]).
 * @param {unknown} x
 * @returns {unknown[]}
 */
function arrayCast(x) {
  if (x === null || x === undefined) {
    return [];
  }
  if (Array.isArray(x)) {
    return x;
  }
  return typeof x === 'object' ? Object.values(x) : [x];
}

/**
 * @template T
 * @param {T} o
 * @returns {T}
 */
function deepFreeze(o) {
  if (o !== null && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) {
      deepFreeze(v);
    }
  }
  return o;
}

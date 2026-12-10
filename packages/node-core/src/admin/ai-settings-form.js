// @ts-check
/**
 * Port of Yuzu\Admin\AiSettingsForm (packages/php-core/src/Admin/AiSettingsForm.php).
 *
 * AI mode, budget, plans, owner prices, custom endpoint, visitor country and the chain
 * (spec/v0.2.md 2.1, 3.1, 3.4, 4.2, 6). These paths are never part of PUT api/settings; this
 * form is the only panel route to them. Everything is validated before anything is saved.
 *
 * Paths in requests, errors and locked() are the API's: mode, budget.monthly_usd,
 * budget.notify_email, plans.<provider>, prices, custom.label, custom.self_hosted,
 * geo.trust_cloudflare, chain.
 *
 * JavaScript-specific rules:
 * - `clean`, `errors` and the prices maps are null-prototype objects (spec/v0.3.md 19, item 35);
 *   `__proto__`, `constructor` and `prototype` keys are unknown paths, providers or slots.
 * - PHP is_int()/is_float(): any JSON number (typeof 'number').
 * - Time: save() stamps {meta} ai_confirmed_at with the `now` option (epoch ms; runtime.now),
 *   default Date.now. Store keeps its clock private, so the form takes its own.
 */

import { Settings } from '../config/settings.js';
import { Catalog } from '../providers/catalog.js';
import { Text } from '../support/text.js';
import { phpValidateEmail } from '../support/email.js';
import { phpJsonEncode } from '../support/json.js';
import {
  PCRE,
  isPlainObject,
  mbStrlen,
  phpExplode,
  phpFloat,
  phpIsList,
  phpIsNumeric,
  phpRound,
  phpString,
  phpTrim,
  utcStamp,
} from '../support/php.js';

/** @typedef {import('../ai/budget.js').Budget} Budget */
/** @typedef {import('../store/store.js').Store} Store */
/** @typedef {{ provider: string, model: string, enabled: boolean }} ChainItem */
/** @typedef {{ chain: ChainItem[], errors: Record<string, string>, warnings: string[] }} ChainCheck */
/** @typedef {{ input: number, output: number }} OwnerPrice */

/** API path => settings path */
const PATHS = /** @type {Map<string, string>} */ (new Map([
  ['mode', 'ai.mode'],
  ['budget.monthly_usd', 'ai.budget.monthly_usd'],
  ['budget.notify_email', 'ai.budget.notify_email'],
  ['prices', 'ai.prices'],
  ['custom.label', 'ai.custom.label'],
  ['custom.self_hosted', 'ai.custom.self_hosted'],
  ['geo.trust_cloudflare', 'geo.trust_cloudflare'],
]));

/** Sub-keys of the grouped paths. */
const GROUPS = /** @type {Map<string, string[]>} */ (new Map([
  ['budget', ['monthly_usd', 'notify_email']],
  ['custom', ['label', 'self_hosted']],
  ['geo', ['trust_cloudflare']],
]));

// '/\s+/u'
const U_SPACES = new RegExp(PCRE.U_SPACE + '+', 'gu');
// '/[\r\n,;]/'
const EMAIL_SEPARATORS = /[\r\n,;]/u;

/** @typedef {(v: unknown) => [unknown, string|null]} Check a value and its error (null = valid) */

export class AiSettingsForm {
  static MAX_BUDGET = 10000.0;
  static MAX_PRICES = 50;
  static MAX_CHAIN = 20;
  static LOCKED = 'Set in the site configuration; change it there.';
  static PAID_MODES = Object.freeze(['free_first', 'paid_first', 'paid_only']);

  /** @type {Settings} */
  #settings;
  /** @type {Catalog} */
  #catalog;
  /** @type {Budget|null} */
  #budget;
  /** @type {Store|null} */
  #store;
  /** @type {() => number} */
  #now;

  /**
   * @param {Settings} settings
   * @param {Catalog} catalog
   * @param {Budget|null} [budget]
   * @param {Store|null} [store]
   * @param {{ now?: () => number }} [options] now: clock in epoch ms (runtime.now), for ai_confirmed_at
   */
  constructor(settings, catalog, budget = null, store = null, { now } = {}) {
    this.#settings = settings;
    this.#catalog = catalog;
    this.#budget = budget;
    this.#store = store;
    this.#now = now ?? (() => Date.now());
  }

  /**
   * The values for GET api/ai (same keys and order as PHP; plans and prices are objects, `{}`
   * when empty).
   * @returns {Record<string, unknown>}
   */
  values() {
    /** @type {Record<string, string>} */
    const plans = Object.create(null);
    for (const p of this.planProviders()) {
      plans[p] = this.#settings.get('ai.plans.' + p) === 'paid' ? 'paid' : 'free';
    }
    return {
      mode: this.#settings.aiMode(),
      budget: {
        monthly_usd: AiSettingsForm.usd(this.#settings.get('ai.budget.monthly_usd', 0)),
        notify_email: phpString(this.#settings.get('ai.budget.notify_email', '')),
        confirmed: this.#budget?.confirmed() ?? false,
        confirmed_budget_usd: AiSettingsForm.usd(this.#settings.get('ai.paid_confirmed_budget', 0)),
        host_confirmed: this.#settings.hostSets('ai.paid_confirmed') && this.#settings.strictTrue('ai.paid_confirmed'),
      },
      plans,
      prices: toObject(this.#storedPrices()),
      custom: {
        label: phpString(this.#settings.get('ai.custom.label', 'Custom endpoint')),
        self_hosted: this.#settings.strictTrue('ai.custom.self_hosted'),
      },
      geo: { trust_cloudflare: this.#settings.strictTrue('geo.trust_cloudflare') },
    };
  }

  /**
   * API paths set by the host config (or locked by allow_paid): read-only.
   * @returns {string[]}
   */
  locked() {
    /** @type {string[]} */
    const out = [];
    if (this.#settings.paidLocked() || this.#settings.hostSets('ai.mode')) {
      out.push('mode');
    }
    for (const [api, path] of PATHS) {
      if (api !== 'mode' && this.#settings.hostSets(path)) {
        out.push(api);
      }
    }
    for (const p of this.planProviders()) {
      if (this.#settings.hostSets('ai.plans.' + p)) {
        out.push('plans.' + p);
      }
    }
    if (this.#settings.hostSets('chain')) {
      out.push('chain');
    }
    return out;
  }

  /**
   * Validates the body of PUT api/ai.
   * @param {unknown} input the request body (a plain object, or a Map to keep key order)
   * @returns {[Record<string, unknown>, Record<string, string>]} [api path => clean value, path => error]
   */
  validate(input) {
    /** @type {Record<string, unknown>} */
    const clean = Object.create(null);
    /** @type {Record<string, string>} */
    const errors = Object.create(null);
    const locked = new Set(this.locked());
    /**
     * @param {string} path
     * @param {unknown} value
     * @param {Check} check
     */
    const take = (path, value, check) => {
      if (locked.has(path)) {
        errors[path] = AiSettingsForm.LOCKED;
        return;
      }
      const [v, error] = check(value);
      if (error !== null) {
        errors[path] = error;
      } else {
        clean[path] = v;
      }
    };

    for (const [key, value] of isArr(input) ? arrEntries(input) : []) {
      switch (key) {
        case 'confirm':
          if (typeof value !== 'boolean') {
            errors.confirm = 'Choose true or false.';
          }
          break;
        case 'mode':
          take('mode', value, (v) => [
            v,
            typeof v !== 'string' || !Settings.AI_MODES.includes(v) ? 'Choose ' + Settings.AI_MODES.join(', ') + '.' : null,
          ]);
          break;
        case 'budget':
        case 'custom':
        case 'geo': {
          const allowed = /** @type {string[]} */ (GROUPS.get(key));
          if (!isArr(value) || (!isEmpty(value) && phpIsList(value))) {
            errors[key] = 'Unknown setting.';
            break;
          }
          for (const [sub, v] of arrEntries(value)) {
            const path = key + '.' + sub;
            if (!allowed.includes(sub)) {
              errors[path] = 'Unknown setting.';
              continue;
            }
            take(path, v, path === 'budget.monthly_usd'
              ? checkBudget
              : path === 'budget.notify_email'
                ? checkEmail
                : path === 'custom.label'
                  ? checkLabel
                  : checkBool);
          }
          break;
        }
        case 'plans':
          if (!isArr(value) || (!isEmpty(value) && phpIsList(value))) {
            errors.plans = 'Unknown setting.';
            break;
          }
          for (const [provider, plan] of arrEntries(value)) {
            const path = 'plans.' + provider;
            if (this.#catalog.billing(provider) !== 'plan') {
              errors[path] = 'Only providers with a free and a paid plan on the same key have this setting.';
              continue;
            }
            take(path, plan, (v) => [v, v !== 'free' && v !== 'paid' ? 'Choose free or paid.' : null]);
          }
          break;
        case 'prices': {
          if (locked.has('prices')) {
            errors.prices = AiSettingsForm.LOCKED;
            break;
          }
          const [prices, priceErrors] = this.#validatePrices(value);
          let any = false;
          for (const [k, e] of Object.entries(priceErrors)) {
            any = true;
            // $errors += $priceErrors: existing keys win
            if (!Object.hasOwn(errors, k)) {
              errors[k] = e;
            }
          }
          if (!any) {
            clean.prices = toObject(prices);
          }
          break;
        }
        default:
          errors[key] = 'Unknown setting.';
      }
    }

    // A paid mode needs a budget above 0 (3.1)
    if (Object.hasOwn(clean, 'mode') || Object.hasOwn(clean, 'budget.monthly_usd')) {
      const mode = clean.mode ?? this.#settings.aiMode();
      const budget = /** @type {number} */ (clean['budget.monthly_usd'] ?? this.#usdAt('ai.budget.monthly_usd'));
      if (AiSettingsForm.PAID_MODES.includes(/** @type {string} */ (mode)) && budget <= 0 && !Object.hasOwn(errors, 'budget.monthly_usd')) {
        errors['budget.monthly_usd'] = 'Set a monthly budget above 0 to use paid AI.';
      }
    }
    return [clean, errors];
  }

  /**
   * True when this change needs "confirm": true (3.4): moving from free_only to a paid mode, or a
   * budget above the confirmed one while a paid mode is (or becomes) active.
   * @param {Record<string, unknown>} clean from validate()
   * @returns {boolean}
   */
  needsConfirmation(clean) {
    if (!Object.hasOwn(clean, 'mode') && !Object.hasOwn(clean, 'budget.monthly_usd')) {
      return false;
    }
    const before = this.#settings.aiMode();
    const mode = clean.mode ?? before;
    if (!AiSettingsForm.PAID_MODES.includes(/** @type {string} */ (mode))) {
      return false;
    }
    if (before === 'free_only') {
      return true;
    }
    if (this.#settings.hostSets('ai.paid_confirmed') && this.#settings.strictTrue('ai.paid_confirmed')) {
      return false;
    }
    const budget = /** @type {number} */ (clean['budget.monthly_usd'] ?? this.#usdAt('ai.budget.monthly_usd'));
    return !this.#settings.strictTrue('ai.paid_confirmed')
      || micros(budget) > micros(this.#usdAt('ai.paid_confirmed_budget'));
  }

  /**
   * Writes the clean values; with `confirm` (and a paid mode) stores the confirmation for the new
   * budget. Moving to free_only clears it. A budget increase (or a confirmation) reopens a
   * stopped month.
   * @param {Record<string, unknown>} clean from validate()
   * @param {boolean} confirm
   * @returns {Promise<void>}
   */
  async save(clean, confirm) {
    const oldBudget = this.#usdAt('ai.budget.monthly_usd');
    for (const [path, value] of Object.entries(clean)) {
      if (path.startsWith('plans.')) {
        await this.#write('ai.' + path, value);
      } else if (path === 'prices') {
        const current = arrEntries(this.#settings.get('ai.prices', []));
        const next = isArr(value) ? new Set(arrEntries(value).map(([k]) => k)) : new Set();
        if (current.some(([k]) => !next.has(k))) {
          // Settings.save() merges maps in memory: clear first so removed entries go too
          await this.#settings.save('ai.prices', []);
        }
        await this.#write('ai.prices', value);
      } else {
        const target = PATHS.get(path);
        if (target !== undefined) {
          await this.#write(target, value);
        }
      }
    }

    const mode = this.#settings.aiMode();
    if ((clean.mode ?? null) === 'free_only') {
      await this.#write('ai.paid_confirmed', false);
    } else if (confirm && AiSettingsForm.PAID_MODES.includes(mode)) {
      await this.#write('ai.paid_confirmed', true);
      await this.#write('ai.paid_confirmed_budget', this.#usdAt('ai.budget.monthly_usd'));
      await this.#store?.setMeta('ai_confirmed_at', utcStamp(Math.floor(this.#now() / 1000)));
    }

    const newBudget = this.#usdAt('ai.budget.monthly_usd');
    if (newBudget > oldBudget || confirm) {
      await this.#budget?.reopen();
    }
  }

  /**
   * Chain rules (2.1): a list of at most 20 {provider, model, enabled?}, known providers, valid
   * model ids, unique slots. Entries that classify as refused are kept with a warning.
   * @param {unknown} chain
   * @returns {ChainCheck}
   */
  validateChain(chain) {
    /** @type {ChainCheck} */
    const out = { chain: [], errors: Object.create(null), warnings: [] };
    if (this.#settings.hostSets('chain')) {
      out.errors.chain = AiSettingsForm.LOCKED;
      return out;
    }
    if (!isArr(chain) || (!isEmpty(chain) && !phpIsList(chain))) {
      out.errors.chain = 'Send the AI order as a list.';
      return out;
    }
    const entries = arrEntries(chain);
    if (entries.length > AiSettingsForm.MAX_CHAIN) {
      out.errors.chain = 'Use at most ' + AiSettingsForm.MAX_CHAIN + ' models.';
      return out;
    }
    const plans = new Map(arrEntries(this.#settings.get('ai.plans', [])));
    const selfHosted = this.#settings.strictTrue('ai.custom.self_hosted');
    /** @type {Set<string>} */
    const seen = new Set();
    for (const [i, entry] of entries) {
      const at = 'chain.' + i;
      if (!isArr(entry) || (phpIsList(entry) && !isEmpty(entry))) {
        out.errors[at] = 'Each entry needs a provider and a model.';
        continue;
      }
      const fields = new Map(arrEntries(entry));
      for (const k of fields.keys()) {
        if (k !== 'provider' && k !== 'model' && k !== 'enabled') {
          out.errors[at + '.' + k] = 'Unknown field.';
        }
      }
      const provider = fields.get('provider') ?? null;
      const model = fields.get('model') ?? null;
      if (typeof provider !== 'string' || this.#catalog.provider(provider) === null) {
        out.errors[at + '.provider'] = 'Unknown provider.';
        continue;
      }
      if (typeof model !== 'string' || !Catalog.MODEL_ID.test(model)) {
        out.errors[at + '.model'] = 'Model ids use letters, digits and . _ : / @ - (at most 120).';
        continue;
      }
      if (fields.has('enabled') && typeof fields.get('enabled') !== 'boolean') {
        out.errors[at + '.enabled'] = 'Choose on or off.';
        continue;
      }
      const slot = provider + ':' + model;
      if (seen.has(slot)) {
        out.errors[at + '.model'] = 'This model is already in the list.';
        continue;
      }
      seen.add(slot);
      if (this.#catalog.classify(provider, model, plans, selfHosted) === 'refused') {
        out.warnings.push(slot + ': Not known to be free on the free plan: it will be skipped');
      }
      out.chain.push({ provider, model, enabled: (fields.get('enabled') ?? true) === true });
    }
    return out;
  }

  /**
   * Providers with billing "plan".
   * @returns {string[]}
   */
  planProviders() {
    return Object.keys(this.#catalog.providers()).filter((name) => this.#catalog.billing(name) === 'plan');
  }

  /**
   * A stored USD amount as a number (0 when not a finite number above 0), rounded to 6 places.
   * @param {unknown} v
   * @returns {number}
   */
  static usd(v) {
    if (typeof v === 'string' && phpIsNumeric(phpTrim(v))) {
      v = phpFloat(phpTrim(v));
    }
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? phpRound(v, 6) : 0;
  }

  // ------------------------------------------------------------------ internals

  /**
   * usd() of a setting (fallback 0).
   * @param {string} path
   * @returns {number}
   */
  #usdAt(path) {
    return AiSettingsForm.usd(this.#settings.get(path, 0));
  }

  /**
   * The valid stored owner prices: "provider:model" => {input, output}, in stored order.
   * @returns {Map<string, OwnerPrice>}
   */
  #storedPrices() {
    /** @type {Map<string, OwnerPrice>} */
    const prices = new Map();
    for (const [slot, p] of arrEntries(this.#settings.get('ai.prices', []))) {
      const read = Catalog.readPrice(p);
      if (read !== null) {
        prices.set(slot, { input: read[0], output: read[1] });
      }
    }
    return prices;
  }

  /**
   * Merges changes into ai.prices: "provider:model" => {input, output} (0-1000, at most 4
   * decimals) or null to remove; at most 50 entries in all.
   * @param {unknown} value
   * @returns {[Map<string, OwnerPrice>, Record<string, string>]}
   */
  #validatePrices(value) {
    /** @type {Record<string, string>} */
    const errors = Object.create(null);
    if (!isArr(value) || (!isEmpty(value) && phpIsList(value))) {
      errors.prices = 'Send prices as "provider:model": {input, output}.';
      return [new Map(), errors];
    }
    const prices = this.#storedPrices();
    for (const [slot, price] of arrEntries(value)) {
      const at = 'prices.' + slot;
      const parts = phpExplode(':', slot, 2);
      if (parts.length !== 2 || this.#catalog.provider(parts[0]) === null || !Catalog.MODEL_ID.test(parts[1])) {
        errors[at] = 'Use a known provider and a model id, like "azure:my-deployment".';
        continue;
      }
      if (price === null) {
        prices.delete(slot);
        continue;
      }
      if (!isArr(price) || arrEntries(price).some(([k]) => k !== 'input' && k !== 'output')) {
        errors[at] = 'Enter an input and an output price.';
        continue;
      }
      const fields = new Map(arrEntries(price));
      /** @type {Record<string, number>} */
      const clean = {};
      for (const k of ['input', 'output']) {
        /** @type {unknown} */
        let v = fields.get(k) ?? null;
        if (typeof v === 'string' && phpIsNumeric(phpTrim(v))) {
          v = phpFloat(phpTrim(v));
        }
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > Catalog.MAX_PRICE || !decimals(v, 4)) {
          errors[at + '.' + k] = 'Enter US$ per 1M tokens, from 0 to 1000 (at most 4 decimals).';
          continue;
        }
        clean[k] = phpRound(v, 4);
      }
      if (Object.keys(clean).length === 2) {
        prices.set(slot, { input: clean.input, output: clean.output });
      }
    }
    if (Object.keys(errors).length === 0 && prices.size > AiSettingsForm.MAX_PRICES) {
      errors.prices = 'Use at most ' + AiSettingsForm.MAX_PRICES + ' prices.';
    }
    return [prices, errors];
  }

  /**
   * Saves a setting when its JSON differs from the current value.
   * @param {string} path
   * @param {unknown} value
   * @returns {Promise<void>}
   */
  async #write(path, value) {
    if (phpJsonEncode(this.#settings.get(path)) !== phpJsonEncode(value)) {
      await this.#settings.save(path, value);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Checks: [clean value, error or null]
// ---------------------------------------------------------------------------------------------

/** @type {Check} */
function checkBudget(v) {
  // A JSON number only (spec/admin-api.md): the panel sends one; "5" is refused
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > AiSettingsForm.MAX_BUDGET || !decimals(v, 2)) {
    return [v, 'Enter US$ from 0 to 10000 (at most 2 decimals).'];
  }
  return [phpRound(v, 2), null];
}

/** @type {Check} */
function checkEmail(v) {
  const s = typeof v === 'string' ? phpTrim(v) : null;
  if (s === null || (s !== '' && (mbStrlen(s) > 190 || phpValidateEmail(s) === null || EMAIL_SEPARATORS.test(s)))) {
    return [s, 'Enter one email address, like owner@example.com, or leave it empty.'];
  }
  return [s, null];
}

/** @type {Check} */
function checkLabel(v) {
  const s = typeof v === 'string' ? phpTrim(Text.clean(v).replace(U_SPACES, ' ')) : '';
  if (s === '' || mbStrlen(s) > 40) {
    return [s, 'Enter 1 to 40 characters.'];
  }
  return [s, null];
}

/** @type {Check} */
function checkBool(v) {
  return [v, typeof v === 'boolean' ? null : 'Choose on or off.'];
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/**
 * At most `places` decimals (within 1e-6 after scaling).
 * @param {number} v
 * @param {number} places
 * @returns {boolean}
 */
function decimals(v, places) {
  const scaled = v * 10 ** places;
  return Math.abs(scaled - phpRound(scaled)) < 1e-6;
}

/**
 * (int) round($usd * 1_000_000)
 * @param {number} usd
 * @returns {number}
 */
function micros(usd) {
  return Math.trunc(phpRound(usd * 1_000_000));
}

/**
 * A Map of prices as a null-prototype object (slots contain ":", so the order is kept).
 * @param {Map<string, OwnerPrice>} map
 * @returns {Record<string, OwnerPrice>}
 */
function toObject(map) {
  /** @type {Record<string, OwnerPrice>} */
  const out = Object.create(null);
  for (const [k, v] of map) {
    out[k] = v;
  }
  return out;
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
 * (array) $x then foreach ($x as $k => $v), keys as strings: null → none, a scalar → ["0", x].
 * @param {unknown} x
 * @returns {Array<[string, unknown]>}
 */
function arrEntries(x) {
  if (x === null || x === undefined) {
    return [];
  }
  if (Array.isArray(x)) {
    return x.map((v, i) => [String(i), v]);
  }
  if (x instanceof Map) {
    return [...x.entries()].map(([k, v]) => [String(k), v]);
  }
  if (isPlainObject(x)) {
    return Object.entries(x);
  }
  return [['0', x]];
}

/**
 * True for an empty PHP array.
 * @param {unknown[]|Record<string, unknown>|Map<unknown, unknown>} x
 * @returns {boolean}
 */
function isEmpty(x) {
  return arrEntries(x).length === 0;
}

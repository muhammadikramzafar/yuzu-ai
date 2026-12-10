// @ts-check
/**
 * Port of Providers\Catalog: the provider list from providers.json (a synced copy of
 * spec/providers.json), and the free-only guard: a model is only classed free when the catalog
 * lists it as free on a provider and plan that allow it. Everything else is paid (called only
 * under a budget hold) or refused. `classify()`, `price()`, `entries()` and their skip reasons are
 * pinned by spec/fixtures/core.json (`free_guard`, `classify`, `price`).
 *
 * Node differences: the catalog is built from parsed data (`new Catalog(data)`, or
 * `Catalog.load(resources)`, parsed once per resources object); its data is a frozen deep copy, so
 * a cached catalog can be shared by every request of an isolate. `baseUrl()`, `entries()` and
 * `build()` are async, because checking a custom endpoint resolves its host.
 */

import { ChainEntry } from '../ai/chain-entry.js';
import { Price } from '../ai/price.js';
import { PCRE, asciiUpper, phpBool, phpFloat, phpIsNumeric, phpRtrim, phpString, phpTrim } from '../support/php.js';
import { binaryString } from '../support/scrub.js';
import { AnthropicMessages } from './anthropic-messages.js';
import { EndpointGuard } from './endpoint-guard.js';
import { OpenAiCompatible } from './openai-compatible.js';

/** @typedef {import('../http/transport.js').Transport} Transport */
/** @typedef {import('../http/transport.js').SendOptions} SendOptions */
/** @typedef {import('../runtime/runtime.js').Resources} Resources */
/** @typedef {import('./provider.js').Provider} Provider */
/** @typedef {'free'|'paid'|'refused'} Classification */

/**
 * One chain slot as stored in `ai.chain`.
 * @typedef {{ provider?: unknown, model?: unknown, enabled?: unknown }} ChainSlot
 */

/**
 * Options of entries() (PHP's option keys in camelCase).
 * @typedef {object} EntriesOptions
 * @property {Record<string, string>|Map<string, string>} [plans]  provider => 'free'|'paid' (ai.plans); missing = free
 * @property {Record<string, unknown>|Map<string, unknown>} [prices] "provider:model" => {input, output} (ai.prices)
 * @property {Record<string, unknown>|Map<string, unknown>} [livePrices] "provider:model" => {input, output} (ModelLister.livePrices)
 * @property {boolean} [customSelfHosted] ai.custom.self_hosted (only a real true counts)
 * @property {string} [customLabel] ai.custom.label
 * @property {EndpointGuard|null} [endpointGuard] required for the custom provider
 * @property {() => number} [now] epoch ms, for the adapters' latency (runtime.now)
 */

/** PHP's preg_match on a pattern without /u: compiled once per pattern. @type {Map<string, RegExp|null>} */
const PATTERN_CACHE = new Map();

/** @type {WeakMap<Resources, Promise<Catalog>>} */
const LOADED = new WeakMap();

export class Catalog {
  /** @type {readonly string[]} */
  static BILLING = Object.freeze(['free', 'paid', 'plan', 'mixed']);
  /** @type {readonly string[]} */
  static TYPES = Object.freeze(['openai', 'anthropic']);

  /**
   * Model ids accepted in a chain, from provider lists and in requests:
   * '/^[A-Za-z0-9._:\/@\-]{1,120}$/' (PCRE's `$` also matches before a final "\n").
   */
  static MODEL_ID = new RegExp('^[A-Za-z0-9._:/@-]{1,120}' + PCRE.END, 'u');

  /** Highest price (USD per 1M tokens) accepted from the owner or a provider list. */
  static MAX_PRICE = 1000.0;

  /**
   * Region names used in providers.json "restricted_regions", as ISO 3166-1 alpha-2 codes
   * (spec/v0.2.md 4.1). Two-letter entries in the file are used as they are.
   * @type {Readonly<Record<string, readonly string[]>>}
   */
  static REGION_GROUPS = Object.freeze({
    EEA: Object.freeze([
      'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT',
      'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
      'GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'AX',
      'IS', 'LI', 'NO',
      'EU',
    ]),
    UK: Object.freeze(['GB', 'UK', 'GG', 'JE', 'IM', 'GI']),
    CH: Object.freeze(['CH']),
  });

  /**
   * @param {unknown} data the parsed providers.json (the `catalog` option); deep-copied and frozen
   * @throws {Error} when it has no "providers" object
   */
  constructor(data) {
    if (!isArr(data) || Array.isArray(data) || !isArr(/** @type {Record<string, unknown>} */ (data).providers)) {
      throw new Error('Yuzu: providers.json is missing or invalid');
    }
    /** @private @readonly @type {Record<string, any>} */
    this.data = deepFreeze(structuredClone(/** @type {Record<string, unknown>} */ (data)));
  }

  /**
   * The bundled catalog (resources/providers.json), parsed once per resources object.
   * @param {Resources} resources runtime.resources
   * @returns {Promise<Catalog>}
   */
  static load(resources) {
    let p = LOADED.get(resources);
    if (p === undefined) {
      p = (async () => {
        const text = await resources.text('providers.json');
        /** @type {unknown} */
        let json = null;
        try {
          json = text === null ? null : JSON.parse(text);
        } catch {
          json = null;
        }
        return new Catalog(json);
      })();
      p.catch(() => LOADED.delete(resources));
      LOADED.set(resources, p);
    }
    return p;
  }

  /** @returns {Record<string, Record<string, any>>} */
  providers() {
    return this.data.providers;
  }

  /**
   * @param {string} name
   * @returns {Record<string, any>|null}
   */
  provider(name) {
    const providers = this.data.providers;
    const p = Object.hasOwn(providers, name) ? providers[name] : null;
    return isArr(p) ? p : null;
  }

  /**
   * @param {string} provider
   * @param {string} model
   * @returns {Record<string, any>|null}
   */
  model(provider, model) {
    for (const m of phpArray(this.provider(provider)?.models)) {
      if (isArr(m) && m.id === model) {
        return /** @type {Record<string, any>} */ (m);
      }
    }
    return null;
  }

  /** @returns {{ provider: string, model: string }[]} */
  defaultChain() {
    return /** @type {any} */ (this.data.default_chain ?? []);
  }

  /**
   * When the catalog prices were checked, e.g. "2026-12-08" (null in a v1 file).
   * @returns {string|null}
   */
  pricesChecked() {
    const v = this.data.prices_checked;
    return typeof v === 'string' ? v : null;
  }

  /** @returns {string} */
  pricesNote() {
    return phpString(this.data.prices_note ?? '');
  }

  /**
   * Billing class of a provider (default: free when "free" is true, else paid); null for an
   * unknown provider. An unknown class can never mean free.
   * @param {string} provider
   * @returns {string|null}
   */
  billing(provider) {
    const p = this.provider(provider);
    if (p === null) {
      return null;
    }
    const billing = p.billing ?? (phpBool(p.free ?? false) ? 'free' : 'paid');
    return Catalog.BILLING.includes(billing) ? billing : 'paid';
  }

  /**
   * Credential fields per provider, for Settings.credentials().
   * @returns {Record<string, string[]>}
   */
  providerFields() {
    /** @type {Record<string, string[]>} */
    const out = Object.create(null);
    for (const [name, p] of Object.entries(this.providers())) {
      out[name] = phpArray(p?.credentials ?? ['key']).map((f) => phpString(f));
    }
    return out;
  }

  /**
   * @param {string} provider
   * @returns {string[]} credential fields that may stay empty
   */
  optionalFields(provider) {
    return phpArray(this.provider(provider)?.optional_credentials ?? []).map((f) => phpString(f));
  }

  /**
   * True when every required credential field has a value ("set up", spec/v0.2.md 1.2).
   * @param {string} provider
   * @param {Record<string, unknown>} credentials field => value for this provider
   * @returns {boolean}
   */
  isSetUp(provider, credentials) {
    const p = this.provider(provider);
    if (p === null) {
      return false;
    }
    const optional = this.optionalFields(provider);
    for (const field of phpArray(p.credentials ?? ['key'])) {
      if (!optional.includes(/** @type {string} */ (field)) && phpTrim(phpString(lookup(credentials, phpString(field)) ?? '')) === '') {
        return false;
      }
    }
    return true;
  }

  /**
   * Two-letter codes where this provider's free plan may not be used (expanded from
   * "restricted_regions"); empty for none.
   * @param {string} provider
   * @returns {string[]}
   */
  restrictedRegions(provider) {
    /** @type {string[]} */
    const codes = [];
    for (const raw of phpArray(this.provider(provider)?.restricted_regions ?? [])) {
      const region = asciiUpper(phpTrim(phpString(raw)));
      const group = Object.hasOwn(Catalog.REGION_GROUPS, region)
        ? Catalog.REGION_GROUPS[region]
        : (/^[A-Z]{2}$/u.test(region) ? [region] : []);
      for (const code of group) {
        if (!codes.includes(code)) {
          codes.push(code);
        }
      }
    }
    return codes;
  }

  /**
   * The v0.1 free-only guard. True when this provider + model is known to be free.
   * @param {string} provider
   * @param {string} model
   * @param {unknown} [extra] request extras; null = the catalog's own
   * @returns {boolean}
   */
  isFree(provider, model, extra = null) {
    const p = this.provider(provider);
    const m = this.model(provider, model);
    if (p === null || !phpBool(p.free ?? false) || this.billing(provider) === 'paid') {
      return false;
    }
    const x = extra ?? m?.extra ?? [];

    if ((p.free_rule ?? null) === 'openrouter') {
      // A ':free' model, every fallback model ':free', and a max price of 0, so not even an
      // OpenRouter routing change can bill the account.
      if (!model.endsWith(':free')) {
        return false;
      }
      for (const fallback of phpArray(dig(x, 'models') ?? [])) {
        if (typeof fallback !== 'string' || !fallback.endsWith(':free')) {
          return false;
        }
      }
      // Routing must stay on the listed models, and every price cap must be present and exactly 0
      if ((dig(x, 'provider', 'allow_fallbacks') ?? null) !== false) {
        return false;
      }
      const price = dig(x, 'provider', 'max_price') ?? null;
      if (!isArr(price) || !Object.hasOwn(price, 'prompt') || !Object.hasOwn(price, 'completion')) {
        return false;
      }
      for (const cap of phpArray(price)) {
        if (typeof cap !== 'number' || cap !== 0) {
          return false;
        }
      }
      return true;
    }

    return m !== null && m.free === true;
  }

  /**
   * 'free' | 'paid' | 'refused' for this slot under the owner's plans (spec/v0.2.md 1.4).
   * An unknown model on a paid provider is paid; on a free-only plan it is refused.
   * @param {string} provider
   * @param {string} model
   * @param {Record<string, unknown>|Map<string, unknown>} plans provider => 'free'|'paid' (ai.plans); missing = free
   * @param {boolean} [customSelfHosted]
   * @param {unknown} [extra] request extras; null = the catalog's own
   * @returns {Classification}
   */
  classify(provider, model, plans, customSelfHosted = false, extra = null) {
    const billing = this.billing(provider);
    if (billing === null) {
      return 'refused';
    }
    switch (billing) {
      case 'paid':
        return provider === 'custom' && customSelfHosted === true ? 'free' : 'paid';
      case 'plan':
        return (lookup(plans, provider) ?? 'free') === 'paid'
          ? 'paid'
          : (this.isFree(provider, model, extra) ? 'free' : 'refused');
      case 'mixed':
        return this.isFree(provider, model, extra) ? 'free' : 'paid';
      default:
        return this.isFree(provider, model, extra) ? 'free' : 'refused';
    }
  }

  /**
   * Price to use for a slot, or null when none is known. Order: owner override (ai.prices, 0 to
   * 1000, 0 allowed), provider list (live), catalog. A provider-list or catalog price of {0, 0}
   * doesn't count: the next source is tried.
   * @param {string} provider
   * @param {string} model
   * @param {Record<string, unknown>|Map<string, unknown>} ownerPrices "provider:model" => {input, output}
   * @param {unknown} [live] {input, output} from the provider's model list
   * @returns {Price|null}
   */
  price(provider, model, ownerPrices, live = null) {
    if (this.provider(provider) === null) {
      return null;
    }
    const owner = Catalog.readPrice(lookup(ownerPrices, provider + ':' + model) ?? null);
    if (owner !== null) {
      return new Price(owner[0], owner[1], 'owner');
    }
    const fromList = Catalog.readPrice(live);
    if (fromList !== null && (fromList[0] > 0 || fromList[1] > 0)) {
      return new Price(fromList[0], fromList[1], 'provider');
    }
    const catalog = Catalog.readPrice(this.model(provider, model)?.price ?? null);
    if (catalog !== null && (catalog[0] > 0 || catalog[1] > 0)) {
      return new Price(catalog[0], catalog[1], 'catalog', this.pricesChecked());
    }
    return null;
  }

  /**
   * A {input, output} price as two floats, or null unless both are finite numbers 0–1000
   * (numeric strings accepted, as provider lists send them).
   * @param {unknown} price
   * @returns {[number, number]|null}
   */
  static readPrice(price) {
    if (!isArr(price)) {
      return null;
    }
    /** @type {number[]} */
    const out = [];
    for (const k of ['input', 'output']) {
      /** @type {unknown} */
      let v = dig(price, k) ?? null;
      if (typeof v === 'string' && phpIsNumeric(phpTrim(v))) {
        v = phpFloat(phpTrim(v));
      }
      if (typeof v !== 'number') {
        return null;
      }
      if (!Number.isFinite(v) || v < 0 || v > Catalog.MAX_PRICE) {
        return null;
      }
      out.push(v);
    }
    return [out[0], out[1]];
  }

  /**
   * The provider's base URL with its credentials filled in, or a skip reason. The custom base
   * URL must pass the guard; without one it is refused.
   * @param {string} provider
   * @param {Record<string, unknown>} creds
   * @param {EndpointGuard|null} [guard]
   * @returns {Promise<{ url: string|null, reason: string|null }>}
   */
  async baseUrl(provider, creds, guard = null) {
    const p = this.provider(provider);
    if (p === null) {
      return { url: null, reason: 'unknown provider' };
    }
    let url = phpString(p.base_url ?? '');
    const fields = phpArray(p.credentials ?? ['key']);
    if (fields.includes('account')) {
      const account = phpTrim(phpString(lookup(creds, 'account') ?? ''));
      if (!Catalog.matches(phpString(p.account_pattern ?? '^[A-Za-z0-9_-]{1,64}$'), account)) {
        return { url: null, reason: 'account ID missing or invalid' };
      }
      url = url.split('{account}').join(account);
    }
    if (fields.includes('endpoint')) {
      const endpoint = phpRtrim(phpTrim(phpString(lookup(creds, 'endpoint') ?? '')), '/');
      const pattern = phpString(p.endpoint_pattern ?? '');
      if (pattern === '' || !Catalog.matches(pattern, endpoint)) {
        return { url: null, reason: 'endpoint not allowed' };
      }
      url = url.split('{endpoint}').join(endpoint);
    }
    const custom = fields.includes('base_url');
    if (custom) {
      const base = EndpointGuard.normalise(phpString(lookup(creds, 'base_url') ?? ''));
      if (guard === null || (await guard.check(base)) !== null) {
        return { url: null, reason: 'endpoint not allowed' };
      }
      url = url.split('{base_url}').join(base);
    }
    if (url.includes('{') || (!custom && !url.startsWith('https://'))) {
      return { url: null, reason: 'endpoint not allowed' };
    }
    return { url, reason: null };
  }

  /**
   * Builds every usable chain entry (free and paid), in chain order (spec/v0.2.md 1.4). Paid
   * entries are built even in free_only mode so the panel can show them; the Router drops them.
   * @param {readonly unknown[]} chain ai.chain: {provider, model, enabled?}
   * @param {Record<string, unknown>|Map<string, unknown>} credentials provider => {field => value}
   * @param {Transport} transport
   * @param {EntriesOptions} [options]
   * @param {string[]} [skipped] filled with "slot: reason"
   * @returns {Promise<ChainEntry[]>}
   */
  async entries(chain, credentials, transport, options = {}, skipped = []) {
    const mapLike = (/** @type {unknown} */ x) => isArr(x) || x instanceof Map;
    const plans = mapLike(options.plans) ? /** @type {Record<string, string>|Map<string, string>} */ (options.plans) : {};
    const prices = mapLike(options.prices) ? /** @type {Record<string, unknown>|Map<string, unknown>} */ (options.prices) : {};
    const live = mapLike(options.livePrices) ? options.livePrices : {};
    const selfHosted = options.customSelfHosted === true;
    const guard = options.endpointGuard instanceof EndpointGuard ? options.endpointGuard : null;

    /** @type {ChainEntry[]} */
    const list = [];
    /** @type {Set<string>} */
    const seen = new Set();
    for (const entry of chain) {
      if (!isArr(entry)) {
        continue;
      }
      const name = phpString(dig(entry, 'provider') ?? '');
      const model = phpString(dig(entry, 'model') ?? '');
      const slot = name + ':' + model;
      const enabled = dig(entry, 'enabled');
      if (seen.has(slot) || (enabled !== undefined && enabled !== null && !phpBool(enabled))) {
        continue;
      }
      seen.add(slot);

      const p = this.provider(name);
      if (p === null) {
        skipped.push(`${slot}: unknown provider`);
        continue;
      }
      const type = phpString(p.type ?? 'openai');
      if (!Catalog.TYPES.includes(type)) {
        skipped.push(`${slot}: unsupported provider type`);
        continue;
      }
      if (!Catalog.MODEL_ID.test(model)) {
        skipped.push(`${slot}: invalid model id`);
        continue;
      }

      /** @type {Record<string, string>} */
      const creds = Object.create(null);
      for (const [field, value] of phpEntries(lookup(credentials, name) ?? [])) {
        creds[field] = phpTrim(phpString(value));
      }
      const fields = phpArray(p.credentials ?? ['key']);
      const key = creds.key ?? '';
      if ((key === '' && !this.optionalFields(name).includes('key'))
        || (fields.includes('base_url') && (creds.base_url ?? '') === '')) {
        continue; // not set up: not an error
      }

      const base = await this.baseUrl(name, creds, guard);
      if (base.url === null) {
        skipped.push(`${slot}: ${base.reason}`);
        continue;
      }
      /** @type {SendOptions|null} */
      let sendOptions = null;
      if (fields.includes('base_url')) {
        // Custom endpoint: every request is pinned to the checked addresses, or not made
        if (guard === null || !guard.pinnable()) {
          skipped.push(`${slot}: endpoint not allowed`);
          continue;
        }
        try {
          sendOptions = await guard.pin(base.url);
        } catch {
          skipped.push(`${slot}: endpoint not allowed`);
          continue;
        }
      }

      const m = this.model(name, model);
      /** @type {Record<string, any>} */
      let extra = isArr(m?.extra) ? m.extra : [];
      const billing = this.classify(name, model, plans, selfHosted, extra);
      if (billing === 'refused') {
        skipped.push(`${slot}: not known to be free (free plan)`);
        continue;
      }

      /** @type {Price|null} */
      let price = null;
      if (billing === 'paid') {
        const liveSlot = lookup(live, slot);
        price = this.price(name, model, prices, isArr(liveSlot) ? liveSlot : null);
        if (price === null) {
          skipped.push(`${slot}: no price set`);
          continue;
        }
        if ((p.free_rule ?? null) === 'openrouter') {
          extra = capOpenRouter(extra, price);
        }
      }

      const regions = billing === 'free' ? this.restrictedRegions(name) : [];
      const omit = phpArray(m?.omit_params ?? []).map((f) => phpString(f)).filter((f) => f === 'temperature');
      const secrets = Object.values(creds).filter((v) => v !== '');
      const provider = this.adapter(name, p, type, base.url, key, model, transport, extra, omit, billing, sendOptions, secrets, options.now);

      const customLabel = options.customLabel;
      const providerLabel = name === 'custom' && typeof customLabel === 'string' && phpTrim(customLabel) !== ''
        ? phpTrim(customLabel)
        : phpString(p.label ?? name);
      list.push(new ChainEntry(provider, billing, price, regions, providerLabel + ' · ' + phpString(m?.label ?? model)));
    }
    return list;
  }

  /**
   * v0.1 compatibility: entries() (all plans free, no owner prices, no custom endpoint) mapped to
   * providers, free entries only when allowPaid is false. Entries with a regional restriction are
   * left out: a bare Provider can't carry it, so only entries() with the Router's geo check may
   * use them.
   * @param {readonly unknown[]} chain
   * @param {Record<string, unknown>|Map<string, unknown>} credentials
   * @param {Transport} transport
   * @param {boolean} allowPaid
   * @param {string[]} [skipped]
   * @param {{ now?: () => number }} [options]
   * @returns {Promise<Provider[]>}
   */
  async build(chain, credentials, transport, allowPaid, skipped = [], options = {}) {
    /** @type {Provider[]} */
    const list = [];
    const entryOptions = options.now !== undefined ? { now: options.now } : {};
    for (const entry of await this.entries(chain, credentials, transport, entryOptions, skipped)) {
      if (entry.restrictedRegions.length > 0) {
        skipped.push(entry.slot() + ': region-restricted free tier, needs geo routing');
        continue;
      }
      if (entry.billing !== 'free' && !allowPaid) {
        skipped.push(entry.slot() + ': not known to be free (paid AI is off)');
        continue;
      }
      list.push(entry.provider);
    }
    return list;
  }

  /**
   * v0.1 compatibility.
   * @param {string} provider
   * @param {string} model
   * @param {boolean} allowPaid
   * @param {unknown} [extra]
   * @returns {boolean}
   */
  allowed(provider, model, allowPaid, extra = null) {
    if (allowPaid) {
      return this.provider(provider) !== null;
    }
    return this.isFree(provider, model, extra);
  }

  /**
   * @private
   * @param {string} name
   * @param {Record<string, any>} p
   * @param {string} type
   * @param {string} baseUrl
   * @param {string} key
   * @param {string} model
   * @param {Transport} transport
   * @param {Record<string, any>} extra
   * @param {string[]} omit
   * @param {'free'|'paid'} billing
   * @param {SendOptions|null} sendOptions
   * @param {string[]} secrets
   * @param {(() => number)|undefined} now
   * @returns {Provider}
   */
  adapter(name, p, type, baseUrl, key, model, transport, extra, omit, billing, sendOptions, secrets, now) {
    /** @type {Record<string, string>} */
    const headers = {};
    for (const [h, v] of phpEntries(p.headers ?? [])) {
      headers[h] = phpString(v);
    }
    const maxTokens = phpString(p.max_tokens_param ?? 'max_tokens');
    const clock = now !== undefined ? { now } : {};
    if (type === 'anthropic') {
      return new AnthropicMessages(name, baseUrl, key, model, transport, extra, maxTokens, headers, omit, secrets, clock);
    }
    let auth = phpString(p.auth ?? 'bearer');
    if (!OpenAiCompatible.AUTH_MODES.includes(/** @type {any} */ (auth))) {
      auth = 'bearer';
    }
    return new OpenAiCompatible(name, baseUrl, key, model, transport, extra, maxTokens, headers,
      /** @type {'bearer'|'api-key'|'x-api-key'} */ (auth), omit, billing, sendOptions, secrets, clock);
  }

  /**
   * preg_match('/' . str_replace('/', '\/', $pattern) . '/', $value) === 1 for a non-empty value:
   * no /u, so the value is matched as bytes; an invalid pattern never matches.
   * @param {string} pattern
   * @param {string} value
   * @returns {boolean}
   */
  static matches(pattern, value) {
    if (value === '') {
      return false;
    }
    let re = PATTERN_CACHE.get(pattern);
    if (re === undefined) {
      try {
        re = new RegExp(pattern);
      } catch {
        re = null;
      }
      PATTERN_CACHE.set(pattern, re);
    }
    if (re === null) {
      return false;
    }
    // PCRE's `$` (no D flag) also matches before a final "\n"
    const subject = binaryString(value);
    return re.test(subject) || (subject.endsWith('\n') && /\$$/u.test(pattern) && re.test(subject.slice(0, -1)));
  }
}

/**
 * OpenRouter paid entries: cap routing at the estimated price (USD per 1M tokens), so a routing
 * change can't bill above it. A cap already in the model's extra wins only if lower.
 * @param {Record<string, any>} extra
 * @param {Price} price
 * @returns {Record<string, any>}
 */
function capOpenRouter(extra, price) {
  const provider = isArr(extra.provider) ? { ...extra.provider } : {};
  const existing = isArr(provider.max_price) ? provider.max_price : {};
  /** @type {Record<string, number>} */
  const cap = { prompt: price.input, completion: price.output };
  for (const k of Object.keys(cap)) {
    const old = dig(existing, k);
    if (typeof old === 'number' && old >= 0 && old < cap[k]) {
      cap[k] = old;
    }
  }
  provider.max_price = { ...existing, ...cap };
  return { ...extra, provider };
}

/**
 * is_array() for decoded JSON: arrays and objects.
 * @param {unknown} x
 * @returns {x is Record<string, any>}
 */
export function isArr(x) {
  return x !== null && typeof x === 'object' && !(x instanceof Map);
}

/**
 * PHP's (array) cast, as a list of values: null → [], array → itself, object → its values,
 * scalar → [scalar].
 * @param {unknown} x
 * @returns {unknown[]}
 */
export function phpArray(x) {
  if (x === null || x === undefined) {
    return [];
  }
  if (Array.isArray(x)) {
    return x;
  }
  if (x instanceof Map) {
    return [...x.values()];
  }
  if (typeof x === 'object') {
    return Object.values(x);
  }
  return [x];
}

/**
 * foreach ((array) $x as $k => $v) with string keys.
 * @param {unknown} x
 * @returns {[string, unknown][]}
 */
export function phpEntries(x) {
  if (x === null || x === undefined) {
    return [];
  }
  if (x instanceof Map) {
    return [...x.entries()].map(([k, v]) => [String(k), v]);
  }
  if (typeof x === 'object') {
    return Object.entries(x);
  }
  return [['0', x]];
}

/**
 * $x['a']['b'] ?? undefined, on decoded JSON (arrays and objects; own keys only).
 * @param {unknown} x
 * @param {...(string|number)} keys
 * @returns {any}
 */
export function dig(x, ...keys) {
  /** @type {any} */
  let cur = x;
  for (const k of keys) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, k)) {
      return undefined;
    }
    cur = cur[k];
  }
  return cur;
}

/**
 * $map[$key] on a Map or a plain object (own keys only, so "__proto__" finds nothing).
 * @param {unknown} map
 * @param {string} key
 * @returns {any}
 */
function lookup(map, key) {
  if (map instanceof Map) {
    return map.get(key);
  }
  return dig(map, key);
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

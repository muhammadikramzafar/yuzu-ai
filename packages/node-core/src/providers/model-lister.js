// @ts-check
/**
 * Port of Providers\ModelLister: loads and normalises a provider's model list (spec/v0.2.md 1.6).
 * A successful list also proves the key works, which is how paid providers are tested: a free
 * GET, never a completion. Nothing from the provider's body is returned except ids, labels and
 * validated prices.
 *
 * The cache in `{state}` (`models:<provider>[:<hash>]`) is written with phpJsonEncode, so both
 * cores read each other's cached lists (spec/v0.3.md 3.4).
 */

import { utf8, toHex } from '../support/bytes.js';
import { errorClass } from '../support/errors.js';
import { phpJsonDecode, phpJsonEncode, JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE } from '../support/json.js';
import { asciiLower, mbSubstr, phpFloat, phpInt, phpIsList, phpIsNumeric, phpLtrim, phpRound, phpRtrim, phpStrcmp, phpString, phpTrim, utcStamp } from '../support/php.js';
import { Scrub, rawUrlEncode } from '../support/scrub.js';
import { get, send } from '../http/transport.js';
import { Catalog, dig, isArr, phpArray, phpEntries } from './catalog.js';
import { EndpointGuard } from './endpoint-guard.js';
import { OpenAiCompatible } from './openai-compatible.js';

/** @typedef {import('../http/transport.js').Transport} Transport */
/** @typedef {import('../http/transport.js').OutResponse} OutResponse */

/**
 * @typedef {object} ModelItem
 * @property {string} id
 * @property {string} label
 * @property {{ input: number, output: number }|null} price
 * @property {'catalog'|'provider'|null} price_source
 */

/**
 * @typedef {object} ModelList
 * @property {boolean} ok
 * @property {'provider'|'catalog'} source
 * @property {string} status ok, or why the provider list wasn't used: no_key, no_list, endpoint,
 *   unknown_provider, auth, not_found, rate_limited, billing, server_error, bad_request, timeout,
 *   network, malformed
 * @property {ModelItem[]} items
 * @property {string|null} fetched_at
 */

/**
 * The Store methods the lister uses.
 * @typedef {object} ListerStore
 * @property {(name: string) => Promise<string|null>} state
 * @property {(name: string, value: string, ttlSeconds: number) => Promise<void>} setState
 */

/** Model ids that are not chat models ('/(…)/i' on ASCII ids: matched on the lower-cased id). */
const NOT_CHAT = /(embed|whisper|tts|dall-e|image|audio|moderation|realtime|transcri|guard|rerank|vision-only)/u;

export class ModelLister {
  static TIMEOUT = 10;
  static MAX_BYTES = 2_000_000;
  static MAX_ITEMS = 300;
  static CACHE_SECONDS = 86_400;
  /** @type {readonly string[]} */
  static FORMATS = Object.freeze(['openai', 'anthropic', 'openrouter', 'cloudflare', 'cohere', 'huggingface']);

  /**
   * @param {Catalog} catalog
   * @param {Transport} transport
   * @param {ListerStore} store
   * @param {EndpointGuard} guard
   * @param {{ now?: () => number, log?: (level: 'error'|'warn'|'info', message: string) => void }} [options]
   *   runtime.now (epoch ms) and runtime.log
   */
  constructor(catalog, transport, store, guard, options = {}) {
    /** @private @readonly */ this.catalog = catalog;
    /** @private @readonly */ this.transport = transport;
    /** @private @readonly */ this.store = store;
    /** @private @readonly */ this.guard = guard;
    /** @private @readonly */ this.now = options.now ?? (() => Date.now());
    /** @private @readonly */ this.logger = options.log ?? (() => {});
  }

  /**
   * @param {string} provider
   * @param {Record<string, unknown>} credentials this provider's fields (key, account, endpoint, base_url)
   * @param {boolean} [refresh]
   * @returns {Promise<ModelList>}
   */
  async list(provider, credentials, refresh = false) {
    const p = this.catalog.provider(provider);
    if (p === null) {
      return { ok: false, source: 'catalog', status: 'unknown_provider', items: [], fetched_at: null };
    }
    const creds = trimmed(credentials);
    /** @param {string} status @returns {ModelList} */
    const fallback = (status) => ({ ok: false, source: 'catalog', status, items: this.catalogItems(provider), fetched_at: null });

    const endpoint = p.models_endpoint ?? null;
    const keyCheck = p.key_check_endpoint ?? null;
    if ((typeof endpoint !== 'string' || endpoint === '') && (typeof keyCheck !== 'string' || keyCheck === '')) {
      return fallback('no_list');
    }
    if (!this.catalog.isSetUp(provider, creds)) {
      return fallback('no_key');
    }

    const cacheKey = await ModelLister.cacheKey(provider, creds);
    const listable = typeof endpoint === 'string' && endpoint !== '';
    if (listable && !refresh) {
      const cached = await this.cached(cacheKey);
      if (cached !== null) {
        return { ok: true, source: 'provider', status: 'ok', items: /** @type {any[]} */ (cached.items), fetched_at: cached.fetched_at };
      }
    }

    const base = await this.catalog.baseUrl(provider, creds, this.guard);
    if (base.url === null) {
      return fallback('endpoint');
    }
    const path = listable ? endpoint : phpString(keyCheck);
    const url = path.startsWith('https://')
      ? path.split('{account}').join(rawUrlEncode(creds.account ?? ''))
      : phpRtrim(base.url, '/') + '/' + phpLtrim(path, '/');
    if (url.includes('{')) {
      return fallback('endpoint');
    }

    /** @type {Record<string, string>} */
    const headers = {};
    for (const [h, v] of phpEntries(p.headers ?? [])) {
      headers[h] = phpString(v);
    }
    headers.Accept = 'application/json';
    Object.assign(headers, OpenAiCompatible.authHeaders(phpString(p.auth ?? 'bearer'), creds.key ?? ''));

    /** @type {OutResponse} */
    let response;
    try {
      if (phpArray(p.credentials ?? []).includes('base_url')) {
        // Custom endpoint: pinned to the checked addresses, or not called at all
        if (!this.guard.pinnable()) {
          return fallback('endpoint');
        }
        const options = await this.guard.pin(base.url);
        options.maxBytes = ModelLister.MAX_BYTES;
        response = await send(this.transport, 'GET', url, headers, null, ModelLister.TIMEOUT, ModelLister.TIMEOUT, options);
      } else {
        response = await get(this.transport, url, headers, ModelLister.TIMEOUT, ModelLister.TIMEOUT, ModelLister.MAX_BYTES);
      }
    } catch (e) {
      this.log(provider, 'network', e instanceof Error ? e.message : errorClass(e), creds);
      return fallback('network');
    }

    const code = phpInt(response.status ?? 0);
    if (code !== 200) {
      const status = code === 0 ? (response.timedOut ? 'timeout' : 'network')
        : code === 401 || code === 403 ? 'auth'
          : code === 402 ? 'billing'
            : code === 404 ? 'not_found'
              : code === 429 ? 'rate_limited'
                : code >= 500 ? 'server_error'
                  : 'bad_request';
      this.log(provider, status, phpString(response.error ?? '') + ' ' + mbSubstr(phpString(response.body ?? ''), 0, 300), creds);
      return fallback(status);
    }

    if (!listable) {
      // Key check only (Azure): the key works, the owner types the deployment name
      return { ok: true, source: 'catalog', status: 'ok', items: this.catalogItems(provider), fetched_at: null };
    }

    const json = phpJsonDecode(phpString(response.body ?? ''));
    const items = isArr(json) ? this.parse(provider, phpString(p.models_format ?? 'openai'), json) : null;
    if (items === null) {
      this.log(provider, 'malformed', 'unreadable model list', creds);
      return fallback('malformed');
    }

    const fetchedAt = utcStamp(Math.floor(this.now() / 1000));
    const encoded = phpJsonEncode({ items, fetched_at: fetchedAt }, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    await this.store.setState(cacheKey, encoded === false ? '' : encoded, ModelLister.CACHE_SECONDS);
    return { ok: true, source: 'provider', status: 'ok', items, fetched_at: fetchedAt };
  }

  /**
   * Live prices from the cached provider list (OpenRouter, Hugging Face), for Catalog.entries()'s
   * livePrices option. Never calls the network.
   * @param {string} provider
   * @param {Record<string, unknown>} [credentials]
   * @returns {Promise<Record<string, { input: number, output: number }>>} slot => price
   */
  async livePrices(provider, credentials = {}) {
    const cached = await this.cached(await ModelLister.cacheKey(provider, trimmed(credentials)));
    /** @type {Record<string, { input: number, output: number }>} */
    const out = Object.create(null);
    for (const item of cached?.items ?? []) {
      if (dig(item, 'price_source') === 'provider' && isArr(dig(item, 'price'))) {
        out[provider + ':' + phpString(dig(item, 'id'))] = /** @type {any} */ (dig(item, 'price'));
      }
    }
    return out;
  }

  /**
   * The catalog's own models for a provider, in catalog order.
   * @param {string} provider
   * @returns {ModelItem[]}
   */
  catalogItems(provider) {
    /** @type {ModelItem[]} */
    const items = [];
    for (const m of phpArray(this.catalog.provider(provider)?.models ?? [])) {
      if (!isArr(m) || typeof dig(m, 'id') !== 'string') {
        continue;
      }
      const price = Catalog.readPrice(dig(m, 'price') ?? null);
      items.push({
        id: dig(m, 'id'),
        label: phpString(dig(m, 'label') ?? dig(m, 'id')),
        price: price !== null ? { input: price[0], output: price[1] } : null,
        price_source: price !== null ? 'catalog' : null,
      });
    }
    return items;
  }

  /**
   * @private
   * @param {string} provider
   * @param {string} format
   * @param {Record<string, any>} json
   * @returns {ModelItem[]|null}
   */
  parse(provider, format, json) {
    /** @type {unknown} */
    let rows;
    if (format === 'cloudflare') {
      rows = dig(json, 'result');
    } else if (format === 'cohere') {
      rows = dig(json, 'models');
    } else {
      // OpenAI shape is {data: [...]}; some compatible servers (Together) answer a bare list
      rows = phpIsList(json) ? json : dig(json, 'data');
    }
    if (!isArr(rows)) {
      return null;
    }

    /** @type {Map<string, { order: number, item: ModelItem }>} */
    const catalog = new Map();
    this.catalogItems(provider).forEach((item, i) => {
      catalog.set(item.id, { order: i, item });
    });

    /** @type {Map<string, ModelItem>} */
    const found = new Map();
    for (const row of phpArray(rows)) {
      if (!isArr(row)) {
        continue;
      }
      /** @type {unknown} */
      let id;
      /** @type {unknown} */
      let label = null;
      /** @type {{ input: number, output: number }|null} */
      let live = null;
      switch (format) {
        case 'anthropic':
          id = dig(row, 'id');
          label = dig(row, 'display_name');
          break;
        case 'openrouter':
          id = dig(row, 'id');
          label = dig(row, 'name');
          live = perToken(dig(row, 'pricing') ?? null);
          break;
        case 'cloudflare':
        case 'cohere':
          id = dig(row, 'name');
          break;
        case 'huggingface':
          id = dig(row, 'id');
          live = highestProviderPrice(dig(row, 'providers') ?? null);
          break;
        default:
          id = dig(row, 'id');
      }
      if (typeof id !== 'string') {
        continue;
      }
      if (id.startsWith('models/')) {
        id = id.slice(7); // Gemini
      }
      const modelId = /** @type {string} */ (id);
      if (!Catalog.MODEL_ID.test(modelId) || NOT_CHAT.test(asciiLower(modelId)) || found.has(modelId)) {
        continue;
      }
      const known = catalog.get(modelId)?.item ?? null;
      const labelText = typeof label === 'string' ? phpTrim(label.replace(/[\x00-\x1f\x7f]+/gu, ' ')) : '';
      found.set(modelId, {
        id: modelId,
        label: known?.label ?? (labelText !== '' ? mbSubstr(labelText, 0, 80) : modelId),
        price: live !== null ? live : (known?.price ?? null),
        price_source: live !== null ? 'provider' : (known?.price_source ?? null),
      });
    }

    const items = [...found.values()];
    items.sort((a, b) => {
      const ca = catalog.get(a.id)?.order ?? null;
      const cb = catalog.get(b.id)?.order ?? null;
      if (ca !== null || cb !== null) {
        return ca === null ? 1 : (cb === null ? -1 : Math.sign(ca - cb));
      }
      return phpStrcmp(a.id, b.id);
    });
    return items.slice(0, ModelLister.MAX_ITEMS);
  }

  /**
   * @private
   * @param {string} key
   * @returns {Promise<{ items: Record<string, unknown>[], fetched_at: string|null }|null>}
   */
  async cached(key) {
    const raw = await this.store.state(key);
    const data = raw !== null ? phpJsonDecode(raw) : null;
    if (!isArr(data) || !isArr(dig(data, 'items'))) {
      return null;
    }
    const fetched = dig(data, 'fetched_at');
    return { items: /** @type {any[]} */ (phpArray(dig(data, 'items'))), fetched_at: typeof fetched === 'string' ? fetched : null };
  }

  /**
   * "models:<provider>", plus a short hash of the address fields (account, endpoint, base_url)
   * when the provider has any, so a changed address doesn't show an old list. Never derived from
   * the key.
   * @param {string} provider
   * @param {Record<string, string>} creds
   * @returns {Promise<string>}
   */
  static async cacheKey(provider, creds) {
    /** @type {string[]} */
    const address = [];
    for (const field of ['account', 'endpoint', 'base_url']) {
      const v = creds[field] ?? '';
      if (v !== '') {
        address.push(field + '=' + v);
      }
    }
    if (address.length === 0) {
      return 'models:' + provider;
    }
    const data = /** @type {Uint8Array<ArrayBuffer>} */ (utf8(address.join('\n')));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return 'models:' + provider + ':' + toHex(digest).slice(0, 16);
  }

  /**
   * @private
   * @param {string} provider
   * @param {string} status
   * @param {string} detail
   * @param {Record<string, string>} creds
   */
  log(provider, status, detail, creds) {
    const d = phpTrim(detail);
    this.logger('error', 'model list for ' + provider + ' failed (' + status + ')'
      + (d !== '' ? ': ' + Scrub.secrets(d, Object.values(creds)) : ''));
  }
}

/**
 * foreach ($credentials as $field => $value) $creds[(string) $field] = trim((string) $value);
 * @param {unknown} credentials
 * @returns {Record<string, string>}
 */
function trimmed(credentials) {
  /** @type {Record<string, string>} */
  const creds = Object.create(null);
  for (const [field, value] of phpEntries(credentials)) {
    creds[field] = phpTrim(phpString(value));
  }
  return creds;
}

/**
 * OpenRouter: USD per token (strings) to USD per 1M tokens; null unless both parse as finite 0–1000.
 * @param {unknown} pricing
 * @returns {{ input: number, output: number }|null}
 */
function perToken(pricing) {
  if (!isArr(pricing)) {
    return null;
  }
  /** @type {number[]} */
  const values = [];
  for (const k of ['prompt', 'completion']) {
    const v = dig(pricing, k) ?? null;
    if (!phpIsNumeric(v)) {
      return null;
    }
    values.push(phpRound(phpFloat(v) * 1_000_000, 6));
  }
  const p = Catalog.readPrice({ input: values[0], output: values[1] });
  return p !== null ? { input: p[0], output: p[1] } : null;
}

/**
 * Hugging Face router: each model lists its inference providers with prices (USD per 1M tokens).
 * The router may pick any of them, so the highest is used (estimates err high).
 * @param {unknown} providers
 * @returns {{ input: number, output: number }|null}
 */
function highestProviderPrice(providers) {
  if (!isArr(providers)) {
    return null;
  }
  /** @type {[number, number]|null} */
  let best = null;
  for (const p of phpArray(providers)) {
    const status = dig(p, 'status');
    if (!isArr(p) || (status !== undefined && status !== null && status !== 'live')) {
      continue;
    }
    const price = Catalog.readPrice(dig(p, 'pricing') ?? null);
    if (price === null) {
      continue;
    }
    best = best === null ? price : [Math.max(best[0], price[0]), Math.max(best[1], price[1])];
  }
  return best !== null ? { input: best[0], output: best[1] } : null;
}

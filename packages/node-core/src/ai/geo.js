// @ts-check
/**
 * Port of Ai\Geo: geo-aware routing for free tiers that may not be used everywhere
 * (spec/v0.2.md section 4). Gemini's free plan is tried only when the visitor's country is known
 * and not restricted. The country comes from trusted sources only, is used for that one decision
 * and is never stored or sent to a provider. Pinned by spec/fixtures/routing.json (`geo`,
 * `normalise`).
 */

import { errorClass } from '../support/errors.js';
import { asciiUpper, phpTrim } from '../support/php.js';

/** @typedef {import('../http/request.js').YuzuRequest} YuzuRequest */
/** @typedef {import('../config/settings.js').Settings} Settings */

/**
 * The host's `country` option: the visitor's country for a request, or null for unknown. May be
 * async in Node (a host may look the address up).
 * @typedef {(request: YuzuRequest) => (string|null|undefined|Promise<string|null|undefined>)} CountryResolver
 */

/** @typedef {'host'|'cloudflare'|'none'} GeoSource */

/** Codes that mean "no idea": Cloudflare's XX (no data) and T1 (Tor), and ZZ. */
const UNKNOWN = Object.freeze(['XX', 'T1', 'ZZ']);

export class Geo {
  /**
   * ISO 3166-1 alpha-2 codes (plus "EU" and "UK", seen in some headers) where a restricted free
   * tier is never used: 45 codes. Must equal the expansion of Catalog.REGION_GROUPS (tested).
   * @type {readonly string[]}
   */
  static RESTRICTED = Object.freeze([
    // EU (27)
    'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT',
    'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
    // EU outermost regions with their own codes
    'GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'AX',
    // EEA outside the EU
    'IS', 'LI', 'NO',
    // "EU" as some services send it
    'EU',
    // United Kingdom, the Crown dependencies and Gibraltar
    'GB', 'UK', 'GG', 'JE', 'IM', 'GI',
    // Switzerland
    'CH',
  ]);

  /**
   * 'ae' → 'AE'; XX, T1, ZZ, empty or anything not two letters → null (unknown); 'EU' is kept.
   * @param {string|null|undefined} code
   * @returns {string|null}
   */
  static normalise(code) {
    if (code === null || code === undefined) {
      return null;
    }
    const c = asciiUpper(phpTrim(String(code)));
    // PCRE's `$` (no D flag) also matches before a final "\n"; trim() has removed it already
    if (UNKNOWN.includes(c) || !/^[A-Z]{2}$/u.test(c)) {
      return null;
    }
    return c;
  }

  /**
   * True only when the country is known and not restricted. Unknown counts as restricted.
   * @param {string|null|undefined} country
   * @returns {boolean}
   */
  static freeTierAllowed(country) {
    const c = Geo.normalise(country);
    return c !== null && !Geo.RESTRICTED.includes(c);
  }

  /**
   * Where the country comes from, in order: the request (set by the host), the host's `country`
   * option, then Cloudflare's header only when geo.trust_cloudflare is a real true. A host source
   * that gives null stops the search (the host said "unknown"); request.country === null means
   * "not set", so the search moves on.
   * @param {YuzuRequest} request
   * @param {Settings} settings
   * @param {CountryResolver|null} [hostResolver] the core `country` option
   * @param {(level: 'error'|'warn'|'info', message: string) => void} [log] runtime.log
   * @returns {Promise<{ country: string|null, source: GeoSource }>}
   */
  static async resolve(request, settings, hostResolver = null, log = () => {}) {
    if (request.country !== null && request.country !== undefined) {
      return { country: Geo.normalise(request.country), source: 'host' };
    }
    if (hostResolver !== null && hostResolver !== undefined) {
      /** @type {unknown} */
      let value;
      try {
        value = await hostResolver(request);
      } catch (e) {
        // A broken resolver means "unknown", never a broken chat
        log('error', 'the country resolver failed (' + errorClass(e) + ')');
        value = null;
      }
      return { country: typeof value === 'string' ? Geo.normalise(value) : null, source: 'host' };
    }
    if (settings.strictTrue('geo.trust_cloudflare')) {
      return { country: Geo.normalise(request.header('cf-ipcountry')), source: 'cloudflare' };
    }
    return { country: null, source: 'none' };
  }

  /**
   * Where the country would come from, without a request (for the admin overview).
   * @param {Settings} settings
   * @param {CountryResolver|null} [hostResolver]
   * @returns {GeoSource}
   */
  static source(settings, hostResolver = null) {
    if (hostResolver !== null && hostResolver !== undefined) {
      return 'host';
    }
    return settings.strictTrue('geo.trust_cloudflare') ? 'cloudflare' : 'none';
  }
}

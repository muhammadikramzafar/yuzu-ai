export class Geo {
    /**
     * ISO 3166-1 alpha-2 codes (plus "EU" and "UK", seen in some headers) where a restricted free
     * tier is never used: 45 codes. Must equal the expansion of Catalog.REGION_GROUPS (tested).
     * @type {readonly string[]}
     */
    static RESTRICTED: readonly string[];
    /**
     * 'ae' → 'AE'; XX, T1, ZZ, empty or anything not two letters → null (unknown); 'EU' is kept.
     * @param {string|null|undefined} code
     * @returns {string|null}
     */
    static normalise(code: string | null | undefined): string | null;
    /**
     * True only when the country is known and not restricted. Unknown counts as restricted.
     * @param {string|null|undefined} country
     * @returns {boolean}
     */
    static freeTierAllowed(country: string | null | undefined): boolean;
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
    static resolve(request: YuzuRequest, settings: Settings, hostResolver?: CountryResolver | null, log?: (level: "error" | "warn" | "info", message: string) => void): Promise<{
        country: string | null;
        source: GeoSource;
    }>;
    /**
     * Where the country would come from, without a request (for the admin overview).
     * @param {Settings} settings
     * @param {CountryResolver|null} [hostResolver]
     * @returns {GeoSource}
     */
    static source(settings: Settings, hostResolver?: CountryResolver | null): GeoSource;
}
export type YuzuRequest = import("../http/request.js").YuzuRequest;
export type Settings = import("../config/settings.js").Settings;
/**
 * The host's `country` option: the visitor's country for a request, or null for unknown. May be
 * async in Node (a host may look the address up).
 */
export type CountryResolver = (request: YuzuRequest) => (string | null | undefined | Promise<string | null | undefined>);
export type GeoSource = "host" | "cloudflare" | "none";

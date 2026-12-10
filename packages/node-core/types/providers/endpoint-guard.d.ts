/**
 * @typedef {object} ParsedUrl
 * @property {string} [scheme]
 * @property {string} [user]
 * @property {string} [pass]
 * @property {string} [host]
 * @property {number} [port]
 * @property {string} [path]
 * @property {string} [query]
 * @property {string} [fragment]
 */
/**
 * PHP's parse_url() (ext/standard/url.c, php_url_parse_ex2), all components; null where PHP
 * returns false. A private copy: N3's support/parse-url.js is the shared port; this one can
 * switch to it once it lands (spec/v0.3-notes/N4.md).
 * @param {string} str
 * @returns {ParsedUrl|null}
 */
export function parseUrl(str: string): ParsedUrl | null;
export class EndpointGuard {
    static MAX_LENGTH: number;
    /**
     * A guard for a runtime: its resolver and capabilities.
     * @param {{ resolve: Resolver, capabilities: GuardCapabilities }} runtime
     * @param {boolean} allowPrivate
     * @param {boolean} dev
     * @returns {EndpointGuard}
     */
    static forRuntime(runtime: {
        resolve: Resolver;
        capabilities: GuardCapabilities;
    }, allowPrivate: boolean, dev: boolean): EndpointGuard;
    /**
     * The form a base URL is stored and used in: trimmed, path ending with "/". Returns the input
     * trimmed when it can't be parsed (check() then refuses it).
     * @param {string} baseUrl
     * @returns {string}
     */
    static normalise(baseUrl: string): string;
    /**
     * @param {boolean} allowPrivate ai.custom.allow_private (host config only)
     * @param {boolean} dev
     * @param {Resolver|null} [resolver] runtime.resolve; null = nothing resolves (every host name is refused)
     * @param {Partial<GuardCapabilities>} [capabilities] runtime.capabilities (default: Node's, both true)
     */
    constructor(allowPrivate: boolean, dev: boolean, resolver?: Resolver | null, capabilities?: Partial<GuardCapabilities>);
    /** @private @readonly */
    private readonly caps;
    /** @private @readonly */
    private readonly allowPrivate;
    /** @private @readonly */
    private readonly dev;
    /** @private @readonly @type {Resolver} */
    private readonly resolver;
    /**
     * True when a checked endpoint can be called safely on this runtime: the transport pins (Node)
     * or the runtime has no private egress (Worker). False: the endpoint is never called.
     * @returns {boolean}
     */
    pinnable(): boolean;
    /**
     * null when the base URL may be used, else 'not https', 'credentials in url', 'query or
     * fragment', 'unresolved' or 'blocked'.
     * @param {string} baseUrl
     * @returns {Promise<string|null>}
     */
    check(baseUrl: string): Promise<string | null>;
    /**
     * Resolves once and returns the transport options, so the request connects only to the
     * addresses checked here (no second DNS lookup). `{}` on a runtime without pinning (Worker).
     * @param {string} baseUrl
     * @returns {Promise<SendOptions>}
     * @throws {Error} when check() fails or this runtime can't call the endpoint safely
     */
    pin(baseUrl: string): Promise<SendOptions>;
    /**
     * True when a request may connect to this address under the current settings.
     * @param {string} address
     * @returns {boolean}
     */
    ipAllowed(address: string): boolean;
    /** @private */
    private localAllowed;
    /**
     * @private
     * @param {string} baseUrl
     * @returns {Promise<{ problem: string|null, pin: string|null, addresses: string[] }>}
     */
    private vet;
}
export type ParsedUrl = {
    scheme?: string | undefined;
    user?: string | undefined;
    pass?: string | undefined;
    host?: string | undefined;
    port?: number | undefined;
    path?: string | undefined;
    query?: string | undefined;
    fragment?: string | undefined;
};
export type SendOptions = import("../http/transport.js").SendOptions;
/**
 * host → addresses (A and AAAA); [] when unresolved. runtime.resolve fits.
 */
export type Resolver = (host: string) => (string[] | Promise<string[]>);
export type GuardCapabilities = {
    pinning: boolean;
    privateEgress: boolean;
};

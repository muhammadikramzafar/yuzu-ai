/**
 * isset($u[$k]) && is_numeric($u[$k]) ? max(0, (int) $u[$k]) : null
 * @param {Record<string, unknown>} u
 * @param {string} k
 * @returns {number|null}
 */
export function tokenCount(u: Record<string, unknown>, k: string): number | null;
/** @typedef {import('./provider.js').Provider} Provider */
/** @implements {Provider} */
export class OpenAiCompatible implements Provider {
    /** @type {readonly AuthMode[]} */
    static AUTH_MODES: readonly AuthMode[];
    /**
     * Request headers for this provider's auth mode (also used by the model lister).
     * @param {string} auth
     * @param {string} key
     * @returns {Record<string, string>}
     */
    static authHeaders(auth: string, key: string): Record<string, string>;
    /**
     * @param {string} provider
     * @param {string} baseUrl
     * @param {string} key
     * @param {string} model
     * @param {Transport} transport
     * @param {Record<string, unknown>} [extra] extra request fields (e.g. reasoning_effort)
     * @param {string} [maxTokensParam]
     * @param {Record<string, string>} [headers] extra request headers
     * @param {string} [auth] how the key is sent; no key = no auth header
     * @param {string[]} [omit] request fields the model rejects (only "temperature" today)
     * @param {string} [billing] 'free'|'paid': class of the chain entry; decides how quota errors are read
     * @param {SendOptions|null} [sendOptions] custom endpoint: every request is sent with these options
     * @param {string[]} [secrets] every credential value, scrubbed from error text (the key is always included)
     * @param {{ now?: () => number }} [options] clock for latencyMs (epoch ms; runtime.now)
     */
    constructor(provider: string, baseUrl: string, key: string, model: string, transport: Transport, extra?: Record<string, unknown>, maxTokensParam?: string, headers?: Record<string, string>, auth?: string, omit?: string[], billing?: string, sendOptions?: SendOptions | null, secrets?: string[], options?: {
        now?: () => number;
    });
    /** @private @readonly */ private readonly name;
    /** @private @readonly */ private readonly baseUrl;
    /** @private @readonly */ private readonly key;
    /** @private @readonly */ private readonly modelId;
    /** @private @readonly */ private readonly transport;
    /** @private @readonly */ private readonly extra;
    /** @private @readonly */ private readonly maxTokensParam;
    /** @private @readonly */ private readonly headers;
    /** @private @readonly @type {AuthMode} */ private readonly auth;
    /** @private @readonly */ private readonly omit;
    /** @private @readonly @type {'free'|'paid'} */ private readonly billing;
    /** @private @readonly */ private readonly sendOptions;
    /** @private @readonly */ private readonly secrets;
    /** @private @readonly */ private readonly now;
    /** @returns {string} */
    slot(): string;
    /** @returns {string} */
    provider(): string;
    /** @returns {string} */
    model(): string;
    /**
     * @param {ChatMessage[]} messages
     * @param {GenerateOptions} [options]
     * @returns {Promise<Result>}
     */
    generate(messages: ChatMessage[], options?: GenerateOptions): Promise<Result>;
    /**
     * Never let a key echoed back in an error message reach the logs.
     * @private
     * @param {string} message
     * @returns {string}
     */
    private scrub;
}
export type Transport = import("../http/transport.js").Transport;
export type SendOptions = import("../http/transport.js").SendOptions;
export type ChatMessage = import("./provider.js").ChatMessage;
export type GenerateOptions = import("./provider.js").GenerateOptions;
export type AuthMode = "bearer" | "api-key" | "x-api-key";
export type Provider = import("./provider.js").Provider;
import { Result } from './result.js';

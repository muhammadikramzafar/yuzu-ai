/** @typedef {import('./provider.js').Provider} Provider */
/** @implements {Provider} */
export class AnthropicMessages implements Provider {
    /**
     * OpenAI-style messages to Anthropic's shape: system messages joined into "system", leading
     * assistant messages dropped, same-role neighbours joined with a blank line.
     * @param {readonly unknown[]} messages
     * @returns {{ system: string, messages: { role: string, content: string }[] }}
     */
    static convert(messages: readonly unknown[]): {
        system: string;
        messages: {
            role: string;
            content: string;
        }[];
    };
    /**
     * @param {string} provider
     * @param {string} baseUrl
     * @param {string} key
     * @param {string} model
     * @param {Transport} transport
     * @param {Record<string, unknown>} [extra] model options merged into the body (from the catalog)
     * @param {string} [maxTokensParam]
     * @param {Record<string, string>} [headers] catalog headers (anthropic-version)
     * @param {string[]} [omit] request fields the model rejects (only "temperature" today)
     * @param {string[]} [secrets] every credential value, scrubbed from error text (the key is always included)
     * @param {{ now?: () => number }} [options] clock for latencyMs (epoch ms; runtime.now)
     */
    constructor(provider: string, baseUrl: string, key: string, model: string, transport: Transport, extra?: Record<string, unknown>, maxTokensParam?: string, headers?: Record<string, string>, omit?: string[], secrets?: string[], options?: {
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
    /** @private @readonly */ private readonly omit;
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
     * @private
     * @param {string} message
     * @returns {string}
     */
    private scrub;
}
export type Transport = import("../http/transport.js").Transport;
export type ChatMessage = import("./provider.js").ChatMessage;
export type GenerateOptions = import("./provider.js").GenerateOptions;
export type Provider = import("./provider.js").Provider;
import { Result } from './result.js';

/** @typedef {import('./provider.js').Provider} Provider */
/** @implements {Provider} */
export class MockProvider implements Provider {
    /** @param {string} [name] */
    constructor(name?: string);
    /** @private @readonly */
    private readonly name;
    /** @returns {string} */
    slot(): string;
    /** @returns {string} */
    provider(): string;
    /** @returns {string} */
    model(): string;
    /**
     * @param {ChatMessage[]} messages
     * @param {GenerateOptions} [_options]
     * @returns {Promise<Result>}
     */
    generate(messages: ChatMessage[], _options?: GenerateOptions): Promise<Result>;
}
export type ChatMessage = import("./provider.js").ChatMessage;
export type GenerateOptions = import("./provider.js").GenerateOptions;
export type Provider = import("./provider.js").Provider;
import { Result } from './result.js';

// @ts-check
/**
 * Port of Providers\Provider (interface): one AI model on one provider. Server-side only: keys
 * never reach the browser. Implementations: OpenAiCompatible, AnthropicMessages, MockProvider (N4).
 */

/** @typedef {import('./result.js').Result} Result */

/**
 * @typedef {object} ChatMessage
 * @property {string} role       system, user or assistant (OpenAI-style, system first)
 * @property {string} content
 */

/**
 * @typedef {object} GenerateOptions
 * @property {number} [max_tokens]
 * @property {number} [temperature]
 * @property {number} [connect_timeout]  seconds
 * @property {number} [timeout]          seconds
 */

/**
 * @typedef {object} Provider
 * @property {(messages: ChatMessage[], options?: GenerateOptions) => Promise<Result>} generate
 * @property {() => string} slot       unique slot name, e.g. "groq:openai/gpt-oss-20b"; used for cooldowns and usage logs
 * @property {() => string} provider
 * @property {() => string} model
 */

export {};

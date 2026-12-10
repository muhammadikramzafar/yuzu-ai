/**
 * QueryTranslator::clean(): tags removed, quotes and spaces trimmed from both ends (whole
 * characters), runs of whitespace joined, then mb_substr(…, 0, 250).
 * @param {string} raw
 * @returns {string}
 */
export function cleanTranslation(raw: string): string;
/**
 * The Router as QueryTranslator uses it (N4's Router has these methods).
 * @typedef {object} TranslatorRouter
 * @property {() => boolean|Promise<boolean>} ready
 * @property {(messages: {role: string, content: string}[], purpose?: string, overrides?: Record<string, unknown>) => Promise<{ ok: boolean, text: string }>} generate
 */
/**
 * @typedef {object} TranslatorStore
 * @property {(name: string) => Promise<string|null>} state
 * @property {(name: string, value: string, ttlSeconds: number) => Promise<void>} setState
 */
export class QueryTranslator {
    /**
     * @param {TranslatorRouter} router
     * @param {TranslatorStore} store
     */
    constructor(router: TranslatorRouter, store: TranslatorStore);
    router: TranslatorRouter;
    store: TranslatorStore;
    /**
     * @param {string} query
     * @param {string} target 'en' or 'ar'
     * @returns {Promise<string|null>}
     */
    translate(query: string, target: string): Promise<string | null>;
}
/**
 * The Router as QueryTranslator uses it (N4's Router has these methods).
 */
export type TranslatorRouter = {
    ready: () => boolean | Promise<boolean>;
    generate: (messages: {
        role: string;
        content: string;
    }[], purpose?: string, overrides?: Record<string, unknown>) => Promise<{
        ok: boolean;
        text: string;
    }>;
};
export type TranslatorStore = {
    state: (name: string) => Promise<string | null>;
    setState: (name: string, value: string, ttlSeconds: number) => Promise<void>;
};

/** @typedef {import('../config/settings.js').Settings} Settings */
/** @typedef {import('../store/store.js').Store} Store */
/** @typedef {import('../ai/router.js').Router} Router */
/** @typedef {import('../knowledge/knowledge-base.js').KnowledgeBase} KnowledgeBase */
/** @typedef {import('./prompt-builder.js').PromptBuilder} PromptBuilder */
/** @typedef {import('../support/crypto.js').Crypto} Crypto */
/** @typedef {import('../leads/lead-store.js').LeadStore} LeadStore */
/**
 * PHP's `is_string($input[$k] ?? null) ? $input[$k] : ''`.
 * @param {Record<string, unknown>} input
 * @param {string} key
 * @returns {string|null}
 */
export function inputString(input: Record<string, unknown>, key: string): string | null;
/**
 * PHP's empty(): null, '', '0', 0, false.
 * @param {unknown} v
 * @returns {boolean}
 */
export function empty(v: unknown): boolean;
export class ChatService {
    /**
     * @param {Settings} settings
     * @param {Store} store
     * @param {Router} router
     * @param {KnowledgeBase} knowledge
     * @param {PromptBuilder} prompts
     * @param {Crypto} crypto
     * @param {LeadStore|null} [leads]
     */
    constructor(settings: Settings, store: Store, router: Router, knowledge: KnowledgeBase, prompts: PromptBuilder, crypto: Crypto, leads?: LeadStore | null);
    /** @private */ private settings;
    /** @private */ private store;
    /** @private */ private router;
    /** @private */ private knowledge;
    /** @private */ private prompts;
    /** @private */ private crypto;
    /** @private */ private leads;
    /**
     * @param {Record<string, unknown>} input message, conversation, page, lang
     * @param {string} ip
     * @param {string|null} [country] the visitor's country (geo routing only; never stored or sent to a provider)
     * @returns {Promise<YuzuResponse>}
     */
    chat(input: Record<string, unknown>, ip: string, country?: string | null): Promise<YuzuResponse>;
    /**
     * @private
     * @param {CallContext} ctx
     * @param {Record<string, unknown>} conversation
     * @param {string} message
     * @param {string} lang
     * @param {string|null} page
     * @param {string} ipHash
     * @param {() => Promise<void>} uncount
     * @returns {Promise<YuzuResponse>}
     */
    private answer;
    /**
     * Offer the lead form: the assistant flagged intent, or had no answer (when the owner wants that),
     * and no lead was saved here yet.
     * @private
     * @param {number} conversationId
     * @param {boolean} marker
     * @param {boolean} noInfo
     */
    private offerLead;
    /**
     * Always 204, so the endpoint can't be used to probe other conversations.
     * @param {Record<string, unknown>} input
     * @returns {Promise<YuzuResponse>}
     */
    feedback(input: Record<string, unknown>): Promise<YuzuResponse>;
    /**
     * @param {number} status
     * @param {string} code
     * @param {string} lang
     * @param {Record<string, string|number>} [vars]
     * @param {string|null} [conversation]
     * @returns {YuzuResponse}
     */
    error(status: number, code: string, lang: string, vars?: Record<string, string | number>, conversation?: string | null): YuzuResponse;
    /**
     * @private
     * @param {string} lang
     * @returns {{ title: string, url: string }[]}
     */
    private contactLinks;
}
export type Settings = import("../config/settings.js").Settings;
export type Store = import("../store/store.js").Store;
export type Router = import("../ai/router.js").Router;
export type KnowledgeBase = import("../knowledge/knowledge-base.js").KnowledgeBase;
export type PromptBuilder = import("./prompt-builder.js").PromptBuilder;
export type Crypto = import("../support/crypto.js").Crypto;
export type LeadStore = import("../leads/lead-store.js").LeadStore;
import { YuzuResponse } from '../http/response.js';

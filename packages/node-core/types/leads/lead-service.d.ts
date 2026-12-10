export class LeadService {
    static PER_CONVERSATION: number;
    static PER_IP_HOUR: number;
    static HANDOFF_PER_IP_HOUR: number;
    static FORGET_PER_IP_HOUR: number;
    /**
     * @param {string} s
     * @param {number} max
     * @returns {string}
     */
    static cut(s: string, max: number): string;
    /**
     * @param {Record<string, unknown>} input
     * @returns {'en'|'ar'}
     */
    static lang(input: Record<string, unknown>): "en" | "ar";
    /**
     * @param {Settings} settings
     * @param {Store} store
     * @param {LeadStore} leads
     * @param {LeadForm} form
     * @param {Notifier} notifier
     * @param {Router} router
     * @param {Crypto} crypto
     * @param {Hours} hours
     * @param {ChatService} chat
     * @param {{ now?: () => number, log?: (level: 'error'|'warn'|'info', message: string) => void }} [options]
     */
    constructor(settings: Settings, store: Store, leads: LeadStore, form: LeadForm, notifier: Notifier, router: Router, crypto: Crypto, hours: Hours, chat: ChatService, options?: {
        now?: () => number;
        log?: (level: "error" | "warn" | "info", message: string) => void;
    });
    /** @private */ private settings;
    /** @private */ private store;
    /** @private */ private leads;
    /** @private */ private form;
    /** @private */ private notifier;
    /** @private */ private router;
    /** @private */ private crypto;
    /** @private */ private hours;
    /** @private */ private chat;
    /** @private */ private now;
    /** @private */ private log;
    /**
     * @param {Record<string, unknown>} input
     * @param {string} ip
     * @returns {Promise<YuzuResponse>}
     */
    lead(input: Record<string, unknown>, ip: string): Promise<YuzuResponse>;
    /**
     * @param {Record<string, unknown>} input
     * @param {string} ip
     * @param {string|null} [country] the visitor's country (geo routing of the summary only; never stored)
     * @returns {Promise<YuzuResponse>}
     */
    handoff(input: Record<string, unknown>, ip: string, country?: string | null): Promise<YuzuResponse>;
    /**
     * Deletes the conversation, its messages and its leads. 204 whether or not the token exists;
     * 429 past FORGET_PER_IP_HOUR calls (chat and lead limits are not reset by forgetting anyway).
     * @param {Record<string, unknown>} input
     * @param {string} [ip]
     * @returns {Promise<YuzuResponse>}
     */
    forget(input: Record<string, unknown>, ip?: string): Promise<YuzuResponse>;
    /**
     * Records consent, creating the conversation when needed.
     * @param {Record<string, unknown>} input
     * @param {string} ip
     * @returns {Promise<YuzuResponse>}
     */
    consent(input: Record<string, unknown>, ip: string): Promise<YuzuResponse>;
    /**
     * @private
     * @param {string} name
     * @param {string} lang
     * @returns {string}
     */
    private thanks;
    /**
     * The visitor's own messages, oldest first (never the assistant's).
     * @private
     * @param {number} conversationId
     * @returns {Promise<string[]>}
     */
    private visitorMessages;
    /**
     * 1–2 sentences, in the visitor's voice, from the AI router; null when it fails.
     * @private
     * @param {string[]} questions
     * @param {string} lang
     * @param {CallContext} ctx
     * @returns {Promise<string|null>}
     */
    private summary;
}
export type Settings = import("../config/settings.js").Settings;
export type Store = import("../store/store.js").Store;
export type LeadStore = import("./lead-store.js").LeadStore;
export type LeadForm = import("./lead-form.js").LeadForm;
export type Notifier = import("./notifier.js").Notifier;
export type Router = import("../ai/router.js").Router;
export type Crypto = import("../support/crypto.js").Crypto;
export type Hours = import("../support/hours.js").Hours;
export type ChatService = import("../chat/chat-service.js").ChatService;
import { YuzuResponse } from '../http/response.js';

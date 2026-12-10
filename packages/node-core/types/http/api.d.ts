/**
 * @param {Uint8Array|string} data
 * @returns {Promise<string>}
 */
export function sha256Hex(data: Uint8Array | string): Promise<string>;
export class Api {
    /**
     * @param {Settings} settings
     * @param {ChatService} chat
     * @param {Router} router
     * @param {ApiOptions} options
     */
    constructor(settings: Settings, chat: ChatService, router: Router, options: ApiOptions);
    /** @private */ private settings;
    /** @private */ private chat;
    /** @private */ private router;
    /** @private */ private version;
    /** @private */ private dev;
    /** @private */ private widgetBytes;
    /** @private */ private leads;
    /** @private */ private form;
    /** @private */ private pack;
    /** @private */ private countryFn;
    /** @private */ private log;
    /** @private */ private now;
    /** @private */ private zones;
    /**
     * @param {YuzuRequest} request
     * @returns {Promise<YuzuResponse>}
     */
    handle(request: YuzuRequest): Promise<YuzuResponse>;
    /**
     * @private
     * @param {YuzuRequest} request
     * @returns {Promise<YuzuResponse>}
     */
    private route;
    /**
     * The visitor's country (for geo routing only); a failing resolver means unknown.
     * @private
     * @param {YuzuRequest} request
     * @returns {Promise<string|null>}
     */
    private country;
    /**
     * Browser requests must come from the site itself (or an allowed origin).
     * @param {YuzuRequest} request
     * @returns {boolean}
     */
    originAllowed(request: YuzuRequest): boolean;
    /**
     * @returns {string[]}
     */
    allowedOrigins(): string[];
    /**
     * @private
     * @param {YuzuRequest} request
     * @returns {Record<string, string>}
     */
    private cors;
    /**
     * The chat widget script. Any page may load it; it only talks to this API.
     * @private
     * @param {YuzuRequest} request
     * @returns {Promise<YuzuResponse>}
     */
    private widget;
    /**
     * GET /config.
     * @returns {Record<string, unknown>}
     */
    publicConfig(): Record<string, unknown>;
    /**
     * Hosts the widget may turn into clickable links in a reply: the site (and its www twin), the
     * allowed origins, and the configured contact, WhatsApp and privacy links.
     * @private
     * @param {Record<string, unknown>} a the assistant settings
     * @returns {string[]}
     */
    private linkHosts;
    /**
     * The owner's starters; the pack's for a language the owner left empty.
     * @private
     * @param {Record<string, unknown>} own
     * @returns {{ en: string[], ar: string[] }}
     */
    private starters;
}
export type YuzuRequest = import("./request.js").YuzuRequest;
export type Settings = import("../config/settings.js").Settings;
export type ChatService = import("../chat/chat-service.js").ChatService;
export type Router = import("../ai/router.js").Router;
export type LeadService = import("../leads/lead-service.js").LeadService;
export type LeadForm = import("../leads/lead-form.js").LeadForm;
export type Log = (level: "error" | "warn" | "info", message: string) => void;
export type ApiOptions = {
    /**
     * GET /health and /config
     */
    version: string;
    dev?: boolean | undefined;
    /**
     * the widget script's bytes (resources/widget/yuzu.js)
     */
    widget?: (() => Promise<Uint8Array | null>) | null | undefined;
    leads?: import("../leads/lead-service.js").LeadService | null | undefined;
    form?: import("../leads/lead-form.js").LeadForm | null | undefined;
    pack?: Record<string, any> | undefined;
    country?: ((request: YuzuRequest) => Promise<string | null> | string | null) | null | undefined;
    log?: Log | undefined;
    /**
     * epoch ms (hours in /config)
     */
    now?: (() => number) | undefined;
    /**
     * valid time zones (resources/timezones.json)
     */
    zones?: Set<string> | null | undefined;
};
import { YuzuResponse } from './response.js';

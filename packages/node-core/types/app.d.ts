/** @typedef {import('./runtime/runtime.js').Runtime} Runtime */
/** @typedef {import('./store/database.js').Database} Database */
/** @typedef {import('./http/request.js').YuzuRequest} YuzuRequest */
/** @typedef {import('./yuzu.js').Shared} Shared */
/** @typedef {import('./yuzu.js').Mailer} Mailer */
/** @typedef {import('./knowledge/source.js').Source} Source */
/** @typedef {import('./providers/provider.js').Provider} Provider */
/** @typedef {import('./ai/chain-entry.js').ChainEntry} ChainEntry */
/** @typedef {import('./admin/auth.js').Auth} Auth */
/** @typedef {import('./scheduler.js').ScheduledOptions} ScheduledOptions */
/**
 * @typedef {object} YuzuOptions
 * @property {string} secret                       required, at least 32 bytes (64 hex recommended)
 * @property {Database|Promise<Database>} database  sqlite()/mysql()/postgres()/d1()
 * @property {Runtime} runtime                      nodeRuntime(), the Worker's, or testRuntime()
 * @property {Record<string, unknown>} [config]     host config (settings tree); wins over the panel
 * @property {Record<string, Record<string, string>>} [keys]  { groq: { key: '…' } }
 * @property {boolean} [dev]                        also on with runtime.env.YUZU_DEV === '1' (never on Workers or with NODE_ENV=production)
 * @property {Source[]} [sources]                   extra knowledge sources
 * @property {(Provider|ChainEntry)[]} [providers]  a fixed chain (tests)
 * @property {Mailer} [mailer]
 * @property {string} [mailFrom]
 * @property {(lead: Record<string, unknown>) => unknown} [onLead]  errors are logged only
 * @property {(request: YuzuRequest) => Promise<string|null>|string|null} [country]  authoritative when set
 * @property {unknown} [catalog]                    parsed providers.json (tests)
 * @property {string} [promptText]                  the system prompt template (tests)
 * @property {unknown[]} [packs]                    parsed packs (tests)
 * @property {(host: string) => string[]|Promise<string[]>} [webhookResolver]
 * @property {(host: string) => string[]|Promise<string[]>} [crawlResolver]
 * @property {string} [publicPath]                  default '/yuzu/'
 * @property {string} [adminPath]                   default '/yuzu-admin/'
 * @property {{ auth?: Auth, crawler?: Record<string, unknown> }} [admin]
 */
/**
 * @typedef {object} YuzuApp
 * @property {() => Promise<number>} install
 * @property {(request: Request, info?: { ip?: string, https?: boolean, country?: string|null }) => Promise<Response>} handle
 * @property {(request: YuzuRequest) => Promise<YuzuResponse>} api
 * @property {(request: YuzuRequest) => Promise<YuzuResponse>} admin
 * @property {(opts?: ScheduledOptions) => Promise<Record<string, unknown>>} scheduled
 * @property {() => Promise<Yuzu>} scope
 * @property {() => Promise<void>} close
 * @property {string} publicPath
 * @property {string} adminPath
 * @property {Runtime} runtime
 * @property {string} version
 */
/**
 * '/' + path without surrounding slashes + '/' ('/' for the root).
 * @param {unknown} p
 * @param {string} fallback
 * @returns {string}
 */
export function normalisePath(p: unknown, fallback: string): string;
/**
 * Whether dev mode is on (spec 19 item 29): the option or YUZU_DEV=1, never on a Worker and
 * never with NODE_ENV=production (an error, so a live site can't start in dev mode).
 * @param {YuzuOptions} options
 * @returns {boolean}
 */
export function devMode(options: YuzuOptions): boolean;
/**
 * @param {YuzuOptions} options
 * @returns {YuzuApp}
 */
export function createYuzu(options: YuzuOptions): YuzuApp;
export type Runtime = import("./runtime/runtime.js").Runtime;
export type Database = import("./store/database.js").Database;
export type YuzuRequest = import("./http/request.js").YuzuRequest;
export type Shared = import("./yuzu.js").Shared;
export type Mailer = import("./yuzu.js").Mailer;
export type Source = import("./knowledge/source.js").Source;
export type Provider = import("./providers/provider.js").Provider;
export type ChainEntry = import("./ai/chain-entry.js").ChainEntry;
export type Auth = import("./admin/auth.js").Auth;
export type ScheduledOptions = import("./scheduler.js").ScheduledOptions;
export type YuzuOptions = {
    /**
     * required, at least 32 bytes (64 hex recommended)
     */
    secret: string;
    /**
     * sqlite()/mysql()/postgres()/d1()
     */
    database: Database | Promise<Database>;
    /**
     * nodeRuntime(), the Worker's, or testRuntime()
     */
    runtime: Runtime;
    /**
     * host config (settings tree); wins over the panel
     */
    config?: Record<string, unknown> | undefined;
    /**
     * { groq: { key: '…' } }
     */
    keys?: Record<string, Record<string, string>> | undefined;
    /**
     * also on with runtime.env.YUZU_DEV === '1' (never on Workers or with NODE_ENV=production)
     */
    dev?: boolean | undefined;
    /**
     * extra knowledge sources
     */
    sources?: import("./knowledge/source.js").Source[] | undefined;
    /**
     * a fixed chain (tests)
     */
    providers?: (import("./providers/provider.js").Provider | import("./ai/chain-entry.js").ChainEntry)[] | undefined;
    mailer?: import("./yuzu.js").Mailer | undefined;
    mailFrom?: string | undefined;
    /**
     * errors are logged only
     */
    onLead?: ((lead: Record<string, unknown>) => unknown) | undefined;
    /**
     * authoritative when set
     */
    country?: ((request: YuzuRequest) => Promise<string | null> | string | null) | undefined;
    /**
     * parsed providers.json (tests)
     */
    catalog?: unknown;
    /**
     * the system prompt template (tests)
     */
    promptText?: string | undefined;
    /**
     * parsed packs (tests)
     */
    packs?: unknown[] | undefined;
    webhookResolver?: ((host: string) => string[] | Promise<string[]>) | undefined;
    crawlResolver?: ((host: string) => string[] | Promise<string[]>) | undefined;
    /**
     * default '/yuzu/'
     */
    publicPath?: string | undefined;
    /**
     * default '/yuzu-admin/'
     */
    adminPath?: string | undefined;
    admin?: {
        auth?: Auth;
        crawler?: Record<string, unknown>;
    } | undefined;
};
export type YuzuApp = {
    install: () => Promise<number>;
    handle: (request: Request, info?: {
        ip?: string;
        https?: boolean;
        country?: string | null;
    }) => Promise<Response>;
    api: (request: YuzuRequest) => Promise<YuzuResponse>;
    admin: (request: YuzuRequest) => Promise<YuzuResponse>;
    scheduled: (opts?: ScheduledOptions) => Promise<Record<string, unknown>>;
    scope: () => Promise<Yuzu>;
    close: () => Promise<void>;
    publicPath: string;
    adminPath: string;
    runtime: Runtime;
    version: string;
};
import { YuzuResponse } from './http/response.js';
import { Yuzu } from './yuzu.js';

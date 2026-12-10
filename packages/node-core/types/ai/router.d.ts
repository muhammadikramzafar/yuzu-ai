/** @typedef {import('../providers/provider.js').Provider} Provider */
/** @typedef {import('../providers/provider.js').ChatMessage} ChatMessage */
/** @typedef {import('../providers/provider.js').GenerateOptions} GenerateOptions */
/** @typedef {import('./budget-gate.js').BudgetGate} BudgetGate */
/** @typedef {import('./call-context.js').CallContext} CallContext */
/** @typedef {import('./chain-planner.js').AiMode} AiMode */
/**
 * The Store methods the Router uses (N2's Store provides them).
 * @typedef {object} RouterStore
 * @property {(name: string) => Promise<number|null>} stateExpiry          Unix seconds, or null
 * @property {(name: string, value: string, ttlSeconds: number) => Promise<void>} setState
 * @property {(name: string) => Promise<void>} clearState
 * @property {(provider: string, model: string, since: string) => Promise<number>} successfulCallsSince
 * @property {(r: Result, purpose: string, fallback: boolean, ctx?: CallContext|null) => Promise<unknown>} logUsage
 */
/**
 * @typedef {object} RouterOptions
 * @property {() => number} [now] epoch milliseconds (runtime.now); must be the Store's clock too
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log] runtime.log
 */
/** @typedef {Record<string, unknown>} Limits */
export class Router {
    /**
     * A region-restricted free tier is tried only for a known, allowed country (unknown = restricted).
     * @private
     * @param {ChainEntry} entry
     * @param {CallContext|null} ctx
     * @returns {boolean}
     */
    private static regionBlocked;
    /**
     * @param {readonly (ChainEntry|Provider)[]} entries in chain order; a bare Provider is a free, unrestricted entry
     * @param {RouterStore} store
     * @param {Limits} limits max_output_tokens, temperature, connect_timeout, timeout, total_timeout,
     *   per_provider_day, cooldown_rate_limit, cooldown_broken; missing or non-numeric ones use the defaults
     * @param {BudgetGate|null} [gate] null = NoPaidGate (paid never allowed)
     * @param {string} [mode] free_only, free_first, paid_first or paid_only; anything else is free_only
     * @param {RouterOptions} [options]
     */
    constructor(entries: readonly (ChainEntry | Provider)[], store: RouterStore, limits: Limits, gate?: BudgetGate | null, mode?: string, options?: RouterOptions);
    /** @private @readonly @type {readonly ChainEntry[]} */
    private readonly list;
    /** @private @readonly */
    private readonly store;
    /** @private @readonly @type {() => number} */
    private readonly now;
    /** @private @readonly */
    private readonly log;
    /** @private @readonly @type {BudgetGate} */
    private readonly gate;
    /** @private @readonly @type {AiMode} */
    private readonly aiMode;
    /** @private @readonly @type {Readonly<Limits>} */
    private readonly limits;
    /** Default context for generate() calls that pass none (see within()). @private @type {CallContext|null} */
    private context;
    /**
     * The effective AI mode this router runs in.
     * @returns {AiMode}
     */
    mode(): AiMode;
    /**
     * Every entry, in chain order (free and paid, whatever the mode).
     * @returns {ChainEntry[]}
     */
    entries(): ChainEntry[];
    /**
     * True when at least one entry could ever be tried in this mode: free entries (not in
     * paid_only), plus paid ones in a paid mode, whatever the budget's state.
     * @returns {boolean}
     */
    ready(): boolean;
    /**
     * The number of entries ready() counts (the same set for every purpose; only the order differs).
     * @returns {number}
     */
    count(): number;
    /**
     * @param {string} [purpose]
     * @returns {ChainEntry[]} in the order a call with this purpose would try them (for the overview)
     */
    plan(purpose?: string): ChainEntry[];
    /**
     * Runs fn with ctx as the default context for generate() calls that pass none, so nested helper
     * calls (QueryTranslator) carry the conversation and the visitor's country. The previous
     * context is restored when fn settles.
     * @template T
     * @param {CallContext} ctx
     * @param {() => T|Promise<T>} fn
     * @returns {Promise<T>}
     */
    within<T>(ctx: CallContext, fn: () => T | Promise<T>): Promise<T>;
    /**
     * @param {ChatMessage[]} messages
     * @param {string} [purpose] chat, translate, summary, test, …
     * @param {Record<string, unknown>} [overrides] limits for this call only, e.g. { max_output_tokens: 300, temperature: 0 }
     * @param {CallContext|null} [ctx] conversation and country; null = the within() context, else none (country unknown)
     * @returns {Promise<Result>}
     */
    generate(messages: ChatMessage[], purpose?: string, overrides?: Record<string, unknown>, ctx?: CallContext | null): Promise<Result>;
    /**
     * @private
     * @param {ChatMessage[]} messages
     * @param {string} purpose
     * @param {CallContext|null} ctx
     * @param {Limits} limits
     * @returns {Promise<Result>}
     */
    private attempt;
    /**
     * A paid call: only in a paid mode, when the gate allows paid calls, and only while holding a
     * hold for it. null = not called (no hold). The hold is settled in `finally`, also when the
     * provider throws (the error then propagates, as in PHP).
     * @private
     * @param {ChainEntry} entry
     * @param {ChatMessage[]} messages
     * @param {Required<GenerateOptions>} options
     * @returns {Promise<Result|null>}
     */
    private callPaid;
    /**
     * Never throws: it runs in `finally`.
     * @private
     * @param {ChainEntry} entry
     * @param {Hold} hold
     * @param {Result|null} answer
     * @param {ChatMessage[]} messages
     * @param {number} maxTokens
     * @returns {Promise<void>}
     */
    private settle;
    /**
     * Seconds left of an entry's rest, or 0.
     * @param {Provider|ChainEntry} provider
     * @returns {Promise<number>}
     */
    restingFor(provider: Provider | ChainEntry): Promise<number>;
    /**
     * @private
     * @param {Provider} provider
     * @returns {Promise<boolean>}
     */
    private resting;
    /**
     * @private
     * @param {Provider} provider
     * @param {number} seconds
     */
    private rest;
    /**
     * @private
     * @param {Provider} provider
     * @param {Limits} limits
     * @returns {Promise<boolean>}
     */
    private overDailyCap;
    /**
     * @private
     * @param {Result} result
     * @param {string} purpose
     * @param {boolean} fallback
     * @param {CallContext|null} ctx
     */
    private safeLog;
    /**
     * For tests and the admin "reset" button.
     * @param {Provider|ChainEntry} provider
     * @returns {Promise<void>}
     */
    clearRest(provider: Provider | ChainEntry): Promise<void>;
}
export type Provider = import("../providers/provider.js").Provider;
export type ChatMessage = import("../providers/provider.js").ChatMessage;
export type GenerateOptions = import("../providers/provider.js").GenerateOptions;
export type BudgetGate = import("./budget-gate.js").BudgetGate;
export type CallContext = import("./call-context.js").CallContext;
export type AiMode = import("./chain-planner.js").AiMode;
/**
 * The Store methods the Router uses (N2's Store provides them).
 */
export type RouterStore = {
    /**
     * Unix seconds, or null
     */
    stateExpiry: (name: string) => Promise<number | null>;
    setState: (name: string, value: string, ttlSeconds: number) => Promise<void>;
    clearState: (name: string) => Promise<void>;
    successfulCallsSince: (provider: string, model: string, since: string) => Promise<number>;
    logUsage: (r: Result, purpose: string, fallback: boolean, ctx?: CallContext | null) => Promise<unknown>;
};
export type RouterOptions = {
    /**
     * epoch milliseconds (runtime.now); must be the Store's clock too
     */
    now?: (() => number) | undefined;
    /**
     * runtime.log
     */
    log?: ((level: "error" | "warn" | "info", message: string) => void) | undefined;
};
export type Limits = Record<string, unknown>;
import { ChainEntry } from './chain-entry.js';
import { Result } from '../providers/result.js';

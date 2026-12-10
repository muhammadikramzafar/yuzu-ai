/**
 * @implements {BudgetGate}
 */
export class Budget implements BudgetGate {
    static PAID_MODES: readonly string[];
    /** Seconds added to limits.total_timeout before a hold counts as stale. */
    static STALE_GRACE: number;
    /** Sweep from reserve() at most this often (seconds). */
    static SWEEP_EVERY: number;
    /** Months of {ai_costs} and {ai_budget} rows kept by cleanup. */
    static KEEP_MONTHS: number;
    /**
     * Settles holds created before `before` (Unix seconds) as spent in full (cost = hold, no tokens,
     * estimated). Shared by sweep() and Store.cleanup(); sends no email.
     * @param {Database} db
     * @param {number} before Unix seconds
     * @param {string|null} [now] "YYYY-MM-DD HH:MM:SS"; default the current time
     * @returns {Promise<number>} holds settled
     */
    static settleStale(db: Database, before: number, now?: string | null): Promise<number>;
    /**
     * @param {Database} db
     * @param {Settings} settings
     * @param {BudgetMailer} mailer
     * @param {BudgetOptions} [opts]
     */
    constructor(db: Database, settings: Settings, mailer: BudgetMailer, opts?: BudgetOptions);
    /** @private */ private db;
    /** @private */ private settings;
    /** @private */ private mailer;
    /** @private */ private clock;
    /** @private */ private log;
    /**
     * Mode is paid, not locked by the host, budget above 0 and the confirmation valid.
     * @returns {Promise<boolean>}
     */
    paidAllowed(): Promise<boolean>;
    /**
     * @param {ChainEntry} entry
     * @param {number} inputTokens
     * @param {number} maxOutputTokens
     * @returns {Promise<Hold|null>}
     */
    reserve(entry: ChainEntry, inputTokens: number, maxOutputTokens: number): Promise<Hold | null>;
    /**
     * Never throws (the Router calls it in `finally`). If it fails, the hold stays and is swept as spent.
     * @param {Hold} hold
     * @param {Result} result
     * @param {number} costMicros
     * @returns {Promise<void>}
     */
    settle(hold: Hold, result: Result, costMicros: number): Promise<void>;
    /** @returns {Promise<BudgetStatus>} */
    status(): Promise<BudgetStatus>;
    /**
     * After a budget increase (AiSettingsForm.save()): un-pause this month if the new budget is
     * above what was spent, and clear the 80% flag if spending is now under 80%.
     * @returns {Promise<void>}
     */
    reopen(): Promise<void>;
    /**
     * Settles every hold older than limits.total_timeout + 120 s as spent in full.
     * @returns {Promise<number>} holds settled
     */
    sweep(): Promise<number>;
    /**
     * The effective mode: free_only when unknown or when the host config locks paid off (allow_paid).
     * @returns {string}
     */
    mode(): string;
    /**
     * ai.budget.monthly_usd in micro-dollars; 0 when unset, not a number, or not above 0.
     * @returns {number}
     */
    budgetMicros(): number;
    /**
     * ai.paid_confirmed is a real true, and set by the host or confirmed for at least this budget.
     * @returns {boolean}
     */
    confirmed(): boolean;
    /** @private */
    private paidAllowedNow;
    /**
     * The host config sets allow_paid to anything but true (legacy hard off), or it reads as false.
     * @private
     */
    private hostLocked;
    /**
     * @private
     * @param {string} slot
     * @param {number} amount
     * @returns {Promise<{ hold: Hold|null, stoppedNow: boolean, wasStopped: boolean }>}
     */
    private take;
    /**
     * The budget is now above the one this month was stopped at.
     * @private
     * @returns {Promise<boolean>}
     */
    private raisedSinceStop;
    /**
     * 80%: set the flag once per month (`warned_at IS NULL`); only the request that set it sends the email.
     * @private
     * @param {string} month
     */
    private checkWarning;
    /**
     * Sweeps from reserve() at most once a minute ({state} budget:sweep).
     * @private
     */
    private maybeSweep;
    /** @private Unix seconds */
    private now;
    /** @private */
    private month;
    /** @private */
    private stamp;
}
export type Database = import("../store/database.js").Database;
export type Settings = import("../config/settings.js").Settings;
export type BudgetMailer = import("./budget-mailer.js").BudgetMailer;
export type BudgetGate = import("./budget-gate.js").BudgetGate;
export type BudgetStatus = import("./budget-gate.js").BudgetStatus;
export type ChainEntry = import("./chain-entry.js").ChainEntry;
export type Result = import("../providers/result.js").Result;
export type LogFn = (level: "error" | "warn" | "info", message: string) => void;
export type BudgetOptions = {
    /**
     * epoch milliseconds (runtime.now); default Date.now
     */
    now?: (() => number) | undefined;
    /**
     * runtime.log
     */
    log?: LogFn | undefined;
};
import { Hold } from './hold.js';

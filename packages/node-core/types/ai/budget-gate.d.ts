/** @typedef {import('./chain-entry.js').ChainEntry} ChainEntry */
/** @typedef {import('./hold.js').Hold} Hold */
/** @typedef {import('../providers/result.js').Result} Result */
/**
 * BudgetGate::status()
 * @typedef {object} BudgetStatus
 * @property {string} month                 YYYY-MM (UTC)
 * @property {number} budget_micros
 * @property {number} spent_micros
 * @property {number} reserved_micros
 * @property {'off'|'ok'|'warning'|'stopped'} state
 * @property {string|null} warned_at
 * @property {string|null} stopped_at
 * @property {string} resets_at             "YYYY-MM-DD HH:MM:SS" UTC, the first second of next month
 */
/**
 * @typedef {object} BudgetGate
 * @property {() => Promise<boolean>} paidAllowed
 * @property {(entry: ChainEntry, inputTokens: number, maxOutputTokens: number) => Promise<Hold|null>} reserve
 *   null = no room in the budget (or paid not allowed): the entry is skipped
 * @property {(hold: Hold, result: Result, costMicros: number) => Promise<void>} settle
 *   releases the hold and records the real cost; called in `finally`, even when the provider threw
 * @property {() => Promise<BudgetStatus>} status
 */
/**
 * The UTC month and the first second of the next month for a clock (shared with N2's Budget).
 * @param {number} nowMs epoch milliseconds
 * @returns {{ month: string, resetsAt: string }}
 */
export function monthWindow(nowMs: number): {
    month: string;
    resetsAt: string;
};
/**
 * The default gate: paid calls are never allowed and no money is ever reserved.
 * @implements {BudgetGate}
 */
export class NoPaidGate implements BudgetGate {
    /** @param {() => number} [now] epoch ms (runtime.now) */
    constructor(now?: () => number);
    /** @private */
    private now;
    /** @returns {Promise<boolean>} */
    paidAllowed(): Promise<boolean>;
    /**
     * @param {ChainEntry} _entry
     * @param {number} _inputTokens
     * @param {number} _maxOutputTokens
     * @returns {Promise<Hold|null>}
     */
    reserve(_entry: ChainEntry, _inputTokens: number, _maxOutputTokens: number): Promise<Hold | null>;
    /**
     * Nothing to settle: this gate never hands out a hold. Never throws (it runs in `finally`).
     * @param {Hold} _hold
     * @param {Result} _result
     * @param {number} _costMicros
     * @returns {Promise<void>}
     */
    settle(_hold: Hold, _result: Result, _costMicros: number): Promise<void>;
    /** @returns {Promise<BudgetStatus>} */
    status(): Promise<BudgetStatus>;
}
export type ChainEntry = import("./chain-entry.js").ChainEntry;
export type Hold = import("./hold.js").Hold;
export type Result = import("../providers/result.js").Result;
/**
 * BudgetGate::status()
 */
export type BudgetStatus = {
    /**
     * YYYY-MM (UTC)
     */
    month: string;
    budget_micros: number;
    spent_micros: number;
    reserved_micros: number;
    state: "off" | "ok" | "warning" | "stopped";
    warned_at: string | null;
    stopped_at: string | null;
    /**
     * "YYYY-MM-DD HH:MM:SS" UTC, the first second of next month
     */
    resets_at: string;
};
export type BudgetGate = {
    paidAllowed: () => Promise<boolean>;
    /**
     *   null = no room in the budget (or paid not allowed): the entry is skipped
     */
    reserve: (entry: ChainEntry, inputTokens: number, maxOutputTokens: number) => Promise<Hold | null>;
    /**
     *   releases the hold and records the real cost; called in `finally`, even when the provider threw
     */
    settle: (hold: Hold, result: Result, costMicros: number) => Promise<void>;
    status: () => Promise<BudgetStatus>;
};

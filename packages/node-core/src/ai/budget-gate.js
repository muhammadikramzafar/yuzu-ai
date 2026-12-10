// @ts-check
/**
 * Port of Ai\BudgetGate (interface) and Ai\NoPaidGate.
 *
 * The Router's only way to a paid call (spec v0.2, sections 0 and 3.6): paidAllowed() checks
 * mode, host lock, budget and confirmation; reserve() takes the money atomically. A paid entry is
 * called only while the Router holds a Hold for it. Every method is async in Node (implementations
 * may read the store); NoPaidGate answers without I/O.
 */

import { utcStamp } from '../support/php.js';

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
export function monthWindow(nowMs) {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return {
    month: `${String(y).padStart(4, '0')}-${String(m + 1).padStart(2, '0')}`,
    resetsAt: utcStamp(Date.UTC(y, m + 1, 1) / 1000),
  };
}

/**
 * The default gate: paid calls are never allowed and no money is ever reserved.
 * @implements {BudgetGate}
 */
export class NoPaidGate {
  /** @param {() => number} [now] epoch ms (runtime.now) */
  constructor(now = () => Date.now()) {
    /** @private */
    this.now = now;
  }

  /** @returns {Promise<boolean>} */
  async paidAllowed() {
    return false;
  }

  /**
   * @param {ChainEntry} _entry
   * @param {number} _inputTokens
   * @param {number} _maxOutputTokens
   * @returns {Promise<Hold|null>}
   */
  async reserve(_entry, _inputTokens, _maxOutputTokens) {
    return null;
  }

  /**
   * Nothing to settle: this gate never hands out a hold. Never throws (it runs in `finally`).
   * @param {Hold} _hold
   * @param {Result} _result
   * @param {number} _costMicros
   * @returns {Promise<void>}
   */
  async settle(_hold, _result, _costMicros) {}

  /** @returns {Promise<BudgetStatus>} */
  async status() {
    const { month, resetsAt } = monthWindow(this.now());
    return {
      month,
      budget_micros: 0,
      spent_micros: 0,
      reserved_micros: 0,
      state: 'off',
      warned_at: null,
      stopped_at: null,
      resets_at: resetsAt,
    };
  }
}

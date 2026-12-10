// @ts-check
/**
 * Port of Ai\Budget: the monthly AI budget (spec/v0.2.md 3.6 and 3.7), the gate every paid call
 * goes through.
 *
 * Money is integer micro-dollars; the period is the UTC calendar month. A reservation is one
 * conditional UPDATE (`… WHERE spent + reserved + hold <= budget`), serialised by the database on
 * every store (spec/v0.3.md 7.5; the SQL is in budget-sql.js). Holds that are never settled are
 * swept as spent in full.
 */

import { Hold } from './hold.js';
import { monthWindow } from './budget-gate.js';
import { settleHold, take } from './budget-sql.js';
import { errorClass } from '../support/errors.js';
import { mbSubstr, phpExplode, phpFloat, phpIsNumeric, phpRound, phpTrim, utcStamp } from '../support/php.js';
import { dbNow } from '../store/database.js';

/** @typedef {import('../store/database.js').Database} Database */
/** @typedef {import('../config/settings.js').Settings} Settings */
/** @typedef {import('./budget-mailer.js').BudgetMailer} BudgetMailer */
/** @typedef {import('./budget-gate.js').BudgetGate} BudgetGate */
/** @typedef {import('./budget-gate.js').BudgetStatus} BudgetStatus */
/** @typedef {import('./chain-entry.js').ChainEntry} ChainEntry */
/** @typedef {import('../providers/result.js').Result} Result */
/** @typedef {(level: 'error'|'warn'|'info', message: string) => void} LogFn */

/**
 * @typedef {object} BudgetOptions
 * @property {() => number} [now]   epoch milliseconds (runtime.now); default Date.now
 * @property {LogFn} [log]          runtime.log
 */

/** Sanity cap on the budget (USD); the panel allows up to 10,000. */
const MAX_USD = 1_000_000.0;

/**
 * @implements {BudgetGate}
 */
export class Budget {
  static PAID_MODES = Object.freeze(['free_first', 'paid_first', 'paid_only']);

  /** Seconds added to limits.total_timeout before a hold counts as stale. */
  static STALE_GRACE = 120;

  /** Sweep from reserve() at most this often (seconds). */
  static SWEEP_EVERY = 60;

  /** Months of {ai_costs} and {ai_budget} rows kept by cleanup. */
  static KEEP_MONTHS = 24;

  /**
   * @param {Database} db
   * @param {Settings} settings
   * @param {BudgetMailer} mailer
   * @param {BudgetOptions} [opts]
   */
  constructor(db, settings, mailer, opts = {}) {
    /** @private */ this.db = db;
    /** @private */ this.settings = settings;
    /** @private */ this.mailer = mailer;
    /** @private */ this.clock = opts.now ?? (() => Date.now());
    /** @private */ this.log = opts.log ?? (() => {});
  }

  // ---- Gate ---------------------------------------------------------------

  /**
   * Mode is paid, not locked by the host, budget above 0 and the confirmation valid.
   * @returns {Promise<boolean>}
   */
  async paidAllowed() {
    return this.paidAllowedNow();
  }

  /**
   * @param {ChainEntry} entry
   * @param {number} inputTokens
   * @param {number} maxOutputTokens
   * @returns {Promise<Hold|null>}
   */
  async reserve(entry, inputTokens, maxOutputTokens) {
    if (entry.billing !== 'paid' || entry.price === null || !this.paidAllowedNow()) {
      return null;
    }
    try {
      await this.maybeSweep();
      // The most the call can cost under the estimate: input × 1.25 plus the full output cap.
      // At least 1 micro, so the reservation UPDATE always changes the row (MySQL counts changed rows).
      const input = Math.floor((Math.max(0, Math.trunc(inputTokens)) * 5 + 3) / 4);
      const micros = Math.max(1, entry.price.micros(input, Math.max(0, Math.trunc(maxOutputTokens))));
      const slot = mbSubstr(entry.slot(), 0, 170);

      let t = await this.take(slot, micros);
      if (t.hold === null && t.wasStopped && !t.stoppedNow && (await this.raisedSinceStop())) {
        // The budget was raised in host config (the panel calls reopen() itself): reopen and try once more.
        await this.reopen();
        t = await this.take(slot, micros);
      }
      if (t.stoppedNow) {
        await this.mailer.send('stopped', await this.status());
      }
      return t.hold;
    } catch (e) {
      // No hold, no call: a database problem can only make paid models unavailable.
      this.log('error', 'budget reservation failed (' + errorClass(e) + ')');
      return null;
    }
  }

  /**
   * Never throws (the Router calls it in `finally`). If it fails, the hold stays and is swept as spent.
   * @param {Hold} hold
   * @param {Result} result
   * @param {number} costMicros
   * @returns {Promise<void>}
   */
  async settle(hold, result, costMicros) {
    try {
      const [provider, model] = splitSlot(hold.slot);
      const done = await settleHold(this.db, {
        id: hold.id,
        month: hold.month,
        hold: hold.micros,
        cost: Math.max(0, Math.trunc(costMicros)),
        provider,
        model,
        input: Math.max(0, Math.trunc(result.inputTokens ?? 0)),
        output: Math.max(0, Math.trunc(result.outputTokens ?? 0)),
        estimated: result.tokensEstimated,
        now: this.stamp(),
      });
      if (done) {
        await this.checkWarning(hold.month);
      }
    } catch (e) {
      this.log('error', 'budget settle failed (' + errorClass(e) + '); the hold will be swept as spent');
    }
  }

  /** @returns {Promise<BudgetStatus>} */
  async status() {
    const nowMs = this.clock();
    const { month, resetsAt } = monthWindow(nowMs);
    const budget = this.budgetMicros();
    const row = await this.db.one('SELECT spent_micros, reserved_micros, warned_at, stopped_at FROM {ai_budget} WHERE month = ?', [month]);
    const spent = intOf(row?.spent_micros);
    const stoppedAt = row?.stopped_at !== null && row?.stopped_at !== undefined ? String(row.stopped_at) : null;

    /** @type {BudgetStatus['state']} */
    let state;
    if (this.mode() === 'free_only' || budget <= 0) {
      state = 'off';
    } else if (stoppedAt !== null || spent >= budget) {
      state = 'stopped';
    } else if (spent * 100 >= budget * 80) {
      state = 'warning';
    } else {
      state = 'ok';
    }

    return {
      month,
      budget_micros: budget,
      spent_micros: spent,
      reserved_micros: intOf(row?.reserved_micros),
      state,
      warned_at: row?.warned_at !== null && row?.warned_at !== undefined ? String(row.warned_at) : null,
      stopped_at: stoppedAt,
      resets_at: resetsAt,
    };
  }

  // ---- Owner actions and upkeep ---------------------------------------------

  /**
   * After a budget increase (AiSettingsForm.save()): un-pause this month if the new budget is
   * above what was spent, and clear the 80% flag if spending is now under 80%.
   * @returns {Promise<void>}
   */
  async reopen() {
    const budget = this.budgetMicros();
    if (budget <= 0) {
      return;
    }
    const month = this.month();
    await this.db.run('UPDATE {ai_budget} SET stopped_at = NULL WHERE month = ? AND spent_micros < ?', [month, budget]);
    // PHP: "spent_micros * 100 < ? * 80"; the product is computed here so Postgres types the
    // parameter as BIGINT (its int4 inference from "? * 80" would overflow above 2,147 USD).
    await this.db.run('UPDATE {ai_budget} SET warned_at = NULL WHERE month = ? AND spent_micros * 100 < ?', [month, budget * 80]);
  }

  /**
   * Settles every hold older than limits.total_timeout + 120 s as spent in full.
   * @returns {Promise<number>} holds settled
   */
  async sweep() {
    const timeout = Math.max(1, this.settings.int('limits.total_timeout', 40));
    const count = await Budget.settleStale(this.db, this.now() - timeout - Budget.STALE_GRACE, this.stamp());
    if (count > 0) {
      await this.checkWarning(this.month());
    }
    return count;
  }

  /**
   * Settles holds created before `before` (Unix seconds) as spent in full (cost = hold, no tokens,
   * estimated). Shared by sweep() and Store.cleanup(); sends no email.
   * @param {Database} db
   * @param {number} before Unix seconds
   * @param {string|null} [now] "YYYY-MM-DD HH:MM:SS"; default the current time
   * @returns {Promise<number>} holds settled
   */
  static async settleStale(db, before, now = null) {
    const stamp = now ?? dbNow(Date.now());
    let count = 0;
    const stale = await db.all('SELECT id, month, slot, micros FROM {ai_holds} WHERE created_at < ? ORDER BY id LIMIT 500', [before]);
    for (const h of stale) {
      const [provider, model] = splitSlot(String(h.slot));
      const micros = intOf(h.micros);
      const done = await settleHold(db, {
        id: intOf(h.id),
        month: String(h.month),
        hold: micros,
        cost: micros,
        provider,
        model,
        input: 0,
        output: 0,
        estimated: true,
        now: stamp,
      });
      if (done) {
        count++;
      }
    }
    return count;
  }

  // ---- Settings reads ---------------------------------------------------------

  /**
   * The effective mode: free_only when unknown or when the host config locks paid off (allow_paid).
   * @returns {string}
   */
  mode() {
    const mode = this.settings.get('ai.mode', 'free_only');
    if (typeof mode !== 'string' || !Budget.PAID_MODES.includes(mode) || this.hostLocked()) {
      return 'free_only';
    }
    return mode;
  }

  /**
   * ai.budget.monthly_usd in micro-dollars; 0 when unset, not a number, or not above 0.
   * @returns {number}
   */
  budgetMicros() {
    return micros(this.settings.get('ai.budget.monthly_usd', 0));
  }

  /**
   * ai.paid_confirmed is a real true, and set by the host or confirmed for at least this budget.
   * @returns {boolean}
   */
  confirmed() {
    if (!this.settings.strictTrue('ai.paid_confirmed')) {
      return false;
    }
    if (this.settings.hostSets('ai.paid_confirmed')) {
      return true;
    }
    const budget = this.budgetMicros();
    return budget > 0 && micros(this.settings.get('ai.paid_confirmed_budget', 0)) >= budget;
  }

  // ---- Internals ----------------------------------------------------------------

  /** @private */
  paidAllowedNow() {
    return this.mode() !== 'free_only' && this.budgetMicros() > 0 && this.confirmed();
  }

  /**
   * The host config sets allow_paid to anything but true (legacy hard off), or it reads as false.
   * @private
   */
  hostLocked() {
    if (this.settings.hostSets('allow_paid') && this.settings.get('allow_paid') !== true) {
      return true;
    }
    return this.settings.get('allow_paid') === false;
  }

  /**
   * @private
   * @param {string} slot
   * @param {number} amount
   * @returns {Promise<{ hold: Hold|null, stoppedNow: boolean, wasStopped: boolean }>}
   */
  async take(slot, amount) {
    const month = this.month();
    const r = await take(this.db, {
      month,
      slot,
      micros: amount,
      budget: this.budgetMicros(),
      now: this.stamp(),
      unix: this.now(),
    });
    return {
      hold: r.holdId !== null ? new Hold(r.holdId, month, amount, slot) : null,
      stoppedNow: r.stoppedNow,
      wasStopped: r.wasStopped,
    };
  }

  /**
   * The budget is now above the one this month was stopped at.
   * @private
   * @returns {Promise<boolean>}
   */
  async raisedSinceStop() {
    const at = await this.db.value('SELECT value FROM {state} WHERE name = ? AND expires_at > ?', ['budget:stopped:' + this.month(), this.now()]);
    return at !== null && this.budgetMicros() > intOf(at);
  }

  /**
   * 80%: set the flag once per month (`warned_at IS NULL`); only the request that set it sends the email.
   * @private
   * @param {string} month
   */
  async checkWarning(month) {
    const budget = this.budgetMicros();
    if (budget <= 0 || month !== this.month()) {
      return;
    }
    const set = (await this.db.run(
      'UPDATE {ai_budget} SET warned_at = ? WHERE month = ? AND warned_at IS NULL AND spent_micros * 100 >= ?',
      [this.stamp(), month, budget * 80],
    )).changes === 1;
    if (set) {
      await this.mailer.send('warning', await this.status());
    }
  }

  /**
   * Sweeps from reserve() at most once a minute ({state} budget:sweep).
   * @private
   */
  async maybeSweep() {
    const now = this.now();
    const until = await this.db.value("SELECT expires_at FROM {state} WHERE name = 'budget:sweep'");
    if (until !== null && intOf(until) > now) {
      return;
    }
    await this.db.replace('state', { name: 'budget:sweep', value: '1', expires_at: now + Budget.SWEEP_EVERY });
    await this.sweep();
  }

  /** @private Unix seconds */
  now() {
    return Math.floor(this.clock() / 1000);
  }

  /** @private */
  month() {
    return utcStamp(this.now()).slice(0, 7);
  }

  /** @private */
  stamp() {
    return utcStamp(this.now());
  }
}

/**
 * USD (number or numeric string) → micro-dollars, capped; 0 for anything else or ≤ 0.
 * @param {unknown} usd
 * @returns {number}
 */
function micros(usd) {
  let v = usd;
  if (typeof v === 'string' && phpIsNumeric(phpTrim(v))) {
    v = phpFloat(phpTrim(v));
  }
  if (typeof v !== 'number') {
    return 0;
  }
  if (!Number.isFinite(v) || v <= 0) {
    return 0;
  }
  return phpRound(Math.min(v, MAX_USD) * 1_000_000);
}

/**
 * Provider and model from "provider:model" (≤ 40 and ≤ 120 characters).
 * @param {string} slot
 * @returns {[string, string]}
 */
function splitSlot(slot) {
  const parts = phpExplode(':', slot, 2);
  return [mbSubstr(parts[0] ?? '', 0, 40), mbSubstr(parts[1] ?? '', 0, 120)];
}

/**
 * (int) of a database value: drivers return BIGINT and SUM as numbers or strings.
 * @param {unknown} v
 * @returns {number}
 */
function intOf(v) {
  if (typeof v === 'number') {
    return Math.trunc(v);
  }
  if (typeof v === 'string' && v !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }
  return 0;
}

// @ts-check
/**
 * Port of Ai\ChainPlanner: the order the Router tries chain entries in (spec/v0.2.md 2.2). Pure
 * functions, no I/O. Pinned by the `chain_order` group of spec/fixtures/routing.json.
 *
 * | mode       | chat                  | translate, summary, test (helper calls) |
 * |------------|-----------------------|-----------------------------------------|
 * | free_only  | free                  | free                                    |
 * | free_first | free, then paid       | free, then paid                         |
 * | paid_first | paid, then free       | free, then paid (helper calls are small)|
 * | paid_only  | paid                  | paid                                    |
 *
 * Within each group the chain order is kept. An unknown mode is free_only.
 */

import { ChainEntry } from './chain-entry.js';

/** @typedef {'free_only'|'free_first'|'paid_first'|'paid_only'} AiMode */

export class ChainPlanner {
  /** @type {readonly AiMode[]} */
  static MODES = Object.freeze(/** @type {AiMode[]} */ (['free_only', 'free_first', 'paid_first', 'paid_only']));

  /**
   * Any value that is not a known mode reads as free_only (the safe default).
   * @param {unknown} mode
   * @returns {AiMode}
   */
  static mode(mode) {
    return typeof mode === 'string' && ChainPlanner.MODES.includes(/** @type {AiMode} */ (mode))
      ? /** @type {AiMode} */ (mode)
      : 'free_only';
  }

  /**
   * @param {readonly unknown[]} entries in chain order; anything that isn't a ChainEntry is ignored
   * @param {string} mode
   * @param {string} purpose
   * @returns {ChainEntry[]}
   */
  static order(entries, mode, purpose) {
    /** @type {ChainEntry[]} */
    const free = [];
    /** @type {ChainEntry[]} */
    const paid = [];
    for (const entry of entries) {
      if (!(entry instanceof ChainEntry)) {
        continue;
      }
      // Only an exact "free" is free; anything else can only be paid
      if (entry.billing === 'free') {
        free.push(entry);
      } else {
        paid.push(entry);
      }
    }
    switch (ChainPlanner.mode(mode)) {
      case 'free_first':
        return [...free, ...paid];
      case 'paid_first':
        return purpose === 'chat' ? [...paid, ...free] : [...free, ...paid];
      case 'paid_only':
        return paid;
      default:
        return free;
    }
  }
}

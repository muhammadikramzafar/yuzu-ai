/** @typedef {'free_only'|'free_first'|'paid_first'|'paid_only'} AiMode */
export class ChainPlanner {
    /** @type {readonly AiMode[]} */
    static MODES: readonly AiMode[];
    /**
     * Any value that is not a known mode reads as free_only (the safe default).
     * @param {unknown} mode
     * @returns {AiMode}
     */
    static mode(mode: unknown): AiMode;
    /**
     * @param {readonly unknown[]} entries in chain order; anything that isn't a ChainEntry is ignored
     * @param {string} mode
     * @param {string} purpose
     * @returns {ChainEntry[]}
     */
    static order(entries: readonly unknown[], mode: string, purpose: string): ChainEntry[];
}
export type AiMode = "free_only" | "free_first" | "paid_first" | "paid_only";
import { ChainEntry } from './chain-entry.js';

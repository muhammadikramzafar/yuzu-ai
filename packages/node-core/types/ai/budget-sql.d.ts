/**
 * Reserves `micros` if it fits; otherwise stops the month (once).
 * @param {Database} db
 * @param {TakeInput} t
 * @returns {Promise<TakeResult>}
 */
export function take(db: Database, t: TakeInput): Promise<TakeResult>;
/**
 * Releases a hold and books its cost. False when the hold was already settled or swept.
 * @param {Database} db
 * @param {SettleInput} s
 * @returns {Promise<boolean>}
 */
export function settleHold(db: Database, s: SettleInput): Promise<boolean>;
/**
 * True for errors after which the database rolled the whole transaction back and running it
 * again is safe: MySQL/MariaDB deadlock (1213) and lock wait timeout (1205), Postgres deadlock
 * (40P01) and serialization failure (40001).
 * @param {unknown} e
 * @returns {boolean}
 */
export function isRetryableTxError(e: unknown): boolean;
export type Database = import("../store/database.js").Database;
export type TakeInput = {
    /**
     * YYYY-MM
     */
    month: string;
    /**
     * provider:model (≤ 170 characters)
     */
    slot: string;
    /**
     * the hold (≥ 1)
     */
    micros: number;
    /**
     * budget in micro-dollars
     */
    budget: number;
    /**
     * "YYYY-MM-DD HH:MM:SS"
     */
    now: string;
    /**
     * Unix seconds
     */
    unix: number;
};
export type TakeResult = {
    /**
     * the new {ai_holds} id, or null when refused
     */
    holdId: number | null;
    /**
     * this reservation stopped the month
     */
    stoppedNow: boolean;
    /**
     * refused, and the month was already stopped
     */
    wasStopped: boolean;
};
export type SettleInput = {
    id: number;
    month: string;
    /**
     * the hold's micros
     */
    hold: number;
    /**
     * booked cost (≥ 0)
     */
    cost: number;
    provider: string;
    model: string;
    /**
     * reported input tokens (0 when unknown)
     */
    input: number;
    output: number;
    estimated: boolean;
    now: string;
};

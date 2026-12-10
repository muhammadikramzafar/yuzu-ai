export class Cost {
    /**
     * Conservative token estimate: ceil(UTF-8 bytes / 3).
     * @param {string} text
     * @returns {number}
     */
    static tokens(text: string): number;
    /**
     * Messages: sum of tokens(content) + 4 per message + 3. Structured content (parts) counts as its
     * JSON, which can only over-count.
     * @param {unknown[]} messages
     * @returns {number}
     */
    static messageTokens(messages: unknown[]): number;
    /**
     * Micro-dollars for a finished paid call; also sets r.costMicros, r.tokensEstimated and
     * r.billing ('paid': only paid entries are priced). See the PHP doc block for the table:
     * 2xx with both counts → price.micros(in, out); a count missing → estimated (input:
     * messageTokens(), output: tokens(text), or maxOutputTokens for an empty answer, else the full
     * hold); 4xx/5xx → 0; no HTTP answer → the full hold, estimated. No HTTP status but status "ok"
     * is priced as a 200.
     * @param {Result} r
     * @param {Price} price
     * @param {unknown[]} messages the messages sent
     * @param {Hold} hold
     * @param {number|null} [maxOutputTokens] the call's max_output_tokens
     * @returns {number}
     */
    static of(r: Result, price: Price, messages: unknown[], hold: Hold, maxOutputTokens?: number | null): number;
}
export type Result = import("../providers/result.js").Result;
export type Price = import("./price.js").Price;
export type Hold = import("./hold.js").Hold;

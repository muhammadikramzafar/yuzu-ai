/**
 * UTC stamp → "Y-m-d H:i <zone>" in the zone, or null when PHP's DateTimeZone would refuse it.
 * PHP accepts zone names case-insensitively and reports the canonical name.
 * @param {string} utc
 * @param {string} zone
 * @param {Set<string>|null} zones
 * @returns {string|null}
 */
export function localTime(utc: string, zone: string, zones: Set<string> | null): string | null;
export class AdminApi {
    /** Fixed AED per USD peg, for the panel (spec/v0.2.md conventions). */
    static AED_RATE: number;
    /** Tokens assumed for one answer when estimating its cost (spec/v0.2.md 6.1). */
    static ANSWER_INPUT_TOKENS: number;
    static ANSWER_OUTPUT_TOKENS: number;
    /**
     * A cell a spreadsheet won't run as a formula: cells starting with = + - (at sign), tab or CR get a leading quote.
     * @param {unknown} v
     * @returns {string}
     */
    static csvCell(v: unknown): string;
    /**
     * @param {Record<string, unknown>} [data]
     * @returns {YuzuResponse}
     */
    static "__#private@#ok"(data?: Record<string, unknown>): YuzuResponse;
    /**
     * @param {Yuzu} yuzu
     * @param {Auth} auth
     * @param {string} [publicApi]
     * @param {string} [path]
     * @param {Record<string, unknown>} [crawlerOptions]
     * @param {string} [assetsDir] resources folder of the admin assets (default `admin`)
     */
    constructor(yuzu: Yuzu, auth: Auth, publicApi?: string, path?: string, crawlerOptions?: Record<string, unknown>, assetsDir?: string);
    /**
     * @param {YuzuRequest} request
     * @returns {Promise<YuzuResponse>}
     */
    handle(request: YuzuRequest): Promise<YuzuResponse>;
    #private;
}
/**
 * A cell a spreadsheet won't run as a formula: cells starting with = + - (at sign), tab or CR get a leading quote.
 * @param {unknown} v
 * @returns {string}
 */
export function csvCell(v: unknown): string;
export type Yuzu = import("../yuzu.js").Yuzu;
export type Auth = import("./auth.js").Auth;
export type ChainEntry = import("../ai/chain-entry.js").ChainEntry;
export type Price = import("../ai/price.js").Price;
export type Provider = import("../providers/provider.js").Provider;
export type Result = import("../providers/result.js").Result;
export type Body = Record<string, any>;
export type Query = Record<string, unknown>;
export type Handler = (request: YuzuRequest, body: Body, query: Query, id: number | null) => Promise<YuzuResponse>;
import { YuzuRequest } from '../http/request.js';
import { YuzuResponse } from '../http/response.js';

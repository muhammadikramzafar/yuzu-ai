/** Port of Providers\Result. */
/**
 * ok, rate_limited, server_error, timeout, network, auth, not_found, billing, bad_request,
 * malformed, refused, unavailable
 * @typedef {'ok'|'rate_limited'|'server_error'|'timeout'|'network'|'auth'|'not_found'|'billing'|'bad_request'|'malformed'|'refused'|'unavailable'} ResultStatus
 */
/** A normalised answer, or failure, from one AI provider call. Mutable, as in PHP. */
export class Result {
    /** Statuses that mean "try the next provider": the request may work elsewhere or later. */
    static TRANSIENT: readonly string[];
    /**
     * Statuses that mean the provider is misconfigured: rest it for a while and show it to the admin.
     * 'billing': the provider refused for an account reason (no credit, payment needed).
     */
    static BROKEN: readonly string[];
    /**
     * @param {string} reason
     * @returns {Result}
     */
    static unavailable(reason: string): Result;
    ok: boolean;
    /** @type {ResultStatus|string} */
    status: ResultStatus | string;
    text: string;
    provider: string;
    model: string;
    /** @type {number|null} */
    httpStatus: number | null;
    /** @type {number|null} */
    inputTokens: number | null;
    /** @type {number|null} */
    outputTokens: number | null;
    /** @type {number|null} */
    totalTokens: number | null;
    latencyMs: number;
    /** Seconds from a Retry-After header. @type {number|null} */
    retryAfter: number | null;
    /** @type {string|null} */
    error: string | null;
    /** Estimated cost of this call in micro-dollars (1 USD = 1,000,000); 0 for free entries. Set by Cost.of(). */
    costMicros: number;
    /** True when the cost used estimated token counts (usage missing, or no HTTP answer). */
    tokensEstimated: boolean;
    /** Billing class of the entry that made the call: 'free' or 'paid'. Not the same thing as status 'billing'. @type {'free'|'paid'} */
    billing: "free" | "paid";
    /** @returns {boolean} */
    transient(): boolean;
    /** @returns {boolean} */
    broken(): boolean;
}
/**
 * ok, rate_limited, server_error, timeout, network, auth, not_found, billing, bad_request,
 * malformed, refused, unavailable
 */
export type ResultStatus = "ok" | "rate_limited" | "server_error" | "timeout" | "network" | "auth" | "not_found" | "billing" | "bad_request" | "malformed" | "refused" | "unavailable";

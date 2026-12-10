// @ts-check
/** Port of Providers\Result. */

/**
 * ok, rate_limited, server_error, timeout, network, auth, not_found, billing, bad_request,
 * malformed, refused, unavailable
 * @typedef {'ok'|'rate_limited'|'server_error'|'timeout'|'network'|'auth'|'not_found'|'billing'|'bad_request'|'malformed'|'refused'|'unavailable'} ResultStatus
 */

/** A normalised answer, or failure, from one AI provider call. Mutable, as in PHP. */
export class Result {
  /** Statuses that mean "try the next provider": the request may work elsewhere or later. */
  static TRANSIENT = Object.freeze(['rate_limited', 'server_error', 'timeout', 'network']);

  /**
   * Statuses that mean the provider is misconfigured: rest it for a while and show it to the admin.
   * 'billing': the provider refused for an account reason (no credit, payment needed).
   */
  static BROKEN = Object.freeze(['auth', 'not_found', 'billing']);

  constructor() {
    this.ok = false;
    /** @type {ResultStatus|string} */
    this.status = 'network';
    this.text = '';
    this.provider = '';
    this.model = '';
    /** @type {number|null} */
    this.httpStatus = null;
    /** @type {number|null} */
    this.inputTokens = null;
    /** @type {number|null} */
    this.outputTokens = null;
    /** @type {number|null} */
    this.totalTokens = null;
    this.latencyMs = 0;
    /** Seconds from a Retry-After header. @type {number|null} */
    this.retryAfter = null;
    /** @type {string|null} */
    this.error = null;
    /** Estimated cost of this call in micro-dollars (1 USD = 1,000,000); 0 for free entries. Set by Cost.of(). */
    this.costMicros = 0;
    /** True when the cost used estimated token counts (usage missing, or no HTTP answer). */
    this.tokensEstimated = false;
    /** Billing class of the entry that made the call: 'free' or 'paid'. Not the same thing as status 'billing'. @type {'free'|'paid'} */
    this.billing = 'free';
  }

  /** @returns {boolean} */
  transient() {
    return Result.TRANSIENT.includes(this.status);
  }

  /** @returns {boolean} */
  broken() {
    return Result.BROKEN.includes(this.status);
  }

  /**
   * @param {string} reason
   * @returns {Result}
   */
  static unavailable(reason) {
    const r = new Result();
    r.status = 'unavailable';
    r.error = reason;
    return r;
  }
}

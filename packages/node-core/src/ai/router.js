// @ts-check
/**
 * Port of Ai\Router: tries chain entries in the order the AI mode gives (ChainPlanner) until one
 * answers (spec/v0.2.md 2.2). A rate-limited or broken entry rests for a while (cooldown); a free
 * entry over its daily cap is skipped; a region-restricted free tier is skipped unless the
 * visitor's country is known and allowed; every call is logged.
 *
 * Free-only guard (spec/v0.2.md section 0): a paid entry is called only in a paid mode, when the
 * gate allows paid calls and only while the Router holds a Hold from BudgetGate.reserve() for it.
 * No hold, no call. The hold is settled in `finally`, whether the call answers, fails or throws.
 *
 * Node differences (spec/v0.3.md 11): every method that reads the store is async; the default
 * context of within() is a field of this instance (one Router per request scope), not
 * AsyncLocalStorage; per-call limit overrides are a local copy, never written to the instance, so
 * two calls on one Router can't see each other's overrides.
 */

import { Defaults } from '../config/defaults.js';
import { InvalidArgumentError, errorClass } from '../support/errors.js';
import { phpFloat, phpInt, phpIsNumeric, utcStamp } from '../support/php.js';
import { Result } from '../providers/result.js';
import { ChainEntry } from './chain-entry.js';
import { ChainPlanner } from './chain-planner.js';
import { Cost } from './cost.js';
import { Geo } from './geo.js';
import { Hold } from './hold.js';
import { NoPaidGate } from './budget-gate.js';

/** @typedef {import('../providers/provider.js').Provider} Provider */
/** @typedef {import('../providers/provider.js').ChatMessage} ChatMessage */
/** @typedef {import('../providers/provider.js').GenerateOptions} GenerateOptions */
/** @typedef {import('./budget-gate.js').BudgetGate} BudgetGate */
/** @typedef {import('./call-context.js').CallContext} CallContext */
/** @typedef {import('./chain-planner.js').AiMode} AiMode */

/**
 * The Store methods the Router uses (N2's Store provides them).
 * @typedef {object} RouterStore
 * @property {(name: string) => Promise<number|null>} stateExpiry          Unix seconds, or null
 * @property {(name: string, value: string, ttlSeconds: number) => Promise<void>} setState
 * @property {(name: string) => Promise<void>} clearState
 * @property {(provider: string, model: string, since: string) => Promise<number>} successfulCallsSince
 * @property {(r: Result, purpose: string, fallback: boolean, ctx?: CallContext|null) => Promise<unknown>} logUsage
 */

/**
 * @typedef {object} RouterOptions
 * @property {() => number} [now] epoch milliseconds (runtime.now); must be the Store's clock too
 * @property {(level: 'error'|'warn'|'info', message: string) => void} [log] runtime.log
 */

/** @typedef {Record<string, unknown>} Limits */

export class Router {
  /**
   * @param {readonly (ChainEntry|Provider)[]} entries in chain order; a bare Provider is a free, unrestricted entry
   * @param {RouterStore} store
   * @param {Limits} limits max_output_tokens, temperature, connect_timeout, timeout, total_timeout,
   *   per_provider_day, cooldown_rate_limit, cooldown_broken; missing or non-numeric ones use the defaults
   * @param {BudgetGate|null} [gate] null = NoPaidGate (paid never allowed)
   * @param {string} [mode] free_only, free_first, paid_first or paid_only; anything else is free_only
   * @param {RouterOptions} [options]
   */
  constructor(entries, store, limits, gate = null, mode = 'free_only', options = {}) {
    /** @type {ChainEntry[]} */
    const list = [];
    for (const entry of entries) {
      if (entry instanceof ChainEntry) {
        list.push(entry);
      } else if (isProvider(entry)) {
        list.push(new ChainEntry(entry));
      } else {
        throw new InvalidArgumentError('Yuzu: the Router takes ChainEntry or Provider objects');
      }
    }
    /** @private @readonly @type {readonly ChainEntry[]} */
    this.list = Object.freeze(list);
    /** @private @readonly */
    this.store = store;
    /** @private @readonly @type {() => number} */
    this.now = options.now ?? (() => Date.now());
    /** @private @readonly */
    this.log = options.log ?? (() => {});
    /** @private @readonly @type {BudgetGate} */
    this.gate = gate ?? new NoPaidGate(this.now);
    /** @private @readonly @type {AiMode} */
    this.aiMode = ChainPlanner.mode(mode);
    // Missing or empty limits fall back to the defaults, so a bad setting can't stop every chat
    /** @type {Limits} */
    const merged = Object.create(null);
    const given = limits !== null && typeof limits === 'object' ? limits : {};
    for (const [name, value] of Object.entries(given)) {
      merged[name] = value;
    }
    const defaults = /** @type {Limits} */ (Defaults.all().limits);
    for (const [name, value] of Object.entries(defaults)) {
      if (!Object.hasOwn(given, name) || given[name] === null || !phpIsNumeric(given[name])) {
        merged[name] = value;
      }
    }
    /** @private @readonly @type {Readonly<Limits>} */
    this.limits = Object.freeze(merged);
    /** Default context for generate() calls that pass none (see within()). @private @type {CallContext|null} */
    this.context = null;
  }

  /**
   * The effective AI mode this router runs in.
   * @returns {AiMode}
   */
  mode() {
    return this.aiMode;
  }

  /**
   * Every entry, in chain order (free and paid, whatever the mode).
   * @returns {ChainEntry[]}
   */
  entries() {
    return [...this.list];
  }

  /**
   * True when at least one entry could ever be tried in this mode: free entries (not in
   * paid_only), plus paid ones in a paid mode, whatever the budget's state.
   * @returns {boolean}
   */
  ready() {
    return this.count() > 0;
  }

  /**
   * The number of entries ready() counts (the same set for every purpose; only the order differs).
   * @returns {number}
   */
  count() {
    return ChainPlanner.order(this.list, this.aiMode, 'chat').length;
  }

  /**
   * @param {string} [purpose]
   * @returns {ChainEntry[]} in the order a call with this purpose would try them (for the overview)
   */
  plan(purpose = 'chat') {
    return ChainPlanner.order(this.list, this.aiMode, purpose);
  }

  /**
   * Runs fn with ctx as the default context for generate() calls that pass none, so nested helper
   * calls (QueryTranslator) carry the conversation and the visitor's country. The previous
   * context is restored when fn settles.
   * @template T
   * @param {CallContext} ctx
   * @param {() => T|Promise<T>} fn
   * @returns {Promise<T>}
   */
  async within(ctx, fn) {
    const saved = this.context;
    this.context = ctx;
    try {
      return await fn();
    } finally {
      this.context = saved;
    }
  }

  /**
   * @param {ChatMessage[]} messages
   * @param {string} [purpose] chat, translate, summary, test, …
   * @param {Record<string, unknown>} [overrides] limits for this call only, e.g. { max_output_tokens: 300, temperature: 0 }
   * @param {CallContext|null} [ctx] conversation and country; null = the within() context, else none (country unknown)
   * @returns {Promise<Result>}
   */
  async generate(messages, purpose = 'chat', overrides = {}, ctx = null) {
    const context = ctx ?? this.context;
    /** @type {Limits} */
    const limits = Object.assign(Object.create(null), this.limits);
    for (const [name, value] of Object.entries(overrides ?? {})) {
      if (Object.hasOwn(this.limits, name) && this.limits[name] !== null && phpIsNumeric(value)) {
        limits[name] = value;
      }
    }
    return this.attempt(messages, purpose, context, limits);
  }

  /**
   * @private
   * @param {ChatMessage[]} messages
   * @param {string} purpose
   * @param {CallContext|null} ctx
   * @param {Limits} limits
   * @returns {Promise<Result>}
   */
  async attempt(messages, purpose, ctx, limits) {
    const deadline = this.now() / 1000 + phpInt(limits.total_timeout);
    /** @type {Result|null} */
    let last = null;
    let tried = 0;
    let gated = false;

    for (const entry of ChainPlanner.order(this.list, this.aiMode, purpose)) {
      const provider = entry.provider;
      const paid = entry.billing !== 'free';
      if (Router.regionBlocked(entry, ctx)) {
        continue; // not tried: no usage row
      }
      // The daily cap is for free entries; paid entries are limited by the budget instead
      if (await this.resting(provider) || (!paid && await this.overDailyCap(provider, limits))) {
        continue;
      }
      const left = Math.floor(deadline - this.now() / 1000);
      if (left < 3) {
        break;
      }

      /** @type {Required<GenerateOptions>} */
      const options = {
        max_tokens: phpInt(limits.max_output_tokens),
        temperature: phpFloat(limits.temperature),
        connect_timeout: phpInt(limits.connect_timeout),
        timeout: Math.min(phpInt(limits.timeout), left),
      };
      /** @type {Result} */
      let result;
      if (paid) {
        const answer = await this.callPaid(entry, messages, options);
        if (answer === null) {
          gated = true;
          continue;
        }
        result = answer;
      } else {
        result = await provider.generate(messages, options);
        result.billing = 'free';
        result.costMicros = 0;
        result.tokensEstimated = false;
      }
      await this.safeLog(result, purpose, tried > 0, ctx);
      tried++;
      last = result;

      if (result.ok) {
        return result;
      }
      if (result.status === 'rate_limited') {
        await this.rest(provider, Math.max(phpInt(limits.cooldown_rate_limit), phpInt(result.retryAfter)));
      } else if (result.broken()) {
        // Bad key, unknown model or a billing problem: rest it; the admin sees it in the usage log
        await this.rest(provider, phpInt(limits.cooldown_broken));
      } else if (result.status === 'refused') {
        // A content filter refused the request: another model shouldn't be asked to answer it
        break;
      }
      // bad_request, malformed and transient errors: the next provider may well answer
    }

    if (last === null && gated) {
      // Visitors never see this: the public API answers the usual 503 "unavailable"
      return Result.unavailable('budget');
    }
    return last ?? Result.unavailable('No provider available (none set up, all resting or over the daily cap)');
  }

  /**
   * A paid call: only in a paid mode, when the gate allows paid calls, and only while holding a
   * hold for it. null = not called (no hold). The hold is settled in `finally`, also when the
   * provider throws (the error then propagates, as in PHP).
   * @private
   * @param {ChainEntry} entry
   * @param {ChatMessage[]} messages
   * @param {Required<GenerateOptions>} options
   * @returns {Promise<Result|null>}
   */
  async callPaid(entry, messages, options) {
    if (this.aiMode === 'free_only' || entry.price === null || !(await this.gate.paidAllowed())) {
      return null;
    }
    const hold = await this.gate.reserve(entry, Cost.messageTokens(messages), options.max_tokens);
    if (!(hold instanceof Hold)) {
      return null;
    }
    /** @type {Result|null} */
    let result = null;
    try {
      result = await entry.provider.generate(messages, options);
      return result;
    } finally {
      await this.settle(entry, hold, result, messages, options.max_tokens);
    }
  }

  /**
   * Never throws: it runs in `finally`.
   * @private
   * @param {ChainEntry} entry
   * @param {Hold} hold
   * @param {Result|null} answer
   * @param {ChatMessage[]} messages
   * @param {number} maxTokens
   * @returns {Promise<void>}
   */
  async settle(entry, hold, answer, messages, maxTokens) {
    let result = answer;
    if (!(result instanceof Result)) {
      // The provider threw (or returned something that isn't a Result): no HTTP answer is known,
      // so the call costs the full hold
      result = new Result();
      result.provider = safeString(() => entry.provider.provider());
      result.model = safeString(() => entry.provider.model());
      result.status = 'network';
      result.error = 'provider error';
    }
    /** @type {number} */
    let cost;
    try {
      cost = entry.price !== null ? Cost.of(result, entry.price, messages, hold, maxTokens) : hold.micros;
    } catch {
      cost = hold.micros;
      result.billing = 'paid';
      result.costMicros = cost;
      result.tokensEstimated = true;
    }
    try {
      await this.gate.settle(hold, result, cost);
    } catch (e) {
      // A gate must not throw here; if one does, the hold is swept later as spent in full
      this.log('error', 'settling a budget hold failed (' + errorClass(e) + ')');
    }
  }

  /**
   * A region-restricted free tier is tried only for a known, allowed country (unknown = restricted).
   * @private
   * @param {ChainEntry} entry
   * @param {CallContext|null} ctx
   * @returns {boolean}
   */
  static regionBlocked(entry, ctx) {
    if (entry.restrictedRegions.length === 0) {
      return false;
    }
    const country = Geo.normalise(ctx?.country ?? null);
    return !Geo.freeTierAllowed(country) || (country !== null && entry.restrictedRegions.includes(country));
  }

  /**
   * Seconds left of an entry's rest, or 0.
   * @param {Provider|ChainEntry} provider
   * @returns {Promise<number>}
   */
  async restingFor(provider) {
    const until = await this.store.stateExpiry('cooldown:' + provider.slot());
    return until === null ? 0 : Math.max(0, until - Math.floor(this.now() / 1000));
  }

  /**
   * @private
   * @param {Provider} provider
   * @returns {Promise<boolean>}
   */
  async resting(provider) {
    return (await this.restingFor(provider)) > 0;
  }

  /**
   * @private
   * @param {Provider} provider
   * @param {number} seconds
   */
  async rest(provider, seconds) {
    await this.store.setState('cooldown:' + provider.slot(), '1', Math.max(1, Math.min(seconds, 86400)));
  }

  /**
   * @private
   * @param {Provider} provider
   * @param {Limits} limits
   * @returns {Promise<boolean>}
   */
  async overDailyCap(provider, limits) {
    const cap = phpInt(limits.per_provider_day);
    if (cap <= 0) {
      return false;
    }
    const since = utcStamp(Math.floor(this.now() / 1000)).slice(0, 10) + ' 00:00:00';
    return (await this.store.successfulCallsSince(provider.provider(), provider.model(), since)) >= cap;
  }

  /**
   * @private
   * @param {Result} result
   * @param {string} purpose
   * @param {boolean} fallback
   * @param {CallContext|null} ctx
   */
  async safeLog(result, purpose, fallback, ctx) {
    try {
      await this.store.logUsage(result, purpose, fallback, ctx);
    } catch {
      // Logging must never break a chat
    }
  }

  /**
   * For tests and the admin "reset" button.
   * @param {Provider|ChainEntry} provider
   * @returns {Promise<void>}
   */
  async clearRest(provider) {
    await this.store.clearState('cooldown:' + provider.slot());
  }
}

/**
 * @param {unknown} x
 * @returns {x is Provider}
 */
function isProvider(x) {
  if (x === null || typeof x !== 'object') {
    return false;
  }
  const p = /** @type {Record<string, unknown>} */ (x);
  return typeof p.generate === 'function' && typeof p.slot === 'function'
    && typeof p.provider === 'function' && typeof p.model === 'function';
}

/**
 * @param {() => unknown} fn
 * @returns {string}
 */
function safeString(fn) {
  try {
    const v = fn();
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

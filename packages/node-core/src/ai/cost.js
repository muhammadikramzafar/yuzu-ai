// @ts-check
/**
 * Port of Ai\Cost: what a paid call cost, in micro-dollars (spec/v0.2.md 3.3). Every estimate
 * errs high on purpose: bytes / 3 over-counts English (about 4 characters per token) and Arabic
 * (2 bytes per letter).
 */

import { byteLength } from '../support/php.js';
import { phpJsonEncode } from '../support/json.js';

/** @typedef {import('../providers/result.js').Result} Result */
/** @typedef {import('./price.js').Price} Price */
/** @typedef {import('./hold.js').Hold} Hold */

/** JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES */
const JSON_FLAGS = 256 | 64;

export class Cost {
  /**
   * Conservative token estimate: ceil(UTF-8 bytes / 3).
   * @param {string} text
   * @returns {number}
   */
  static tokens(text) {
    return Math.floor((byteLength(text) + 2) / 3);
  }

  /**
   * Messages: sum of tokens(content) + 4 per message + 3. Structured content (parts) counts as its
   * JSON, which can only over-count.
   * @param {unknown[]} messages
   * @returns {number}
   */
  static messageTokens(messages) {
    let total = 3;
    for (const message of messages) {
      /** @type {unknown} */
      let content;
      if (Array.isArray(message) || (message !== null && typeof message === 'object')) {
        const m = /** @type {Record<string, unknown>} */ (message);
        content = Object.hasOwn(m, 'content') && m.content !== null && m.content !== undefined ? m.content : '';
      } else {
        content = message;
      }
      if (typeof content !== 'string') {
        const json = phpJsonEncode(content, JSON_FLAGS);
        content = json === false ? '' : json;
      }
      total += Cost.tokens(/** @type {string} */ (content)) + 4;
    }
    return total;
  }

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
  static of(r, price, messages, hold, maxOutputTokens = null) {
    r.billing = 'paid';
    let http = r.httpStatus;
    if (http === null && r.ok) {
      http = 200;
    }

    if (http !== null && http >= 400 && http <= 599) {
      return set(r, 0, false);
    }
    if (http === null || http < 200 || http > 299) {
      return set(r, hold.micros, true);
    }

    let input = r.inputTokens;
    let output = r.outputTokens;
    if (input !== null && output !== null && input >= 0 && output >= 0) {
      return set(r, price.micros(input, output), false);
    }
    if (input === null || input < 0) {
      input = Cost.messageTokens(messages);
    }
    if (output === null || output < 0) {
      if (r.text !== '') {
        output = Cost.tokens(r.text);
      } else if (maxOutputTokens !== null && maxOutputTokens !== undefined && maxOutputTokens >= 0) {
        output = maxOutputTokens;
      } else {
        // Unknown output size: the hold is the most this call could cost.
        return set(r, Math.max(hold.micros, price.micros(input, 0)), true);
      }
    }
    return set(r, price.micros(input, output), true);
  }
}

/**
 * @param {Result} r
 * @param {number} micros
 * @param {boolean} estimated
 * @returns {number}
 */
function set(r, micros, estimated) {
  r.costMicros = micros;
  r.tokensEstimated = estimated;
  return micros;
}

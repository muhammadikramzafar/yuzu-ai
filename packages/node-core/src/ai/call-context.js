// @ts-check
/** Port of Ai\CallContext. */

import { InvalidArgumentError } from '../support/errors.js';
import { asciiUpper, phpTrim } from '../support/php.js';

/**
 * Who a generate() call is for: the conversation (for usage rows), the visitor's country (for
 * geo routing only: never stored, never sent to a provider) and the purpose.
 */
export class CallContext {
  /**
   * @param {number|null} conversationId positive, or null
   * @param {string|null} country anything that isn't two letters becomes null (unknown)
   * @param {string} purpose /^[a-z][a-z_]{0,19}$/
   */
  constructor(conversationId, country, purpose) {
    if (conversationId !== null && (!Number.isInteger(conversationId) || conversationId < 1)) {
      throw new InvalidArgumentError('Yuzu: conversation id must be positive or null');
    }
    if (typeof purpose !== 'string' || !/^[a-z][a-z_]{0,19}$/.test(purpose)) {
      throw new InvalidArgumentError('Yuzu: invalid call purpose');
    }
    const code = country === null || country === undefined ? '' : asciiUpper(phpTrim(String(country)));
    /** @readonly @type {number|null} */
    this.conversationId = conversationId;
    /** ISO 3166-1 alpha-2, upper case, or null when unknown (unknown counts as restricted). @readonly @type {string|null} */
    this.country = /^[A-Z]{2}$/.test(code) ? code : null;
    /** @readonly @type {string} */
    this.purpose = purpose;
    Object.freeze(this);
  }
}

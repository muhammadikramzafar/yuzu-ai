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
    constructor(conversationId: number | null, country: string | null, purpose: string);
    /** @readonly @type {number|null} */
    readonly conversationId: number | null;
    /** ISO 3166-1 alpha-2, upper case, or null when unknown (unknown counts as restricted). @readonly @type {string|null} */
    readonly country: string | null;
    /** @readonly @type {string} */
    readonly purpose: string;
}

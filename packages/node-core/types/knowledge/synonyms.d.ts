/** @typedef {string[][][]} Groups groups => alternatives => terms */
/** Port of Knowledge\Synonyms. */
export class Synonyms {
    /**
     * @param {unknown[]} [raw] groups of equivalent phrases, any language (a pack's `synonyms`)
     */
    constructor(raw?: unknown[]);
    /** @type {unknown[]} */
    raw: unknown[];
    /** @type {Groups|null} */
    cached: Groups | null;
    /**
     * Query terms grouped: each group is a list of alternatives, each alternative a list of terms
     * that must all be present. Without synonyms every term is its own group: [[[term]], ...].
     * @param {string[]} queryTerms unique terms in question order (Tokens.of)
     * @returns {Groups}
     */
    expand(queryTerms: string[]): Groups;
    /** @returns {Groups} */
    groups(): Groups;
}
/**
 * groups => alternatives => terms
 */
export type Groups = string[][][];

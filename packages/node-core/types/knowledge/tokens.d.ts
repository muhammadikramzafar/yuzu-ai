/** strtr() table of normaliseArabic (every key is one code point). */
export const ARABIC_MAP: Readonly<Record<string, string>>;
/** Port of Knowledge\Tokens. */
export class Tokens {
    /**
     * Unique terms of a text, in order of first occurrence.
     * @param {string} text
     * @returns {string[]}
     */
    static of(text: string): string[];
    /**
     * Terms with their counts (for indexing).
     * @param {string} text
     * @returns {Map<string, number>}
     */
    static terms(text: string): Map<string, number>;
    /**
     * @param {string} w
     * @returns {string}
     */
    static stem(w: string): string;
    /**
     * Arabic spelling variants that mean the same word: alef forms, ta marbuta, alef maqsura, hamza
     * seats, tatweel and diacritics; Arabic-Indic and Persian digits to 0-9.
     * @param {string} text
     * @returns {string}
     */
    static normaliseArabic(text: string): string;
    /**
     * Share of the question's terms found in the text (0..1).
     * @param {string[]} query
     * @param {string[]} text
     * @returns {number}
     */
    static overlap(query: string[], text: string[]): number;
}

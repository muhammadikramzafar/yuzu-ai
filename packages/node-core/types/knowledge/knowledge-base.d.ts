export class KnowledgeBase {
    /**
     * Untrusted page text made safe to fence: no <fact> / </fact> tags, no markdown headings, and
     * lines that pose as prompt sections or chat roles become quoted, lower-case text.
     * @param {string} text
     * @returns {string}
     */
    static neutralise(text: string): string;
    /** @param {Source[]} sources */
    constructor(sources: Source[]);
    sources: import("./source.js").Source[];
    /**
     * @param {string} query
     * @param {string|null} page
     * @param {string} lang
     * @param {number} maxChars
     * @param {number} [maxLinks]
     * @returns {Promise<{ facts: string, links: { title: string, url: string }[] }>}
     */
    retrieve(query: string, page: string | null, lang: string, maxChars: number, maxLinks?: number): Promise<{
        facts: string;
        links: {
            title: string;
            url: string;
        }[];
    }>;
}
export type Item = import("./item.js").Item;
export type Source = import("./source.js").Source;

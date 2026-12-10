/** @typedef {import('./html.js').HNode} HNode */
/**
 * @typedef {object} ExtractedPage
 * @property {string} title
 * @property {string|null} description
 * @property {string|null} lang
 * @property {string|null} canonical
 * @property {boolean} noindex
 * @property {boolean} nofollow
 * @property {{ heading: string, text: string }[]} chunks
 * @property {string[]} links
 */
export const MIN_CHUNK: 500;
export const MAX_CHUNK: 900;
/** Port of Crawl\Extractor. */
export class Extractor {
    /**
     * @param {string|Uint8Array} html page bytes (any charset) or text
     * @param {string} url
     * @returns {ExtractedPage}
     */
    static extract(html: string | Uint8Array, url: string): ExtractedPage;
    /**
     * One compact "Key: value; ..." line per useful JSON-LD item.
     * @param {string} json
     * @returns {string[]}
     */
    static jsonLdDetails(json: string): string[];
}
export type ChunkState = {
    sections: [string, string[]][];
    heading: string;
    blocks: string[];
    inline: string;
};
export type HNode = import("./html.js").HNode;
export type ExtractedPage = {
    title: string;
    description: string | null;
    lang: string | null;
    canonical: string | null;
    noindex: boolean;
    nofollow: boolean;
    chunks: {
        heading: string;
        text: string;
    }[];
    links: string[];
};

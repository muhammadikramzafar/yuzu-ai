/**
 * hash('sha256', $s) as lower-case hex (WebCrypto).
 * @param {string} s
 * @returns {Promise<string>}
 */
export function sha256Hex(s: string): Promise<string>;
/** Port of Knowledge\Index. */
export class Index {
    /**
     * @param {Database} db
     * @param {Synonyms|null} [synonyms] search synonyms (from the business pack), applied to questions only
     * @param {{ now?: () => number }} [opts] clock in epoch ms (runtime.now) for fetched_at / created_at
     */
    constructor(db: Database, synonyms?: Synonyms | null, opts?: {
        now?: () => number;
    });
    /** @type {Database} */
    db: Database;
    /** @type {Synonyms|null} */
    synonyms: Synonyms | null;
    /** @type {() => number} */
    now: () => number;
    /**
     * Search synonyms (from the business pack), applied to questions only.
     * @param {Synonyms|null} synonyms
     */
    setSynonyms(synonyms: Synonyms | null): void;
    /**
     * Adds or replaces a document. Unchanged content (same hash) is left alone.
     * @param {string} url
     * @param {string} title
     * @param {string|null} lang
     * @param {ChunkInput[]} chunks
     * @param {string} [source]
     * @param {string|null} [description]
     * @returns {Promise<number>} document id
     */
    put(url: string, title: string, lang: string | null, chunks: ChunkInput[], source?: string, description?: string | null): Promise<number>;
    /**
     * put() on D1: one atomic batch with explicit ids (spec/v0.3.md 7.7).
     * @param {string} url
     * @param {string} title
     * @param {string|null} lang
     * @param {{ heading: string, text: string }[]} clean
     * @param {string} source
     * @param {string|null} desc
     * @param {string} hash
     * @param {string} now
     * @param {number|null} existingId
     * @returns {Promise<number>}
     */
    putBatch(url: string, title: string, lang: string | null, clean: {
        heading: string;
        text: string;
    }[], source: string, desc: string | null, hash: string, now: string, existingId: number | null): Promise<number>;
    /**
     * @param {string} url
     * @returns {Promise<void>}
     */
    remove(url: string): Promise<void>;
    /**
     * Deletes documents of a source that were not seen in the latest crawl.
     * @param {string[]} keepUrls
     * @param {string} [source]
     * @returns {Promise<number>}
     */
    removeExcept(keepUrls: string[], source?: string): Promise<number>;
    /**
     * Best chunks for a question, at most `perDocument` per page.
     *
     * Each question term is a group; with synonyms, a group has alternatives ("jvc" or "jumeirah
     * village circle"), and a chunk covers the group when it has every term of one alternative. The
     * group's BM25 share is its best alternative's.
     * score = 0.7 x share of question groups matched + 0.3 x relative BM25
     * @param {string} query
     * @param {number} [limit]
     * @param {number} [perDocument]
     * @returns {Promise<Item[]>}
     */
    search(query: string, limit?: number, perDocument?: number): Promise<Item[]>;
    /** @returns {Promise<IndexStats>} */
    stats(): Promise<IndexStats>;
    /**
     * Main language of the indexed pages ('ar', 'en', ...), or null when empty.
     * @returns {Promise<string|null>}
     */
    mainLanguage(): Promise<string | null>;
    /**
     * @param {string[]} terms
     * @returns {string[][][]}
     */
    groups(terms: string[]): string[][][];
    /**
     * Values for `IN (...)` lists: one list, or pieces of at most 100 on D1.
     * @template T
     * @param {T[]} values
     * @returns {T[][]}
     */
    inLists<T>(values: T[]): T[][];
}
export type Database = import("../store/database.js").Database;
export type Synonyms = import("./synonyms.js").Synonyms;
export type ChunkInput = {
    heading?: string;
    text?: string;
};
export type IndexStats = {
    documents: number;
    chunks: number;
    languages: Record<string, number>;
    last_fetched: string | null;
};
import { Item } from './item.js';

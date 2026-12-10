/**
 * Port of Knowledge\Source (packages/php-core/src/Knowledge/Source.php): anything that can supply
 * knowledge: the facts list, crawled pages, or a host platform's own data. Async in Node, since
 * every source reads a store or the network.
 */
export type Source = {
    /**
     *   best matches for the question, any order
     */
    search: (query: string, page: string | null, lang: string, limit: number) => Promise<import("./item.js").Item[]>;
};

/**
 * @typedef {object} NodeResolverOptions
 * @property {number} [timeoutMs] per AAAA query attempt (default 3000)
 * @property {(host: string) => Promise<string[]>} [lookup4] IPv4 lookup (tests)
 * @property {(host: string) => Promise<string[]>} [resolve6] AAAA query (tests)
 */
/**
 * Builds a resolver.
 * @param {NodeResolverOptions} [opts]
 * @returns {(host: string) => Promise<string[]>}
 */
export function nodeResolver(opts?: NodeResolverOptions): (host: string) => Promise<string[]>;
export type NodeResolverOptions = {
    /**
     * per AAAA query attempt (default 3000)
     */
    timeoutMs?: number | undefined;
    /**
     * IPv4 lookup (tests)
     */
    lookup4?: ((host: string) => Promise<string[]>) | undefined;
    /**
     * AAAA query (tests)
     */
    resolve6?: ((host: string) => Promise<string[]>) | undefined;
};

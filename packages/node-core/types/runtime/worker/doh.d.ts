/**
 * @param {DohOptions} [opts]
 * @returns {(host: string) => Promise<string[]>}
 */
export function dohResolver(opts?: DohOptions): (host: string) => Promise<string[]>;
export const DOH_ENDPOINT: "https://cloudflare-dns.com/dns-query";
export type DohOptions = {
    /**
     * default globalThis.fetch
     */
    fetch?: typeof fetch | undefined;
    /**
     * default DOH_ENDPOINT
     */
    endpoint?: string | undefined;
    /**
     * per query (default 3000)
     */
    timeoutMs?: number | undefined;
};

/** Port of Yuzu\Support\IpGuard: static checks only, no state. */
export class IpGuard {
    /**
     * True for addresses an outgoing request must never reach (also for anything unparseable).
     * Spaces, tabs and square brackets around the address are ignored (PHP trim($ip, " \t[]")).
     * @param {string} ip
     * @returns {boolean}
     */
    static isPrivate(ip: string): boolean;
    /**
     * The opposite of isPrivate().
     * @param {string} ip
     * @returns {boolean}
     */
    static isPublic(ip: string): boolean;
}
export type Cidr = {
    net: Uint8Array;
    bits: number;
};

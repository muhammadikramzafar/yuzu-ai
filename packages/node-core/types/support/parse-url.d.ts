/**
 * PHP parse_url($url): the components, or null where PHP returns false.
 * @param {string} url
 * @returns {ParsedUrl|null}
 */
export function parseUrl(url: string): ParsedUrl | null;
/**
 * parse_url($url, PHP_URL_HOST) etc.: one component, or null when absent or unparseable.
 * @template {keyof ParsedUrl} K
 * @param {string} url
 * @param {K} component
 * @returns {ParsedUrl[K]|null}
 */
export function parseUrlComponent<K extends keyof ParsedUrl>(url: string, component: K): ParsedUrl[K] | null;
/**
 * PHP rawurldecode() on the UTF-8 bytes of a string, as a binary string (one code unit per byte:
 * "%E9" gives "\xE9"; "+" stays "+").
 * @param {string} s
 * @returns {string}
 */
export function rawurldecodeBinary(s: string): string;
/**
 * PHP urldecode() as a binary string ("+" is a space).
 * @param {string} s
 * @returns {string}
 */
export function urldecodeBinary(s: string): string;
export type ParsedUrl = {
    scheme?: string | undefined;
    host?: string | undefined;
    port?: number | undefined;
    user?: string | undefined;
    pass?: string | undefined;
    path?: string | undefined;
    query?: string | undefined;
    fragment?: string | undefined;
};
/**
 * UTF-8 bytes of a string as a string of code units 0..255.
 * @param {string} s
 * @returns {string}
 */
export function toBinary(s: string): string;
/**
 * Back from a binary string to text (UTF-8, invalid sequences replaced).
 * @param {string} b
 * @returns {string}
 */
export function fromBinary(b: string): string;

/**
 * Encrypts stored secrets and hashes IPs, keyed from the install secret (PHP Yuzu\Support\Crypto).
 */
export class Crypto {
    /**
     * The Crypto for `secret`: one instance per secret in this process/isolate, unless a custom IV
     * source is passed (then always a new, uncached instance).
     * @param {string} secret the install secret, at least 32 bytes
     * @param {{ iv?: (n: number) => Uint8Array }} [options] `iv`: IV source, for test vectors only
     * @returns {Promise<Crypto>}
     * @throws {InvalidArgumentError} (as a rejection) when the secret is shorter than 32 bytes
     */
    static create(secret: string, options?: {
        iv?: (n: number) => Uint8Array;
    }): Promise<Crypto>;
    /**
     * 64 random hex characters (PHP bin2hex(random_bytes(32))).
     * @returns {string}
     */
    static generateSecret(): string;
    /**
     * "…wxyz" style display: only the last 4 bytes, and none of a key of 12 bytes or fewer.
     * @param {string} key
     * @returns {string}
     */
    static mask(key: string): string;
    /**
     * The X-Yuzu-Signature "v1" value (PHP Yuzu\Leads\Notifier::sign): hex HMAC-SHA256 of
     * "<timestamp>.<delivery>.<body>" with `key` used as its UTF-8 bytes.
     * @param {string} key
     * @param {string} timestamp
     * @param {string} delivery
     * @param {string} body
     * @returns {Promise<string>}
     */
    static sign(key: string, timestamp: string, delivery: string, body: string): Promise<string>;
    /**
     * Prefer Crypto.create(), which caches instances per secret. Keys are derived lazily.
     * @param {string} secret the install secret, at least 32 bytes
     * @param {{ iv?: (n: number) => Uint8Array }} [options] `iv`: IV source, for test vectors only
     * @throws {InvalidArgumentError} when the secret is shorter than 32 bytes
     */
    constructor(secret: string, options?: {
        iv?: (n: number) => Uint8Array;
    });
    /**
     * AES-256-GCM; `context` (e.g. the setting name) is authenticated: the value only decrypts
     * under the same context. Returns 'v1:' + base64(iv ‖ tag ‖ cipher).
     * @param {string} plain
     * @param {string} [context]
     * @returns {Promise<string>}
     */
    encrypt(plain: string, context?: string): Promise<string>;
    /**
     * Null if the value was not encrypted with this secret and context, or was changed; never
     * throws. Like PHP, a value whose ciphertext is empty (an encrypted '') is also null (raw length
     * must be at least 29 bytes). The plaintext bytes are decoded as UTF-8 with replacement (PHP
     * returns the raw bytes; Yuzu only ever encrypts valid UTF-8).
     * @param {string} stored
     * @param {string} [context]
     * @returns {Promise<string|null>}
     */
    decrypt(stored: string, context?: string): Promise<string | null>;
    /**
     * Blind index for exact search of encrypted values (lead phone/email): hex HMAC-SHA256 with
     * the key derived for 'yuzu-blind:' + field.
     * @param {string} field
     * @param {string} normalised
     * @returns {Promise<string>}
     */
    blindIndex(field: string, normalised: string): Promise<string>;
    /**
     * The webhook signing key derived from the secret (hex of HKDF 'yuzu-webhook'): the fallback
     * for installs that never generated their own.
     * @returns {Promise<string>}
     */
    webhookKey(): Promise<string>;
    /**
     * Keyed hash of a visitor IP. An IPv4-mapped address (::ffff:a.b.c.d) counts as a.b.c.d
     * (spec 22 item 2); other IPv6 addresses are grouped by their /64 network. Anything else
     * (IPv4, invalid input) is hashed as given, untrimmed, as PHP does.
     * @param {string} ip
     * @returns {Promise<string>}
     */
    hashIp(ip: string): Promise<string>;
    /**
     * Keyed hash for `purpose` (sessions, CSRF tokens): hex HMAC-SHA256 with the key derived for
     * 'yuzu-hmac:' + purpose. Compare results with timingSafeEqual().
     * @param {string} purpose
     * @param {string} data
     * @returns {Promise<string>}
     */
    hmac(purpose: string, data: string): Promise<string>;
    /**
     * The one-time setup code for the admin panel, derived from the secret: XXXX-XXXX-XXXX.
     * @returns {Promise<string>}
     */
    setupCode(): Promise<string>;
    /**
     * True when `input` is the setup code; dashes, ASCII whitespace and ASCII case are ignored
     * (PHP's pattern has no /u: a non-breaking space is not removed).
     * @param {string} input
     * @returns {Promise<boolean>}
     */
    setupCodeMatches(input: string): Promise<boolean>;
    /**
     * The derived key for `purpose` as hex (for the HKDF vectors in tests; not used by the core).
     * @param {string} purpose
     * @returns {Promise<string>}
     */
    derivedKeyHex(purpose: string): Promise<string>;
    #private;
}

export class Notifier {
    /**
     * The X-Yuzu-Signature "v1" value: hex HMAC-SHA256 of "<timestamp>.<delivery>.<body>"
     * (Crypto.sign). Receivers recompute it with the webhook key, compare in constant time and
     * reject timestamps more than 5 minutes from their clock (and delivery ids they have seen).
     * @param {string} key
     * @param {string} timestamp
     * @param {string} delivery
     * @param {string} body
     * @returns {Promise<string>}
     */
    static sign(key: string, timestamp: string, delivery: string, body: string): Promise<string>;
    /**
     * True for addresses a webhook must never reach (also for anything unparseable). See IpGuard.
     * @param {string} ip
     * @returns {boolean}
     */
    static privateIp(ip: string): boolean;
    /**
     * No CR, LF or other control characters in anything that goes into a mail header.
     * @param {string} value
     * @returns {string}
     */
    static headerSafe(value: string): string;
    /**
     * @param {NotifierSettings} settings
     * @param {NotifierCrypto} crypto
     * @param {Transport} transport
     * @param {LeadForm} form
     * @param {NotifierOptions} [options]
     * @param {string|null} [mailFrom]
     */
    constructor(settings: NotifierSettings, crypto: NotifierCrypto, transport: Transport, form: LeadForm, options?: NotifierOptions, mailFrom?: string | null);
    /** @private */ private settings;
    /** @private */ private transport;
    /** @private */ private form;
    /** @private */ private mailFrom;
    /** @private */ private mailer;
    /** @private */ private onLead;
    /** @private */ private resolver;
    /** @private */ private webhookKey;
    /** @private */ private clock;
    /** @private */ private random;
    /** @private */ private log;
    /** @private */ private capabilities;
    /**
     * Sends every configured notification. True when at least one channel succeeded.
     * @param {Record<string, unknown>} lead decrypted (LeadStore.get())
     * @returns {Promise<boolean>}
     */
    notify(lead: Record<string, unknown>): Promise<boolean>;
    /**
     * Test send with made-up data (admin). Only "sent", "off" or "failed": the reason is logged,
     * not returned, so the test can't be used to probe the network.
     * @returns {Promise<{ email: string, webhook: string }>}
     */
    test(): Promise<{
        email: string;
        webhook: string;
    }>;
    /**
     * "sent", "off" or "failed".
     * @param {Record<string, unknown>} lead
     * @param {boolean} test
     * @returns {Promise<string>}
     */
    sendEmail(lead: Record<string, unknown>, test: boolean): Promise<string>;
    /**
     * "sent", "off" or "failed: <why>" (the reason is for logs only).
     * @param {Record<string, unknown>} lead
     * @param {string} event
     * @returns {Promise<string>}
     */
    sendWebhook(lead: Record<string, unknown>, event: string): Promise<string>;
    /**
     * Null when the webhook URL may be called: https, a public host. Every address the host
     * resolves to is checked (no loopback, private, link-local or unique-local addresses).
     * @param {string} url
     * @returns {Promise<string|null>}
     */
    checkUrl(url: string): Promise<string | null>;
    /**
     * Resolves and checks the URL once. `pin` is the CURLOPT_RESOLVE-style entry that makes the
     * request use exactly the checked addresses (null for an IP-literal host).
     * @private
     * @param {string} url
     * @returns {Promise<{ problem: string|null, pin: string|null }>}
     */
    private vet;
    /**
     * The JSON body, as PHP's json_encode(..., UNESCAPED_SLASHES | UNESCAPED_UNICODE) writes it.
     * `lead.fields` is always an object (PHP's (object) cast), even when empty. '' when a value
     * can't be encoded (a lone surrogate), as PHP's (string) json_encode(...) gives ''.
     * @private
     * @param {Record<string, unknown>} lead
     * @param {string} event
     * @returns {string}
     */
    private body;
    /**
     * @private
     * @param {Record<string, unknown>} lead
     * @param {string} event
     * @param {(v: unknown) => string} enc
     * @param {(entries: [string, string][]) => string} obj
     * @param {[string, unknown][]} fields
     * @returns {string}
     */
    private encodeBody;
    /**
     * Plain text only: visitor values are written as text, never as HTML.
     * @private
     * @param {Record<string, unknown>} lead
     * @param {boolean} test
     * @returns {string}
     */
    private emailBody;
}
export type Transport = import("../http/transport.js").Transport;
export type OutResponse = import("../http/transport.js").OutResponse;
export type LeadForm = import("./lead-form.js").LeadForm;
export type NotifierSettings = {
    get(path: string, fallback?: unknown): unknown;
};
export type NotifierCrypto = {
    webhookKey(): Promise<string>;
};
export type Mailer = (to: string, subject: string, body: string, headers: Record<string, string>) => Promise<boolean> | boolean;
export type LogFn = (level: "error" | "warn" | "info", message: string) => void;
export type NotifierOptions = {
    /**
     * (to, subject, body, headers) → accepted; none = emails fail (logged once)
     */
    mailer?: Mailer | null | undefined;
    /**
     * the host's own handler (may be async)
     */
    onLead?: ((lead: Record<string, unknown>) => unknown) | null | undefined;
    /**
     * host → IPs (runtime.resolve); none = nothing resolves
     */
    resolver?: ((host: string) => string[] | Promise<string[]>) | null | undefined;
    /**
     * the signing key (default: Crypto.webhookKey())
     */
    webhookKey?: (() => Promise<string> | string) | null | undefined;
    /**
     * clock in epoch ms (runtime.now)
     */
    now?: (() => number) | undefined;
    /**
     * runtime.randomBytes
     */
    randomBytes?: ((n: number) => Uint8Array) | undefined;
    /**
     * runtime.log (adds the "Yuzu: " prefix)
     */
    log?: LogFn | undefined;
    /**
     * runtime.capabilities (default: both true, as Node)
     */
    capabilities?: {
        pinning: boolean;
        privateEgress: boolean;
    } | undefined;
};

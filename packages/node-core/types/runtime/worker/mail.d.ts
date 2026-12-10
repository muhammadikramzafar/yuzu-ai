/**
 * The bare address of "Name <a@b>" or "a@b".
 * @param {string} s
 * @returns {string}
 */
export function bareAddress(s: string): string;
/**
 * RFC 2047 encoded words (B encoding, UTF-8) for a non-ASCII header value, each at most 75
 * characters, split at character boundaries and folded with CRLF SP; ASCII values unchanged.
 * @param {string} value
 * @returns {string}
 */
export function encodeHeaderValue(value: string): string;
/**
 * RFC 5322 date: "Wed, 09 Dec 2026 10:00:00 +0000".
 * @param {number} ms
 * @returns {string}
 */
export function rfc5322Date(ms: number): string;
/**
 * Builds the raw message.
 * @param {{ from: string, to: string, subject: string, body: string, replyTo?: string,
 *   extra?: Record<string, string>, date: number, messageId: string }} m
 * @returns {string}
 */
export function buildRawEmail(m: {
    from: string;
    to: string;
    subject: string;
    body: string;
    replyTo?: string;
    extra?: Record<string, string>;
    date: number;
    messageId: string;
}): string;
/**
 * @param {SendEmailBinding} binding env.MAIL (a send_email binding)
 * @param {CloudflareMailerOptions} opts
 * @returns {Mailer}
 */
export function cloudflareMailer(binding: SendEmailBinding, opts: CloudflareMailerOptions): Mailer;
export type Mailer = (to: string, subject: string, body: string, headers?: Record<string, string>) => Promise<boolean>;
export type SendEmailBinding = {
    send(message: unknown): Promise<unknown>;
};
export type EmailMessageClass = new (from: string, to: string, raw: string) => unknown;
export type CloudflareMailerOptions = {
    /**
     * sender address (verified in Email Routing); a From header from the core wins
     */
    from: string;
    log?: ((level: "error" | "warn" | "info", message: string) => void) | undefined;
    /**
     * default: cloudflare:email's (tests pass their own)
     */
    EmailMessage?: EmailMessageClass | undefined;
    now?: (() => number) | undefined;
    randomBytes?: ((n: number) => Uint8Array) | undefined;
};

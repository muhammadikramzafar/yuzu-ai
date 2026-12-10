/**
 * @param {string|SmtpMailerOptions} config
 * @returns {Mailer}
 */
export function smtpMailer(config: string | SmtpMailerOptions): Mailer;
export type Mailer = (to: string, subject: string, body: string, headers?: Record<string, string>) => Promise<boolean>;
export type SmtpMailerOptions = {
    /**
     * smtp:// or smtps:// URL with credentials (e.g. YUZU_SMTP_URL)
     */
    url: string;
    /**
     * default sender when the core passes no From header
     */
    from?: string | undefined;
    log?: ((level: "error" | "warn" | "info", message: string) => void) | undefined;
    /**
     * loads nodemailer (tests)
     */
    load?: (() => Promise<any>) | undefined;
};

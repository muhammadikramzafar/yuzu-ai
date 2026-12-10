export class BudgetMailer {
    static KINDS: readonly string[];
    /** Fixed peg used for the AED figure next to USD. */
    static AED_PER_USD: number;
    /**
     * "USD 12.35 (AED 45.34)".
     * @param {number} micros
     * @returns {string}
     */
    static money(micros: number): string;
    /**
     * @param {Settings} settings
     * @param {Mailer|null} [mailer] (to, subject, body, headers); none = every send fails (logged once)
     * @param {string|null} [mailFrom] From address
     * @param {LogFn|null} [log] runtime.log
     */
    constructor(settings: Settings, mailer?: Mailer | null, mailFrom?: string | null, log?: LogFn | null);
    /** @private */ private settings;
    /** @private */ private mailer;
    /** @private */ private mailFrom;
    /** @private */ private log;
    /**
     * Where budget emails go: ai.budget.notify_email, else leads.notify_email; '' = panel only.
     * @returns {string}
     */
    recipient(): string;
    /**
     * @param {string} kind 'warning' | 'stopped'
     * @param {BudgetStatus|Record<string, unknown>} status
     * @returns {Promise<boolean>} true when the mailer accepted the email
     */
    send(kind: string, status: BudgetStatus | Record<string, unknown>): Promise<boolean>;
    /**
     * @param {string} kind
     * @param {BudgetStatus|Record<string, unknown>} status
     * @returns {string}
     */
    subject(kind: string, status: BudgetStatus | Record<string, unknown>): string;
    /**
     * @param {string} kind
     * @param {BudgetStatus|Record<string, unknown>} status
     * @returns {string}
     */
    body(kind: string, status: BudgetStatus | Record<string, unknown>): string;
}
export type Settings = import("../config/settings.js").Settings;
export type BudgetStatus = import("./budget-gate.js").BudgetStatus;
/**
 * (to, subject, body, headers) → accepted. Same arguments as PHP's mailer option.
 */
export type Mailer = (to: string, subject: string, body: string, headers: Record<string, string>) => Promise<boolean> | boolean;
export type LogFn = (level: "error" | "warn" | "info", message: string) => void;

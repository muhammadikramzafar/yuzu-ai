export class LeadForm {
    static NAME_MAX: number;
    static EMAIL_MAX: number;
    static MESSAGE_MAX: number;
    /**
     * @param {FormSettings} settings
     * @param {Record<string, unknown>} pack the active pack (its lead_fields are added)
     */
    constructor(settings: FormSettings, pack: Record<string, unknown>);
    /** @private */ private settings;
    /** @private */ private pack;
    /** @returns {boolean} */
    enabled(): boolean;
    /**
     * "optional", "required" or "off" for email / message.
     * @param {string} field
     * @returns {'optional'|'required'|'off'}
     */
    mode(field: string): "optional" | "required" | "off";
    /**
     * The pack's lead fields, as PHP's (array) cast lists them.
     * @private
     * @returns {Record<string, any>[]}
     */
    private packFields;
    /**
     * Fields in display order (GET /config leads.fields).
     * @returns {Record<string, unknown>[]}
     */
    fields(): Record<string, unknown>[];
    /**
     * Checks the visitor's input. Unknown keys are ignored; a non-object input counts as empty.
     * @param {unknown} input field id → value (a decoded JSON value)
     * @param {string} lang
     * @returns {[CleanLead, Record<string, string>]} [clean values, field id → message in `lang`]
     *   (both objects have a null prototype; errors are in PHP's insertion order)
     */
    validate(input: unknown, lang: string): [CleanLead, Record<string, string>];
    /**
     * The label of a pack field's value ("buy" → "Buy"), for notifications and exports.
     * @param {string} id
     * @param {string} value
     * @param {string} [lang]
     * @returns {string}
     */
    valueLabel(id: string, value: string, lang?: string): string;
    /**
     * Field id → English label, for the pack's fields.
     * @returns {Record<string, string>} null prototype
     */
    packLabels(): Record<string, string>;
}
export type FormSettings = {
    get(path: string, fallback?: unknown): unknown;
    bool(path: string, fallback?: boolean): boolean;
};
/**
 * Clean lead values (LeadStore.create() input fields).
 */
export type CleanLead = {
    name: string;
    /**
     * E.164, or '' when invalid
     */
    phone: string;
    email: string | null;
    message: string | null;
    /**
     * pack field id → value (null prototype, PHP insertion order)
     */
    fields: Record<string, string>;
};

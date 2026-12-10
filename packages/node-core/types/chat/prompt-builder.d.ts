/**
 * PHP's (array) cast of the "hours" setting, as the object Hours reads.
 * @param {unknown} v
 * @returns {Record<string, unknown>}
 */
export function hoursConfig(v: unknown): Record<string, unknown>;
/** The error PHP throws for a missing template, with the same hint. */
export const MISSING_TEMPLATE: string;
export class PromptBuilder {
    /**
     * @param {Settings} settings
     * @param {string|null} template the template text (null or '' throws, as PHP for a missing file)
     * @param {Record<string, any>} [pack] the business pack (Packs.get); {} = none
     * @param {{ now?: () => number, zones?: Set<string>|null }} [options] clock (epoch ms) and the time-zone list
     */
    constructor(settings: Settings, template: string | null, pack?: Record<string, any>, options?: {
        now?: () => number;
        zones?: Set<string> | null;
    });
    /** @private */
    private settings;
    /** @private */
    private pack;
    /** @private */
    private template;
    /** @private */
    private now;
    /** @private */
    private zones;
    /**
     * @param {string} facts
     * @param {string|null} page
     * @returns {string}
     */
    build(facts: string, page: string | null): string;
    /**
     * The owner's topics; the pack's when the owner left them empty (or at the default).
     * @private
     * @returns {string}
     */
    private topics;
    /** @private */
    private contact;
}
export type Settings = import("../config/settings.js").Settings;

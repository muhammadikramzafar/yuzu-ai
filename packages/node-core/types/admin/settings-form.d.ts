export class SettingsForm {
    /**
     * The editable setting paths, in order.
     * @returns {string[]}
     */
    static paths(): string[];
    /**
     * "", a wa.me link, or a phone number turned into a wa.me link; null when it is neither.
     * @param {string} value
     * @returns {string|null}
     */
    static whatsapp(value: string): string | null;
    /**
     * @param {Settings} settings
     * @param {string[]} [packs] known pack ids
     * @param {{ zones?: Set<string>|null }} [options] zones: the valid time-zone names
     *   (resources/timezones.json, yuzu.zones()); without them Hours.validZone() asks Intl
     */
    constructor(settings: Settings, packs?: string[], { zones }?: {
        zones?: Set<string> | null;
    });
    /**
     * The editable settings as a nested object, with their current values (same shape and key
     * order as PHP).
     * @returns {Record<string, unknown>}
     */
    values(): Record<string, unknown>;
    /**
     * Paths set by the host config: shown read-only, refused on save.
     * @returns {string[]}
     */
    locked(): string[];
    /**
     * Validates a (partial) settings tree.
     * @param {unknown} input the request body (a plain object, or a Map to keep key order)
     * @returns {[Record<string, unknown>, Record<string, string>]} [path => clean value, path => error]
     */
    validate(input: unknown): [Record<string, unknown>, Record<string, string>];
    /**
     * Saves the leaves that differ from the current values.
     * @param {Record<string, unknown>|Map<string, unknown>} clean from validate()
     * @returns {Promise<string[]>} saved paths
     */
    save(clean: Record<string, unknown> | Map<string, unknown>): Promise<string[]>;
    #private;
}
export type Settings = import("../config/settings.js").Settings;
/**
 * rule name and its arguments
 */
export type Rule = [string, ...unknown[]];

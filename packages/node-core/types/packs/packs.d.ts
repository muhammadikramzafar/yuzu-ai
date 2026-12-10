export class Packs {
    static DEFAULT: string;
    /** The bundled pack files (resources/packs/<name>.json). @type {readonly string[]} */
    static FILES: readonly string[];
    /**
     * The bundled packs, read once per resources object. A file that is missing or not JSON is
     * skipped, as PHP skips it.
     * @param {Resources} resources runtime.resources
     * @returns {Promise<Packs>}
     */
    static load(resources: Resources): Promise<Packs>;
    /**
     * @param {Record<string, unknown>} d
     * @returns {Pack|null}
     */
    static normalise(d: Record<string, unknown>): Pack | null;
    /**
     * @param {readonly unknown[]} [packs] parsed pack data; each is normalised, invalid ones are dropped
     * @param {readonly (string|null)[]} [names] file names (without .json) of each pack: a pack whose id
     *   differs from its file name is dropped, as in PHP; null = no file name check
     */
    constructor(packs?: readonly unknown[], names?: readonly (string | null)[]);
    /** @private @readonly @type {Map<string, Pack>} */
    private readonly packs;
    /**
     * id => pack, "general" first.
     * @returns {Map<string, Pack>}
     */
    all(): Map<string, Pack>;
    /** @returns {string[]} */
    ids(): string[];
    /**
     * @param {string} id
     * @returns {boolean}
     */
    has(id: string): boolean;
    /**
     * The pack, or the general one when id is unknown.
     * @param {string} id
     * @returns {Pack}
     */
    get(id: string): Pack;
}
export type Resources = import("../runtime/runtime.js").Resources;
export type Label = {
    en: string;
    ar: string;
};
export type LeadField = {
    id: string;
    type: "choice" | "text";
    required: boolean;
    label: Label;
    /**
     * text fields
     */
    max?: number | undefined;
    /**
     * choice fields
     */
    options?: {
        value: string;
        label: Label;
    }[] | undefined;
};
export type Pack = {
    id: string;
    label: Label;
    topics: string;
    prompt: string;
    starters: {
        en: string[];
        ar: string[];
    };
    lead_fields: LeadField[];
    synonyms: string[][];
};

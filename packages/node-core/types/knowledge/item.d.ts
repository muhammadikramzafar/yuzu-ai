/** Port of Knowledge\Item (packages/php-core/src/Knowledge/Item.php): one piece of site knowledge offered to the AI. */
export class Item {
    /**
     * @param {string} title
     * @param {string} text
     * @param {string|null} [url]
     * @param {number} [score] higher is more relevant; items with always=true are included first regardless
     * @param {boolean} [always]
     * @param {boolean} [linkable] offer the URL as a link chip under the answer
     * @param {string} [heading] the section heading inside the page, when known (admin search preview)
     */
    constructor(title: string, text: string, url?: string | null, score?: number, always?: boolean, linkable?: boolean, heading?: string);
    /** @readonly */
    readonly title: string;
    /** @readonly */
    readonly text: string;
    /** @readonly */
    readonly url: string | null;
    /** @readonly */
    readonly score: number;
    /** @readonly */
    readonly always: boolean;
    /** @readonly */
    readonly linkable: boolean;
    /** @readonly */
    readonly heading: string;
}

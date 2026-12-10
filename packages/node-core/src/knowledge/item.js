// @ts-check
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
  constructor(title, text, url = null, score = 0.0, always = false, linkable = true, heading = '') {
    /** @readonly */
    this.title = title;
    /** @readonly */
    this.text = text;
    /** @readonly */
    this.url = url;
    /** @readonly */
    this.score = score;
    /** @readonly */
    this.always = always;
    /** @readonly */
    this.linkable = linkable;
    /** @readonly */
    this.heading = heading;
    Object.freeze(this);
  }
}

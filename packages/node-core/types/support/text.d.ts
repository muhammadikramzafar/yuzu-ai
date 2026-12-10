/** Port of Support\Text. */
export class Text {
    /**
     * Visitor input: remove control characters (keep newlines and tabs), trim.
     * @param {string} s
     * @returns {string}
     */
    static clean(s: string): string;
    /**
     * "/path" up to 250 chars without spaces, "?" or "#"; anything else is rejected (null).
     * @param {string|null|undefined} page
     * @returns {string|null}
     */
    static validPage(page: string | null | undefined): string | null;
    /**
     * @param {string} s
     * @returns {boolean}
     */
    static isArabic(s: string): boolean;
    /**
     * Reply language for system messages: the message's script wins over the UI hint.
     * @param {string} message
     * @param {string|null} [hint]
     * @returns {'en'|'ar'}
     */
    static lang(message: string, hint?: string | null): "en" | "ar";
    /**
     * Removes the [[no-info]] marker; returns [clean text, whether it was there].
     * @param {string} reply
     * @returns {[string, boolean]}
     */
    static stripNoInfo(reply: string): [string, boolean];
    /**
     * Removes the [[lead]] marker (the visitor wants to be contacted); returns [clean text, whether it was there].
     * @param {string} reply
     * @returns {[string, boolean]}
     */
    static stripLead(reply: string): [string, boolean];
    /**
     * Scheme + host (+ port) of a URL, lower-case, or null.
     * @param {string} url
     * @returns {string|null}
     */
    static origin(url: string): string | null;
}

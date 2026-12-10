export class Phone {
    /**
     * E.164 form, or null when it is not a usable number.
     * @param {string} input
     * @returns {string|null}
     */
    static normalise(input: string): string | null;
}

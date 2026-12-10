/**
 * @typedef {object} WebhookKeyStore
 * @property {(name: string) => Promise<string|null>} setting
 * @property {(name: string, value: string, encrypted?: boolean) => Promise<void>} saveSetting
 */
/**
 * @typedef {object} WebhookKeyCrypto
 * @property {(plain: string, context?: string) => Promise<string>} encrypt
 * @property {(stored: string, context?: string) => Promise<string|null>} decrypt
 * @property {() => Promise<string>} webhookKey
 */
export class WebhookKey {
    static SETTING: string;
    /**
     * @param {WebhookKeyStore} store
     * @param {WebhookKeyCrypto} crypto
     * @param {{ randomBytes?: (n: number) => Uint8Array }} [options] `randomBytes`: runtime.randomBytes
     */
    constructor(store: WebhookKeyStore, crypto: WebhookKeyCrypto, options?: {
        randomBytes?: (n: number) => Uint8Array;
    });
    /** @private */ private store;
    /** @private */ private crypto;
    /** @private */ private random;
    /**
     * The current key (64 hex characters).
     * @returns {Promise<string>}
     */
    get(): Promise<string>;
    /**
     * "stored" once regenerated, else "derived" (from the install secret).
     * @returns {Promise<'stored'|'derived'>}
     */
    source(): Promise<"stored" | "derived">;
    /**
     * Replaces the key with a new random one and returns it; the old key stops working at once.
     * @returns {Promise<string>}
     */
    regenerate(): Promise<string>;
}
export type WebhookKeyStore = {
    setting: (name: string) => Promise<string | null>;
    saveSetting: (name: string, value: string, encrypted?: boolean) => Promise<void>;
};
export type WebhookKeyCrypto = {
    encrypt: (plain: string, context?: string) => Promise<string>;
    decrypt: (stored: string, context?: string) => Promise<string | null>;
    webhookKey: () => Promise<string>;
};

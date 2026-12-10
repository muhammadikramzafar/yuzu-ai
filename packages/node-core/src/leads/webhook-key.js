// @ts-check
/**
 * Port of Yuzu\Leads\WebhookKey: the key that signs lead webhooks (X-Yuzu-Signature). A random
 * key stored encrypted in the settings table ("secret.webhook_key", out of the settings tree), so
 * the owner can rotate it on its own. Installs that never regenerated it keep using the key derived
 * from the install secret (Crypto.webhookKey()), so existing receivers don't break.
 */

import { toHex } from '../support/bytes.js';
import { webRandomBytes } from '../runtime/runtime.js';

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
  static SETTING = 'secret.webhook_key';

  /**
   * @param {WebhookKeyStore} store
   * @param {WebhookKeyCrypto} crypto
   * @param {{ randomBytes?: (n: number) => Uint8Array }} [options] `randomBytes`: runtime.randomBytes
   */
  constructor(store, crypto, options = {}) {
    /** @private */ this.store = store;
    /** @private */ this.crypto = crypto;
    /** @private */ this.random = options.randomBytes ?? webRandomBytes;
  }

  /**
   * The current key (64 hex characters).
   * @returns {Promise<string>}
   */
  async get() {
    const stored = await this.store.setting(WebhookKey.SETTING);
    if (stored !== null && stored !== '') {
      const plain = await this.crypto.decrypt(stored, WebhookKey.SETTING);
      // PHP's /^[a-f0-9]{64}$/ ("$" also before a final "\n")
      if (typeof plain === 'string' && /^[a-f0-9]{64}\n?$/.test(plain)) {
        return plain;
      }
    }
    return this.crypto.webhookKey();
  }

  /**
   * "stored" once regenerated, else "derived" (from the install secret).
   * @returns {Promise<'stored'|'derived'>}
   */
  async source() {
    const stored = await this.store.setting(WebhookKey.SETTING);
    return stored !== null && stored !== '' && (await this.crypto.decrypt(stored, WebhookKey.SETTING)) !== null ? 'stored' : 'derived';
  }

  /**
   * Replaces the key with a new random one and returns it; the old key stops working at once.
   * @returns {Promise<string>}
   */
  async regenerate() {
    const key = toHex(this.random(32));
    await this.store.saveSetting(WebhookKey.SETTING, await this.crypto.encrypt(key, WebhookKey.SETTING), true);
    return key;
  }
}

// @ts-check
/**
 * Port of Yuzu\Support\Crypto (spec/v0.3.md 8.1): encrypts stored secrets (API keys) with
 * AES-256-GCM and hashes visitor IPs, both keyed from the install's secret, byte for byte as the
 * PHP core does. WebCrypto (`crypto.subtle`, `crypto.getRandomValues`) and TextEncoder only: the
 * shared core also runs on Cloudflare Workers.
 */

import { utf8, utf8Decode, toHex, base64Encode, phpBase64DecodeStrict, timingSafeEqual, concatBytes } from './bytes.js';
import { phpTrim, asciiUpper, byteLength, PCRE } from './php.js';
import { inetPton, unmapIpv4 } from './inet.js';
import { InvalidArgumentError } from './errors.js';

const PREFIX = 'v1:';

/** 32 letters and digits that can't be mistaken for each other (no 0/O or 1/I). */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** PHP `/[\s\-]+/` (no /u: `\s` is the ASCII class, NBSP and U+2003 are kept). */
const CODE_SEPARATORS = new RegExp(`[${PCRE.A_SPACE_CHARS}\\-]+`, 'gu');

/**
 * Instances per secret, for create() without a custom IV source. The secret is per install, not
 * per request, so caching it in module scope is fine (one entry per install in this isolate).
 * @type {Map<string, Crypto>}
 */
const instances = new Map();

/**
 * A view WebCrypto accepts as BufferSource under TypeScript's lib types.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array<ArrayBuffer>}
 */
function bs(bytes) {
  return /** @type {Uint8Array<ArrayBuffer>} */ (bytes);
}

/**
 * Imports an HMAC-SHA256 key. An empty key is replaced by 64 zero bytes, which RFC 2104 makes
 * equivalent (keys are zero-padded to the block size); WebCrypto refuses zero-length keys, PHP's
 * hash_hmac() accepts them.
 * @param {Uint8Array} raw
 * @returns {Promise<CryptoKey>}
 */
function importHmacKey(raw) {
  return crypto.subtle.importKey('raw', bs(raw.length === 0 ? new Uint8Array(64) : raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/**
 * Raw HMAC-SHA256.
 * @param {CryptoKey} key
 * @param {string} data UTF-8 encoded
 * @returns {Promise<Uint8Array>}
 */
async function hmacRaw(key, data) {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, bs(utf8(data))));
}

/**
 * Encrypts stored secrets and hashes IPs, keyed from the install secret (PHP Yuzu\Support\Crypto).
 */
export class Crypto {
  /** @type {Uint8Array} */
  #secret;
  /** @type {(n: number) => Uint8Array} */
  #iv;
  /** @type {Promise<CryptoKey>|null} */
  #ikm = null;
  /** @type {Map<string, Promise<Uint8Array>>} derived 32-byte keys per purpose */
  #raw = new Map();
  /** @type {Map<string, Promise<CryptoKey>>} imported HMAC keys per purpose */
  #hmacKeys = new Map();
  /** @type {Promise<CryptoKey>|null} the AES-GCM key (purpose yuzu-settings) */
  #aesKey = null;

  /**
   * Prefer Crypto.create(), which caches instances per secret. Keys are derived lazily.
   * @param {string} secret the install secret, at least 32 bytes
   * @param {{ iv?: (n: number) => Uint8Array }} [options] `iv`: IV source, for test vectors only
   * @throws {InvalidArgumentError} when the secret is shorter than 32 bytes
   */
  constructor(secret, options = {}) {
    if (byteLength(secret) < 32) {
      throw new InvalidArgumentError('Yuzu: the secret must be at least 32 characters (use Crypto::generateSecret())');
    }
    this.#secret = utf8(secret);
    this.#iv = options.iv ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
  }

  /**
   * The Crypto for `secret`: one instance per secret in this process/isolate, unless a custom IV
   * source is passed (then always a new, uncached instance).
   * @param {string} secret the install secret, at least 32 bytes
   * @param {{ iv?: (n: number) => Uint8Array }} [options] `iv`: IV source, for test vectors only
   * @returns {Promise<Crypto>}
   * @throws {InvalidArgumentError} (as a rejection) when the secret is shorter than 32 bytes
   */
  static async create(secret, options = {}) {
    if (options.iv) {
      return new Crypto(secret, options);
    }
    let c = instances.get(secret);
    if (!c) {
      c = new Crypto(secret);
      instances.set(secret, c);
    }
    return c;
  }

  /**
   * 64 random hex characters (PHP bin2hex(random_bytes(32))).
   * @returns {string}
   */
  static generateSecret() {
    return toHex(crypto.getRandomValues(new Uint8Array(32)));
  }

  /**
   * AES-256-GCM; `context` (e.g. the setting name) is authenticated: the value only decrypts
   * under the same context. Returns 'v1:' + base64(iv ‖ tag ‖ cipher).
   * @param {string} plain
   * @param {string} [context]
   * @returns {Promise<string>}
   */
  async encrypt(plain, context = '') {
    const iv = this.#iv(12);
    if (!(iv instanceof Uint8Array) || iv.length !== 12) {
      throw new Error('Yuzu: encryption failed');
    }
    /** @type {AesGcmParams} */
    const params = { name: 'AES-GCM', iv: bs(iv), tagLength: 128 };
    if (context !== '') {
      params.additionalData = bs(utf8(context));
    }
    const out = new Uint8Array(await crypto.subtle.encrypt(params, await this.#aes(), bs(utf8(plain))));
    // WebCrypto returns cipher ‖ tag; PHP stores iv ‖ tag ‖ cipher
    const cipher = out.subarray(0, out.length - 16);
    const tag = out.subarray(out.length - 16);
    return PREFIX + base64Encode(concatBytes(iv, tag, cipher));
  }

  /**
   * Null if the value was not encrypted with this secret and context, or was changed; never
   * throws. Like PHP, a value whose ciphertext is empty (an encrypted '') is also null (raw length
   * must be at least 29 bytes). The plaintext bytes are decoded as UTF-8 with replacement (PHP
   * returns the raw bytes; Yuzu only ever encrypts valid UTF-8).
   * @param {string} stored
   * @param {string} [context]
   * @returns {Promise<string|null>}
   */
  async decrypt(stored, context = '') {
    try {
      if (typeof stored !== 'string' || !stored.startsWith(PREFIX)) {
        return null;
      }
      const raw = phpBase64DecodeStrict(stored.slice(PREFIX.length));
      if (raw === null || raw.length < 29) {
        return null;
      }
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const cipher = raw.subarray(28);
      /** @type {AesGcmParams} */
      const params = { name: 'AES-GCM', iv: bs(iv), tagLength: 128 };
      if (context !== '') {
        params.additionalData = bs(utf8(context));
      }
      const plain = await crypto.subtle.decrypt(params, await this.#aes(), bs(concatBytes(cipher, tag)));
      return utf8Decode(new Uint8Array(plain));
    } catch {
      return null;
    }
  }

  /**
   * Blind index for exact search of encrypted values (lead phone/email): hex HMAC-SHA256 with
   * the key derived for 'yuzu-blind:' + field.
   * @param {string} field
   * @param {string} normalised
   * @returns {Promise<string>}
   */
  async blindIndex(field, normalised) {
    return toHex(await hmacRaw(await this.#hmacKey('yuzu-blind:' + field), normalised));
  }

  /**
   * The webhook signing key derived from the secret (hex of HKDF 'yuzu-webhook'): the fallback
   * for installs that never generated their own.
   * @returns {Promise<string>}
   */
  async webhookKey() {
    return toHex(await this.#key('yuzu-webhook'));
  }

  /**
   * Keyed hash of a visitor IP. An IPv4-mapped address (::ffff:a.b.c.d) counts as a.b.c.d
   * (spec 22 item 2); other IPv6 addresses are grouped by their /64 network. Anything else
   * (IPv4, invalid input) is hashed as given, untrimmed, as PHP does.
   * @param {string} ip
   * @returns {Promise<string>}
   */
  async hashIp(ip) {
    const trimmed = phpTrim(ip);
    const unmapped = unmapIpv4(trimmed);
    if (unmapped !== trimmed) {
      ip = unmapped;
    } else {
      const packed = inetPton(trimmed);
      if (packed !== null && packed.length === 16) {
        ip = toHex(packed.subarray(0, 8)) + '::/64';
      }
    }
    return toHex(await hmacRaw(await this.#hmacKey('yuzu-ip'), ip));
  }

  /**
   * Keyed hash for `purpose` (sessions, CSRF tokens): hex HMAC-SHA256 with the key derived for
   * 'yuzu-hmac:' + purpose. Compare results with timingSafeEqual().
   * @param {string} purpose
   * @param {string} data
   * @returns {Promise<string>}
   */
  async hmac(purpose, data) {
    return toHex(await hmacRaw(await this.#hmacKey('yuzu-hmac:' + purpose), data));
  }

  /**
   * The one-time setup code for the admin panel, derived from the secret: XXXX-XXXX-XXXX.
   * @returns {Promise<string>}
   */
  async setupCode() {
    const raw = await hmacRaw(await this.#hmacKey('yuzu-setup'), 'admin-setup');
    let code = '';
    for (let i = 0; i < 12; i++) {
      code += CODE_ALPHABET[raw[i] % 32]; // 256 is a multiple of 32: no bias
    }
    return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8, 12)}`;
  }

  /**
   * True when `input` is the setup code; dashes, ASCII whitespace and ASCII case are ignored
   * (PHP's pattern has no /u: a non-breaking space is not removed).
   * @param {string} input
   * @returns {Promise<boolean>}
   */
  async setupCodeMatches(input) {
    const clean = asciiUpper(input.replace(CODE_SEPARATORS, ''));
    return timingSafeEqual((await this.setupCode()).replaceAll('-', ''), clean);
  }

  /**
   * "…wxyz" style display: only the last 4 bytes, and none of a key of 12 bytes or fewer.
   * @param {string} key
   * @returns {string}
   */
  static mask(key) {
    const len = byteLength(key);
    if (len <= 12) {
      return '•'.repeat(Math.min(len, 8));
    }
    return '…' + utf8Decode(utf8(key).subarray(-4));
  }

  /**
   * The X-Yuzu-Signature "v1" value (PHP Yuzu\Leads\Notifier::sign): hex HMAC-SHA256 of
   * "<timestamp>.<delivery>.<body>" with `key` used as its UTF-8 bytes.
   * @param {string} key
   * @param {string} timestamp
   * @param {string} delivery
   * @param {string} body
   * @returns {Promise<string>}
   */
  static async sign(key, timestamp, delivery, body) {
    return toHex(await hmacRaw(await importHmacKey(utf8(key)), timestamp + '.' + delivery + '.' + body));
  }

  /**
   * hash_hkdf('sha256', secret, 32, purpose): empty salt, info = purpose.
   * @param {string} purpose
   * @returns {Promise<Uint8Array>}
   */
  #key(purpose) {
    let p = this.#raw.get(purpose);
    if (!p) {
      p = (async () => {
        this.#ikm ??= crypto.subtle.importKey('raw', bs(this.#secret), 'HKDF', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits(
          { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: bs(utf8(purpose)) },
          await this.#ikm,
          256,
        );
        return new Uint8Array(bits);
      })();
      this.#raw.set(purpose, p);
    }
    return p;
  }

  /**
   * @param {string} purpose
   * @returns {Promise<CryptoKey>}
   */
  #hmacKey(purpose) {
    let k = this.#hmacKeys.get(purpose);
    if (!k) {
      k = this.#key(purpose).then(importHmacKey);
      this.#hmacKeys.set(purpose, k);
    }
    return k;
  }

  /** @returns {Promise<CryptoKey>} */
  #aes() {
    this.#aesKey ??= this.#key('yuzu-settings').then((raw) =>
      crypto.subtle.importKey('raw', bs(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']),
    );
    return this.#aesKey;
  }

  /**
   * The derived key for `purpose` as hex (for the HKDF vectors in tests; not used by the core).
   * @param {string} purpose
   * @returns {Promise<string>}
   */
  async derivedKeyHex(purpose) {
    return toHex(await this.#key(purpose));
  }
}

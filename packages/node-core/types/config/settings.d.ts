/**
 * One row of the settings table.
 * @typedef {object} SettingsRow
 * @property {string} value     JSON text, or ciphertext when encrypted
 * @property {boolean} encrypted
 */
/**
 * What Settings needs from the Store (packages/node-core/src/store/store.js satisfies it).
 * `settings()` returns every row keyed by name, ordered like PHP's `ORDER BY LENGTH(name), name`
 * (shorter names first, so "limits" is applied before "limits.per_ip_hour"), and an empty Map when
 * the table does not exist yet.
 * @typedef {object} SettingsStore
 * @property {() => Promise<Map<string, SettingsRow>>} settings
 * @property {(name: string, value: string, encrypted?: boolean) => Promise<void>} saveSetting
 * @property {(name: string) => Promise<void>} deleteSetting
 */
/**
 * What Settings needs from Crypto (packages/node-core/src/support/crypto.js satisfies it).
 * `decrypt()` gives null when the value can't be decrypted (wrong secret, tampered).
 * @typedef {object} SettingsCrypto
 * @property {(plain: string, context?: string) => Promise<string>} encrypt
 * @property {(stored: string, context?: string) => Promise<string|null>} decrypt
 */
/**
 * One credential and where it comes from.
 * @typedef {object} Credential
 * @property {'env'|'host'|'panel'|'none'} source
 * @property {string|null} value
 */
/**
 * Host "keys" option: provider => { key: ..., account: ... }.
 * @typedef {Record<string, Record<string, string>>} HostKeys
 */
/**
 * Credential fields per provider for credentials(): a list of provider names (fields key and
 * account), or provider => fields (plain object or Map).
 * @typedef {string[]|Record<string, string[]|string>|Map<string, string[]|string>} ProviderFields
 */
/**
 * The environment lookups (runtime.env): YUZU_<PROVIDER>_<FIELD>.
 * @typedef {Readonly<Record<string, string|undefined>>} SettingsEnv
 */
/** @typedef {unknown[]|Record<string, unknown>} PhpArray */
/** The settings of one Yuzu instance. Build it with `await Settings.load(...)`. */
export class Settings {
    /** The AI modes (spec/v0.2.md 2.1); any other stored value reads as free_only. */
    static AI_MODES: readonly string[];
    /**
     * Reads the stored settings and builds the layered tree.
     * @param {SettingsStore} store
     * @param {SettingsCrypto} crypto
     * @param {Record<string, unknown>} [hostConfig] the host's "config" option (copied, never changed)
     * @param {HostKeys} [hostKeys] provider => { key: ..., account: ... }
     * @param {SettingsEnv} [env] runtime.env, for YUZU_<PROVIDER>_<FIELD>
     * @returns {Promise<Settings>}
     */
    static load(store: SettingsStore, crypto: SettingsCrypto, hostConfig?: Record<string, unknown>, hostKeys?: HostKeys, env?: SettingsEnv): Promise<Settings>;
    /**
     * PHP Settings::merge(): `over` into `base`, recursively where both sides are associative
     * (non-list) arrays; anything else (lists, scalars, an empty array on either side) replaces.
     * Returns a new tree; neither argument is changed. `__proto__`, `constructor` and `prototype`
     * keys of `over` are skipped.
     * @param {PhpArray} base
     * @param {PhpArray|Map<string, unknown>} over
     * @returns {PhpArray}
     */
    static merge(base: PhpArray, over: PhpArray | Map<string, unknown>): PhpArray;
    /**
     * Internal: use Settings.load(), which reads the stored rows first (PHP's constructor does it
     * synchronously).
     * @param {SettingsStore} store
     * @param {SettingsCrypto} crypto
     * @param {Record<string, unknown>} hostConfig
     * @param {HostKeys} hostKeys
     * @param {SettingsEnv} env
     * @param {Map<string, SettingsRow>} rows what store.settings() returned
     */
    constructor(store: SettingsStore, crypto: SettingsCrypto, hostConfig: Record<string, unknown>, hostKeys: HostKeys, env: SettingsEnv, rows: Map<string, SettingsRow>);
    /**
     * The value at a dotted path (a copy), or `fallback` when the path is missing.
     * @param {string} path
     * @param {unknown} [fallback]
     * @returns {unknown}
     */
    get(path: string, fallback?: unknown): unknown;
    /**
     * PHP (int) of the value.
     * @param {string} path
     * @param {number} [fallback]
     * @returns {number}
     */
    int(path: string, fallback?: number): number;
    /**
     * Accepts true/false, 1/0 and "true"/"false"/"yes"/"no"/"on"/"off"; anything else gives `fallback`.
     * @param {string} path
     * @param {boolean} [fallback]
     * @returns {boolean}
     */
    bool(path: string, fallback?: boolean): boolean;
    /**
     * True only for a real boolean true: used for switches that cost money (allow_paid).
     * @param {string} path
     * @returns {boolean}
     */
    strictTrue(path: string): boolean;
    /**
     * The whole tree (a copy).
     * @returns {Record<string, unknown>}
     */
    all(): Record<string, unknown>;
    /**
     * Saves a non-secret setting (admin panel). Value is stored as JSON.
     * @param {string} path
     * @param {unknown} value
     * @returns {Promise<void>}
     * @throws {InvalidArgumentError} for keys.* / secret.* paths and unsafe path segments
     */
    save(path: string, value: unknown): Promise<void>;
    /**
     * Saves one credential (e.g. provider "groq", field "key"), encrypted. Empty value removes it.
     * @param {string} provider
     * @param {string} field
     * @param {string} value
     * @returns {Promise<void>}
     */
    saveKey(provider: string, field: string, value: string): Promise<void>;
    /**
     * What the host passed in code ("config" option), as a copy; the admin panel shows these paths
     * read-only.
     * @returns {Record<string, unknown>}
     */
    hostConfig(): Record<string, unknown>;
    /**
     * True when the host config sets this dotted path.
     * @param {string} path
     * @returns {boolean}
     */
    hostSets(path: string): boolean;
    /**
     * One credential and where it comes from: env, host, panel or none.
     * The value is for server-side use only: never send it to a browser.
     * @param {string} provider
     * @param {string} field
     * @param {Map<string, SettingsRow>|null} [stored] store.settings(), when the caller has it already
     * @returns {Promise<Credential>}
     */
    credential(provider: string, field: string, stored?: Map<string, SettingsRow> | null): Promise<Credential>;
    /**
     * Credentials per provider, from env > host option > admin panel. Fields must match
     * ^[a-z_]{1,20}$; provider and field names `__proto__`, `constructor` and `prototype` are
     * skipped (spec 19 item 35).
     * @param {ProviderFields} providers provider names (fields key and account, as in v0.1), or
     *   provider => credential fields (Catalog.providerFields())
     * @returns {Promise<Record<string, Record<string, string>>>}
     */
    credentials(providers: ProviderFields): Promise<Record<string, Record<string, string>>>;
    /**
     * Legacy hard off: the host config sets `allow_paid` to anything but true, or it reads as a
     * real false from any layer (spec/v0.2.md 2.1). `allow_paid: true` does nothing on its own.
     * @returns {boolean}
     */
    paidLocked(): boolean;
    /**
     * The effective AI mode: `ai.mode` when it is a known mode, else free_only; always free_only
     * while paidLocked(). Whether paid calls may actually run is BudgetGate.paidAllowed()'s call.
     * @returns {string}
     */
    aiMode(): string;
    #private;
}
/**
 * One row of the settings table.
 */
export type SettingsRow = {
    /**
     * JSON text, or ciphertext when encrypted
     */
    value: string;
    encrypted: boolean;
};
/**
 * What Settings needs from the Store (packages/node-core/src/store/store.js satisfies it).
 * `settings()` returns every row keyed by name, ordered like PHP's `ORDER BY LENGTH(name), name`
 * (shorter names first, so "limits" is applied before "limits.per_ip_hour"), and an empty Map when
 * the table does not exist yet.
 */
export type SettingsStore = {
    settings: () => Promise<Map<string, SettingsRow>>;
    saveSetting: (name: string, value: string, encrypted?: boolean) => Promise<void>;
    deleteSetting: (name: string) => Promise<void>;
};
/**
 * What Settings needs from Crypto (packages/node-core/src/support/crypto.js satisfies it).
 * `decrypt()` gives null when the value can't be decrypted (wrong secret, tampered).
 */
export type SettingsCrypto = {
    encrypt: (plain: string, context?: string) => Promise<string>;
    decrypt: (stored: string, context?: string) => Promise<string | null>;
};
/**
 * One credential and where it comes from.
 */
export type Credential = {
    source: "env" | "host" | "panel" | "none";
    value: string | null;
};
/**
 * Host "keys" option: provider => { key: ..., account: ... }.
 */
export type HostKeys = Record<string, Record<string, string>>;
/**
 * Credential fields per provider for credentials(): a list of provider names (fields key and
 * account), or provider => fields (plain object or Map).
 */
export type ProviderFields = string[] | Record<string, string[] | string> | Map<string, string[] | string>;
/**
 * The environment lookups (runtime.env): YUZU_<PROVIDER>_<FIELD>.
 */
export type SettingsEnv = Readonly<Record<string, string | undefined>>;
export type PhpArray = unknown[] | Record<string, unknown>;

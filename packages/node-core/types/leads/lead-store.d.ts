export class LeadStore {
    static STATUSES: readonly string[];
    /** Name search decrypts in the core, so it looks at the newest this many leads. */
    static NAME_SEARCH_LIMIT: number;
    /**
     * @param {Database} db
     * @param {LeadCrypto} crypto
     * @param {{ now?: () => number }} [options] `now`: clock in epoch ms (runtime.now)
     */
    constructor(db: Database, crypto: LeadCrypto, options?: {
        now?: () => number;
    });
    /** @private */ private db;
    /** @private */ private crypto;
    /** @private */ private clock;
    /**
     * @param {string} e164
     * @returns {Promise<string>}
     */
    phoneHash(e164: string): Promise<string>;
    /**
     * @param {string} email
     * @returns {Promise<string>}
     */
    emailHash(email: string): Promise<string>;
    /**
     * @param {NewLead} lead phone in E.164
     * @returns {Promise<number>} the new id
     */
    create(lead: NewLead): Promise<number>;
    /**
     * @param {number} id
     * @returns {Promise<Lead|null>} decrypted
     */
    get(id: number): Promise<Lead | null>;
    /**
     * Leads for the admin list, newest first. `q`: a ref, an exact phone or email (blind index),
     * or part of a name (decrypted and filtered here, over the newest NAME_SEARCH_LIMIT leads).
     * @param {number} offset
     * @param {number} limit
     * @param {string} [q]
     * @param {string} [status]
     * @returns {Promise<{ items: Lead[], total: number }>}
     */
    list(offset: number, limit: number, q?: string, status?: string): Promise<{
        items: Lead[];
        total: number;
    }>;
    /**
     * Newest first, for the CSV export.
     * @param {string} [status]
     * @param {number} [max]
     * @returns {Promise<Lead[]>}
     */
    export(status?: string, max?: number): Promise<Lead[]>;
    /**
     * @param {string} e164
     * @returns {Promise<Lead[]>}
     */
    findByPhone(e164: string): Promise<Lead[]>;
    /**
     * @param {string} email
     * @returns {Promise<Lead[]>}
     */
    findByEmail(email: string): Promise<Lead[]>;
    /**
     * @param {number} conversationId
     * @returns {Promise<Lead[]>}
     */
    findByConversation(conversationId: number): Promise<Lead[]>;
    /**
     * @param {number} conversationId
     * @returns {Promise<number[]>}
     */
    idsForConversation(conversationId: number): Promise<number[]>;
    /**
     * @param {number} conversationId
     * @returns {Promise<number>}
     */
    countForConversation(conversationId: number): Promise<number>;
    /**
     * @param {number} id
     * @param {{ status?: string, note?: string|null }} changes
     * @returns {Promise<void>}
     */
    update(id: number, changes: {
        status?: string;
        note?: string | null;
    }): Promise<void>;
    /**
     * @param {number} id
     * @returns {Promise<void>}
     */
    setNotified(id: number): Promise<void>;
    /**
     * @param {number} id
     * @returns {Promise<boolean>}
     */
    delete(id: number): Promise<boolean>;
    /**
     * @param {number} conversationId
     * @returns {Promise<number>}
     */
    deleteForConversation(conversationId: number): Promise<number>;
    /**
     * @private
     * @param {string} field
     * @param {string} plain
     * @returns {Promise<string>}
     */
    private enc;
    /**
     * @private
     * @param {string} field
     * @param {unknown} stored
     * @returns {Promise<string|null>}
     */
    private dec;
    /**
     * @private
     * @param {Record<string, unknown>[]} rows
     * @returns {Promise<Lead[]>}
     */
    private decryptAll;
    /**
     * @private
     * @param {Record<string, unknown>} row
     * @returns {Promise<Lead>}
     */
    private decrypt;
}
export type Database = import("../store/database.js").Database;
export type LeadCrypto = {
    encrypt: (plain: string, context?: string) => Promise<string>;
    decrypt: (stored: string, context?: string) => Promise<string | null>;
    blindIndex: (field: string, normalised: string) => Promise<string>;
};
/**
 * LeadStore.create() input (phone in E.164).
 */
export type NewLead = {
    conversation_id: number | null;
    name: string;
    phone: string;
    email?: string | null | undefined;
    message?: string | null | undefined;
    fields?: string[] | Record<string, string> | undefined;
    page?: string | null | undefined;
    lang: string;
    ip_hash?: string | null | undefined;
    consent_at?: string | null | undefined;
};
/**
 * A decrypted lead, with PHP's keys, order and types.
 */
export type Lead = {
    id: number;
    created_at: string;
    updated_at: string;
    name: string | null;
    phone: string | null;
    email: string | null;
    message: string | null;
    /**
     * decoded JSON ([] when none)
     */
    fields: Record<string, unknown> | unknown[];
    status: string;
    note: string | null;
    page: string | null;
    lang: string | null;
    conversation_id: number | null;
    ref: string | null;
    notified: boolean;
    consent_at: string | null;
    consent_version: string | null;
};

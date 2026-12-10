export class Store {
    /**
     * "yz-4k7q", "YZ4K7Q" or "4K7Q" as "YZ-4K7Q", or null when it can't be a ref.
     * @param {string} q
     * @returns {string|null}
     */
    static normaliseRef(q: string): string | null;
    /**
     * True when `text` has `email` as a whole address (case-insensitive, not part of a longer one).
     * @param {string} text
     * @param {string} email
     * @returns {boolean}
     */
    static mentionsEmail(text: string, email: string): boolean;
    /**
     * True when a phone-like run in `text` normalises to `e164`.
     * @param {string} text
     * @param {string} e164
     * @param {(phone: string) => string|null} normalise Leads Phone.normalise
     * @returns {boolean}
     */
    static mentionsPhone(text: string, e164: string, normalise: (phone: string) => string | null): boolean;
    /**
     * @param {Database} db
     * @param {StoreOptions} [opts]
     */
    constructor(db: Database, opts?: StoreOptions);
    /** @private */ private database;
    /** @private */ private clock;
    /** @private */ private random;
    /** @private */ private normalisePhone;
    /** @returns {Database} */
    db(): Database;
    /**
     * @param {string} token
     * @returns {Promise<Row|null>}
     */
    conversation(token: string): Promise<Row | null>;
    /**
     * @param {string|null} ipHash
     * @param {string|null} page
     * @param {string|null} lang
     * @returns {Promise<Row & { id: number, token: string }>}
     */
    createConversation(ipHash: string | null, page: string | null, lang: string | null): Promise<Row & {
        id: number;
        token: string;
    }>;
    /**
     * The last `limit` messages of a conversation, oldest first.
     * @param {number} conversationId
     * @param {number} limit
     * @returns {Promise<{ role: string, content: string }[]>}
     */
    history(conversationId: number, limit: number): Promise<{
        role: string;
        content: string;
    }[]>;
    /**
     * @param {number} conversationId
     * @param {string} role
     * @param {string} content
     * @param {{ page?: string|null, ip_hash?: string|null, provider?: string|null, model?: string|null, links_json?: string|null, no_info?: number|boolean|null }} [meta]
     * @returns {Promise<number>} the message id
     */
    addMessage(conversationId: number, role: string, content: string, meta?: {
        page?: string | null;
        ip_hash?: string | null;
        provider?: string | null;
        model?: string | null;
        links_json?: string | null;
        no_info?: number | boolean | null;
    }): Promise<number>;
    /**
     * Remove a message that got no answer, and undo its count.
     * @param {number} conversationId
     * @param {number} messageId
     */
    removeMessage(conversationId: number, messageId: number): Promise<void>;
    /**
     * Stores feedback only if the message is an assistant reply in this conversation.
     * @param {number} conversationId
     * @param {number} messageId
     * @param {number} value
     * @returns {Promise<boolean>}
     */
    feedback(conversationId: number, messageId: number, value: number): Promise<boolean>;
    /**
     * Marks the conversation as consented (privacy.require_consent).
     * @param {number} conversationId
     */
    setConsent(conversationId: number): Promise<void>;
    /**
     * The conversation's short reference ("YZ-4K7Q"), created on first use; a collision is retried.
     * @param {number} conversationId
     * @returns {Promise<string>}
     */
    conversationRef(conversationId: number): Promise<string>;
    /**
     * @param {string} ref
     * @returns {Promise<Row|null>}
     */
    conversationByRef(ref: string): Promise<Row | null>;
    /**
     * Counts one hit of `name` in a fixed window from the first hit; returns the count including
     * this hit. One atomic statement (spec 7.7); PHP's read-then-write can under-count.
     * @param {string} name
     * @param {number} windowSeconds
     * @returns {Promise<number>}
     */
    hit(name: string, windowSeconds: number): Promise<number>;
    /**
     * Takes back one hit of `name` (a request that was counted but not served), keeping its window.
     * @param {string} name
     */
    unhit(name: string): Promise<void>;
    /**
     * Current count of `name` in its window, without counting a hit.
     * @param {string} name
     * @returns {Promise<number>}
     */
    hits(name: string): Promise<number>;
    /**
     * @param {Result} r
     * @param {string} purpose
     * @param {boolean} fallback
     * @param {CallContext|null} [ctx]
     */
    logUsage(r: Result, purpose: string, fallback: boolean, ctx?: CallContext | null): Promise<void>;
    /**
     * @param {string} provider
     * @param {string} model
     * @param {string} since
     * @returns {Promise<number>}
     */
    successfulCallsSince(provider: string, model: string, since: string): Promise<number>;
    /**
     * @param {string} name
     * @param {string} value
     * @param {number} ttlSeconds
     */
    setState(name: string, value: string, ttlSeconds: number): Promise<void>;
    /**
     * @param {string} name
     * @returns {Promise<string|null>}
     */
    state(name: string): Promise<string | null>;
    /**
     * @param {string} name
     * @returns {Promise<number|null>}
     */
    stateExpiry(name: string): Promise<number | null>;
    /** @param {string} name */
    clearState(name: string): Promise<void>;
    /**
     * Stored settings in PHP's order (shorter names first, so "limits" is applied before
     * "limits.per_ip_hour"); an empty Map before install.
     * @returns {Promise<Map<string, SettingsRow>>}
     */
    settings(): Promise<Map<string, SettingsRow>>;
    /**
     * @param {string} name
     * @param {string} value
     * @param {boolean} [encrypted]
     */
    saveSetting(name: string, value: string, encrypted?: boolean): Promise<void>;
    /**
     * One stored setting's raw value, or null.
     * @param {string} name
     * @returns {Promise<string|null>}
     */
    setting(name: string): Promise<string | null>;
    /** @param {string} name */
    deleteSetting(name: string): Promise<void>;
    /** @returns {Promise<Row[]>} */
    activeFacts(): Promise<Row[]>;
    /**
     * @param {string} topic
     * @param {string} fact
     * @param {string} [lang]
     * @param {string|null} [url]
     * @param {boolean} [always]
     * @param {number} [sort]
     * @returns {Promise<number>}
     */
    addFact(topic: string, fact: string, lang?: string, url?: string | null, always?: boolean, sort?: number): Promise<number>;
    /**
     * Facts for the admin panel, newest first.
     * @param {number} offset
     * @param {number} limit
     * @param {string} [q]
     * @returns {Promise<{ items: Row[], total: number }>}
     */
    facts(offset: number, limit: number, q?: string): Promise<{
        items: Row[];
        total: number;
    }>;
    /**
     * @param {number} id
     * @returns {Promise<Row|null>}
     */
    fact(id: number): Promise<Row | null>;
    /**
     * @param {{ topic: string, fact: string, lang: string, url: string|null, always: boolean, active: boolean }} f
     * @returns {Promise<number>}
     */
    createFact(f: {
        topic: string;
        fact: string;
        lang: string;
        url: string | null;
        always: boolean;
        active: boolean;
    }): Promise<number>;
    /**
     * @param {number} id
     * @param {{ topic?: string, fact?: string, lang?: string, url?: string|null, always?: boolean, active?: boolean }} f
     */
    updateFact(id: number, f: {
        topic?: string;
        fact?: string;
        lang?: string;
        url?: string | null;
        always?: boolean;
        active?: boolean;
    }): Promise<void>;
    /**
     * @param {number} id
     * @returns {Promise<boolean>}
     */
    deleteFact(id: number): Promise<boolean>;
    /**
     * @param {boolean} [activeOnly]
     * @returns {Promise<number>}
     */
    countFacts(activeOnly?: boolean): Promise<number>;
    /**
     * Conversations, most recent first. filter: all, unanswered or down; q searches the messages.
     * @param {number} offset
     * @param {number} limit
     * @param {string} [q]
     * @param {string} [filter]
     * @returns {Promise<{ items: Row[], total: number }>}
     */
    conversations(offset: number, limit: number, q?: string, filter?: string): Promise<{
        items: Row[];
        total: number;
    }>;
    /**
     * @param {number} id
     * @returns {Promise<Row|null>}
     */
    conversationById(id: number): Promise<Row | null>;
    /**
     * @param {number} id
     * @returns {Promise<Row[]>}
     */
    conversationMessages(id: number): Promise<Row[]>;
    /**
     * Ids of conversations whose messages contain the email address as a whole address: a LIKE
     * prefilter, then a boundary check ("mad@gmail.com" does not match "ahmad@gmail.com").
     * @param {string} email
     * @param {number} [limit]
     * @returns {Promise<number[]>}
     */
    conversationIdsMentioningEmail(email: string, limit?: number): Promise<number[]>;
    /**
     * Ids of conversations whose messages contain the phone number however it was typed: a LIKE
     * prefilter on the last 7 digits (in ASCII, Arabic-Indic and Extended Arabic-Indic digits),
     * then each phone-like run is normalised to E.164 and compared.
     * @param {string} e164
     * @param {number} [limit]
     * @returns {Promise<number[]>}
     */
    conversationIdsMentioningPhone(e164: string, limit?: number): Promise<number[]>;
    /**
     * Distinct conversation ids, newest first, of messages that pass the SQL prefilter and `match`.
     * @private
     * @param {string} where
     * @param {string[]} params
     * @param {(text: string) => boolean} match
     * @param {number} limit
     * @returns {Promise<number[]>}
     */
    private mentioning;
    /**
     * Deletes a conversation with its messages and feedback (also explicitly, in case foreign keys
     * are off) and unlinks its leads. One transaction; one batch on D1.
     * @param {number} id
     * @returns {Promise<boolean>}
     */
    deleteConversation(id: number): Promise<boolean>;
    /**
     * Answers that had no information or got a thumbs down, newest first, with the question before them.
     * @param {string} since
     * @param {number} [limit]
     * @returns {Promise<Row[]>}
     */
    unanswered(since: string, limit?: number): Promise<Row[]>;
    /**
     * @param {string} since
     * @returns {Promise<{ conversations: number, messages: number, unanswered: number, thumbs_up: number, thumbs_down: number, chat_answers: number, chat_fallbacks: number, leads: number }>}
     */
    activitySince(since: string): Promise<{
        conversations: number;
        messages: number;
        unanswered: number;
        thumbs_up: number;
        thumbs_down: number;
        chat_answers: number;
        chat_fallbacks: number;
        leads: number;
    }>;
    /**
     * True when a chat came from a page of the site since then (the widget is installed).
     * @param {string} since
     * @returns {Promise<boolean>}
     */
    chatFromPageSince(since: string): Promise<boolean>;
    /**
     * @param {string} since
     * @returns {Promise<{ date: string, calls: number, ok: number, tokens: number, cost_micros: number }[]>}
     */
    usageByDay(since: string): Promise<{
        date: string;
        calls: number;
        ok: number;
        tokens: number;
        cost_micros: number;
    }[]>;
    /**
     * One row per provider and model; billing "paid" when any call in the period was paid.
     * @param {string} since
     * @returns {Promise<{ provider: string, model: string, calls: number, ok: number, tokens: number, avg_latency_ms: number, fallbacks: number, cost_micros: number, billing: string, estimated: number }[]>}
     */
    usageByProvider(since: string): Promise<{
        provider: string;
        model: string;
        calls: number;
        ok: number;
        tokens: number;
        avg_latency_ms: number;
        fallbacks: number;
        cost_micros: number;
        billing: string;
        estimated: number;
    }[]>;
    /**
     * Cost per UTC day from the usage rows.
     * @param {string} since
     * @returns {Promise<{ date: string, cost_micros: number }[]>}
     */
    costByDay(since: string): Promise<{
        date: string;
        cost_micros: number;
    }[]>;
    /**
     * @param {string} since
     * @returns {Promise<{ provider: string, model: string, billing: string, cost_micros: number, estimated: number }[]>}
     */
    costByProvider(since: string): Promise<{
        provider: string;
        model: string;
        billing: string;
        cost_micros: number;
        estimated: number;
    }[]>;
    /**
     * Cost per conversation (chat, translate and summary calls); first_question and started_at
     * are null for conversations deleted since.
     * @param {string} since
     * @param {number} [limit]
     * @returns {Promise<{ conversations: number, cost_micros: number, top: { id: number, started_at: string|null, first_question: string|null, calls: number, cost_micros: number }[] }>}
     */
    conversationCosts(since: string, limit?: number): Promise<{
        conversations: number;
        cost_micros: number;
        top: {
            id: number;
            started_at: string | null;
            first_question: string | null;
            calls: number;
            cost_micros: number;
        }[];
    }>;
    /**
     * The {ai_costs} rows of one UTC month ("YYYY-MM"), most expensive first.
     * @param {string} month
     * @returns {Promise<{ month: string, provider: string, model: string, calls: number, input_tokens: number, output_tokens: number, cost_micros: number, estimated_calls: number }[]>}
     */
    monthCosts(month: string): Promise<{
        month: string;
        provider: string;
        model: string;
        calls: number;
        input_tokens: number;
        output_tokens: number;
        cost_micros: number;
        estimated_calls: number;
    }[]>;
    /**
     * @param {string} since
     * @returns {Promise<number>}
     */
    conversationsSince(since: string): Promise<number>;
    /**
     * @param {number} offset
     * @param {number} limit
     * @param {string} [q]
     * @returns {Promise<{ items: Row[], total: number }>}
     */
    documents(offset: number, limit: number, q?: string): Promise<{
        items: Row[];
        total: number;
    }>;
    /**
     * @param {string} url
     * @returns {Promise<boolean>}
     */
    documentExists(url: string): Promise<boolean>;
    /**
     * The latest change to the crawl queue, or null.
     * @returns {Promise<string|null>}
     */
    lastCrawlActivity(): Promise<string | null>;
    /**
     * @param {string} name
     * @returns {Promise<string|null>}
     */
    meta(name: string): Promise<string | null>;
    /**
     * @param {string} name
     * @param {string} value
     */
    setMeta(name: string, value: string): Promise<void>;
    /**
     * Deletes old chats, usage rows and leads; returns [conversations, usage rows, state rows, leads]
     * deleted. Also settles budget holds older than `staleHoldSeconds` as spent in full (no email;
     * Budget.sweep() does that) and deletes {ai_costs} and {ai_budget} months older than 24 months.
     * @param {number} chatDays
     * @param {number} usageDays
     * @param {number} [leadDays]
     * @param {number} [staleHoldSeconds]
     * @returns {Promise<[number, number, number, number]>}
     */
    cleanup(chatDays: number, usageDays: number, leadDays?: number, staleHoldSeconds?: number): Promise<[number, number, number, number]>;
    /** @private */
    private unix;
    /** @private */
    private stamp;
}
export type Database = import("./database.js").Database;
export type Result = import("../providers/result.js").Result;
export type CallContext = import("../ai/call-context.js").CallContext;
export type SettingsRow = import("../config/settings.js").SettingsRow;
export type Row = Record<string, unknown>;
export type StoreOptions = {
    /**
     * epoch milliseconds (runtime.now); default Date.now
     */
    now?: (() => number) | undefined;
    /**
     * runtime.randomBytes; default WebCrypto
     */
    randomBytes?: ((n: number) => Uint8Array) | undefined;
    /**
     * Leads Phone.normalise (package N5), needed by conversationIdsMentioningPhone()
     */
    normalisePhone?: ((phone: string) => string | null) | undefined;
};

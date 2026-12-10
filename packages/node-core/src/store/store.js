// @ts-check
/**
 * Port of Store\Store: every read and write Yuzu needs, on top of a Database (spec/v0.3.md 7).
 * Every method is async; names, SQL, limits and casts are PHP's. Node-only differences (7.7):
 * hit() and unhit() are single atomic statements, deleteConversation() is one batch on D1, and
 * settings() sorts names byte-wise on Postgres (`COLLATE "C"`), as SQLite and MySQL do for ASCII.
 *
 * Rows returned as lists (facts(), conversations(), documents()…) are the driver's rows, as PHP
 * returns PDO's: MySQL and Postgres may give numbers as strings; callers cast where PHP casts.
 */

import { Budget } from '../ai/budget.js';
import { dbNow, sqlInt } from './database.js';
import { webRandomBytes } from '../runtime/runtime.js';
import { asciiUpper, codePoints, mbSubstr, phpFloat, phpInt, phpRound, phpTrim, PCRE, splitNoEmpty, utcStamp } from '../support/php.js';
import { toHex } from '../support/bytes.js';

/** @typedef {import('./database.js').Database} Database */
/** @typedef {import('../providers/result.js').Result} Result */
/** @typedef {import('../ai/call-context.js').CallContext} CallContext */
/** @typedef {import('../config/settings.js').SettingsRow} SettingsRow */
/** @typedef {Record<string, unknown>} Row */

/**
 * @typedef {object} StoreOptions
 * @property {() => number} [now]                       epoch milliseconds (runtime.now); default Date.now
 * @property {(n: number) => Uint8Array} [randomBytes]  runtime.randomBytes; default WebCrypto
 * @property {(phone: string) => string|null} [normalisePhone]
 *   Leads Phone.normalise (package N5), needed by conversationIdsMentioningPhone()
 */

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Phone digits: ASCII, Arabic-Indic, Extended Arabic-Indic (Store::mentionsPhone). */
const PHONE_DIGITS = '0-9\\u0660-\\u0669\\u06F0-\\u06F9';
const PHONE_RUN = new RegExp(
  '(?<![' + PHONE_DIGITS + '+])[+\\uFF0B]?[' + PHONE_DIGITS + '](?:[' + PHONE_DIGITS + PCRE.U_SPACE_CHARS + '\\u00A0\\-.\\/()]{0,30}[' + PHONE_DIGITS + '])?',
  'gu',
);
const PHONE_GROUP_SPLIT = new RegExp('[^' + PHONE_DIGITS + '+\\uFF0B]+', 'u');

export class Store {
  /**
   * @param {Database} db
   * @param {StoreOptions} [opts]
   */
  constructor(db, opts = {}) {
    /** @private */ this.database = db;
    /** @private */ this.clock = opts.now ?? (() => Date.now());
    /** @private */ this.random = opts.randomBytes ?? webRandomBytes;
    /** @private */ this.normalisePhone = opts.normalisePhone ?? null;
  }

  /** @returns {Database} */
  db() {
    return this.database;
  }

  // ---- Conversations and messages ---------------------------------------

  /**
   * @param {string} token
   * @returns {Promise<Row|null>}
   */
  async conversation(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) {
      return null;
    }
    return this.database.one('SELECT * FROM {conversations} WHERE token = ?', [token]);
  }

  /**
   * @param {string|null} ipHash
   * @param {string|null} page
   * @param {string|null} lang
   * @returns {Promise<Row & { id: number, token: string }>}
   */
  async createConversation(ipHash, page, lang) {
    const now = this.stamp();
    const row = {
      token: toHex(this.random(16)),
      ip_hash: ipHash,
      start_page: page,
      lang,
      message_count: 0,
      created_at: now,
      last_message_at: now,
    };
    const id = await this.database.insert('conversations', row);
    return { ...row, id };
  }

  /**
   * The last `limit` messages of a conversation, oldest first.
   * @param {number} conversationId
   * @param {number} limit
   * @returns {Promise<{ role: string, content: string }[]>}
   */
  async history(conversationId, limit) {
    if (limit <= 0) {
      return [];
    }
    const rows = await this.database.all(
      'SELECT role, content FROM {messages} WHERE conversation_id = ? ORDER BY id DESC LIMIT ' + sqlInt(limit),
      [conversationId],
    );
    return rows.reverse().map((r) => ({ role: String(r.role), content: String(r.content) }));
  }

  /**
   * @param {number} conversationId
   * @param {string} role
   * @param {string} content
   * @param {{ page?: string|null, ip_hash?: string|null, provider?: string|null, model?: string|null, links_json?: string|null, no_info?: number|boolean|null }} [meta]
   * @returns {Promise<number>} the message id
   */
  async addMessage(conversationId, role, content, meta = {}) {
    const now = this.stamp();
    const id = await this.database.insert('messages', {
      conversation_id: conversationId,
      role,
      content,
      page: meta.page ?? null,
      ip_hash: meta.ip_hash ?? null,
      provider: meta.provider ?? null,
      model: meta.model !== undefined && meta.model !== null ? mbSubstr(String(meta.model), 0, 120) : null,
      links_json: meta.links_json ?? null,
      no_info: phpInt(meta.no_info ?? 0),
      created_at: now,
    });
    await this.database.run(
      'UPDATE {conversations} SET last_message_at = ?, message_count = message_count + ? WHERE id = ?',
      [now, role === 'user' ? 1 : 0, conversationId],
    );
    return id;
  }

  /**
   * Remove a message that got no answer, and undo its count.
   * @param {number} conversationId
   * @param {number} messageId
   */
  async removeMessage(conversationId, messageId) {
    const role = await this.database.value('SELECT role FROM {messages} WHERE id = ? AND conversation_id = ?', [messageId, conversationId]);
    if (role === null || role === false) {
      return;
    }
    await this.database.run('DELETE FROM {messages} WHERE id = ?', [messageId]);
    if (role === 'user') {
      await this.database.run('UPDATE {conversations} SET message_count = message_count - 1 WHERE id = ? AND message_count > 0', [conversationId]);
    }
  }

  /**
   * Stores feedback only if the message is an assistant reply in this conversation.
   * @param {number} conversationId
   * @param {number} messageId
   * @param {number} value
   * @returns {Promise<boolean>}
   */
  async feedback(conversationId, messageId, value) {
    const owned = await this.database.value(
      "SELECT id FROM {messages} WHERE id = ? AND conversation_id = ? AND role = 'assistant'",
      [messageId, conversationId],
    );
    if (!truthy(owned)) {
      return false;
    }
    await this.database.replace('feedback', { message_id: messageId, value: value > 0 ? 1 : -1, created_at: this.stamp() });
    return true;
  }

  /**
   * Marks the conversation as consented (privacy.require_consent).
   * @param {number} conversationId
   */
  async setConsent(conversationId) {
    await this.database.run('UPDATE {conversations} SET consent_at = ? WHERE id = ?', [this.stamp(), conversationId]);
  }

  /**
   * The conversation's short reference ("YZ-4K7Q"), created on first use; a collision is retried.
   * @param {number} conversationId
   * @returns {Promise<string>}
   */
  async conversationRef(conversationId) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const current = await this.database.value('SELECT ref FROM {conversations} WHERE id = ?', [conversationId]);
      if (typeof current === 'string' && current !== '') {
        return current;
      }
      const bytes = this.random(4);
      let code = 'YZ-';
      for (let i = 0; i < 4; i++) {
        code += REF_ALPHABET[bytes[i] % 32];
      }
      if (truthy(await this.database.value('SELECT 1 FROM {conversations} WHERE ref = ?', [code]))) {
        continue;
      }
      try {
        await this.database.run('UPDATE {conversations} SET ref = ? WHERE id = ? AND ref IS NULL', [code, conversationId]);
      } catch {
        continue; // taken in the meantime (unique index)
      }
    }
    throw new Error('Yuzu: could not create a conversation reference');
  }

  /**
   * "yz-4k7q", "YZ4K7Q" or "4K7Q" as "YZ-4K7Q", or null when it can't be a ref.
   * @param {string} q
   * @returns {string|null}
   */
  static normaliseRef(q) {
    let s = asciiUpper(phpTrim(q).replace(/[ \t\n\x0B\f\r-]+/g, ''));
    // Only a 6-character "YZxxxx" carries the prefix: a bare code may itself start with YZ.
    if (s.length === 6 && s.startsWith('YZ')) {
      s = s.slice(2);
    }
    return /^[A-HJ-NP-Z2-9]{4}$/.test(s) ? 'YZ-' + s : null;
  }

  /**
   * @param {string} ref
   * @returns {Promise<Row|null>}
   */
  async conversationByRef(ref) {
    const r = Store.normaliseRef(ref);
    return r === null ? null : this.database.one(conversationSelect() + ' WHERE c.ref = ?', [r]);
  }

  /**
   * Counts one hit of `name` in a fixed window from the first hit; returns the count including
   * this hit. One atomic statement (spec 7.7); PHP's read-then-write can under-count.
   * @param {string} name
   * @param {number} windowSeconds
   * @returns {Promise<number>}
   */
  async hit(name, windowSeconds) {
    const key = mbSubstr(name, 0, 190);
    const now = this.unix();
    const expires = now + Math.max(1, Math.trunc(windowSeconds));
    const db = this.database;
    if (db.dialect === 'mysql') {
      return db.transaction(async (tx) => {
        await tx.run(
          "INSERT INTO {state} (name, value, expires_at) VALUES (?, '1', ?) ON DUPLICATE KEY UPDATE"
          + " value = CASE WHEN expires_at > ? THEN CAST(CAST(value AS SIGNED) + 1 AS CHAR) ELSE '1' END,"
          + ' expires_at = CASE WHEN expires_at > ? THEN expires_at ELSE VALUES(expires_at) END',
          [key, expires, now, now],
        );
        return phpInt(await tx.value('SELECT value FROM {state} WHERE name = ?', [key]));
      });
    }
    const int = db.dialect === 'postgres' ? 'BIGINT' : 'INTEGER';
    const row = await db.one(
      "INSERT INTO {state} (name, value, expires_at) VALUES (?, '1', ?) ON CONFLICT (name) DO UPDATE SET"
      + ` value = CASE WHEN {state}.expires_at > ? THEN CAST(CAST({state}.value AS ${int}) + 1 AS TEXT) ELSE '1' END,`
      + ' expires_at = CASE WHEN {state}.expires_at > ? THEN {state}.expires_at ELSE excluded.expires_at END'
      + ' RETURNING value',
      [key, expires, now, now],
    );
    return phpInt(row?.value ?? 1);
  }

  /**
   * Takes back one hit of `name` (a request that was counted but not served), keeping its window.
   * @param {string} name
   */
  async unhit(name) {
    const int = this.database.dialect === 'mysql' ? 'SIGNED' : this.database.dialect === 'postgres' ? 'BIGINT' : 'INTEGER';
    const text = this.database.dialect === 'mysql' ? 'CHAR' : 'TEXT';
    await this.database.run(
      `UPDATE {state} SET value = CAST(CAST(value AS ${int}) - 1 AS ${text}) WHERE name = ? AND expires_at > ? AND CAST(value AS ${int}) > 0`,
      [mbSubstr(name, 0, 190), this.unix()],
    );
  }

  /**
   * Current count of `name` in its window, without counting a hit.
   * @param {string} name
   * @returns {Promise<number>}
   */
  async hits(name) {
    return phpInt(await this.state(name));
  }

  // ---- AI usage ----------------------------------------------------------

  /**
   * @param {Result} r
   * @param {string} purpose
   * @param {boolean} fallback
   * @param {CallContext|null} [ctx]
   */
  async logUsage(r, purpose, fallback, ctx = null) {
    await this.database.insert('ai_usage', {
      provider: mbSubstr(r.provider, 0, 40),
      model: mbSubstr(r.model, 0, 120),
      purpose,
      status: r.status,
      http_status: r.httpStatus,
      input_tokens: r.inputTokens,
      output_tokens: r.outputTokens,
      total_tokens: r.totalTokens,
      latency_ms: r.latencyMs,
      fallback_used: fallback ? 1 : 0,
      error: r.error !== null ? mbSubstr(r.error, 0, 255) : null,
      created_at: this.stamp(),
      conversation_id: ctx?.conversationId ?? null,
      billing: r.billing === 'paid' ? 'paid' : 'free',
      cost_micros: Math.max(0, r.costMicros),
      tokens_estimated: r.tokensEstimated ? 1 : 0,
    });
  }

  /**
   * @param {string} provider
   * @param {string} model
   * @param {string} since
   * @returns {Promise<number>}
   */
  async successfulCallsSince(provider, model, since) {
    return phpInt(await this.database.value(
      "SELECT COUNT(*) FROM {ai_usage} WHERE provider = ? AND model = ? AND status = 'ok' AND created_at >= ?",
      [provider, model, since],
    ));
  }

  // ---- Short-lived state (cooldowns) -------------------------------------
  // Names are cut to 190 characters on every read and write (PHP cuts only on write, so it never
  // finds a longer name again; Yuzu's own names are far shorter).

  /**
   * @param {string} name
   * @param {string} value
   * @param {number} ttlSeconds
   */
  async setState(name, value, ttlSeconds) {
    await this.database.replace('state', { name: mbSubstr(name, 0, 190), value, expires_at: this.unix() + Math.max(1, Math.trunc(ttlSeconds)) });
  }

  /**
   * @param {string} name
   * @returns {Promise<string|null>}
   */
  async state(name) {
    const v = await this.database.value('SELECT value FROM {state} WHERE name = ? AND expires_at > ?', [mbSubstr(name, 0, 190), this.unix()]);
    return v === null ? null : String(v);
  }

  /**
   * @param {string} name
   * @returns {Promise<number|null>}
   */
  async stateExpiry(name) {
    const v = await this.database.value('SELECT expires_at FROM {state} WHERE name = ? AND expires_at > ?', [mbSubstr(name, 0, 190), this.unix()]);
    return v === null ? null : phpInt(v);
  }

  /** @param {string} name */
  async clearState(name) {
    await this.database.run('DELETE FROM {state} WHERE name = ?', [mbSubstr(name, 0, 190)]);
  }

  // ---- Settings -----------------------------------------------------------

  /**
   * Stored settings in PHP's order (shorter names first, so "limits" is applied before
   * "limits.per_ip_hour"); an empty Map before install.
   * @returns {Promise<Map<string, SettingsRow>>}
   */
  async settings() {
    /** @type {Map<string, SettingsRow>} */
    const out = new Map();
    /** @type {Row[]} */
    let rows;
    try {
      const collate = this.database.dialect === 'postgres' ? ' COLLATE "C"' : '';
      rows = await this.database.all('SELECT name, value, encrypted FROM {settings} ORDER BY LENGTH(name), name' + collate);
    } catch {
      return out; // not installed yet
    }
    for (const row of rows) {
      out.set(String(row.name), { value: String(row.value), encrypted: phpInt(row.encrypted) !== 0 });
    }
    return out;
  }

  /**
   * @param {string} name
   * @param {string} value
   * @param {boolean} [encrypted]
   */
  async saveSetting(name, value, encrypted = false) {
    await this.database.replace('settings', { name, value, encrypted: encrypted ? 1 : 0, updated_at: this.stamp() });
  }

  /**
   * One stored setting's raw value, or null.
   * @param {string} name
   * @returns {Promise<string|null>}
   */
  async setting(name) {
    const v = await this.database.value('SELECT value FROM {settings} WHERE name = ?', [name]);
    return v === null ? null : String(v);
  }

  /** @param {string} name */
  async deleteSetting(name) {
    await this.database.run('DELETE FROM {settings} WHERE name = ?', [name]);
  }

  // ---- Facts --------------------------------------------------------------

  /** @returns {Promise<Row[]>} */
  async activeFacts() {
    return this.database.all('SELECT id, topic, fact, lang, url, always_include FROM {facts} WHERE active = 1 ORDER BY sort, id');
  }

  /**
   * @param {string} topic
   * @param {string} fact
   * @param {string} [lang]
   * @param {string|null} [url]
   * @param {boolean} [always]
   * @param {number} [sort]
   * @returns {Promise<number>}
   */
  async addFact(topic, fact, lang = 'en', url = null, always = false, sort = 0) {
    return this.database.insert('facts', {
      topic: mbSubstr(topic, 0, 190),
      fact,
      lang,
      url,
      always_include: always ? 1 : 0,
      active: 1,
      sort,
      updated_at: this.stamp(),
    });
  }

  /**
   * Facts for the admin panel, newest first.
   * @param {number} offset
   * @param {number} limit
   * @param {string} [q]
   * @returns {Promise<{ items: Row[], total: number }>}
   */
  async facts(offset, limit, q = '') {
    let where = '';
    /** @type {string[]} */
    let params = [];
    if (q !== '') {
      where = " WHERE (topic LIKE ? ESCAPE '!' OR fact LIKE ? ESCAPE '!')";
      params = [like(q), like(q)];
    }
    const total = phpInt(await this.database.value('SELECT COUNT(*) FROM {facts}' + where, params));
    const items = await this.database.all(
      'SELECT id, topic, fact, lang, url, always_include, active, updated_at FROM {facts}' + where
      + ' ORDER BY id DESC LIMIT ' + limitOf(limit) + ' OFFSET ' + sqlInt(offset),
      params,
    );
    return { items, total };
  }

  /**
   * @param {number} id
   * @returns {Promise<Row|null>}
   */
  async fact(id) {
    return this.database.one('SELECT id, topic, fact, lang, url, always_include, active, updated_at FROM {facts} WHERE id = ?', [id]);
  }

  /**
   * @param {{ topic: string, fact: string, lang: string, url: string|null, always: boolean, active: boolean }} f
   * @returns {Promise<number>}
   */
  async createFact(f) {
    return this.database.insert('facts', {
      topic: mbSubstr(f.topic, 0, 190),
      fact: f.fact,
      lang: f.lang,
      url: f.url,
      always_include: f.always ? 1 : 0,
      active: f.active ? 1 : 0,
      sort: 0,
      updated_at: this.stamp(),
    });
  }

  /**
   * @param {number} id
   * @param {{ topic?: string, fact?: string, lang?: string, url?: string|null, always?: boolean, active?: boolean }} f
   */
  async updateFact(id, f) {
    /** @type {[string, string][]} */
    const map = [['topic', 'topic'], ['fact', 'fact'], ['lang', 'lang'], ['url', 'url'], ['always', 'always_include'], ['active', 'active']];
    /** @type {string[]} */
    const sets = [];
    /** @type {unknown[]} */
    const params = [];
    for (const [key, column] of map) {
      if (Object.hasOwn(f, key)) {
        const v = /** @type {Record<string, unknown>} */ (f)[key];
        sets.push(column + ' = ?');
        params.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
      }
    }
    sets.push('updated_at = ?');
    params.push(this.stamp());
    params.push(id);
    await this.database.run('UPDATE {facts} SET ' + sets.join(', ') + ' WHERE id = ?', params);
  }

  /**
   * @param {number} id
   * @returns {Promise<boolean>}
   */
  async deleteFact(id) {
    return (await this.database.run('DELETE FROM {facts} WHERE id = ?', [id])).changes > 0;
  }

  /**
   * @param {boolean} [activeOnly]
   * @returns {Promise<number>}
   */
  async countFacts(activeOnly = true) {
    return phpInt(await this.database.value('SELECT COUNT(*) FROM {facts}' + (activeOnly ? ' WHERE active = 1' : '')));
  }

  // ---- Admin: conversations ----------------------------------------------

  /**
   * Conversations, most recent first. filter: all, unanswered or down; q searches the messages.
   * @param {number} offset
   * @param {number} limit
   * @param {string} [q]
   * @param {string} [filter]
   * @returns {Promise<{ items: Row[], total: number }>}
   */
  async conversations(offset, limit, q = '', filter = 'all') {
    /** @type {string[]} */
    const where = [];
    /** @type {string[]} */
    const params = [];
    if (q !== '') {
      where.push("(c.ref = ? OR EXISTS (SELECT 1 FROM {messages} q WHERE q.conversation_id = c.id AND q.content LIKE ? ESCAPE '!'))");
      params.push(Store.normaliseRef(q) ?? '');
      params.push(like(q));
    }
    if (filter === 'unanswered') {
      where.push("EXISTS (SELECT 1 FROM {messages} n WHERE n.conversation_id = c.id AND n.role = 'assistant' AND n.no_info = 1)");
    } else if (filter === 'down') {
      where.push('EXISTS (SELECT 1 FROM {feedback} f JOIN {messages} d ON d.id = f.message_id WHERE d.conversation_id = c.id AND f.value < 0)');
    }
    const sqlWhere = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
    const total = phpInt(await this.database.value('SELECT COUNT(*) FROM {conversations} c' + sqlWhere, params));
    const items = await this.database.all(
      conversationSelect() + sqlWhere + ' ORDER BY c.last_message_at DESC, c.id DESC LIMIT ' + limitOf(limit) + ' OFFSET ' + sqlInt(offset),
      params,
    );
    return { items, total };
  }

  /**
   * @param {number} id
   * @returns {Promise<Row|null>}
   */
  async conversationById(id) {
    return this.database.one(conversationSelect() + ' WHERE c.id = ?', [id]);
  }

  /**
   * @param {number} id
   * @returns {Promise<Row[]>}
   */
  async conversationMessages(id) {
    return this.database.all(
      `SELECT m.id, m.role, m.content, m.created_at, m.page, m.provider, m.model, m.links_json, m.no_info, f.value AS feedback
             FROM {messages} m LEFT JOIN {feedback} f ON f.message_id = m.id
             WHERE m.conversation_id = ? ORDER BY m.id`,
      [id],
    );
  }

  /**
   * Ids of conversations whose messages contain the email address as a whole address: a LIKE
   * prefilter, then a boundary check ("mad@gmail.com" does not match "ahmad@gmail.com").
   * @param {string} email
   * @param {number} [limit]
   * @returns {Promise<number[]>}
   */
  async conversationIdsMentioningEmail(email, limit = 200) {
    const e = phpTrim(email);
    if (e === '') {
      return [];
    }
    return this.mentioning("content LIKE ? ESCAPE '!'", [like(e)], (text) => Store.mentionsEmail(text, e), limit);
  }

  /**
   * Ids of conversations whose messages contain the phone number however it was typed: a LIKE
   * prefilter on the last 7 digits (in ASCII, Arabic-Indic and Extended Arabic-Indic digits),
   * then each phone-like run is normalised to E.164 and compared.
   * @param {string} e164
   * @param {number} [limit]
   * @returns {Promise<number[]>}
   */
  async conversationIdsMentioningPhone(e164, limit = 200) {
    const normalise = this.normalisePhone;
    if (normalise === null) {
      throw new Error('Yuzu: Store needs the normalisePhone option (Leads Phone.normalise) for phone searches');
    }
    const digits = e164.replace(/\D/g, '');
    if (digits.length < 7) {
      return [];
    }
    const tail = digits.slice(-7).split('');
    /** @type {string[]} */
    const where = [];
    /** @type {string[]} */
    const params = [];
    for (const set of ['0123456789', '٠١٢٣٤٥٦٧٨٩', '۰۱۲۳۴۵۶۷۸۹']) {
      const chars = codePoints(set);
      where.push('content LIKE ?');
      params.push('%' + tail.map((d) => chars[Number(d)]).join('%') + '%');
    }
    return this.mentioning('(' + where.join(' OR ') + ')', params, (text) => Store.mentionsPhone(text, e164, normalise), limit);
  }

  /**
   * True when `text` has `email` as a whole address (case-insensitive, not part of a longer one).
   * @param {string} text
   * @param {string} email
   * @returns {boolean}
   */
  static mentionsEmail(text, email) {
    const e = phpTrim(email);
    if (e === '') {
      return false;
    }
    const local = "A-Za-z0-9.!#$%&'*+\\/=?^_`{|}~\\-";
    const quoted = e.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    return new RegExp('(?<![' + local + '])' + quoted + '(?![A-Za-z0-9_\\-]|\\.[A-Za-z0-9])', 'iu').test(text);
  }

  /**
   * True when a phone-like run in `text` normalises to `e164`.
   * @param {string} text
   * @param {string} e164
   * @param {(phone: string) => string|null} normalise Leads Phone.normalise
   * @returns {boolean}
   */
  static mentionsPhone(text, e164, normalise) {
    const runs = text.match(PHONE_RUN);
    if (runs === null) {
      return false;
    }
    for (const run of runs) {
      // A run can hold several numbers or other digits next to one: try each sequence of consecutive digit groups
      const groups = splitNoEmpty(PHONE_GROUP_SPLIT, run);
      const n = groups.length;
      for (let i = 0; i < n; i++) {
        let candidate = '';
        for (let j = i; j < n && j < i + 8; j++) {
          candidate += groups[j];
          if (normalise(candidate) === e164) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Distinct conversation ids, newest first, of messages that pass the SQL prefilter and `match`.
   * @private
   * @param {string} where
   * @param {string[]} params
   * @param {(text: string) => boolean} match
   * @param {number} limit
   * @returns {Promise<number[]>}
   */
  async mentioning(where, params, match, limit) {
    /** @type {Set<number>} */
    const found = new Set();
    const rows = await this.database.all(
      'SELECT conversation_id, content FROM {messages} WHERE ' + where + ' ORDER BY conversation_id DESC, id LIMIT 5000',
      params,
    );
    for (const row of rows) {
      const cid = phpInt(row.conversation_id);
      if (!found.has(cid) && match(String(row.content))) {
        found.add(cid);
        if (found.size >= Math.max(1, limit)) {
          break;
        }
      }
    }
    return [...found];
  }

  /**
   * Deletes a conversation with its messages and feedback (also explicitly, in case foreign keys
   * are off) and unlinks its leads. One transaction; one batch on D1.
   * @param {number} id
   * @returns {Promise<boolean>}
   */
  async deleteConversation(id) {
    const stmts = [
      { sql: 'DELETE FROM {feedback} WHERE message_id IN (SELECT id FROM {messages} WHERE conversation_id = ?)', params: [id] },
      { sql: 'DELETE FROM {messages} WHERE conversation_id = ?', params: [id] },
      { sql: 'UPDATE {leads} SET conversation_id = NULL WHERE conversation_id = ?', params: [id] },
      { sql: 'DELETE FROM {conversations} WHERE id = ?', params: [id] },
    ];
    if (!this.database.interactive) {
      stmts[3] = { sql: 'DELETE FROM {conversations} WHERE id = ? RETURNING id', params: [id] };
      const r = await this.database.batch(stmts);
      return (r[3]?.rows.length ?? 0) > 0;
    }
    return this.database.transaction(async (tx) => {
      for (const s of stmts.slice(0, 3)) {
        await tx.run(s.sql, s.params);
      }
      return (await tx.run(stmts[3].sql, stmts[3].params)).changes > 0;
    });
  }

  /**
   * Answers that had no information or got a thumbs down, newest first, with the question before them.
   * @param {string} since
   * @param {number} [limit]
   * @returns {Promise<Row[]>}
   */
  async unanswered(since, limit = 200) {
    return this.database.all(
      `SELECT m.id, m.conversation_id, m.content AS answer, m.created_at, m.no_info, f.value AS feedback,
                (SELECT u.content FROM {messages} u WHERE u.conversation_id = m.conversation_id AND u.role = 'user' AND u.id < m.id ORDER BY u.id DESC LIMIT 1) AS question,
                (SELECT u.page FROM {messages} u WHERE u.conversation_id = m.conversation_id AND u.role = 'user' AND u.id < m.id ORDER BY u.id DESC LIMIT 1) AS page
             FROM {messages} m LEFT JOIN {feedback} f ON f.message_id = m.id
             WHERE m.role = 'assistant' AND m.created_at >= ? AND (m.no_info = 1 OR f.value < 0)
             ORDER BY m.id DESC LIMIT ` + limitOf(limit),
      [since],
    );
  }

  /**
   * @param {string} since
   * @returns {Promise<{ conversations: number, messages: number, unanswered: number, thumbs_up: number, thumbs_down: number, chat_answers: number, chat_fallbacks: number, leads: number }>}
   */
  async activitySince(since) {
    const fb = (await this.database.one(
      `SELECT SUM(CASE WHEN f.value > 0 THEN 1 ELSE 0 END) AS up, SUM(CASE WHEN f.value < 0 THEN 1 ELSE 0 END) AS down
             FROM {feedback} f JOIN {messages} m ON m.id = f.message_id WHERE m.created_at >= ?`,
      [since],
    )) ?? {};
    const chat = (await this.database.one(
      "SELECT COUNT(*) AS n, SUM(fallback_used) AS fb FROM {ai_usage} WHERE purpose = 'chat' AND status = 'ok' AND created_at >= ?",
      [since],
    )) ?? {};
    return {
      conversations: phpInt(await this.database.value('SELECT COUNT(*) FROM {conversations} WHERE created_at >= ?', [since])),
      messages: phpInt(await this.database.value("SELECT COUNT(*) FROM {messages} WHERE role = 'user' AND created_at >= ?", [since])),
      unanswered: phpInt(await this.database.value("SELECT COUNT(*) FROM {messages} WHERE role = 'assistant' AND no_info = 1 AND created_at >= ?", [since])),
      thumbs_up: phpInt(fb.up ?? 0),
      thumbs_down: phpInt(fb.down ?? 0),
      chat_answers: phpInt(chat.n ?? 0),
      chat_fallbacks: phpInt(chat.fb ?? 0),
      leads: phpInt(await this.database.value('SELECT COUNT(*) FROM {leads} WHERE created_at >= ?', [since])),
    };
  }

  /**
   * True when a chat came from a page of the site since then (the widget is installed).
   * @param {string} since
   * @returns {Promise<boolean>}
   */
  async chatFromPageSince(since) {
    return truthy(await this.database.value("SELECT 1 FROM {messages} WHERE role = 'user' AND page IS NOT NULL AND page <> '' AND created_at >= ? LIMIT 1", [since]));
  }

  // ---- Admin: usage -------------------------------------------------------

  /**
   * @param {string} since
   * @returns {Promise<{ date: string, calls: number, ok: number, tokens: number, cost_micros: number }[]>}
   */
  async usageByDay(since) {
    const rows = await this.database.all(
      `SELECT SUBSTR(created_at, 1, 10) AS usage_day, COUNT(*) AS calls, SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
                SUM(COALESCE(total_tokens, 0)) AS tokens, SUM(cost_micros) AS cost
             FROM {ai_usage} WHERE created_at >= ? GROUP BY SUBSTR(created_at, 1, 10) ORDER BY usage_day`,
      [since],
    );
    return rows.map((r) => ({
      date: String(r.usage_day),
      calls: phpInt(r.calls),
      ok: phpInt(r.ok),
      tokens: phpInt(r.tokens),
      cost_micros: phpInt(r.cost),
    }));
  }

  /**
   * One row per provider and model; billing "paid" when any call in the period was paid.
   * @param {string} since
   * @returns {Promise<{ provider: string, model: string, calls: number, ok: number, tokens: number, avg_latency_ms: number, fallbacks: number, cost_micros: number, billing: string, estimated: number }[]>}
   */
  async usageByProvider(since) {
    const rows = await this.database.all(
      `SELECT provider, model, COUNT(*) AS calls, SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
                SUM(COALESCE(total_tokens, 0)) AS tokens, AVG(latency_ms) AS latency, SUM(fallback_used) AS fallbacks,
                SUM(cost_micros) AS cost, MAX(billing) AS billing, SUM(tokens_estimated) AS estimated
             FROM {ai_usage} WHERE created_at >= ? GROUP BY provider, model ORDER BY calls DESC, provider, model`,
      [since],
    );
    return rows.map((r) => ({
      provider: String(r.provider),
      model: String(r.model),
      calls: phpInt(r.calls),
      ok: phpInt(r.ok),
      tokens: phpInt(r.tokens),
      avg_latency_ms: phpInt(phpRound(phpFloat(r.latency))),
      fallbacks: phpInt(r.fallbacks),
      cost_micros: phpInt(r.cost),
      billing: r.billing === 'paid' ? 'paid' : 'free',
      estimated: phpInt(r.estimated),
    }));
  }

  // ---- Admin: AI cost (spec/v0.2.md 3.8) ------------------------------------

  /**
   * Cost per UTC day from the usage rows.
   * @param {string} since
   * @returns {Promise<{ date: string, cost_micros: number }[]>}
   */
  async costByDay(since) {
    const rows = await this.database.all(
      `SELECT SUBSTR(created_at, 1, 10) AS usage_day, SUM(cost_micros) AS cost
             FROM {ai_usage} WHERE created_at >= ? GROUP BY SUBSTR(created_at, 1, 10) ORDER BY usage_day`,
      [since],
    );
    return rows.map((r) => ({ date: String(r.usage_day), cost_micros: phpInt(r.cost) }));
  }

  /**
   * @param {string} since
   * @returns {Promise<{ provider: string, model: string, billing: string, cost_micros: number, estimated: number }[]>}
   */
  async costByProvider(since) {
    const rows = await this.database.all(
      `SELECT provider, model, billing, SUM(cost_micros) AS cost, SUM(tokens_estimated) AS estimated
             FROM {ai_usage} WHERE created_at >= ? GROUP BY provider, model, billing ORDER BY cost DESC, provider, model, billing`,
      [since],
    );
    return rows.map((r) => ({
      provider: String(r.provider),
      model: String(r.model),
      billing: String(r.billing),
      cost_micros: phpInt(r.cost),
      estimated: phpInt(r.estimated),
    }));
  }

  /**
   * Cost per conversation (chat, translate and summary calls); first_question and started_at
   * are null for conversations deleted since.
   * @param {string} since
   * @param {number} [limit]
   * @returns {Promise<{ conversations: number, cost_micros: number, top: { id: number, started_at: string|null, first_question: string|null, calls: number, cost_micros: number }[] }>}
   */
  async conversationCosts(since, limit = 10) {
    const conversations = phpInt(await this.database.value(
      "SELECT COUNT(DISTINCT conversation_id) FROM {ai_usage} WHERE purpose = 'chat' AND conversation_id IS NOT NULL AND created_at >= ?",
      [since],
    ));
    const cost = phpInt(await this.database.value(
      'SELECT COALESCE(SUM(cost_micros), 0) FROM {ai_usage} WHERE conversation_id IS NOT NULL AND created_at >= ?',
      [since],
    ));
    const n = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = await this.database.all(
      `SELECT u.conversation_id AS id, COUNT(*) AS calls, SUM(u.cost_micros) AS cost, c.created_at AS started_at,
                (SELECT m.content FROM {messages} m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS first_question
             FROM {ai_usage} u LEFT JOIN {conversations} c ON c.id = u.conversation_id
             WHERE u.conversation_id IS NOT NULL AND u.created_at >= ?
             GROUP BY u.conversation_id, c.id, c.created_at
             ORDER BY cost DESC, u.conversation_id DESC LIMIT ` + n,
      [since],
    );
    return {
      conversations,
      cost_micros: cost,
      top: rows.map((r) => ({
        id: phpInt(r.id),
        started_at: r.started_at !== null && r.started_at !== undefined ? String(r.started_at) : null,
        first_question: r.first_question !== null && r.first_question !== undefined ? String(r.first_question) : null,
        calls: phpInt(r.calls),
        cost_micros: phpInt(r.cost),
      })),
    };
  }

  /**
   * The {ai_costs} rows of one UTC month ("YYYY-MM"), most expensive first.
   * @param {string} month
   * @returns {Promise<{ month: string, provider: string, model: string, calls: number, input_tokens: number, output_tokens: number, cost_micros: number, estimated_calls: number }[]>}
   */
  async monthCosts(month) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return [];
    }
    const rows = await this.database.all('SELECT * FROM {ai_costs} WHERE month = ? ORDER BY cost_micros DESC, provider, model', [month]);
    return rows.map((r) => ({
      month: String(r.month),
      provider: String(r.provider),
      model: String(r.model),
      calls: phpInt(r.calls),
      input_tokens: phpInt(r.input_tokens),
      output_tokens: phpInt(r.output_tokens),
      cost_micros: phpInt(r.cost_micros),
      estimated_calls: phpInt(r.estimated_calls),
    }));
  }

  /**
   * @param {string} since
   * @returns {Promise<number>}
   */
  async conversationsSince(since) {
    return phpInt(await this.database.value('SELECT COUNT(*) FROM {conversations} WHERE created_at >= ?', [since]));
  }

  // ---- Admin: site index --------------------------------------------------

  /**
   * @param {number} offset
   * @param {number} limit
   * @param {string} [q]
   * @returns {Promise<{ items: Row[], total: number }>}
   */
  async documents(offset, limit, q = '') {
    let where = '';
    /** @type {string[]} */
    let params = [];
    if (q !== '') {
      where = " WHERE (d.url LIKE ? ESCAPE '!' OR d.title LIKE ? ESCAPE '!')";
      params = [like(q), like(q)];
    }
    const total = phpInt(await this.database.value('SELECT COUNT(*) FROM {documents} d' + where, params));
    const items = await this.database.all(
      `SELECT d.url, d.title, d.lang, d.source, d.status, d.fetched_at, (SELECT COUNT(*) FROM {chunks} c WHERE c.document_id = d.id) AS chunks
             FROM {documents} d` + where + ' ORDER BY d.url LIMIT ' + limitOf(limit) + ' OFFSET ' + sqlInt(offset),
      params,
    );
    return { items, total };
  }

  /**
   * @param {string} url
   * @returns {Promise<boolean>}
   */
  async documentExists(url) {
    return truthy(await this.database.value('SELECT 1 FROM {documents} WHERE url = ?', [url]));
  }

  /**
   * The latest change to the crawl queue, or null.
   * @returns {Promise<string|null>}
   */
  async lastCrawlActivity() {
    const v = await this.database.value('SELECT MAX(updated_at) FROM {crawl_queue}');
    return v !== null ? String(v) : null;
  }

  /**
   * @param {string} name
   * @returns {Promise<string|null>}
   */
  async meta(name) {
    const v = await this.database.value('SELECT value FROM {meta} WHERE name = ?', [name]);
    return v !== null ? String(v) : null;
  }

  /**
   * @param {string} name
   * @param {string} value
   */
  async setMeta(name, value) {
    await this.database.replace('meta', { name, value });
  }

  // ---- Retention ----------------------------------------------------------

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
  async cleanup(chatDays, usageDays, leadDays = 365, staleHoldSeconds = 160) {
    const db = this.database;
    const nowMs = this.clock();
    const unix = Math.floor(nowMs / 1000);
    await Budget.settleStale(db, unix - Math.max(1, Math.trunc(staleHoldSeconds)), dbNow(nowMs));
    const d = new Date(unix * 1000);
    const oldest = utcStamp(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - Budget.KEEP_MONTHS, 1) / 1000).slice(0, 7);
    await db.run('DELETE FROM {ai_costs} WHERE month < ?', [oldest]);
    await db.run('DELETE FROM {ai_budget} WHERE month < ? AND NOT EXISTS (SELECT 1 FROM {ai_holds} h WHERE h.month = {ai_budget}.month)', [oldest]);
    const leads = leadDays > 0
      ? (await db.run('DELETE FROM {leads} WHERE created_at < ?', [dbNow(nowMs, -leadDays * 86400)])).changes
      : 0;
    // D1's meta.changes also counts rows removed or updated by ON DELETE CASCADE / SET NULL
    // (messages, feedback, leads), so there the deleted conversations are counted with RETURNING.
    const chats = chatDays > 0
      ? db.dialect === 'd1'
        ? (await db.all('DELETE FROM {conversations} WHERE last_message_at < ? RETURNING id', [dbNow(nowMs, -chatDays * 86400)])).length
        : (await db.run('DELETE FROM {conversations} WHERE last_message_at < ?', [dbNow(nowMs, -chatDays * 86400)])).changes
      : 0;
    const usage = usageDays > 0
      ? (await db.run('DELETE FROM {ai_usage} WHERE created_at < ?', [dbNow(nowMs, -usageDays * 86400)])).changes
      : 0;
    const state = (await db.run('DELETE FROM {state} WHERE expires_at <= ?', [unix])).changes;
    return [chats, usage, state, leads];
  }

  // ---- Time ---------------------------------------------------------------------

  /** @private */
  unix() {
    return Math.floor(this.clock() / 1000);
  }

  /** @private */
  stamp() {
    return dbNow(this.clock());
  }
}

/**
 * A LIKE pattern for "contains q", escaped with "!" (works the same on every store).
 * @param {string} q
 * @returns {string}
 */
function like(q) {
  return '%' + q.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_') + '%';
}

/**
 * PHP's `max(1, $limit)` as LIMIT text.
 * @param {number} limit
 * @returns {string}
 */
function limitOf(limit) {
  const n = Math.trunc(Number(limit));
  return String(Number.isFinite(n) && n > 1 ? n : 1);
}

/**
 * PHP truthiness of a fetched value (null, 0, "0" and "" are false).
 * @param {unknown} v
 * @returns {boolean}
 */
function truthy(v) {
  return !(v === null || v === undefined || v === false || v === 0 || v === '' || v === '0');
}

function conversationSelect() {
  return `SELECT c.id, c.created_at, c.last_message_at, c.lang, c.start_page, c.message_count, c.ref, c.consent_at,
            (SELECT m.content FROM {messages} m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS first_question,
            (SELECT COUNT(*) FROM {messages} m WHERE m.conversation_id = c.id AND m.role = 'assistant' AND m.no_info = 1) AS unanswered,
            (SELECT COUNT(*) FROM {feedback} f JOIN {messages} m ON m.id = f.message_id WHERE m.conversation_id = c.id AND f.value < 0) AS down
            FROM {conversations} c`;
}

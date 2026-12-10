// @ts-check
/**
 * Port of Yuzu\Leads\LeadStore: leads in the database. Personal fields (name, phone, email,
 * message, pack fields) are encrypted with AES-256-GCM, bound to their field (AAD
 * "lead:<field>"); phone and email also get a blind index (keyed hash of the normalised value)
 * so they can be found exactly. Rows are byte-compatible with the PHP core's: either core reads
 * the other's leads on a shared database.
 */

import { dbNow } from '../store/database.js';
import { Store } from '../store/store.js';
import { phpBool, phpInt, phpString, phpTrim } from '../support/php.js';
import { phpJsonDecode, phpJsonEncode, JSON_UNESCAPED_SLASHES, JSON_UNESCAPED_UNICODE } from '../support/json.js';
import { Phone } from './phone.js';

/** @typedef {import('../store/database.js').Database} Database */
/**
 * @typedef {object} LeadCrypto
 * @property {(plain: string, context?: string) => Promise<string>} encrypt
 * @property {(stored: string, context?: string) => Promise<string|null>} decrypt
 * @property {(field: string, normalised: string) => Promise<string>} blindIndex
 */

/**
 * LeadStore.create() input (phone in E.164).
 * @typedef {object} NewLead
 * @property {number|null} conversation_id
 * @property {string} name
 * @property {string} phone
 * @property {string|null} [email]
 * @property {string|null} [message]
 * @property {Record<string, string>|string[]} [fields]
 * @property {string|null} [page]
 * @property {string} lang
 * @property {string|null} [ip_hash]
 * @property {string|null} [consent_at]
 */

/**
 * A decrypted lead, with PHP's keys, order and types.
 * @typedef {object} Lead
 * @property {number} id
 * @property {string} created_at
 * @property {string} updated_at
 * @property {string|null} name
 * @property {string|null} phone
 * @property {string|null} email
 * @property {string|null} message
 * @property {Record<string, unknown>|unknown[]} fields   decoded JSON ([] when none)
 * @property {string} status
 * @property {string|null} note
 * @property {string|null} page
 * @property {string|null} lang
 * @property {number|null} conversation_id
 * @property {string|null} ref
 * @property {boolean} notified
 * @property {string|null} consent_at
 * @property {string|null} consent_version
 */

const SELECT = 'SELECT l.*, c.ref AS ref FROM {leads} l LEFT JOIN {conversations} c ON c.id = l.conversation_id';

/**
 * A LIMIT/OFFSET value as PHP interpolates it: (int), then at least `min`.
 * @param {unknown} n
 * @param {number} min
 * @returns {string}
 */
function sqlCount(n, min) {
  return String(Math.min(Number.MAX_SAFE_INTEGER, Math.max(min, phpInt(n))));
}

/**
 * @param {unknown} v
 * @returns {boolean}
 */
function filled(v) {
  return v !== null && v !== undefined && v !== '';
}

/**
 * PHP `$lead['fields'] !== []`.
 * @param {unknown} f
 * @returns {boolean}
 */
function hasFields(f) {
  if (f === null || f === undefined) {
    return false;
  }
  if (Array.isArray(f)) {
    return f.length > 0;
  }
  return typeof f !== 'object' || Object.keys(f).length > 0;
}

export class LeadStore {
  static STATUSES = Object.freeze(['new', 'contacted', 'closed']);
  /** Name search decrypts in the core, so it looks at the newest this many leads. */
  static NAME_SEARCH_LIMIT = 5000;

  /**
   * @param {Database} db
   * @param {LeadCrypto} crypto
   * @param {{ now?: () => number }} [options] `now`: clock in epoch ms (runtime.now)
   */
  constructor(db, crypto, options = {}) {
    /** @private */ this.db = db;
    /** @private */ this.crypto = crypto;
    /** @private */ this.clock = options.now ?? (() => Date.now());
  }

  /**
   * @param {string} e164
   * @returns {Promise<string>}
   */
  phoneHash(e164) {
    return this.crypto.blindIndex('phone', e164);
  }

  /**
   * @param {string} email
   * @returns {Promise<string>}
   */
  emailHash(email) {
    return this.crypto.blindIndex('email', phpTrim(email).toLowerCase());
  }

  /**
   * @param {NewLead} lead phone in E.164
   * @returns {Promise<number>} the new id
   */
  async create(lead) {
    const now = dbNow(this.clock());
    const email = lead.email ?? null;
    const message = lead.message ?? null;
    const consentAt = lead.consent_at ?? null;
    const fields = lead.fields ?? [];
    let fieldsJson = null;
    if (hasFields(fields)) {
      const json = phpJsonEncode(fields, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
      fieldsJson = await this.enc('fields', json === false ? '' : json);
    }
    return this.db.insert('leads', {
      conversation_id: lead.conversation_id ?? null,
      name_enc: await this.enc('name', lead.name),
      phone_enc: await this.enc('phone', lead.phone),
      email_enc: filled(email) ? await this.enc('email', /** @type {string} */ (email)) : null,
      message_enc: filled(message) ? await this.enc('message', /** @type {string} */ (message)) : null,
      fields_json_enc: fieldsJson,
      phone_hash: await this.phoneHash(lead.phone),
      email_hash: filled(email) ? await this.emailHash(/** @type {string} */ (email)) : null,
      status: 'new',
      note: null,
      page: lead.page ?? null,
      lang: lead.lang,
      consent_at: consentAt,
      consent_version: consentAt !== null ? 'v1' : null,
      notified: 0,
      ip_hash: lead.ip_hash ?? null,
      created_at: now,
      updated_at: now,
    });
  }

  /**
   * @param {number} id
   * @returns {Promise<Lead|null>} decrypted
   */
  async get(id) {
    const row = await this.db.one(SELECT + ' WHERE l.id = ?', [phpInt(id)]);
    return row !== null ? this.decrypt(row) : null;
  }

  /**
   * Leads for the admin list, newest first. `q`: a ref, an exact phone or email (blind index),
   * or part of a name (decrypted and filtered here, over the newest NAME_SEARCH_LIMIT leads).
   * @param {number} offset
   * @param {number} limit
   * @param {string} [q]
   * @param {string} [status]
   * @returns {Promise<{ items: Lead[], total: number }>}
   */
  async list(offset, limit, q = '', status = 'all') {
    /** @type {string[]} */
    const where = [];
    /** @type {string[]} */
    const params = [];
    if (status !== 'all' && LeadStore.STATUSES.includes(status)) {
      where.push('l.status = ?');
      params.push(status);
    }
    const query = phpTrim(q);
    let nameSearch = false;
    if (query !== '') {
      const ref = Store.normaliseRef(query);
      const phone = Phone.normalise(query);
      if (ref !== null && /^yz/i.test(query)) {
        where.push('c.ref = ?');
        params.push(ref);
      } else if (query.includes('@')) {
        where.push('l.email_hash = ?');
        params.push(await this.emailHash(query));
      } else if (phone !== null) {
        where.push('l.phone_hash = ?');
        params.push(await this.phoneHash(phone));
      } else {
        nameSearch = true;
      }
    }
    const sqlWhere = where.length > 0 ? ' WHERE ' + where.join(' AND ') : '';
    const lim = sqlCount(limit, 1);
    const off = sqlCount(offset, 0);

    if (!nameSearch) {
      const total = phpInt(await this.db.value('SELECT COUNT(*) FROM {leads} l LEFT JOIN {conversations} c ON c.id = l.conversation_id' + sqlWhere, params));
      const rows = await this.db.all(SELECT + sqlWhere + ' ORDER BY l.id DESC LIMIT ' + lim + ' OFFSET ' + off, params);
      return { items: await this.decryptAll(rows), total };
    }

    const needle = query.toLowerCase();
    /** @type {Lead[]} */
    const found = [];
    for (const row of await this.db.all(SELECT + sqlWhere + ' ORDER BY l.id DESC LIMIT ' + LeadStore.NAME_SEARCH_LIMIT, params)) {
      const lead = await this.decrypt(row);
      if (lead.name !== null && lead.name.toLowerCase().includes(needle)) {
        found.push(lead);
      }
    }
    return { items: found.slice(Number(off), Number(off) + Number(lim)), total: found.length };
  }

  /**
   * Newest first, for the CSV export.
   * @param {string} [status]
   * @param {number} [max]
   * @returns {Promise<Lead[]>}
   */
  async export(status = 'all', max = 10000) {
    const filtered = status !== 'all' && LeadStore.STATUSES.includes(status);
    const rows = await this.db.all(SELECT + (filtered ? ' WHERE l.status = ?' : '') + ' ORDER BY l.id DESC LIMIT ' + sqlCount(max, 1), filtered ? [status] : []);
    return this.decryptAll(rows);
  }

  /**
   * @param {string} e164
   * @returns {Promise<Lead[]>}
   */
  async findByPhone(e164) {
    return this.decryptAll(await this.db.all(SELECT + ' WHERE l.phone_hash = ? ORDER BY l.id DESC', [await this.phoneHash(e164)]));
  }

  /**
   * @param {string} email
   * @returns {Promise<Lead[]>}
   */
  async findByEmail(email) {
    return this.decryptAll(await this.db.all(SELECT + ' WHERE l.email_hash = ? ORDER BY l.id DESC', [await this.emailHash(email)]));
  }

  /**
   * @param {number} conversationId
   * @returns {Promise<Lead[]>}
   */
  async findByConversation(conversationId) {
    return this.decryptAll(await this.db.all(SELECT + ' WHERE l.conversation_id = ? ORDER BY l.id DESC', [phpInt(conversationId)]));
  }

  /**
   * @param {number} conversationId
   * @returns {Promise<number[]>}
   */
  async idsForConversation(conversationId) {
    const rows = await this.db.all('SELECT id FROM {leads} WHERE conversation_id = ? ORDER BY id', [phpInt(conversationId)]);
    return rows.map((r) => phpInt(r.id));
  }

  /**
   * @param {number} conversationId
   * @returns {Promise<number>}
   */
  async countForConversation(conversationId) {
    return phpInt(await this.db.value('SELECT COUNT(*) FROM {leads} WHERE conversation_id = ?', [phpInt(conversationId)]));
  }

  /**
   * @param {number} id
   * @param {{ status?: string, note?: string|null }} changes
   * @returns {Promise<void>}
   */
  async update(id, changes) {
    /** @type {string[]} */
    const sets = [];
    /** @type {(string|number|null)[]} */
    const params = [];
    const status = changes.status;
    if (status !== undefined && status !== null && LeadStore.STATUSES.includes(status)) {
      sets.push('status = ?');
      params.push(status);
    }
    if (Object.hasOwn(changes, 'note')) {
      sets.push('note = ?');
      params.push(changes.note === null || changes.note === undefined ? null : phpString(changes.note));
    }
    if (sets.length === 0) {
      return;
    }
    sets.push('updated_at = ?');
    params.push(dbNow(this.clock()));
    params.push(phpInt(id));
    await this.db.run('UPDATE {leads} SET ' + sets.join(', ') + ' WHERE id = ?', params);
  }

  /**
   * @param {number} id
   * @returns {Promise<void>}
   */
  async setNotified(id) {
    await this.db.run('UPDATE {leads} SET notified = 1 WHERE id = ?', [phpInt(id)]);
  }

  /**
   * @param {number} id
   * @returns {Promise<boolean>}
   */
  async delete(id) {
    return (await this.db.run('DELETE FROM {leads} WHERE id = ?', [phpInt(id)])).changes > 0;
  }

  /**
   * @param {number} conversationId
   * @returns {Promise<number>}
   */
  async deleteForConversation(conversationId) {
    return (await this.db.run('DELETE FROM {leads} WHERE conversation_id = ?', [phpInt(conversationId)])).changes;
  }

  /**
   * @private
   * @param {string} field
   * @param {string} plain
   * @returns {Promise<string>}
   */
  enc(field, plain) {
    return this.crypto.encrypt(plain, 'lead:' + field);
  }

  /**
   * @private
   * @param {string} field
   * @param {unknown} stored
   * @returns {Promise<string|null>}
   */
  async dec(field, stored) {
    return typeof stored === 'string' && stored !== '' ? this.crypto.decrypt(stored, 'lead:' + field) : null;
  }

  /**
   * @private
   * @param {Record<string, unknown>[]} rows
   * @returns {Promise<Lead[]>}
   */
  async decryptAll(rows) {
    /** @type {Lead[]} */
    const out = [];
    for (const row of rows) {
      out.push(await this.decrypt(row));
    }
    return out;
  }

  /**
   * @private
   * @param {Record<string, unknown>} row
   * @returns {Promise<Lead>}
   */
  async decrypt(row) {
    const json = await this.dec('fields', row.fields_json_enc ?? null);
    const fields = json !== null ? phpJsonDecode(json) : [];
    /** @param {unknown} v */
    const strOrNull = (v) => (v !== null && v !== undefined ? phpString(v) : null);
    return {
      id: phpInt(row.id),
      created_at: phpString(row.created_at ?? null),
      updated_at: phpString(row.updated_at ?? null),
      name: await this.dec('name', row.name_enc),
      phone: await this.dec('phone', row.phone_enc),
      email: await this.dec('email', row.email_enc ?? null),
      message: await this.dec('message', row.message_enc ?? null),
      fields: fields !== null && typeof fields === 'object' ? /** @type {Record<string, unknown>|unknown[]} */ (fields) : [],
      status: phpString(row.status ?? null),
      note: strOrNull(row.note),
      page: strOrNull(row.page),
      lang: strOrNull(row.lang),
      conversation_id: row.conversation_id !== null && row.conversation_id !== undefined ? phpInt(row.conversation_id) : null,
      ref: strOrNull(row.ref),
      notified: phpBool(row.notified),
      consent_at: strOrNull(row.consent_at),
      consent_version: strOrNull(row.consent_version),
    };
  }
}

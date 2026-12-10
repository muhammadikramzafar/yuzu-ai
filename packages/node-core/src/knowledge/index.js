// @ts-check
/**
 * Port of Knowledge\Index (packages/php-core/src/Knowledge/Index.php): the site's searchable
 * knowledge. Documents (pages) split into chunks, with a word index scored by BM25. Works the same
 * on SQLite, MySQL, Postgres and D1, and handles Arabic the same way as English, because terms
 * come from Tokens (normalised and stemmed). Pinned by spec/fixtures/search.json.
 *
 * Determinism (spec/v0.3.md 9.2, 22 item 1, the same in the PHP core): the rows of the BM25 query
 * are read in chunk id order, and candidates are sorted by score descending, then chunk id
 * ascending, so exact ties no longer depend on the order a database returns rows in.
 *
 * D1 (no interactive transactions; spec 7.7): put() reads MAX(id) of {documents} and {chunks} and
 * writes the page in one batch with explicit ids, retried up to 3 times when another isolate took
 * the ids (or the URL) first. Statements stay under D1's 100 bound parameters: {terms} rows go in
 * by 33 (99 parameters), and long IN lists are split.
 */

import { Item } from './item.js';
import { Tokens } from './tokens.js';
import { dbNow } from '../store/database.js';
import { mbSubstr, phpTrim, phpInt, phpFloat, phpRound, phpString, phpStrcmp, asciiLower } from '../support/php.js';
import { phpJsonEncode, JSON_UNESCAPED_UNICODE } from '../support/json.js';
import { utf8, toHex } from '../support/bytes.js';

/** @typedef {import('../store/database.js').Database} Database */
/** @typedef {import('./synonyms.js').Synonyms} Synonyms */
/** @typedef {{ heading?: string, text?: string }} ChunkInput */
/** @typedef {{ documents: number, chunks: number, languages: Record<string, number>, last_fetched: string|null }} IndexStats */

const MAX_CHUNK_CHARS = 4000;
/** Rows per multi-row {terms} insert: PHP's 200, or 33 (99 parameters) on D1. */
const TERMS_BATCH = 200;
const TERMS_BATCH_D1 = 33;
/** D1: at most 100 bound parameters per statement. */
const D1_MAX_PARAMS = 100;
const D1_RETRIES = 3;

/** Port of Knowledge\Index. */
export class Index {
  /**
   * @param {Database} db
   * @param {Synonyms|null} [synonyms] search synonyms (from the business pack), applied to questions only
   * @param {{ now?: () => number }} [opts] clock in epoch ms (runtime.now) for fetched_at / created_at
   */
  constructor(db, synonyms = null, opts = {}) {
    /** @type {Database} */
    this.db = db;
    /** @type {Synonyms|null} */
    this.synonyms = synonyms;
    /** @type {() => number} */
    this.now = opts.now ?? Date.now;
  }

  /**
   * Search synonyms (from the business pack), applied to questions only.
   * @param {Synonyms|null} synonyms
   */
  setSynonyms(synonyms) {
    this.synonyms = synonyms;
  }

  /**
   * Adds or replaces a document. Unchanged content (same hash) is left alone.
   * @param {string} url
   * @param {string} title
   * @param {string|null} lang
   * @param {ChunkInput[]} chunks
   * @param {string} [source]
   * @param {string|null} [description]
   * @returns {Promise<number>} document id
   */
  async put(url, title, lang, chunks, source = 'crawl', description = null) {
    title = mbSubstr(phpTrim(title), 0, 255);
    /** @type {{ heading: string, text: string }[]} */
    const clean = [];
    for (const c of chunks) {
      const text = phpTrim(phpString(c?.text ?? ''));
      if (text !== '') {
        clean.push({ heading: mbSubstr(phpTrim(phpString(c?.heading ?? '')), 0, 255), text: mbSubstr(text, 0, MAX_CHUNK_CHARS) });
      }
    }
    const encoded = phpJsonEncode([title, lang, description, clean], JSON_UNESCAPED_UNICODE);
    const hash = await sha256Hex(encoded === false ? '' : encoded);
    const desc = description !== null ? mbSubstr(description, 0, 500) : null;

    for (let attempt = 1; ; attempt++) {
      const now = dbNow(this.now());
      const existing = await this.db.one('SELECT id, content_hash FROM {documents} WHERE url = ?', [url]);
      if (existing !== null && existing.content_hash === hash) {
        await this.db.run("UPDATE {documents} SET fetched_at = ?, status = 'ok', error = NULL WHERE id = ?", [now, phpInt(existing.id)]);
        return phpInt(existing.id);
      }
      const existingId = existing !== null ? phpInt(existing.id) : null;
      if (this.db.interactive) {
        return this.db.transaction(async (tx) => {
          /** @type {number} */
          let id;
          if (existingId !== null) {
            id = existingId;
            await tx.run('DELETE FROM {chunks} WHERE document_id = ?', [id]); // terms go with them (cascade)
            await tx.run(
              "UPDATE {documents} SET title = ?, description = ?, lang = ?, source = ?, content_hash = ?, status = 'ok', error = NULL, fetched_at = ? WHERE id = ?",
              [title, desc, lang, source, hash, now, id],
            );
          } else {
            id = await tx.insert('documents', {
              url: mbSubstr(url, 0, 500),
              title,
              description: desc,
              lang,
              source,
              content_hash: hash,
              status: 'ok',
              fetched_at: now,
              created_at: now,
            });
          }
          for (let seq = 0; seq < clean.length; seq++) {
            const c = clean[seq];
            // The title and heading count towards every chunk of the page
            const terms = Tokens.terms(title + ' ' + c.heading + ' ' + c.text);
            const chunkId = await tx.insert('chunks', {
              document_id: id,
              seq,
              heading: c.heading,
              text: c.text,
              length: sumOf(terms),
            });
            for (const stmt of termInserts(chunkId, terms, TERMS_BATCH)) {
              await tx.run(stmt.sql, stmt.params);
            }
          }
          return id;
        });
      }
      try {
        return await this.putBatch(url, title, lang, clean, source, desc, hash, now, existingId);
      } catch (e) {
        if (attempt >= D1_RETRIES || !isConstraintError(e)) {
          throw e;
        }
      }
    }
  }

  /**
   * put() on D1: one atomic batch with explicit ids (spec/v0.3.md 7.7).
   * @param {string} url
   * @param {string} title
   * @param {string|null} lang
   * @param {{ heading: string, text: string }[]} clean
   * @param {string} source
   * @param {string|null} desc
   * @param {string} hash
   * @param {string} now
   * @param {number|null} existingId
   * @returns {Promise<number>}
   */
  async putBatch(url, title, lang, clean, source, desc, hash, now, existingId) {
    /** @type {{ sql: string, params: unknown[] }[]} */
    const stmts = [];
    let id = existingId;
    if (id !== null) {
      stmts.push({ sql: 'DELETE FROM {chunks} WHERE document_id = ?', params: [id] });
      stmts.push({
        sql: "UPDATE {documents} SET title = ?, description = ?, lang = ?, source = ?, content_hash = ?, status = 'ok', error = NULL, fetched_at = ? WHERE id = ?",
        params: [title, desc, lang, source, hash, now, id],
      });
    } else {
      id = phpInt(await this.db.value('SELECT MAX(id) FROM {documents}')) + 1;
      stmts.push({
        sql: 'INSERT INTO {documents} (id, url, title, description, lang, source, content_hash, status, fetched_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        params: [id, mbSubstr(url, 0, 500), title, desc, lang, source, hash, 'ok', now, now],
      });
    }
    let chunkId = phpInt(await this.db.value('SELECT MAX(id) FROM {chunks}'));
    for (let seq = 0; seq < clean.length; seq++) {
      const c = clean[seq];
      const terms = Tokens.terms(title + ' ' + c.heading + ' ' + c.text);
      chunkId++;
      stmts.push({
        sql: 'INSERT INTO {chunks} (id, document_id, seq, heading, text, length) VALUES (?, ?, ?, ?, ?, ?)',
        params: [chunkId, id, seq, c.heading, c.text, sumOf(terms)],
      });
      stmts.push(...termInserts(chunkId, terms, TERMS_BATCH_D1));
    }
    await this.db.batch(stmts);
    return id;
  }

  /**
   * @param {string} url
   * @returns {Promise<void>}
   */
  async remove(url) {
    await this.db.run('DELETE FROM {documents} WHERE url = ?', [url]);
  }

  /**
   * Deletes documents of a source that were not seen in the latest crawl.
   * @param {string[]} keepUrls
   * @param {string} [source]
   * @returns {Promise<number>}
   */
  async removeExcept(keepUrls, source = 'crawl') {
    const keep = new Set(keepUrls);
    let removed = 0;
    for (const row of await this.db.all('SELECT id, url FROM {documents} WHERE source = ?', [source])) {
      if (!keep.has(phpString(row.url))) {
        await this.db.run('DELETE FROM {documents} WHERE id = ?', [phpInt(row.id)]);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Best chunks for a question, at most `perDocument` per page.
   *
   * Each question term is a group; with synonyms, a group has alternatives ("jvc" or "jumeirah
   * village circle"), and a chunk covers the group when it has every term of one alternative. The
   * group's BM25 share is its best alternative's.
   * score = 0.7 x share of question groups matched + 0.3 x relative BM25
   * @param {string} query
   * @param {number} [limit]
   * @param {number} [perDocument]
   * @returns {Promise<Item[]>}
   */
  async search(query, limit = 8, perDocument = 2) {
    const groups = this.groups(Tokens.of(query));
    if (groups.length === 0) {
      return [];
    }
    /** @type {Set<string>} */
    const qSet = new Set();
    for (const alternatives of groups) {
      for (const alt of alternatives) {
        for (const t of alt) {
          qSet.add(t);
        }
      }
    }
    const qTerms = [...qSet];
    const total = phpInt(await this.db.value('SELECT COUNT(*) FROM {chunks}'));
    if (total === 0) {
      return [];
    }
    const avgLen = Math.max(1.0, phpFloat(await this.db.value('SELECT AVG(length) FROM {chunks}')));

    /** @type {Map<string, number>} */
    const df = new Map();
    for (const part of this.inLists(qTerms)) {
      const rows = await this.db.all(`SELECT term, COUNT(*) AS n FROM {terms} WHERE term IN (${marks(part.length)}) GROUP BY term`, part);
      for (const row of rows) {
        df.set(phpString(row.term), phpInt(row.n));
      }
    }
    if (df.size === 0) {
      return [];
    }

    // Terms in more than half of all chunks say little; skip them when others matched
    const half = Math.max(1, Math.trunc(total / 2));
    const useful = [...df].filter(([, n]) => n <= half).map(([t]) => t);
    const searchTerms = useful.length > 0 ? useful : [...df.keys()];

    /** @type {Record<string, unknown>[]} */
    const rows = [];
    for (const part of this.inLists(searchTerms)) {
      rows.push(...await this.db.all(
        `SELECT t.chunk_id, t.term, t.tf, c.length FROM {terms} t JOIN {chunks} c ON c.id = t.chunk_id WHERE t.term IN (${marks(part.length)}) ORDER BY t.chunk_id, t.term`,
        part,
      ));
    }
    // One order on every store (and across split IN lists): chunk id, then term bytes
    const sorted = rows
      .map((row) => ({ id: phpInt(row.chunk_id), term: phpString(row.term), tf: phpInt(row.tf), len: phpInt(row.length) }))
      .sort((a, b) => (a.id !== b.id ? a.id - b.id : phpStrcmp(a.term, b.term)));

    const k1 = 1.2;
    const b = 0.75;
    /** @type {Map<number, Map<string, number>>} chunk => term => BM25 part */
    const parts = new Map();
    for (const row of sorted) {
      const n = /** @type {number} */ (df.get(row.term));
      const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5));
      const tf = row.tf;
      let terms = parts.get(row.id);
      if (terms === undefined) {
        terms = new Map();
        parts.set(row.id, terms);
      }
      terms.set(row.term, idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * row.len / avgLen)));
    }
    if (parts.size === 0) {
      return [];
    }
    /** @type {Map<number, number>} */
    const scores = new Map();
    /** @type {Map<number, number>} chunk => number of groups covered */
    const matched = new Map();
    for (const [id, terms] of parts) {
      let score = 0.0;
      let covered = 0;
      for (const alternatives of groups) {
        let best = 0.0;
        let whole = false;
        for (const alt of alternatives) {
          let sum = 0.0;
          let all = true;
          for (const t of alt) {
            const v = terms.get(t);
            if (v !== undefined) {
              sum += v;
            } else {
              all = false;
            }
          }
          best = Math.max(best, sum);
          whole = whole || all;
        }
        score += best;
        covered += whole ? 1 : 0;
      }
      scores.set(id, score);
      matched.set(id, covered);
    }
    // Score descending, then chunk id ascending (22 item 1)
    const ranked = [...scores.keys()].sort((x, y) => {
      const sx = /** @type {number} */ (scores.get(x));
      const sy = /** @type {number} */ (scores.get(y));
      return sx !== sy ? (sy > sx ? 1 : -1) : x - y;
    });
    const best = Math.max(...scores.values());

    const candidates = ranked.slice(0, limit * 4);
    /** @type {Map<number, Record<string, unknown>>} */
    const chunks = new Map();
    for (const part of this.inLists(candidates)) {
      const found = await this.db.all(
        `SELECT c.id, c.document_id, c.heading, c.text, d.url, d.title FROM {chunks} c JOIN {documents} d ON d.id = c.document_id WHERE c.id IN (${marks(part.length)}) AND d.status = 'ok'`,
        part,
      );
      for (const row of found) {
        chunks.set(phpInt(row.id), row);
      }
    }

    /** @type {Item[]} */
    const items = [];
    /** @type {Map<number, number>} */
    const perDoc = new Map();
    for (const id of candidates) {
      const c = chunks.get(id);
      if (c === undefined) {
        continue;
      }
      const doc = phpInt(c.document_id);
      if ((perDoc.get(doc) ?? 0) >= perDocument) {
        continue;
      }
      perDoc.set(doc, (perDoc.get(doc) ?? 0) + 1);
      const coverage = /** @type {number} */ (matched.get(id)) / groups.length;
      const heading = phpString(c.heading);
      let title = phpString(c.title);
      if (heading !== '' && heading !== title) {
        title = title !== '' ? title + ' — ' + heading : heading;
      }
      items.push(new Item(
        title !== '' ? title : phpString(c.url),
        phpString(c.text),
        phpString(c.url),
        phpRound(0.7 * coverage + 0.3 * (/** @type {number} */ (scores.get(id)) / best), 4),
        false,
        true,
        heading,
      ));
      if (items.length >= limit) {
        break;
      }
    }
    // usort by score descending (stable)
    items.sort((x, y) => (x.score === y.score ? 0 : y.score > x.score ? 1 : -1));
    return items;
  }

  /** @returns {Promise<IndexStats>} */
  async stats() {
    /** @type {Record<string, number>} */
    const langs = Object.create(null);
    for (const row of await this.db.all("SELECT COALESCE(lang, '') AS lang, COUNT(*) AS n FROM {documents} WHERE status = 'ok' GROUP BY lang")) {
      langs[phpString(row.lang)] = phpInt(row.n);
    }
    const last = await this.db.value('SELECT MAX(fetched_at) FROM {documents}');
    return {
      documents: phpInt(await this.db.value("SELECT COUNT(*) FROM {documents} WHERE status = 'ok'")),
      chunks: phpInt(await this.db.value('SELECT COUNT(*) FROM {chunks}')),
      languages: { ...langs },
      last_fetched: last !== null && last !== undefined ? phpString(last) : null,
    };
  }

  /**
   * Main language of the indexed pages ('ar', 'en', ...), or null when empty.
   * @returns {Promise<string|null>}
   */
  async mainLanguage() {
    const langs = Object.entries((await this.stats()).languages);
    if (langs.length === 0) {
      return null;
    }
    // arsort: count descending, stable
    langs.sort((x, y) => y[1] - x[1]);
    const lang = langs[0][0];
    return lang !== '' ? asciiLower(lang).slice(0, 2) : null;
  }

  /**
   * @param {string[]} terms
   * @returns {string[][][]}
   */
  groups(terms) {
    if (terms.length === 0) {
      return [];
    }
    return this.synonyms !== null ? this.synonyms.expand(terms) : terms.map((t) => [[t]]);
  }

  /**
   * Values for `IN (...)` lists: one list, or pieces of at most 100 on D1.
   * @template T
   * @param {T[]} values
   * @returns {T[][]}
   */
  inLists(values) {
    if (this.db.dialect !== 'd1' || values.length <= D1_MAX_PARAMS) {
      return [values];
    }
    /** @type {T[][]} */
    const out = [];
    for (let i = 0; i < values.length; i += D1_MAX_PARAMS) {
      out.push(values.slice(i, i + D1_MAX_PARAMS));
    }
    return out;
  }
}

/**
 * Multi-row {terms} inserts (much faster than one statement per term).
 * @param {number} chunkId
 * @param {Map<string, number>} terms
 * @param {number} rowsPerStatement
 * @returns {{ sql: string, params: unknown[] }[]}
 */
function termInserts(chunkId, terms, rowsPerStatement) {
  /** @type {{ sql: string, params: unknown[] }[]} */
  const out = [];
  const entries = [...terms];
  for (let i = 0; i < entries.length; i += rowsPerStatement) {
    const batch = entries.slice(i, i + rowsPerStatement);
    /** @type {unknown[]} */
    const params = [];
    for (const [term, tf] of batch) {
      params.push(term, chunkId, Math.min(tf, 32767));
    }
    out.push({ sql: 'INSERT INTO {terms} (term, chunk_id, tf) VALUES ' + batch.map(() => '(?, ?, ?)').join(', '), params });
  }
  return out;
}

/**
 * @param {Map<string, number>} terms
 * @returns {number}
 */
function sumOf(terms) {
  let n = 0;
  for (const v of terms.values()) {
    n += v;
  }
  return n;
}

/**
 * @param {number} n
 * @returns {string}
 */
function marks(n) {
  return new Array(n).fill('?').join(',');
}

/**
 * hash('sha256', $s) as lower-case hex (WebCrypto).
 * @param {string} s
 * @returns {Promise<string>}
 */
export async function sha256Hex(s) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', /** @type {Uint8Array<ArrayBuffer>} */ (utf8(s)))));
}

/**
 * A unique or primary-key violation (another isolate took the ids or the URL first).
 * @param {unknown} e
 * @returns {boolean}
 */
function isConstraintError(e) {
  const msg = e instanceof Error ? e.message : String(e);
  return /UNIQUE constraint failed|constraint failed|SQLITE_CONSTRAINT/i.test(msg);
}

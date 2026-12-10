// @ts-check
// spec/fixtures/search.json (search) on every store, IndexTest's cases, and MysqlTest's search case.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFixture, REPO_DIR } from './support.js';
import { ALL_KINDS, openDatabase, skipReason, disposeMiniflare } from './store-support.js';
import { Schema } from '../src/store/schema.js';
import { Index } from '../src/knowledge/index.js';
import { Synonyms } from '../src/knowledge/synonyms.js';
import { IndexSource } from '../src/knowledge/index-source.js';
import { QueryTranslator } from '../src/knowledge/query-translator.js';
import { Store } from '../src/store/store.js';
import { phpInt } from '../src/support/php.js';

after(disposeMiniflare);

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
/** @param {string} name */
const pack = (name) => JSON.parse(readFileSync(join(REPO_DIR, 'spec', 'packs', name + '.json'), 'utf8')).synonyms;

/** @param {import('./store-support.js').StoreKind} kind */
async function fresh(kind) {
  const opened = await openDatabase(kind);
  await new Schema(opened.db).migrate();
  return opened;
}

/** @param {Index} index */
async function demo(index) {
  await index.put('https://palm.ae/dubai-hills', 'Dubai Hills villas', 'en', [
    { heading: 'Villas for sale', text: 'Four and five bedroom villas in Dubai Hills Estate, ready to move in, from AED 6.2 million.' },
    { heading: 'Payment plan', text: '20% down payment and 80% on handover. Mortgage advice is available.' },
  ]);
  await index.put('https://palm.ae/jvc', 'JVC apartments', 'en', [
    { heading: 'Studios', text: 'Studio and one bedroom apartments in Jumeirah Village Circle with a pool and gym.' },
  ]);
  await index.put('https://palm.ae/contact', 'Contact us', 'en', [
    { heading: 'Office', text: 'Our office is in Business Bay. Open Monday to Saturday, 9am to 6pm.' },
  ]);
  await index.put('https://palm.ae/ar/marina', 'شقق دبي مارينا', 'ar', [
    { heading: 'شقق للبيع', text: 'شقق بإطلالة على البحر في دبي مارينا، غرفة وغرفتان، تبدأ من مليون ونصف درهم.' },
  ]);
  return index;
}

const fx = loadFixture('search.json');

for (const kind of ALL_KINDS) {
  const skip = skipReason(kind) ?? false;

  test(`[${kind}] search.json: same order and scores (±0.0001) as PHP`, { skip }, async () => {
    for (const corpus of fx.search) {
      const { db, cleanup } = await fresh(kind);
      try {
        const index = new Index(db, corpus.synonyms !== null ? new Synonyms(pack(corpus.synonyms)) : null, { now: () => NOW });
        for (const d of corpus.documents) {
          await index.put(d.url, d.title, d.lang !== '' ? d.lang : null, d.chunks);
        }
        for (const c of corpus.cases) {
          const got = await index.search(c.query, 8, 2);
          const where = `${corpus.name}: ${c.query}`;
          assert.deepEqual(got.map((i) => [i.url, i.heading]), c.expected.map((/** @type {any} */ e) => [e.url, e.heading]), where);
          got.forEach((item, k) => assert.ok(Math.abs(item.score - c.expected[k].score) <= 0.0001, `${where} #${k}: ${item.score} vs ${c.expected[k].score}`));
        }
      } finally {
        await cleanup();
      }
    }
  });

  test(`[${kind}] search ranks the right page first, in English and Arabic`, { skip }, async () => {
    const { db, cleanup } = await fresh(kind);
    try {
      const index = await demo(new Index(db, null, { now: () => NOW }));
      let hits = await index.search('villas in Dubai Hills');
      assert.equal(hits[0].url, 'https://palm.ae/dubai-hills');
      assert.ok(hits[0].score > 0.6);
      hits = await index.search('payment plan');
      assert.ok(hits[0].text.includes('20% down payment'));
      hits = await index.search('هل عندكم شقة في دبي مارينا؟');
      assert.equal(hits[0].url, 'https://palm.ae/ar/marina');
      assert.deepEqual(await index.search('helicopter'), []);
    } finally {
      await cleanup();
    }
  });

  test(`[${kind}] at most two chunks per page, and unchanged pages are not re-indexed`, { skip }, async () => {
    const { db, cleanup } = await fresh(kind);
    try {
      const index = await demo(new Index(db, null, { now: () => NOW }));
      const hits = await index.search('villas Dubai Hills payment plan mortgage', 8, 1);
      assert.equal(hits.filter((i) => i.url === 'https://palm.ae/dubai-hills').length, 1);

      const id = await index.put('https://x.ae/a', 'A', 'en', [{ text: 'alpha beta gamma' }]);
      const chunk = phpInt(await db.value("SELECT MAX(id) FROM {chunks}"));
      assert.equal(await index.put('https://x.ae/a', 'A', 'en', [{ text: 'alpha beta gamma' }]), id);
      assert.equal(phpInt(await db.value("SELECT MAX(id) FROM {chunks}")), chunk, 'same content keeps its chunks');
      await index.put('https://x.ae/a', 'A', 'en', [{ text: 'delta epsilon' }]);
      assert.deepEqual(await index.search('alpha'), []);
      assert.equal((await index.search('delta'))[0].url, 'https://x.ae/a');
    } finally {
      await cleanup();
    }
  });

  test(`[${kind}] removeExcept drops pages missing from the latest crawl, terms included`, { skip }, async () => {
    const { db, cleanup } = await fresh(kind);
    try {
      const index = await demo(new Index(db, null, { now: () => NOW }));
      assert.equal(await index.removeExcept(['https://palm.ae/contact']), 3);
      assert.equal((await index.stats()).documents, 1);
      assert.deepEqual(await index.search('villas'), []);
      assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {terms} t JOIN {chunks} c ON c.id = t.chunk_id JOIN {documents} d ON d.id = c.document_id')), phpInt(await db.value('SELECT COUNT(*) FROM {terms}')));
    } finally {
      await cleanup();
    }
  });

  test(`[${kind}] stats and main language`, { skip }, async () => {
    const { db, cleanup } = await fresh(kind);
    try {
      const index = await demo(new Index(db, null, { now: () => NOW }));
      const s = await index.stats();
      assert.equal(s.documents, 4);
      assert.equal(s.languages.ar, 1);
      assert.equal(s.languages.en, 3);
      assert.equal(s.last_fetched, '2026-12-09 12:00:00');
      assert.equal(await index.mainLanguage(), 'en');
    } finally {
      await cleanup();
    }
  });

  test(`[${kind}] accented and plain words are separate terms; URLs are case-sensitive (MysqlTest)`, { skip }, async () => {
    const { db, cleanup } = await fresh(kind);
    try {
      const index = new Index(db, null, { now: () => NOW });
      await index.put('https://x.ae/Menu', 'Menu', 'en', [{ heading: 'Café', text: 'Our café serves cafe latte. Straße and strasse. Naïve and naive.' }]);
      await index.put('https://x.ae/menu', 'Other menu', 'en', [{ heading: 'Lunch', text: 'Lunch specials every day.' }]);
      assert.equal((await index.stats()).documents, 2);
      assert.notDeepEqual(await index.search('café latte'), []);
      assert.notDeepEqual(await index.search('lunch specials'), []);
    } finally {
      await cleanup();
    }
  });

  test(`[${kind}] a page with more terms than one statement holds (D1: 33 rows per insert)`, { skip }, async () => {
    const { db, cleanup } = await fresh(kind);
    try {
      const index = new Index(db, null, { now: () => NOW });
      const words = Array.from({ length: 450 }, (_, i) => 'word' + i.toString(36) + 'x').join(' ');
      await index.put('https://x.ae/long', 'Long', 'en', [{ text: words }, { text: 'second chunk text' }]);
      assert.equal(phpInt(await db.value('SELECT COUNT(*) FROM {terms}')), 451 + 4); // title + 450 words, then title + 3 words
      // a query with more than 100 terms (D1: IN lists split)
      const hits = await index.search(Array.from({ length: 150 }, (_, i) => 'word' + i.toString(36) + 'x').join(' '));
      assert.equal(hits[0].url, 'https://x.ae/long');
    } finally {
      await cleanup();
    }
  });
}

/** Answers every call with a fixed text and counts calls. */
function fixedRouter(/** @type {string} */ text) {
  const r = {
    calls: 0,
    ready: () => true,
    async generate() {
      r.calls++;
      return { ok: true, text };
    },
  };
  return r;
}

test('arabic question on english pages is translated and finds the page (translation cached)', async () => {
  const { db, cleanup } = await fresh('sqlite');
  try {
    const store = new Store(db, { now: () => NOW });
    const router = fixedRouter('Do you have villas in Dubai Hills?');
    const index = await demo(new Index(db, null, { now: () => NOW }));
    const source = new IndexSource(index, new QueryTranslator(router, store));
    const items = await source.search('عندكم فلل في دبي هيلز؟', null, 'ar', 5);
    assert.equal(items[0].url, 'https://palm.ae/dubai-hills');
    assert.equal(router.calls, 1);
    await source.search('عندكم فلل في دبي هيلز؟', null, 'ar', 5);
    assert.equal(router.calls, 1, 'the translation is cached');
  } finally {
    await cleanup();
  }
});

test('no translation when the direct search is already good', async () => {
  const { db, cleanup } = await fresh('sqlite');
  try {
    const store = new Store(db, { now: () => NOW });
    const router = fixedRouter('unused');
    const source = new IndexSource(await demo(new Index(db, null, { now: () => NOW })), new QueryTranslator(router, store));
    await source.search('villas in Dubai Hills', null, 'en', 5);
    assert.equal(router.calls, 0);
  } finally {
    await cleanup();
  }
});

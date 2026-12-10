// @ts-check
// Port of packages/php-core/tests/CrawlTest.php (crawler part; Url, Robots and Extractor cases are
// in url.test.js, robots.test.js and extractor.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSite, SITE, crawlPage, crawlSite, crawlerFor, crawlAll, indexedUrls } from './crawl-support.js';
import { Crawler, USER_AGENT, phpPattern } from '../src/crawl/crawler.js';
import { Index } from '../src/knowledge/index.js';
import { InvalidArgumentError } from '../src/support/errors.js';
import { testRuntime, REPO_DIR } from './support.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('crawl: indexes the site, skips noise, never leaves the site', async () => {
  const t = crawlSite();
  const { crawler, db, cleanup } = await crawlerFor(t);
  try {
    const s = await crawler.start();
    assert.ok(s.sitemaps >= 2, 'read the sitemap index and the url set');
    let r;
    for (let i = 0; i < 100; i++) {
      r = await crawler.step(20);
      if (r.done) {
        break;
      }
    }
    assert.equal(r?.done, true);
    const urls = await indexedUrls(db);
    for (const path of ['/', '/about/', '/ar/', '/villa-123/', '/contact/', '/canonical-target/', '/sitemap-only/']) {
      assert.ok(urls.includes(SITE + path), path + ' indexed');
    }
    for (const path of ['/hidden/', '/dup', '/moved', '/go-away', '/private/secret']) {
      assert.ok(!urls.includes(SITE + path), path + ' not indexed');
    }
    assert.equal(urls.length, 7);
    for (const f of t.fetched) {
      assert.ok(f.startsWith(SITE + '/'), 'fetched off-site: ' + f);
      for (const bad of ['/private/', '/wp-admin', '.pdf', '/cart/', '/tag/', '.gz', 'utm_']) {
        assert.ok(!f.includes(bad), f);
      }
    }
    assert.equal(t.fetched.filter((u) => u === SITE + '/about/').length, 1, 'one fetch per page, even when also reached by a redirect');
    const st = await crawler.status();
    assert.equal(st.state, 'finished');
    assert.equal(st.queued, 0);
    assert.ok(/** @type {number} */ (st.skipped) >= 4);
    assert.equal(t.requests[0].headers['User-Agent'], USER_AGENT);
  } finally {
    await cleanup();
  }
});

test('crawl: search finds the right page in English and Arabic', async () => {
  const { crawler, index, cleanup } = await crawlerFor(crawlSite());
  try {
    await crawlAll(crawler);
    const en = await index.search('price of the Palm Jumeirah villa');
    assert.equal(en[0].url, SITE + '/villa-123/');
    assert.ok(en.map((i) => i.text).join(' ').includes('6,200,000 AED'));
    const ar = await index.search('وكالة عقارية في دبي مارينا');
    assert.equal(ar[0].url, SITE + '/ar/');
    assert.ok(ar[0].text.includes('دبي مارينا'));
  } finally {
    await cleanup();
  }
});

test('crawl: max_pages caps the queue and the fetches', async () => {
  const t = crawlSite();
  const { crawler, db, cleanup } = await crawlerFor(t, { max_pages: 3 });
  try {
    await crawlAll(crawler);
    assert.ok(Number(await db.value('SELECT COUNT(*) FROM {crawl_queue}')) <= 4);
    assert.ok(t.fetched.filter((u) => !u.endsWith('.xml') && !u.endsWith('robots.txt')).length <= 4);
    assert.ok((await indexedUrls(db)).length <= 3);
  } finally {
    await cleanup();
  }
});

test('crawl: max_depth 0 only crawls the seed and sitemap pages are not followed further', async () => {
  const t = crawlSite();
  t.pages.delete(SITE + '/robots.txt');
  t.pages.delete(SITE + '/sitemap_index.xml');
  const { crawler, db, cleanup } = await crawlerFor(t, { max_depth: 0 });
  try {
    await crawlAll(crawler);
    assert.deepEqual(await indexedUrls(db), [SITE + '/']);
  } finally {
    await cleanup();
  }
});

test('crawl: a zero budget makes partial progress and repeated steps finish', async () => {
  const { crawler, db, cleanup } = await crawlerFor(crawlSite());
  try {
    await crawler.start();
    const first = await crawler.step(0);
    assert.equal(first.processed, 1);
    assert.equal(first.done, false);
    assert.ok(first.queued > 0);
    let steps = 1;
    let r;
    do {
      r = await crawler.step(0);
      steps++;
    } while (!r.done && steps < 100);
    assert.equal(r.done, true);
    assert.ok(steps > 5);
    assert.equal((await indexedUrls(db)).length, 7);
  } finally {
    await cleanup();
  }
});

test('crawl: errors are retried once on a later step', async () => {
  const t = crawlSite();
  t.page(SITE + '/about/', 'oops', 503);
  const { crawler, db, cleanup } = await crawlerFor(t);
  try {
    await crawlAll(crawler);
    assert.equal(t.fetched.filter((u) => u === SITE + '/about/').length, 2, 'one retry');
    assert.equal(await db.value('SELECT status FROM {crawl_queue} WHERE url = ?', [SITE + '/about/']), 'error');
    assert.equal(await db.value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE + '/about/']), 'HTTP 503');
  } finally {
    await cleanup();
  }
});

test('re-crawl: pages that disappear are removed from the index', async () => {
  const t = crawlSite();
  const { crawler, index, db, cleanup } = await crawlerFor(t);
  try {
    await crawlAll(crawler);
    assert.ok((await indexedUrls(db)).includes(SITE + '/villa-123/'));
    assert.ok((await indexedUrls(db)).includes(SITE + '/sitemap-only/'));
    t.pages.delete(SITE + '/villa-123/');
    const sm = /** @type {import('./crawl-support.js').Page} */ (t.pages.get(SITE + '/page-sitemap.xml'));
    sm.body = String(sm.body).replace('<url><loc>' + SITE + '/sitemap-only/</loc></url>', '');
    await crawlAll(crawler);
    const urls = await indexedUrls(db);
    assert.ok(!urls.includes(SITE + '/villa-123/'), '404 removed');
    assert.ok(!urls.includes(SITE + '/sitemap-only/'), 'unlisted page removed');
    assert.ok(urls.includes(SITE + '/about/'));
    for (const item of await index.search('Palm Jumeirah villa price')) {
      assert.notEqual(item.url, SITE + '/villa-123/');
    }
  } finally {
    await cleanup();
  }
});

test('crawl: step before start does nothing and keeps the index', async () => {
  const t = crawlSite();
  const { crawler, index, db, cleanup } = await crawlerFor(t);
  try {
    await index.put(SITE + '/kept', 'Kept', 'en', [{ heading: '', text: 'kept page text' }]);
    const r = await crawler.step(0);
    assert.equal(r.done, true);
    assert.equal(r.processed, 0);
    assert.deepEqual(t.fetched, []);
    assert.deepEqual(await indexedUrls(db), [SITE + '/kept']);
  } finally {
    await cleanup();
  }
});

test('crawl: the www twin is the same site, other hosts are rejected', async () => {
  const t = new FakeSite();
  t.page(SITE + '/', crawlPage('Home', '<main><p>Home page text for the twin host test case.</p><a href="https://www.example.ae/twin/">Twin</a></main>'));
  t.page(SITE + '/twin/', crawlPage('Twin', '<main><p>Reached through the www twin of the site host.</p></main>'));
  const { crawler, db, cleanup } = await crawlerFor(t, { site_url: 'https://example.ae' });
  try {
    await crawlAll(crawler);
    assert.ok((await indexedUrls(db)).includes(SITE + '/twin/'));
    assert.throws(() => new Crawler(db, new Index(db), t, { site_url: 'file:///etc/passwd' }, testRuntime()), InvalidArgumentError);
  } finally {
    await cleanup();
  }
});

test('crawl: a page the host indexes itself is left to the host', async () => {
  const { crawler, index, db, cleanup } = await crawlerFor(crawlSite());
  try {
    await index.put(SITE + '/about/', 'About (from the host)', 'en', [{ heading: '', text: 'The host keeps this page up to date itself.' }], 'site');
    await crawlAll(crawler);
    const row = await db.one('SELECT source, title FROM {documents} WHERE url = ?', [SITE + '/about/']);
    assert.equal(row?.source, 'site');
    assert.equal(row?.title, 'About (from the host)');
    assert.equal(await db.value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE + '/about/']), 'indexed by host');
  } finally {
    await cleanup();
  }
});

test('X-Robots-Tag: noindex and none, for every bot or for yuzubot only', () => {
  for (const v of ['noindex', 'NoIndex, nofollow', 'none', 'yuzubot: noindex', 'YuzuBot: none', 'googlebot: nofollow, yuzubot: noindex',
    'googlebot: noindex\nnoindex', 'unavailable_after: 25 Jun 2030 15:00:00 PST, noindex']) {
    assert.equal(Crawler.headerNoindex(v), true, v);
  }
  for (const v of ['', 'nofollow', 'all', 'index, follow', 'googlebot: noindex', 'googlebot: noindex, nofollow', 'otherbot: none',
    'max-snippet: 50, noarchive', 'noindexing']) {
    assert.equal(Crawler.headerNoindex(v), false, v);
  }
});

test('crawl: pages sent with X-Robots-Tag noindex are skipped and removed from the index', async () => {
  const t = new FakeSite();
  const html = (/** @type {string} */ title) => crawlPage(title, '<main><p>Plenty of page text for the ' + title + ' page of this crawl test.</p>'
    + '<a href="/header-noindex/">a</a> <a href="/header-bot/">b</a> <a href="/header-none/">c</a> <a href="/header-other/">d</a></main>');
  t.page(SITE + '/', html('Home'));
  t.page(SITE + '/header-noindex/', html('Header noindex'), 200, { 'content-type': 'text/html', 'X-Robots-Tag': 'noindex, nofollow' });
  t.page(SITE + '/header-bot/', html('Header bot'), 200, { 'content-type': 'text/html', 'x-robots-tag': 'yuzubot: noindex' });
  t.page(SITE + '/header-none/', html('Header none'), 200, { 'content-type': 'text/html', 'x-robots-tag': 'none' });
  t.page(SITE + '/header-other/', html('Header other'), 200, { 'content-type': 'text/html', 'x-robots-tag': 'googlebot: noindex' });
  const { crawler, index, db, cleanup } = await crawlerFor(t);
  try {
    await index.put(SITE + '/header-noindex/', 'Old copy', 'en', [{ heading: '', text: 'Indexed before the site added the header.' }]);
    await crawlAll(crawler);
    assert.deepEqual(await indexedUrls(db), [SITE + '/', SITE + '/header-other/']);
    for (const path of ['/header-noindex/', '/header-bot/', '/header-none/']) {
      assert.equal(await db.value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE + path]), 'noindex', path);
    }
  } finally {
    await cleanup();
  }
});

test('crawl: a Windows-1252 page announced in the content type is decoded', async () => {
  const t = new FakeSite();
  const enc = (/** @type {string} */ s) => [...new TextEncoder().encode(s)];
  t.page(SITE + '/', new Uint8Array([...enc('<html><head><title>Caf'), 0xe9, ...enc('</title></head><body><main><p>Cr'), 0xe8, ...enc('me br'), 0xfb, ...enc('l'), 0xe9,
    ...enc('e at 5 euros, a page long enough.</p></main></body></html>')]), 200, { 'content-type': 'text/html; charset=windows-1252' });
  const { crawler, db, cleanup } = await crawlerFor(t);
  try {
    await crawlAll(crawler);
    assert.equal(await db.value('SELECT title FROM {documents}'), 'Café');
    assert.ok(String(await db.value('SELECT text FROM {chunks}')).includes('Crème brûlée'));
  } finally {
    await cleanup();
  }
});

test('crawl: the delay between requests uses runtime.sleep', async () => {
  const t = crawlSite();
  const { crawler, runtime, cleanup } = await crawlerFor(t, { delay_ms: 250 });
  try {
    const before = runtime.now();
    await crawlAll(crawler);
    assert.equal(runtime.now() - before, 250 * (t.fetched.length - 1));
  } finally {
    await cleanup();
  }
});

test('custom exclude patterns: PHP-style strings and RegExps', () => {
  assert.ok(phpPattern('#/shop/#i')?.test('/SHOP/x'));
  assert.ok(phpPattern(/\/blog\//)?.test('/blog/a'));
  assert.equal(phpPattern('no delimiters'), null);
  assert.equal(phpPattern('#(unclosed#'), null);
});

test("the user agent is the PHP core's, so site logs cannot tell the cores apart (22 item 4)", () => {
  const php = readFileSync(join(REPO_DIR, 'packages/php-core/src/Crawl/Crawler.php'), 'utf8');
  assert.equal(/USER_AGENT = '([^']+)'/.exec(php)?.[1], USER_AGENT);
});

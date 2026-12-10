// @ts-check
// Port of packages/php-core/tests/CrawlerSecurityTest.php (the robots fail-closed and UGC cases
// are in robots.test.js and extractor.test.js), plus Node-only checks: pinning per runtime,
// Workers' forced allow_private off, the max_bytes cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSite, SITE, crawlPage, crawlSite, crawlerFor, crawlAll, indexedUrls } from './crawl-support.js';
import { Crawler } from '../src/crawl/crawler.js';

const NO_EGRESS = { capabilities: { pinning: false, privateEgress: false } };

test('crawl security: only the site\'s own scheme and port are fetched', async () => {
  const t = new FakeSite();
  t.page(SITE + '/robots.txt', 'User-agent: *\nAllow: /\nSitemap: http://example.ae:6379/sm.xml\nSitemap: https://example.ae:22/sm.xml\n', 200, { 'content-type': 'text/plain' });
  t.page(SITE + '/', crawlPage('Home', '<main><p>Home page text that is long enough to be indexed by the crawler.</p>'
    + '<a href="http://example.ae:8080/server-status">Status</a> <a href="https://example.ae:22/">SSH</a>'
    + ' <a href="https://www.example.ae:8443/x">Alt port</a> <a href="http://example.ae/legacy/">Legacy http link</a></main>'));
  t.page(SITE + '/legacy/', crawlPage('Legacy', '<main><p>A page linked with an old http:// address, fetched over https.</p></main>'));
  t.page(SITE + '/sitemap.xml', '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
    + '<url><loc>http://example.ae:6379/x</loc></url><url><loc>https://example.ae:9200/_cat</loc></url></urlset>', 200, { 'content-type': 'application/xml' });
  const { crawler, db, cleanup } = await crawlerFor(t);
  try {
    await crawlAll(crawler);
    for (const f of t.fetched) {
      assert.ok(f.startsWith(SITE + '/'), 'fetched outside the site origin: ' + f);
    }
    assert.ok((await indexedUrls(db)).includes(SITE + '/legacy/'), 'http link folded into https');
    assert.equal(Number(await db.value("SELECT COUNT(*) FROM {crawl_queue} WHERE url LIKE '%:6379%' OR url LIKE '%:8080%' OR url LIKE '%:22/%' OR url LIKE '%:9200%' OR url LIKE '%:8443%'")), 0);
  } finally {
    await cleanup();
  }
});

test('crawl security: an http site may upgrade to https, a non-default port is pinned', async () => {
  const t = new FakeSite();
  t.page('http://example.ae/', '', 301, { location: 'https://example.ae/' });
  t.page(SITE + '/', crawlPage('Home', '<main><p>Home page reached through the https upgrade of the http site.</p></main>'));
  const a = await crawlerFor(t, { site_url: 'http://example.ae/' });
  try {
    await crawlAll(a.crawler);
    assert.deepEqual(await indexedUrls(a.db), [SITE + '/']);
  } finally {
    await a.cleanup();
  }
  const t2 = new FakeSite();
  t2.page('http://example.ae:8787/', crawlPage('Dev', '<main><p>Dev home page on a non-default port with links elsewhere.</p>'
    + '<a href="http://example.ae/other">Default port</a> <a href="https://example.ae:8787/tls">Other scheme</a> <a href="/same">Same</a></main>'));
  t2.page('http://example.ae:8787/same', crawlPage('Same', '<main><p>Same origin page on the pinned port, should be indexed.</p></main>'));
  const b = await crawlerFor(t2, { site_url: 'http://example.ae:8787/' });
  try {
    await crawlAll(b.crawler);
    for (const f of t2.fetched) {
      assert.ok(f.startsWith('http://example.ae:8787/'), 'fetched off the pinned origin: ' + f);
    }
    assert.ok((await indexedUrls(b.db)).includes('http://example.ae:8787/same'));
  } finally {
    await b.cleanup();
  }
});

test('crawl security: hosts on private addresses are refused unless allowed', async () => {
  for (const ip of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '192.168.1.20', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
    const t = new FakeSite();
    t.page(SITE + '/', crawlPage('Home', '<main><p>Internal page that must never be fetched by the crawler.</p></main>'));
    const { crawler, db, cleanup } = await crawlerFor(t, { resolver: () => [ip] });
    try {
      await crawlAll(crawler);
      assert.deepEqual(t.fetched, [], 'fetched although ' + ip + ' is private');
      assert.deepEqual(await indexedUrls(db), []);
      assert.ok(String(await db.value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE + '/'])).includes('private'));
    } finally {
      await cleanup();
    }
  }
  // One private address among public ones is enough to refuse
  const t = new FakeSite();
  const one = await crawlerFor(t, { resolver: () => ['93.184.216.34', '10.1.2.3'] });
  try {
    await crawlAll(one.crawler);
    assert.deepEqual(t.fetched, []);
  } finally {
    await one.cleanup();
  }
  // Opt-in (local development)
  const t3 = new FakeSite();
  t3.page(SITE + '/', crawlPage('Home', '<main><p>Local development page that may be crawled when allowed.</p></main>'));
  const dev = await crawlerFor(t3, { resolver: () => ['127.0.0.1'], allow_private: true });
  try {
    await crawlAll(dev.crawler);
    assert.deepEqual(await indexedUrls(dev.db), [SITE + '/']);
  } finally {
    await dev.cleanup();
  }
});

test('crawl security: allow_private is forced off where the runtime has no private egress (Workers)', async () => {
  const t = new FakeSite();
  t.page(SITE + '/', crawlPage('Home', '<main><p>Local development page that may be crawled when allowed.</p></main>'));
  const { crawler, cleanup } = await crawlerFor(t, { resolver: () => ['127.0.0.1'], allow_private: true }, { runtime: NO_EGRESS });
  try {
    await crawlAll(crawler);
    assert.deepEqual(t.fetched, []);
  } finally {
    await cleanup();
  }
});

test('crawl security: IP literals and localhost are checked without DNS', async () => {
  for (const site of ['http://127.0.0.1:8787/', 'http://localhost:8787/', 'http://[::1]/', 'http://10.0.0.1/', 'http://app.localhost/']) {
    const t = new FakeSite();
    t.page(site, crawlPage('Home', '<main><p>Internal page that must never be fetched by the crawler.</p></main>'));
    /** @type {string[]} */
    const asked = [];
    const { crawler, cleanup } = await crawlerFor(t, { site_url: site, resolver: (h) => { asked.push(h); return ['93.184.216.34']; } });
    try {
      await crawlAll(crawler);
      assert.deepEqual(t.fetched, [], site + ' fetched');
      assert.deepEqual(asked, [], site + ' looked up');
    } finally {
      await cleanup();
    }
  }
});

test('crawl security: a host that does not resolve is not fetched', async () => {
  const t = new FakeSite();
  t.page(SITE + '/', crawlPage('Home', '<main><p>Page on a host that has no addresses at all.</p></main>'));
  const { crawler, db, cleanup } = await crawlerFor(t, { resolver: () => [] });
  try {
    await crawlAll(crawler);
    assert.deepEqual(t.fetched, []);
    assert.equal(await db.value('SELECT status FROM {crawl_queue} WHERE url = ?', [SITE + '/']), 'error');
  } finally {
    await cleanup();
  }
});

test('crawl security: the runtime resolver is used by default', async () => {
  const t = new FakeSite();
  t.page(SITE + '/', crawlPage('Home', '<main><p>Internal page that must never be fetched by the crawler.</p></main>'));
  const { crawler, cleanup } = await crawlerFor(t, { resolver: null }, { runtime: { resolve: async () => ['192.168.0.9'] } });
  try {
    await crawlAll(crawler);
    assert.deepEqual(t.fetched, []);
  } finally {
    await cleanup();
  }
});

test('crawl security: sitemaps with a DOCTYPE or entities are refused', async () => {
  const t = new FakeSite();
  t.page(SITE + '/', crawlPage('Home', '<main><p>Home page text for the entity expansion test case.</p></main>'));
  t.page(SITE + '/sitemap.xml', '<?xml version="1.0"?><!DOCTYPE urlset [<!ENTITY p "/from-entity/">]>'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + SITE + '&p;</loc></url><url><loc>' + SITE + '/plain/</loc></url></urlset>', 200, { 'content-type': 'application/xml' });
  const bomb = '<?xml version="1.0"?><!DOCTYPE urlset [<!ENTITY a "' + 'x'.repeat(100) + '"><!ENTITY b "' + '&a;'.repeat(100) + '">]>'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + SITE + '/' + '&b;'.repeat(1000) + '</loc></url></urlset>';
  t.page(SITE + '/sitemap_index.xml', bomb, 200, { 'content-type': 'application/xml' });
  t.page(SITE + '/wp-sitemap.xml', '<?xml version="1.0"?>\n<!doctype urlset SYSTEM "x.dtd"><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + SITE + '/dtd/</loc></url></urlset>', 200, { 'content-type': 'application/xml' });
  const { crawler, db, cleanup } = await crawlerFor(t);
  try {
    const s = await crawler.start();
    assert.equal(s.queued, 1, 'only the home page');
    assert.equal(await db.value('SELECT url FROM {crawl_queue} WHERE url LIKE ?', ['%/plain/%']), null);
    for (let i = 0; i < 100 && !(await crawler.step(20)).done; i++);
    assert.equal((await crawler.status()).state, 'finished');
  } finally {
    await cleanup();
  }
});

test('sitemaps: malformed XML is ignored, namespaces, prefixes, entities and CDATA are read', () => {
  assert.deepEqual(Crawler.parseSitemap('<urlset><url><loc>https://e.ae/a</loc></url><url><loc>https://e.ae/b</loc></urlset>'), ['', []]);
  assert.deepEqual(Crawler.parseSitemap('<urlset><url><loc>https://e.ae/?a=1&b=2</loc></url></urlset>'), ['', []]);
  assert.deepEqual(Crawler.parseSitemap('<urlset></urlset><urlset></urlset>'), ['', []]);
  assert.deepEqual(Crawler.parseSitemap(' <?xml version="1.0"?><urlset/>'), ['', []]);
  assert.deepEqual(Crawler.parseSitemap('<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9"><sm:url><sm:loc> https://e.ae/?a=1&amp;b=2 </sm:loc></sm:url><url><loc><![CDATA[https://e.ae/c]]></loc></url></sm:urlset>'),
    ['urlset', ['https://e.ae/?a=1&b=2', 'https://e.ae/c']]);
  assert.deepEqual(Crawler.parseSitemap(new Uint8Array([0x3c, 0x75, 0x72, 0x6c, 0x73, 0x65, 0x74, 0x3e, 0xff, 0x3c, 0x2f, 0x75, 0x72, 0x6c, 0x73, 0x65, 0x74, 0x3e])), ['', []], 'invalid UTF-8');
});

test('crawl security: a gzip sitemap body is skipped', async () => {
  const t = new FakeSite();
  t.page(SITE + '/', crawlPage('Home', '<main><p>Home page text for the gzip sitemap test.</p></main>'));
  t.page(SITE + '/sitemap.xml', new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0]), 200, { 'content-type': 'application/xml' });
  const { crawler, cleanup } = await crawlerFor(t);
  try {
    const s = await crawler.start();
    assert.equal(s.sitemaps, 0);
  } finally {
    await cleanup();
  }
});

test('crawl security: every GET carries max_bytes, and a longer body is cut (gzip bomb cap)', async () => {
  const t = new FakeSite();
  const big = crawlPage('Big', '<main><p>Start of a very large page.</p><p>' + 'x '.repeat(50_000) + '</p><p>END-MARKER</p></main>');
  t.page(SITE + '/', big);
  // a transport that ignores maxBytes
  const careless = {
    async send(/** @type {any} */ req) {
      const r = await t.send(req);
      return { ...r, bytes: new TextEncoder().encode(big), body: big };
    },
  };
  const { crawler, db, cleanup } = await crawlerFor(t, { max_bytes: 20_000 });
  try {
    /** @type {any} */ (crawler).transport = careless;
    await crawlAll(crawler);
    assert.ok(t.requests.length > 0);
    for (const r of t.requests) {
      assert.equal(r.maxBytes, 20_000);
    }
    assert.ok(!(await db.all('SELECT text FROM {chunks}')).map((r) => String(r.text)).join(' ').includes('END-MARKER'));
  } finally {
    await cleanup();
  }
});

test('crawl security: a page that throws is marked as an error and the crawl finishes', async () => {
  const t = crawlSite();
  t.throwOn = SITE + '/about/';
  const { crawler, db, cleanup } = await crawlerFor(t);
  try {
    await crawlAll(crawler);
    assert.equal(await db.value('SELECT status FROM {crawl_queue} WHERE url = ?', [SITE + '/about/']), 'error');
    assert.equal(await db.value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE + '/about/']), 'internal error: Error');
    assert.equal((await crawler.status()).state, 'finished');
  } finally {
    await cleanup();
  }
});

test('crawl security: a page whose processing died twice is given up on', async () => {
  const t = crawlSite();
  const { crawler, db, cleanup } = await crawlerFor(t);
  try {
    await crawler.start();
    await db.run('UPDATE {crawl_queue} SET attempts = 2 WHERE url = ?', [SITE + '/']);
    for (let i = 0; i < 100 && !(await crawler.step(20)).done; i++);
    assert.ok(!t.fetched.includes(SITE + '/'), 'not fetched a third time');
    assert.equal(await db.value('SELECT status FROM {crawl_queue} WHERE url = ?', [SITE + '/']), 'error');
    assert.equal((await crawler.status()).state, 'finished');
  } finally {
    await cleanup();
  }
});

test('crawl security: a pinning runtime connects to the checked addresses only', async () => {
  const t = new FakeSite();
  t.page(SITE + '/', crawlPage('Home', '<main><p>Home page text that is long enough to be indexed by the crawler.</p></main>'));
  const { crawler, db, cleanup } = await crawlerFor(t, { resolver: () => ['93.184.216.34', '2606:2800:220:1::1'] });
  try {
    await crawlAll(crawler);
    assert.ok(t.requests.length > 0);
    for (const r of t.requests) {
      assert.deepEqual(r.pin, ['example.ae:443:93.184.216.34,[2606:2800:220:1::1]']);
      assert.equal(r.checkIp?.('10.0.0.1'), false);
      assert.equal(r.checkIp?.('93.184.216.34'), true);
    }
    assert.deepEqual(await indexedUrls(db), [SITE + '/']);
  } finally {
    await cleanup();
  }
});

test('crawl security: without pinning (Workers) no pin is sent and the address check still runs', async () => {
  const t = new FakeSite();
  t.page(SITE + '/', crawlPage('Home', '<main><p>Home page text that is long enough to be indexed by the crawler.</p></main>'));
  const { crawler, cleanup } = await crawlerFor(t, {}, { runtime: NO_EGRESS });
  try {
    await crawlAll(crawler);
    assert.ok(t.requests.length > 0);
    for (const r of t.requests) {
      assert.equal(r.pin, undefined);
      assert.equal(r.checkIp, undefined);
    }
  } finally {
    await cleanup();
  }
  const t2 = new FakeSite();
  t2.page(SITE + '/', crawlPage('Home', '<main><p>Home page text that is long enough to be indexed by the crawler.</p></main>'));
  const b = await crawlerFor(t2, { resolver: () => ['10.0.0.9'] }, { runtime: NO_EGRESS });
  try {
    await crawlAll(b.crawler);
    assert.deepEqual(t2.fetched, []);
  } finally {
    await b.cleanup();
  }
});

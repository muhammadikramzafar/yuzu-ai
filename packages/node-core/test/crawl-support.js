// @ts-check
/**
 * Crawl test helpers (package N3): ports of the PHP tests' FakeTransport pages, crawl_page(),
 * crawl_site(), crawler_for(), crawl_all() and indexed_urls().
 */

import { Crawler } from '../src/crawl/crawler.js';
import { Index } from '../src/knowledge/index.js';
import { Schema } from '../src/store/schema.js';
import { openDatabase } from './store-support.js';
import { testRuntime } from './support.js';

export const SITE = 'https://example.ae';
const encoder = new TextEncoder();

/**
 * @typedef {{ status: number, headers: Record<string, string>, body: string|Uint8Array }} Page
 * @typedef {import('../src/http/transport.js').OutRequest} OutRequest
 */

/** Serves pages by exact URL (404 otherwise) and records every GET, like PHP's FakeTransport. */
export class FakeSite {
  constructor() {
    /** @type {Map<string, Page>} */
    this.pages = new Map();
    /** @type {string[]} */
    this.fetched = [];
    /** @type {OutRequest[]} */
    this.requests = [];
    /** @type {string|null} a URL whose fetch throws */
    this.throwOn = null;
  }

  /**
   * @param {string} url
   * @param {string|Uint8Array} body
   * @param {number} [status]
   * @param {Record<string, string>} [headers]
   */
  page(url, body, status = 200, headers = { 'content-type': 'text/html; charset=utf-8' }) {
    this.pages.set(url, { status, headers, body });
    return this;
  }

  /** @param {OutRequest} req */
  async send(req) {
    this.fetched.push(req.url);
    this.requests.push(req);
    if (req.url === this.throwOn) {
      throw new Error('boom');
    }
    const p = this.pages.get(req.url) ?? { status: 404, headers: { 'content-type': 'text/html' }, body: 'Not found' };
    const raw = typeof p.body === 'string' ? encoder.encode(p.body) : p.body;
    const bytes = raw.subarray(0, req.maxBytes ?? 2_000_000);
    /** @type {Record<string, string>} */
    const headers = {};
    for (const [k, v] of Object.entries(p.headers)) {
      headers[k.toLowerCase()] = v;
    }
    return { status: p.status, headers, body: new TextDecoder().decode(bytes), bytes, error: null, timedOut: false };
  }
}

/**
 * @param {string} title
 * @param {string} body
 * @param {string} [head]
 * @param {string} [lang]
 */
export function crawlPage(title, body, head = '', lang = 'en') {
  return '<!DOCTYPE html><html lang="' + lang + '"><head><meta charset="utf-8"><title>' + title + ' | Example Homes</title>' + head + '</head><body>'
    + '<header><nav><a href="/">Home</a> <a href="/about/">About</a> <a href="/contact/">Contact</a></nav></header>'
    + body
    + '<footer>Copyright Example Homes. Footer text that must not be indexed.</footer></body></html>';
}

/** A small fake website on example.ae (crawl_site() of CrawlTest.php). */
export function crawlSite() {
  const t = new FakeSite();
  t.page(SITE + '/robots.txt', 'User-agent: *\nDisallow: /private/\nAllow: /private/open\n\nUser-agent: OtherBot\nDisallow: /\n\nSitemap: ' + SITE + '/sitemap_index.xml\n', 200, { 'content-type': 'text/plain' });
  t.page(SITE + '/sitemap_index.xml', '<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
    + '<sitemap><loc>' + SITE + '/page-sitemap.xml</loc></sitemap>'
    + '<sitemap><loc>' + SITE + '/old-sitemap.xml.gz</loc></sitemap>'
    + '<sitemap><loc>https://evil.example/sitemap.xml</loc></sitemap></sitemapindex>', 200, { 'content-type': 'application/xml' });
  t.page(SITE + '/page-sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">'
    + '<url><loc>' + SITE + '/about/</loc><image:image><image:loc>' + SITE + '/img/a.jpg</image:loc></image:image></url>'
    + '<url><loc>' + SITE + '/ar/</loc></url>'
    + '<url><loc>' + SITE + '/villa-123/</loc></url>'
    + '<url><loc>' + SITE + '/private/secret</loc></url>'
    + '<url><loc>' + SITE + '/wp-admin/options.php</loc></url>'
    + '<url><loc>' + SITE + '/files/brochure.pdf</loc></url>'
    + '<url><loc>' + SITE + '/sitemap-only/</loc></url>'
    + '<url><loc>https://other.example/page</loc></url>'
    + '</urlset>', 200, { 'content-type': 'application/xml' });
  t.page(SITE + '/', crawlPage('Welcome', '<main><h1>Welcome to Example Homes</h1><p>We sell and rent villas and apartments across Dubai and Abu Dhabi, with a team that has helped families find homes for fifteen years.</p>'
    + '<p><a href="/hidden/">Hidden</a> <a href="/dup?utm_source=x#top">Dup</a> <a href="/go-away">Away</a> <a href="/moved">Moved</a> <a href="/cart/">Cart</a>'
    + ' <a href="https://evil.example/x">Evil</a> <a href="mailto:a@b.c">Mail</a> <a href="/private/secret">Secret</a> <a href="/tag/villas/">Tag</a></p></main>'));
  t.page(SITE + '/about/', crawlPage('About us', '<div id="cookie-banner">We use cookies. Accept all cookies?</div><main>'
    + '<h1>About Example Homes</h1><p>Example Homes is a family-run real estate agency founded in 2011 in Dubai Marina.</p>'
    + '<h2>Our services</h2><ul><li>Property sales</li><li>Holiday rentals<ul><li>Short stays</li></ul></li><li>Property management</li></ul>'
    + '<h2>Office hours</h2><table><tr><th>Day</th><th>Hours</th></tr><tr><td>Monday to Friday</td><td>9:00 to 18:00</td></tr></table>'
    + '<aside>Sidebar promo that must not be indexed</aside></main>'));
  // Arabic page: no meta charset, and no charset in the content type either
  t.page(SITE + '/ar/', '<!DOCTYPE html><html lang="ar-AE" dir="rtl"><head><title>من نحن - أمثلة للعقارات</title></head><body><main>'
    + '<h1>من نحن</h1><p>نحن وكالة عقارية عائلية في دبي مارينا، نبيع ونؤجر الفلل والشقق منذ عام ٢٠١١.</p>'
    + '<h2>خدماتنا</h2><p>بيع العقارات وإدارة الممتلكات والإيجارات السياحية للعائلات.</p></main></body></html>', 200, { 'content-type': 'text/html' });
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@graph': [
    { '@type': 'WebPage', name: 'Villa 123' },
    { '@type': 'RealEstateListing', name: 'Palm Jumeirah Villa', offers: { '@type': 'Offer', price: '6200000', priceCurrency: 'AED', availability: 'https://schema.org/InStock' },
      about: { '@type': 'SingleFamilyResidence', numberOfBedrooms: 5, floorSize: { '@type': 'QuantitativeValue', value: 7200, unitCode: 'FTK' },
        address: { '@type': 'PostalAddress', streetAddress: 'Frond K', addressLocality: 'Palm Jumeirah', addressCountry: 'AE' } } },
  ] }).replaceAll('/', '\\/');
  t.page(SITE + '/villa-123/', crawlPage('Palm Jumeirah Villa', '<script type="application/ld+json">' + ld + '</script>'
    + '<script type="application/ld+json">{ this is not json, </script>'
    + '<article><h1>Palm Jumeirah Villa</h1><p>A bright five bedroom villa on the Palm with a private beach and pool.</p></article>'));
  t.page(SITE + '/contact/', crawlPage('Contact', '<main><h1>Contact us</h1><p>Visit our office or call us any time during opening hours.</p></main>',
    '<script type="application/ld+json">{"@context":"https://schema.org","@type":"RealEstateAgent","name":"Example Homes","telephone":"+971 4 000 0000","openingHours":"Mo-Fr 09:00-18:00","address":{"@type":"PostalAddress","streetAddress":"Marina Plaza","addressLocality":"Dubai"}}</script>'));
  t.page(SITE + '/hidden/', crawlPage('Hidden', '<main><p>This page asks not to be indexed at all, ever.</p></main>', '<meta name="robots" content="noindex, follow">'));
  t.page(SITE + '/dup', crawlPage('Duplicate', '<main><p>Duplicate content of the canonical target page.</p></main>', '<link rel="canonical" href="/canonical-target/">'));
  t.page(SITE + '/canonical-target/', crawlPage('Canonical target', '<main><p>The one true version of the duplicated page content.</p></main>'));
  t.page(SITE + '/go-away', '', 301, { location: 'https://evil.example/landing' });
  t.page(SITE + '/moved', '', 301, { location: '/about/' });
  t.page(SITE + '/sitemap-only/', crawlPage('Sitemap only', '<main><p>A page that is only listed in the sitemap, nowhere else on the site.</p></main>'));
  return t;
}

/**
 * crawler_for(): a crawler on a fresh SQLite database (or `db`), resolving every host to a public address.
 * @param {FakeSite} t
 * @param {Partial<import('../src/crawl/crawler.js').CrawlerOptions>} [options]
 * @param {{ db?: import('../src/store/database.js').Database, runtime?: import('./support.js').testRuntime extends (...a: any) => infer R ? Partial<R> : never }} [extra]
 */
export async function crawlerFor(t, options = {}, extra = {}) {
  /** @type {(() => Promise<void>)|null} */
  let cleanup = null;
  let db = extra.db;
  if (db === undefined) {
    const opened = await openDatabase('sqlite');
    await new Schema(opened.db).migrate();
    db = opened.db;
    cleanup = opened.cleanup;
  }
  const runtime = { ...testRuntime({ transport: t }), ...(extra.runtime ?? {}) };
  const index = new Index(db, null, { now: runtime.now });
  const crawler = new Crawler(db, index, t, { site_url: SITE + '/', delay_ms: 0, resolver: () => ['93.184.216.34'], ...options }, runtime);
  return { crawler, index, db, runtime, cleanup: cleanup ?? (async () => {}) };
}

/**
 * crawl_all(): start, then step until done.
 * @param {Crawler} c
 * @param {number} [budget]
 */
export async function crawlAll(c, budget = 20.0) {
  await c.start();
  for (let i = 0; i < 100; i++) {
    const r = await c.step(budget);
    if (r.done) {
      return r;
    }
  }
  throw new Error('crawl did not finish');
}

/** @param {import('../src/store/database.js').Database} db */
export async function indexedUrls(db) {
  return (await db.all('SELECT url FROM {documents} ORDER BY url')).map((r) => String(r.url));
}

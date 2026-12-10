<?php

declare(strict_types=1);

use Yuzu\Crawl\Crawler;
use Yuzu\Crawl\Extractor;
use Yuzu\Crawl\Robots;
use Yuzu\Crawl\Url;
use Yuzu\Knowledge\Index;

const SITE = 'https://example.ae';

function crawl_page(string $title, string $body, string $head = '', string $lang = 'en'): string
{
    return '<!DOCTYPE html><html lang="' . $lang . '"><head><meta charset="utf-8"><title>' . $title . ' | Example Homes</title>' . $head . '</head><body>'
        . '<header><nav><a href="/">Home</a> <a href="/about/">About</a> <a href="/contact/">Contact</a></nav></header>'
        . $body
        . '<footer>Copyright Example Homes. Footer text that must not be indexed.</footer></body></html>';
}

/** A small fake website on example.ae. */
function crawl_site(): FakeTransport
{
    $t = new FakeTransport();
    $t->page(SITE . '/robots.txt', "User-agent: *\nDisallow: /private/\nAllow: /private/open\n\nUser-agent: OtherBot\nDisallow: /\n\nSitemap: " . SITE . "/sitemap_index.xml\n", 200, ['content-type' => 'text/plain']);
    $t->page(SITE . '/sitemap_index.xml', '<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        . '<sitemap><loc>' . SITE . '/page-sitemap.xml</loc></sitemap>'
        . '<sitemap><loc>' . SITE . '/old-sitemap.xml.gz</loc></sitemap>'
        . '<sitemap><loc>https://evil.example/sitemap.xml</loc></sitemap></sitemapindex>', 200, ['content-type' => 'application/xml']);
    $t->page(SITE . '/page-sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">'
        . '<url><loc>' . SITE . '/about/</loc><image:image><image:loc>' . SITE . '/img/a.jpg</image:loc></image:image></url>'
        . '<url><loc>' . SITE . '/ar/</loc></url>'
        . '<url><loc>' . SITE . '/villa-123/</loc></url>'
        . '<url><loc>' . SITE . '/private/secret</loc></url>'
        . '<url><loc>' . SITE . '/wp-admin/options.php</loc></url>'
        . '<url><loc>' . SITE . '/files/brochure.pdf</loc></url>'
        . '<url><loc>' . SITE . '/sitemap-only/</loc></url>'
        . '<url><loc>https://other.example/page</loc></url>'
        . '</urlset>', 200, ['content-type' => 'application/xml']);

    $t->page(SITE . '/', crawl_page('Welcome', '<main><h1>Welcome to Example Homes</h1><p>We sell and rent villas and apartments across Dubai and Abu Dhabi, with a team that has helped families find homes for fifteen years.</p>'
        . '<p><a href="/hidden/">Hidden</a> <a href="/dup?utm_source=x#top">Dup</a> <a href="/go-away">Away</a> <a href="/moved">Moved</a> <a href="/cart/">Cart</a>'
        . ' <a href="https://evil.example/x">Evil</a> <a href="mailto:a@b.c">Mail</a> <a href="/private/secret">Secret</a> <a href="/tag/villas/">Tag</a></p></main>'));

    $t->page(SITE . '/about/', crawl_page('About us', '<div id="cookie-banner">We use cookies. Accept all cookies?</div><main>'
        . '<h1>About Example Homes</h1><p>Example Homes is a family-run real estate agency founded in 2011 in Dubai Marina.</p>'
        . '<h2>Our services</h2><ul><li>Property sales</li><li>Holiday rentals<ul><li>Short stays</li></ul></li><li>Property management</li></ul>'
        . '<h2>Office hours</h2><table><tr><th>Day</th><th>Hours</th></tr><tr><td>Monday to Friday</td><td>9:00 to 18:00</td></tr></table>'
        . '<aside>Sidebar promo that must not be indexed</aside></main>'));

    // Arabic page: no meta charset, and no charset in the content type either
    $t->page(SITE . '/ar/', '<!DOCTYPE html><html lang="ar-AE" dir="rtl"><head><title>من نحن - أمثلة للعقارات</title></head><body><main>'
        . '<h1>من نحن</h1><p>نحن وكالة عقارية عائلية في دبي مارينا، نبيع ونؤجر الفلل والشقق منذ عام ٢٠١١.</p>'
        . '<h2>خدماتنا</h2><p>بيع العقارات وإدارة الممتلكات والإيجارات السياحية للعائلات.</p></main></body></html>', 200, ['content-type' => 'text/html']);

    $ld = json_encode(['@context' => 'https://schema.org', '@graph' => [
        ['@type' => 'WebPage', 'name' => 'Villa 123'],
        ['@type' => 'RealEstateListing', 'name' => 'Palm Jumeirah Villa', 'offers' => ['@type' => 'Offer', 'price' => '6200000', 'priceCurrency' => 'AED', 'availability' => 'https://schema.org/InStock'],
            'about' => ['@type' => 'SingleFamilyResidence', 'numberOfBedrooms' => 5, 'floorSize' => ['@type' => 'QuantitativeValue', 'value' => 7200, 'unitCode' => 'FTK'],
                'address' => ['@type' => 'PostalAddress', 'streetAddress' => 'Frond K', 'addressLocality' => 'Palm Jumeirah', 'addressCountry' => 'AE']]],
    ]]);
    $t->page(SITE . '/villa-123/', crawl_page('Palm Jumeirah Villa', '<script type="application/ld+json">' . $ld . '</script>'
        . '<script type="application/ld+json">{ this is not json, </script>'
        . '<article><h1>Palm Jumeirah Villa</h1><p>A bright five bedroom villa on the Palm with a private beach and pool.</p></article>'));

    $t->page(SITE . '/contact/', crawl_page('Contact', '<main><h1>Contact us</h1><p>Visit our office or call us any time during opening hours.</p></main>',
        '<script type="application/ld+json">{"@context":"https://schema.org","@type":"RealEstateAgent","name":"Example Homes","telephone":"+971 4 000 0000","openingHours":"Mo-Fr 09:00-18:00","address":{"@type":"PostalAddress","streetAddress":"Marina Plaza","addressLocality":"Dubai"}}</script>'));

    $t->page(SITE . '/hidden/', crawl_page('Hidden', '<main><p>This page asks not to be indexed at all, ever.</p></main>', '<meta name="robots" content="noindex, follow">'));
    $t->page(SITE . '/dup', crawl_page('Duplicate', '<main><p>Duplicate content of the canonical target page.</p></main>', '<link rel="canonical" href="/canonical-target/">'));
    $t->page(SITE . '/canonical-target/', crawl_page('Canonical target', '<main><p>The one true version of the duplicated page content.</p></main>'));
    $t->page(SITE . '/go-away', '', 301, ['location' => 'https://evil.example/landing']);
    $t->page(SITE . '/moved', '', 301, ['location' => '/about/']);
    $t->page(SITE . '/sitemap-only/', crawl_page('Sitemap only', '<main><p>A page that is only listed in the sitemap, nowhere else on the site.</p></main>'));
    return $t;
}

/** @return array{0: Crawler, 1: Index, 2: \Yuzu\Store\Database} */
function crawler_for(FakeTransport $t, array $options = [], ?\Yuzu\Store\Database $db = null): array
{
    $db ??= make_yuzu()->store()->db();
    $index = new Index($db);
    $crawler = new Crawler($db, $index, $t, $options + ['site_url' => SITE . '/', 'delay_ms' => 0, 'resolver' => static fn (string $host): array => ['93.184.216.34']]);
    return [$crawler, $index, $db];
}

function crawl_all(Crawler $c, float $budget = 20.0): array
{
    $c->start();
    for ($i = 0; $i < 100; $i++) {
        $r = $c->step($budget);
        if ($r['done']) {
            return $r;
        }
    }
    throw new RuntimeException('crawl did not finish');
}

/** @return list<string> */
function indexed_urls(\Yuzu\Store\Database $db): array
{
    return array_map(static fn ($r) => (string) $r['url'], $db->all('SELECT url FROM {documents} ORDER BY url'));
}

// ------------------------------------------------------------------ Url and Robots

T::test('URLs are normalised to one form', function () {
    T::same('https://example.ae/a/b/', Url::normalize('HTTPS://Example.AE:443/a/./x/../b/#frag'));
    T::same('https://example.ae/', Url::normalize('https://example.ae'));
    T::same('https://example.ae/p', Url::normalize('https://example.ae/p?utm_source=x&id=2'));
    T::same('https://example.ae/p?id=2', Url::normalize('https://example.ae/p?utm_source=x&id=2&gclid=1&ref=t', true));
    T::same('http://example.ae:8080/my%20page', Url::normalize('http://example.ae:8080/my page'));
    T::same(null, Url::normalize('ftp://example.ae/'));
    T::same('https://example.ae/a/c', Url::resolve('https://example.ae/a/b', 'c'));
    T::same('https://example.ae/c', Url::resolve('https://example.ae/a/b', '../c'));
    T::same('https://cdn.example/x', Url::resolve('https://example.ae/a/', '//cdn.example/x'));
    T::same(null, Url::resolve('https://example.ae/', 'javascript:void(0)'));
});

T::test('robots.txt: longest rule wins, wildcards, own group first', function () {
    $r = Robots::parse("User-agent: *\nDisallow: /private/\nAllow: /private/open\nDisallow: /*.pdf$\nDisallow: /*?sort=\n");
    T::false($r->allowed('/private/x'));
    T::true($r->allowed('/private/open/page'));
    T::false($r->allowed('/files/a.pdf'));
    T::true($r->allowed('/files/a.pdf?x=1'));
    T::false($r->allowed('/shop?sort=price'));
    T::true($r->allowed('/about/'));
    $own = Robots::parse("User-agent: *\nDisallow: /\n\nUser-agent: YuzuBot\nDisallow: /secret\n");
    T::true($own->allowed('/about'));
    T::false($own->allowed('/secret/x'));
});

// ------------------------------------------------------------------ Extractor

T::test('extractor: title, description, lang, headings, lists and tables', function () {
    $t = crawl_site();
    $p = Extractor::extract($t->pages[SITE . '/about/']['body'], SITE . '/about/');
    T::same('About us', $p['title']);
    T::same('en', $p['lang']);
    T::false($p['noindex']);
    $headings = array_map(static fn ($c) => $c['heading'], $p['chunks']);
    T::same(['About Example Homes', 'Our services', 'Office hours'], $headings);
    $all = implode("\n", array_map(static fn ($c) => $c['text'], $p['chunks']));
    T::contains('- Property sales', $all);
    T::contains('- Holiday rentals', $all);
    T::contains('- Short stays', $all);
    T::contains('Monday to Friday | 9:00 to 18:00', $all);
    T::notContains('cookies', $all);
    T::notContains('Sidebar promo', $all);
    T::notContains('Footer text', $all);
    T::notContains('Contact', $all, 'nav text is noise');
    T::contains(SITE . '/contact/', implode(' ', $p['links']), 'links are taken from the menu too');
});

T::test('extractor: Arabic page without a charset stays intact', function () {
    $t = crawl_site();
    $p = Extractor::extract($t->pages[SITE . '/ar/']['body'], SITE . '/ar/');
    T::same('ar', $p['lang']);
    T::same('من نحن', $p['title']);
    T::same('من نحن', $p['chunks'][0]['heading']);
    T::contains('نحن وكالة عقارية عائلية في دبي مارينا', $p['chunks'][0]['text']);
    T::same('خدماتنا', $p['chunks'][1]['heading']);
});

T::test('extractor: JSON-LD listing becomes a Details chunk (bad JSON ignored)', function () {
    $t = crawl_site();
    $p = Extractor::extract($t->pages[SITE . '/villa-123/']['body'], SITE . '/villa-123/');
    $details = array_values(array_filter($p['chunks'], static fn ($c) => $c['heading'] === 'Details'));
    T::true(count($details) >= 1, 'has a Details chunk');
    $text = implode("\n", array_map(static fn ($c) => $c['text'], $details));
    T::contains('Name: Palm Jumeirah Villa', $text);
    T::contains('Price: 6,200,000 AED', $text);
    T::contains('Address: Frond K, Palm Jumeirah, AE', $text);
    T::contains('Bedrooms: 5', $text);
    T::contains('Size: 7200 sq ft', $text);
    T::contains('bright five bedroom villa', $p['chunks'][0]['text'], 'article text first');

    $c = Extractor::extract($t->pages[SITE . '/contact/']['body'], SITE . '/contact/');
    $all = implode("\n", array_map(static fn ($x) => $x['text'], $c['chunks']));
    T::contains('Opening hours: Mo-Fr 09:00-18:00', $all);
    T::contains('Telephone: +971 4 000 0000', $all);
});

T::test('extractor: long text is split into 500-900 character chunks at sentence ends', function () {
    $sentence = 'Dubai Hills villas have large gardens and quiet streets near good schools. ';
    $html = '<html><body><h2>Area guide</h2><p>' . str_repeat($sentence, 40) . '</p><p>Short.</p></body></html>';
    $p = Extractor::extract($html, SITE . '/guide');
    T::true(count($p['chunks']) >= 3);
    foreach ($p['chunks'] as $c) {
        T::same('Area guide', $c['heading']);
        T::true(mb_strlen($c['text']) <= 1100, 'chunk too long: ' . mb_strlen($c['text']));
        T::true(mb_strlen($c['text']) >= 200, 'chunk too short: ' . mb_strlen($c['text']));
        T::true(str_ends_with(trim($c['text']), '.'), 'ends at a sentence');
    }
});

T::test('extractor: base href, fragments, og fallbacks, canonical, noindex', function () {
    $html = '<html><head><base href="https://example.ae/en/"><meta property="og:title" content="OG Title"><meta property="og:description" content="OG desc">'
        . '<meta name="ROBOTS" content="NOINDEX"><link rel="canonical" href="villas/"></head><body><p>Some body text long enough to be kept here.</p>'
        . '<a href="villas/#top">V</a><a href="/x" rel="nofollow">N</a><a href="tel:123">T</a></body></html>';
    $p = Extractor::extract($html, 'https://example.ae/page');
    T::same('OG Title', $p['title']);
    T::same('OG desc', $p['description']);
    T::same(null, $p['lang']);
    T::true($p['noindex']);
    T::same('https://example.ae/en/villas/', $p['canonical']);
    T::same(['https://example.ae/en/villas/'], $p['links']);
    $empty = Extractor::extract('', SITE . '/');
    T::same([], $empty['chunks']);
});

// ------------------------------------------------------------------ Crawler

T::test('crawl: indexes the site, skips noise, never leaves the site', function () {
    $t = crawl_site();
    [$c, $index, $db] = crawler_for($t);
    $s = $c->start();
    T::same(1, $s['sitemaps'] >= 2 ? 1 : 0, 'read the sitemap index and the url set');
    $r = crawl_all($c);
    T::true($r['done']);

    $urls = indexed_urls($db);
    foreach (['/', '/about/', '/ar/', '/villa-123/', '/contact/', '/canonical-target/', '/sitemap-only/'] as $path) {
        T::true(in_array(SITE . $path, $urls, true), $path . ' indexed');
    }
    foreach (['/hidden/', '/dup', '/moved', '/go-away', '/private/secret'] as $path) {
        T::false(in_array(SITE . $path, $urls, true), $path . ' not indexed');
    }
    T::same(7, count($urls));

    foreach ($t->fetched as $f) {
        T::true(str_starts_with($f, SITE . '/'), 'fetched off-site: ' . $f);
        T::notContains('/private/', $f, 'disallowed by robots.txt');
        T::notContains('/wp-admin', $f);
        T::notContains('.pdf', $f);
        T::notContains('/cart/', $f);
        T::notContains('/tag/', $f);
        T::notContains('.gz', $f);
        T::notContains('utm_', $f);
    }
    T::same(1, count(array_keys($t->fetched, SITE . '/about/')), 'one fetch per page, even when also reached by a redirect');

    $st = $c->status();
    T::same('finished', $st['state']);
    T::same(0, $st['queued']);
    T::true($st['skipped'] >= 4);
});

T::test('crawl: search finds the right page in English and Arabic', function () {
    [$c, $index] = crawler_for(crawl_site());
    crawl_all($c);
    $en = $index->search('price of the Palm Jumeirah villa');
    T::true($en !== []);
    T::same(SITE . '/villa-123/', $en[0]->url);
    T::contains('6,200,000 AED', implode(' ', array_map(static fn ($i) => $i->text, $en)));
    $ar = $index->search('وكالة عقارية في دبي مارينا');
    T::true($ar !== []);
    T::same(SITE . '/ar/', $ar[0]->url);
    T::contains('دبي مارينا', $ar[0]->text);
});

T::test('crawl: max_pages caps the queue and the fetches', function () {
    $t = crawl_site();
    [$c, , $db] = crawler_for($t, ['max_pages' => 3]);
    crawl_all($c);
    T::true((int) $db->value('SELECT COUNT(*) FROM {crawl_queue}') <= 4, 'queue capped (one canonical may replace a page)');
    $pages = array_filter($t->fetched, static fn ($u) => !str_ends_with($u, '.xml') && !str_ends_with($u, 'robots.txt'));
    T::true(count($pages) <= 4, 'fetched ' . count($pages) . ' pages');
    T::true(count(indexed_urls($db)) <= 3);
});

T::test('crawl: max_depth 0 only crawls the seed and sitemap pages are not followed further', function () {
    $t = crawl_site();
    unset($t->pages[SITE . '/robots.txt'], $t->pages[SITE . '/sitemap_index.xml']);
    [$c, , $db] = crawler_for($t, ['max_depth' => 0]);
    crawl_all($c);
    T::same([SITE . '/'], indexed_urls($db));
});

T::test('crawl: a zero budget makes partial progress and repeated steps finish', function () {
    $t = crawl_site();
    [$c, , $db] = crawler_for($t);
    $c->start();
    $first = $c->step(0);
    T::same(1, $first['processed']);
    T::false($first['done']);
    T::true($first['queued'] > 0);
    $steps = 1;
    do {
        $r = $c->step(0);
        $steps++;
    } while (!$r['done'] && $steps < 100);
    T::true($r['done']);
    T::true($steps > 5);
    T::same(7, count(indexed_urls($db)));
});

T::test('crawl: errors are retried once on a later step', function () {
    $t = crawl_site();
    $t->page(SITE . '/about/', 'oops', 503);
    [$c, , $db] = crawler_for($t);
    crawl_all($c);
    T::same(2, count(array_keys($t->fetched, SITE . '/about/')), 'one retry');
    T::same('error', $db->value('SELECT status FROM {crawl_queue} WHERE url = ?', [SITE . '/about/']));
    T::same('HTTP 503', $db->value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE . '/about/']));
});

T::test('re-crawl: pages that disappear are removed from the index', function () {
    $t = crawl_site();
    [$c, $index, $db] = crawler_for($t);
    crawl_all($c);
    T::true(in_array(SITE . '/villa-123/', indexed_urls($db), true));
    T::true(in_array(SITE . '/sitemap-only/', indexed_urls($db), true));

    // The villa now returns 404; the sitemap-only page is no longer listed anywhere
    unset($t->pages[SITE . '/villa-123/']);
    $t->pages[SITE . '/page-sitemap.xml']['body'] = str_replace('<url><loc>' . SITE . '/sitemap-only/</loc></url>', '', $t->pages[SITE . '/page-sitemap.xml']['body']);
    crawl_all($c);
    $urls = indexed_urls($db);
    T::false(in_array(SITE . '/villa-123/', $urls, true), '404 removed');
    T::false(in_array(SITE . '/sitemap-only/', $urls, true), 'unlisted page removed');
    T::true(in_array(SITE . '/about/', $urls, true));
    foreach ($index->search('Palm Jumeirah villa price') as $item) {
        T::true($item->url !== SITE . '/villa-123/', 'villa chunks gone');
    }
});

T::test('crawl: step before start does nothing and keeps the index', function () {
    $t = crawl_site();
    [$c, $index, $db] = crawler_for($t);
    $index->put(SITE . '/kept', 'Kept', 'en', [['heading' => '', 'text' => 'kept page text']]);
    $r = $c->step(0);
    T::true($r['done']);
    T::same(0, $r['processed']);
    T::same([], $t->fetched);
    T::same([SITE . '/kept'], indexed_urls($db));
});

T::test('crawl: the www twin is the same site, other hosts are rejected', function () {
    $t = new FakeTransport();
    $t->page(SITE . '/', crawl_page('Home', '<main><p>Home page text for the twin host test case.</p><a href="https://www.example.ae/twin/">Twin</a></main>'));
    $t->page(SITE . '/twin/', crawl_page('Twin', '<main><p>Reached through the www twin of the site host.</p></main>'));
    [$c, , $db] = crawler_for($t, ['site_url' => 'https://example.ae']);
    crawl_all($c);
    T::true(in_array(SITE . '/twin/', indexed_urls($db), true));
    T::throws(fn () => new Crawler($db, new Index($db), $t, ['site_url' => 'file:///etc/passwd']), InvalidArgumentException::class);
});

T::test('extractor keeps a space between visual-line spans and at <br>', function () {
    $r = Extractor::extract('<html><body><main><h2><span><span>Process first,</span></span><span><span><em>then software</em></span></span></h2><p>Line one<br>line two and <b>bold</b>, done.</p></main></body></html>', SITE . '/');
    T::same('Process first, then software', $r['chunks'][0]['heading']);
    T::contains('Line one line two and bold, done.', $r['chunks'][0]['text']);
});

T::test('crawl: a page the host indexes itself is left to the host', function () {
    [$crawler, $index, $db] = crawler_for(crawl_site());
    $index->put(SITE . '/about/', 'About (from the host)', 'en', [['heading' => '', 'text' => 'The host keeps this page up to date itself.']], 'site');
    crawl_all($crawler);
    $row = $db->one('SELECT source, title FROM {documents} WHERE url = ?', [SITE . '/about/']);
    T::same('site', $row['source']);
    T::same('About (from the host)', $row['title']);
    T::same('indexed by host', (string) $db->value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE . '/about/']));
});

T::test('X-Robots-Tag: noindex and none, for every bot or for yuzubot only', function () {
    foreach (['noindex', 'NoIndex, nofollow', 'none', 'yuzubot: noindex', 'YuzuBot: none', 'googlebot: nofollow, yuzubot: noindex',
        "googlebot: noindex\nnoindex", 'unavailable_after: 25 Jun 2030 15:00:00 PST, noindex'] as $value) {
        T::true(Crawler::headerNoindex($value), $value);
    }
    foreach (['', 'nofollow', 'all', 'index, follow', 'googlebot: noindex', 'googlebot: noindex, nofollow', 'otherbot: none',
        'max-snippet: 50, noarchive', 'noindexing'] as $value) {
        T::false(Crawler::headerNoindex($value), $value);
    }
});

T::test('crawl: pages sent with X-Robots-Tag noindex are skipped and removed from the index', function () {
    $t = new FakeTransport();
    $html = static fn (string $title) => crawl_page($title, '<main><p>Plenty of page text for the ' . $title . ' page of this crawl test.</p>'
        . '<a href="/header-noindex/">a</a> <a href="/header-bot/">b</a> <a href="/header-none/">c</a> <a href="/header-other/">d</a></main>');
    $t->page(SITE . '/', $html('Home'));
    $t->page(SITE . '/header-noindex/', $html('Header noindex'), 200, ['content-type' => 'text/html', 'X-Robots-Tag' => 'noindex, nofollow']);
    $t->page(SITE . '/header-bot/', $html('Header bot'), 200, ['content-type' => 'text/html', 'x-robots-tag' => 'yuzubot: noindex']);
    $t->page(SITE . '/header-none/', $html('Header none'), 200, ['content-type' => 'text/html', 'x-robots-tag' => 'none']);
    $t->page(SITE . '/header-other/', $html('Header other'), 200, ['content-type' => 'text/html', 'x-robots-tag' => 'googlebot: noindex']);
    [$c, $index, $db] = crawler_for($t);
    $index->put(SITE . '/header-noindex/', 'Old copy', 'en', [['heading' => '', 'text' => 'Indexed before the site added the header.']]);
    crawl_all($c);
    T::same([SITE . '/', SITE . '/header-other/'], indexed_urls($db));
    foreach (['/header-noindex/', '/header-bot/', '/header-none/'] as $path) {
        T::same('noindex', (string) $db->value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE . $path]), $path);
    }
});

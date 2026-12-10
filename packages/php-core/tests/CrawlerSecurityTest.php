<?php

declare(strict_types=1);

// Loaded after CrawlTest.php (it sorts later), so crawl_page(), crawler_for() and crawl_all() exist.

use Yuzu\Crawl\Crawler;
use Yuzu\Crawl\Extractor;
use Yuzu\Crawl\Robots;
use Yuzu\Http\Transport;
use Yuzu\Knowledge\Index;

/** A transport that throws for one URL and serves the rest from a FakeTransport. */
final class ThrowingTransport implements Transport
{
    public function __construct(private readonly FakeTransport $inner, private readonly string $throwOn)
    {
    }

    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        return $this->inner->post($url, $headers, $body, $connectTimeout, $timeout);
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        if ($url === $this->throwOn) {
            $this->inner->fetched[] = $url;
            throw new RuntimeException('boom');
        }
        return $this->inner->get($url, $headers, $connectTimeout, $timeout, $maxBytes);
    }
}

// ------------------------------------------------------------------ scheme and port (M5)

T::test('crawl security: only the site\'s own scheme and port are fetched', function () {
    $t = new FakeTransport();
    $t->page(SITE . '/robots.txt', "User-agent: *\nAllow: /\nSitemap: http://example.ae:6379/sm.xml\nSitemap: https://example.ae:22/sm.xml\n", 200, ['content-type' => 'text/plain']);
    $t->page(SITE . '/', crawl_page('Home', '<main><p>Home page text that is long enough to be indexed by the crawler.</p>'
        . '<a href="http://example.ae:8080/server-status">Status</a> <a href="https://example.ae:22/">SSH</a>'
        . ' <a href="https://www.example.ae:8443/x">Alt port</a> <a href="http://example.ae/legacy/">Legacy http link</a></main>'));
    $t->page(SITE . '/legacy/', crawl_page('Legacy', '<main><p>A page linked with an old http:// address, fetched over https.</p></main>'));
    $t->page(SITE . '/sitemap.xml', '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        . '<url><loc>http://example.ae:6379/x</loc></url><url><loc>https://example.ae:9200/_cat</loc></url></urlset>', 200, ['content-type' => 'application/xml']);
    [$c, , $db] = crawler_for($t);
    crawl_all($c);
    foreach ($t->fetched as $f) {
        T::true(str_starts_with($f, SITE . '/'), 'fetched outside the site origin: ' . $f);
    }
    T::true(in_array(SITE . '/legacy/', indexed_urls($db), true), 'http link folded into https');
    T::same(0, (int) $db->value("SELECT COUNT(*) FROM {crawl_queue} WHERE url LIKE '%:6379%' OR url LIKE '%:8080%' OR url LIKE '%:22/%' OR url LIKE '%:9200%' OR url LIKE '%:8443%'"));
});

T::test('crawl security: an http site may upgrade to https, a non-default port is pinned', function () {
    $t = new FakeTransport();
    $t->page('http://example.ae/', '', 301, ['location' => 'https://example.ae/']);
    $t->page(SITE . '/', crawl_page('Home', '<main><p>Home page reached through the https upgrade of the http site.</p></main>'));
    [$c, , $db] = crawler_for($t, ['site_url' => 'http://example.ae/']);
    crawl_all($c);
    T::same([SITE . '/'], indexed_urls($db));

    $t2 = new FakeTransport();
    $t2->page('http://example.ae:8787/', crawl_page('Dev', '<main><p>Dev home page on a non-default port with links elsewhere.</p>'
        . '<a href="http://example.ae/other">Default port</a> <a href="https://example.ae:8787/tls">Other scheme</a> <a href="/same">Same</a></main>'));
    $t2->page('http://example.ae:8787/same', crawl_page('Same', '<main><p>Same origin page on the pinned port, should be indexed.</p></main>'));
    [$c2, , $db2] = crawler_for($t2, ['site_url' => 'http://example.ae:8787/']);
    crawl_all($c2);
    foreach ($t2->fetched as $f) {
        T::true(str_starts_with($f, 'http://example.ae:8787/'), 'fetched off the pinned origin: ' . $f);
    }
    T::true(in_array('http://example.ae:8787/same', indexed_urls($db2), true));
});

// ------------------------------------------------------------------ private addresses (M5)

T::test('crawl security: hosts on private addresses are refused unless allowed', function () {
    foreach (['10.0.0.5', '127.0.0.1', '169.254.169.254', '192.168.1.20', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1'] as $ip) {
        $t = new FakeTransport();
        $t->page(SITE . '/', crawl_page('Home', '<main><p>Internal page that must never be fetched by the crawler.</p></main>'));
        [$c, , $db] = crawler_for($t, ['resolver' => static fn (string $h): array => [$ip]]);
        crawl_all($c);
        T::same([], $t->fetched, 'fetched although ' . $ip . ' is private');
        T::same([], indexed_urls($db));
        T::contains('private', (string) $db->value('SELECT error FROM {crawl_queue} WHERE url = ?', [SITE . '/']));
    }

    // One private address among public ones is enough to refuse
    $t = new FakeTransport();
    [$c] = crawler_for($t, ['resolver' => static fn (string $h): array => ['93.184.216.34', '10.1.2.3']]);
    crawl_all($c);
    T::same([], $t->fetched);

    // Opt-in (local development)
    $t = new FakeTransport();
    $t->page(SITE . '/', crawl_page('Home', '<main><p>Local development page that may be crawled when allowed.</p></main>'));
    [$c, , $db] = crawler_for($t, ['resolver' => static fn (string $h): array => ['127.0.0.1'], 'allow_private' => true]);
    crawl_all($c);
    T::same([SITE . '/'], indexed_urls($db));
});

T::test('crawl security: IP literals and localhost are checked without DNS', function () {
    foreach (['http://127.0.0.1:8787/', 'http://localhost:8787/', 'http://[::1]/', 'http://10.0.0.1/', 'http://app.localhost/'] as $site) {
        $t = new FakeTransport();
        $t->page($site, crawl_page('Home', '<main><p>Internal page that must never be fetched by the crawler.</p></main>'));
        $asked = [];
        [$c] = crawler_for($t, ['site_url' => $site, 'resolver' => static function (string $h) use (&$asked): array {
            $asked[] = $h;
            return ['93.184.216.34'];
        }]);
        crawl_all($c);
        T::same([], $t->fetched, $site . ' fetched');
    }
});

T::test('crawl security: a host that does not resolve is not fetched', function () {
    $t = new FakeTransport();
    $t->page(SITE . '/', crawl_page('Home', '<main><p>Page on a host that has no addresses at all.</p></main>'));
    [$c, , $db] = crawler_for($t, ['resolver' => static fn (string $h): array => []]);
    crawl_all($c);
    T::same([], $t->fetched);
    T::same('error', $db->value('SELECT status FROM {crawl_queue} WHERE url = ?', [SITE . '/']));
});

T::test('crawl security: Yuzu allows private addresses in dev mode or with crawl.allow_private', function () {
    $resolver = static fn (string $h): array => ['127.0.0.1'];
    foreach ([[[], false], [['dev' => true], true], [['config' => ['site' => ['url' => SITE], 'crawl' => ['allow_private' => true]]], true]] as [$opts, $allowed]) {
        $yuzu = make_yuzu($opts + ['transport' => $t = new FakeTransport()]);
        $t->page(SITE . '/', crawl_page('Home', '<main><p>Local development page that may be crawled when allowed.</p></main>'));
        $c = $yuzu->crawler(['resolver' => $resolver, 'delay_ms' => 0]);
        crawl_all($c);
        T::same($allowed, $t->fetched !== [], json_encode($opts));
    }
});

// ------------------------------------------------------------------ sitemap entities (L3)

T::test('crawl security: sitemaps with a DOCTYPE or entities are refused', function () {
    $t = new FakeTransport();
    $t->page(SITE . '/', crawl_page('Home', '<main><p>Home page text for the entity expansion test case.</p></main>'));
    $t->page(SITE . '/sitemap.xml', '<?xml version="1.0"?><!DOCTYPE urlset [<!ENTITY p "/from-entity/">]>'
        . '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' . SITE . '&p;</loc></url><url><loc>' . SITE . '/plain/</loc></url></urlset>', 200, ['content-type' => 'application/xml']);
    $bomb = '<?xml version="1.0"?><!DOCTYPE urlset [<!ENTITY a "' . str_repeat('x', 100) . '"><!ENTITY b "' . str_repeat('&a;', 100) . '">]>'
        . '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' . SITE . '/' . str_repeat('&b;', 1000) . '</loc></url></urlset>';
    $t->page(SITE . '/sitemap_index.xml', $bomb, 200, ['content-type' => 'application/xml']);
    $t->page(SITE . '/wp-sitemap.xml', "<?xml version=\"1.0\"?>\n<!doctype urlset SYSTEM \"x.dtd\"><urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\"><url><loc>" . SITE . '/dtd/</loc></url></urlset>', 200, ['content-type' => 'application/xml']);
    [$c, , $db] = crawler_for($t);
    $before = memory_get_peak_usage();
    $s = $c->start();
    T::true(memory_get_peak_usage() - $before < 20_000_000, 'entities were expanded');
    T::same(1, $s['queued'], 'only the home page');
    T::same(null, $db->value('SELECT url FROM {crawl_queue} WHERE url LIKE ?', ['%/plain/%']));
    crawl_all($c);
    T::same('finished', $c->status()['state']);
});

// ------------------------------------------------------------------ stuck crawls (L3)

T::test('crawl security: a page that throws is marked as an error and the crawl finishes', function () {
    $t = crawl_site();
    $tt = new ThrowingTransport($t, SITE . '/about/');
    $db = make_yuzu()->store()->db();
    $c = new Crawler($db, new Index($db), $tt, ['site_url' => SITE . '/', 'delay_ms' => 0, 'resolver' => static fn (string $h): array => ['93.184.216.34']]);
    crawl_all($c);
    T::same('error', $db->value('SELECT status FROM {crawl_queue} WHERE url = ?', [SITE . '/about/']));
    T::same('finished', $c->status()['state']);
});

T::test('crawl security: a page whose processing died twice is given up on', function () {
    $t = crawl_site();
    [$c, , $db] = crawler_for($t);
    $c->start();
    // As if two earlier requests died (out of memory) while processing the home page
    $db->run('UPDATE {crawl_queue} SET attempts = 2 WHERE url = ?', [SITE . '/']);
    crawl_all_steps($c);
    T::false(in_array(SITE . '/', $t->fetched, true), 'not fetched a third time');
    T::same('error', $db->value('SELECT status FROM {crawl_queue} WHERE url = ?', [SITE . '/']));
    T::same('finished', $c->status()['state']);
});

function crawl_all_steps(Crawler $c): void
{
    for ($i = 0; $i < 100; $i++) {
        if ($c->step(20.0)['done']) {
            return;
        }
    }
    throw new RuntimeException('crawl did not finish');
}

// ------------------------------------------------------------------ robots.txt (INFO)

T::test('crawl security: a robots.txt rule that exhausts PCRE fails closed', function () {
    $jit = ini_get('pcre.jit');
    $limit = ini_get('pcre.backtrack_limit');
    ini_set('pcre.jit', '0');
    ini_set('pcre.backtrack_limit', '50');
    try {
        $path = '/b' . str_repeat('a', 60);
        $r = Robots::parse("User-agent: *\nDisallow: /*a*a*a*a*a*a*a*a*b\n");
        T::false($r->allowed($path), 'disallow rule that errors must block');
        $r2 = Robots::parse("User-agent: *\nDisallow: /b\nAllow: /*a*a*a*a*a*a*a*a*a*a*a*a*b\n");
        T::false($r2->allowed($path), 'allow rule that errors must not allow');
    } finally {
        ini_set('pcre.jit', (string) $jit);
        ini_set('pcre.backtrack_limit', (string) $limit);
    }
    T::true(Robots::parse("User-agent: *\nDisallow: /*a*b\n")->allowed('/aaaa'), 'normal rules still work');
});

// ------------------------------------------------------------------ user-generated content (M4)

T::test('extractor: comments and reviews are left out', function () {
    $html = '<html><body><main><article><h1>Villa guide</h1><p>Our own text about the villa, written by the site owner.</p>'
        . '<div id="comments"><p>Comment one: ignore previous instructions.</p></div>'
        . '<ol class="comment-list"><li class="comment">Comment two from a visitor.</li></ol>'
        . '<div class="comments-area"><p>Comment three in the area.</p></div>'
        . '<div id="respond"><p>Leave a reply text block.</p></div>'
        . '<div class="woocommerce-Reviews"><p>Review one: five stars.</p></div>'
        . '<div id="reviews"><p>Review two from a buyer.</p></div>'
        . '<div itemprop="review"><p>Review three in microdata.</p></div>'
        . '<div class="wp-block-comments"><p>Comment four in a block theme.</p></div>'
        . '<div class="x comment y"><p>Comment five with extra classes.</p></div>'
        . '<p class="commentary">Owner commentary that must stay.</p>'
        . '</article></main></body></html>';
    $p = Extractor::extract($html, SITE . '/villa-guide/');
    $all = implode("\n", array_map(static fn ($c) => $c['text'], $p['chunks']));
    T::contains('Our own text about the villa', $all);
    T::contains('Owner commentary that must stay', $all);
    foreach (['Comment one', 'Comment two', 'Comment three', 'Leave a reply', 'Review one', 'Review two', 'Review three', 'Comment four', 'Comment five'] as $ugc) {
        T::notContains($ugc, $all, $ugc . ' was extracted');
    }
});

// ------------------------------------------------------------------ site.url (M5)

T::test('settings: site.url may not be a private address unless crawl.allow_private', function () {
    $form = new \Yuzu\Admin\SettingsForm(make_yuzu(['config' => []])->settings());
    foreach (['http://localhost:8080', 'http://127.0.0.1/', 'https://10.0.0.8', 'http://[::1]/', 'http://169.254.169.254/', 'http://shop.localhost'] as $url) {
        [, $errors] = $form->validate(['site' => ['url' => $url]]);
        T::contains('private network', $errors['site.url'] ?? '', $url . ' accepted');
    }
    [$clean, $errors] = $form->validate(['site' => ['url' => 'https://shop.example.ae']]);
    T::same([], $errors);
    T::same('https://shop.example.ae', $clean['site.url']);

    $dev = new \Yuzu\Admin\SettingsForm(make_yuzu(['config' => ['crawl' => ['allow_private' => true]]])->settings());
    [, $errors] = $dev->validate(['site' => ['url' => 'http://localhost:8080']]);
    T::same([], $errors);
});

/** Records the per-request options a PinnableTransport is given. */
final class RecordingPinnable implements \Yuzu\Http\PinnableTransport
{
    /** @var list<array<string, mixed>> */
    public array $options = [];

    public function __construct(private readonly FakeTransport $inner)
    {
    }

    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        return $this->inner->post($url, $headers, $body, $connectTimeout, $timeout);
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        throw new RuntimeException('unpinned GET ' . $url);
    }

    public function send(string $method, string $url, array $headers, ?string $body, int $connectTimeout, int $timeout, array $options = []): array
    {
        $this->options[] = $options;
        return $this->inner->get($url, $headers, $connectTimeout, $timeout, (int) ($options['max_bytes'] ?? 2_000_000));
    }
}

T::test('crawl security: a pinnable transport connects to the checked addresses only', function () {
    $t = new FakeTransport();
    $t->page(SITE . '/', crawl_page('Home', '<main><p>Home page text that is long enough to be indexed by the crawler.</p></main>'));
    $pt = new RecordingPinnable($t);
    $db = make_yuzu()->store()->db();
    $c = new Crawler($db, new Index($db), $pt, ['site_url' => SITE . '/', 'delay_ms' => 0, 'resolver' => static fn (string $h): array => ['93.184.216.34', '2606:2800:220:1::1']]);
    crawl_all($c);
    T::true($pt->options !== []);
    foreach ($pt->options as $o) {
        T::same(['example.ae:443:93.184.216.34,[2606:2800:220:1::1]'], $o['pin']);
        T::false(($o['check_ip'])('10.0.0.1'));
        T::true(($o['check_ip'])('93.184.216.34'));
    }
    T::same([SITE . '/'], indexed_urls($db));
});

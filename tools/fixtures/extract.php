<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/extract.json from the PHP core's Crawl\Extractor over the pages in
 * spec/fixtures/extract/*.html (spec/v0.3.md 10.2 and 21.3).
 *   php tools/fixtures/extract.php           write spec/fixtures/extract.json
 *   php tools/fixtures/extract.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 *
 * Pages are read as bytes (some are Windows-1252 or Latin-1 on purpose) and passed to
 * Extractor::extract() unchanged. They avoid what libxml2 and htmlparser2 tokenize differently
 * (spec/v0.3.md 23): HTML5-only entities, markup inside <title>, "</" inside scripts.
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Crawl\Extractor;

$root = dirname(__DIR__, 2);
$cases = [
    ['wordpress-article.html', 'https://acme.ae/blog/choosing-a-villa/'],
    ['woo-product.html', 'https://acme.ae/product/arabica-1kg/'],
    ['listing-en.html', 'https://acme.ae/listing/villa-4br-ranches/'],
    ['listing-ar.html', 'https://acme.ae/ar/listing/villa-4br-ranches/'],
    ['links.html', 'https://acme.ae/en/page.html?x=1'],
    ['robots-noindex.html', 'https://acme.ae/private/'],
    ['robots-yuzubot.html', 'https://acme.ae/yuzu-only/'],
    ['canonical.html', 'https://acme.ae/villas/page/2/'],
    ['title-emdash.html', 'https://acme.ae/downtown/'],
    ['title-dot.html', 'https://acme.ae/off-plan/'],
    ['title-fallback.html', 'https://acme.ae/fallback/'],
    ['long.html', 'https://acme.ae/guide/'],
    ['lists-tables.html', 'https://acme.ae/services/'],
    ['entities.html', 'https://acme.ae/fr/menu/'],
    ['jsonld-broken.html', 'https://acme.ae/restaurant/'],
    ['empty.html', 'https://acme.ae/empty/'],
    ['main-root.html', 'https://acme.ae/main/'],
    ['article-root.html', 'https://acme.ae/article/'],
    ['div-root.html', 'https://acme.ae/div/'],
    ['headings-only.html', 'https://acme.ae/headings/'],
    ['tiny-chunks.html', 'https://acme.ae/tiny/'],
    ['cp1252.html', 'https://acme.ae/cp1252/'],
    ['latin1-undeclared.html', 'https://acme.ae/latin1/'],
    ['iso-8859-1.html', 'https://acme.ae/iso/'],
    ['bom.html', 'https://acme.ae/bom/'],
];

$data = ['$comment' => 'Crawl\Extractor cases (spec/v0.3.md 21.3): each file in spec/fixtures/extract/ read as bytes, generated from the PHP core by tools/fixtures/extract.php. Do not edit by hand.', 'cases' => []];
foreach ($cases as [$file, $url]) {
    $html = (string) file_get_contents("$root/spec/fixtures/extract/$file");
    $data['cases'][] = ['file' => $file, 'url' => $url, 'expected' => Extractor::extract($html, $url)];
}

$json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents($root . '/spec/fixtures/extract.json', $json);
    echo "Wrote spec/fixtures/extract.json\n";
}

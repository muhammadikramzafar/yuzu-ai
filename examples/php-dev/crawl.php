<?php

declare(strict_types=1);

/*
 * Crawl a website into the dev database, then chat about it on the dev server.
 *
 *   php examples/php-dev/crawl.php https://example.com [max_pages]
 *
 * Only crawl sites you own or have permission to crawl.
 */

require __DIR__ . '/bootstrap.php';

$url = $argv[1] ?? '';
if (!preg_match('~^https?://~', $url)) {
    fwrite(STDERR, "Usage: php examples/php-dev/crawl.php https://example.com [max_pages]\n");
    exit(1);
}
$max = (int) ($argv[2] ?? 50);

$yuzu = dev_yuzu(['site' => ['url' => $url]]);
$crawler = $yuzu->crawler(['max_pages' => $max]);

$start = $crawler->start();
echo "Queued {$start['queued']} URLs (" . count((array) ($start['sitemaps'] ?? [])) . " sitemaps)\n";

$totals = ['processed' => 0, 'indexed' => 0, 'errors' => 0, 'skipped' => 0];
do {
    $step = $crawler->step(10.0);
    foreach ($totals as $k => $v) {
        $totals[$k] = $v + (int) $step[$k];
    }
    echo sprintf("  processed %d, indexed %d, errors %d, skipped %d, still queued %d\n", $totals['processed'], $totals['indexed'], $totals['errors'], $totals['skipped'], $step['queued']);
} while (!$step['done']);

$stats = $yuzu->index()->stats();
echo "\nIndex: {$stats['documents']} pages, {$stats['chunks']} chunks, languages " . json_encode($stats['languages']) . "\n";
echo "Remember to set site.url to $url in config.local.php so link chips point at the real site.\n";

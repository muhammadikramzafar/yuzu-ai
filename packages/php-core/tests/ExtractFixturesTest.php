<?php

declare(strict_types=1);

use Yuzu\Crawl\Extractor;

/** spec/fixtures/extract.json (spec/v0.3.md 21.3): Extractor output for each page in spec/fixtures/extract/. */
T::test('extract.json: every page extracts as recorded', function () {
    $root = dirname(__DIR__, 3) . '/spec/fixtures';
    $data = json_decode((string) file_get_contents("$root/extract.json"), true);
    foreach ($data['cases'] as $c) {
        T::same($c['expected'], Extractor::extract((string) file_get_contents("$root/extract/{$c['file']}"), $c['url']), $c['file']);
    }
});

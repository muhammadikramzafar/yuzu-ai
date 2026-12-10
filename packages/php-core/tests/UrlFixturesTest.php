<?php

declare(strict_types=1);

use Yuzu\Crawl\Robots;
use Yuzu\Crawl\Url;
use Yuzu\Support\Text;

/** spec/fixtures/url.json (spec/v0.3.md 21.4): the cases the Node core's Url, Robots and parse_url ports are tested with. */
function url_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/url.json'), true);
}

T::test('url.json: parse_url, resolve, normalize', function () {
    foreach (url_fixtures()['parse_url'] as $c) {
        T::same($c['parts'], parse_url($c['url']), json_encode($c['url']));
    }
    foreach (url_fixtures()['resolve'] as $c) {
        T::same($c['url'], Url::resolve($c['base'], $c['href']), json_encode([$c['base'], $c['href']]));
    }
    foreach (url_fixtures()['normalize'] as $c) {
        T::same($c['normalized'], Url::normalize($c['url'], $c['keep_query']), json_encode($c));
    }
});

T::test('url.json: host, pathAndQuery, origin, twin, robots', function () {
    foreach (url_fixtures()['host'] as $c) {
        T::same($c['host'], Url::host($c['url']), $c['url']);
    }
    foreach (url_fixtures()['path_and_query'] as $c) {
        T::same($c['path'], Url::pathAndQuery($c['url']), $c['url']);
    }
    foreach (url_fixtures()['origin'] as $c) {
        T::same($c['origin'], Text::origin($c['url']), $c['url']);
    }
    foreach (url_fixtures()['twin'] as $c) {
        T::same($c['twin'], Url::twin($c['host']), $c['host']);
    }
    foreach (url_fixtures()['robots'] as $f) {
        $r = Robots::parse($f['robots_txt']);
        T::same($f['sitemaps'], $r->sitemaps());
        foreach ($f['allowed'] as $p) {
            T::same($p['allowed'], $r->allowed($p['path']), json_encode([$f['robots_txt'], $p['path']]));
        }
    }
});

<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/url.json from the PHP core's Crawl\Url, Crawl\Robots, Support\Text::origin
 * and parse_url() itself (spec/v0.3.md 21.4).
 *   php tools/fixtures/url.php           write spec/fixtures/url.json
 *   php tools/fixtures/url.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Crawl\Robots;
use Yuzu\Crawl\Url;
use Yuzu\Support\Text;

$base = 'https://example.ae/a/b/page.html?x=1#top';
$resolve = [
    [$base, 'c'], [$base, './c'], [$base, '../c'], [$base, '../../../../c'], [$base, '/c'], [$base, '//cdn.example/x'],
    [$base, '?q=2'], [$base, '#frag'], [$base, ''], [$base, '   '], [$base, 'mailto:a@b.ae'], [$base, 'javascript:void(0)'],
    [$base, 'data:text/html,hi'], [$base, 'tel:+971'], [$base, 'HTTP://Other.AE/x'], [$base, 'https://other.ae'],
    [$base, 'ftp://example.ae/f'], [$base, 'my page.html'], [$base, "li\nne\t.html"], [$base, '..\\x'], [$base, 'a\\b'],
    [$base, 'c?d#e'], [$base, './'], [$base, '..'], [$base, '.'], [$base, 'x/./y/../z'], [$base, 'фото.html'],
    ['https://example.ae', 'x'], ['https://example.ae:8443/a/', 'b'], ['https://user:pw@example.ae/a/', 'b'],
    ['https://пример.рф/a/', 'b'], ['http://[2001:db8::1]:8080/a', 'b'], ['not a url', 'x'], ['https://example.ae/a', '//'],
    ['https://example.ae/a', '///x'], ['https://example.ae/a', 'https:x'], ['https://example.ae/a?q', '#'],
    ['https://example.ae/a', ' /spaced '], ['https://example.ae/a/b', '%2e%2e/c'], ['https://example.ae/a/b', '1:x'],
];
$normalize = [
    ['HTTPS://Example.AE:443/a/./x/../b/#frag', false], ['https://example.ae', false], ['https://example.ae/p?utm_source=x&id=2', false],
    ['https://example.ae/p?utm_source=x&id=2&gclid=1&ref=t', true], ['http://example.ae:8080/my page', false], ['ftp://example.ae/', false],
    ['http://example.ae:80/', false], ['https://example.ae:80/', false], ['http://example.ae:443/', false], ['https://example.ae./x', false],
    ['https://user:pw@example.ae/x', false], ['https://exa_mple.ae/', false], ['https://пример.рф/', false], ['https://[::1]:8080/', false],
    ['https://example.ae/a/', false], ['https://example.ae/a', false], ['https://example.ae/?', true], ['https://example.ae/?&&a=1&', true],
    ['https://example.ae/?UTM_Campaign=x&b=2', true], ['https://example.ae/?%75tm_source=x&b=2', true], ['https://example.ae/?fbclid&x', true],
    ['https://example.ae/?a=b c', true], ['https://example.ae/../x', false], ['https://example.ae/a/..', false], ['  https://example.ae/t  ', false],
    ['https://example.ae:99999/', false], ['//example.ae/x', false], ['example.ae/x', false], ['https://EXAMPLE.ae/Path', false],
    ['https://example.ae/a/b/./', false], ['https://example.ae/?ref=1', true], ['https://example.ae/#f', true],
];
$parse = [
    'https://user:pw@Example.AE:8443/p/a?q=1&r[]=2#frag', 'http://example.ae', '//example.ae/x', 'example.ae:8080', 'example.ae:8080/x',
    'mailto:a@b.ae', 'https:example.ae', 'https:/example.ae', 'https:///path', 'https://', 'http://x.com:65535', 'http://x.com:65536',
    'http://x.com:123456', 'http://x.com:', 'http://x.com:0', 'http://x.com:+80', 'http://x.com: 80', 'http://[::1]:8080/', 'http://[::1',
    'file:///etc/passwd', 'file:///c:/dir/f.txt', '/relative/path?x#y', 'x?', 'x#', '?only', '#only', '', ':80', 'a:65535', 'a:1234567',
    'http://a@b@c.ae/', 'http://u:p:q@h/', "http://ex\tample.ae/\x01x", 'http://host/パス?ク=1#フ', 'http://éxample.ae/', 'http://x.ae:1é/',
    'http://x.ae:é/', 'http://x.ae/a:b', 'javascript:alert(1)', 'http:/\\x.ae', 'http://x.ae?a', 'http://x.ae#f', '1http://x', 'h_t://x',
];
$origins = ['https://Example.ae/path?x=1', 'http://localhost:8080', 'https://x.com:443', 'http://x.com:80', 'https://x.com:80',
    'HTTPS://EXAMPLE.AE', ' https://example.ae ', 'https://[2001:db8::1]:8443/', 'ftp://example.ae', 'https://', 'example.ae', 'https://a@b.ae:81'];
$hosts = ['example.ae', 'www.example.ae', 'www.', 'wwwexample.ae', 'WWW.example.ae', 'shop.example.ae', ''];
$robotFiles = [
    "User-agent: *\nDisallow: /private/\nAllow: /private/open\nDisallow: /*.pdf$\nDisallow: /*?sort=\n",
    "User-agent: *\nDisallow: /\n\nUser-agent: YuzuBot\nDisallow: /secret\nSitemap: https://example.ae/sm.xml\nSitemap: https://example.ae/sm.xml\n",
    "# comment\nUser-agent: Googlebot\nUser-agent: yuzu\nDisallow: /g # trailing\nAllow: /g/ok\n\nUser-agent: *\nDisallow:\nsitemap:   /rel.xml  \n",
    "User-agent: *\r\nDisallow: /a*b$\r\nDisallow: /%7Euser/\r\nAllow: /caf%C3%A9\r\nDisallow: /café\r\nDisallow: /**x**\r\n",
    "Disallow: /orphan\nUser-agent: other\nDisallow: /\nno colon line\nUser-agent: *\nAllow: /\nDisallow: /$\n",
];
$paths = ['/', '/private/x', '/private/open/page', '/files/a.pdf', '/files/a.pdf?x=1', '/shop?sort=price', '/about/', '/secret/x', '/g', '/g/ok/1',
    '/aXb', '/aXb/', '/ab', '/~user/x', '/%7euser/x', '/café', '/caf%C3%A9/x', '/xx', '/orphan', 'noslash', '', '/a%0Ab'];

$data = ['$comment' => 'Crawl\Url, Crawl\Robots, Text::origin and parse_url() cases (spec/v0.3.md 21.4), generated from the PHP core by tools/fixtures/url.php. Do not edit by hand.'];
$data['resolve'] = array_map(fn ($c) => ['base' => $c[0], 'href' => $c[1], 'url' => Url::resolve($c[0], $c[1])], $resolve);
$data['normalize'] = array_map(fn ($c) => ['url' => $c[0], 'keep_query' => $c[1], 'normalized' => Url::normalize($c[0], $c[1])], $normalize);
$data['parse_url'] = array_map(fn ($u) => ['url' => $u, 'parts' => parse_url($u)], $parse);
$data['host'] = array_map(fn ($u) => ['url' => $u, 'host' => Url::host($u)], $parse);
$data['path_and_query'] = array_map(fn ($u) => ['url' => $u, 'path' => Url::pathAndQuery($u)], $parse);
$data['origin'] = array_map(fn ($u) => ['url' => $u, 'origin' => Text::origin($u)], $origins);
$data['twin'] = array_map(fn ($h) => ['host' => $h, 'twin' => Url::twin($h)], $hosts);
$data['robots'] = array_map(function (string $txt) use ($paths) {
    $r = Robots::parse($txt);
    return ['robots_txt' => $txt, 'sitemaps' => $r->sitemaps(), 'allowed' => array_map(fn ($p) => ['path' => $p, 'allowed' => $r->allowed($p)], $paths)];
}, $robotFiles);

$json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__, 2) . '/spec/fixtures/url.json', $json);
    echo "Wrote spec/fixtures/url.json\n";
}

<?php

declare(strict_types=1);

use YuzuStandalone\App;

// App::request() and the visitor country of spec/v0.2.md 4.2 (config.php country_header / country).

function standalone_server(array $extra = []): void
{
    $_SERVER = $extra + [
        'REQUEST_METHOD' => 'POST',
        'REMOTE_ADDR' => '10.0.0.5',
        'HTTP_ORIGIN' => 'https://example.ae',
        'HTTP_CF_CONNECTING_IP' => '203.0.113.9',
        'CONTENT_TYPE' => 'application/json',
    ];
}

T::test('app request: route, headers and ip_header', function () {
    standalone_server();
    $r = App::request('/chat', ['page' => '2'], ['ip_header' => 'HTTP_CF_CONNECTING_IP']);
    T::same('POST', $r->method);
    T::same('/chat', $r->path);
    T::same(['page' => '2'], $r->query);
    T::same('https://example.ae', $r->header('origin'));
    T::same('application/json', $r->header('content-type'));
    T::same('203.0.113.9', $r->ip);
    T::same('10.0.0.5', App::request('/chat', [], [])->ip, 'no ip_header: REMOTE_ADDR');
});

T::test('app request: country_header', function () {
    standalone_server(['HTTP_CF_IPCOUNTRY' => 'ae']);
    T::same(null, App::country([]), 'not configured: unknown');
    T::false(App::countryConfigured([]));
    $config = ['country_header' => 'HTTP_CF_IPCOUNTRY'];
    T::true(App::countryConfigured($config));
    T::same('AE', App::country($config));
    standalone_server();
    T::same(null, App::country($config), 'header missing: unknown');
    foreach (['', 'GBR', 'T1', 'a e', '12'] as $bad) {
        standalone_server(['HTTP_CF_IPCOUNTRY' => $bad]);
        T::same(null, App::country($config), 'invalid ' . var_export($bad, true));
    }
    standalone_server(['HTTP_CF_IPCOUNTRY' => 'xx']);
    T::same('XX', App::country($config), 'two letters pass; the core treats XX as unknown');
});

T::test('app request: country callable wins and fails safe', function () {
    standalone_server(['HTTP_CF_IPCOUNTRY' => 'DE', 'HTTP_X_GEO' => 'sa']);
    $config = ['country_header' => 'HTTP_CF_IPCOUNTRY', 'country' => static fn (array $server) => $server['HTTP_X_GEO'] ?? null];
    T::same('SA', App::country($config), 'the callable wins over the header');
    T::same('AE', App::country(['country' => static fn () => 'ae']), 'a callable without parameters');
    T::same(null, App::country(['country' => static fn () => 971]), 'non-string');
    T::same(null, App::country(['country' => static function () {
        throw new RuntimeException('geo db missing');
    }]), 'a throwing callable is unknown, not a broken chat');
    T::same(null, App::country(['country' => 'strtoupper']), 'strings are not callables here');
    T::false(App::countryConfigured(['country' => 'AE']));
});

T::test('app yuzu: country option only when configured', function () {
    $base = ['secret' => TEST_SECRET, 'database' => ['sqlite' => ':memory:'], 'config' => ['site' => ['url' => 'https://example.ae']]];
    $options = static function (array $config): array {
        $yuzu = App::yuzu($config);
        $p = new ReflectionProperty($yuzu, 'options');
        return $p->getValue($yuzu);
    };
    T::false(array_key_exists('country', $options($base)), 'no source: Cloudflare (if trusted) stays possible');
    standalone_server(['HTTP_CF_IPCOUNTRY' => 'ae']);
    $o = $options($base + ['country_header' => 'HTTP_CF_IPCOUNTRY']);
    T::true(is_callable($o['country']));
    T::same('AE', $o['country'](App::request('/chat', [], [])));
});

T::test('app request: Request::$country (needs P1)', function () {
    if (!App::takesCountry()) {
        echo "\n  SKIP app request country: Yuzu\Http\Request has no \"country\" argument yet (P1)\n";
        return;
    }
    standalone_server(['HTTP_CF_IPCOUNTRY' => 'ae']);
    T::same('AE', App::request('/chat', [], ['country_header' => 'HTTP_CF_IPCOUNTRY'])->country);
    T::same(null, App::request('/chat', [], [])->country);
});

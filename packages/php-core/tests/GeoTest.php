<?php

declare(strict_types=1);

use Yuzu\Ai\Geo;
use Yuzu\Http\Request;
use Yuzu\Providers\Catalog;

function geo_request(array $headers = [], ?string $country = null): Request
{
    return new Request('POST', '/chat', $headers, '', '10.0.0.1', [], true, $country);
}

T::test('geo: normalise lowercase, and the routing.json normalise cases', function () {
    T::same('AE', Geo::normalise('ae'));
    T::same('DE', Geo::normalise(' de '));
    foreach (routing_fixtures()['normalise'] as $case) {
        T::same($case['out'], Geo::normalise($case['in']), var_export($case['in'], true));
    }
});

T::test('geo: XX/T1/ZZ unknown', function () {
    foreach (['XX', 'xx', 'T1', 't1', 'ZZ'] as $code) {
        T::same(null, Geo::normalise($code), $code);
        T::false(Geo::freeTierAllowed($code), $code);
    }
});

T::test('geo: invalid unknown', function () {
    foreach (['', ' ', 'A', 'ARE', '12', 'A1', 'Germany', 'ä', "A\nE"] as $code) {
        T::same(null, Geo::normalise($code), var_export($code, true));
        T::false(Geo::freeTierAllowed($code), var_export($code, true));
    }
});

T::test('geo: every RESTRICTED code restricted', function () {
    T::same(45, count(Geo::RESTRICTED), '27 EU + 7 outermost + 3 EEA + EU + 6 UK + CH');
    T::same(count(Geo::RESTRICTED), count(array_unique(Geo::RESTRICTED)), 'no duplicates');
    foreach (Geo::RESTRICTED as $code) {
        T::false(Geo::freeTierAllowed($code), $code);
        T::false(Geo::freeTierAllowed(strtolower($code)), $code);
    }
});

T::test('geo: RESTRICTED equals the catalog region groups (and Gemini\'s restriction)', function () {
    $expanded = [];
    foreach (Catalog::REGION_GROUPS as $codes) {
        foreach ($codes as $code) {
            $expanded[] = $code;
        }
    }
    $a = array_values(array_unique($expanded));
    $b = Geo::RESTRICTED;
    sort($a);
    sort($b);
    T::same($a, $b);
    $gemini = (new Catalog())->restrictedRegions('gemini');
    sort($gemini);
    T::same($b, $gemini, 'gemini restricted_regions expand to the same list');
});

T::test('geo: AE allowed, null not allowed, EU restricted; routing.json geo cases', function () {
    T::true(Geo::freeTierAllowed('AE'));
    T::true(Geo::freeTierAllowed('ae'));
    T::false(Geo::freeTierAllowed(null));
    T::false(Geo::freeTierAllowed('EU'));
    T::same('EU', Geo::normalise('eu'));
    foreach (routing_fixtures()['geo'] as $case) {
        T::same($case['allowed'], Geo::freeTierAllowed($case['country']), var_export($case['country'], true));
    }
});

T::test('geo resolve: request country wins', function () {
    $settings = make_yuzu(['config' => ['geo' => ['trust_cloudflare' => true]]])->settings();
    $option = static fn (Request $r): ?string => 'DE';
    T::same(['country' => 'AE', 'source' => 'host'], Geo::resolve(geo_request(['cf-ipcountry' => 'US'], 'ae'), $settings, $option));
    // A host value Geo reads as unknown is still the host's answer
    T::same(['country' => null, 'source' => 'host'], Geo::resolve(geo_request(['cf-ipcountry' => 'US'], 'XX'), $settings, $option));
});

T::test('geo resolve: option callable', function () {
    $settings = make_yuzu()->settings();
    $seen = null;
    $option = static function (Request $r) use (&$seen): ?string {
        $seen = $r;
        return 'sa';
    };
    $request = geo_request();
    T::same(['country' => 'SA', 'source' => 'host'], Geo::resolve($request, $settings, $option));
    T::true($seen === $request, 'the option gets the request');
    // A throwing resolver means unknown, not a broken chat
    $quiet = ini_set('error_log', 'nul');
    try {
        T::same(['country' => null, 'source' => 'host'], Geo::resolve($request, $settings, static fn () => throw new RuntimeException('x')));
    } finally {
        ini_set('error_log', (string) $quiet);
    }
    T::same(['country' => null, 'source' => 'host'], Geo::resolve($request, $settings, static fn () => 42), 'non-string: unknown');
});

T::test('geo resolve: host null stops search', function () {
    $settings = make_yuzu(['config' => ['geo' => ['trust_cloudflare' => true]]])->settings();
    T::same(['country' => null, 'source' => 'host'], Geo::resolve(geo_request(['cf-ipcountry' => 'AE']), $settings, static fn (): ?string => null));
});

T::test('geo resolve: cloudflare header ignored unless trusted', function () {
    $request = geo_request(['cf-ipcountry' => 'AE']);
    T::same(['country' => null, 'source' => 'none'], Geo::resolve($request, make_yuzu()->settings(), null));
    // Only a real true trusts it (a switch that changes where visitors' questions may go)
    foreach (['true', 1, 'yes'] as $loose) {
        $settings = make_yuzu(['config' => ['geo' => ['trust_cloudflare' => $loose]]])->settings();
        T::same('none', Geo::resolve($request, $settings, null)['source'], var_export($loose, true));
    }
});

T::test('geo resolve: cloudflare used when trusted', function () {
    $yuzu = make_yuzu(['config' => ['geo' => ['trust_cloudflare' => true]]]);
    T::same(['country' => 'AE', 'source' => 'cloudflare'], Geo::resolve(geo_request(['cf-ipcountry' => 'ae']), $yuzu->settings(), null));
    T::same(['country' => null, 'source' => 'cloudflare'], Geo::resolve(geo_request(['cf-ipcountry' => 'XX']), $yuzu->settings(), null));
    T::same(['country' => null, 'source' => 'cloudflare'], Geo::resolve(geo_request(), $yuzu->settings(), null));
    // Through Yuzu: the same, and the panel can see where it comes from
    T::same(['country' => 'AE', 'source' => 'cloudflare'], $yuzu->country(geo_request(['cf-ipcountry' => 'AE'])));
    T::same('cloudflare', $yuzu->geoSource());
    T::same('none', make_yuzu()->geoSource());
});

T::test('geo: Yuzu::country() uses the core country option', function () {
    $yuzu = make_yuzu(['country' => static fn (Request $r): ?string => $r->header('x-test-country'), 'config' => ['geo' => ['trust_cloudflare' => true]]]);
    T::same(['country' => 'QA', 'source' => 'host'], $yuzu->country(geo_request(['x-test-country' => 'qa', 'cf-ipcountry' => 'DE'])));
    T::same(['country' => null, 'source' => 'host'], $yuzu->country(geo_request(['cf-ipcountry' => 'AE'])), 'host null: Cloudflare not read');
    T::same(['country' => 'KW', 'source' => 'host'], $yuzu->country(geo_request(['x-test-country' => 'qa'], 'kw')), 'Request::$country first');
    T::same('host', $yuzu->geoSource());
    // A function name is not accepted as the option (only closures and invokable objects)
    T::same('none', make_yuzu(['country' => 'strtoupper'])->geoSource());
});

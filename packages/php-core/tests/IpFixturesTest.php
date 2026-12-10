<?php

declare(strict_types=1);

use Yuzu\Support\IpGuard;

/** spec/fixtures/ip.json, shared with the Node core (spec/v0.3.md 21.5). @return array<string, mixed> */
function ip_fixtures(): array
{
    static $data = null;
    if ($data === null) {
        $data = json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/ip.json'), true, 512, JSON_THROW_ON_ERROR);
    }
    return $data;
}

T::test('ip guard follows the spec fixtures', function () {
    $cases = ip_fixtures()['is_private'];
    T::true(count($cases) > 100, 'ip.json has its cases');
    foreach ($cases as $case) {
        T::same($case['private'], IpGuard::isPrivate($case['ip']), json_encode($case['ip']));
        T::same(!$case['private'], IpGuard::isPublic($case['ip']), json_encode($case['ip']));
    }
});

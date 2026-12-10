<?php

declare(strict_types=1);

use Yuzu\Leads\Phone;

/** spec/fixtures/phone.json (spec/v0.3.md 21.5): the cases the Node core's Phone port is tested with. */
function phone_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/phone.json'), true, 512, JSON_THROW_ON_ERROR);
}

T::test('phone.json: Phone::normalise', function () {
    $cases = phone_fixtures()['normalise'];
    T::true(count($cases) >= 30, 'phone.json has at least 30 inputs');
    foreach ($cases as $c) {
        T::same($c['e164'], Phone::normalise($c['input']), json_encode($c['input'], JSON_UNESCAPED_UNICODE));
    }
});

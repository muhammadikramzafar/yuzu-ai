<?php

declare(strict_types=1);

use Yuzu\Store\Store;

/** spec/fixtures/mentions.json (spec/v0.3.md 21.5): privacy mention matching, shared with the Node core. */
function mentions_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/mentions.json'), true, 512, JSON_THROW_ON_ERROR);
}

T::test('mentions.json: Store::mentionsEmail', function () {
    foreach (mentions_fixtures()['email'] as $c) {
        T::same($c['match'], Store::mentionsEmail($c['text'], $c['email']), json_encode($c, JSON_UNESCAPED_UNICODE));
    }
});

T::test('mentions.json: Store::mentionsPhone', function () {
    foreach (mentions_fixtures()['phone'] as $c) {
        T::same($c['match'], Store::mentionsPhone($c['text'], $c['e164']), json_encode($c, JSON_UNESCAPED_UNICODE));
    }
});

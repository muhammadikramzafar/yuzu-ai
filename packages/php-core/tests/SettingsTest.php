<?php

declare(strict_types=1);

use Yuzu\Store\Database;
use Yuzu\Yuzu;

T::test('defaults < admin panel < host config', function () {
    $db = Database::sqlite(':memory:');
    $yuzu = new Yuzu(['secret' => TEST_SECRET, 'database' => $db, 'config' => ['limits' => ['per_ip_hour' => 5]]]);
    $yuzu->install();
    T::same(5, $yuzu->settings()->int('limits.per_ip_hour'));
    T::same(60, $yuzu->settings()->int('limits.per_ip_day'), 'untouched defaults stay');

    $yuzu->settings()->save('limits.per_ip_hour', 9);
    $again = new Yuzu(['secret' => TEST_SECRET, 'database' => $db, 'config' => ['limits' => ['per_ip_hour' => 5]]]);
    T::same(5, $again->settings()->int('limits.per_ip_hour'), 'code wins over an earlier panel value');
    T::same(5, $yuzu->settings()->int('limits.per_ip_hour'), 'saving a locked path does not change the live value');

    $yuzu->settings()->save('limits.per_ip_day', 70);
    $third = new Yuzu(['secret' => TEST_SECRET, 'database' => $db, 'config' => ['limits' => ['per_ip_hour' => 5]]]);
    T::same(70, $third->settings()->int('limits.per_ip_day'), 'the panel still wins over defaults');
});

T::test('keys saved in the panel are encrypted at rest and decrypted for use', function () {
    $db = Database::sqlite(':memory:');
    $yuzu = new Yuzu(['secret' => TEST_SECRET, 'database' => $db]);
    $yuzu->install();
    $yuzu->settings()->saveKey('groq', 'key', 'gsk_PANELKEY');
    $raw = (string) $db->value("SELECT value FROM {settings} WHERE name = 'keys.groq.key'");
    T::notContains('gsk_PANELKEY', $raw);
    T::same('gsk_PANELKEY', $yuzu->settings()->credentials(['groq'])['groq']['key']);

    $yuzu->settings()->saveKey('groq', 'key', '');
    T::same([], $yuzu->settings()->credentials(['groq']));
});

T::test('a key cannot be saved through the plain settings path', function () {
    T::throws(fn () => make_yuzu()->settings()->save('keys.groq.key', 'x'), InvalidArgumentException::class);
});

T::test('environment variable beats host option beats panel', function () {
    $db = Database::sqlite(':memory:');
    $yuzu = new Yuzu(['secret' => TEST_SECRET, 'database' => $db, 'keys' => ['groq' => ['key' => 'gsk_HOST']]]);
    $yuzu->install();
    $yuzu->settings()->saveKey('groq', 'key', 'gsk_PANEL');
    T::same('gsk_HOST', $yuzu->settings()->credentials(['groq'])['groq']['key']);
    putenv('YUZU_GROQ_KEY=gsk_ENV');
    try {
        T::same('gsk_ENV', $yuzu->settings()->credentials(['groq'])['groq']['key']);
    } finally {
        putenv('YUZU_GROQ_KEY');
    }
});

T::test('a wrong secret makes stored keys unreadable, not leaked', function () {
    $db = Database::sqlite(':memory:');
    $yuzu = new Yuzu(['secret' => TEST_SECRET, 'database' => $db]);
    $yuzu->install();
    $yuzu->settings()->saveKey('groq', 'key', 'gsk_PANEL');
    $other = new Yuzu(['secret' => str_repeat('q', 64), 'database' => $db]);
    T::same([], $other->settings()->credentials(['groq']));
});

T::test('the secret is required', function () {
    T::throws(fn () => new Yuzu(['database' => Database::sqlite(':memory:')]), InvalidArgumentException::class);
});

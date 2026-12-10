<?php

declare(strict_types=1);

use Yuzu\Support\Crypto;
use Yuzu\Support\Text;

T::test('page validation follows the spec fixtures', function () {
    foreach (fixtures()['pages'] as $case) {
        T::same($case['valid'], Text::validPage($case['page']) !== null, $case['page']);
    }
});

T::test('no-info marker is stripped as in the spec fixtures', function () {
    foreach (fixtures()['no_info'] as $case) {
        [$clean, $found] = Text::stripNoInfo($case['reply']);
        T::same($case['clean'], $clean);
        T::same($case['no_info'], $found);
    }
});

T::test('message cleaning keeps newlines and removes control characters', function () {
    foreach (fixtures()['messages'] as $case) {
        if (isset($case['clean'])) {
            T::same($case['clean'], Text::clean($case['message']), $case['name']);
        }
    }
});

T::test('language detection prefers the message script', function () {
    T::same('ar', Text::lang('مرحبا'));
    T::same('en', Text::lang('hello', 'ar'));
    T::same('ar', Text::lang('', 'ar'));
    T::same('ar', Text::lang('hi, عندكم شقق؟'));
});

T::test('origin parsing', function () {
    T::same('https://example.ae', Text::origin('https://Example.ae/path?x=1'));
    T::same('http://localhost:8080', Text::origin('http://localhost:8080'));
    T::same(null, Text::origin('javascript:alert(1)'));
    T::same(null, Text::origin('example.ae'));
});

T::test('crypto round trip, tamper and wrong secret', function () {
    $c = new Crypto(TEST_SECRET);
    $enc = $c->encrypt('gsk_secret_value');
    T::notContains('gsk_secret_value', $enc);
    T::same('gsk_secret_value', $c->decrypt($enc));

    $tampered = substr($enc, 0, -2) . (substr($enc, -2) === 'AA' ? 'BB' : 'AA');
    T::same(null, $c->decrypt($tampered));
    T::same(null, (new Crypto(str_repeat('z', 64)))->decrypt($enc));
    T::same(null, $c->decrypt('plain text'));
});

T::test('crypto rejects a short secret and masks keys', function () {
    T::throws(fn () => new Crypto('short'), InvalidArgumentException::class);
    T::same('…wxyz', Crypto::mask('gsk_abcdefghijklmnopqrstuvwxyz'));
    T::same('••••', Crypto::mask('abcd'));
});

T::test('ip hash is stable, keyed and not the ip', function () {
    $c = new Crypto(TEST_SECRET);
    T::same($c->hashIp('1.2.3.4'), $c->hashIp('1.2.3.4'));
    T::true($c->hashIp('1.2.3.4') !== $c->hashIp('1.2.3.5'));
    T::true($c->hashIp('1.2.3.4') !== (new Crypto(str_repeat('y', 64)))->hashIp('1.2.3.4'));
    T::notContains('1.2.3.4', $c->hashIp('1.2.3.4'));
});

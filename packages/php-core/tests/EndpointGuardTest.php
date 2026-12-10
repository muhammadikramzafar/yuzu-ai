<?php

declare(strict_types=1);

use Yuzu\Providers\EndpointGuard;

/** @param list<string> $ips */
function p2_guard(array $ips, bool $allowPrivate = false, bool $dev = false): EndpointGuard
{
    return new EndpointGuard($allowPrivate, $dev, static fn (string $host): array => $ips);
}

T::test('guard: https public ok', function () {
    T::same(null, p2_guard(['93.184.216.34'])->check('https://llm.example.com/v1/'));
    T::same(null, p2_guard(['93.184.216.34'])->check('https://llm.example.com/v1'), 'trailing slash added');
    T::same('https://llm.example.com/v1/', EndpointGuard::normalise(' https://llm.example.com/v1 '));
    T::same('https://llm.example.com/', EndpointGuard::normalise('https://llm.example.com'));
});

T::test('guard: http public refused', function () {
    T::same('not https', p2_guard(['93.184.216.34'])->check('http://llm.example.com/v1/'));
    T::same('not https', p2_guard(['93.184.216.34'], true, true)->check('http://llm.example.com/v1/'));
    T::same('not https', p2_guard(['93.184.216.34'])->check('ftp://llm.example.com/'));
    T::same('not https', p2_guard(['93.184.216.34'])->check('https://llm.example.com/' . str_repeat('a', 300)));
});

T::test('guard: http localhost refused without dev, ok in dev', function () {
    T::same('not https', p2_guard([])->check('http://localhost:11434/v1/'));
    T::same('not https', p2_guard([])->check('http://127.0.0.1:11434/v1/'));
    T::same(null, p2_guard([], false, true)->check('http://localhost:11434/v1/'));
    T::same(null, p2_guard([], false, true)->check('http://127.0.0.1:11434/v1/'));
    T::same(null, p2_guard([], false, true)->check('http://[::1]:8000/v1/'));
    T::same(null, p2_guard([], true, false)->check('http://localhost:11434/v1/'), 'allow_private');
    T::same('not https', p2_guard(['127.0.0.1'], false, true)->check('http://evil.localhost/v1/'));
});

T::test('guard: private IP refused, ok with allow_private', function () {
    foreach (['10.0.0.5', '192.168.1.20', '172.16.0.9', '127.0.0.1', 'fd00::1'] as $ip) {
        T::same('blocked', p2_guard([$ip])->check('https://llm.internal/v1/'), $ip);
        T::same(null, p2_guard([$ip], true)->check('https://llm.internal/v1/'), $ip . ' with allow_private');
    }
    T::same('blocked', p2_guard(['93.184.216.34', '10.0.0.5'])->check('https://llm.example.com/v1/'), 'every address must pass');
    T::same('blocked', p2_guard([])->check('https://10.0.0.5/v1/'), 'IP literal');
    T::same('blocked', p2_guard([])->check('https://localhost/v1/'));
});

T::test('guard: 169.254.169.254 and fe80:: refused even with allow_private and dev', function () {
    foreach (['169.254.169.254', 'fe80::1', '::ffff:169.254.169.254'] as $ip) {
        T::same('blocked', p2_guard([$ip], true, true)->check('https://metadata.example/v1/'), $ip);
    }
    T::same('blocked', p2_guard([], true, true)->check('https://169.254.169.254/latest/'));
    T::same('blocked', p2_guard(['0.0.0.0'], true, true)->check('https://zero.example/v1/'), 'not a private range');
});

T::test('guard: credentials and query refused', function () {
    T::same('credentials in url', p2_guard(['93.184.216.34'])->check('https://user:pass@llm.example.com/v1/'));
    T::same('credentials in url', p2_guard(['93.184.216.34'])->check('https://token@llm.example.com/v1/'));
    T::same('query or fragment', p2_guard(['93.184.216.34'])->check('https://llm.example.com/v1/?x=1'));
    T::same('query or fragment', p2_guard(['93.184.216.34'])->check('https://llm.example.com/v1/#a'));
});

T::test('guard: IPv6 mapped private refused', function () {
    T::same('blocked', p2_guard(['::ffff:10.0.0.1'])->check('https://llm.example.com/v1/'));
    T::same('blocked', p2_guard(['::ffff:127.0.0.1'])->check('https://llm.example.com/v1/'));
    T::same(null, p2_guard(['::ffff:10.0.0.1'], true)->check('https://llm.example.com/v1/'));
});

T::test('guard: unresolved refused', function () {
    T::same('unresolved', p2_guard([])->check('https://nowhere.example/v1/'));
});

T::test('guard: pin options carry the checked addresses', function () {
    $g = p2_guard(['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']);
    $o = $g->pin('https://llm.example.com:8443/v1/');
    T::same(['llm.example.com:8443:93.184.216.34,[2606:2800:220:1:248:1893:25c8:1946]'], $o['pin']);
    T::true(($o['check_ip'])('93.184.216.34'));
    T::false(($o['check_ip'])('93.184.216.35'), 'another address');
    T::false(($o['check_ip'])('10.0.0.1'));
    T::throws(fn () => p2_guard(['10.0.0.1'])->pin('https://llm.example.com/v1/'), RuntimeException::class);
    // IP literal: nothing to pin, but the address check stays
    $o = p2_guard([])->pin('https://93.184.216.34/v1/');
    T::false(isset($o['pin']));
    T::true(($o['check_ip'])('93.184.216.34'));
    T::false(($o['check_ip'])('93.184.216.1'));
});

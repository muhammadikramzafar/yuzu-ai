<?php

declare(strict_types=1);

use Yuzu\Ai\Router;
use Yuzu\Config\Defaults;

function router_with(array $providers, array $limits = []): array
{
    $store = make_yuzu()->store();
    return [new Router($providers, $store, array_merge(Defaults::all()['limits'], $limits)), $store];
}

$messages = [['role' => 'user', 'content' => 'hi']];

T::test('first provider answers: no fallback', function () use ($messages) {
    $a = new ScriptedProvider('a', ['ok']);
    $b = new ScriptedProvider('b', ['ok']);
    [$router] = router_with([$a, $b]);
    T::same('answer from a', $router->generate($messages)->text);
    T::same(0, $b->calls);
});

T::test('rate limited: falls back and rests the provider', function () use ($messages) {
    $a = new ScriptedProvider('a', ['rate_limited'], 90);
    $b = new ScriptedProvider('b', ['ok']);
    [$router, $store] = router_with([$a, $b]);
    T::same('answer from b', $router->generate($messages)->text);
    T::true($router->restingFor($a) >= 85, 'rests for Retry-After');

    // Next call skips the resting provider
    $router->generate($messages);
    T::same(1, $a->calls);
    T::same(2, $b->calls);

    $rows = $store->db()->all('SELECT provider, status, fallback_used FROM {ai_usage} ORDER BY id');
    T::same([['provider' => 'a', 'status' => 'rate_limited', 'fallback_used' => 0], ['provider' => 'b', 'status' => 'ok', 'fallback_used' => 1]], array_slice(array_map(fn ($r) => ['provider' => $r['provider'], 'status' => $r['status'], 'fallback_used' => (int) $r['fallback_used']], $rows), 0, 2));
});

T::test('broken key: rests for an hour and falls back', function () use ($messages) {
    $a = new ScriptedProvider('a', ['auth']);
    $b = new ScriptedProvider('b', ['ok']);
    [$router] = router_with([$a, $b]);
    T::true($router->generate($messages)->ok);
    T::true($router->restingFor($a) > 3000);
});

T::test('server error and timeout fall back without resting', function () use ($messages) {
    $a = new ScriptedProvider('a', ['server_error', 'timeout', 'ok']);
    $b = new ScriptedProvider('b', ['ok']);
    [$router] = router_with([$a, $b]);
    T::same('answer from b', $router->generate($messages)->text);
    T::same(0, $router->restingFor($a));
});

T::test('bad request (e.g. too large for this model) tries the next provider', function () use ($messages) {
    $a = new ScriptedProvider('a', ['bad_request']);
    $b = new ScriptedProvider('b', ['ok']);
    [$router] = router_with([$a, $b]);
    T::same('answer from b', $router->generate($messages)->text);
    T::same(0, $router->restingFor($a));
});

T::test('a content-filter refusal stops the chain', function () use ($messages) {
    $a = new ScriptedProvider('a', ['refused']);
    $b = new ScriptedProvider('b', ['ok']);
    [$router] = router_with([$a, $b]);
    T::same('refused', $router->generate($messages)->status);
    T::same(0, $b->calls);
});

T::test('missing or broken limits fall back to defaults instead of stopping every chat', function () use ($messages) {
    $store = make_yuzu()->store();
    $router = new Yuzu\Ai\Router([new ScriptedProvider('a', ['ok'])], $store, ['per_ip_hour' => 10, 'total_timeout' => 'abc']);
    T::true($router->generate($messages)->ok);
});

T::test('all failing returns the last failure; none set up returns unavailable', function () use ($messages) {
    [$router] = router_with([new ScriptedProvider('a', ['rate_limited']), new ScriptedProvider('b', ['server_error'])]);
    T::same('server_error', $router->generate($messages)->status);
    [$router] = router_with([]);
    T::false($router->ready());
    T::same('unavailable', $router->generate($messages)->status);
});

T::test('daily cap skips a provider after its successful calls', function () use ($messages) {
    $a = new ScriptedProvider('a', ['ok']);
    $b = new ScriptedProvider('b', ['ok']);
    [$router] = router_with([$a, $b], ['per_provider_day' => 2]);
    $router->generate($messages);
    $router->generate($messages);
    T::same('answer from b', $router->generate($messages)->text);
    T::same(2, $a->calls);
});

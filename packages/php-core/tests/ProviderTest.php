<?php

declare(strict_types=1);

use Yuzu\Providers\Catalog;
use Yuzu\Providers\OpenAiCompatible;

T::test('HTTP responses map to statuses as in the spec fixtures', function () {
    foreach (fixtures()['status_mapping'] as $case) {
        $t = (new FakeTransport())->push($case['http'], $case['body']);
        $p = new OpenAiCompatible('x', 'https://api.example/v1/', 'k', 'm', $t);
        $r = $p->generate([['role' => 'user', 'content' => 'hi']]);
        T::same($case['status'], $r->status, 'HTTP ' . $case['http']);
        T::same($case['status'] === 'ok', $r->ok);
    }
});

T::test('usage tokens and text are read from a good reply', function () {
    $t = (new FakeTransport())->push(200, FakeTransport::ok('  Hello there  '));
    $r = (new OpenAiCompatible('x', 'https://a/v1', 'k', 'm', $t))->generate([['role' => 'user', 'content' => 'hi']]);
    T::same('Hello there', $r->text);
    T::same(10, $r->inputTokens);
    T::same(5, $r->outputTokens);
    T::same(15, $r->totalTokens);
    T::same('https://a/v1/chat/completions', $t->requests[0]['url']);
});

T::test('timeouts and network errors are transient', function () {
    $t = (new FakeTransport())->pushTimeout();
    $r = (new OpenAiCompatible('x', 'https://a/v1/', 'k', 'm', $t))->generate([]);
    T::same('timeout', $r->status);
    T::true($r->transient());
    $r = (new OpenAiCompatible('x', 'https://a/v1/', 'k', 'm', new FakeTransport()))->generate([]);
    T::same('network', $r->status);
});

T::test('Retry-After is read on a 429', function () {
    $t = (new FakeTransport())->push(429, [], ['retry-after' => '42']);
    $r = (new OpenAiCompatible('x', 'https://a/v1/', 'k', 'm', $t))->generate([]);
    T::same(42, $r->retryAfter);
});

T::test('a key echoed in an error message is scrubbed', function () {
    $t = (new FakeTransport())->push(401, ['error' => ['message' => 'Invalid key gsk_SECRET123 provided']]);
    $r = (new OpenAiCompatible('x', 'https://a/v1/', 'gsk_SECRET123', 'm', $t))->generate([]);
    T::notContains('gsk_SECRET123', (string) $r->error);
    T::contains('[key]', (string) $r->error);
});

T::test('groq requests use max_completion_tokens, low reasoning and the bearer key', function () {
    $catalog = new Catalog();
    $t = (new FakeTransport())->push(200, FakeTransport::ok('ok'));
    $p = $catalog->build([['provider' => 'groq', 'model' => 'openai/gpt-oss-20b']], ['groq' => ['key' => 'gsk_abc']], $t, false)[0];
    $p->generate([['role' => 'user', 'content' => 'hi']], ['max_tokens' => 321]);
    $body = $t->requests[0]['body'];
    T::same(321, $body['max_completion_tokens']);
    T::same('low', $body['reasoning_effort']);
    T::same(false, $body['include_reasoning']);
    T::same('openai/gpt-oss-20b', $body['model']);
    T::same('Bearer gsk_abc', $t->requests[0]['headers']['Authorization']);
});

T::test('openrouter requests carry the free fallback list and max price 0', function () {
    $catalog = new Catalog();
    $t = (new FakeTransport())->push(200, FakeTransport::ok('ok'));
    $p = $catalog->build($catalog->defaultChain(), ['openrouter' => ['key' => 'sk-or-x']], $t, false)[0];
    $p->generate([['role' => 'user', 'content' => 'hi']]);
    $body = $t->requests[0]['body'];
    T::same(['prompt' => 0, 'completion' => 0], $body['provider']['max_price']);
    T::same(false, $body['provider']['allow_fallbacks']);
    foreach ($body['models'] as $m) {
        T::true(str_ends_with($m, ':free'), "$m must be free");
    }
});

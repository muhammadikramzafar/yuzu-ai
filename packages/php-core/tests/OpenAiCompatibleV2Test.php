<?php

declare(strict_types=1);

use Yuzu\Providers\Catalog;
use Yuzu\Providers\OpenAiCompatible;
use Yuzu\Support\Scrub;

T::test('openai v2: api-key auth header for azure, no Authorization', function () {
    $t = (new FakeTransport())->push(200, FakeTransport::ok('hi'));
    (new OpenAiCompatible('azure', 'https://acme.openai.azure.com/openai/v1/', 'az-secret', 'deploy', $t, [], 'max_completion_tokens', [], 'api-key', [], 'paid'))
        ->generate([['role' => 'user', 'content' => 'x']]);
    T::same('az-secret', $t->requests[0]['headers']['api-key']);
    T::false(isset($t->requests[0]['headers']['Authorization']));
    T::same(800, $t->requests[0]['body']['max_completion_tokens']);
});

T::test('openai v2: custom without key sends no Authorization', function () {
    $t = (new FakeTransport())->push(200, FakeTransport::ok('hi'));
    $r = (new OpenAiCompatible('custom', 'http://localhost:11434/v1/', '', 'llama3', $t))->generate([['role' => 'user', 'content' => 'x']]);
    T::same('ok', $r->status);
    T::false(isset($t->requests[0]['headers']['Authorization']));
    T::false(isset($t->requests[0]['headers']['api-key']));
});

T::test('openai v2: catalog headers cannot replace the auth header', function () {
    $t = (new FakeTransport())->push(200, FakeTransport::ok('hi'));
    (new OpenAiCompatible('x', 'https://a/v1/', 'real', 'm', $t, [], 'max_tokens', ['Authorization' => 'Bearer other']))->generate([]);
    T::same('Bearer real', $t->requests[0]['headers']['Authorization']);
});

T::test('openai v2: max_completion_tokens for openai (from the catalog)', function () {
    $t = (new FakeTransport())->push(200, FakeTransport::ok('hi'));
    $list = (new Catalog())->entries([['provider' => 'openai', 'model' => 'gpt-4o-mini']], ['openai' => ['key' => 'sk-k']], $t, []);
    $list[0]->provider->generate([['role' => 'user', 'content' => 'x']], ['max_tokens' => 300]);
    $body = $t->requests[0]['body'];
    T::same(300, $body['max_completion_tokens']);
    T::false(isset($body['max_tokens']));
    T::same('https://api.openai.com/v1/chat/completions', $t->requests[0]['url']);
    T::same('Bearer sk-k', $t->requests[0]['headers']['Authorization']);
});

T::test('openai v2: omit_params temperature', function () {
    $t = (new FakeTransport())->push(200, FakeTransport::ok('hi'));
    $list = (new Catalog())->entries([['provider' => 'openai', 'model' => 'gpt-5-nano']], ['openai' => ['key' => 'sk-k']], $t, []);
    $list[0]->provider->generate([['role' => 'user', 'content' => 'x']], ['temperature' => 0.2]);
    T::false(array_key_exists('temperature', $t->requests[0]['body']));
    T::same('low', $t->requests[0]['body']['reasoning_effort']);
});

T::test('openai v2: 402 → billing on paid entry', function () {
    $t = (new FakeTransport())->push(402, ['error' => ['message' => 'Payment required']]);
    $r = (new OpenAiCompatible('openai', 'https://a/v1/', 'k', 'm', $t, [], 'max_tokens', [], 'bearer', [], 'paid'))->generate([]);
    T::same('billing', $r->status);
    T::true($r->broken());
    T::same('paid', $r->billing);
});

T::test('openai v2: insufficient_quota → billing on paid, rate_limited on free', function () {
    $body = ['error' => ['message' => 'You exceeded your current quota, please check your plan and billing details.', 'type' => 'insufficient_quota', 'code' => 'insufficient_quota']];
    foreach ([429, 400] as $http) {
        $t = (new FakeTransport())->push($http, $body);
        $r = (new OpenAiCompatible('openai', 'https://a/v1/', 'k', 'm', $t, [], 'max_tokens', [], 'bearer', [], 'paid'))->generate([]);
        T::same('billing', $r->status, "paid $http");
        $t = (new FakeTransport())->push($http, $body);
        $r = (new OpenAiCompatible('groq', 'https://a/v1/', 'k', 'm', $t))->generate([]);
        T::same('rate_limited', $r->status, "free $http");
    }
    // Free entries: 402 with a credits message keeps the v0.1 meaning
    $t = (new FakeTransport())->push(402, ['error' => ['message' => 'Out of free credits']]);
    T::same('rate_limited', (new OpenAiCompatible('x', 'https://a/v1/', 'k', 'm', $t))->generate([])->status);
});

T::test('openai v2: scrub removes sk-, gsk_, AIza, Bearer and the given key', function () {
    $key = 'my-own-key-0123456789';
    $message = "bad keys: sk-proj-abcdefghijklmnopqr gsk_abcdefghijklmnopqr AIzaSyA1234567890abcdefghijklmnopqrstu Authorization: Bearer zzz.yyy and $key";
    $t = (new FakeTransport())->push(401, ['error' => ['message' => $message]]);
    $r = (new OpenAiCompatible('x', 'https://a/v1/', $key, 'm', $t, [], 'max_tokens', [], 'bearer', [], 'free', null, ['acct-secret-1234']))->generate([]);
    $e = (string) $r->error;
    foreach (['sk-proj', 'gsk_', 'AIza', 'zzz.yyy', $key] as $leak) {
        T::notContains($leak, $e);
    }
    T::contains('HTTP 401', $e);
    T::same('auth', $r->status);
    T::same('a [key] b', Scrub::secrets('a acct-secret-1234 b', ['acct-secret-1234']));
});

T::test('openai v2: a pinned provider is never called unpinned', function () {
    $t = new FakeTransport();
    $r = (new OpenAiCompatible('custom', 'https://llm.example/v1/', '', 'm', $t, [], 'max_tokens', [], 'bearer', [], 'free', ['pin' => ['llm.example:443:93.184.216.34']]))->generate([]);
    T::same('network', $r->status);
    T::same([], $t->requests);
});

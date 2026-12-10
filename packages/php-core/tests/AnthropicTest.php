<?php

declare(strict_types=1);

use Yuzu\Providers\AnthropicMessages;

const P2_ANTHROPIC_KEY = 'sk-ant-api03-SECRETsecretSECRET0123456789';

function p2_anthropic(FakeTransport $t, array $omit = [], array $extra = []): AnthropicMessages
{
    return new AnthropicMessages('anthropic', 'https://api.anthropic.com/v1/', P2_ANTHROPIC_KEY, 'claude-haiku-5-5', $t, $extra, 'max_tokens',
        ['anthropic-version' => '2023-06-01'], $omit);
}

function p2_anthropic_ok(string $text = 'Hello', array $usage = ['input_tokens' => 20, 'output_tokens' => 5], string $stop = 'end_turn'): array
{
    return ['type' => 'message', 'content' => [['type' => 'text', 'text' => $text]], 'stop_reason' => $stop, 'usage' => $usage];
}

T::test('anthropic: request shape (system moved, roles merged, leading assistant dropped)', function () {
    $t = (new FakeTransport())->push(200, p2_anthropic_ok());
    $r = p2_anthropic($t)->generate([
        ['role' => 'system', 'content' => 'You are Yuzu.'],
        ['role' => 'assistant', 'content' => 'Welcome!'],
        ['role' => 'system', 'content' => 'SITE FACTS'],
        ['role' => 'user', 'content' => 'Hi'],
        ['role' => 'user', 'content' => 'Are you open?'],
        ['role' => 'assistant', 'content' => 'Yes.'],
        ['role' => 'user', 'content' => 'Thanks'],
    ], ['max_tokens' => 1200, 'temperature' => 0.4]);
    T::same('ok', $r->status);
    $req = $t->requests[0];
    T::same('https://api.anthropic.com/v1/messages', $req['url']);
    T::same(P2_ANTHROPIC_KEY, $req['headers']['x-api-key']);
    T::same('2023-06-01', $req['headers']['anthropic-version']);
    T::same('application/json', $req['headers']['content-type']);
    T::false(isset($req['headers']['Authorization']));
    T::same('claude-haiku-5-5', $req['body']['model']);
    T::same(1200, $req['body']['max_tokens']);
    T::same(0.4, $req['body']['temperature']);
    T::same("You are Yuzu.\n\nSITE FACTS", $req['body']['system']);
    T::same([
        ['role' => 'user', 'content' => "Hi\n\nAre you open?"],
        ['role' => 'assistant', 'content' => 'Yes.'],
        ['role' => 'user', 'content' => 'Thanks'],
    ], $req['body']['messages']);
});

T::test('anthropic: omit temperature, extra merged', function () {
    $t = (new FakeTransport())->push(200, p2_anthropic_ok());
    p2_anthropic($t, ['temperature'], ['metadata' => ['user_id' => 'x']])->generate([['role' => 'user', 'content' => 'Hi']]);
    T::false(array_key_exists('temperature', $t->requests[0]['body']));
    T::same(['user_id' => 'x'], $t->requests[0]['body']['metadata']);
});

T::test('anthropic: parses text blocks and usage incl. cache tokens', function () {
    $t = (new FakeTransport())->push(200, [
        'content' => [['type' => 'thinking', 'thinking' => 'hmm'], ['type' => 'text', 'text' => 'Hello '], ['type' => 'text', 'text' => 'there']],
        'stop_reason' => 'end_turn',
        'usage' => ['input_tokens' => 100, 'cache_creation_input_tokens' => 30, 'cache_read_input_tokens' => 20, 'output_tokens' => 7],
    ]);
    $r = p2_anthropic($t)->generate([['role' => 'user', 'content' => 'Hi']]);
    T::true($r->ok);
    T::same('Hello there', $r->text);
    T::same(150, $r->inputTokens);
    T::same(7, $r->outputTokens);
    T::same(157, $r->totalTokens);
    T::same('paid', $r->billing);

    $t = (new FakeTransport())->push(200, p2_anthropic_ok('Hi', ['input_tokens' => 9]));
    $r = p2_anthropic($t)->generate([['role' => 'user', 'content' => 'Hi']]);
    T::same(9, $r->inputTokens);
    T::same(null, $r->outputTokens, 'missing output count stays unknown (Cost estimates it)');
});

T::test('anthropic: refusal → refused; empty text → malformed', function () {
    $t = (new FakeTransport())->push(200, p2_anthropic_ok('', ['input_tokens' => 1, 'output_tokens' => 0], 'refusal'));
    T::same('refused', p2_anthropic($t)->generate([['role' => 'user', 'content' => 'x']])->status);
    $t = (new FakeTransport())->push(200, p2_anthropic_ok('  ', ['input_tokens' => 1, 'output_tokens' => 0], 'max_tokens'));
    T::same('malformed', p2_anthropic($t)->generate([['role' => 'user', 'content' => 'x']])->status);
});

T::test('anthropic: error mapping (429 retry-after, 529, credit balance, 401, 404, 400)', function () {
    $err = static fn (string $type, string $message = 'm'): array => ['type' => 'error', 'error' => ['type' => $type, 'message' => $message]];
    $cases = [
        [429, $err('rate_limit_error'), 'rate_limited'],
        [529, $err('overloaded_error'), 'server_error'],
        [500, $err('api_error'), 'server_error'],
        [401, $err('authentication_error'), 'auth'],
        [403, $err('permission_error'), 'auth'],
        [404, $err('not_found_error'), 'not_found'],
        [400, $err('invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'), 'billing'],
        [402, $err('billing_error'), 'billing'],
        [400, $err('invalid_request_error', 'messages: field required'), 'bad_request'],
        [413, $err('request_too_large'), 'bad_request'],
    ];
    foreach ($cases as [$http, $body, $status]) {
        $t = (new FakeTransport())->push($http, $body, $http === 429 ? ['retry-after' => '17'] : []);
        $r = p2_anthropic($t)->generate([['role' => 'user', 'content' => 'x']]);
        T::same($status, $r->status, "HTTP $http");
        T::false($r->ok);
        if ($http === 429) {
            T::same(17, $r->retryAfter);
        }
    }
    T::true(in_array('billing', \Yuzu\Providers\Result::BROKEN, true));
});

T::test('anthropic: key never in error text', function () {
    $t = (new FakeTransport())->push(401, ['type' => 'error', 'error' => ['type' => 'authentication_error',
        'message' => 'invalid x-api-key ' . P2_ANTHROPIC_KEY . ' (' . rawurlencode(P2_ANTHROPIC_KEY) . ')']]);
    $r = p2_anthropic($t)->generate([['role' => 'user', 'content' => 'x']]);
    T::notContains(P2_ANTHROPIC_KEY, (string) $r->error);
    T::notContains('SECRET', (string) $r->error);
    T::contains('[key]', (string) $r->error);
    $t = (new FakeTransport())->pushTimeout();
    T::same('timeout', p2_anthropic($t)->generate([['role' => 'user', 'content' => 'x']])->status);
});

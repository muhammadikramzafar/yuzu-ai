<?php

declare(strict_types=1);

use Yuzu\Http\Request;
use Yuzu\Providers\MockProvider;

function api_request(string $method, string $path, ?array $body = null, ?string $origin = 'https://example.ae', string $ip = '10.0.0.1'): Request
{
    $headers = ['content-type' => 'application/json'];
    if ($origin !== null) {
        $headers['origin'] = $origin;
    }
    return new Request($method, $path, $headers, $body === null ? '' : (string) json_encode($body), $ip);
}

function mock_yuzu(array $config = [], bool $dev = false): Yuzu\Yuzu
{
    return make_yuzu([
        'dev' => $dev,
        'providers' => [new MockProvider('mock'), new MockProvider('mock-fallback')],
        'config' => array_replace_recursive([
            'site' => ['name' => 'Test Site', 'url' => 'https://example.ae'],
            'assistant' => ['whatsapp' => 'https://wa.me/971500000000', 'contact_url' => 'https://example.ae/contact'],
        ], $config),
    ]);
}

T::test('chat from the site origin answers and keeps the conversation', function () {
    $api = mock_yuzu()->api();
    $r = $api->handle(api_request('POST', '/chat', ['message' => 'Hello', 'page' => '/about']));
    T::same(200, $r->status);
    $d = $r->data();
    T::true($d['ok']);
    T::true((bool) preg_match('/^[a-f0-9]{32}$/', $d['conversation']));
    T::contains('Test mode', $d['reply']);
    T::same('https://example.ae', $r->headers['Access-Control-Allow-Origin']);
    T::same('no-store', $r->headers['Cache-Control']);

    $r2 = $api->handle(api_request('POST', '/chat', ['message' => 'Again', 'conversation' => $d['conversation']]));
    T::same($d['conversation'], $r2->data()['conversation']);
});

T::test('fallback works end to end (#429 on the first mock)', function () {
    $yuzu = mock_yuzu();
    $r = $yuzu->api()->handle(api_request('POST', '/chat', ['message' => 'test #429']));
    T::same(200, $r->status);
    T::contains('mock-fallback', $r->data()['reply']);
});

T::test('other origins are refused; no origin only in dev mode', function () {
    $api = mock_yuzu()->api();
    T::same(403, $api->handle(api_request('POST', '/chat', ['message' => 'hi'], 'https://evil.example'))->status);
    T::same(403, $api->handle(api_request('POST', '/chat', ['message' => 'hi'], null))->status);
    T::false(isset($api->handle(api_request('POST', '/chat', ['message' => 'hi'], 'https://evil.example'))->headers['Access-Control-Allow-Origin']));

    $dev = mock_yuzu([], true)->api();
    T::same(200, $dev->handle(api_request('POST', '/chat', ['message' => 'hi'], null))->status);
    T::same(200, $dev->handle(api_request('POST', '/chat', ['message' => 'hi'], 'http://localhost:5173'))->status);
});

T::test('extra allowed origins work', function () {
    $api = mock_yuzu(['allowed_origins' => ['https://www.example.ae']])->api();
    T::same(200, $api->handle(api_request('POST', '/chat', ['message' => 'hi'], 'https://www.example.ae'))->status);
});

T::test('preflight, 404 and 405', function () {
    $api = mock_yuzu()->api();
    $pre = $api->handle(api_request('OPTIONS', '/chat'));
    T::same(204, $pre->status);
    T::same('GET, POST, OPTIONS', $pre->headers['Access-Control-Allow-Methods']);
    T::same(404, $api->handle(api_request('GET', '/nope'))->status);
    T::same(405, $api->handle(api_request('GET', '/chat'))->status);
});

T::test('validation errors use the spec codes, in the message language', function () {
    $api = mock_yuzu()->api();
    foreach (fixtures()['messages'] as $case) {
        $message = isset($case['message_repeat']) ? str_repeat($case['message_repeat']['text'], $case['message_repeat']['times']) : $case['message'];
        $r = $api->handle(api_request('POST', '/chat', ['message' => $message]));
        T::same($case['error'], $r->data()['ok'] ? null : $r->data()['error'], $case['name']);
    }
    $r = $api->handle(api_request('POST', '/chat', ['message' => str_repeat('ب', 2001)]));
    T::contains('الرسالة طويلة', $r->data()['message']);
    T::same('https://wa.me/971500000000', $r->data()['links'][0]['url']);
});

T::test('per-visitor hourly limit returns 429 with Retry-After', function () {
    $api = mock_yuzu(['limits' => ['per_ip_hour' => 2]])->api();
    T::same(200, $api->handle(api_request('POST', '/chat', ['message' => 'one']))->status);
    T::same(200, $api->handle(api_request('POST', '/chat', ['message' => 'two']))->status);
    $r = $api->handle(api_request('POST', '/chat', ['message' => 'three']));
    T::same(429, $r->status);
    T::same('3600', $r->headers['Retry-After']);
    T::same(200, $api->handle(api_request('POST', '/chat', ['message' => 'other visitor'], 'https://example.ae', '10.0.0.2'))->status);
});

T::test('conversation length limit', function () {
    $api = mock_yuzu(['limits' => ['per_conversation' => 1]])->api();
    $c = $api->handle(api_request('POST', '/chat', ['message' => 'one']))->data()['conversation'];
    $r = $api->handle(api_request('POST', '/chat', ['message' => 'two', 'conversation' => $c]));
    T::same('conversation_full', $r->data()['error']);
});

T::test('visitor IPs are stored hashed, never in plain text', function () {
    $yuzu = mock_yuzu();
    $yuzu->api()->handle(api_request('POST', '/chat', ['message' => 'hi'], 'https://example.ae', '203.0.113.9'));
    $dump = json_encode($yuzu->store()->db()->all('SELECT * FROM {conversations}')) . json_encode($yuzu->store()->db()->all('SELECT * FROM {messages}'));
    T::notContains('203.0.113.9', $dump);
});

T::test('feedback is always 204 and only counts for the right conversation', function () {
    $yuzu = mock_yuzu();
    $api = $yuzu->api();
    $d = $api->handle(api_request('POST', '/chat', ['message' => 'hi']))->data();
    T::same(204, $api->handle(api_request('POST', '/feedback', ['conversation' => $d['conversation'], 'message_id' => $d['message_id'], 'value' => 'up']))->status);
    T::same(204, $api->handle(api_request('POST', '/feedback', ['conversation' => str_repeat('0', 32), 'message_id' => $d['message_id'], 'value' => 'down']))->status);
    T::same(1, (int) $yuzu->store()->db()->value('SELECT value FROM {feedback} WHERE message_id = ?', [$d['message_id']]));
});

T::test('config and health expose no secrets', function () {
    $yuzu = make_yuzu(['keys' => ['groq' => ['key' => 'gsk_TOPSECRET']], 'transport' => new FakeTransport()]);
    $api = $yuzu->api();
    $config = $api->handle(api_request('GET', '/config'));
    T::same(200, $config->status);
    T::true($config->data()['ready']);
    T::notContains('gsk_TOPSECRET', $config->body);
    $health = $api->handle(api_request('GET', '/health', null, null));
    T::same(200, $health->status);
    T::same(2, $health->data()['providers']);
    T::notContains('groq', $health->body);
});

T::test('no providers: not ready, chat answers 503 unavailable', function () {
    $api = make_yuzu()->api();
    T::false($api->handle(api_request('GET', '/config'))->data()['ready']);
    $r = $api->handle(api_request('POST', '/chat', ['message' => 'hi']));
    T::same(503, $r->status);
    T::same('unavailable', $r->data()['error']);
});

T::test('assistant switched off: 503 disabled', function () {
    $api = mock_yuzu(['enabled' => false])->api();
    T::same('disabled', $api->handle(api_request('POST', '/chat', ['message' => 'hi']))->data()['error']);
});

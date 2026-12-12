<?php

declare(strict_types=1);

use Yuzu\Store\Store;

// Helpers from the API, admin and lead tests, also when run alone: php tests/run.php Security
if (!function_exists('api_request')) {
    require_once __DIR__ . '/ApiTest.php';
}
if (!class_exists('AdminClient', false)) {
    require_once __DIR__ . '/AdminTest.php';
}
if (!function_exists('lead_admin')) {
    require_once __DIR__ . '/LeadTest.php';
}

// ------------------------------------------------------------------ rate limits survive /forget

T::test('security: /forget does not reset the per-IP chat limits (hourly and daily)', function () {
    $api = mock_yuzu(['limits' => ['per_ip_hour' => 3, 'per_ip_day' => 100]])->api();
    $answered = 0;
    for ($i = 0; $i < 9; $i++) {
        $r = $api->handle(api_request('POST', '/chat', ['message' => 'Question ' . $i]));
        if ($r->status === 200) {
            $answered++;
            $api->handle(api_request('POST', '/forget', ['conversation' => $r->data()['conversation']]));
        }
    }
    T::same(3, $answered, 'hourly limit counted across forgotten conversations');

    $daily = mock_yuzu(['limits' => ['per_ip_hour' => 100, 'per_ip_day' => 2]])->api();
    $answered = 0;
    for ($i = 0; $i < 6; $i++) {
        $r = $daily->handle(api_request('POST', '/chat', ['message' => 'Question ' . $i]));
        if ($r->status === 200) {
            $answered++;
            $daily->handle(api_request('POST', '/forget', ['conversation' => $r->data()['conversation']]));
        } else {
            T::same('86400', $r->headers['Retry-After']);
        }
    }
    T::same(2, $answered, 'daily limit counted across forgotten conversations');
});

T::test('security: chat limits are per IP, and a failed answer is not counted', function () {
    $api = mock_yuzu(['limits' => ['per_ip_hour' => 1]])->api();
    T::same(200, $api->handle(api_request('POST', '/chat', ['message' => 'one']))->status);
    T::same(429, $api->handle(api_request('POST', '/chat', ['message' => 'two']))->status);
    T::same(200, $api->handle(api_request('POST', '/chat', ['message' => 'one'], 'https://example.ae', '10.0.0.2'))->status, 'another visitor');

    $yuzu = make_yuzu(['providers' => [new ScriptedProvider('a', ['transient', 'ok'])], 'config' => ['site' => ['name' => 'Test Site', 'url' => 'https://example.ae'], 'limits' => ['per_ip_hour' => 1]]]);
    T::same(503, $yuzu->api()->handle(api_request('POST', '/chat', ['message' => 'Hello']))->status);
    T::same(200, $yuzu->api()->handle(api_request('POST', '/chat', ['message' => 'Hello']))->status, 'the failed try did not use the hour');
});

T::test('security: /forget does not reset the per-IP lead limit', function () {
    $api = lead_yuzu()->api();
    $accepted = 0;
    for ($i = 0; $i < 12; $i++) {
        $r = $api->handle(api_request('POST', '/lead', lead_body()));
        if ($r->status === 200) {
            $accepted++;
            $api->handle(api_request('POST', '/forget', ['conversation' => $r->data()['conversation']]));
        }
    }
    T::same(5, $accepted);
});

T::test('security: invalid lead forms do not use up the lead limit', function () {
    $api = lead_yuzu()->api();
    for ($i = 0; $i < 8; $i++) {
        T::same(422, $api->handle(api_request('POST', '/lead', lead_body(['phone' => '123'])))->status);
    }
    T::same(200, $api->handle(api_request('POST', '/lead', lead_body()))->status);
});

T::test('security: /forget is rate limited per IP', function () {
    $api = mock_yuzu()->api();
    $statuses = [];
    for ($i = 0; $i < 40; $i++) {
        $statuses[] = $api->handle(api_request('POST', '/forget', ['conversation' => str_repeat('a', 32)]))->status;
    }
    T::same(204, $statuses[0]);
    T::true(in_array(429, $statuses, true), 'forget is limited');
    T::same(204, $api->handle(api_request('POST', '/forget', ['conversation' => str_repeat('a', 32)], 'https://example.ae', '10.0.0.7'))->status, 'another visitor');
});

// ------------------------------------------------------------------ privacy matching

/** Starts a chat from $ip with $message; returns the conversation token. */
function security_chat(Yuzu\Yuzu $yuzu, string $message, string $ip): string
{
    return $yuzu->api()->handle(api_request('POST', '/chat', ['message' => $message], 'https://example.ae', $ip))->data()['conversation'];
}

T::test('security: privacy email search does not match a longer address that ends with it', function () {
    [$yuzu, $c] = lead_admin();
    $ahmad = security_chat($yuzu, 'Write to me at ahmad@gmail.com please', '10.1.0.1');
    $other = security_chat($yuzu, 'my mail: x.mad@gmail.com', '10.1.0.2');
    $domain = security_chat($yuzu, 'try mad@gmail.com.evil.example', '10.1.0.3');
    $mad = security_chat($yuzu, 'Email MAD@gmail.com, thanks', '10.1.0.4');

    $f = $c->json('POST', '/api/privacy/find', ['email' => 'mad@gmail.com']);
    $ids = array_merge(array_column($f['conversations'], 'id'), array_column($f['mentions'] ?? [], 'id'));
    $madId = (int) $yuzu->store()->conversation($mad)['id'];
    T::same([$madId], $ids, 'only the whole address matches');

    $x = json_decode($c->call('POST', '/api/privacy/export', ['email' => 'mad@gmail.com'])->body, true);
    T::notContains('ahmad@gmail.com', json_encode($x), 'bystander chats are never exported');

    $c->json('POST', '/api/privacy/erase', ['email' => 'mad@gmail.com', 'confirm' => true]);
    foreach ([$ahmad, $other, $domain] as $token) {
        T::true($yuzu->store()->conversation($token) !== null, 'bystander chats are never erased');
    }
});

T::test('security: privacy phone search finds the number however it was typed', function () {
    [$yuzu, $c] = lead_admin();
    $ids = [];
    foreach (['call me on 050 123 4567', 'my number 971501234567', 'whatsapp +971-50-123-4567 pls', 'رقمي ٠٥٠١٢٣٤٥٦٧', 'or (050) 1234567.'] as $i => $text) {
        $ids[] = (int) $yuzu->store()->conversation(security_chat($yuzu, $text, '10.2.0.' . $i))['id'];
    }
    $bystanders = [];
    foreach (['call 050 123 4568', 'ref 15012345670', 'id 9715012345678'] as $i => $text) {
        $bystanders[] = (int) $yuzu->store()->conversation(security_chat($yuzu, $text, '10.3.0.' . $i))['id'];
    }
    $f = $c->json('POST', '/api/privacy/find', ['phone' => '+971501234567']);
    $found = array_merge(array_column($f['conversations'], 'id'), array_column($f['mentions'] ?? [], 'id'));
    sort($found);
    T::same($ids, $found);
});

T::test('security: chats that only mention the person are listed separately, not exported or erased', function () {
    [$yuzu, $c] = lead_admin();
    $api = $yuzu->api();
    // Sara's own chat, linked through her lead
    $own = security_chat($yuzu, 'Do you have villas?', '10.4.0.1');
    $api->handle(api_request('POST', '/lead', lead_body([], ['conversation' => $own]), 'https://example.ae', '10.4.0.1'));
    // Someone else talking about Sara
    $mention = security_chat($yuzu, 'My colleague sara@example.com asked me to ask about prices', '10.4.0.2');
    $ownId = (int) $yuzu->store()->conversation($own)['id'];
    $mentionId = (int) $yuzu->store()->conversation($mention)['id'];

    $f = $c->json('POST', '/api/privacy/find', ['email' => 'sara@example.com']);
    T::same([$ownId], array_column($f['conversations'], 'id'));
    T::same([$mentionId], array_column($f['mentions'], 'id'));

    $x = json_decode($c->call('POST', '/api/privacy/export', ['email' => 'sara@example.com'])->body, true);
    T::same([$ownId], array_column($x['conversations'], 'id'));
    T::notContains('colleague', json_encode($x));

    $e = $c->json('POST', '/api/privacy/erase', ['email' => 'sara@example.com', 'confirm' => true]);
    T::same(1, $e['leads']);
    T::same(1, $e['conversations']);
    T::same([$mentionId], array_column($e['mentions'], 'id'));
    T::same(null, $yuzu->store()->conversation($own));
    T::true($yuzu->store()->conversation($mention) !== null, 'mention-only chat left for the admin');
});

T::test('security: mention matching helpers', function () {
    T::true(Store::mentionsEmail('Mail SARA@Example.com.', 'sara@example.com'));
    T::true(Store::mentionsEmail('<sara@example.com>', 'sara@example.com'));
    T::false(Store::mentionsEmail('ahmad@gmail.com', 'mad@gmail.com'));
    T::false(Store::mentionsEmail('a.mad@gmail.com', 'mad@gmail.com'));
    T::false(Store::mentionsEmail('mad@gmail.company.com', 'mad@gmail.com'));
    T::false(Store::mentionsEmail('mad@gmail.co', 'mad@gmail.com'));

    T::true(Store::mentionsPhone('call 050 123 4567 now', '+971501234567'));
    T::true(Store::mentionsPhone('0501234567 or 042345678', '+97142345678'));
    T::true(Store::mentionsPhone('nums: 0501234567 0521112222', '+971521112222'));
    T::true(Store::mentionsPhone('00971 50 123 4567', '+971501234567'));
    T::false(Store::mentionsPhone('1501234567', '+971501234567'));
    T::false(Store::mentionsPhone('order 2024-05-01 1234567', '+971501234567'));
});

T::test('security: Request::cleanServer and cleanQuery keep text only', function () {
    $s = \Yuzu\Http\Request::cleanServer(['HTTP_X' => "a\x00b\r\nc", 'REQUEST_METHOD' => 'POST', 'N' => 5, 'ARR' => ['x'], 7 => 'num', 'BAD' => "\xff\xfe"]);
    T::same(['HTTP_X' => 'abc', 'REQUEST_METHOD' => 'POST', 'N' => '5', 'BAD' => ''], $s);
    $q = \Yuzu\Http\Request::cleanQuery(['page' => '2', 'q' => " مرحبا\x07 ", 'url' => '/%D8%A7', 'arr' => ['x'], 'bad key' => 'x']);
    T::same(['page' => '2', 'q' => 'مرحبا', 'url' => '/%D8%A7'], $q);
});

T::test('security: WpdbDriver reads the MySQL error number from $wpdb\'s message', function () {
    $n = static fn (string $m) => \Yuzu\Store\WpdbDriver::errorNumber($m);
    T::same(1213, $n('Deadlock found when trying to get lock; try restarting transaction'));
    T::same(1205, $n('Lock wait timeout exceeded; try restarting transaction'));
    T::same(1062, $n("Duplicate entry 'a' for key 'u'"));
    T::same(1146, $n("Table 'wp.wp_yuzu_nope' doesn't exist"));
    T::same(0, $n('You have an error in your SQL syntax'));
    T::same(0, $n(''));
});

<?php

declare(strict_types=1);

use Yuzu\Ai\Cost;
use Yuzu\Ai\Hold;
use Yuzu\Ai\Price;
use Yuzu\Providers\Result;

// spec/v0.2.md 3.3

function cost_result(string $status, ?int $http, ?int $in = null, ?int $out = null, string $text = ''): Result
{
    $r = new Result();
    $r->status = $status;
    $r->ok = $status === 'ok';
    $r->httpStatus = $http;
    $r->inputTokens = $in;
    $r->outputTokens = $out;
    $r->text = $text;
    return $r;
}

function cost_hold(int $micros = 5000): Hold
{
    return new Hold(1, '2026-12', $micros, 'acme:m');
}

T::test('cost: token estimates are bytes / 3 rounded up; messages add 4 each and 3', function () {
    T::same(0, Cost::tokens(''));
    T::same(1, Cost::tokens('a'));
    T::same(1, Cost::tokens('abc'));
    T::same(2, Cost::tokens('abcd'));
    T::same(3 + (1 + 4) + (2 + 4), Cost::messageTokens([['role' => 'system', 'content' => 'abc'], ['role' => 'user', 'content' => 'abcdef']]));
    T::same(3, Cost::messageTokens([]));
    T::true(Cost::messageTokens([['role' => 'user', 'content' => [['type' => 'text', 'text' => 'hi']]]]) > 3 + 4, 'structured content is counted, not ignored');
});

T::test('cost: exact tokens', function () {
    $r = cost_result('ok', 200, 1000, 500, 'answer');
    $micros = Cost::of($r, new Price(0.15, 0.6, 'catalog'), [['role' => 'user', 'content' => 'q']], cost_hold());
    T::same(150 + 300, $micros);
    T::same(450, $r->costMicros);
    T::false($r->tokensEstimated);
    T::same('paid', $r->billing);
});

T::test('cost: missing usage estimated from bytes/3 and flagged', function () {
    $messages = [['role' => 'user', 'content' => str_repeat('x', 300)]]; // 100 + 4 + 3 = 107
    $r = cost_result('ok', 200, null, null, str_repeat('y', 90)); // 30
    T::same(107 + 30 * 2, Cost::of($r, new Price(1.0, 2.0, 'owner'), $messages, cost_hold()));
    T::true($r->tokensEstimated);
    // Only output missing: the reported input count is used.
    $r = cost_result('ok', 200, 50, null, str_repeat('y', 90));
    T::same(50 + 60, Cost::of($r, new Price(1.0, 2.0, 'owner'), $messages, cost_hold()));
    T::true($r->tokensEstimated);
    // Empty text: output is max_tokens when given, else the full hold.
    $r = cost_result('malformed', 200, 10, null, '');
    T::same(10 + 1200 * 2, Cost::of($r, new Price(1.0, 2.0, 'owner'), $messages, cost_hold(), 1200));
    $r = cost_result('malformed', 200, 10, null, '');
    T::same(5000, Cost::of($r, new Price(1.0, 2.0, 'owner'), $messages, cost_hold()));
    T::true($r->tokensEstimated);
});

T::test('cost: arabic estimate errs high', function () {
    $arabic = 'مرحبا، كيف يمكنني مساعدتك اليوم في متجرنا؟';
    $letters = mb_strlen($arabic);
    $tokens = Cost::tokens($arabic);
    T::same((int) ceil(strlen($arabic) / 3), $tokens);
    T::true($tokens >= (int) ceil($letters * 0.6), 'about 2/3 token per letter');
    T::true($tokens > (int) ceil($letters / 4), 'more than the English rule of thumb');
});

T::test('cost: 4xx and 5xx cost 0', function () {
    foreach ([[400, 'bad_request'], [401, 'auth'], [402, 'billing'], [429, 'rate_limited'], [500, 'server_error'], [503, 'server_error']] as [$http, $status]) {
        $r = cost_result($status, $http, 100, 100);
        T::same(0, Cost::of($r, new Price(1.0, 2.0, 'owner'), [], cost_hold()), (string) $http);
        T::false($r->tokensEstimated);
        T::same('paid', $r->billing);
    }
});

T::test('cost: timeout costs the full hold', function () {
    foreach ([['timeout', null], ['network', null], ['network', 0], ['timeout', 0]] as [$status, $http]) {
        $r = cost_result($status, $http);
        T::same(5000, Cost::of($r, new Price(1.0, 2.0, 'owner'), [], cost_hold()), $status);
        T::true($r->tokensEstimated);
        T::same(5000, $r->costMicros);
    }
    // A provider that reports no HTTP status but answered ok is priced as a 200.
    $r = cost_result('ok', null, 10, 10, 'hi');
    T::same(30, Cost::of($r, new Price(1.0, 2.0, 'owner'), [], cost_hold()));
    T::false($r->tokensEstimated);
});

T::test('cost: micros rounding up', function () {
    T::same(1, Cost::of(cost_result('ok', 200, 1, 0, 'x'), new Price(0.15, 0.6, 'catalog'), [], cost_hold()), '0.15 micro → 1');
    T::same(150, Cost::of(cost_result('ok', 200, 1000, 0, 'x'), new Price(0.15, 0.6, 'catalog'), [], cost_hold()), 'no float noise');
    T::same(151, Cost::of(cost_result('ok', 200, 1001, 0, 'x'), new Price(0.15, 0.6, 'catalog'), [], cost_hold()), '150.15 → 151');
    T::same(0, Cost::of(cost_result('ok', 200, 0, 0, 'x'), new Price(0.15, 0.6, 'catalog'), [], cost_hold()));
});

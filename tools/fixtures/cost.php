<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/cost.json from the PHP core's Ai\Cost and Ai\Price (spec/v0.3.md 21.5).
 *   php tools/fixtures/cost.php           write spec/fixtures/cost.json
 *   php tools/fixtures/cost.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 *
 * Every input goes through json_encode/json_decode before it is priced, so the expectations are
 * computed from exactly what a runner reads back. Prices are written as decimals (0.15, 2.5) and
 * results are integers, so the output is the same on every PHP version and platform. Token counts
 * stay at or below 2^53 - 1 so a JavaScript runner reads them exactly.
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Ai\Cost;
use Yuzu\Ai\Hold;
use Yuzu\Ai\Price;
use Yuzu\Providers\Result;

const JSON_FLAGS = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR;

/** The value as a runner sees it after reading the fixture. */
function round_trip(mixed $value): mixed
{
    return json_decode(json_encode($value, JSON_THROW_ON_ERROR), true, 512, JSON_THROW_ON_ERROR);
}

/** @return array{micros?: int, error?: string} */
function micros_or_error(callable $fn): array
{
    try {
        return ['micros' => $fn()];
    } catch (OverflowException) {
        return ['error' => 'overflow'];
    } catch (InvalidArgumentException) {
        return ['error' => 'invalid'];
    }
}

// --- Cost::tokens ------------------------------------------------------------------------------
$tokens = [
    '', 'a', 'ab', 'abc', 'abcd', 'abcde', 'abcdef', 'abcdefg', 'hello world', str_repeat('x', 299),
    str_repeat('x', 300), str_repeat('x', 301), str_repeat('y', 3000), "line one\nline two", "tab\tand\0null",
    'é', 'éé', 'ب', 'مرحبا', 'مرحبا، كيف يمكنني مساعدتك اليوم في متجرنا؟', '٢٠٢٦', 'ﷺ', '€', '中文', '中文字',
    '😀', '😀😀', '👍🏽', '👨‍👩‍👧', "e\u{0301}", "zwj\u{200D}joiner", "\u{FEFF}", "\u{10FFFF}", 'Villa فيلا 3 😀',
];

// --- Cost::messageTokens -----------------------------------------------------------------------
$messages = [
    [],
    [['role' => 'user', 'content' => '']],
    [['role' => 'user', 'content' => 'a']],
    [['role' => 'system', 'content' => 'abc'], ['role' => 'user', 'content' => 'abcdef']],
    [['role' => 'system', 'content' => 'You are a helpful assistant.'], ['role' => 'user', 'content' => 'Hi'], ['role' => 'assistant', 'content' => 'Hello! How can I help?'], ['role' => 'user', 'content' => 'Prices?']],
    [['role' => 'user', 'content' => str_repeat('x', 300)]],
    [['role' => 'user', 'content' => 'مرحبا، كيف حالك؟']],
    [['role' => 'user', 'content' => 'emoji 😀 👍🏽']],
    // structured content: counted as its JSON (unescaped unicode and slashes)
    [['role' => 'user', 'content' => [['type' => 'text', 'text' => 'hi']]]],
    [['role' => 'user', 'content' => [['type' => 'text', 'text' => 'مرحبا']]]],
    [['role' => 'user', 'content' => [['type' => 'text', 'text' => 'look'], ['type' => 'image_url', 'image_url' => ['url' => 'https://example.ae/a/b.png']]]]],
    [['role' => 'user', 'content' => ['type' => 'text', 'text' => 'object, not list']]],
    [['role' => 'user', 'content' => [['type' => 'text', 'text' => "quote \" backslash \\ newline \n tab \t"]]]],
    [['role' => 'user', 'content' => [['type' => 'text', 'text' => "line sep \u{2028} para sep \u{2029}"]]]],
    [['role' => 'user', 'content' => [['type' => 'text', 'text' => "control \u{0001} del \u{007F} nbsp \u{00A0}"]]]],
    [['role' => 'user', 'content' => [['n' => 42, 'x' => 1.5, 'neg' => -7, 't' => true, 'f' => false, 'z' => null]]]],
    [['role' => 'user', 'content' => []]],
    [['role' => 'user', 'content' => [[]]]],
    [['role' => 'user', 'content' => ['nested' => ['deeper' => ['deepest' => '😀/x']]]]],
    [['role' => 'user', 'content' => 42]],
    [['role' => 'user', 'content' => 0]],
    [['role' => 'user', 'content' => true]],
    [['role' => 'user', 'content' => false]],
    // missing or null content counts as ''
    [['role' => 'user']],
    [['role' => 'user', 'content' => null]],
    [[]],
    [['content' => 'no role']],
    // a message that is not an array is counted as the content itself (its JSON when not a string)
    ['plain string message'],
    [''],
    ['مرحبا'],
    [42],
    [null],
    [true],
    [['list', 'without', 'content']],
    [['role' => 'user', 'content' => 'a'], 'b', null, ['role' => 'assistant'], ['role' => 'user', 'content' => [['type' => 'text', 'text' => 'c']]]],
];

// --- Price::micros -----------------------------------------------------------------------------
$micros = [
    // [input price, output price, in tokens, out tokens]
    [0, 0, 0, 0],
    [0, 0, 1000000, 1000000],
    [0.15, 0.6, 0, 0],
    [0.15, 0.6, 1, 0],
    [0.15, 0.6, 0, 1],
    [0.15, 0.6, 1000, 0],
    [0.15, 0.6, 1001, 0],
    [0.15, 0.6, 1000, 500],
    [0.15, 0.6, 1000000, 1000000],
    [0.1, 0.2, 10, 10],
    [0.1, 0.2, 3, 0],
    [0.3, 0, 10, 0],
    [0.7, 0.7, 1000, 1000],
    [1, 2, 107, 30],
    [1, 2, 1, 1],
    [2.5, 10, 12345, 6789],
    [3, 15, 1000000, 1000000],
    [0.000001, 0, 1, 0],
    [0.000001, 0, 1000000, 0],
    [0.000001, 0, 1000001, 0],
    [0.0000004, 0, 1000000, 0],
    [0.0000005, 0, 1000000, 0],
    [0.0000006, 0, 1000000, 0],
    [0.075, 0.3, 333, 333],
    [1.23456789, 0, 1000000, 0],
    // large values: (int) units up to PHP_INT_MAX
    [1, 1, 9000000000000, 0],
    [1, 0, 9223372036854, 0],
    [1, 0, 9223372036855, 0],
    [1, 1, 4611686018427, 4611686018427],
    [1, 1, 4611686018428, 4611686018428],
    [1, 1, 5000000000000, 5000000000000],
    [1, 0, 9007199254740991, 0],
    [0, 0, 9007199254740991, 9007199254740991],
    [0.15, 0.6, 9007199254740991, 0],
    // Price::MAX
    [Price::MAX, Price::MAX, 0, 0],
    [Price::MAX, Price::MAX, 1, 1],
    [Price::MAX, 0, 1000000, 0],
    [Price::MAX, 0, 9223372, 0],
    [Price::MAX, 0, 9223373, 0],
    [0, Price::MAX, 0, 9223372],
    [0, Price::MAX, 0, 9223373],
    [Price::MAX, Price::MAX, 4611686, 4611686],
    [Price::MAX, Price::MAX, 4611687, 4611686],
    [Price::MAX, Price::MAX, 9223372, 9223372],
    // negative token counts
    [1, 1, -1, 0],
    [1, 1, 0, -1],
];

// --- Cost::of ----------------------------------------------------------------------------------
$q = [['role' => 'user', 'content' => 'q']];
$long = [['role' => 'user', 'content' => str_repeat('x', 300)]]; // 100 + 4 + 3 = 107
$arabic = [['role' => 'system', 'content' => 'أنت مساعد'], ['role' => 'user', 'content' => 'مرحبا']];
$structured = [['role' => 'user', 'content' => [['type' => 'text', 'text' => 'hi']]]];
$cheap = [0.15, 0.6];
$owner = [1.0, 2.0];

/**
 * [name, status, ok, http, in, out, text, [input, output], messages, hold micros, max_output_tokens]
 * (max_output_tokens: false = not given)
 */
$of = [
    // 2xx with both token counts → price->micros(in, out)
    ['exact tokens', 'ok', true, 200, 1000, 500, 'answer', $cheap, $q, 5000, false],
    ['exact tokens, 201', 'ok', true, 201, 10, 10, 'hi', $owner, $q, 5000, false],
    ['exact tokens, 299', 'ok', true, 299, 10, 10, 'hi', $owner, $q, 5000, false],
    ['exact tokens, empty answer', 'malformed', false, 200, 10, 0, '', $owner, $q, 5000, false],
    ['exact zero tokens', 'ok', true, 200, 0, 0, 'x', $cheap, [], 5000, false],
    ['exact tokens, 0.15 micro rounds up to 1', 'ok', true, 200, 1, 0, 'x', $cheap, [], 5000, false],
    ['exact tokens, 1000 × 0.15 has no float noise', 'ok', true, 200, 1000, 0, 'x', $cheap, [], 5000, false],
    ['exact tokens, 150.15 rounds up to 151', 'ok', true, 200, 1001, 0, 'x', $cheap, [], 5000, false],
    ['exact tokens above the hold', 'ok', true, 200, 1000000, 1000000, 'x', $owner, $q, 5000, false],
    ['exact tokens, max_output_tokens ignored', 'ok', true, 200, 10, 10, 'hi', $owner, $q, 5000, 1200],
    ['exact tokens, free price', 'ok', true, 200, 1000, 1000, 'hi', [0, 0], $q, 5000, false],
    // no HTTP status but status "ok" → priced as 200
    ['no http status, ok', 'ok', true, null, 10, 10, 'hi', $owner, [], 5000, false],
    ['no http status, ok, usage missing', 'ok', true, null, null, null, str_repeat('y', 90), $owner, $long, 5000, false],
    // 2xx with a count missing → estimated, flagged
    ['usage missing: input from messages, output from text', 'ok', true, 200, null, null, str_repeat('y', 90), $owner, $long, 5000, false],
    ['only output missing: reported input used', 'ok', true, 200, 50, null, str_repeat('y', 90), $owner, $long, 5000, false],
    ['only input missing: reported output used', 'ok', true, 200, null, 30, 'ignored', $owner, $long, 5000, false],
    ['negative counts are missing', 'ok', true, 200, -1, -1, str_repeat('y', 90), $owner, $long, 5000, false],
    ['negative input only', 'ok', true, 200, -5, 30, 'text', $owner, $long, 5000, false],
    ['negative output only', 'ok', true, 200, 50, -5, str_repeat('y', 90), $owner, $long, 5000, false],
    ['usage missing, arabic answer', 'ok', true, 200, null, null, 'مرحبا، كيف يمكنني مساعدتك؟', $cheap, $arabic, 5000, false],
    ['usage missing, structured messages', 'ok', true, 200, null, null, 'hi', $owner, $structured, 5000, false],
    ['usage missing, no messages', 'ok', true, 200, null, null, 'abc', $owner, [], 5000, false],
    ['usage missing, text given, max_output_tokens ignored', 'ok', true, 200, null, null, 'abcdef', $owner, $q, 5000, 1200],
    ['empty text: output is max_output_tokens', 'malformed', false, 200, 10, null, '', $owner, $long, 5000, 1200],
    ['empty text, input missing too: max_output_tokens', 'malformed', false, 200, null, null, '', $owner, $long, 5000, 1200],
    ['empty text: max_output_tokens 0', 'malformed', false, 200, 10, null, '', $owner, $long, 5000, 0],
    ['empty text, no max_output_tokens: the full hold', 'malformed', false, 200, 10, null, '', $owner, $long, 5000, false],
    ['empty text, null max_output_tokens: the full hold', 'malformed', false, 200, 10, null, '', $owner, $long, 5000, null],
    ['empty text, negative max_output_tokens: the full hold', 'malformed', false, 200, 10, null, '', $owner, $long, 5000, -1],
    ['empty text, no max: input cost above the hold wins', 'malformed', false, 200, 10000, null, '', $owner, $long, 5000, false],
    ['empty text, no max, zero hold: input cost', 'malformed', false, 200, null, null, '', $owner, $long, 0, false],
    ['empty text, no max, zero hold, free price', 'malformed', false, 200, null, null, '', [0, 0], $long, 0, false],
    ['estimate above the hold is not capped', 'ok', true, 200, null, null, str_repeat('y', 30000), $owner, $long, 5000, false],
    // 4xx / 5xx → 0
    ['400 costs 0', 'bad_request', false, 400, 100, 100, '', $owner, $q, 5000, false],
    ['401 costs 0', 'auth', false, 401, 100, 100, '', $owner, $q, 5000, false],
    ['402 costs 0', 'billing', false, 402, 100, 100, '', $owner, $q, 5000, false],
    ['404 costs 0', 'not_found', false, 404, null, null, '', $owner, $q, 5000, false],
    ['429 costs 0', 'rate_limited', false, 429, 100, 100, '', $owner, $q, 5000, false],
    ['499 costs 0', 'bad_request', false, 499, null, null, '', $owner, $q, 5000, false],
    ['500 costs 0', 'server_error', false, 500, 100, 100, '', $owner, $q, 5000, false],
    ['503 costs 0', 'server_error', false, 503, null, null, '', $owner, $q, 5000, 1200],
    ['599 costs 0', 'server_error', false, 599, 100, 100, 'text', $owner, $q, 5000, false],
    ['4xx with ok set still costs 0', 'ok', true, 400, 100, 100, 'hi', $owner, $q, 5000, false],
    // no HTTP answer (timeout, network, other) → the full hold, flagged
    ['timeout costs the full hold', 'timeout', false, null, null, null, '', $owner, $q, 5000, false],
    ['network costs the full hold', 'network', false, null, null, null, '', $owner, $q, 5000, false],
    ['network with http 0', 'network', false, 0, null, null, '', $owner, $q, 5000, false],
    ['timeout with http 0', 'timeout', false, 0, null, null, '', $owner, $q, 5000, false],
    ['timeout with counts still costs the hold', 'timeout', false, null, 10, 10, 'partial', $owner, $q, 5000, 1200],
    ['no answer, zero hold', 'network', false, null, null, null, '', $owner, $q, 0, false],
    ['no answer, large hold', 'timeout', false, null, null, null, '', $owner, $q, 9000000000000, false],
    ['http 0 with ok set', 'ok', true, 0, 10, 10, 'hi', $owner, $q, 5000, false],
    ['http 100', 'malformed', false, 100, 10, 10, 'hi', $owner, $q, 5000, false],
    ['http 199', 'malformed', false, 199, 10, 10, 'hi', $owner, $q, 5000, false],
    ['http 302', 'malformed', false, 302, 10, 10, '', $owner, $q, 5000, false],
    ['http 304 with ok set', 'ok', true, 304, 10, 10, 'hi', $owner, $q, 5000, false],
    ['http 399', 'malformed', false, 399, 10, 10, '', $owner, $q, 5000, false],
    ['http 600', 'malformed', false, 600, 10, 10, '', $owner, $q, 5000, false],
    ['http 999', 'malformed', false, 999, 10, 10, '', $owner, $q, 5000, false],
    ['http -1', 'network', false, -1, null, null, '', $owner, $q, 5000, false],
    // other statuses with a 2xx: priced like any 2xx
    ['refused with 200 and usage', 'refused', false, 200, 20, 5, 'I cannot help with that.', $owner, $q, 5000, false],
    ['no http status, not ok, usage given: the full hold', 'refused', false, null, 20, 5, 'no', $owner, $q, 5000, false],
    // Price::MAX and overflow
    ['Price::MAX exact tokens', 'ok', true, 200, 1000, 1000, 'hi', [Price::MAX, Price::MAX], $q, 5000, false],
    ['Price::MAX overflow', 'ok', true, 200, 9223373, 0, 'hi', [Price::MAX, 0], $q, 5000, false],
];

$data = [
    '$comment' => 'Ai\Cost::tokens and messageTokens, Ai\Price::micros (USD per 1M tokens → micro-dollars, '
        . '"error": "overflow" for OverflowException, "invalid" for InvalidArgumentException) and Ai\Cost::of outcomes '
        . '(hold: Hold(1, "2026-12", micros, "acme:m"); max_output_tokens absent = not given; price source "owner"). '
        . 'Generated by tools/fixtures/cost.php from the PHP core; do not edit by hand.',
];

$data['tokens'] = array_map(fn (string $s) => ['input' => $s, 'tokens' => Cost::tokens(round_trip($s))], $tokens);

$data['message_tokens'] = array_map(function (array $m) {
    $m = round_trip($m);
    return ['messages' => $m, 'tokens' => Cost::messageTokens($m)];
}, $messages);

$data['price_micros'] = array_map(function (array $c) {
    [$input, $output, $in, $out] = round_trip($c);
    $price = new Price($input, $output, 'owner');
    return ['input' => $c[0], 'output' => $c[1], 'in' => $in, 'out' => $out] + micros_or_error(fn () => $price->micros($in, $out));
}, $micros);

$data['of'] = array_map(function (array $c) {
    [$name, $status, $ok, $http, $in, $out, $text, [$input, $output], $messages, $holdMicros, $max] = $c;
    $case = [
        'name' => $name,
        'result' => ['status' => $status, 'ok' => $ok, 'http_status' => $http, 'input_tokens' => $in, 'output_tokens' => $out, 'text' => $text],
        'price' => ['input' => $input, 'output' => $output],
        'messages' => $messages,
        'hold' => $holdMicros,
    ];
    if ($max !== false) {
        $case['max_output_tokens'] = $max;
    }
    $case = round_trip($case);

    $r = new Result();
    $r->status = $case['result']['status'];
    $r->ok = $case['result']['ok'];
    $r->httpStatus = $case['result']['http_status'];
    $r->inputTokens = $case['result']['input_tokens'];
    $r->outputTokens = $case['result']['output_tokens'];
    $r->text = $case['result']['text'];
    $price = new Price($case['price']['input'], $case['price']['output'], 'owner');
    $hold = new Hold(1, '2026-12', $case['hold'], 'acme:m');
    $outcome = micros_or_error(fn () => array_key_exists('max_output_tokens', $case)
        ? Cost::of($r, $price, $case['messages'], $hold, $case['max_output_tokens'])
        : Cost::of($r, $price, $case['messages'], $hold));
    if (isset($outcome['micros']) && $outcome['micros'] !== $r->costMicros) {
        throw new LogicException("$name: costMicros differs from the return value");
    }
    $case['expected'] = $outcome + ['tokens_estimated' => $r->tokensEstimated, 'billing' => $r->billing];
    if (isset($outcome['error'])) {
        unset($case['expected']['tokens_estimated']);
    }
    // Keep the prices as written above (round_trip only matters for the runners' view of them).
    $case['price'] = ['input' => $input, 'output' => $output];
    return $case;
}, $of);

$json = json_encode($data, JSON_FLAGS) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__, 2) . '/spec/fixtures/cost.json', $json);
    echo "Wrote spec/fixtures/cost.json\n";
}

<?php

declare(strict_types=1);

use Yuzu\Ai\Cost;
use Yuzu\Ai\Hold;
use Yuzu\Ai\Price;
use Yuzu\Providers\Result;

/** spec/fixtures/cost.json (spec/v0.3.md 21.5): the cases the Node core's Cost and Price ports are tested with. */
function cost_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/cost.json'), true, 512, JSON_THROW_ON_ERROR);
}

/** @return array{micros?: int, error?: string} */
function cost_fixture_outcome(callable $fn): array
{
    try {
        return ['micros' => $fn()];
    } catch (OverflowException) {
        return ['error' => 'overflow'];
    } catch (InvalidArgumentException) {
        return ['error' => 'invalid'];
    }
}

T::test('cost.json: tokens', function () {
    foreach (cost_fixtures()['tokens'] as $c) {
        T::same($c['tokens'], Cost::tokens($c['input']), json_encode($c['input'], JSON_UNESCAPED_UNICODE));
    }
});

T::test('cost.json: messageTokens', function () {
    foreach (cost_fixtures()['message_tokens'] as $c) {
        T::same($c['tokens'], Cost::messageTokens($c['messages']), json_encode($c['messages'], JSON_UNESCAPED_UNICODE));
    }
});

T::test('cost.json: Price::micros', function () {
    foreach (cost_fixtures()['price_micros'] as $c) {
        $price = new Price($c['input'], $c['output'], 'owner');
        $expected = array_intersect_key($c, ['micros' => 1, 'error' => 1]);
        T::same($expected, cost_fixture_outcome(fn () => $price->micros($c['in'], $c['out'])), json_encode($c));
    }
});

T::test('cost.json: Cost::of', function () {
    $cases = cost_fixtures()['of'];
    T::true(count($cases) > 40, 'cost.json has its Cost::of cases');
    foreach ($cases as $c) {
        $r = new Result();
        $r->status = $c['result']['status'];
        $r->ok = $c['result']['ok'];
        $r->httpStatus = $c['result']['http_status'];
        $r->inputTokens = $c['result']['input_tokens'];
        $r->outputTokens = $c['result']['output_tokens'];
        $r->text = $c['result']['text'];
        $price = new Price($c['price']['input'], $c['price']['output'], 'owner');
        $hold = new Hold(1, '2026-12', $c['hold'], 'acme:m');
        $outcome = cost_fixture_outcome(fn () => array_key_exists('max_output_tokens', $c)
            ? Cost::of($r, $price, $c['messages'], $hold, $c['max_output_tokens'])
            : Cost::of($r, $price, $c['messages'], $hold));
        $e = $c['expected'];
        T::same(array_intersect_key($e, ['micros' => 1, 'error' => 1]), $outcome, $c['name']);
        if (isset($e['micros'])) {
            T::same($e['micros'], $r->costMicros, $c['name'] . ' (costMicros)');
            T::same($e['tokens_estimated'], $r->tokensEstimated, $c['name'] . ' (tokensEstimated)');
        }
        T::same($e['billing'], $r->billing, $c['name'] . ' (billing)');
    }
});

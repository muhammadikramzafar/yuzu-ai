<?php

declare(strict_types=1);

/*
 * spec/fixtures/php.json re-checked against PHP's own functions (spec/v0.3.md 22 item 3), so a
 * PHP upgrade that changes round(), casts, json_encode, filter_var, inet_pton… is noticed before
 * the Node core (which reproduces these values) and the PHP core drift apart.
 * Values marked "php_lt_8_3" are what PHP 8.1/8.2 give; 8.3+ must give the main value.
 */

/** @return array<string, mixed> */
function php_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/php.json'), true);
}

/**
 * Runs $check on every case of a group under PHP's fixture settings, collecting all failures.
 * @param callable(array<string, mixed>): void $check
 */
function php_cases(string $group, callable $check): void
{
    $cases = php_fixtures()[$group] ?? [];
    T::true(is_array($cases) && $cases !== [], "php.json has no \"$group\" group");
    $precision = ini_get('precision');
    $serialize = ini_get('serialize_precision');
    ini_set('precision', '14');
    ini_set('serialize_precision', '-1');
    $failures = [];
    try {
        foreach ($cases as $case) {
            try {
                $check($case);
            } catch (\Throwable $e) {
                $failures[] = json_encode($case, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . ': ' . $e->getMessage();
            }
        }
    } finally {
        ini_set('precision', (string) $precision);
        ini_set('serialize_precision', (string) $serialize);
    }
    if ($failures !== []) {
        throw new RuntimeException(count($failures) . " \"$group\" case(s) differ:\n      " . implode("\n      ", $failures));
    }
}

/** A typed fixture value ({"type": "float", "value": "1.0e+15"}) as the PHP value it stands for. */
function php_typed(mixed $in): mixed
{
    if (is_array($in) && isset($in['type']) && array_key_exists('value', $in) && count($in) === 2) {
        return match ($in['type']) {
            'float' => (float) $in['value'],
            'int' => (int) $in['value'],
            default => $in['value'],
        };
    }
    return $in;
}

/** json_decode() turns PHP floats with an integral value (1.0) into ints; compare as numbers. */
function php_same_number(mixed $expected, mixed $actual, string $message = ''): void
{
    if ((is_int($expected) || is_float($expected)) && (is_int($actual) || is_float($actual))) {
        $e = (float) $expected;
        $a = (float) $actual;
        // a float -0.0 is written as -0, which json_decode reads as int 0: the sign of zero is
        // only checked when the expectation is a float
        if ($e === $a && ($e !== 0.0 || !is_float($expected) || fdiv(1, $e) === fdiv(1, $a))) {
            return;
        }
        throw new RuntimeException(($message !== '' ? $message . ': ' : '') . 'expected ' . var_export($expected, true) . ', got ' . var_export($actual, true));
    }
    T::same($expected, $actual, $message);
}

T::test('php.json: round() agrees (PHP < 8.4 pre-rounding and 8.4 on the fixture cases)', function () {
    php_cases('round', fn ($c) => php_same_number($c['out'], round((float) $c['in'][0], $c['in'][1])));
});

T::test('php.json: (int), (float), (string), (bool) casts', function () {
    php_cases('int_cast', fn ($c) => T::same($c['out'], (int) $c['in']));
    php_cases('float_cast', fn ($c) => php_same_number($c['out'], (float) $c['in']));
    php_cases('string_cast', fn ($c) => T::same($c['out'], (string) php_typed($c['in'])));
    php_cases('bool_cast', fn ($c) => T::same($c['out'], (bool) php_typed($c['in'])));
});

T::test('php.json: trim, ltrim, rtrim', function () {
    php_cases('trim', function ($c) {
        $chars = $c['chars'] ?? " \n\r\t\v\0";
        T::same($c['trim'], trim($c['in'], $chars), 'trim');
        T::same($c['ltrim'], ltrim($c['in'], $chars), 'ltrim');
        T::same($c['rtrim'], rtrim($c['in'], $chars), 'rtrim');
    });
});

T::test('php.json: strtolower/strtoupper/ucfirst and mb_ case mapping', function () {
    php_cases('lower', function ($c) {
        T::same($c['strtolower'], strtolower($c['in']), 'strtolower');
        T::same($c['strtoupper'], strtoupper($c['in']), 'strtoupper');
        T::same($c['ucfirst'], ucfirst($c['in']), 'ucfirst');
        T::same($c['mb_strtoupper'], mb_strtoupper($c['in'], 'UTF-8'), 'mb_strtoupper');
        $lower = PHP_VERSION_ID < 80300 && isset($c['php_lt_8_3']['mb_strtolower']) ? $c['php_lt_8_3']['mb_strtolower'] : $c['mb_strtolower'];
        T::same($lower, mb_strtolower($c['in'], 'UTF-8'), 'mb_strtolower');
    });
});

T::test('php.json: strlen, mb_strlen, mb_substr, mb_strrpos, strcmp, explode', function () {
    php_cases('strlen', function ($c) {
        T::same($c['strlen'], strlen($c['in']), 'strlen');
        T::same($c['mb_strlen'], mb_strlen($c['in'], 'UTF-8'), 'mb_strlen');
    });
    php_cases('mb_substr', fn ($c) => T::same($c['out'], mb_substr($c['in'][0], $c['in'][1], $c['in'][2], 'UTF-8')));
    php_cases('mb_strrpos', function ($c) {
        if (isset($c['error'])) {
            T::throws(fn () => mb_strrpos($c['in'][0], $c['in'][1], $c['in'][2], 'UTF-8'), ValueError::class);
            return;
        }
        $r = mb_strrpos($c['in'][0], $c['in'][1], $c['in'][2], 'UTF-8');
        T::same($c['out'], $r === false ? null : $r);
    });
    php_cases('strcmp', fn ($c) => T::same($c['out'], strcmp($c['in'][0], $c['in'][1]) <=> 0));
    php_cases('explode', function ($c) {
        [$d, $s, $limit] = $c['in'];
        T::same($c['out'], $limit === null ? explode($d, $s) : explode($d, $s, $limit));
    });
});

T::test('php.json: number_format, is_numeric', function () {
    php_cases('number_format', fn ($c) => T::same($c['out'], number_format($c['in'][0], $c['in'][1], $c['in'][2], $c['in'][3])));
    php_cases('is_numeric', fn ($c) => T::same($c['out'], is_numeric($c['in'])));
});

T::test('php.json: filter_var INT, FLOAT, BOOLEAN', function () {
    php_cases('validate_int', function ($c) {
        $options = isset($c['range']) ? ['options' => ['min_range' => $c['range']['min'], 'max_range' => $c['range']['max']]] : 0;
        $r = filter_var($c['in'], FILTER_VALIDATE_INT, $options);
        T::same($c['out'], $r === false ? null : $r);
    });
    php_cases('validate_float', function ($c) {
        $r = filter_var($c['in'], FILTER_VALIDATE_FLOAT);
        php_same_number($c['out'], $r === false ? null : $r);
    });
    php_cases('validate_bool', fn ($c) => T::same($c['out'], filter_var($c['in'], FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE)));
});

T::test('php.json: json_encode under the four flag sets, json_decode depth and failures', function () {
    $flags = [
        '0' => 0,
        'JSON_UNESCAPED_UNICODE' => JSON_UNESCAPED_UNICODE,
        'JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES' => JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES,
        'JSON_UNESCAPED_SLASHES' => JSON_UNESCAPED_SLASHES,
    ];
    php_cases('json_encode', function ($c) use ($flags) {
        $value = json_decode($c['json'], true, 512, JSON_THROW_ON_ERROR);
        foreach ($c['out'] as $name => $expected) {
            T::same($expected, json_encode($value, $flags[$name]), (string) $name);
        }
    });
    php_cases('json_decode', function ($c) {
        if (isset($c['nest'])) {
            $n = $c['nest'];
            $text = $c['objects']
                ? str_repeat('{"a":', $n - 1) . '[1]' . str_repeat('}', $n - 1)
                : str_repeat('[', $n) . '1' . str_repeat(']', $n);
            T::same($c['valid'], json_decode($text, true) !== null);
            return;
        }
        $r = json_decode($c['json'], true);
        $ok = json_last_error() === JSON_ERROR_NONE;
        T::same($c['valid'], $ok, 'valid');
        if ($ok) {
            T::same($c['encoded'], json_encode($r, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        }
    });
});

T::test('php.json: base64_decode strict mode', function () {
    php_cases('base64_decode_strict', function ($c) {
        $r = base64_decode($c['in'], true);
        T::same($c['out'], $r === false ? null : bin2hex($r));
    });
});

T::test('php.json: FILTER_VALIDATE_EMAIL', function () {
    php_cases('email', fn ($c) => T::same($c['valid'], filter_var($c['in'], FILTER_VALIDATE_EMAIL) !== false));
});

T::test('php.json: inet_pton, inet_ntop, FILTER_VALIDATE_IP', function () {
    php_cases('inet', function ($c) {
        try {
            $packed = @inet_pton($c['in']);
        } catch (ErrorException) {
            $packed = false; // a build that warns on unparseable input
        }
        T::same($c['pton'], $packed === false ? null : bin2hex($packed), 'inet_pton');
        T::same($c['ntop'], $packed === false ? null : inet_ntop($packed), 'inet_ntop');
        T::same($c['filter'], filter_var($c['in'], FILTER_VALIDATE_IP) !== false, 'FILTER_VALIDATE_IP');
    });
});

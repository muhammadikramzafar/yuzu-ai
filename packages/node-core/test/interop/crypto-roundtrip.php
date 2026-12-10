<?php

declare(strict_types=1);

/*
 * The PHP side of the live crypto round trip (spec/v0.3.md 8.3 item 2). Reads JSON from stdin:
 *
 *   { "secret": "…", "mode": "encrypt", "count": 200 }
 *       → [ { "plain", "context", "field", "stored", "blind" }, … ]  random strings, lengths 0 to 5000
 *         code points with Arabic and astral characters, random contexts
 *   { "secret": "…", "mode": "decrypt", "items": [ { "stored", "context", "field", "plain" }, … ] }
 *       → [ { "plain": <decrypted or null>, "blind": <blindIndex(field, plain)> }, … ]
 */

require dirname(__DIR__, 4) . '/packages/php-core/autoload.php';

use Yuzu\Support\Crypto;

$in = json_decode((string) stream_get_contents(STDIN), true, 512, JSON_THROW_ON_ERROR);
$crypto = new Crypto($in['secret']);

/** Random text of $min to $max code points from ASCII, Arabic, CJK, emoji and other astral ranges. */
function random_text(int $min, int $max): string
{
    $ranges = [[0x20, 0x7e], [0x0600, 0x06ff], [0x4e00, 0x4e80], [0x1f600, 0x1f64f], [0x1d100, 0x1d1ff], [0x00a0, 0x00ff], [0x0a, 0x0a]];
    $len = random_int($min, $max);
    $out = '';
    for ($i = 0; $i < $len; $i++) {
        [$lo, $hi] = $ranges[random_int(0, count($ranges) - 1)];
        $out .= mb_chr(random_int($lo, $hi), 'UTF-8');
    }
    return $out;
}

$out = [];
if ($in['mode'] === 'encrypt') {
    for ($i = 0; $i < $in['count']; $i++) {
        $plain = match ($i) { 0 => '', 1 => random_text(5000, 5000), default => random_text(0, 5000) };
        $context = random_text(0, 30);
        $field = ['phone', 'email', 'name', random_text(1, 8)][$i % 4];
        $out[] = ['plain' => $plain, 'context' => $context, 'field' => $field, 'stored' => $crypto->encrypt($plain, $context), 'blind' => $crypto->blindIndex($field, $plain)];
    }
} else {
    foreach ($in['items'] as $item) {
        $out[] = ['plain' => $crypto->decrypt($item['stored'], $item['context']), 'blind' => $crypto->blindIndex($item['field'], $item['plain'])];
    }
}
echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);

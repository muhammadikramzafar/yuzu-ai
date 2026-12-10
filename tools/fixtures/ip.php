<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/ip.json from the PHP core's IpGuard (spec/v0.3.md 21.5).
 *   php tools/fixtures/ip.php           write spec/fixtures/ip.json
 *   php tools/fixtures/ip.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 *
 * Every input is written in a form that glibc's inet_pton (Linux PHP) and the Windows build parse
 * the same way: range boundaries are spelled out by this script (hex groups, longest zero run as
 * "::", no dotted IPv4 tail), never with inet_ntop, whose output differs between platforms.
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Support\IpGuard;

/** Text form of 4 or 16 packed bytes, independent of the platform's inet_ntop. */
function ip_text(string $packed): string
{
    if (strlen($packed) === 4) {
        return implode('.', array_map('ord', str_split($packed)));
    }
    $words = array_values(unpack('n8', $packed));
    $bestBase = -1;
    $bestLen = 0;
    for ($i = 0; $i < 8; $i++) {
        $len = 0;
        while ($i + $len < 8 && $words[$i + $len] === 0) {
            $len++;
        }
        if ($len > $bestLen) {
            $bestBase = $i;
            $bestLen = $len;
        }
    }
    if ($bestLen < 2) {
        return implode(':', array_map('dechex', $words));
    }
    $head = implode(':', array_map('dechex', array_slice($words, 0, $bestBase)));
    $tail = implode(':', array_map('dechex', array_slice($words, $bestBase + $bestLen)));
    return $head . '::' . $tail;
}

/** Packed address plus $delta (-1 or +1), or null when it would wrap around. */
function ip_step(string $packed, int $delta): ?string
{
    $bytes = array_map('ord', str_split($packed));
    for ($i = count($bytes) - 1; $i >= 0; $i--) {
        $bytes[$i] += $delta;
        if ($bytes[$i] >= 0 && $bytes[$i] <= 255) {
            return implode('', array_map('chr', $bytes));
        }
        $bytes[$i] &= 0xff;
    }
    return null;
}

/** @return array{0: string, 1: string} first and last packed address of a CIDR range */
function cidr_bounds(string $cidr): array
{
    [$net, $bits] = explode('/', $cidr);
    $packed = inet_pton($net);
    if ($packed === false) {
        throw new RuntimeException("bad CIDR $cidr");
    }
    $first = '';
    $last = '';
    $bits = (int) $bits;
    foreach (str_split($packed) as $i => $byte) {
        $keep = max(0, min(8, $bits - 8 * $i));
        $mask = (0xff << (8 - $keep)) & 0xff;
        $first .= chr(ord($byte) & $mask);
        $last .= chr((ord($byte) & $mask) | (~$mask & 0xff));
    }
    return [$first, $last];
}

$guard = new ReflectionClass(IpGuard::class);
$ranges = array_merge($guard->getConstant('BLOCKED4'), $guard->getConstant('BLOCKED6'));

$inputs = [];
foreach ($ranges as $cidr) {
    [$first, $last] = cidr_bounds($cidr);
    foreach ([ip_step($first, -1), $first, $last, ip_step($last, 1)] as $packed) {
        if ($packed !== null) {
            $inputs[] = ip_text($packed);
        }
    }
}

$inputs = array_merge($inputs, [
    // IPv4-compatible ::a.b.c.d (always private: ::/96)
    '::8.8.8.8', '::127.0.0.1', '::0.0.0.1',
    // IPv4-mapped ::ffff:a.b.c.d, judged by the IPv4 inside
    '::ffff:8.8.8.8', '::ffff:1.1.1.1', '::ffff:93.184.216.34', '::ffff:127.0.0.1', '::ffff:10.0.0.1',
    '::ffff:192.168.1.1', '::ffff:169.254.169.254', '::ffff:100.64.0.1', '::ffff:0.0.0.0',
    '::FFFF:8.8.8.8', '0:0:0:0:0:ffff:8.8.8.8', '::ffff:808:808', '::ffff:7f00:1', '0:0:0:0:0:ffff:a00:1',
    // SIIT ::ffff:0:a.b.c.d
    '::ffff:0:8.8.8.8', '::ffff:0:127.0.0.1', '::ffff:0:808:808',
    // NAT64 and local-use NAT64
    '64:ff9b::8.8.8.8', '64:ff9b::127.0.0.1', '64:ff9b::808:808', '64:ff9b:1::8.8.8.8', '64:ff9b:1:ffff::1',
    // 6to4 and Teredo
    '2002:808:808::1', '2002:7f00:1::', '2002:c0a8:101::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001::1',
    // brackets and padding
    '[2001:db8::1]', '[2606:4700:4700::1111]', '[::1]', '[8.8.8.8]', ' 8.8.8.8 ', "\t8.8.8.8\t", ' [::ffff:8.8.8.8] ',
    ' 127.0.0.1', '[[1.1.1.1]]', "8.8.8.8\n",
    // public
    '8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:80b::200e',
    '2606:4700::1111', '2001:4860:4860:0000:0000:0000:0000:8888',
    // unparseable
    '', ' ', 'abc', 'not an ip', '1.2.3', '1.2.3.4.5', '01.2.3.4', '1.2.3.04', '1.2.3.4.', '.1.2.3.4', '999.1.1.1', '256.0.0.1',
    'fe80::1%eth0', '::1%1', '1::2::3', ':::', '12345::1', 'g::1', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7', '::ffff:1.2.3',
    '::ffff:256.1.1.1', '0x7f.0.0.1', '127.1', '2130706433', 'localhost', '8.8.8.8/32', '[8.8.8.8',
]);

$cases = [];
$seen = [];
foreach ($inputs as $ip) {
    if (isset($seen[$ip])) {
        continue;
    }
    $seen[$ip] = true;
    $cases[] = ['ip' => $ip, 'private' => IpGuard::isPrivate($ip)];
}

$data = [
    '$comment' => 'IpGuard::isPrivate for every blocked range (first, last and the address just outside on each side), '
        . 'embedded IPv4 forms, brackets and padding, public and unparseable input. '
        . 'Generated by tools/fixtures/ip.php from the PHP core; do not edit by hand.',
    'is_private' => $cases,
];

$json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__, 2) . '/spec/fixtures/ip.json', $json);
}

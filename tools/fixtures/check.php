<?php

declare(strict_types=1);

/*
 * Re-generates every fixture from the PHP core and compares it byte for byte with the committed
 * file, so the expectations both cores test against stay PHP's (spec/v0.3.md 18.1, job fixtures-php).
 *
 *   php tools/fixtures/check.php           all generators
 *   php tools/fixtures/check.php php ip    only these areas
 *
 * Convention for every tools/fixtures/<area>.php: without arguments it writes its file; with
 * --stdout it prints the same bytes. The file is spec/fixtures/<area>.json unless listed in
 * TARGETS below. Exit 1 when anything differs or a generator fails.
 */

const TARGETS = [
    'schema' => 'packages/node-core/test/schema-snapshot.json',
    'timezones' => 'spec/timezones.json',
];

$root = dirname(__DIR__, 2);
$only = array_slice($argv, 1);
$scripts = glob(__DIR__ . '/*.php') ?: [];
sort($scripts);

$failed = [];
$checked = 0;
foreach ($scripts as $script) {
    $area = basename($script, '.php');
    if ($area === 'check' || ($only !== [] && !in_array($area, $only, true))) {
        continue;
    }
    $target = TARGETS[$area] ?? "spec/fixtures/$area.json";
    $cmd = escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg($script) . ' --stdout';
    $proc = proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, $root);
    if (!is_resource($proc)) {
        $failed[] = "$area: could not start the generator";
        continue;
    }
    $out = (string) stream_get_contents($pipes[1]);
    $err = (string) stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $code = proc_close($proc);
    $checked++;
    if ($code !== 0) {
        $failed[] = "$area: generator exited with $code" . ($err !== '' ? "\n    " . trim($err) : '');
        continue;
    }
    $committed = @file_get_contents("$root/$target");
    if ($committed === false) {
        $failed[] = "$area: $target is missing (run php tools/fixtures/$area.php)";
    } elseif ($committed !== $out) {
        $failed[] = "$area: $target differs from what PHP " . PHP_VERSION . " generates now";
    } else {
        echo "  ok  $target\n";
    }
}

if ($failed !== []) {
    fwrite(STDERR, "\nFixture check FAILED:\n - " . implode("\n - ", $failed) . "\n");
    exit(1);
}
echo "\n$checked fixture file(s) match the PHP core (PHP " . PHP_VERSION . ").\n";
exit(0);

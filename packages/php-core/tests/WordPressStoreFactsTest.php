<?php

declare(strict_types=1);

// The WordPress plugin's host-independent pieces (WooCommerce store facts, the country filter)
// run against stubs in their own PHP process, so the stubbed WordPress functions never meet
// the other core tests. See tests/wp/store_facts_child.php.

T::test('wordpress: store facts and country filter (stubbed WordPress, own process)', function () {
    $child = __DIR__ . '/wp/store_facts_child.php';
    $proc = proc_open([PHP_BINARY, $child], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    if (!is_resource($proc)) {
        throw new RuntimeException('could not start ' . PHP_BINARY);
    }
    $out = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $code = proc_close($proc);
    if ($code !== 0) {
        throw new RuntimeException("child failed ($code):\n" . trim((string) $out));
    }
    T::contains('passed, 0 failed', (string) $out);
    if (preg_match_all('/SKIP [^\n]+/', (string) $out, $m)) {
        echo "\n  " . implode("\n  ", $m[0]) . "\n";
    }
});

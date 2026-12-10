<?php

declare(strict_types=1);

// The WordPress plugin's HTTP transport (Yuzu_AI_Transport) against a stubbed WordPress HTTP
// layer, in its own PHP process so the stubbed WordPress functions never meet the other core
// tests. See tests/wp/transport_child.php.

T::test('wordpress: HTTP transport (stubbed wp_remote_request, own process)', function () {
    $child = __DIR__ . '/wp/transport_child.php';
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
});

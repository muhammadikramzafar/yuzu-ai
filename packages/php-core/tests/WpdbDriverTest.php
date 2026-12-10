<?php

declare(strict_types=1);

// WpdbDriver (the WordPress plugin's database access) against a real MariaDB through a real wpdb class,
// in its own PHP process (wpdb needs stubbed WordPress functions). Needs YUZU_TEST_MYSQL (see MysqlTest.php)
// and a WordPress folder: YUZU_TEST_WP_PATH, else C:/xampp/htdocs/projects/yuzu-wp-test. Skipped without them.
// The tests are mysql_suite.php (the same ones MysqlTest.php runs through PDO, including the budget race)
// plus WpdbDriver's own, in tests/wp/wpdb_child.php.

T::test('wpdb: MySQL behaviour tests, budget race and WpdbDriver tests (real wpdb, own process)', function () {
    $spec = getenv('YUZU_TEST_MYSQL');
    if (!is_string($spec) || $spec === '') {
        return;
    }
    // The bootstrap loads WordPress's class-wpdb.php right away, so check for it here first
    $wp = getenv('YUZU_TEST_WP_PATH');
    $wp = is_string($wp) && $wp !== '' ? $wp : 'C:/xampp/htdocs/projects/yuzu-wp-test';
    if (!is_file(rtrim(str_replace('\\', '/', $wp), '/') . '/wp-includes/class-wpdb.php') || !extension_loaded('mysqli')) {
        echo "\n  SKIP wpdb: no WordPress folder or no mysqli (set YUZU_TEST_WP_PATH)\n";
        return;
    }
    $child = __DIR__ . '/wp/wpdb_child.php';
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
    if (preg_match('/SKIP [^\n]+/', (string) $out, $m)) {
        echo "\n  " . $m[0] . "\n";
    }
});

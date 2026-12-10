<?php

declare(strict_types=1);

use Yuzu\Store\Database;

/*
 * Runs only against a real MySQL/MariaDB test database, e.g.
 *   YUZU_TEST_MYSQL="host=127.0.0.1;port=3306;database=yuzu_core_test;username=root;password="
 * The tables use the prefix "yzt_" and are dropped first, so use an empty test database.
 * The tests themselves are in mysql_suite.php (shared with the wpdb run, WpdbDriverTest.php).
 */
$spec = getenv('YUZU_TEST_MYSQL');
if (is_string($spec) && $spec !== '') {
    $c = [];
    foreach (explode(';', $spec) as $pair) {
        [$k, $v] = array_pad(explode('=', $pair, 2), 2, '');
        $c[trim($k)] = $v;
    }
    require_once __DIR__ . '/mysql_suite.php';
    yuzu_mysql_suite($c, static fn (string $prefix): Database => Database::mysql($c, $prefix), 'mysql', 'mysql');
}

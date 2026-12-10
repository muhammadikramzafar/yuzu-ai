<?php

declare(strict_types=1);

/*
 * Tests of the plain-PHP folder's helpers (app/App.php). Uses the core's tiny runner:
 *   php tests/run.php            all tests
 *   php tests/run.php Request    only files whose name contains "Request"
 */

error_reporting(E_ALL);
ini_set('display_errors', '1');
set_error_handler(static function (int $no, string $msg, string $file, int $line): bool {
    throw new ErrorException($msg, 0, $no, $file, $line);
});

define('YUZU_STANDALONE', true);
$core = dirname(__DIR__, 2) . '/php-core';
require $core . '/autoload.php';
require $core . '/tests/support.php';
require dirname(__DIR__) . '/app/App.php';

$filter = $argv[1] ?? '';
$files = glob(__DIR__ . '/*Test.php') ?: [];
sort($files);
foreach ($files as $file) {
    if ($filter === '' || str_contains(basename($file), $filter)) {
        require $file;
    }
}

exit(T::report());

<?php

declare(strict_types=1);

/*
 * Tiny test runner, so the core has no dev dependencies:
 *   php tests/run.php            all tests
 *   php tests/run.php Router     only files whose name contains "Router"
 */

error_reporting(E_ALL);
ini_set('display_errors', '1');
set_error_handler(static function (int $no, string $msg, string $file, int $line): bool {
    throw new ErrorException($msg, 0, $no, $file, $line);
});

require dirname(__DIR__) . '/autoload.php';
require __DIR__ . '/support.php';

$filter = $argv[1] ?? '';
$files = glob(__DIR__ . '/*Test.php') ?: [];
sort($files);
foreach ($files as $file) {
    if ($filter === '' || str_contains(basename($file), $filter)) {
        require $file;
    }
}

exit(T::report());

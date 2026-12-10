<?php

declare(strict_types=1);

/*
 * A real WordPress wpdb class (wp-includes/class-wpdb.php of a local WordPress) on minimal stubs of the
 * few WordPress functions it calls. For tests only; always in its own PHP process.
 *
 * The WordPress folder: YUZU_TEST_WP_PATH, else the local test site. yuzu_wpdb_available() says whether
 * it is there. yuzu_wpdb_open($c) opens a new wpdb on the MySQL settings $c (same keys as YUZU_TEST_MYSQL).
 */

function yuzu_wpdb_file(): string
{
    $path = getenv('YUZU_TEST_WP_PATH');
    $path = is_string($path) && $path !== '' ? $path : 'C:/xampp/htdocs/projects/yuzu-wp-test';
    return rtrim(str_replace('\\', '/', $path), '/') . '/wp-includes/class-wpdb.php';
}

function yuzu_wpdb_available(): bool
{
    return is_file(yuzu_wpdb_file()) && extension_loaded('mysqli');
}

if (!defined('ABSPATH')) {
    define('ABSPATH', __DIR__ . '/');
}
if (!defined('WPINC')) {
    define('WPINC', 'wp-includes');
}
if (!defined('WP_DEBUG')) {
    define('WP_DEBUG', false);
}
if (!defined('DB_CHARSET')) {
    define('DB_CHARSET', 'utf8mb4');
}
if (!defined('DB_COLLATE')) {
    define('DB_COLLATE', '');
}
/** Filters, as WordPress keeps them. */
$GLOBALS['yuzu_wp_filters'] = [];
if (!function_exists('add_filter')) {
    function add_filter($hook, $cb, $priority = 10, $args = 1)
    {
        $GLOBALS['yuzu_wp_filters'][$hook][$priority][] = $cb;
        return true;
    }
    function has_filter($hook, $cb = false)
    {
        return !empty($GLOBALS['yuzu_wp_filters'][$hook]);
    }
    function apply_filters($hook, $value, ...$args)
    {
        $by = $GLOBALS['yuzu_wp_filters'][$hook] ?? [];
        ksort($by);
        foreach ($by as $cbs) {
            foreach ($cbs as $cb) {
                $value = $cb($value, ...$args);
            }
        }
        return $value;
    }
    function wp_load_translations_early()
    {
    }
    function __($text)
    {
        return $text;
    }
    function is_multisite()
    {
        return false;
    }
    function is_wp_error($thing)
    {
        return $thing instanceof WP_Error;
    }
    function absint($n)
    {
        return abs((int) $n);
    }
    function wp_debug_backtrace_summary()
    {
        return '';
    }
}

if (!class_exists('WP_Error')) {
    class WP_Error
    {
        public function __construct(public $code = '', public $message = '', public $data = '')
        {
        }

        public function get_error_message()
        {
            return $this->message;
        }
    }
}

require_once yuzu_wpdb_file();

/** A new wpdb connected to the database in $c (host, port, database, username, password). */
function yuzu_wpdb_open(array $c): wpdb
{
    $host = ($c['host'] ?? '127.0.0.1') . ':' . ($c['port'] ?? 3306);
    $wpdb = new wpdb((string) $c['username'], (string) $c['password'], (string) $c['database'], $host);
    if (!$wpdb->ready) {
        throw new RuntimeException('wpdb could not connect: ' . $wpdb->last_error);
    }
    return $wpdb;
}

function yuzu_wpdb_database(array $c, string $prefix): Yuzu\Store\Database
{
    return new Yuzu\Store\Database(new Yuzu\Store\WpdbDriver(yuzu_wpdb_open($c)), $prefix);
}

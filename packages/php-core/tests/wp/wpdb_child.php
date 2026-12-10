<?php

declare(strict_types=1);

/*
 * The MySQL behaviour tests (migrations, search, leads, budget, the budget race, cost queries) and
 * WpdbDriver's own tests, run through a real wpdb. Own process (see wpdb_bootstrap.php); started by
 * WpdbDriverTest.php:   YUZU_TEST_MYSQL=... php tests/wp/wpdb_child.php
 */

error_reporting(E_ALL);
ini_set('display_errors', '1');
set_error_handler(static function (int $no, string $msg, string $file, int $line): bool {
    throw new ErrorException($msg, 0, $no, $file, $line);
});

$core = dirname(__DIR__, 2);
require $core . '/autoload.php';
require $core . '/tests/support.php';
require __DIR__ . '/wpdb_bootstrap.php';
require $core . '/tests/mysql_suite.php';

use Yuzu\Store\Database;
use Yuzu\Store\DatabaseException;
use Yuzu\Store\WpdbDriver;

$spec = (string) getenv('YUZU_TEST_MYSQL');
$c = [];
foreach (explode(';', $spec) as $pair) {
    [$k, $v] = array_pad(explode('=', $pair, 2), 2, '');
    $c[trim($k)] = $v;
}
if ($spec === '' || !yuzu_wpdb_available()) {
    echo "SKIP wpdb tests (need YUZU_TEST_MYSQL and a WordPress folder: YUZU_TEST_WP_PATH)\n0 passed, 0 failed\n";
    exit(0);
}

// The same behaviour tests as MysqlTest.php, through wpdb.
yuzu_mysql_suite($c, static fn (string $prefix): Database => yuzu_wpdb_database($c, $prefix), 'wpdb', 'wpdb');

// ---- WpdbDriver itself ----------------------------------------------------------------

$fresh = static function () use ($c): Database {
    $db = yuzu_wpdb_database($c, 'yzw_');
    $db->exec('DROP TABLE IF EXISTS yzw_t');
    $db->exec('CREATE TABLE yzw_t (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, n BIGINT NULL, s VARCHAR(100) NULL, u VARCHAR(20) NOT NULL DEFAULT \'\', UNIQUE KEY uk (u)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    return $db;
};

T::test('wpdb driver: values keep their types, quotes and percent signs survive, NULL is NULL', function () use ($fresh) {
    $db = $fresh();
    $id = $db->insert('t', ['n' => 7, 's' => "O'Brien 100% \"x\" ? \\ {t} %s %d متجر 😀", 'u' => 'a']);
    T::same(1, $id);
    T::same(2, $db->insert('t', ['n' => null, 's' => null, 'u' => 'b']));
    $row = $db->one('SELECT * FROM {t} WHERE id = ?', [1]);
    T::same("O'Brien 100% \"x\" ? \\ {t} %s %d متجر 😀", $row['s']);
    T::same('7', $row['n']);
    T::same(null, $db->one('SELECT n FROM {t} WHERE id = 2')['n']);
    T::same(null, $db->one('SELECT * FROM {t} WHERE id = ?', [99]));
    T::same(2, count($db->all('SELECT id FROM {t} ORDER BY id')));
    T::same(['id' => '1'], $db->one('SELECT id FROM {t} WHERE s LIKE ? AND n = ?', ['O\'B%', 7]));
    T::same('1', $db->value('SELECT ? + 1', [0]));
    T::same(null, $db->value('SELECT s FROM {t} WHERE id = 2'));
    // a ? inside a quoted literal is not a placeholder
    T::same('?', $db->value("SELECT '?' FROM {t} WHERE id = ?", [1]));
    // integer comparison, as the budget SQL needs: 10 < 9 is false as numbers, true as text
    T::same(0, (int) $db->value('SELECT 9 > ?', [10]));
    T::same(1, (int) $db->value('SELECT ? > 9', [10]));
    T::same(['id' => '1'], $db->one('SELECT id FROM {t} WHERE n < ? ORDER BY id', [10]));
    T::throws(fn () => $db->run('SELECT ?, ?', [1]), InvalidArgumentException::class);
    T::throws(fn () => $db->run('SELECT ?', [1, 2]), InvalidArgumentException::class);
});

T::test('wpdb driver: rows affected count changed rows; insertIgnore and replace', function () use ($fresh) {
    $db = $fresh();
    $db->insert('t', ['n' => 1, 'u' => 'a']);
    T::same(1, $db->run('UPDATE {t} SET n = ? WHERE u = ?', [2, 'a'])->rowCount());
    T::same(0, $db->run('UPDATE {t} SET n = ? WHERE u = ?', [2, 'a'])->rowCount(), 'unchanged row is not counted, like PDO');
    T::same(0, $db->run('UPDATE {t} SET n = ? WHERE u = ?', [2, 'zz'])->rowCount());
    T::same(true, $db->insertIgnore('t', ['n' => 3, 'u' => 'b']));
    T::same(false, $db->insertIgnore('t', ['n' => 4, 'u' => 'b']));
    $db->replace('t', ['id' => 1, 'n' => 9, 'u' => 'a']);
    T::same('9', $db->value('SELECT n FROM {t} WHERE id = 1'));
    T::same(2, $db->run('DELETE FROM {t}')->rowCount());
});

T::test('wpdb driver: errors become DatabaseException with the MySQL error number, and nothing is printed', function () use ($fresh) {
    $db = $fresh();
    $w = (new ReflectionProperty(WpdbDriver::class, 'wpdb'))->getValue($db->connection());
    $w->show_errors(true); // like WP_DEBUG: wpdb would print SQL errors
    $w->suppress_errors(false);
    $db->insert('t', ['u' => 'a']);
    ob_start();
    try {
        $db->insert('t', ['u' => 'a']);
        $e = null;
    } catch (DatabaseException $e) {
    }
    $printed = ob_get_clean();
    T::true($e instanceof DatabaseException, 'duplicate key throws');
    T::same(1062, Database::errorNumber($e));
    T::true(Database::isError($e));
    T::same('', (string) $printed, 'no SQL error printed');
    T::throws(fn () => $db->run('SELECT * FROM {nope}'), DatabaseException::class);
    T::same(1146, Database::errorNumber((function () use ($db) {
        try {
            $db->run('SELECT * FROM {nope}');
        } catch (DatabaseException $e) {
            return $e;
        }
    })()));
    // the driver put wpdb's error settings back
    T::same(true, $w->show_errors);
    T::same(false, $w->suppress_errors);
});

T::test('wpdb driver: transactions commit, roll back, and use savepoints inside an open one', function () use ($fresh) {
    $db = $fresh();
    T::same(false, $db->inTransaction());
    $db->transaction(function (Database $d) {
        T::same(true, $d->inTransaction());
        $d->insert('t', ['u' => 'a']);
    });
    T::same(false, $db->inTransaction());
    T::same('1', $db->value('SELECT COUNT(*) FROM {t}'));

    try {
        $db->transaction(function (Database $d) {
            $d->insert('t', ['u' => 'b']);
            throw new RuntimeException('boom');
        });
    } catch (RuntimeException) {
    }
    T::same('1', $db->value('SELECT COUNT(*) FROM {t}'), 'rolled back');
    T::same(false, $db->inTransaction());

    // an inner transaction rolls back to its savepoint only; the outer one commits
    $db->transaction(function (Database $d) {
        $d->insert('t', ['u' => 'c']);
        try {
            $d->transaction(function (Database $d) {
                $d->insert('t', ['u' => 'd']);
                throw new RuntimeException('inner');
            });
        } catch (RuntimeException) {
        }
        T::same(true, $d->inTransaction());
        $d->transaction(fn (Database $d) => $d->insert('t', ['u' => 'e']));
    });
    T::same(['a', 'c', 'e'], array_column($db->all('SELECT u FROM {t} ORDER BY id'), 'u'));
});

T::test('wpdb driver: a lock wait timeout carries its error number', function () use ($c, $fresh) {
    $a = $fresh();
    $b = yuzu_wpdb_database($c, 'yzw_');
    $a->insert('t', ['u' => 'x']);
    $a->insert('t', ['u' => 'y']);
    // a locks x then wants y; b locks y then wants x
    $a->connection()->begin();
    $b->connection()->begin();
    $a->run("UPDATE {t} SET n = 1 WHERE u = 'x'");
    $b->run("UPDATE {t} SET n = 1 WHERE u = 'y'");
    // b now wants a's row: with a 1 second timeout it fails with 1205 (the budget code retries 1205 and 1213 alike)
    $b->exec('SET SESSION innodb_lock_wait_timeout = 1');
    $code = 0;
    try {
        $b->run("UPDATE {t} SET n = 2 WHERE u = 'x'");
    } catch (DatabaseException $e) {
        $code = Database::errorNumber($e);
    }
    T::same(1205, $code, 'lock wait timeout carries its number');
    $b->connection()->rollBack();
    $a->connection()->rollBack();
    T::same(false, $a->inTransaction());
});

T::test('wpdb driver: the PDO classes are not needed (WpdbDriver, Result, Driver, Schema never touch them)', function () {
    foreach (['WpdbDriver.php', 'Result.php', 'Driver.php', 'DatabaseException.php', 'Schema.php'] as $f) {
        $code = (string) file_get_contents(dirname(__DIR__, 2) . '/src/Store/' . $f);
        $code = (string) preg_replace('~/\*.*?\*/|//[^\n]*~s', '', $code);
        T::same(0, preg_match('/\bPDO\b/', $code), $f . ' uses PDO');
    }
});

T::test('wpdb driver: an install made through PDO keeps all its data (same tables, same prefix)', function () use ($c) {
    $pdoDb = Database::mysql($c, 'yzu_');
    $pdoDb->exec('SET FOREIGN_KEY_CHECKS = 0');
    foreach ($pdoDb->all("SHOW TABLES LIKE 'yzu\\_%'") as $row) {
        $pdoDb->exec('DROP TABLE `' . reset($row) . '`');
    }
    $pdoDb->exec('SET FOREIGN_KEY_CHECKS = 1');
    $old = make_yuzu(['database' => $pdoDb]); // what the plugin did before: PDO connection
    $old->settings()->save('site.name', 'متجر قديم');
    $conv = $old->store()->createConversation('h', '/', 'ar');
    $old->store()->addMessage((int) $conv['id'], 'user', 'Hello 100%');
    $tables = array_map(static fn (array $r) => (string) reset($r), $pdoDb->all("SHOW TABLES LIKE 'yzu\\_%'"));
    sort($tables);

    $wpDb = yuzu_wpdb_database($c, 'yzu_'); // what the plugin does now: $wpdb
    $new = new Yuzu\Yuzu(['secret' => TEST_SECRET, 'database' => $wpDb, 'config' => []]);
    T::same(Yuzu\Store\Schema::VERSION, $new->install(), 'migrate is a no-op');
    T::same('متجر قديم', $new->settings()->get('site.name'));
    T::same('Hello 100%', $new->store()->db()->value('SELECT content FROM {messages} WHERE conversation_id = ?', [(int) $conv['id']]));
    $after = array_map(static fn (array $r) => (string) reset($r), $wpDb->all("SHOW TABLES LIKE 'yzu\\_%'"));
    sort($after);
    T::same($tables, $after);
    $new->store()->addMessage((int) $conv['id'], 'assistant', 'Hi');
    T::same(2, (int) $pdoDb->value('SELECT COUNT(*) FROM {messages}'), 'both connections see the same rows');
});

exit(T::report());

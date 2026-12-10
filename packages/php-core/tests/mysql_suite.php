<?php

declare(strict_types=1);

use Yuzu\Store\Database;

/**
 * The behaviour tests that need a real MySQL/MariaDB, written against Database only so the same
 * tests run through PDO (MysqlTest.php) and through a real wpdb (tests/wp/wpdb_child.php).
 *
 * @param array<string, mixed> $c        connection settings (host, port, database, username, password)
 * @param Closure(string): Database $connect opens a new connection with a table prefix
 * @param string $label                  test name prefix
 * @param string $raceDriver             driver name for budget_race() child processes: 'mysql' or 'wpdb'
 */
function yuzu_mysql_suite(array $c, Closure $connect, string $label, string $raceDriver): void
{
    require_once __DIR__ . '/schema_v5.php';
    require_once __DIR__ . '/budget_race.php';

    /** An empty yzt_ database (no tables). */
    $mysqlEmpty = static function () use ($connect): Database {
        $db = $connect('yzt_');
        $db->exec('SET FOREIGN_KEY_CHECKS = 0');
        foreach ($db->all("SHOW TABLES LIKE 'yzt\\_%'") as $row) {
            $db->exec('DROP TABLE `' . reset($row) . '`');
        }
        $db->exec('SET FOREIGN_KEY_CHECKS = 1');
        return $db;
    };

    $mysqlYuzu = static function () use ($mysqlEmpty): Yuzu\Yuzu {
        return make_yuzu(['database' => $mysqlEmpty()]);
    };

    T::test($label . ': all migrations run and can run again', function () use ($mysqlYuzu) {
        $yuzu = $mysqlYuzu();
        T::same(Yuzu\Store\Schema::VERSION, $yuzu->install());
        T::same(Yuzu\Store\Schema::VERSION, (new Yuzu\Store\Schema($yuzu->store()->db()))->version());
    });

    T::test($label . ': accented and plain words are separate terms; URLs are case-sensitive', function () use ($mysqlYuzu) {
        $index = $mysqlYuzu()->index();
        $index->put('https://x.ae/Menu', 'Menu', 'en', [['heading' => 'Café', 'text' => 'Our café serves cafe latte. Straße and strasse. Naïve and naive.']]);
        $index->put('https://x.ae/menu', 'Other menu', 'en', [['heading' => 'Lunch', 'text' => 'Lunch specials every day.']]);
        T::same(2, $index->stats()['documents']);
        T::true($index->search('café latte') !== []);
        T::true($index->search('lunch specials') !== []);
    });

    T::test($label . ': leads, conversations and settings round-trip', function () use ($mysqlYuzu) {
        $yuzu = $mysqlYuzu();
        $yuzu->settings()->save('site.name', 'متجر تجريبي');
        $conv = $yuzu->store()->createConversation('h', '/', 'ar');
        T::true(strlen((string) $conv['token']) === 32);
        T::same('متجر تجريبي', make_yuzu(['database' => $yuzu->store()->db(), 'config' => []])->settings()->get('site.name'));
    });


    /** A Budget on $db with the race helpers' paid config; emails counted in $mails. */
    $mysqlBudget = static function (Database $db, float $usd, ?ArrayObject $mails = null): Yuzu\Ai\Budget {
        $settings = new Yuzu\Config\Settings(new Yuzu\Store\Store($db), new Yuzu\Support\Crypto(TEST_SECRET), budget_race_config($usd));
        $mails ??= new ArrayObject();
        $mailer = new Yuzu\Ai\BudgetMailer($settings, static function (string $to, string $subject) use ($mails): bool {
            $mails[] = $subject;
            return true;
        });
        return new Yuzu\Ai\Budget($db, $settings, $mailer);
    };

    T::test($label . ': migrates 4 → 5 without losing data, and again after an interrupted run', function () use ($mysqlEmpty) {
        $db = $mysqlEmpty();
        $schema = new Yuzu\Store\Schema($db);
        T::same(4, $schema->migrate(4));
        $conv = schema_v4_rows($db);
        T::same(5, $schema->migrate());
        T::same(5, $schema->migrate());
        $db->replace('meta', ['name' => 'schema_version', 'value' => '4']);
        T::same(5, $schema->migrate());
        schema_v5_check($db, $conv);
        $types = [];
        foreach ($db->all("SELECT column_name AS c, column_type AS t FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'yzt_ai_usage'") as $col) {
            $types[$col['c']] = strtolower((string) $col['t']);
        }
        T::same('bigint(20) unsigned', $types['conversation_id']);
        T::same('varchar(8)', $types['billing']);
        T::same('bigint(20)', $types['cost_micros']);
        T::true(str_starts_with($types['tokens_estimated'], 'smallint'));
    });

    T::test($label . ': two reservations racing for the last room: exactly one wins', function () use ($c, $mysqlEmpty, $mysqlBudget, $connect, $raceDriver) {
        $db = $mysqlEmpty();
        (new Yuzu\Store\Schema($db))->migrate();
        $mails = new ArrayObject();
        $a = $mysqlBudget($db, 0.001, $mails);
        $b = $mysqlBudget($connect('yzt_'), 0.001, $mails);
        T::true($a->reserve(budget_race_entry(), 100, 200) instanceof Yuzu\Ai\Hold);
        T::same(null, $b->reserve(budget_race_entry(), 100, 200));
        T::same(525, (int) $db->value('SELECT reserved_micros FROM {ai_budget}'));
        T::same(1, count($mails));

        // Real concurrency: 3 processes, each on its own connection.
        $db = $mysqlEmpty();
        (new Yuzu\Store\Schema($db))->migrate();
        $results = budget_race(['driver' => $raceDriver, 'mysql' => $c, 'prefix' => 'yzt_', 'usd' => 0.05], 3, 60);
        foreach ($results as $r) {
            T::same(null, $r['error'] ?? null, 'child error');
        }
        T::same(95, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'));
        T::same(95, array_sum(array_column($results, 'holds')));
        T::same(95 * 525, (int) $db->value('SELECT reserved_micros FROM {ai_budget}'));
        T::same(1, array_sum(array_column($results, 'mails')));

        // Heavy contention: 24 processes. Inserting the month row before the UPDATE deadlocked here
        // on InnoDB (32 of 95 holds, no stop mail); UPDATE-first plus the deadlock retry gets all 95.
        $db = $mysqlEmpty();
        (new Yuzu\Store\Schema($db))->migrate();
        $results = budget_race(['driver' => $raceDriver, 'mysql' => $c, 'prefix' => 'yzt_', 'usd' => 0.05], 24, 20);
        foreach ($results as $r) {
            T::same(null, $r['error'] ?? null, 'child error');
        }
        T::same(95, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'), 'every hold that fits is granted under load');
        T::same(1, array_sum(array_column($results, 'mails')));
    });

    T::test($label . ': settle, warning once, sweep, and the cost queries (ONLY_FULL_GROUP_BY)', function () use ($mysqlEmpty, $mysqlBudget) {
        $db = $mysqlEmpty();
        (new Yuzu\Store\Schema($db))->migrate();
        $db->exec("SET SESSION sql_mode = CONCAT(@@sql_mode, ',ONLY_FULL_GROUP_BY')");
        $mails = new ArrayObject();
        $budget = $mysqlBudget($db, 0.01, $mails); // 10,000 micros
        $store = new Yuzu\Store\Store($db);
        $conv = (int) $store->createConversation(null, '/', 'en')['id'];
        $store->addMessage($conv, 'user', 'Price of delivery?');

        $h1 = $budget->reserve(budget_race_entry(), 100, 200);
        $h2 = $budget->reserve(budget_race_entry(), 100, 200);
        $r = new Yuzu\Providers\Result();
        $r->ok = true;
        $r->status = 'ok';
        $r->httpStatus = 200;
        $r->inputTokens = 100;
        $r->outputTokens = 50;
        $r->provider = 'race';
        $r->model = 'mock';
        $budget->settle($h1, $r, 8000);
        $budget->settle($h2, $r, 500);
        $budget->settle($h2, $r, 500); // already settled: ignored
        $s = $budget->status();
        T::same(8500, $s['spent_micros']);
        T::same(0, $s['reserved_micros']);
        T::same('warning', $s['state']);
        T::same(1, count($mails));
        $row = $db->one('SELECT * FROM {ai_costs}');
        T::same([2, 200, 100, 8500], [(int) $row['calls'], (int) $row['input_tokens'], (int) $row['output_tokens'], (int) $row['cost_micros']]);

        // A stale hold is swept as full spend.
        $budget->reserve(budget_race_entry(), 100, 200);
        $db->run('UPDATE {ai_holds} SET created_at = ?', [time() - 3600]);
        T::same(1, $budget->sweep());
        T::same(9025, $budget->status()['spent_micros']);

        // Usage rows and the cost queries
        $r->costMicros = 8000;
        $r->billing = 'paid';
        $store->logUsage($r, 'chat', false, new Yuzu\Ai\CallContext($conv, null, 'chat'));
        $r->costMicros = 500;
        $store->logUsage($r, 'translate', false, new Yuzu\Ai\CallContext($conv, null, 'chat'));
        $since = Database::now(-3600);
        T::same(8500, $store->costByDay($since)[0]['cost_micros']);
        T::same([['provider' => 'race', 'model' => 'mock', 'billing' => 'paid', 'cost_micros' => 8500, 'estimated' => 0]], $store->costByProvider($since));
        T::same(8500, $store->usageByProvider($since)[0]['cost_micros']);
        $costs = $store->conversationCosts($since);
        T::same(1, $costs['conversations']);
        T::same('Price of delivery?', $costs['top'][0]['first_question']);
        T::same(2, $costs['top'][0]['calls']);
        T::same([['race', 'mock', 3]], array_map(static fn (array $m) => [$m['provider'], $m['model'], $m['calls']], $store->monthCosts(gmdate('Y-m')))); // two settled, one swept
        T::same(4, count($store->cleanup(30, 180)));
    });
}

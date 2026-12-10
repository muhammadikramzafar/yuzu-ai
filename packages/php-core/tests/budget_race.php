<?php

declare(strict_types=1);

/*
 * Budget race helper for BudgetTest and MysqlTest (not a test file itself).
 *
 * budget_race() starts several PHP processes, each with its own PDO connection to the same
 * database; they wait for a common start time and then call Budget::reserve() as fast as they
 * can. Run directly (php budget_race.php <base64 json>) this file is one of those processes.
 */

use Yuzu\Ai\Budget;
use Yuzu\Ai\BudgetMailer;
use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\Price;
use Yuzu\Config\Settings;
use Yuzu\Providers\MockProvider;
use Yuzu\Store\Database;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

/**
 * @param array{driver: string, file?: string, mysql?: array<string, mixed>, prefix: string} $spec
 *   driver is 'sqlite', 'mysql' or 'wpdb' (a real wpdb, see tests/wp/wpdb_bootstrap.php)
 */
function budget_race_db(array $spec): Database
{
    if ($spec['driver'] === 'wpdb') {
        require_once __DIR__ . '/wp/wpdb_bootstrap.php';
        return yuzu_wpdb_database($spec['mysql'], $spec['prefix']);
    }
    return $spec['driver'] === 'mysql'
        ? Database::mysql($spec['mysql'], $spec['prefix'])
        : Database::sqlite((string) $spec['file'], $spec['prefix']);
}

/** Host config for a paid budget of $usd with a host-set confirmation. @return array<string, mixed> */
function budget_race_config(float $usd): array
{
    return ['ai' => ['mode' => 'paid_only', 'paid_confirmed' => true, 'budget' => ['monthly_usd' => $usd, 'notify_email' => 'owner@example.ae']]];
}

/** The paid entry every process reserves for: $1 per 1M input tokens, $2 per 1M output. */
function budget_race_entry(): ChainEntry
{
    return new ChainEntry(new MockProvider('race'), 'paid', new Price(1.0, 2.0, 'owner'));
}

/**
 * Runs $processes children that each try $attempts reservations of (100 input, 200 output) =
 * 525 micros. The database must already be migrated.
 *
 * @param array<string, mixed> $spec see budget_race_db(); plus usd (budget)
 * @return list<array{holds: int, mails: int, error?: string}>
 */
function budget_race(array $spec, int $processes, int $attempts): array
{
    $spec['start'] = microtime(true) + 1.5 + 0.2 * $processes;
    $spec['attempts'] = $attempts;
    $arg = base64_encode((string) json_encode($spec));
    $children = [];
    for ($i = 0; $i < $processes; $i++) {
        $cmd = [PHP_BINARY, __FILE__, $arg];
        $proc = proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($proc)) {
            throw new RuntimeException('could not start a race process');
        }
        $children[] = [$proc, $pipes];
    }
    $out = [];
    foreach ($children as [$proc, $pipes]) {
        $stdout = (string) stream_get_contents($pipes[1]);
        $stderr = (string) stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        proc_close($proc);
        $result = json_decode(trim($stdout), true);
        if (!is_array($result)) {
            throw new RuntimeException('race process failed: ' . trim($stdout . ' ' . $stderr));
        }
        $out[] = $result;
    }
    return $out;
}

// ---- Child process ------------------------------------------------------------------

if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === __FILE__) {
    require dirname(__DIR__) . '/autoload.php';
    $spec = json_decode((string) base64_decode((string) ($argv[1] ?? '')), true);
    try {
        $db = budget_race_db($spec);
        $settings = new Settings(new Store($db), new Crypto(str_repeat('ab', 32)), budget_race_config((float) $spec['usd']));
        $mails = 0;
        $mailer = new BudgetMailer($settings, static function () use (&$mails): bool {
            $mails++;
            return true;
        });
        $budget = new Budget($db, $settings, $mailer);
        $entry = budget_race_entry();
        while (microtime(true) < $spec['start']) {
            usleep(2000);
        }
        $holds = 0;
        for ($i = 0; $i < (int) $spec['attempts']; $i++) {
            if ($budget->reserve($entry, 100, 200) !== null) {
                $holds++;
            }
        }
        echo json_encode(['holds' => $holds, 'mails' => $mails]);
    } catch (Throwable $e) {
        echo json_encode(['holds' => 0, 'mails' => 0, 'error' => get_class($e) . ': ' . $e->getMessage()]);
    }
    exit(0);
}

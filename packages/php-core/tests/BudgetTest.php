<?php

declare(strict_types=1);

use Yuzu\Ai\Budget;
use Yuzu\Ai\BudgetMailer;
use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\Hold;
use Yuzu\Ai\Price;
use Yuzu\Config\Settings;
use Yuzu\Providers\Result;
use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

require_once __DIR__ . '/budget_race.php';

// spec/v0.2.md 3.6 and 3.7. Price: $1 per 1M input, $2 per 1M output, so a reservation for
// 100 input tokens and 200 output tokens is ceil(100 × 1.25) + 200 × 2 = 525 micro-dollars.

/** A test clock that can be moved. */
final class BudgetClock
{
    public function __construct(public int $t)
    {
    }

    public function __invoke(): int
    {
        return $this->t;
    }
}

/**
 * A Budget on $db (default: new in-memory SQLite) with recorded emails.
 *
 * @param array<string, mixed> $host host config (merged over a paid_only setup with host-set confirmation and a $1 budget)
 * @param array<string, mixed> $panel settings saved as if from the panel (dotted path => value)
 * @return array{0: Budget, 1: Database, 2: ArrayObject, 3: Settings}
 */
function budget_env(array $host = [], array $panel = [], ?Database $db = null, ?callable $clock = null, bool $defaults = true): array
{
    if ($db === null) {
        $db = Database::sqlite(':memory:');
        (new Schema($db))->migrate();
    }
    $base = $defaults ? ['ai' => ['mode' => 'paid_only', 'paid_confirmed' => true, 'budget' => ['monthly_usd' => 1, 'notify_email' => 'owner@example.ae']]] : [];
    $config = Settings::merge(Settings::merge(['site' => ['name' => 'Test Site']], $base), $host);
    $store = new Store($db);
    foreach ($panel as $path => $value) {
        $store->saveSetting($path, (string) json_encode($value));
    }
    $settings = new Settings($store, new Crypto(TEST_SECRET), $config);
    $mails = new ArrayObject();
    $mailer = new BudgetMailer($settings, static function (string $to, string $subject, string $body, array $headers) use ($mails): bool {
        $mails[] = ['to' => $to, 'subject' => $subject, 'body' => $body, 'headers' => $headers];
        return true;
    });
    return [new Budget($db, $settings, $mailer, $clock), $db, $mails, $settings];
}

/** Host config for tests whose budget and confirmation come from the panel. */
const BUDGET_PANEL_HOST = ['ai' => ['mode' => 'paid_only', 'budget' => ['notify_email' => 'owner@example.ae']]];

function budget_entry(string $name = 'acme'): ChainEntry
{
    return new ChainEntry(new ScriptedProvider($name, ['ok']), 'paid', new Price(1.0, 2.0, 'owner'));
}

function budget_result(?int $in, ?int $out, int $http = 200): Result
{
    $r = new Result();
    $r->ok = $http === 200;
    $r->status = $http === 200 ? 'ok' : 'server_error';
    $r->httpStatus = $http;
    $r->inputTokens = $in;
    $r->outputTokens = $out;
    $r->provider = 'acme';
    $r->model = 'm';
    $r->text = 'answer';
    return $r;
}

function budget_row(Database $db, string $month): ?array
{
    return $db->one('SELECT * FROM {ai_budget} WHERE month = ?', [$month]);
}

function budget_tmp(string $name): string
{
    $dir = rtrim((string) (getenv('YUZU_TEST_TMP') ?: sys_get_temp_dir()), '/\\') . DIRECTORY_SEPARATOR . 'yuzu-budget-' . getmypid();
    if (!is_dir($dir)) {
        mkdir($dir, 0700, true);
        // Remove the folder when the run ends (connections are closed by then; a locked file is left for the OS).
        register_shutdown_function(static function () use ($dir): void {
            gc_collect_cycles();
            foreach (glob($dir . DIRECTORY_SEPARATOR . '*') ?: [] as $f) {
                @unlink($f);
            }
            @rmdir($dir);
        });
    }
    $file = $dir . DIRECTORY_SEPARATOR . $name;
    foreach ([$file, $file . '-wal', $file . '-shm'] as $f) {
        if (is_file($f)) {
            unlink($f);
        }
    }
    return $file;
}

T::test('budget: reserve within budget returns a hold and raises reserved', function () {
    [$budget, $db] = budget_env();
    $hold = $budget->reserve(budget_entry(), 100, 200);
    T::true($hold instanceof Hold);
    T::same(525, $hold->micros);
    T::same('acme:m', $hold->slot);
    T::same(gmdate('Y-m'), $hold->month);
    $s = $budget->status();
    T::same(525, $s['reserved_micros']);
    T::same(0, $s['spent_micros']);
    T::same(1_000_000, $s['budget_micros']);
    T::same('ok', $s['state']);
    T::same(1, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'));
});

T::test('budget: reserve refused when spent + reserved + hold > budget', function () {
    [$budget, $db, $mails] = budget_env(['ai' => ['budget' => ['monthly_usd' => 0.001]]]); // 1000 micros
    T::true($budget->reserve(budget_entry(), 100, 200) instanceof Hold); // 525
    T::same(null, $budget->reserve(budget_entry(), 100, 200), '525 + 525 > 1000');
    T::same(525, $budget->status()['reserved_micros'], 'a refused reservation takes nothing');
    T::same(1, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'));
    T::same('stopped', $budget->status()['state']);
    // Exactly at the budget fits: 1000 = 125 + 875 (input 100, output 437.5 → use a cheaper call)
    [$b2] = budget_env(['ai' => ['budget' => ['monthly_usd' => 0.000525]]]);
    T::true($b2->reserve(budget_entry(), 100, 200) instanceof Hold, 'spent + reserved + hold == budget is allowed');
});

T::test('budget: two reservations racing for the last room: exactly one wins (two connections)', function () {
    $file = budget_tmp('race2.sqlite');
    $dbA = Database::sqlite($file);
    (new Schema($dbA))->migrate();
    $dbB = Database::sqlite($file);
    $host = ['ai' => ['budget' => ['monthly_usd' => 0.001]]];
    [$a, , $mailsA] = budget_env($host, [], $dbA);
    [$b, , $mailsB] = budget_env($host, [], $dbB);
    T::true($a->reserve(budget_entry(), 100, 200) instanceof Hold);
    T::same(null, $b->reserve(budget_entry(), 100, 200), 'B sees A\'s reservation through its own connection');
    T::same(525, (int) $dbA->value('SELECT reserved_micros FROM {ai_budget}'));
    T::same(1, count($mailsA) + count($mailsB), 'one stop email');
});

T::test('budget: concurrent processes never reserve past the budget (SQLite file)', function () {
    $file = budget_tmp('race.sqlite');
    $db = Database::sqlite($file);
    (new Schema($db))->migrate();
    // 50,000 micros / 525 = 95 holds fit; 3 processes × 60 attempts = 180 tries.
    $results = budget_race(['driver' => 'sqlite', 'file' => $file, 'prefix' => 'yuzu_', 'usd' => 0.05], 3, 60);
    foreach ($results as $r) {
        T::same(null, $r['error'] ?? null, 'child error');
    }
    $holds = (int) $db->value('SELECT COUNT(*) FROM {ai_holds}');
    T::same(95, $holds, 'exactly the holds that fit');
    T::same(95, array_sum(array_column($results, 'holds')));
    T::same(95 * 525, (int) $db->value('SELECT reserved_micros FROM {ai_budget}'));
    T::same(95 * 525, (int) $db->value('SELECT SUM(micros) FROM {ai_holds}'));
    T::same(1, array_sum(array_column($results, 'mails')), 'the stop email goes once across processes');
});

T::test('budget: settle moves hold to spent and writes ai_costs', function () {
    [$budget, $db] = budget_env();
    $hold = $budget->reserve(budget_entry(), 100, 200);
    $r = budget_result(100, 50);
    $budget->settle($hold, $r, 200);
    $s = $budget->status();
    T::same(200, $s['spent_micros']);
    T::same(0, $s['reserved_micros']);
    T::same(0, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'));
    $row = $db->one('SELECT * FROM {ai_costs}');
    T::same([gmdate('Y-m'), 'acme', 'm', 1, 100, 50, 200, 0], [
        $row['month'], $row['provider'], $row['model'], (int) $row['calls'], (int) $row['input_tokens'],
        (int) $row['output_tokens'], (int) $row['cost_micros'], (int) $row['estimated_calls'],
    ]);
    // A second call adds to the same row; a cost above the hold is booked in full.
    $hold2 = $budget->reserve(budget_entry(), 100, 200);
    $est = budget_result(null, null);
    $est->tokensEstimated = true;
    $budget->settle($hold2, $est, 900);
    T::same(1100, $budget->status()['spent_micros']);
    $row = $db->one('SELECT * FROM {ai_costs}');
    T::same(2, (int) $row['calls']);
    T::same(1100, (int) $row['cost_micros']);
    T::same(1, (int) $row['estimated_calls']);
});

T::test('budget: settle twice or after sweep does nothing (no double count)', function () {
    $clock = new BudgetClock(gmmktime(12, 0, 0, 6, 15, 2026));
    [$budget, $db] = budget_env([], [], null, $clock);
    $hold = $budget->reserve(budget_entry(), 100, 200);
    $clock->t += 40 + 121; // limits.total_timeout 40 + 120 grace
    T::same(1, $budget->sweep());
    T::same(525, $budget->status()['spent_micros']);
    $budget->settle($hold, budget_result(10, 10), 30);
    $budget->settle($hold, budget_result(10, 10), 30);
    T::same(525, $budget->status()['spent_micros']);
    T::same(0, $budget->status()['reserved_micros']);
    T::same(1, (int) $db->value('SELECT calls FROM {ai_costs}'));
});

T::test('budget: stale hold swept as full spend (from reserve, at most once a minute, and from cleanup)', function () {
    $clock = new BudgetClock(gmmktime(12, 0, 0, 6, 15, 2026));
    [$budget, $db] = budget_env([], [], null, $clock);
    $budget->reserve(budget_entry(), 100, 200);
    $clock->t += 100; // not stale yet (< 160 s); the sweep ran at the first reserve, so none now either
    $budget->reserve(budget_entry(), 100, 200);
    T::same(2, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'));
    $clock->t += 61; // first hold is 161 s old, second 61 s; a minute since the last sweep
    $budget->reserve(budget_entry(), 100, 200);
    T::same(2, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'), 'the stale one was swept');
    T::same(525, $budget->status()['spent_micros']);
    T::same(1050, $budget->status()['reserved_micros']);
    $row = $db->one('SELECT * FROM {ai_costs}');
    T::same(1, (int) $row['estimated_calls']);
    T::same(0, (int) $row['input_tokens']);

    // Store::cleanup() settles real-time stale holds too (no email from there).
    [$b2, $db2] = budget_env();
    $b2->reserve(budget_entry(), 100, 200);
    $db2->run('UPDATE {ai_holds} SET created_at = ?', [time() - 3600]);
    (new Store($db2))->cleanup(30, 180, 365, 160);
    T::same(0, (int) $db2->value('SELECT COUNT(*) FROM {ai_holds}'));
    T::same(525, $b2->status()['spent_micros']);
});

T::test('budget: 80% warning sent once, even with two settles crossing it', function () {
    $file = budget_tmp('warn.sqlite');
    $dbA = Database::sqlite($file);
    (new Schema($dbA))->migrate();
    $dbB = Database::sqlite($file);
    $host = ['ai' => ['budget' => ['monthly_usd' => 0.01]]]; // 10,000 micros
    [$a, , $mailsA] = budget_env($host, [], $dbA);
    [$b, , $mailsB] = budget_env($host, [], $dbB);
    $h1 = $a->reserve(budget_entry(), 100, 200);
    $h2 = $b->reserve(budget_entry(), 100, 200);
    $h3 = $a->reserve(budget_entry(), 100, 200);
    $a->settle($h1, budget_result(1, 1), 7000);
    T::same(0, count($mailsA) + count($mailsB), '70%: no warning');
    T::same('ok', $a->status()['state']);
    $b->settle($h2, budget_result(1, 1), 1000); // 80%
    $a->settle($h3, budget_result(1, 1), 500);  // 85%
    T::same(1, count($mailsA) + count($mailsB), 'one warning');
    $mail = ($mailsB[0] ?? $mailsA[0]);
    T::same('owner@example.ae', $mail['to']);
    T::same("[Test Site] Yuzu: 80% of this month's AI budget used", $mail['subject']);
    T::contains('USD 0.01 (AED 0.04)', $mail['body']);
    T::contains('spending limit', $mail['body']);
    T::same('warning', $a->status()['state']);
    T::true($a->status()['warned_at'] !== null);
});

T::test('budget: stop email sent once when first refused', function () {
    [$budget, , $mails] = budget_env(['ai' => ['budget' => ['monthly_usd' => 0.001]]]);
    $budget->reserve(budget_entry(), 100, 200);
    T::same(null, $budget->reserve(budget_entry(), 100, 200));
    T::same(null, $budget->reserve(budget_entry(), 1, 1), 'stopped for the month, even for a call that would fit');
    T::same(null, $budget->reserve(budget_entry(), 100, 200));
    T::same(1, count($mails));
    $resets = new DateTimeImmutable($budget->status()['resets_at'], new DateTimeZone('UTC'));
    T::same('[Test Site] Yuzu: paid AI paused until ' . $resets->format('j F Y') . ', 00:00 UTC', $mails[0]['subject']);
    T::same('owner@example.ae', $mails[0]['to']);
    T::same('text/plain; charset=UTF-8', $mails[0]['headers']['Content-Type']);
});

T::test('budget: stop email text follows the mode; no recipient means panel only', function () {
    [$b1, , $m1] = budget_env(['ai' => ['mode' => 'paid_only', 'budget' => ['monthly_usd' => 0.0001]]]);
    $b1->reserve(budget_entry(), 100, 200);
    T::contains('busy', $m1[0]['body']);
    [$b2, , $m2] = budget_env(['ai' => ['mode' => 'free_first', 'budget' => ['monthly_usd' => 0.0001, 'notify_email' => '']]]);
    $b2->reserve(budget_entry(), 100, 200);
    T::same(0, count($m2), 'no ai.budget.notify_email and no leads.notify_email');
    T::same('stopped', $b2->status()['state']);
    [$b3, , $m3] = budget_env(['leads' => ['notify_email' => 'leads@example.ae'], 'ai' => ['mode' => 'free_first', 'budget' => ['monthly_usd' => 0.0001, 'notify_email' => '']]]);
    $b3->reserve(budget_entry(), 100, 200);
    T::same('leads@example.ae', $m3[0]['to']);
    T::contains('falls back to the free models', $m3[0]['body']);
});

T::test('budget: raising the budget reopens; lowering does not', function () {
    // Budget and confirmation from the panel, as PUT api/ai stores them.
    $panel = ['ai.budget.monthly_usd' => 0.001, 'ai.paid_confirmed' => true, 'ai.paid_confirmed_budget' => 0.001];
    [$budget, $db, , $settings] = budget_env(BUDGET_PANEL_HOST, $panel, null, null, false);
    T::true($budget->paidAllowed());
    $h = $budget->reserve(budget_entry(), 100, 200);
    $budget->settle($h, budget_result(1, 1), 900); // 90%
    T::same(null, $budget->reserve(budget_entry(), 100, 200));
    T::same('stopped', $budget->status()['state']);

    // Lowering: still stopped.
    $settings->save('ai.budget.monthly_usd', 0.0005);
    $budget->reopen();
    T::same('stopped', $budget->status()['state']);
    T::true($budget->status()['stopped_at'] !== null);

    // Raising (with the confirmation PUT api/ai stores): reopened, and the 80% flag cleared (900 < 80% of 5000).
    $settings->save('ai.budget.monthly_usd', 0.005);
    $settings->save('ai.paid_confirmed_budget', 0.005);
    $budget->reopen();
    $s = $budget->status();
    T::same(null, $s['stopped_at']);
    T::same(null, $s['warned_at']);
    T::same('ok', $s['state']);
    T::true($budget->reserve(budget_entry(), 100, 200) instanceof Hold);
});

T::test('budget: a budget raised in host config reopens on the next reservation', function () {
    $db = Database::sqlite(':memory:');
    (new Schema($db))->migrate();
    [$low, , $mails] = budget_env(['ai' => ['budget' => ['monthly_usd' => 0.001]]], [], $db);
    $low->reserve(budget_entry(), 100, 200);
    T::same(null, $low->reserve(budget_entry(), 100, 200));
    [$same] = budget_env(['ai' => ['budget' => ['monthly_usd' => 0.001]]], [], $db);
    T::same(null, $same->reserve(budget_entry(), 1, 1), 'same budget: stays stopped');
    [$high] = budget_env(['ai' => ['budget' => ['monthly_usd' => 0.002]]], [], $db);
    T::true($high->reserve(budget_entry(), 100, 200) instanceof Hold);
    T::same(1, count($mails));
});

T::test('budget: month rollover: a hold from last month settles into last month', function () {
    $clock = new BudgetClock(gmmktime(23, 59, 30, 11, 30, 2026));
    [$budget, $db] = budget_env([], [], null, $clock);
    $hold = $budget->reserve(budget_entry(), 100, 200);
    T::same('2026-11', $hold->month);
    $clock->t += 60; // 2026-12-01 00:00:30 UTC
    $budget->settle($hold, budget_result(100, 50), 200);
    T::same(200, (int) budget_row($db, '2026-11')['spent_micros']);
    T::same(0, (int) budget_row($db, '2026-11')['reserved_micros']);
    $s = $budget->status();
    T::same('2026-12', $s['month']);
    T::same(0, $s['spent_micros']);
    T::same('2027-01-01 00:00:00', $s['resets_at']);
    T::same('2026-11', $db->value('SELECT month FROM {ai_costs}'));
    // The month is UTC: 23:30 UTC on 30 Nov is already 1 Dec in Dubai, still November here.
    $clock->t = gmmktime(23, 30, 0, 11, 30, 2026);
    T::same('2026-11', $budget->status()['month']);
    T::same('2026-12-01 00:00:00', $budget->status()['resets_at']);
});

T::test('budget: paidAllowed false for: free_only, budget 0, no confirmation, confirmation for a lower budget, host allow_paid false', function () {
    $cases = [
        'free_only' => [['ai' => ['mode' => 'free_only']], []],
        'unknown mode' => [['ai' => ['mode' => 'everything']], []],
        'budget 0' => [['ai' => ['budget' => ['monthly_usd' => 0]]], []],
        'budget negative' => [['ai' => ['budget' => ['monthly_usd' => -5]]], []],
        'budget not a number' => [['ai' => ['budget' => ['monthly_usd' => 'lots']]], []],
        'no confirmation' => [['ai' => ['paid_confirmed' => false]], []],
        'confirmation not strictly true' => [['ai' => ['paid_confirmed' => 'yes']], []],
        'confirmation for a lower budget' => [BUDGET_PANEL_HOST, ['ai.budget.monthly_usd' => 1, 'ai.paid_confirmed' => true, 'ai.paid_confirmed_budget' => 0.5]],
        'panel confirmation without a confirmed budget' => [BUDGET_PANEL_HOST, ['ai.budget.monthly_usd' => 1, 'ai.paid_confirmed' => true]],
        'host allow_paid false' => [['allow_paid' => false], []],
        'host allow_paid not true' => [['allow_paid' => 'false'], []],
    ];
    foreach ($cases as $name => [$host, $panel]) {
        [$budget, $db] = budget_env($host, $panel, null, null, $host !== BUDGET_PANEL_HOST);
        T::false($budget->paidAllowed(), $name);
        T::same(null, $budget->reserve(budget_entry(), 1, 1), $name . ': no hold');
        T::same(0, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'), $name . ': no hold row');
        if (!str_contains($name, 'confirm')) {
            T::same('off', $budget->status()['state'], $name . ': state');
        }
    }
});

T::test('budget: paidAllowed true with host-set paid_confirmed, or a panel confirmation covering the budget', function () {
    [$host] = budget_env();
    T::true($host->paidAllowed());
    [$hostLow] = budget_env(['ai' => ['paid_confirmed_budget' => 0.01]]);
    T::true($hostLow->paidAllowed(), 'host-set confirmation does not need the confirmed budget');
    [$panel] = budget_env(BUDGET_PANEL_HOST, ['ai.budget.monthly_usd' => 1, 'ai.paid_confirmed' => true, 'ai.paid_confirmed_budget' => 1], null, null, false);
    T::true($panel->paidAllowed());
    [$higher] = budget_env(BUDGET_PANEL_HOST, ['ai.budget.monthly_usd' => 1, 'ai.paid_confirmed' => true, 'ai.paid_confirmed_budget' => 2], null, null, false);
    T::true($higher->paidAllowed(), 'confirmed for more than the budget');
    [$allow] = budget_env(['allow_paid' => true]);
    T::true($allow->paidAllowed(), 'allow_paid true does nothing on its own');
    foreach (['free_first', 'paid_first', 'paid_only'] as $mode) {
        [$b] = budget_env(['ai' => ['mode' => $mode]]);
        T::true($b->paidAllowed(), $mode);
    }
});

T::test('budget: free entries are never reserved; status shape matches NoPaidGate', function () {
    [$budget] = budget_env();
    T::same(null, $budget->reserve(new ChainEntry(new ScriptedProvider('free', ['ok'])), 10, 10));
    $s = $budget->status();
    T::same(array_keys((new Yuzu\Ai\NoPaidGate())->status()), array_keys($s));
    T::true((bool) preg_match('/^\d{4}-\d{2}-01 00:00:00$/', $s['resets_at']));
    [$off] = budget_env(['ai' => ['mode' => 'free_only']]);
    T::same('off', $off->status()['state']);
});

T::test('budget: a database failure means no hold, and settle never throws', function () {
    [$budget, $db] = budget_env();
    $hold = $budget->reserve(budget_entry(), 100, 200);
    $db->pdo()->exec('DROP TABLE yuzu_ai_holds');
    $prev = ini_set('error_log', PHP_OS_FAMILY === 'Windows' ? 'NUL' : '/dev/null');
    try {
        T::same(null, $budget->reserve(budget_entry(), 1, 1));
        $budget->settle($hold, budget_result(1, 1), 10);
    } finally {
        ini_set('error_log', (string) $prev);
    }
    T::same(525, (int) $db->value('SELECT reserved_micros FROM {ai_budget}'), 'the failed settle rolled back');
});

T::test('budget: reservation size is input × 1.25 (rounded up) plus the full output cap, at least 1 micro', function () {
    [$budget] = budget_env();
    T::same(2 + 0, $budget->reserve(budget_entry(), 1, 0)->micros, 'ceil(1.25) = 2');
    T::same(1, $budget->reserve(new ChainEntry(new ScriptedProvider('zero', ['ok']), 'paid', new Price(0.0, 0.0, 'owner')), 100, 100)->micros);
    T::same(125 + 2400, $budget->reserve(budget_entry(), 100, 1200)->micros);
});

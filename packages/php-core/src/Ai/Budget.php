<?php

declare(strict_types=1);

namespace Yuzu\Ai;

use Yuzu\Config\Settings;
use Yuzu\Providers\Result;
use Yuzu\Store\Database;
use Yuzu\Store\DatabaseException;
use Yuzu\Store\Result as DbResult;

/**
 * The monthly AI budget (spec/v0.2.md 3.6 and 3.7): the gate every paid call goes through.
 *
 * Money is integer micro-dollars; the period is the UTC calendar month. A reservation is one
 * conditional UPDATE (`… WHERE spent + reserved + hold <= budget`), so two concurrent requests
 * are serialised by the database (SQLite's write lock, InnoDB's row lock) and can't both pass.
 * Holds that are never settled (a killed PHP process) are swept as spent in full.
 */
final class Budget implements BudgetGate
{
    public const PAID_MODES = ['free_first', 'paid_first', 'paid_only'];

    /** Seconds added to limits.total_timeout before a hold counts as stale. */
    public const STALE_GRACE = 120;

    /** Sweep from reserve() at most this often (seconds). */
    public const SWEEP_EVERY = 60;

    /** Months of {ai_costs} and {ai_budget} rows kept by cleanup. */
    public const KEEP_MONTHS = 24;

    /** Sanity cap on the budget (USD); the panel allows up to 10,000. */
    private const MAX_USD = 1_000_000.0;

    /** @var \Closure(): int */
    private \Closure $clock;

    /**
     * @param ?callable(): int $clock Unix time (tests); default time()
     */
    public function __construct(
        private readonly Database $db,
        private readonly Settings $settings,
        private readonly BudgetMailer $mailer,
        ?callable $clock = null,
    ) {
        $this->clock = $clock !== null ? \Closure::fromCallable($clock) : static fn (): int => time();
    }

    // ---- Gate ---------------------------------------------------------------

    /** Mode is paid, not locked by the host, budget above 0 and the confirmation valid (section 0, rules 1-4). */
    public function paidAllowed(): bool
    {
        return $this->mode() !== 'free_only' && $this->budgetMicros() > 0 && $this->confirmed();
    }

    public function reserve(ChainEntry $entry, int $inputTokens, int $maxOutputTokens): ?Hold
    {
        if ($entry->billing !== 'paid' || $entry->price === null || !$this->paidAllowed()) {
            return null;
        }
        try {
            $this->maybeSweep();
            // The most the call can cost under the estimate: input × 1.25 plus the full output cap.
            // At least 1 micro, so the reservation UPDATE always changes the row (MySQL counts changed rows).
            $in = intdiv(max(0, $inputTokens) * 5 + 3, 4);
            $micros = max(1, $entry->price->micros($in, max(0, $maxOutputTokens)));
            $slot = mb_substr($entry->slot(), 0, 170);

            $hold = $this->take($slot, $micros, $stoppedNow, $wasStopped);
            if ($hold === null && $wasStopped && !$stoppedNow && $this->raisedSinceStop()) {
                // The budget was raised in host config (the panel calls reopen() itself): reopen and try once more.
                $this->reopen();
                $hold = $this->take($slot, $micros, $stoppedNow, $wasStopped);
            }
            if ($stoppedNow) {
                $this->mailer->send('stopped', $this->status());
            }
            return $hold;
        } catch (\Throwable $e) {
            // No hold, no call: a database problem can only make paid models unavailable.
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: budget reservation failed (' . get_class($e) . ')');
            return null;
        }
    }

    /** Never throws (the Router calls it in `finally`). If it fails, the hold stays and is swept as spent. */
    public function settle(Hold $hold, Result $result, int $costMicros): void
    {
        try {
            [$provider, $model] = self::splitSlot($hold->slot);
            $done = self::settleHold(
                $this->db,
                $hold->id,
                $hold->month,
                $hold->micros,
                max(0, $costMicros),
                $provider,
                $model,
                max(0, (int) ($result->inputTokens ?? 0)),
                max(0, (int) ($result->outputTokens ?? 0)),
                $result->tokensEstimated,
                $this->stamp(),
            );
            if ($done) {
                $this->checkWarning($hold->month);
            }
        } catch (\Throwable $e) {
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: budget settle failed (' . get_class($e) . '); the hold will be swept as spent');
        }
    }

    /** @return array{month: string, budget_micros: int, spent_micros: int, reserved_micros: int, state: 'off'|'ok'|'warning'|'stopped', warned_at: ?string, stopped_at: ?string, resets_at: string} */
    public function status(): array
    {
        $now = $this->now();
        $month = gmdate('Y-m', $now);
        $budget = $this->budgetMicros();
        $row = $this->db->one('SELECT spent_micros, reserved_micros, warned_at, stopped_at FROM {ai_budget} WHERE month = ?', [$month]);
        $spent = (int) ($row['spent_micros'] ?? 0);
        $stoppedAt = isset($row['stopped_at']) ? (string) $row['stopped_at'] : null;

        if ($this->mode() === 'free_only' || $budget <= 0) {
            $state = 'off';
        } elseif ($stoppedAt !== null || $spent >= $budget) {
            $state = 'stopped';
        } elseif ($spent * 100 >= $budget * 80) {
            $state = 'warning';
        } else {
            $state = 'ok';
        }

        return [
            'month' => $month,
            'budget_micros' => $budget,
            'spent_micros' => $spent,
            'reserved_micros' => (int) ($row['reserved_micros'] ?? 0),
            'state' => $state,
            'warned_at' => isset($row['warned_at']) ? (string) $row['warned_at'] : null,
            'stopped_at' => $stoppedAt,
            'resets_at' => gmdate('Y-m-d H:i:s', gmmktime(0, 0, 0, (int) gmdate('n', $now) + 1, 1, (int) gmdate('Y', $now))),
        ];
    }

    // ---- Owner actions and upkeep -----------------------------------------------

    /**
     * After a budget increase (AiSettingsForm::save()): un-pause this month if the new budget is
     * above what was spent, and clear the 80% flag if spending is now under 80%.
     */
    public function reopen(): void
    {
        $budget = $this->budgetMicros();
        if ($budget <= 0) {
            return;
        }
        $month = $this->month();
        $this->exec('UPDATE {ai_budget} SET stopped_at = NULL WHERE month = ? AND spent_micros < ?', [$month, $budget]);
        $this->exec('UPDATE {ai_budget} SET warned_at = NULL WHERE month = ? AND spent_micros * 100 < ? * 80', [$month, $budget]);
    }

    /** Settles every hold older than limits.total_timeout + 120 s as spent in full. @return int holds settled */
    public function sweep(): int
    {
        $timeout = max(1, $this->settings->int('limits.total_timeout', 40));
        $count = self::settleStale($this->db, $this->now() - $timeout - self::STALE_GRACE, $this->stamp());
        if ($count > 0) {
            $this->checkWarning($this->month());
        }
        return $count;
    }

    /**
     * Settles holds created before $before (Unix time) as spent in full (cost = hold, no tokens,
     * estimated). Shared by sweep() and Store::cleanup(); sends no email. @return int holds settled
     */
    public static function settleStale(Database $db, int $before, ?string $now = null): int
    {
        $now ??= Database::now();
        $count = 0;
        $stale = $db->all('SELECT id, month, slot, micros FROM {ai_holds} WHERE created_at < ? ORDER BY id LIMIT 500', [$before]);
        foreach ($stale as $h) {
            [$provider, $model] = self::splitSlot((string) $h['slot']);
            $micros = (int) $h['micros'];
            if (self::settleHold($db, (int) $h['id'], (string) $h['month'], $micros, $micros, $provider, $model, 0, 0, true, $now)) {
                $count++;
            }
        }
        return $count;
    }

    // ---- Settings reads ---------------------------------------------------------

    /** The effective mode: free_only when unknown or when the host config locks paid off (allow_paid). */
    public function mode(): string
    {
        $mode = $this->settings->get('ai.mode', 'free_only');
        if (!is_string($mode) || !in_array($mode, self::PAID_MODES, true) || $this->hostLocked()) {
            return 'free_only';
        }
        return $mode;
    }

    /** ai.budget.monthly_usd in micro-dollars; 0 when unset, not a number, or not above 0. */
    public function budgetMicros(): int
    {
        return self::micros($this->settings->get('ai.budget.monthly_usd', 0));
    }

    /** ai.paid_confirmed is a real true, and set by the host or confirmed for at least this budget (3.4). */
    public function confirmed(): bool
    {
        if (!$this->settings->strictTrue('ai.paid_confirmed')) {
            return false;
        }
        if ($this->settings->hostSets('ai.paid_confirmed')) {
            return true;
        }
        $budget = $this->budgetMicros();
        return $budget > 0 && self::micros($this->settings->get('ai.paid_confirmed_budget', 0)) >= $budget;
    }

    /** The host config sets allow_paid to anything but true (legacy hard off), or it reads as false. */
    private function hostLocked(): bool
    {
        if ($this->settings->hostSets('allow_paid') && $this->settings->get('allow_paid') !== true) {
            return true;
        }
        return $this->settings->get('allow_paid') === false;
    }

    private static function micros(mixed $usd): int
    {
        if (is_string($usd) && is_numeric(trim($usd))) {
            $usd = (float) trim($usd);
        }
        if (!is_int($usd) && !is_float($usd)) {
            return 0;
        }
        $usd = (float) $usd;
        if (!is_finite($usd) || $usd <= 0) {
            return 0;
        }
        return (int) round(min($usd, self::MAX_USD) * 1_000_000);
    }

    // ---- Internals ----------------------------------------------------------------

    /**
     * One transaction: make sure the month's row exists (this takes the write lock on SQLite), then
     * take the money only if it fits (one conditional UPDATE), then record the hold. When it doesn't
     * fit, mark the month stopped (once: `… stopped_at IS NULL`).
     */
    private function take(string $slot, int $micros, ?bool &$stoppedNow, ?bool &$wasStopped): ?Hold
    {
        $budget = $this->budgetMicros();
        $month = $this->month();
        $now = $this->stamp();
        $unix = $this->now();
        $stoppedNow = false;
        $wasStopped = false;

        [$hold, $stoppedNow, $wasStopped] = self::retryDeadlock($this->db, fn (): array => $this->db->transaction(function (Database $db) use ($budget, $month, $now, $unix, $slot, $micros): array {
            // UPDATE first, and create the month row only when it is missing. Inserting first
            // (INSERT IGNORE on an existing row) takes a shared lock that two InnoDB transactions
            // then both try to upgrade: a deadlock under load. The conditional UPDATE stays the
            // single atomic check-and-reserve.
            $reserve = fn (): bool => $this->exec(
                'UPDATE {ai_budget} SET reserved_micros = reserved_micros + ?, updated_at = ?
                 WHERE month = ? AND stopped_at IS NULL AND spent_micros + reserved_micros + ? <= ?',
                [$micros, $now, $month, $micros, $budget]
            )->rowCount() === 1;
            $taken = $reserve();
            if (!$taken && $db->value('SELECT 1 FROM {ai_budget} WHERE month = ?', [$month]) === null) {
                $db->insertIgnore('ai_budget', ['month' => $month, 'spent_micros' => 0, 'reserved_micros' => 0, 'updated_at' => $now]);
                $taken = $reserve();
            }
            if ($taken) {
                $id = $db->insert('ai_holds', ['month' => $month, 'slot' => $slot, 'micros' => $micros, 'created_at' => $unix]);
                return [new Hold($id, $month, $micros, $slot), false, false];
            }
            $stopped = $this->exec('UPDATE {ai_budget} SET stopped_at = ?, updated_at = ? WHERE month = ? AND stopped_at IS NULL', [$now, $now, $month])->rowCount() === 1;
            if ($stopped) {
                // Remember the budget this month was stopped at, so a raise in host config reopens it.
                $db->replace('state', ['name' => 'budget:stopped:' . $month, 'value' => (string) $budget, 'expires_at' => $unix + 40 * 86400]);
            }
            return [null, $stopped, !$stopped];
        }));
        return $hold;
    }

    /** The budget is now above the one this month was stopped at. */
    private function raisedSinceStop(): bool
    {
        $at = $this->db->value('SELECT value FROM {state} WHERE name = ? AND expires_at > ?', ['budget:stopped:' . $this->month(), $this->now()]);
        return $at !== null && $this->budgetMicros() > (int) $at;
    }

    /**
     * Releases a hold and books its cost, in one transaction. False when the hold was already
     * settled or swept (the DELETE found nothing): nothing is counted twice.
     */
    private static function settleHold(Database $db, int $id, string $month, int $hold, int $cost, string $provider, string $model, int $in, int $out, bool $estimated, string $now): bool
    {
        return (bool) self::retryDeadlock($db, static fn (): bool => $db->transaction(static function (Database $db) use ($id, $month, $hold, $cost, $provider, $model, $in, $out, $estimated, $now): bool {
            if (self::bound($db, 'DELETE FROM {ai_holds} WHERE id = ?', [$id])->rowCount() !== 1) {
                return false;
            }
            self::bound(
                $db,
                'UPDATE {ai_budget} SET spent_micros = spent_micros + ?,
                    reserved_micros = CASE WHEN reserved_micros >= ? THEN reserved_micros - ? ELSE 0 END,
                    updated_at = ? WHERE month = ?',
                [$cost, $hold, $hold, $now, $month]
            );
            // Same order as the reservation: UPDATE first, insert the row only when it is missing
            $book = static fn (): bool => self::bound(
                $db,
                'UPDATE {ai_costs} SET calls = calls + 1, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?,
                    cost_micros = cost_micros + ?, estimated_calls = estimated_calls + ?
                 WHERE month = ? AND provider = ? AND model = ?',
                [$in, $out, $cost, $estimated ? 1 : 0, $month, $provider, $model]
            )->rowCount() === 1;
            if (!$book()) {
                $db->insertIgnore('ai_costs', ['month' => $month, 'provider' => $provider, 'model' => $model]);
                $book();
            }
            return true;
        }));
    }

    /**
     * Runs a budget transaction again (up to 5 times) when MySQL/MariaDB aborts it with a deadlock
     * or a lock-wait timeout. The transaction rolled back, so running it again counts nothing twice.
 * Not inside a transaction the host opened: MySQL rolled that whole transaction back, so only
 * the host may retry it.
     *
     * @template T
     * @param callable(): T $work
     * @return T
     */
    private static function retryDeadlock(Database $db, callable $work): mixed
    {
        $own = !$db->inTransaction();
        for ($attempt = 1; ; $attempt++) {
            try {
                return $work();
            } catch (\PDOException | DatabaseException $e) {
                $code = Database::errorNumber($e);
                if (!$own || $attempt >= 5 || !in_array($code, [1213, 1205], true)) {
                    throw $e;
                }
                usleep(random_int(2000, 20000) * $attempt);
            }
        }
    }

    /** 80%: set the flag once per month (`warned_at IS NULL`); only the request that set it sends the email. */
    private function checkWarning(string $month): void
    {
        $budget = $this->budgetMicros();
        if ($budget <= 0 || $month !== $this->month()) {
            return;
        }
        $set = $this->exec(
            'UPDATE {ai_budget} SET warned_at = ? WHERE month = ? AND warned_at IS NULL AND spent_micros * 100 >= ? * 80',
            [$this->stamp(), $month, $budget]
        )->rowCount() === 1;
        if ($set) {
            $this->mailer->send('warning', $this->status());
        }
    }

    /** Sweeps from reserve() at most once a minute ({state} budget:sweep). */
    private function maybeSweep(): void
    {
        $now = $this->now();
        $until = $this->db->value("SELECT expires_at FROM {state} WHERE name = 'budget:sweep'");
        if ($until !== null && (int) $until > $now) {
            return;
        }
        $this->db->replace('state', ['name' => 'budget:sweep', 'value' => '1', 'expires_at' => $now + self::SWEEP_EVERY]);
        $this->sweep();
    }

    /** @return array{0: string, 1: string} provider and model from "provider:model" */
    private static function splitSlot(string $slot): array
    {
        $parts = explode(':', $slot, 2);
        return [mb_substr($parts[0], 0, 40), mb_substr($parts[1] ?? '', 0, 120)];
    }

    /** @param list<int|string|null> $params */
    private function exec(string $sql, array $params): DbResult
    {
        return self::bound($this->db, $sql, $params);
    }

    /**
     * Runs SQL with integers bound as integers. Needed on SQLite: a parameter bound as text
     * compared with an expression such as `spent + reserved + ?` compares as text, not as a number.
     *
     * @param list<int|string|null> $params
     */
    private static function bound(Database $db, string $sql, array $params): DbResult
    {
        return $db->runTyped($sql, $params);
    }

    private function now(): int
    {
        return ($this->clock)();
    }

    private function month(): string
    {
        return gmdate('Y-m', $this->now());
    }

    private function stamp(): string
    {
        return gmdate('Y-m-d H:i:s', $this->now());
    }
}

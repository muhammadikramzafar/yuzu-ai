<?php

declare(strict_types=1);

namespace Yuzu\Store;

use InvalidArgumentException;

/**
 * MySQL/MariaDB through WordPress's $wpdb, so the WordPress plugin opens no connection of its own
 * (no PDO at all). Every value goes through $wpdb->prepare(): integers as %d (they stay integers),
 * floats as %f, text as %s, null as NULL. Errors are thrown as DatabaseException carrying the MySQL
 * error number; $wpdb is told not to print them, and its settings are put back afterwards.
 *
 * $wpdb has no inTransaction(), so the open state is tracked here. Tables are named by Database
 * (the {table} prefix), not by this class.
 */
final class WpdbDriver implements Driver
{
    private bool $open = false;

    /** @param object $wpdb the global \wpdb (typed object so the core needs no WordPress classes) */
    public function __construct(private readonly object $wpdb)
    {
    }

    public function name(): string
    {
        return 'mysql';
    }

    public function run(string $sql, array $params = [], bool $typed = false): Result
    {
        if ($params !== []) {
            $sql = $this->bind($sql, array_values($params));
        }
        $returned = $this->query($sql);
        $w = $this->wpdb;
        if (preg_match('/^\s*(?:insert|replace|update|delete|create|alter|truncate|drop)\s/i', $sql)) {
            return new Result([], is_int($returned) ? $returned : 0);
        }
        $rows = [];
        foreach ((array) $w->last_result as $row) {
            $rows[] = (array) $row;
        }
        return new Result($rows, count($rows));
    }

    public function exec(string $sql): void
    {
        $this->query($sql);
    }

    public function lastInsertId(): int
    {
        return (int) $this->wpdb->insert_id;
    }

    public function inTransaction(): bool
    {
        return $this->open;
    }

    public function begin(): void
    {
        $this->query('START TRANSACTION');
        $this->open = true;
    }

    public function commit(): void
    {
        $this->open = false;
        $this->query('COMMIT');
    }

    public function rollBack(): void
    {
        // MySQL has already rolled the transaction back after a deadlock; ROLLBACK is then a no-op.
        $this->open = false;
        $this->query('ROLLBACK');
    }

    /** @return int|bool what $wpdb->query() returned (rows affected for writes) */
    private function query(string $sql): int|bool
    {
        $w = $this->wpdb;
        $suppress = $w->suppress_errors(true);
        $show = $w->show_errors(false);
        try {
            $returned = $w->query($sql); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared, WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching -- values are prepared in bind(); schema SQL has none
            $failed = $returned === false || (string) $w->last_error !== '';
            $message = (string) $w->last_error;
            // wpdb gives no error number; the budget needs it to retry MySQL deadlocks (1213) and lock waits (1205)
            $errno = $failed && $w->dbh instanceof \mysqli ? mysqli_errno($w->dbh) : 0; // phpcs:ignore WordPress.DB.RestrictedFunctions.mysql_mysqli_errno -- read-only error number of wpdb's own connection, see above
        } finally {
            $w->suppress_errors($suppress);
            $w->show_errors($show);
        }
        if ($failed) {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- never shown to visitors: callers log the class only and answer with a generic error
            throw new DatabaseException($message !== '' ? $message : 'Yuzu: the database query failed', $errno);
        }
        return $returned;
    }

    /**
     * Replaces each `?` outside quotes with its prepared value.
     *
     * @param list<mixed> $params
     */
    private function bind(string $sql, array $params): string
    {
        $out = '';
        $n = 0;
        $quote = '';
        $len = strlen($sql);
        for ($i = 0; $i < $len; $i++) {
            $ch = $sql[$i];
            if ($quote !== '') {
                $out .= $ch;
                if ($ch === '\\' && $quote !== '`' && $i + 1 < $len) {
                    $out .= $sql[++$i];
                } elseif ($ch === $quote) {
                    if ($i + 1 < $len && $sql[$i + 1] === $quote) { // doubled quote
                        $out .= $sql[++$i];
                    } else {
                        $quote = '';
                    }
                }
                continue;
            }
            if ($ch === "'" || $ch === '"' || $ch === '`') {
                $quote = $ch;
                $out .= $ch;
            } elseif ($ch === '?') {
                if (!array_key_exists($n, $params)) {
                    throw new InvalidArgumentException('Yuzu: more ? placeholders than values');
                }
                $out .= $this->literal($params[$n++]);
            } else {
                $out .= $ch;
            }
        }
        if ($n !== count($params)) {
            throw new InvalidArgumentException('Yuzu: more values than ? placeholders');
        }
        return $out;
    }

    private function literal(mixed $value): string
    {
        $w = $this->wpdb;
        if ($value === null) {
            return 'NULL';
        }
        if (is_bool($value)) {
            $value = (int) $value;
        }
        if (is_int($value)) {
            return (string) $w->prepare('%d', $value);
        }
        if (is_float($value)) {
            return (string) $w->prepare('%f', $value);
        }
        return (string) $w->prepare('%s', (string) $value);
    }
}

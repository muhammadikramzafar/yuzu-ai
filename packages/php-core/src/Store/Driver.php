<?php

declare(strict_types=1);

namespace Yuzu\Store;

/**
 * What Database needs from a connection. Two implementations: PdoDriver (SQLite and MySQL, used by
 * the standalone app, Laravel and the tests) and WpdbDriver (WordPress's $wpdb, used by the plugin).
 *
 * Errors are thrown: PdoDriver lets PDOException through, WpdbDriver throws DatabaseException.
 * Database::errorNumber() reads the MySQL error number from either.
 */
interface Driver
{
    /** 'sqlite' or 'mysql' (the SQL dialect). */
    public function name(): string;

    /**
     * Runs one statement; `?` marks a bound value. With $typed, integers are bound as integers
     * (the budget SQL relies on it); without, PdoDriver binds everything as text, as it always did.
     *
     * @param array<int|string, mixed> $params
     */
    public function run(string $sql, array $params = [], bool $typed = false): Result;

    /** Runs a statement with no values (schema changes, SET, PRAGMA). */
    public function exec(string $sql): void;

    public function lastInsertId(): int;

    public function inTransaction(): bool;

    public function begin(): void;

    public function commit(): void;

    public function rollBack(): void;
}

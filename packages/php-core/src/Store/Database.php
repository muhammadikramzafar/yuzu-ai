<?php

declare(strict_types=1);

namespace Yuzu\Store;

use InvalidArgumentException;
use LogicException;
use PDO;

/**
 * Yuzu's database access: SQLite (default) and MySQL/MariaDB through PDO, or MySQL through
 * WordPress's $wpdb. The work goes through a Driver; this class adds the {table} prefix, row
 * helpers and transactions. Table names are written as {table} in SQL and get the configured prefix.
 */
final class Database
{
    private Driver $conn;

    private int $savepoints = 0;

    /** @param PDO|Driver $connection a PDO connection (wrapped in PdoDriver) or a Driver such as WpdbDriver */
    public function __construct(PDO|Driver $connection, private readonly string $prefix = 'yuzu_')
    {
        if (!preg_match('/^[A-Za-z0-9_]{0,32}$/', $prefix)) {
            throw new InvalidArgumentException('Yuzu: table prefix may only contain letters, digits and underscores');
        }
        $this->conn = $connection instanceof Driver ? $connection : new PdoDriver($connection);
    }

    /** Open a SQLite file, creating its folder; the folder should not be web-accessible. */
    public static function sqlite(string $file, string $prefix = 'yuzu_'): self
    {
        $dir = dirname($file);
        if ($file !== ':memory:' && !is_dir($dir)) {
            mkdir($dir, 0750, true); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_mkdir -- SQLite hosts only (standalone, tests); WordPress uses $wpdb and never calls sqlite()
        }
        $pdo = new PDO('sqlite:' . $file);
        if ($file !== ':memory:') {
            $pdo->exec('PRAGMA journal_mode = WAL');
        }
        return new self($pdo, $prefix);
    }

    /** @param array{host?: string, port?: int, database: string, username: string, password: string} $c */
    public static function mysql(array $c, string $prefix = 'yuzu_'): self
    {
        $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $c['host'] ?? '127.0.0.1', $c['port'] ?? 3306, $c['database']);
        $pdo = new PDO($dsn, $c['username'], $c['password'], [PDO::MYSQL_ATTR_INIT_COMMAND => "SET time_zone = '+00:00'"]);
        return new self($pdo, $prefix);
    }

    /** 'sqlite' or 'mysql': the SQL dialect. */
    public function driver(): string
    {
        return $this->conn->name();
    }

    public function connection(): Driver
    {
        return $this->conn;
    }

    /** The PDO connection; only with PdoDriver (tests and tools that need raw PDO). */
    public function pdo(): PDO
    {
        if (!$this->conn instanceof PdoDriver) {
            throw new LogicException('Yuzu: this database does not use PDO');
        }
        return $this->conn->pdo();
    }

    /** True while a transaction is open on the connection (the host's or ours). */
    public function inTransaction(): bool
    {
        return $this->conn->inTransaction();
    }

    /** True when $e is a database error (PDOException from PdoDriver, DatabaseException from WpdbDriver). */
    public static function isError(\Throwable $e): bool
    {
        return $e instanceof DatabaseException || $e instanceof \PDOException;
    }

    /** The MySQL error number of a database error (1213 deadlock, 1205 lock wait timeout…), or 0. */
    public static function errorNumber(\Throwable $e): int
    {
        if ($e instanceof DatabaseException) {
            return (int) $e->getCode();
        }
        return $e instanceof \PDOException ? (int) ($e->errorInfo[1] ?? 0) : 0;
    }

    public function table(string $name): string
    {
        return $this->prefix . $name;
    }

    public function sql(string $sql): string
    {
        return (string) preg_replace_callback('/\{([a-z_]+)\}/', fn ($m) => $this->table($m[1]), $sql);
    }

    /** @param array<int|string, mixed> $params */
    public function run(string $sql, array $params = []): Result
    {
        return $this->conn->run($this->sql($sql), $params);
    }

    /**
     * Like run(), with integers bound as integers. Needed on SQLite: a parameter bound as text
     * compared with an expression such as `spent + reserved + ?` compares as text, not as a number.
     *
     * @param array<int|string, mixed> $params
     */
    public function runTyped(string $sql, array $params = []): Result
    {
        return $this->conn->run($this->sql($sql), $params, true);
    }

    /** Runs SQL that has no values (schema changes, PRAGMA, SET). */
    public function exec(string $sql): void
    {
        $this->conn->exec($this->sql($sql));
    }

    /** @return array<string, mixed>|null */
    public function one(string $sql, array $params = []): ?array
    {
        $row = $this->run($sql, $params)->fetch();
        return $row === false ? null : $row;
    }

    /** @return list<array<string, mixed>> */
    public function all(string $sql, array $params = []): array
    {
        return $this->run($sql, $params)->fetchAll();
    }

    public function value(string $sql, array $params = []): mixed
    {
        $v = $this->run($sql, $params)->fetchColumn();
        return $v === false ? null : $v;
    }

    /** @param array<string, mixed> $row */
    public function insert(string $table, array $row): int
    {
        $cols = self::columns($table, $row);
        $sql = sprintf(
            'INSERT INTO {%s} (%s) VALUES (%s)',
            $table,
            implode(', ', $cols),
            implode(', ', array_fill(0, count($cols), '?'))
        );
        $this->run($sql, array_values($row));
        return $this->conn->lastInsertId();
    }

    /**
     * Inserts the row unless it would break a primary or unique key (INSERT OR IGNORE on SQLite,
     * INSERT IGNORE on MySQL). True when a row was added.
     *
     * @param array<string, mixed> $row
     */
    public function insertIgnore(string $table, array $row): bool
    {
        $cols = self::columns($table, $row);
        $sql = sprintf(
            '%s INTO {%s} (%s) VALUES (%s)',
            $this->driver() === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE',
            $table,
            implode(', ', $cols),
            implode(', ', array_fill(0, count($cols), '?'))
        );
        return $this->run($sql, array_values($row))->rowCount() > 0;
    }

    /** Insert or replace by primary key (SQLite and MySQL both support REPLACE). */
    public function replace(string $table, array $row): void
    {
        $cols = self::columns($table, $row);
        $sql = sprintf(
            'REPLACE INTO {%s} (%s) VALUES (%s)',
            $table,
            implode(', ', $cols),
            implode(', ', array_fill(0, count($cols), '?'))
        );
        $this->run($sql, array_values($row));
    }

    /** Table and column names are code-defined, but are checked anyway. @return list<string> */
    private static function columns(string $table, array $row): array
    {
        $cols = array_keys($row);
        foreach (array_merge([$table], $cols) as $name) {
            if (!is_string($name) || !preg_match('/^[a-z_]+$/', $name)) {
                throw new InvalidArgumentException('Yuzu: bad table or column name');
            }
        }
        return $cols;
    }

    /**
     * Runs $fn in a transaction. When the host (Laravel, WordPress…) already has one open on the same
     * connection, a savepoint is used instead, so Yuzu never commits or rolls back the host's work.
     */
    public function transaction(callable $fn): mixed
    {
        if ($this->conn->inTransaction()) {
            $name = 'yuzu_sp' . (++$this->savepoints);
            $this->conn->exec('SAVEPOINT ' . $name);
            try {
                $result = $fn($this);
                $this->conn->exec('RELEASE SAVEPOINT ' . $name);
                return $result;
            } catch (\Throwable $e) {
                $this->conn->exec('ROLLBACK TO SAVEPOINT ' . $name);
                throw $e;
            } finally {
                $this->savepoints--;
            }
        }
        $this->conn->begin();
        try {
            $result = $fn($this);
            $this->conn->commit();
            return $result;
        } catch (\Throwable $e) {
            $this->conn->rollBack();
            throw $e;
        }
    }

    /** Current UTC time as stored in every table. */
    public static function now(int $offsetSeconds = 0): string
    {
        return gmdate('Y-m-d H:i:s', time() + $offsetSeconds);
    }
}

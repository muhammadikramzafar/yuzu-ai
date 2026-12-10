<?php

declare(strict_types=1);

namespace Yuzu\Store;

use InvalidArgumentException;
use PDO;

/** SQLite and MySQL/MariaDB through PDO. The only file (with Database::sqlite/mysql) that needs the PDO extension. */
final class PdoDriver implements Driver
{
    private string $name;

    public function __construct(private readonly PDO $pdo)
    {
        $this->name = (string) $pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
        if (!in_array($this->name, ['sqlite', 'mysql'], true)) {
            throw new InvalidArgumentException('Yuzu: unsupported database driver ' . $this->name . ' (use sqlite or mysql)');
        }
        $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
        if ($this->name === 'sqlite') {
            $pdo->exec('PRAGMA foreign_keys = ON');
            $pdo->exec('PRAGMA busy_timeout = 5000');
        }
    }

    public function pdo(): PDO
    {
        return $this->pdo;
    }

    public function name(): string
    {
        return $this->name;
    }

    public function run(string $sql, array $params = [], bool $typed = false): Result
    {
        $stmt = $this->pdo->prepare($sql);
        if ($typed) {
            foreach (array_values($params) as $i => $value) {
                $type = is_int($value) ? PDO::PARAM_INT : ($value === null ? PDO::PARAM_NULL : PDO::PARAM_STR);
                $stmt->bindValue($i + 1, $value, $type);
            }
            $stmt->execute();
        } else {
            $stmt->execute($params);
        }
        return new Result($stmt->columnCount() > 0 ? $stmt->fetchAll(PDO::FETCH_ASSOC) : [], $stmt->rowCount());
    }

    public function exec(string $sql): void
    {
        $this->pdo->exec($sql);
    }

    public function lastInsertId(): int
    {
        return (int) $this->pdo->lastInsertId();
    }

    public function inTransaction(): bool
    {
        return $this->pdo->inTransaction();
    }

    public function begin(): void
    {
        $this->pdo->beginTransaction();
    }

    public function commit(): void
    {
        $this->pdo->commit();
    }

    public function rollBack(): void
    {
        $this->pdo->rollBack();
    }
}

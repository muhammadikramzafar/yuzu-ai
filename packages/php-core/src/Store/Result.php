<?php

declare(strict_types=1);

namespace Yuzu\Store;

/** Rows (associative) and the affected-row count of one statement, whichever driver ran it. */
final class Result
{
    private int $pos = 0;

    /** @param list<array<string, mixed>> $rows */
    public function __construct(private readonly array $rows = [], private readonly int $affected = 0)
    {
    }

    /** Rows changed by INSERT/UPDATE/DELETE (changed, not matched, on MySQL); rows returned by SELECT. */
    public function rowCount(): int
    {
        return $this->affected;
    }

    /** @return array<string, mixed>|false */
    public function fetch(): array|false
    {
        return $this->rows[$this->pos++] ?? false;
    }

    /** @return list<array<string, mixed>> */
    public function fetchAll(): array
    {
        $rest = array_slice($this->rows, $this->pos);
        $this->pos = count($this->rows);
        return $rest;
    }

    /** First column of the next row, or false when there is none. */
    public function fetchColumn(): mixed
    {
        $row = $this->fetch();
        if ($row === false || $row === []) {
            return false;
        }
        return reset($row);
    }
}

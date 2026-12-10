<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

/**
 * Lets a host plug in its own data without writing a class:
 * new CallbackSource(fn ($query, $page, $lang, $limit) => [new Item(...), ...])
 */
final class CallbackSource implements Source
{
    /** @var callable(string, ?string, string, int): list<Item> */
    private $callback;

    public function __construct(callable $callback)
    {
        $this->callback = $callback;
    }

    public function search(string $query, ?string $page, string $lang, int $limit): array
    {
        $items = ($this->callback)($query, $page, $lang, $limit);
        return array_values(array_filter(is_array($items) ? $items : [], static fn ($i) => $i instanceof Item));
    }
}

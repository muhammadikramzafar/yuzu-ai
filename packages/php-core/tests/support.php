<?php

declare(strict_types=1);

use Yuzu\Ai\BudgetGate;
use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\Hold;
use Yuzu\Ai\NoPaidGate;
use Yuzu\Http\Transport;
use Yuzu\Providers\Provider;
use Yuzu\Providers\Result;
use Yuzu\Store\Database;
use Yuzu\Yuzu;

/** Minimal assertions and reporting. */
final class T
{
    private static int $passed = 0;
    /** @var list<string> */
    private static array $failures = [];
    private static string $current = '';

    public static function test(string $name, callable $fn): void
    {
        self::$current = $name;
        try {
            $fn();
            self::$passed++;
            echo '.';
        } catch (\Throwable $e) {
            self::$failures[] = $name . "\n    " . $e->getMessage() . "\n    at " . basename($e->getFile()) . ':' . $e->getLine();
            echo 'F';
        }
    }

    public static function true(mixed $value, string $message = 'expected true'): void
    {
        if ($value !== true) {
            throw new RuntimeException($message . ' (got ' . var_export($value, true) . ')');
        }
    }

    public static function false(mixed $value, string $message = 'expected false'): void
    {
        if ($value !== false) {
            throw new RuntimeException($message . ' (got ' . var_export($value, true) . ')');
        }
    }

    public static function same(mixed $expected, mixed $actual, string $message = ''): void
    {
        if ($expected !== $actual) {
            throw new RuntimeException(($message !== '' ? $message . ': ' : '') . 'expected ' . self::show($expected) . ', got ' . self::show($actual));
        }
    }

    public static function contains(string $needle, string $haystack, string $message = ''): void
    {
        if (!str_contains($haystack, $needle)) {
            throw new RuntimeException(($message !== '' ? $message . ': ' : '') . 'expected to contain ' . self::show($needle) . ' in ' . self::show(mb_substr($haystack, 0, 300)));
        }
    }

    public static function notContains(string $needle, string $haystack, string $message = ''): void
    {
        if (str_contains($haystack, $needle)) {
            throw new RuntimeException(($message !== '' ? $message . ': ' : '') . 'did not expect ' . self::show($needle));
        }
    }

    public static function throws(callable $fn, string $class = \Throwable::class): void
    {
        try {
            $fn();
        } catch (\Throwable $e) {
            if ($e instanceof $class) {
                return;
            }
            throw new RuntimeException('expected ' . $class . ', got ' . get_class($e) . ': ' . $e->getMessage());
        }
        throw new RuntimeException('expected ' . $class . ' to be thrown');
    }

    public static function report(): int
    {
        echo "\n\n" . self::$passed . ' passed, ' . count(self::$failures) . " failed\n";
        foreach (self::$failures as $f) {
            echo "\nFAIL " . $f . "\n";
        }
        return self::$failures === [] ? 0 : 1;
    }

    private static function show(mixed $v): string
    {
        return is_string($v) ? '"' . $v . '"' : (string) json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }
}

/** Replays queued responses instead of calling the network; records requests. */
final class FakeTransport implements Transport
{
    /** @var list<array{status: int, headers: array<string, string>, body: string, error: ?string, timed_out: bool}> */
    public array $queue = [];
    /** @var list<array{url: string, headers: array<string, string>, body: array<string, mixed>}> */
    public array $requests = [];

    public function push(int $status, array $body = [], array $headers = []): self
    {
        $this->queue[] = ['status' => $status, 'headers' => $headers, 'body' => (string) json_encode($body), 'error' => null, 'timed_out' => false];
        return $this;
    }

    public function pushTimeout(): self
    {
        $this->queue[] = ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'cURL error 28', 'timed_out' => true];
        return $this;
    }

    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        $this->requests[] = ['url' => $url, 'headers' => $headers, 'body' => (array) json_decode($body, true)];
        return array_shift($this->queue) ?? ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'no fake response queued', 'timed_out' => false];
    }

    /** @var array<string, array{status: int, headers: array<string, string>, body: string}> GET responses by exact URL */
    public array $pages = [];
    /** @var list<string> */
    public array $fetched = [];

    /** Serve $body at $url for GET (content type defaults to HTML). */
    public function page(string $url, string $body, int $status = 200, array $headers = ['content-type' => 'text/html; charset=utf-8']): self
    {
        $this->pages[$url] = ['status' => $status, 'headers' => $headers, 'body' => $body];
        return $this;
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        $this->fetched[] = $url;
        $p = $this->pages[$url] ?? ['status' => 404, 'headers' => ['content-type' => 'text/html'], 'body' => 'Not found'];
        return ['status' => $p['status'], 'headers' => $p['headers'], 'body' => substr($p['body'], 0, $maxBytes), 'error' => null, 'timed_out' => false];
    }

    public static function ok(string $text): array
    {
        return ['choices' => [['message' => ['content' => $text], 'finish_reason' => 'stop']], 'usage' => ['prompt_tokens' => 10, 'completion_tokens' => 5, 'total_tokens' => 15]];
    }
}

/** A provider that returns scripted results and counts calls. */
final class ScriptedProvider implements Provider
{
    public int $calls = 0;
    /** @var list<array<string, mixed>> options of each call */
    public array $options = [];

    /** @param list<string> $statuses "ok" or a failure status, used in order (last one repeats) */
    public function __construct(private readonly string $name, private array $statuses, private readonly ?int $retryAfter = null)
    {
    }

    public function generate(array $messages, array $options = []): Result
    {
        $this->calls++;
        $this->options[] = $options;
        $status = count($this->statuses) > 1 ? array_shift($this->statuses) : $this->statuses[0];
        $r = new Result();
        $r->provider = $this->name;
        $r->model = 'm';
        $r->status = $status;
        $r->ok = $status === 'ok';
        $r->text = $r->ok ? 'answer from ' . $this->name : '';
        $r->retryAfter = $this->retryAfter;
        return $r;
    }

    public function slot(): string
    {
        return $this->name . ':m';
    }

    public function provider(): string
    {
        return $this->name;
    }

    public function model(): string
    {
        return 'm';
    }
}

/** A provider that throws (a broken adapter); counts calls. */
final class ThrowingProvider implements Provider
{
    public int $calls = 0;

    public function __construct(private readonly string $name)
    {
    }

    public function generate(array $messages, array $options = []): Result
    {
        $this->calls++;
        throw new RuntimeException('adapter exploded');
    }

    public function slot(): string
    {
        return $this->name . ':m';
    }

    public function provider(): string
    {
        return $this->name;
    }

    public function model(): string
    {
        return 'm';
    }
}

/** A BudgetGate for Router tests: allows or refuses, hands out holds, records every reserve and settle. */
final class FakeGate implements BudgetGate
{
    /** @var list<array{slot: string, input: int, max_output: int}> */
    public array $reserved = [];
    /** @var list<array{hold: Hold, status: string, cost: int, billing: string}> */
    public array $settled = [];
    private int $next = 1;

    public function __construct(public bool $allowed = true, public bool $room = true, public int $holdMicros = 5000)
    {
    }

    public function paidAllowed(): bool
    {
        return $this->allowed;
    }

    public function reserve(ChainEntry $entry, int $inputTokens, int $maxOutputTokens): ?Hold
    {
        $this->reserved[] = ['slot' => $entry->slot(), 'input' => $inputTokens, 'max_output' => $maxOutputTokens];
        if (!$this->room) {
            return null;
        }
        return new Hold($this->next++, gmdate('Y-m'), $this->holdMicros, $entry->slot());
    }

    public function settle(Hold $hold, Result $result, int $costMicros): void
    {
        $this->settled[] = ['hold' => $hold, 'status' => $result->status, 'cost' => $costMicros, 'billing' => $result->billing];
    }

    public function status(): array
    {
        return (new NoPaidGate())->status();
    }

    /** Holds handed out and not yet settled. */
    public function open(): int
    {
        return ($this->next - 1) - count($this->settled);
    }
}

const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

/** A Yuzu instance on an in-memory SQLite database. */
function make_yuzu(array $options = []): Yuzu
{
    $yuzu = new Yuzu(array_merge([
        'secret' => TEST_SECRET,
        'database' => Database::sqlite(':memory:'),
        'config' => ['site' => ['name' => 'Test Site', 'url' => 'https://example.ae']],
    ], $options));
    $yuzu->install();
    return $yuzu;
}

/** spec/fixtures/routing.json: chain order and geo cases shared with other cores. @return array<string, mixed> */
function routing_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/routing.json'), true);
}

/** @return array<string, mixed> */
function fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/core.json'), true);
}

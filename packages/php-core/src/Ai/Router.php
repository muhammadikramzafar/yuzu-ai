<?php

declare(strict_types=1);

namespace Yuzu\Ai;

use Yuzu\Config\Defaults;
use Yuzu\Providers\Provider;
use Yuzu\Providers\Result;
use Yuzu\Store\Store;

/**
 * Tries chain entries in the order the AI mode gives (ChainPlanner) until one answers
 * (spec/v0.2.md 2.2). A rate-limited or broken entry rests for a while (cooldown); a free entry
 * over its daily cap is skipped; a region-restricted free tier is skipped unless the visitor's
 * country is known and allowed; every call is logged.
 *
 * Free-only guard (section 0): a paid entry is called only in a paid mode, when the gate allows
 * paid calls and only while the Router holds a Hold from BudgetGate::reserve() for it. No hold,
 * no call. The hold is settled in `finally`, whether the call answers, fails or throws.
 */
final class Router
{
    /** @var list<ChainEntry> */
    private readonly array $entries;
    private readonly BudgetGate $gate;
    private readonly string $mode;
    /** Default context for generate() calls that pass none (see within()). */
    private ?CallContext $context = null;

    /**
     * @param list<ChainEntry|Provider> $entries in chain order; a bare Provider is a free, unrestricted entry
     * @param array{max_output_tokens: int, temperature: float, connect_timeout: int, timeout: int, total_timeout: int, per_provider_day: int, cooldown_rate_limit: int, cooldown_broken: int} $limits
     * @param ?BudgetGate $gate null = NoPaidGate (paid never allowed)
     * @param string $mode free_only, free_first, paid_first or paid_only; anything else is free_only
     */
    public function __construct(
        array $entries,
        private readonly Store $store,
        private array $limits,
        ?BudgetGate $gate = null,
        string $mode = 'free_only',
    ) {
        $list = [];
        foreach ($entries as $entry) {
            if ($entry instanceof ChainEntry) {
                $list[] = $entry;
            } elseif ($entry instanceof Provider) {
                $list[] = new ChainEntry($entry);
            } else {
                throw new \InvalidArgumentException('Yuzu: the Router takes ChainEntry or Provider objects');
            }
        }
        $this->entries = $list;
        $this->gate = $gate ?? new NoPaidGate();
        $this->mode = ChainPlanner::mode($mode);
        // Missing or empty limits fall back to the defaults, so a bad setting can't stop every chat
        foreach (Defaults::all()['limits'] as $name => $default) {
            if (!isset($this->limits[$name]) || !is_numeric($this->limits[$name])) {
                $this->limits[$name] = $default;
            }
        }
    }

    /** The effective AI mode this router runs in. */
    public function mode(): string
    {
        return $this->mode;
    }

    /** Every entry, in chain order (free and paid, whatever the mode). @return list<ChainEntry> */
    public function entries(): array
    {
        return $this->entries;
    }

    /**
     * True when at least one entry could ever be tried in this mode: free entries (not in
     * paid_only), plus paid ones in a paid mode, whatever the budget's state. So paid_only with a
     * stopped budget still reports ready; the visitor then gets "unavailable", as when every free
     * entry is resting.
     */
    public function ready(): bool
    {
        return $this->count() > 0;
    }

    /** The number of entries ready() counts (the same set for every purpose; only the order differs). */
    public function count(): int
    {
        return count(ChainPlanner::order($this->entries, $this->mode, 'chat'));
    }

    /** @return list<ChainEntry> in the order a call with this purpose would try them (for the overview). */
    public function plan(string $purpose = 'chat'): array
    {
        return ChainPlanner::order($this->entries, $this->mode, $purpose);
    }

    /**
     * Runs $fn with $ctx as the default context for generate() calls that pass none, so nested
     * helper calls (QueryTranslator) carry the conversation and the visitor's country.
     */
    public function within(CallContext $ctx, callable $fn): mixed
    {
        $saved = $this->context;
        $this->context = $ctx;
        try {
            return $fn();
        } finally {
            $this->context = $saved;
        }
    }

    /**
     * @param list<array{role: string, content: string}> $messages
     * @param array<string, int|float> $overrides limits for this call only, e.g. ['max_output_tokens' => 300, 'temperature' => 0]
     * @param ?CallContext $ctx conversation and country; null = the within() context, else none (country unknown)
     */
    public function generate(array $messages, string $purpose = 'chat', array $overrides = [], ?CallContext $ctx = null): Result
    {
        $ctx ??= $this->context;
        $saved = $this->limits;
        foreach ($overrides as $name => $value) {
            if (isset($this->limits[$name]) && is_numeric($value)) {
                $this->limits[$name] = $value;
            }
        }
        try {
            return $this->attempt($messages, $purpose, $ctx);
        } finally {
            $this->limits = $saved;
        }
    }

    /** @param list<array{role: string, content: string}> $messages */
    private function attempt(array $messages, string $purpose, ?CallContext $ctx): Result
    {
        $deadline = microtime(true) + (int) $this->limits['total_timeout'];
        $last = null;
        $tried = 0;
        $gated = false;

        foreach (ChainPlanner::order($this->entries, $this->mode, $purpose) as $entry) {
            $provider = $entry->provider;
            $paid = $entry->billing !== 'free';
            if (self::regionBlocked($entry, $ctx)) {
                continue; // not tried: no usage row
            }
            // The daily cap is for free entries; paid entries are limited by the budget instead
            if ($this->resting($provider) || (!$paid && $this->overDailyCap($provider))) {
                continue;
            }
            $left = (int) floor($deadline - microtime(true));
            if ($left < 3) {
                break;
            }

            $options = [
                'max_tokens' => (int) $this->limits['max_output_tokens'],
                'temperature' => (float) $this->limits['temperature'],
                'connect_timeout' => (int) $this->limits['connect_timeout'],
                'timeout' => min((int) $this->limits['timeout'], $left),
            ];
            if ($paid) {
                $result = $this->callPaid($entry, $messages, $options);
                if ($result === null) {
                    $gated = true;
                    continue;
                }
            } else {
                $result = $provider->generate($messages, $options);
                $result->billing = 'free';
                $result->costMicros = 0;
                $result->tokensEstimated = false;
            }
            $this->safeLog($result, $purpose, $tried > 0, $ctx);
            $tried++;
            $last = $result;

            if ($result->ok) {
                return $result;
            }
            if ($result->status === 'rate_limited') {
                $this->rest($provider, max((int) $this->limits['cooldown_rate_limit'], (int) $result->retryAfter));
            } elseif ($result->broken()) {
                // Bad key, unknown model or a billing problem: rest it; the admin sees it in the usage log
                $this->rest($provider, (int) $this->limits['cooldown_broken']);
            } elseif ($result->status === 'refused') {
                // A content filter refused the request: another model shouldn't be asked to answer it
                break;
            }
            // bad_request (e.g. too many tokens for this model, an option it doesn't accept),
            // malformed and transient errors: the next provider may well answer
        }

        if ($last === null && $gated) {
            // Visitors never see this: the public API answers the usual 503 "unavailable"
            return Result::unavailable('budget');
        }
        return $last ?? Result::unavailable('No provider available (none set up, all resting or over the daily cap)');
    }

    /**
     * A paid call: only in a paid mode, when the gate allows paid calls, and only while holding a
     * hold for it. Null = not called (no hold). The hold is settled in `finally`.
     *
     * @param list<array{role: string, content: string}> $messages
     * @param array{max_tokens: int, temperature: float, connect_timeout: int, timeout: int} $options
     */
    private function callPaid(ChainEntry $entry, array $messages, array $options): ?Result
    {
        if ($this->mode === 'free_only' || $entry->price === null || !$this->gate->paidAllowed()) {
            return null;
        }
        $hold = $this->gate->reserve($entry, Cost::messageTokens($messages), $options['max_tokens']);
        if (!$hold instanceof Hold) {
            return null;
        }
        $result = null;
        try {
            $result = $entry->provider->generate($messages, $options);
            return $result;
        } finally {
            $this->settle($entry, $hold, $result, $messages, $options['max_tokens']);
        }
    }

    /** @param list<array{role: string, content: string}> $messages */
    private function settle(ChainEntry $entry, Hold $hold, ?Result $result, array $messages, int $maxTokens): void
    {
        if ($result === null) {
            // The provider threw: no HTTP answer is known, so the call costs the full hold
            $result = new Result();
            $result->provider = $entry->provider->provider();
            $result->model = $entry->provider->model();
            $result->status = 'network';
            $result->error = 'provider error';
        }
        try {
            $cost = $entry->price !== null ? Cost::of($result, $entry->price, $messages, $hold, $maxTokens) : $hold->micros;
        } catch (\Throwable) {
            $cost = $hold->micros;
            $result->billing = 'paid';
            $result->costMicros = $cost;
            $result->tokensEstimated = true;
        }
        try {
            $this->gate->settle($hold, $result, $cost);
        } catch (\Throwable $e) {
            // A gate must not throw here; if one does, the hold is swept later as spent in full
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: settling a budget hold failed (' . get_class($e) . ')');
        }
    }

    /** A region-restricted free tier is tried only for a known, allowed country (unknown = restricted). */
    private static function regionBlocked(ChainEntry $entry, ?CallContext $ctx): bool
    {
        if ($entry->restrictedRegions === []) {
            return false;
        }
        $country = Geo::normalise($ctx?->country);
        return !Geo::freeTierAllowed($country) || in_array($country, $entry->restrictedRegions, true);
    }

    /** Seconds left of an entry's rest, or 0. */
    public function restingFor(Provider|ChainEntry $provider): int
    {
        $until = $this->store->stateExpiry('cooldown:' . $provider->slot());
        return $until === null ? 0 : max(0, $until - time());
    }

    private function resting(Provider $provider): bool
    {
        return $this->restingFor($provider) > 0;
    }

    private function rest(Provider $provider, int $seconds): void
    {
        $this->store->setState('cooldown:' . $provider->slot(), '1', max(1, min($seconds, 86400)));
    }

    private function overDailyCap(Provider $provider): bool
    {
        $cap = (int) $this->limits['per_provider_day'];
        if ($cap <= 0) {
            return false;
        }
        $since = gmdate('Y-m-d 00:00:00');
        return $this->store->successfulCallsSince($provider->provider(), $provider->model(), $since) >= $cap;
    }

    private function safeLog(Result $result, string $purpose, bool $fallback, ?CallContext $ctx): void
    {
        try {
            $this->store->logUsage($result, $purpose, $fallback, $ctx);
        } catch (\Throwable) {
            // Logging must never break a chat
        }
    }

    /** For tests and the admin "reset" button. */
    public function clearRest(Provider|ChainEntry $provider): void
    {
        $this->store->clearState('cooldown:' . $provider->slot());
    }
}

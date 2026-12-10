<?php

declare(strict_types=1);

namespace Yuzu\Providers;

/** A normalised answer, or failure, from one AI provider call. */
final class Result
{
    /** Statuses that mean "try the next provider": the request may work elsewhere or later. */
    public const TRANSIENT = ['rate_limited', 'server_error', 'timeout', 'network'];

    /**
     * Statuses that mean the provider is misconfigured: rest it for a while and show it to the admin.
     * 'billing': the provider refused for an account reason (no credit, payment needed).
     */
    public const BROKEN = ['auth', 'not_found', 'billing'];

    public bool $ok = false;
    /** ok, rate_limited, server_error, timeout, network, auth, not_found, billing, bad_request, malformed, refused, unavailable */
    public string $status = 'network';
    public string $text = '';
    public string $provider = '';
    public string $model = '';
    public ?int $httpStatus = null;
    public ?int $inputTokens = null;
    public ?int $outputTokens = null;
    public ?int $totalTokens = null;
    public int $latencyMs = 0;
    /** Seconds from a Retry-After header. */
    public ?int $retryAfter = null;
    public ?string $error = null;
    /** Estimated cost of this call in micro-dollars (1 USD = 1,000,000); 0 for free entries. Set by Ai\Cost::of(). */
    public int $costMicros = 0;
    /** True when the cost used estimated token counts (usage missing, or no HTTP answer). */
    public bool $tokensEstimated = false;
    /** Billing class of the entry that made the call: 'free' or 'paid'. Not the same thing as status 'billing'. */
    public string $billing = 'free';

    public function transient(): bool
    {
        return in_array($this->status, self::TRANSIENT, true);
    }

    public function broken(): bool
    {
        return in_array($this->status, self::BROKEN, true);
    }

    public static function unavailable(string $reason): self
    {
        $r = new self();
        $r->status = 'unavailable';
        $r->error = $reason;
        return $r;
    }
}

<?php

declare(strict_types=1);

namespace Yuzu\Ai;

use Yuzu\Providers\Result;

/**
 * What a paid call cost, in micro-dollars (spec/v0.2.md 3.3). Every estimate errs high on purpose:
 * bytes / 3 over-counts English (about 4 characters per token) and Arabic (2 bytes per letter).
 */
final class Cost
{
    /** Conservative token estimate: ceil(UTF-8 bytes / 3). */
    public static function tokens(string $text): int
    {
        return intdiv(strlen($text) + 2, 3);
    }

    /**
     * Messages: sum of tokens(content) + 4 per message + 3.
     *
     * @param list<array{role?: string, content?: mixed}>|array<int, mixed> $messages
     */
    public static function messageTokens(array $messages): int
    {
        $total = 3;
        foreach ($messages as $message) {
            $content = is_array($message) ? ($message['content'] ?? '') : $message;
            if (!is_string($content)) {
                // Structured content (parts): count its JSON, which can only over-count.
                $content = (string) json_encode($content, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            }
            $total += self::tokens($content) + 4;
        }
        return $total;
    }

    /**
     * Micro-dollars for a finished paid call; also sets $r->costMicros, $r->tokensEstimated and
     * $r->billing ('paid': only paid entries are priced).
     *
     * | outcome                                   | cost                                                 |
     * |-------------------------------------------|------------------------------------------------------|
     * | 2xx with both token counts                | price->micros(in, out)                               |
     * | 2xx with a count missing                  | missing in = messageTokens(), missing out =          |
     * |                                           | tokens(text), or $maxOutputTokens if the text is     |
     * |                                           | empty (the full hold when that is not given); flagged|
     * | 4xx / 5xx                                 | 0 (providers don't bill rejected requests)           |
     * | no HTTP answer (timeout, network, other)  | the full hold; flagged                               |
     *
     * A result with no HTTP status but status "ok" (a provider that doesn't report one) is treated
     * as 2xx; any other result without an HTTP status as "no answer".
     *
     * @param array<int, mixed> $messages the messages sent
     * @param ?int $maxOutputTokens the call's max_output_tokens (used when the answer is empty and its count missing)
     */
    public static function of(Result $r, Price $price, array $messages, Hold $hold, ?int $maxOutputTokens = null): int
    {
        $r->billing = 'paid';
        $http = $r->httpStatus;
        if ($http === null && $r->ok) {
            $http = 200;
        }

        if ($http !== null && $http >= 400 && $http <= 599) {
            return self::set($r, 0, false);
        }
        if ($http === null || $http < 200 || $http > 299) {
            return self::set($r, $hold->micros, true);
        }

        $in = $r->inputTokens;
        $out = $r->outputTokens;
        if ($in !== null && $out !== null && $in >= 0 && $out >= 0) {
            return self::set($r, $price->micros($in, $out), false);
        }
        if ($in === null || $in < 0) {
            $in = self::messageTokens($messages);
        }
        if ($out === null || $out < 0) {
            if ($r->text !== '') {
                $out = self::tokens($r->text);
            } elseif ($maxOutputTokens !== null && $maxOutputTokens >= 0) {
                $out = $maxOutputTokens;
            } else {
                // Unknown output size: the hold is the most this call could cost.
                return self::set($r, max($hold->micros, $price->micros($in, 0)), true);
            }
        }
        return self::set($r, $price->micros($in, $out), true);
    }

    private static function set(Result $r, int $micros, bool $estimated): int
    {
        $r->costMicros = $micros;
        $r->tokensEstimated = $estimated;
        return $micros;
    }
}

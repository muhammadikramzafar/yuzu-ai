<?php

declare(strict_types=1);

namespace Yuzu\Http;

/** Outgoing HTTP, behind an interface so provider and crawler code can be tested without the network. */
interface Transport
{
    /**
     * @param array<string, string> $headers
     * @return array{status: int, headers: array<string, string>, body: string, error: ?string, timed_out: bool}
     *         status 0 means no response (see error / timed_out)
     */
    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array;

    /**
     * GET without following redirects (the caller decides whether a Location is allowed).
     * The body is cut off at $maxBytes.
     *
     * @param array<string, string> $headers
     * @return array{status: int, headers: array<string, string>, body: string, error: ?string, timed_out: bool}
     *         headers are lower-case; a redirect's target is in headers['location']
     */
    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array;
}

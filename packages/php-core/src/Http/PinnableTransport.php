<?php

declare(strict_types=1);

namespace Yuzu\Http;

/**
 * A Transport that takes per-request options, chiefly to pin the address it connects to
 * (against DNS rebinding: the caller resolves and checks the host once, then the transport
 * must connect to exactly that address instead of resolving the name again).
 *
 * A separate interface, so existing Transport implementations keep working; callers check
 * `$transport instanceof PinnableTransport` and fall back to post()/get() otherwise.
 *
 * Options:
 *   'pin'       => list<string>  "host:port:address" entries (cURL CURLOPT_RESOLVE syntax, an
 *                                IPv6 address in brackets: "example.com:443:[2001:db8::1]").
 *                                The name is not looked up again, and the request fails
 *                                (status 0, error "address not allowed") when the connection
 *                                went to any other address.
 *   'check_ip'  => callable(string $ip): bool  the connected address must pass (e.g.
 *                                Yuzu\Support\IpGuard::isPublic(...)), checked the same way.
 *   'max_bytes' => int           GET only: cut the body off here (default 2,000,000).
 *
 * The connected address is checked before the request is sent when PHP supports
 * CURLOPT_PREREQFUNCTION (PHP 8.4+), and always again after the transfer.
 */
interface PinnableTransport extends Transport
{
    /**
     * @param 'GET'|'POST' $method
     * @param array<string, string> $headers
     * @param array{pin?: list<string>, check_ip?: callable(string): bool, max_bytes?: int} $options
     * @return array{status: int, headers: array<string, string>, body: string, error: ?string, timed_out: bool}
     */
    public function send(string $method, string $url, array $headers, ?string $body, int $connectTimeout, int $timeout, array $options = []): array;
}

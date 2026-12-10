<?php

declare(strict_types=1);

namespace Yuzu\Providers;

use RuntimeException;
use Yuzu\Support\IpGuard;

/**
 * Checks and pins the base URL of the "custom" provider (spec v0.2, 1.7), the same family of
 * rules as webhooks and the crawler: https only, no credentials, query or fragment, every
 * resolved address public. With ai.custom.allow_private (host config only) or dev mode, a
 * server on the owner's own network is allowed (loopback, private and unique-local
 * addresses, and plain http to localhost), but link-local addresses (169.254.0.0/16,
 * fe80::/10: cloud metadata services) never are.
 */
final class EndpointGuard
{
    public const MAX_LENGTH = 300;

    /** Ranges a local server may use when private addresses are allowed. */
    private const LOCAL_RANGES = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '::1/128', 'fc00::/7'];

    /** Never reachable, whatever the settings. */
    private const LINK_LOCAL = ['169.254.0.0/16', 'fe80::/10'];

    /** @var callable(string): list<string> */
    private $resolver;

    /** @param (callable(string): list<string>)|null $resolver host => IPs (tests); default: DNS A and AAAA */
    public function __construct(
        private readonly bool $allowPrivate,
        private readonly bool $dev,
        ?callable $resolver = null,
    ) {
        $this->resolver = $resolver ?? self::resolve(...);
    }

    /**
     * The form a base URL is stored and used in: trimmed, path ending with "/".
     * Returns the input trimmed when it can't be parsed (check() then refuses it).
     */
    public static function normalise(string $baseUrl): string
    {
        $url = trim($baseUrl);
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($url);
        if (!is_array($p) || isset($p['query']) || isset($p['fragment']) || str_contains($url, '?') || str_contains($url, '#')) {
            return $url;
        }
        $path = (string) ($p['path'] ?? '');
        return $path === '' || !str_ends_with($path, '/') ? $url . '/' : $url;
    }

    /** Null when the base URL may be used, else 'not https', 'credentials in url', 'query or fragment', 'unresolved' or 'blocked'. */
    public function check(string $baseUrl): ?string
    {
        return $this->vet($baseUrl)['problem'];
    }

    /**
     * Resolves once and returns the options for PinnableTransport::send(), so the request
     * connects only to the addresses checked here (no second DNS lookup).
     *
     * @return array{pin?: list<string>, check_ip: callable(string): bool}
     * @throws RuntimeException when check() fails
     */
    public function pin(string $baseUrl): array
    {
        $v = $this->vet($baseUrl);
        if ($v['problem'] !== null) {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- exception messages are never echoed to visitors (the API returns generic errors)
            throw new RuntimeException('Yuzu: custom endpoint not allowed (' . $v['problem'] . ')');
        }
        $addresses = $v['addresses'];
        $options = ['check_ip' => function (string $ip) use ($addresses): bool {
            $packed = @inet_pton(trim($ip, " []"));
            if ($packed === false) {
                return false;
            }
            foreach ($addresses as $a) {
                if (inet_pton(trim($a, '[]')) === $packed) {
                    return $this->ipAllowed($ip);
                }
            }
            return false;
        }];
        if ($v['pin'] !== null) {
            $options['pin'] = [$v['pin']];
        }
        return $options;
    }

    /** True when a request may connect to this address under the current settings. */
    public function ipAllowed(string $ip): bool
    {
        $ip = trim($ip, " \t[]");
        $packed = @inet_pton($ip);
        if ($packed === false) {
            return false;
        }
        $v4 = self::embeddedIpv4($packed);
        foreach (self::LINK_LOCAL as $cidr) {
            if (self::inCidr($packed, $cidr) || ($v4 !== null && self::inCidr((string) inet_pton($v4), $cidr))) {
                return false;
            }
        }
        if (IpGuard::isPublic($ip)) {
            return true;
        }
        if (!$this->localAllowed()) {
            return false;
        }
        $check = $v4 !== null ? (string) inet_pton($v4) : $packed;
        foreach (self::LOCAL_RANGES as $cidr) {
            if (self::inCidr($check, $cidr)) {
                return true;
            }
        }
        return false;
    }

    private function localAllowed(): bool
    {
        return $this->allowPrivate || $this->dev;
    }

    /** @return array{problem: ?string, pin: ?string, addresses: list<string>} */
    private function vet(string $baseUrl): array
    {
        $fail = static fn (string $problem): array => ['problem' => $problem, 'pin' => null, 'addresses' => []];
        $url = self::normalise($baseUrl);
        if ($url === '' || strlen($url) > self::MAX_LENGTH || preg_match('/[\s<>"\'\\\\\x00-\x1f\x7f]/', $url)) {
            return $fail('not https');
        }
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($url);
        if (!is_array($p) || empty($p['host']) || !isset($p['scheme'])) {
            return $fail('not https');
        }
        if (isset($p['user']) || isset($p['pass']) || str_contains((string) preg_replace('#^[a-z]+://#i', '', $url), '@')) {
            return $fail('credentials in url');
        }
        if (isset($p['query']) || isset($p['fragment']) || str_contains($url, '?') || str_contains($url, '#')) {
            return $fail('query or fragment');
        }
        $scheme = strtolower((string) $p['scheme']);
        $host = strtolower(trim((string) $p['host'], '[]'));
        $isLocalName = $host === 'localhost' || str_ends_with($host, '.localhost');
        $literal = filter_var($host, FILTER_VALIDATE_IP) !== false;

        if ($scheme === 'http') {
            // Plain http only to this machine, and only when local servers are allowed
            $loopbackLiteral = $literal && ($host === '::1' || self::inCidr((string) inet_pton($host), '127.0.0.0/8'));
            if (!$this->localAllowed() || (!$isLocalName && !$loopbackLiteral) || ($isLocalName && $host !== 'localhost')) {
                return $fail('not https');
            }
        } elseif ($scheme !== 'https') {
            return $fail('not https');
        }

        if ($isLocalName) {
            if (!$this->localAllowed()) {
                return $fail('blocked');
            }
            $ips = ['127.0.0.1', '::1']; // never looked up: always this machine
        } elseif ($literal) {
            $ips = [$host];
        } else {
            $ips = array_values(array_filter((array) ($this->resolver)($host), 'is_string'));
        }
        if ($ips === []) {
            return $fail('unresolved');
        }
        $addresses = [];
        foreach ($ips as $ip) {
            if (!$this->ipAllowed($ip)) {
                return $fail('blocked');
            }
            $addresses[] = str_contains($ip, ':') ? '[' . $ip . ']' : $ip;
        }
        $addresses = array_values(array_unique($addresses));
        $port = (int) ($p['port'] ?? ($scheme === 'http' ? 80 : 443));
        return [
            'problem' => null,
            'pin' => $literal ? null : $host . ':' . $port . ':' . implode(',', $addresses),
            'addresses' => $addresses,
        ];
    }

    /** @return list<string> */
    private static function resolve(string $host): array
    {
        $ips = @gethostbynamel($host) ?: [];
        $v6 = @dns_get_record($host, DNS_AAAA) ?: [];
        foreach ($v6 as $r) {
            if (isset($r['ipv6'])) {
                $ips[] = (string) $r['ipv6'];
            }
        }
        return array_values(array_unique($ips));
    }

    /** The IPv4 address inside an IPv4-mapped, -compatible or SIIT IPv6 address, else null. */
    private static function embeddedIpv4(string $packed): ?string
    {
        if (strlen($packed) !== 16) {
            return null;
        }
        if (str_starts_with($packed, str_repeat("\0", 10) . "\xff\xff")
            || str_starts_with($packed, str_repeat("\0", 8) . "\xff\xff\0\0")
            || (str_starts_with($packed, str_repeat("\0", 12)) && substr($packed, 12) !== "\0\0\0\0" && substr($packed, 12) !== "\0\0\0\1")) {
            return (string) inet_ntop(substr($packed, 12));
        }
        return null;
    }

    private static function inCidr(string $packed, string $cidr): bool
    {
        [$net, $bits] = explode('/', $cidr);
        $netPacked = inet_pton($net);
        if ($netPacked === false || strlen($netPacked) !== strlen($packed)) {
            return false;
        }
        $bits = (int) $bits;
        $bytes = intdiv($bits, 8);
        if (strncmp($packed, $netPacked, $bytes) !== 0) {
            return false;
        }
        $rest = $bits % 8;
        if ($rest === 0) {
            return true;
        }
        $mask = (0xff << (8 - $rest)) & 0xff;
        return (ord($packed[$bytes]) & $mask) === (ord($netPacked[$bytes]) & $mask);
    }
}

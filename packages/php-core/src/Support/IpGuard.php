<?php

declare(strict_types=1);

namespace Yuzu\Support;

/**
 * Which addresses outgoing requests (webhooks, the crawler) may connect to.
 *
 * IpGuard::isPrivate($ip) is true for anything that is not a plain public unicast address:
 * loopback, private, link-local, CGNAT, multicast, reserved and documentation ranges, and the
 * IPv6 forms that carry or tunnel an IPv4 address (IPv4-compatible ::a.b.c.d, SIIT
 * ::ffff:0:a.b.c.d, NAT64, 6to4 2002::/16, Teredo 2001::/32). An IPv4-mapped address
 * (::ffff:a.b.c.d) is judged by the IPv4 address inside it.
 * Unparseable input counts as private.
 */
final class IpGuard
{
    private const BLOCKED4 = [
        '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
        '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
        '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
    ];

    private const BLOCKED6 = [
        // IPv4-mapped ::ffff:a.b.c.d is decided by the IPv4 inside it
        '::/96',           // unspecified, loopback and IPv4-compatible (deprecated, never routed)
        '::ffff:0:0:0/96', // SIIT (IPv4-translated)
        '64:ff9b::/96',    // NAT64
        '64:ff9b:1::/48',  // local-use NAT64
        '100::/64',        // discard
        '2001::/23',       // IETF protocol assignments, Teredo 2001::/32 included
        '2001:db8::/32',   // documentation
        '2002::/16',       // 6to4
        'fc00::/7',        // unique local
        'fe80::/10',       // link-local
        'fec0::/10',       // site-local (deprecated)
        'ff00::/8',        // multicast
    ];

    /** True for addresses an outgoing request must never reach (also for anything unparseable). */
    public static function isPrivate(string $ip): bool
    {
        $packed = @inet_pton(trim($ip, " \t[]"));
        if ($packed === false) {
            return true;
        }
        if (strlen($packed) === 16) {
            $embedded = self::embeddedIpv4($packed);
            if ($embedded !== null && self::isPrivate($embedded)) {
                return true;
            }
            foreach (self::BLOCKED6 as $cidr) {
                if (self::inCidr($packed, $cidr)) {
                    return true;
                }
            }
            return false;
        }
        foreach (self::BLOCKED4 as $cidr) {
            if (self::inCidr($packed, $cidr)) {
                return true;
            }
        }
        return false;
    }

    public static function isPublic(string $ip): bool
    {
        return !self::isPrivate($ip);
    }

    /** The IPv4 address inside an IPv4-compatible, mapped or SIIT IPv6 address, else null. */
    private static function embeddedIpv4(string $packed): ?string
    {
        $zero10 = str_repeat("\0", 10);
        if (str_starts_with($packed, str_repeat("\0", 12))
            || str_starts_with($packed, $zero10 . "\xff\xff")
            || str_starts_with($packed, str_repeat("\0", 8) . "\xff\xff\0\0")) {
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

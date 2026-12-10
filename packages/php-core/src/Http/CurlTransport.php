<?php

declare(strict_types=1);

namespace Yuzu\Http;

/** cURL implementation of Transport; supports the per-request options of PinnableTransport. */
final class CurlTransport implements PinnableTransport
{
    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        return $this->send('POST', $url, $headers, $body, $connectTimeout, $timeout);
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        return $this->send('GET', $url, $headers, null, $connectTimeout, $timeout, ['max_bytes' => $maxBytes]);
    }

    public function send(string $method, string $url, array $headers, ?string $body, int $connectTimeout, int $timeout, array $options = []): array
    {
        $isGet = strtoupper($method) === 'GET';
        $maxBytes = max(0, (int) ($options['max_bytes'] ?? 2_000_000));
        $guard = self::addressGuard($options);

        $lines = [];
        foreach ($headers as $name => $value) {
            $lines[] = $name . ': ' . $value;
        }

        $received = [];
        $buffer = '';
        $truncated = false;
        $refused = false;
        $ch = curl_init($url);
        $curl = [
            CURLOPT_HTTPHEADER => $lines,
            CURLOPT_CONNECTTIMEOUT => max(1, $connectTimeout),
            CURLOPT_TIMEOUT => max(1, $timeout),
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS | CURLPROTO_HTTP,
            CURLOPT_ENCODING => '', // accept gzip/deflate
            CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$received): int {
                $parts = explode(':', $line, 2);
                if (count($parts) === 2) {
                    $name = strtolower(trim($parts[0]));
                    // Repeated X-Robots-Tag headers are all kept, one per line (each can name its own bot)
                    $received[$name] = $name === 'x-robots-tag' && isset($received[$name])
                        ? $received[$name] . "\n" . trim($parts[1])
                        : trim($parts[1]);
                } elseif (str_starts_with($line, 'HTTP/')) {
                    $received = []; // a new response (e.g. after 100 Continue)
                }
                return strlen($line);
            },
        ];
        if ($guard !== null) {
            if (!empty($options['pin'])) {
                $curl[CURLOPT_RESOLVE] = array_values(array_map('strval', (array) $options['pin']));
                $curl[CURLOPT_DNS_CACHE_TIMEOUT] = 0;
            }
            $curl[CURLOPT_PROXY] = ''; // a proxy would resolve the name itself: connect directly
            $curl[CURLOPT_FRESH_CONNECT] = true;
            if (defined('CURLOPT_PREREQFUNCTION')) {
                // PHP 8.4+: refuse before anything is sent
                $curl[constant('CURLOPT_PREREQFUNCTION')] = static function ($ch, string $primaryIp) use ($guard, &$refused): int {
                    if (!$guard($primaryIp)) {
                        $refused = true;
                        return (int) constant('CURL_PREREQFUNC_ABORT');
                    }
                    return (int) constant('CURL_PREREQFUNC_OK');
                };
            }
        }
        if (!$isGet) {
            $curl[CURLOPT_POST] = true;
            $curl[CURLOPT_POSTFIELDS] = (string) $body;
            $curl[CURLOPT_RETURNTRANSFER] = true;
        } else {
            $curl[CURLOPT_HTTPGET] = true;
            $curl[CURLOPT_WRITEFUNCTION] = static function ($ch, string $chunk) use (&$buffer, &$truncated, $maxBytes): int {
                $room = $maxBytes - strlen($buffer);
                if ($room <= 0) {
                    $truncated = true;
                    return 0; // abort the transfer
                }
                $buffer .= substr($chunk, 0, $room);
                return strlen($chunk);
            };
        }
        curl_setopt_array($ch, $curl);

        $raw = curl_exec($ch);
        $errno = curl_errno($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $primary = (string) curl_getinfo($ch, CURLINFO_PRIMARY_IP);
        curl_close($ch);

        if ($isGet) {
            $raw = $buffer;
            if ($truncated && $errno === CURLE_WRITE_ERROR) {
                $errno = 0; // we stopped on purpose at $maxBytes
            }
        }

        // Second guard: the address actually connected to
        if ($guard !== null && ($refused || ($primary !== '' && !$guard($primary)) || ($primary === '' && !$errno))) {
            return ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'address not allowed', 'timed_out' => false];
        }

        return [
            'status' => $errno ? 0 : $status,
            'headers' => $received,
            'body' => is_string($raw) ? $raw : '',
            'error' => $errno ? 'cURL error ' . $errno : null,
            'timed_out' => $errno === CURLE_OPERATION_TIMEDOUT,
        ];
    }

    /**
     * The check for the connected address, from the "pin" and "check_ip" options; null when
     * neither is given.
     *
     * @param array<string, mixed> $options
     * @return (callable(string): bool)|null
     */
    private static function addressGuard(array $options): ?callable
    {
        $pinned = [];
        foreach ((array) ($options['pin'] ?? []) as $entry) {
            // host:port:address[,address…]; IPv6 addresses in brackets
            $parts = explode(':', (string) $entry, 3);
            foreach (explode(',', $parts[2] ?? '') as $address) {
                $packed = @inet_pton(trim($address, " []"));
                if ($packed !== false) {
                    $pinned[] = $packed;
                }
            }
        }
        $check = $options['check_ip'] ?? null;
        if ($pinned === [] && !is_callable($check)) {
            return empty($options['pin']) ? null : static fn (): bool => false; // a pin we can't read allows nothing
        }
        return static function (string $ip) use ($pinned, $check): bool {
            $packed = @inet_pton(trim($ip, " []"));
            if ($packed === false) {
                return false;
            }
            if ($pinned !== [] && !in_array($packed, $pinned, true)) {
                return false;
            }
            return !is_callable($check) || (bool) $check(inet_ntop($packed));
        };
    }
}

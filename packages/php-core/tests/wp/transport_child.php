<?php

declare(strict_types=1);

/*
 * Yuzu_AI_Transport (the WordPress plugin's HTTP transport) against a stubbed WordPress HTTP
 * layer: wp_remote_request, wp_safe_remote_request and the http_api_curl action. Run in its own
 * process by WordPressTransportTest.php, so the stubs never meet the core tests:
 *   php tests/wp/transport_child.php
 */

error_reporting(E_ALL);
ini_set('display_errors', '1');
set_error_handler(static function (int $no, string $msg, string $file, int $line): bool {
    throw new ErrorException($msg, 0, $no, $file, $line);
});

$core = dirname(__DIR__, 2);
require $core . '/autoload.php';
require $core . '/tests/support.php';

define('ABSPATH', __DIR__ . '/');

// ------------------------------------------------------------------ WordPress stubs

final class WpHttp
{
    /** @var list<array{fn: string, url: string, args: array}> */
    public static array $calls = [];
    /** @var array<string, list<callable>> */
    public static array $actions = [];
    public static array $filters = [];
    /** What the next request returns (a response array or WP_Error), or a callable(url, args). */
    public static $reply = null;
    /** Whether WordPress "uses cURL": fires http_api_curl with a handle. */
    public static bool $curl = true;
    public static bool $dev = false;
    public static array $handleOptions = [];

    public static function reset(): void
    {
        self::$calls = [];
        self::$actions = [];
        self::$filters = [];
        self::$reply = null;
        self::$curl = true;
        self::$dev = false;
        self::$handleOptions = [];
    }
}

final class WP_Error
{
    public function __construct(private string $code = '', private string $message = '')
    {
    }

    public function get_error_message(): string
    {
        return $this->message;
    }
}

function is_wp_error($thing): bool
{
    return $thing instanceof WP_Error;
}

function wp_parse_url(string $url, int $component = -1)
{
    return parse_url($url, $component);
}

function add_action(string $hook, callable $cb, int $prio = 10, int $args = 1): void
{
    WpHttp::$actions[$hook][] = $cb;
}

function remove_action(string $hook, callable $cb, int $prio = 10): void
{
    WpHttp::$actions[$hook] = array_values(array_filter(WpHttp::$actions[$hook] ?? [], static fn ($c) => $c !== $cb));
}

function apply_filters(string $hook, $value, ...$args)
{
    WpHttp::$filters[$hook][] = [$value, $args];
    return $value;
}

function wp_remote_request(string $url, array $args = [])
{
    return wp_stub_request('wp_remote_request', $url, $args);
}

function wp_safe_remote_request(string $url, array $args = [])
{
    return wp_stub_request('wp_safe_remote_request', $url, $args);
}

function wp_stub_request(string $fn, string $url, array $args)
{
    WpHttp::$calls[] = ['fn' => $fn, 'url' => $url, 'args' => $args];
    if (WpHttp::$curl) {
        $handle = new stdClass();
        foreach (WpHttp::$actions['http_api_curl'] ?? [] as $cb) {
            $cb($handle, $args, $url);
        }
    }
    $reply = WpHttp::$reply;
    if (is_callable($reply)) {
        $reply = $reply($url, $args);
    }
    return $reply ?? wp_stub_response();
}

function wp_stub_response(int $status = 200, string $body = 'ok', array $headers = [], ?array $robots = null): array
{
    $response = ['response' => ['code' => $status], 'headers' => $headers, 'body' => $body];
    if ($robots !== null) {
        $response['http_response'] = new class($robots) {
            public function __construct(private array $robots)
            {
            }

            public function get_response_object(): object
            {
                $robots = $this->robots;
                return (object) ['headers' => new class($robots) {
                    public function __construct(private array $robots)
                    {
                    }

                    public function getValues(string $name): ?array
                    {
                        return $name === 'x-robots-tag' ? $this->robots : null;
                    }
                }];
            }
        };
    }
    return $response;
}

function wp_remote_retrieve_body($response): string
{
    return (string) ($response['body'] ?? '');
}

function wp_remote_retrieve_response_code($response)
{
    return $response['response']['code'] ?? '';
}

function wp_remote_retrieve_headers($response)
{
    return $response['headers'] ?? [];
}

final class Yuzu_AI_Plugin
{
    public static function dev(): bool
    {
        return WpHttp::$dev;
    }
}

require dirname(__DIR__, 3) . '/wordpress/includes/class-yuzu-ai-transport.php';

/** The real class with the cURL handle seams replaced. */
final class TestTransport extends Yuzu_AI_Transport
{
    public bool $curlAvailable = true;
    public string $primary = '';

    protected function curl_available(): bool
    {
        return $this->curlAvailable;
    }

    protected function set_curl_options($handle, array $options): void
    {
        WpHttp::$handleOptions = $options;
    }

    protected function primary_ip($handle): string
    {
        return $this->primary;
    }
}

function transport(): TestTransport
{
    WpHttp::reset();
    return new TestTransport();
}

function pinOptions(string $ip = '93.184.216.34', ?callable $check = null): array
{
    return ['pin' => ['example.com:443:' . $ip], 'check_ip' => $check ?? static fn (string $a): bool => $a === '93.184.216.34', 'max_bytes' => 1000];
}

const REFUSED = 'address not allowed';

// ------------------------------------------------------------------ tests

T::test('transport: implements the core interfaces', function () {
    $t = transport();
    T::true($t instanceof \Yuzu\Http\PinnableTransport);
    T::true($t instanceof \Yuzu\Http\Transport);
});

T::test('transport: a plain GET is safe, unredirected, verified, capped and maps status, headers, body', function () {
    $t = transport();
    WpHttp::$reply = wp_stub_response(200, '<html>', ['Content-Type' => 'text/html', 'X-Foo' => ['a', 'b']]);
    $r = $t->get('https://example.com/page', ['User-Agent' => 'YuzuBot/1', 'Accept' => '*/*'], 4, 9, 5000);
    T::same(1, count(WpHttp::$calls));
    $call = WpHttp::$calls[0];
    T::same('wp_safe_remote_request', $call['fn']);
    T::same('GET', $call['args']['method']);
    T::same(0, $call['args']['redirection']);
    T::same(true, $call['args']['sslverify']);
    T::same(9, $call['args']['timeout']);
    T::same(5000, $call['args']['limit_response_size']);
    T::same('YuzuBot/1', $call['args']['user-agent']);
    T::same(['Accept' => '*/*'], $call['args']['headers']);
    T::same(200, $r['status']);
    T::same('<html>', $r['body']);
    T::same(null, $r['error']);
    T::false($r['timed_out']);
    T::same('text/html', $r['headers']['content-type']);
    T::same('b', $r['headers']['x-foo']);
    // Not pinned: no cURL option is forced beyond timeouts, redirects, protocols
    T::true(isset(WpHttp::$handleOptions[CURLOPT_CONNECTTIMEOUT]));
    T::same(4, WpHttp::$handleOptions[CURLOPT_CONNECTTIMEOUT]);
    T::same(false, WpHttp::$handleOptions[CURLOPT_FOLLOWLOCATION]);
    T::false(isset(WpHttp::$handleOptions[CURLOPT_RESOLVE]));
    T::same([], WpHttp::$actions['http_api_curl'], 'hook removed after the request');
});

T::test('transport: a redirect is returned, not followed', function () {
    $t = transport();
    WpHttp::$reply = wp_stub_response(301, '', ['Location' => 'https://example.com/other']);
    $r = $t->get('https://example.com/', [], 3, 5);
    T::same(301, $r['status']);
    T::same('https://example.com/other', $r['headers']['location']);
    T::same(0, WpHttp::$calls[0]['args']['redirection']);
});

T::test('transport: repeated X-Robots-Tag headers stay one per line', function () {
    $t = transport();
    WpHttp::$reply = wp_stub_response(200, 'x', ['x-robots-tag' => 'googlebot: noindex, nofollow'], ['googlebot: noindex', 'yuzubot: nofollow']);
    $r = $t->get('https://example.com/', [], 3, 5);
    T::same("googlebot: noindex\nyuzubot: nofollow", $r['headers']['x-robots-tag']);
    WpHttp::$reply = wp_stub_response(200, 'x', ['x-robots-tag' => ['a', 'b']]);
    T::same("a\nb", $t->get('https://example.com/', [], 3, 5)['headers']['x-robots-tag']);
});

T::test('transport: only http and https are allowed', function () {
    $t = transport();
    foreach (['ftp://example.com/', 'file:///etc/passwd', 'gopher://example.com/', '//example.com/', 'example.com'] as $url) {
        $r = $t->get($url, [], 3, 5);
        T::same(0, $r['status'], $url);
        T::same('url not allowed', $r['error'], $url);
    }
    T::same(0, count(WpHttp::$calls));
    T::same(200, $t->get('http://example.com/', [], 3, 5)['status']);
});

T::test('transport: POST sends the body and a size cap; errors and timeouts map like cURL', function () {
    $t = transport();
    WpHttp::$reply = wp_stub_response(201, '{"ok":true}');
    $r = $t->post('https://api.example.com/v1/chat', ['Content-Type' => 'application/json'], '{"a":1}', 5, 20);
    $call = WpHttp::$calls[0];
    T::same('POST', $call['args']['method']);
    T::same('{"a":1}', $call['args']['body']);
    T::same(Yuzu_AI_Transport::POST_MAX_BYTES, $call['args']['limit_response_size']);
    T::same(201, $r['status']);
    T::same('{"ok":true}', $r['body']);

    WpHttp::$reply = new WP_Error('http_request_failed', 'cURL error 28: Operation timed out after 20001 milliseconds');
    $r = $t->post('https://api.example.com/', [], '{}', 5, 20);
    T::same(0, $r['status']);
    T::true($r['timed_out']);
    T::same('cURL error 28', $r['error']);
    T::same('', $r['body']);

    WpHttp::$reply = new WP_Error('http_request_failed', 'cURL error 6: Could not resolve host: api.example.com');
    $r = $t->post('https://api.example.com/', [], '{}', 5, 20);
    T::same('cURL error 6', $r['error']);
    T::false($r['timed_out']);

    WpHttp::$reply = new WP_Error('http_request_blocked', 'User has blocked requests through HTTP.');
    $r = $t->get('https://example.com/', [], 3, 5);
    T::same(0, $r['status']);
    T::same('request failed', $r['error']);
});

T::test('transport: a pinned request uses wp_remote_request, sets CURLOPT_RESOLVE for that request only, then unhooks', function () {
    $t = transport();
    $t->primary = '93.184.216.34';
    $r = $t->send('GET', 'https://example.com/a', ['User-Agent' => 'x'], null, 4, 9, pinOptions());
    T::same(200, $r['status']);
    T::same('wp_remote_request', WpHttp::$calls[0]['fn']);
    T::same(1000, WpHttp::$calls[0]['args']['limit_response_size']);
    $o = WpHttp::$handleOptions;
    T::same(['example.com:443:93.184.216.34'], $o[CURLOPT_RESOLVE]);
    T::same(0, $o[CURLOPT_DNS_CACHE_TIMEOUT]);
    T::same('', $o[CURLOPT_PROXY]);
    T::same(true, $o[CURLOPT_FRESH_CONNECT]);
    T::same(4, $o[CURLOPT_CONNECTTIMEOUT]);
    T::same([], WpHttp::$actions['http_api_curl']);
    // The next, unpinned request gets no pin
    WpHttp::$handleOptions = [];
    $t->get('https://example.com/b', [], 3, 5);
    T::false(isset(WpHttp::$handleOptions[CURLOPT_RESOLVE]));
    T::same('wp_safe_remote_request', WpHttp::$calls[1]['fn']);
});

T::test('transport: the hook ignores requests for other URLs', function () {
    $t = transport();
    $t->primary = '93.184.216.34';
    WpHttp::$reply = function (string $url, array $args) {
        foreach (WpHttp::$actions['http_api_curl'] ?? [] as $cb) {
            $cb(new stdClass(), $args, 'https://other.example.org/'); // some other plugin's request
        }
        return wp_stub_response();
    };
    $t->send('GET', 'https://example.com/a', [], null, 4, 9, pinOptions());
    T::same(['example.com:443:93.184.216.34'], WpHttp::$handleOptions[CURLOPT_RESOLVE]);
});

T::test('transport: a pinned request is refused when WordPress is not on cURL (before sending)', function () {
    $t = transport();
    $t->curlAvailable = false;
    $r = $t->send('GET', 'https://example.com/', [], null, 3, 5, pinOptions());
    T::same(0, $r['status']);
    T::same(REFUSED, $r['error']);
    T::same(0, count(WpHttp::$calls), 'nothing was sent');
});

T::test('transport: a pinned request whose handle hook never ran is discarded (another transport answered)', function () {
    $t = transport();
    WpHttp::$curl = false;
    $r = $t->send('GET', 'https://example.com/', [], null, 3, 5, pinOptions());
    T::same(0, $r['status']);
    T::same(REFUSED, $r['error']);
    T::same('', $r['body']);
    T::same([], WpHttp::$actions['http_api_curl']);
});

T::test('transport: the connected address is checked when cURL reports it', function () {
    $t = transport();
    $t->primary = '10.0.0.5';
    $r = $t->send('GET', 'https://example.com/', [], null, 3, 5, pinOptions());
    T::same(REFUSED, $r['error']);
    T::same(0, $r['status']);

    $t->primary = '93.184.216.34';
    T::same(200, $t->send('GET', 'https://example.com/', [], null, 3, 5, pinOptions())['status']);
    $t->primary = '[93.184.216.34]';
    T::same(200, $t->send('GET', 'https://example.com/', [], null, 3, 5, pinOptions())['status']);

    // Unknown connected address: the pin (checked before sending) covers it
    $t->primary = '';
    T::same(200, $t->send('GET', 'https://example.com/', [], null, 3, 5, pinOptions())['status']);
});

T::test('transport: a pinned address that fails check_ip is refused before sending', function () {
    $t = transport();
    $r = $t->send('POST', 'https://example.com/', [], '{}', 3, 5, pinOptions('10.0.0.5'));
    T::same(REFUSED, $r['error']);
    T::same(0, count(WpHttp::$calls));
    // IPv6 pin in brackets, and several addresses where one is bad
    $r = $t->send('GET', 'https://example.com/', [], null, 3, 5, ['pin' => ['example.com:443:93.184.216.34,[::1]'], 'check_ip' => static fn (string $a): bool => $a === '93.184.216.34']);
    T::same(REFUSED, $r['error']);
    T::same(0, count(WpHttp::$calls));
    // A pin that can't be read allows nothing
    $r = $t->send('GET', 'https://example.com/', [], null, 3, 5, ['pin' => ['garbage']]);
    T::same(REFUSED, $r['error']);
    T::same(0, count(WpHttp::$calls));
});

T::test('transport: check_ip without a pin: a literal address is checked, a host name is refused', function () {
    $t = transport();
    $public = static fn (string $a): bool => $a === '93.184.216.34';
    $t->primary = '93.184.216.34';
    T::same(200, $t->send('POST', 'https://93.184.216.34/hook', [], '{}', 3, 5, ['check_ip' => $public])['status']);
    T::same('wp_remote_request', WpHttp::$calls[0]['fn']);
    T::same(REFUSED, $t->send('POST', 'https://10.0.0.5/hook', [], '{}', 3, 5, ['check_ip' => $public])['error']);
    T::same(REFUSED, $t->send('POST', 'https://[::1]/hook', [], '{}', 3, 5, ['check_ip' => $public])['error']);
    $before = count(WpHttp::$calls);
    T::same(REFUSED, $t->send('POST', 'https://hooks.example.com/x', [], '{}', 3, 5, ['check_ip' => $public])['error']);
    T::same($before, count(WpHttp::$calls));
});

T::test('transport: the hook is removed even when the request throws', function () {
    $t = transport();
    WpHttp::$reply = static function (): never {
        throw new RuntimeException('boom');
    };
    T::throws(fn () => $t->get('https://example.com/', [], 3, 5), RuntimeException::class);
    T::same([], WpHttp::$actions['http_api_curl']);
});

T::test('transport: the reject-unsafe filter and development mode switch wp_safe_remote_request off', function () {
    $t = transport();
    WpHttp::$dev = true;
    $t->get('http://localhost:8090/', [], 3, 5);
    T::same('wp_remote_request', WpHttp::$calls[0]['fn']);
    T::same('yuzu_ai_http_reject_unsafe_urls', array_key_first(WpHttp::$filters));
    T::same(false, WpHttp::$filters['yuzu_ai_http_reject_unsafe_urls'][0][0]);
});

exit(T::report());

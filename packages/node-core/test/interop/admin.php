<?php

declare(strict_types=1);

/*
 * The PHP side of the admin API interop tests (package N6). Reads one JSON command from stdin and
 * prints a JSON list of responses, one per request, through Yuzu::admin()->handle():
 *
 *   { "secret": "…", "db": { "sqlite": "/path/file.sqlite" } | { "mysql": { host, port, database, username, password } },
 *     "prefix": "yuzu_", "config": {…}, "requests": [ { "method", "path", "headers", "body", "ip", "https" }, … ] }
 *
 * Answers [ { "status", "headers": [[name, value], …], "body_b64" }, … ]. The transport refuses
 * every outgoing request (no network). "op": "setup_code" instead of a request answers the code.
 */

require dirname(__DIR__, 4) . '/packages/php-core/autoload.php';

use Yuzu\Http\Request;
use Yuzu\Http\Transport;
use Yuzu\Store\Database;
use Yuzu\Yuzu;

$in = json_decode((string) stream_get_contents(STDIN), true, 512, JSON_THROW_ON_ERROR);
$prefix = $in['prefix'] ?? 'yuzu_';

$offline = new class () implements Transport {
    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        return ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'offline', 'timed_out' => false];
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        return ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'offline', 'timed_out' => false];
    }
};

$out = [];
foreach ($in['requests'] as $r) {
    // One Yuzu per request, as a PHP host builds it per page load
    $db = isset($in['db']['mysql']) ? Database::mysql($in['db']['mysql'], $prefix) : Database::sqlite($in['db']['sqlite'], $prefix);
    $yuzu = new Yuzu([
        'secret' => $in['secret'],
        'database' => $db,
        'config' => $in['config'] ?? [],
        'transport' => $offline,
        'crawl_resolver' => static fn (string $host): array => ['93.184.215.14'],
    ]);
    if (($r['op'] ?? null) === 'install') {
        $out[] = ['version' => $yuzu->install()];
        continue;
    }
    if (($r['op'] ?? null) === 'setup_code') {
        $out[] = ['code' => $yuzu->crypto()->setupCode()];
        continue;
    }
    $request = new Request(
        $r['method'],
        $r['path'],
        $r['headers'] ?? [],
        $r['body'] ?? '',
        $r['ip'] ?? '203.0.113.9',
        $r['query'] ?? [],
        (bool) ($r['https'] ?? false),
    );
    $res = $yuzu->admin()->handle($request);
    $headers = [];
    foreach ($res->headers as $name => $value) {
        $headers[] = [(string) $name, (string) $value];
    }
    $out[] = ['status' => $res->status, 'headers' => $headers, 'body_b64' => base64_encode($res->body)];
}
echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);

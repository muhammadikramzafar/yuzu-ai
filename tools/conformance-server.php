<?php

declare(strict_types=1);

/*
 * Test server for the HTTP conformance suite (spec/conformance/). Not for production.
 *
 *   php -S 127.0.0.1:8799 tools/conformance-server.php
 *   YUZU_CONFORMANCE_URL=http://127.0.0.1:8799/yuzu/ node --test spec/conformance/
 *
 * It boots the PHP core with:
 *   - a fresh SQLite file per test instance (in the system temp folder, or YUZU_CONFORMANCE_STATE);
 *   - a fixed secret, no dev mode (so the real origin rules apply);
 *   - a fake transport: AI providers answer with deterministic mock replies, model lists are
 *     canned, the crawler sees a small fixture website at https://example.ae, and every outgoing
 *     request is logged so tests can check what was (not) called. Nothing reaches the network.
 *
 * Routes:
 *   /yuzu/...          the public API (spec/api.md, spec/week4.md)
 *   /yuzu-admin/...    the admin panel and API (spec/admin-api.md), password login
 *   /__yuzu_test/...   test-only control endpoints (reset, outbound log). They exist only in this
 *                      tool, never in packages/. See spec/conformance/README.md for the contract.
 *
 * Instances: every request may carry "X-Yuzu-Test-Instance: <id>" ([a-z0-9-], 1-40 chars) and then
 * runs against that instance's own database and settings ("default" without the header), so test
 * files can run in parallel against one server.
 *
 * Mock AI replies (the last user message decides, so tests stay deterministic):
 *   "#lead"    the reply ends with the [[lead]] marker
 *   "#noinfo"  the reply ends with the [[no-info]] marker
 *   "#fail"    the provider answers HTTP 500 (so the chat is unavailable)
 * A key containing "invalid" is refused with HTTP 401 (completions and model lists).
 */

use Yuzu\Http\Request;
use Yuzu\Http\Transport;
use Yuzu\Yuzu;

require dirname(__DIR__) . '/packages/php-core/autoload.php';

const CONFORMANCE_SECRET = 'c0f0e2a1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e';
const CONFORMANCE_PUBLIC_IP = '93.184.215.14';
const CONFORMANCE_DEFAULT_KEYS = ['groq' => ['key' => 'gsk_conformance0000000000000000key1']];

/** Host config every instance starts from; a reset's "config" is merged over it. */
function conformance_default_config(): array
{
    return [
        'site' => ['name' => 'Conformance Site', 'url' => 'https://example.ae', 'description' => 'A fixture site for the Yuzu conformance suite.'],
    ];
}

/** Fixture website served to the crawler. @return array<string, array{status: int, type: string, body: string}> */
function conformance_site(): array
{
    $page = static fn (string $title, string $body): string => '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' . $title
        . '</title><meta name="description" content="' . $title . ' at Conformance Site"></head><body><header><nav><a href="/">Home</a> <a href="/villas">Villas</a> <a href="/contact">Contact</a></nav></header><main><h1>'
        . $title . '</h1>' . $body . '</main><footer>Conformance Site, Dubai</footer></body></html>';
    $html = 'text/html; charset=utf-8';
    return [
        'https://example.ae/robots.txt' => ['status' => 200, 'type' => 'text/plain', 'body' => "User-agent: *\nDisallow: /private\nSitemap: https://example.ae/sitemap.xml\n"],
        'https://example.ae/sitemap.xml' => ['status' => 200, 'type' => 'application/xml', 'body' => '<?xml version="1.0" encoding="UTF-8"?>'
            . '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            . '<url><loc>https://example.ae/</loc></url><url><loc>https://example.ae/villas</loc></url>'
            . '<url><loc>https://example.ae/contact</loc></url><url><loc>https://example.ae/private/secret</loc></url></urlset>'],
        'https://example.ae/' => ['status' => 200, 'type' => $html, 'body' => $page('Conformance Site real estate', '<p>Conformance Site helps families find villas and apartments in Dubai. We list homes for sale and rent across Dubai Hills, Dubai Marina and Jumeirah Village Circle.</p><p>Our team arranges viewings seven days a week and explains every step of the buying process.</p>')],
        'https://example.ae/villas' => ['status' => 200, 'type' => $html, 'body' => $page('Dubai Hills villas', '<p>We have four bedroom villas in Dubai Hills Estate with private gardens and pools. Prices for Dubai Hills villas start from 4.2 million dirhams.</p><p>Each Dubai Hills villa comes with two covered parking spaces and access to the community park and golf course.</p>')],
        'https://example.ae/contact' => ['status' => 200, 'type' => $html, 'body' => $page('Contact the Conformance Site team', '<p>Call or message the Conformance Site sales team on WhatsApp. Our office in Business Bay is open Monday to Friday from nine to six.</p><p>Email sales at example.ae for brochures and floor plans.</p>')],
        'https://example.ae/private/secret' => ['status' => 200, 'type' => $html, 'body' => $page('Private page', '<p>This page is disallowed by robots.txt and must never be indexed by the crawler.</p>')],
    ];
}

/** Deterministic AI providers, canned model lists and the fixture site; logs every request. */
final class ConformanceTransport implements Transport
{
    public function __construct(private readonly string $dir)
    {
    }

    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        $json = json_decode($body, true);
        $json = is_array($json) ? $json : [];
        $this->log('POST', $url, isset($json['model']) ? (string) $json['model'] : null);

        if ($this->badKey($headers)) {
            return self::json(401, ['error' => ['message' => 'Invalid API key', 'type' => 'invalid_request_error']]);
        }
        $last = '';
        foreach ((array) ($json['messages'] ?? []) as $m) {
            if (is_array($m) && ($m['role'] ?? '') === 'user') {
                $content = $m['content'] ?? '';
                $last = is_string($content) ? $content : (string) json_encode($content);
            }
        }
        if (str_contains($last, '#fail')) {
            return self::json(500, ['error' => ['message' => 'Simulated server error']]);
        }
        $text = 'This is a mock answer from the conformance server.';
        if (str_contains($last, '#noinfo')) {
            $text = "I don't have that information.\n[[no-info]]";
        }
        if (str_contains($last, '#lead')) {
            $text .= "\n\nI can pass your details to the team.\n[[lead]]";
        }

        if (str_contains($url, 'api.anthropic.com')) {
            return self::json(200, [
                'id' => 'msg_conformance', 'type' => 'message', 'role' => 'assistant', 'model' => (string) ($json['model'] ?? ''),
                'content' => [['type' => 'text', 'text' => $text]],
                'stop_reason' => 'end_turn',
                'usage' => ['input_tokens' => 1200, 'output_tokens' => 80],
            ]);
        }
        return self::json(200, [
            'id' => 'chatcmpl-conformance', 'object' => 'chat.completion', 'model' => (string) ($json['model'] ?? ''),
            'choices' => [['index' => 0, 'message' => ['role' => 'assistant', 'content' => $text], 'finish_reason' => 'stop']],
            'usage' => ['prompt_tokens' => 1200, 'completion_tokens' => 80, 'total_tokens' => 1280],
        ]);
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        $this->log('GET', $url, null);
        $site = conformance_site();
        if (isset($site[$url])) {
            $p = $site[$url];
            return ['status' => $p['status'], 'headers' => ['content-type' => $p['type']], 'body' => substr($p['body'], 0, $maxBytes), 'error' => null, 'timed_out' => false];
        }
        $host = (string) parse_url($url, PHP_URL_HOST);
        if ($host === 'example.ae' || $host === 'www.example.ae') {
            return ['status' => 404, 'headers' => ['content-type' => 'text/html'], 'body' => 'Not found', 'error' => null, 'timed_out' => false];
        }
        // Any other host is an AI provider's model list
        if ($this->badKey($headers)) {
            return self::json(401, ['error' => ['message' => 'Invalid API key']]);
        }
        $ids = ['conformance-model-a', 'conformance-model-b'];
        return self::json(200, [
            'object' => 'list',
            'data' => array_map(static fn (string $id) => ['id' => $id, 'object' => 'model', 'display_name' => $id], $ids),
            'models' => array_map(static fn (string $id) => ['name' => $id], $ids),
            'result' => array_map(static fn (string $id) => ['name' => $id], $ids),
            'success' => true,
            'has_more' => false,
        ]);
    }

    /** @param array<string, string> $headers */
    private function badKey(array $headers): bool
    {
        foreach ($headers as $name => $value) {
            $n = strtolower((string) $name);
            if (($n === 'authorization' || $n === 'x-api-key' || $n === 'api-key') && str_contains((string) $value, 'invalid')) {
                return true;
            }
        }
        return false;
    }

    private function log(string $method, string $url, ?string $model): void
    {
        $line = json_encode(['method' => $method, 'url' => $url, 'host' => (string) parse_url($url, PHP_URL_HOST), 'model' => $model], JSON_UNESCAPED_SLASHES);
        file_put_contents($this->dir . '/outbound.jsonl', $line . "\n", FILE_APPEND | LOCK_EX);
    }

    /** @param array<string, mixed> $body */
    private static function json(int $status, array $body): array
    {
        return ['status' => $status, 'headers' => ['content-type' => 'application/json'], 'body' => (string) json_encode($body), 'error' => null, 'timed_out' => false];
    }
}

function conformance_root(): string
{
    $root = getenv('YUZU_CONFORMANCE_STATE');
    if (!is_string($root) || $root === '') {
        $root = rtrim(sys_get_temp_dir(), '/\\') . '/yuzu-conformance-' . (int) ($_SERVER['SERVER_PORT'] ?? 0);
    }
    if (!is_dir($root) && !@mkdir($root, 0700, true) && !is_dir($root)) {
        throw new RuntimeException('Cannot create the conformance state folder');
    }
    return $root;
}

function conformance_instance(): ?string
{
    $id = (string) ($_SERVER['HTTP_X_YUZU_TEST_INSTANCE'] ?? 'default');
    return preg_match('/^[a-z0-9][a-z0-9-]{0,39}$/', $id) ? $id : null;
}

/** @return array{config: array<string, mixed>, keys: array<string, array<string, string>>} */
function conformance_state(string $dir): array
{
    $raw = is_file($dir . '/state.json') ? json_decode((string) file_get_contents($dir . '/state.json'), true) : null;
    return is_array($raw) ? $raw + ['config' => [], 'keys' => CONFORMANCE_DEFAULT_KEYS] : ['config' => [], 'keys' => CONFORMANCE_DEFAULT_KEYS];
}

function conformance_yuzu(string $dir): Yuzu
{
    $state = conformance_state($dir);
    return new Yuzu([
        'secret' => CONFORMANCE_SECRET,
        'database' => ['sqlite' => $dir . '/yuzu.sqlite'],
        'dev' => false,
        'transport' => new ConformanceTransport($dir),
        'config' => array_replace_recursive(conformance_default_config(), (array) $state['config']),
        'mailer' => static function (string $to, string $subject, string $body, array $headers) use ($dir): bool {
            file_put_contents($dir . '/mail.jsonl', json_encode(['to' => $to, 'subject' => $subject]) . "\n", FILE_APPEND | LOCK_EX);
            return true;
        },
        'webhook_resolver' => static fn (string $host): array => [CONFORMANCE_PUBLIC_IP],
        'crawl_resolver' => static fn (string $host): array => [CONFORMANCE_PUBLIC_IP],
    ]);
}

function conformance_json(int $status, array $body): bool
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    return true;
}

function conformance_rmdir(string $dir): void
{
    foreach (glob($dir . '/*') ?: [] as $f) {
        is_dir($f) ? conformance_rmdir($f) : @unlink($f);
    }
    @rmdir($dir);
}

/** The test-only control endpoints. */
function conformance_control(string $path, string $dir, string $instance): bool
{
    $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
    if ($path === '/__yuzu_test/reset' && $method === 'POST') {
        $body = json_decode((string) file_get_contents('php://input'), true);
        $body = is_array($body) ? $body : [];
        // Instances not used for an hour are removed, so the temp folder doesn't grow
        foreach (glob(dirname($dir) . '/*', GLOB_ONLYDIR) ?: [] as $old) {
            if ($old !== $dir && @filemtime($old . '/state.json') < time() - 3600) {
                conformance_rmdir($old);
            }
        }
        conformance_rmdir($dir);
        mkdir($dir, 0700, true);
        $state = [
            'config' => is_array($body['config'] ?? null) ? $body['config'] : [],
            'keys' => is_array($body['keys'] ?? null) ? $body['keys'] : CONFORMANCE_DEFAULT_KEYS,
        ];
        file_put_contents($dir . '/state.json', json_encode($state, JSON_UNESCAPED_SLASHES));
        $yuzu = conformance_yuzu($dir);
        $yuzu->install();
        // Keys are saved as the owner would in the panel (source "panel")
        foreach ($state['keys'] as $provider => $fields) {
            foreach ((array) $fields as $field => $value) {
                $yuzu->settings()->saveKey((string) $provider, (string) $field, (string) $value);
            }
        }
        file_put_contents($dir . '/outbound.jsonl', '');
        return conformance_json(200, [
            'ok' => true,
            'instance' => $instance,
            'setup_code' => $yuzu->crypto()->setupCode(),
            'public_api' => '/yuzu/',
            'admin' => '/yuzu-admin/',
        ]);
    }
    if ($path === '/__yuzu_test/outbound' && $method === 'GET') {
        $requests = [];
        foreach (is_file($dir . '/outbound.jsonl') ? file($dir . '/outbound.jsonl', FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) : [] as $line) {
            $requests[] = json_decode($line, true);
        }
        return conformance_json(200, ['ok' => true, 'requests' => $requests]);
    }
    if ($path === '/__yuzu_test/outbound' && $method === 'DELETE') {
        file_put_contents($dir . '/outbound.jsonl', '');
        return conformance_json(200, ['ok' => true]);
    }
    return conformance_json(404, ['ok' => false, 'error' => 'not_found']);
}

$path = (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
$instance = conformance_instance();
if ($instance === null) {
    return conformance_json(400, ['ok' => false, 'error' => 'bad_instance']);
}
$dir = conformance_root() . '/' . $instance;

if (str_starts_with($path, '/__yuzu_test/')) {
    return conformance_control($path, $dir, $instance);
}
if (!is_file($dir . '/state.json')) {
    return conformance_json(409, ['ok' => false, 'error' => 'not_reset', 'message' => 'POST /__yuzu_test/reset first']);
}

$yuzu = conformance_yuzu($dir);

if ($path === '/yuzu' || str_starts_with($path, '/yuzu/')) {
    $yuzu->api()->handle(Request::fromGlobals('/yuzu'))->send();
    return true;
}
if ($path === '/yuzu-admin' || str_starts_with($path, '/yuzu-admin/')) {
    if ($path === '/yuzu-admin') {
        header('Location: /yuzu-admin/', true, 301);
        return true;
    }
    $yuzu->admin(['public_api' => '/yuzu/', 'path' => '/yuzu-admin/'])->handle(Request::fromGlobals('/yuzu-admin'))->send();
    return true;
}

return conformance_json(404, ['ok' => false, 'error' => 'not_found']);

<?php

declare(strict_types=1);

use Yuzu\Support\Crypto;
use Yuzu\Yuzu;

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

/** The dev Yuzu instance: SQLite in ./data, keys from config.local.php or YUZU_* env vars. */
function dev_yuzu(array $configOverride = []): Yuzu
{
    $local = __DIR__ . '/config.local.php';
    $cfg = is_file($local) ? (array) require $local : [];

    $dataDir = __DIR__ . '/data';
    if (!is_dir($dataDir)) {
        mkdir($dataDir, 0750, true);
    }
    $secretFile = $dataDir . '/secret.txt';
    if (!is_file($secretFile)) {
        file_put_contents($secretFile, Crypto::generateSecret());
    }

    // Follow the port the dev server really runs on (php -S localhost:8788 ...)
    $host = isset($_SERVER['HTTP_HOST']) && preg_match('/^(localhost|127\.0\.0\.1)(:\d+)?$/', (string) $_SERVER['HTTP_HOST'])
        ? (string) $_SERVER['HTTP_HOST'] : 'localhost:8787';

    $yuzu = new Yuzu([
        'secret' => trim((string) file_get_contents($secretFile)),
        'database' => ['sqlite' => $dataDir . '/yuzu.sqlite'],
        'dev' => true,
        // Lead emails are written to data/mail.log instead of being sent
        'mailer' => static function (string $to, string $subject, string $body, array $headers) use ($dataDir): bool {
            $entry = '=== ' . gmdate('Y-m-d H:i:s') . " UTC
To: $to
Subject: $subject

$body
";
            return file_put_contents($dataDir . '/mail.log', $entry, FILE_APPEND | LOCK_EX) !== false;
        },
        'keys' => $cfg['keys'] ?? [],
        'config' => array_replace_recursive([
            'site' => ['name' => 'Yuzu dev site', 'url' => 'http://' . $host, 'description' => 'A local test site for Yuzu AI.'],
            'assistant' => ['contact_url' => 'http://' . $host . '/contact'],
        ], $cfg['config'] ?? [], $configOverride),
    ]);
    $yuzu->install();
    return $yuzu;
}

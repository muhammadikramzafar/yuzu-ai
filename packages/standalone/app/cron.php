<?php

declare(strict_types=1);

/*
 * Scheduled work behind yuzu/cron.php: deletes old chats/usage/leads (retention settings) and
 * keeps the site pages fresh (continues a running crawl, or starts a refresh every few days once
 * the owner has crawled the site from the admin panel).
 *
 *   CLI (cPanel "Cron Jobs"):  php -q /home/account/public_html/yuzu/cron.php
 *   Web (wget/curl):           https://your-site.com/yuzu/cron.php?token=<cron_token from config.php>
 *
 * CLI options: --no-crawl, --budget=SECONDS (crawl time, default 50 on the CLI, 20 on the web),
 *              --setup-code (prints the admin setup code while the panel is not claimed yet).
 */

namespace YuzuStandalone;

use Yuzu\Admin\PasswordAuth;
use Yuzu\Yuzu;

if (!defined('YUZU_STANDALONE')) {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/App.php';

ini_set('display_errors', '0'); // errors go to the log, never into a web reply

final class Cron
{
    private const LOCK = 'standalone_cron_lock';
    private const LOCK_SECONDS = 300;

    /** @param list<string> $argv */
    public static function main(bool $cli, array $argv): int
    {
        $out = static function (int $status, array $data) use ($cli): int {
            if ($cli) {
                foreach ($data as $k => $v) {
                    echo $k . ': ' . (is_scalar($v) || $v === null ? var_export($v, true) : json_encode($v, JSON_UNESCAPED_SLASHES)) . "\n";
                }
                return $status === 200 ? 0 : 1;
            }
            http_response_code($status);
            header('Content-Type: application/json; charset=utf-8');
            header('Cache-Control: no-store');
            header('X-Robots-Tag: noindex');
            echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), "\n";
            return 0;
        };

        if (!App::installed()) {
            return $out(503, ['ok' => false, 'error' => 'Yuzu is not installed yet: open /yuzu/install.php first.']);
        }
        if (!App::loadCore()) {
            return $out(500, ['ok' => false, 'error' => 'The core/ folder is missing.']);
        }
        try {
            $config = App::config();
        } catch (\Throwable $e) {
            return $out(500, ['ok' => false, 'error' => 'config.php could not be read.']);
        }

        if (!$cli) {
            // Web: only with the token from config.php, compared in constant time
            $token = (string) ($config['cron_token'] ?? '');
            $sent = isset($_GET['token']) && is_string($_GET['token']) ? $_GET['token'] : '';
            if (strlen($token) < 32 || $sent === '' || !hash_equals($token, $sent)) {
                return $out(403, ['ok' => false, 'error' => 'forbidden']);
            }
        }

        try {
            $yuzu = App::yuzu($config);
        } catch (\Throwable $e) {
            error_log('Yuzu cron: ' . get_class($e) . ': ' . $e->getMessage());
            return $out(500, ['ok' => false, 'error' => 'Yuzu could not start (database?). See the PHP error log.']);
        }

        if ($cli && in_array('--setup-code', $argv, true)) {
            $auth = new PasswordAuth($yuzu->store(), $yuzu->crypto());
            if (!$auth->setupNeeded()) {
                return $out(409, ['ok' => false, 'error' => 'The admin panel is already set up: log in with your password.']);
            }
            return $out(200, ['ok' => true, 'setup_code' => $yuzu->crypto()->setupCode()]);
        }

        $store = $yuzu->store();
        if ($store->state(self::LOCK) !== null) {
            return $out(200, ['ok' => true, 'skipped' => 'another cron run is still working']);
        }
        $store->setState(self::LOCK, '1', self::LOCK_SECONDS);

        try {
            App::migrate($yuzu, $config, true);
            $report = ['ok' => true, 'version' => Yuzu::VERSION, 'cleanup' => $yuzu->cleanup()];
            $budget = $cli ? 50.0 : 20.0;
            foreach ($argv as $arg) {
                if (preg_match('/^--budget=(\d{1,4})$/', $arg, $m)) {
                    $budget = max(1.0, (float) $m[1]);
                }
            }
            if (!$cli) {
                $limit = (int) ini_get('max_execution_time');
                if ($limit > 0) {
                    $budget = min($budget, max(5.0, $limit - 10.0));
                }
            }
            $report['crawl'] = in_array('--no-crawl', $argv, true) ? 'off' : self::crawl($yuzu, $config, $budget);
            return $out(200, $report);
        } catch (\Throwable $e) {
            error_log('Yuzu cron: ' . get_class($e) . ': ' . $e->getMessage());
            return $out(500, ['ok' => false, 'error' => 'The cron run failed. See the PHP error log.']);
        } finally {
            $store->clearState(self::LOCK);
        }
    }

    /**
     * Continues a crawl in progress, or starts a refresh when the last finished crawl is older than
     * cron.recrawl_days (default 7). Never starts the first crawl: the owner does that in the panel.
     *
     * @param array<string, mixed> $config
     * @return array<string, mixed>|string
     */
    private static function crawl(Yuzu $yuzu, array $config, float $budget): array|string
    {
        if (trim((string) $yuzu->settings()->get('site.url', '')) === '') {
            return 'no site address set';
        }
        $store = $yuzu->store();
        $max = (int) ($store->meta('admin_crawl_max_pages') ?? 200);
        $crawler = $yuzu->crawler(['max_pages' => $max > 0 ? $max : 200]);
        $state = $store->meta('crawl_state') ?? 'idle';
        $started = false;

        if ($state !== 'running') {
            $days = (int) (((array) ($config['cron'] ?? []))['recrawl_days'] ?? 7);
            $finished = (string) ($store->meta('crawl_finished_at') ?? '');
            if ($days <= 0 || $finished === '') {
                return $finished === '' ? 'waiting for the first crawl from the admin panel' : 'refresh turned off';
            }
            $age = time() - (int) strtotime($finished . ' UTC');
            if ($age < $days * 86400) {
                return 'pages are fresh (last crawl ' . $finished . ' UTC)';
            }
            $crawler->start();
            $started = true;
        }

        $began = microtime(true);
        $totals = ['processed' => 0, 'indexed' => 0, 'errors' => 0, 'skipped' => 0];
        do {
            $left = $budget - (microtime(true) - $began);
            $step = $crawler->step(max(1.0, min(15.0, $left)));
            foreach ($totals as $k => $v) {
                $totals[$k] = $v + (int) $step[$k];
            }
        } while (!$step['done'] && microtime(true) - $began < $budget);

        return ['started' => $started, 'done' => $step['done'], 'queued' => $step['queued']] + $totals;
    }
}

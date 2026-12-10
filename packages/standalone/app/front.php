<?php

declare(strict_types=1);

/*
 * The front controller behind yuzu/index.php. Routes:
 *   {yuzu}/chat, /feedback, /config, /health, /widget.js, /lead, /handoff, /forget, /consent   public API
 *   {yuzu}/admin/...                                                                           admin panel
 *   {yuzu}/                                                                                    status page + embed code
 *   {yuzu}/install                                                                             -> install.php (until installed)
 *   {yuzu}/_probe                                                                              which address style works
 */

namespace YuzuStandalone;

use Yuzu\Http\Response;

if (!defined('YUZU_STANDALONE')) {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/App.php';

ini_set('display_errors', '0'); // a PHP notice must never break a JSON reply

(static function (): void {
    $r = App::route();
    $route = $r['route'];
    $mode = $r['mode'];

    if (!App::loadCore()) {
        App::jsonError(500, 'server_error', 'Yuzu: the core/ folder is missing. Upload the whole yuzu folder again.')->send();
        return;
    }

    // Lets the installer and the status page find the address style that works here
    if ($route === '/_probe') {
        Response::json(200, ['yuzu' => 'standalone', 'mode' => $mode])
            ->withHeaders(['Cache-Control' => 'no-store', 'X-Robots-Tag' => 'noindex', 'X-Content-Type-Options' => 'nosniff'])->send();
        return;
    }

    if (!App::installed()) {
        if ($route === '/' || $route === '/install' || $route === '/admin' || str_starts_with($route, '/admin/')) {
            App::redirect(App::base() . '/install.php')->send();
            return;
        }
        App::jsonError(503, 'unavailable', 'Yuzu is not set up yet.')->send();
        return;
    }

    try {
        $config = App::config();
        $yuzu = App::yuzu($config);
    } catch (\Throwable $e) {
        error_log('Yuzu: ' . get_class($e) . ': ' . $e->getMessage());
        App::jsonError(500, 'server_error', 'Yuzu could not start. Check the database settings in config.php and the PHP error log.')->send();
        return;
    }

    if ($route === '/install' || $route === '/install.php') {
        App::redirect(App::url($mode, '/admin/'))->send();
        return;
    }

    if ($route === '/admin') {
        App::redirect(App::url($mode, '/admin/'), 301)->send();
        return;
    }

    if (str_starts_with($route, '/admin/')) {
        $adminPath = App::url($mode, '/admin/');
        $response = $yuzu->admin(['path' => $adminPath, 'public_api' => App::url($mode, '/')])
            ->handle(App::request(substr($route, 6), $r['query'], $config));
        if ($mode === 'query' && isset($response->headers['Set-Cookie'])) {
            // A cookie path cannot contain "?": scope the login cookie to index.php instead
            $cookiePath = rtrim($adminPath, '/');
            $fixed = str_replace('; Path=' . $cookiePath . ';', '; Path=' . App::base() . '/index.php;', $response->headers['Set-Cookie']);
            $response = $response->withHeader('Set-Cookie', $fixed);
        }
        $response->send();
        return;
    }

    if (in_array($route, App::PUBLIC_ROUTES, true)) {
        $yuzu->api()->handle(App::request($route, $r['query'], $config))->send();
        return;
    }

    if ($route === '/' && in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
        status_page($mode)->send();
        return;
    }

    App::jsonError(404, 'not_found', 'Not found.')->send();
})();

/** {yuzu}/: says Yuzu runs and shows the embed code and the admin address for this server. */
function status_page(string $mode): Response
{
    $nonce = base64_encode(random_bytes(12));
    $snippets = App::snippets();
    $body = '<span class="brand">Yuzu AI</span><h1>Yuzu is running</h1>'
        . '<p class="ar">يعمل Yuzu على موقعك.</p>'
        . '<div class="card"><h2>1. Admin panel</h2>';
    foreach (App::MODES as $m) {
        $admin = App::url($m, '/admin/');
        $body .= '<p data-mode="' . $m . '"' . ($m === 'pathinfo' ? '' : ' hidden') . '><a href="' . App::e($admin) . '">' . App::e(App::origin() . $admin) . '</a></p>';
    }
    $body .= '<p class="ar">لوحة التحكم: افتح الرابط أعلاه.</p></div>'
        . '<div class="card"><h2>2. Add the chat to your site</h2>'
        . '<p>Paste this line just before <code>&lt;/body&gt;</code> in your site\'s footer (theme footer, or a "footer scripts" box in your site builder):</p>';
    foreach ($snippets as $m => $s) {
        $body .= '<pre data-mode="' . $m . '"' . ($m === 'pathinfo' ? '' : ' hidden') . '>' . App::e($s) . '</pre>';
    }
    $body .= '<p class="ar">انسخ هذا السطر وألصقه قبل &lt;/body&gt; في تذييل موقعك.</p>'
        . '<p class="hint">Address style detected on this server: <code id="mode-name">checking…</code></p></div>';
    return App::page('Yuzu AI', $body . App::probeScript($nonce), $nonce);
}

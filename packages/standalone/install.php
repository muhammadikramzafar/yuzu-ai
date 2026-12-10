<?php
/*
 * Yuzu AI first-run installer: open https://your-site.com/yuzu/install.php once after uploading.
 * It switches itself off as soon as yuzu/config.php exists and never overwrites settings.
 */
if (version_compare(PHP_VERSION, '8.1.0', '<')) {
    header('HTTP/1.1 500 Internal Server Error');
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Yuzu AI needs PHP 8.1 or newer; this server runs PHP ' . PHP_VERSION . ".\n"
        . "Choose a newer PHP version in your hosting panel (cPanel: \"Select PHP Version\" or \"MultiPHP Manager\"), then reload this page.\n";
    exit;
}
define('YUZU_STANDALONE', true);
require __DIR__ . '/app/installer.php';

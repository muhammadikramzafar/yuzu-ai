<?php
/*
 * Yuzu AI scheduled work (clean-up of old chats, refresh of the site pages). Run it hourly:
 *   cPanel > Cron Jobs:  php -q /home/ACCOUNT/public_html/yuzu/cron.php
 *   or by web address:   https://your-site.com/yuzu/cron.php?token=TOKEN   (TOKEN: "cron_token" in config.php)
 */
if (version_compare(PHP_VERSION, '8.1.0', '<')) {
    echo 'Yuzu AI needs PHP 8.1 or newer; this is PHP ' . PHP_VERSION . ". On the command line, call the newer PHP, e.g. /usr/local/bin/ea-php82.\n";
    exit(1);
}
define('YUZU_STANDALONE', true);
require __DIR__ . '/app/cron.php';
$cli = PHP_SAPI === 'cli';
$code = \YuzuStandalone\Cron::main($cli, $cli ? array_slice((array) ($_SERVER['argv'] ?? array()), 1) : array());
if ($cli) {
    exit($code);
}

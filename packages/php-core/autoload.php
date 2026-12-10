<?php

declare(strict_types=1);

/*
 * Autoloader for installs without Composer (WordPress plugin, plain-PHP folder).
 * With Composer, use vendor/autoload.php instead; both load the same classes.
 */
spl_autoload_register(static function (string $class): void {
    if (strncmp($class, 'Yuzu\\', 5) !== 0) {
        return;
    }
    $file = __DIR__ . '/src/' . str_replace('\\', '/', substr($class, 5)) . '.php';
    if (is_file($file)) {
        require $file;
    }
});

<?php

declare(strict_types=1);

use Yuzu\Store\Database;
use Yuzu\Store\Schema;

// The WordPress plugin removes Yuzu's tables by name (uninstall.php, Yuzu_AI_Plugin::TABLES).
// Both lists must name every table the schema creates, or "delete all data" leaves some behind.

T::test('wordpress: uninstall and Yuzu_AI_Plugin::TABLES list every table of the schema', function () {
    $db = Database::sqlite(':memory:', 'yt_');
    (new Schema($db))->migrate();
    $schema = [];
    foreach ($db->all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'yt\\_%' ESCAPE '\\'") as $row) {
        $schema[] = substr((string) $row['name'], 3);
    }
    sort($schema);
    T::true(count($schema) >= 16, 'schema tables found');

    $wp = dirname(__DIR__, 2) . '/wordpress';
    $lists = [
        'uninstall.php' => (string) file_get_contents($wp . '/uninstall.php'),
        'Yuzu_AI_Plugin::TABLES' => (string) file_get_contents($wp . '/includes/class-yuzu-ai-plugin.php'),
    ];
    $patterns = [
        'uninstall.php' => '/\$tables\s*=\s*array\(([^)]*)\)/',
        'Yuzu_AI_Plugin::TABLES' => '/const TABLES\s*=\s*array\(([^)]*)\)/',
    ];
    foreach ($lists as $label => $source) {
        T::true(preg_match($patterns[$label], $source, $m) === 1, "$label list found");
        preg_match_all("/'([a-z_]+)'/", $m[1], $names);
        $listed = $names[1];
        sort($listed);
        T::same($schema, $listed, $label);
    }
});

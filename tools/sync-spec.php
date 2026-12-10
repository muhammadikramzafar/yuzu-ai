<?php

declare(strict_types=1);

/*
 * Copies spec/providers.json, spec/prompts/, spec/packs/, spec/timezones.json, the widget and the admin panel
 * (with its fonts) into each package that ships them: the PHP core and the Node core (spec/v0.3.md 2.1). Files are compared and copied byte for byte.
 *   php tools/sync-spec.php          copy
 *   php tools/sync-spec.php --check  exit 1 if any copy is out of date (CI)
 */

$root = dirname(__DIR__);
$check = in_array('--check', $argv, true);

// [source, copy] pairs; packages ship copies because they can't read outside their folder once published.
// Every file goes to both cores' resources/ folders (the Node core: spec/v0.3.md 2.1).
$targets = ['packages/php-core/resources', 'packages/node-core/resources'];
$files = [
    ['spec/providers.json', 'providers.json'],
    ['spec/prompts/system.txt', 'prompts/system.txt'],
    ['packages/widget/src/yuzu.js', 'widget/yuzu.js'],
    ['packages/admin/src/admin.js', 'admin/admin.js'],
    ['packages/admin/src/admin.css', 'admin/admin.css'],
];
// PHP's DateTimeZone::listIdentifiers() (tools/fixtures/timezones.php, package N5); unused by PHP, which
// keeps a copy so the generator's output is checked. Synced once the file exists.
if (is_file("$root/spec/timezones.json")) {
    $files[] = ['spec/timezones.json', 'timezones.json'];
}
// Business-type packs
foreach (glob("$root/spec/packs/*.json") ?: [] as $pack) {
    $name = basename($pack);
    $files[] = ["spec/packs/$name", "packs/$name"];
}
// The panel's self-hosted fonts and their licence
foreach (array_merge(glob("$root/packages/admin/fonts/*.woff2") ?: [], glob("$root/packages/admin/fonts/OFL.txt") ?: []) as $font) {
    $name = basename($font);
    $files[] = ["packages/admin/fonts/$name", "admin/fonts/$name"];
}
$pairs = [];
foreach ($targets as $target) {
    foreach ($files as [$from, $to]) {
        $pairs[] = [$from, "$target/$to"];
    }
}

$stale = [];
foreach ($pairs as [$fromRel, $toRel]) {
    $source = file_get_contents("$root/$fromRel");
    if ($source === false) {
        fwrite(STDERR, "Missing $root/$fromRel\n");
        exit(2);
    }
    $to = "$root/$toRel";
    if (is_file($to) && file_get_contents($to) === $source) {
        continue;
    }
    $stale[] = $toRel;
    if (!$check) {
        if (!is_dir(dirname($to))) {
            mkdir(dirname($to), 0755, true);
        }
        file_put_contents($to, $source);
    }
}

if ($check) {
    if ($stale) {
        fwrite(STDERR, "Out of date (run php tools/sync-spec.php):\n  " . implode("\n  ", $stale) . "\n");
        exit(1);
    }
    echo "Copies are up to date.\n";
    exit(0);
}
echo $stale ? "Updated:\n  " . implode("\n  ", $stale) . "\n" : "Nothing to update.\n";

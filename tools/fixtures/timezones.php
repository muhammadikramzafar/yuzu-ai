<?php

declare(strict_types=1);

/*
 * Generates spec/timezones.json: PHP's DateTimeZone::listIdentifiers(), the time zone names both cores
 * accept for working hours (spec/v0.3.md 3.5 and 12.3). tools/sync-spec.php copies it into
 * packages/node-core/resources/ and packages/php-core/resources/.
 *   php tools/fixtures/timezones.php           write spec/timezones.json
 *   php tools/fixtures/timezones.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 *
 * The list is sorted with strcmp (byte order) so it doesn't depend on the platform. It comes from the
 * time zone database PHP is built with (timezone_version_get()): a PHP release that bundles a newer
 * database (for example 2025b, which adds America/Coyhaique), or a distribution build that reads the
 * system's tzdata, can list a different set. When tools/fixtures/check.php reports a difference here,
 * regenerate with the newest PHP and commit.
 */

const JSON_FLAGS = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR;

$zones = DateTimeZone::listIdentifiers();
usort($zones, 'strcmp');

$json = json_encode(array_values($zones), JSON_FLAGS) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__, 2) . '/spec/timezones.json', $json);
    echo "Wrote spec/timezones.json\n";
}

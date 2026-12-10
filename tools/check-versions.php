<?php

declare(strict_types=1);

/*
 * Checks that every version string agrees with Yuzu::VERSION (packages/php-core/src/Yuzu.php).
 *
 *   php tools/check-versions.php                 all files agree?
 *   php tools/check-versions.php --tag=v0.1.0    ...and the git tag is that version (release workflow)
 *
 * Checked:
 *   - WordPress plugin header "Version:" and YUZU_AI_VERSION      packages/wordpress/yuzu-ai.php
 *   - readme.txt "Stable tag:" and a "= x.y.z =" changelog entry  packages/wordpress/readme.txt
 *   - "Project-Id-Version" of the translation template            packages/wordpress/languages/yuzu-ai.pot
 *   - a "## x.y.z" section in CHANGELOG.md
 *   - composer.json files: no "version" field, or the same one; the Laravel package's
 *     yuzu-ai/core constraint and path-repository version accept the core's x.y
 *   - the crawler's user agent "YuzuBot/x.y"
 *   - packages/node-core/package.json and templates/cloudflare/package.json: version, private, core dependency
 * Exits 1 with a list of problems if anything disagrees.
 */

$root = dirname(__DIR__);
$tag = null;
foreach (array_slice($argv, 1) as $arg) {
    if (preg_match('/^--tag=(.+)$/', $arg, $m)) {
        $tag = $m[1];
    } elseif ($arg === '--help' || $arg === '-h') {
        echo "Usage: php tools/check-versions.php [--tag=vX.Y.Z]\n";
        exit(0);
    } else {
        fwrite(STDERR, "check-versions: unknown argument $arg\n");
        exit(2);
    }
}

$problems = [];
$rows = [];

$read = static function (string $rel) use ($root): ?string {
    $file = "$root/$rel";
    return is_file($file) ? str_replace("\r\n", "\n", (string) file_get_contents($file)) : null;
};
$expect = static function (string $where, ?string $found, string $want) use (&$problems, &$rows): void {
    $rows[] = [$where, $found ?? '(missing)'];
    if ($found !== $want) {
        $problems[] = "$where is " . ($found === null ? 'missing' : "\"$found\"") . ", expected \"$want\"";
    }
};

// 1. The source of truth
$core = $read('packages/php-core/src/Yuzu.php');
if ($core === null || !preg_match("/const VERSION = '([^']+)'/", $core, $m)) {
    fwrite(STDERR, "check-versions: cannot read Yuzu::VERSION from packages/php-core/src/Yuzu.php\n");
    exit(1);
}
$version = $m[1];
$rows[] = ['Yuzu::VERSION (source of truth)', $version];
if (!preg_match('/^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.\-]+)?$/', $version, $parts)) {
    $problems[] = "Yuzu::VERSION \"$version\" is not like 1.2.3 or 1.2.3-beta.1";
}
$minor = ($parts[1] ?? '0') . '.' . ($parts[2] ?? '0');

// 2. Release tag
if ($tag !== null) {
    $expect('git tag', ltrim($tag, 'v'), $version);
}

// 3. WordPress plugin
$wp = $read('packages/wordpress/yuzu-ai.php');
if ($wp !== null) {
    $expect('yuzu-ai.php header Version', preg_match('/^\s*\*\s*Version:\s*(\S+)/m', $wp, $m) ? $m[1] : null, $version);
    $expect('YUZU_AI_VERSION', preg_match("/define\(\s*'YUZU_AI_VERSION',\s*'([^']+)'/", $wp, $m) ? $m[1] : null, $version);

    $readme = $read('packages/wordpress/readme.txt');
    $expect('readme.txt Stable tag', $readme !== null && preg_match('/^Stable tag:\s*(\S+)/mi', $readme, $m) ? $m[1] : null, $version);
    $hasEntry = $readme !== null && preg_match('/^= ' . preg_quote($version, '/') . ' =\s*$/m', $readme) === 1;
    $rows[] = ['readme.txt changelog entry', $hasEntry ? "= $version =" : '(missing)'];
    if (!$hasEntry) {
        $problems[] = "readme.txt has no \"= $version =\" changelog entry";
    }

    $pot = $read('packages/wordpress/languages/yuzu-ai.pot');
    $expect('yuzu-ai.pot Project-Id-Version', $pot !== null && preg_match('/^"Project-Id-Version: .* (\S+)\\\\n"$/m', $pot, $m) ? $m[1] : null, $version);
}

// 4. CHANGELOG.md
$changelog = $read('CHANGELOG.md');
$hasSection = $changelog !== null && preg_match('/^## \[?' . preg_quote($version, '/') . '\]?(?:\s|$)/m', $changelog) === 1;
$rows[] = ['CHANGELOG.md section', $hasSection ? "## $version" : '(missing)'];
if (!$hasSection) {
    $problems[] = "CHANGELOG.md has no \"## $version\" section";
} elseif ($tag !== null) {
    // Tagging a release: the section must carry its real date
    preg_match('/^## \[?' . preg_quote($version, '/') . '\]?.*?(?=^## |\z)/ms', (string) $changelog, $m);
    $section = $m[0] ?? '';
    $released = preg_match('/^Released:\s*(\d{4}-\d{2}-\d{2})\s*$/m', $section, $d) ? $d[1] : null;
    $rows[] = ['CHANGELOG.md Released date', $released ?? '(placeholder)'];
    if ($released === null || stripos(strtok($section, "\n"), 'unreleased') !== false) {
        $problems[] = "CHANGELOG.md section $version still says unreleased or has no \"Released: YYYY-MM-DD\" date: fill it in before tagging";
    }
}

// 5. Composer packages: VCS/path packages take their version from the tag, so no "version" field is needed
foreach (['packages/php-core/composer.json', 'packages/laravel/composer.json'] as $rel) {
    $json = $read($rel);
    if ($json === null) {
        continue;
    }
    $data = json_decode($json, true);
    if (!is_array($data)) {
        $problems[] = "$rel is not valid JSON";
        continue;
    }
    if (isset($data['version'])) {
        $expect("$rel version", (string) $data['version'], $version);
    } else {
        $rows[] = ["$rel version", '(none: taken from the git tag)'];
    }
    $constraint = $data['require']['yuzu-ai/core'] ?? null;
    if (is_string($constraint)) {
        $rows[] = ["$rel requires yuzu-ai/core", $constraint];
        if (!preg_match('/\^' . preg_quote($minor, '/') . '(?:\.\d+)?(?:@\w+)?(?:\s|\||$)/', $constraint)) {
            $problems[] = "$rel requires yuzu-ai/core \"$constraint\", which does not accept $version (expected ^$minor)";
        }
    }
    foreach ((array) ($data['repositories'] ?? []) as $repo) {
        $pinned = $repo['options']['versions']['yuzu-ai/core'] ?? null;
        if (is_string($pinned)) {
            $rows[] = ["$rel path repository version", $pinned];
            if ($pinned !== "$minor.x-dev") {
                $problems[] = "$rel path repository pins yuzu-ai/core to \"$pinned\", expected \"$minor.x-dev\"";
            }
        }
    }
}

// 6. Crawler user agent (major.minor)
$crawler = $read('packages/php-core/src/Crawl/Crawler.php');
if ($crawler !== null) {
    $expect('Crawler user agent YuzuBot/', preg_match('~YuzuBot/([0-9.]+)~', $crawler, $m) ? $m[1] : null, $minor);
}

// 7. npm packages (spec/v0.3.md 2, 13): the Node core's version is what GET /health reports, so it
//    equals Yuzu::VERSION; the Cloudflare template (when present) carries the same version and
//    depends on the core. Both stay private until 1.0.
foreach (['packages/node-core/package.json', 'templates/cloudflare/package.json'] as $rel) {
    $json = $read($rel);
    if ($json === null) {
        continue;
    }
    $data = json_decode($json, true);
    if (!is_array($data)) {
        $problems[] = "$rel is not valid JSON";
        continue;
    }
    $expect("$rel version", isset($data['version']) ? (string) $data['version'] : null, $version);
    if (($data['private'] ?? null) !== true) {
        $problems[] = "$rel must keep \"private\": true until 1.0 (nothing is published while the repository is private)";
    }
    $dep = $data['dependencies']['@yuzu-ai/core'] ?? null;
    if (is_string($dep)) {
        $rows[] = ["$rel depends on @yuzu-ai/core", $dep];
        if ($dep !== $version && $dep !== '*' && !str_starts_with($dep, 'workspace:')
            && !preg_match('/^[\^~]' . preg_quote($minor, '/') . '(?:\.\d+)?$/', $dep)) {
            $problems[] = "$rel depends on @yuzu-ai/core \"$dep\", which does not accept $version (expected ^$minor.0 or $version)";
        }
    }
}

foreach ($rows as [$where, $value]) {
    echo sprintf("  %-56s %s\n", $where, $value);
}
if ($problems !== []) {
    fwrite(STDERR, "\nVersion check FAILED:\n - " . implode("\n - ", $problems) . "\n");
    exit(1);
}
echo "\nAll versions agree: $version\n";
exit(0);

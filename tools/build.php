<?php

declare(strict_types=1);

/*
 * Release builder.
 *
 *   php tools/build.php [standalone|wordpress|all] [--version=x.y.z] [--no-minify]
 *
 *   standalone  dist/standalone/yuzu/        = packages/standalone/* + core/  -> dist/yuzu-ai-standalone-<version>.zip
 *   wordpress   dist/wordpress/yuzu-ai/      = packages/wordpress/*  + core/  -> dist/yuzu-ai-wordpress-<version>.zip
 *   all         both (wordpress is skipped with a warning while packages/wordpress does not exist)
 *
 * core/ = packages/php-core/{autoload.php, src, resources, composer.json, LICENSE}.
 * The spec copies must be up to date (tools/sync-spec.php --check) or the build stops.
 *
 * WordPress target only: no minification (the zip ships the readable scripts, guideline 4 of the WordPress.org
 * plugin guidelines), and `defined( 'ABSPATH' ) || exit;` is injected into every PHP file of the bundled core.
 *
 * Minify (dist only, never the sources; standalone only): widget and admin scripts with a pinned terser via npx.
 * Each minified file must pass `node --check` and the package's node test suite run against it;
 * if anything fails (no node, no network, a test fails) the unminified file is shipped instead.
 * Zips are deterministic: sorted entries, fixed time (SOURCE_DATE_EPOCH or 2026-01-01), fixed permissions.
 */

const TERSER = 'terser@5.37.0';
const FIXED_MTIME = 1767225600; // 2026-01-01 00:00:00 UTC

putenv('TZ=UTC'); // libzip stores zip times as local time

$root = dirname(__DIR__);
$args = array_slice($argv, 1);
$target = 'all';
$version = null;
$minify = true;
foreach ($args as $arg) {
    if (preg_match('/^--version=(.+)$/', $arg, $m)) {
        $version = $m[1];
    } elseif ($arg === '--no-minify') {
        $minify = false;
    } elseif (in_array($arg, ['standalone', 'wordpress', 'all'], true)) {
        $target = $arg;
    } elseif ($arg === '--help' || $arg === '-h') {
        echo "Usage: php tools/build.php [standalone|wordpress|all] [--version=x.y.z] [--no-minify]\n";
        exit(0);
    } else {
        fail("Unknown argument: $arg (try --help)");
    }
}

$version ??= coreVersion($root);
if (!preg_match('/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.\-]+)?$/', $version)) {
    fail("Version must look like 1.2.3 or 1.2.3-beta.1, got \"$version\"");
}
if (!class_exists(ZipArchive::class)) {
    fail('The PHP zip extension is required (ZipArchive).');
}

// 1. The copies in packages/php-core/resources must match their sources
passthru(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg($root . '/tools/sync-spec.php') . ' --check', $code);
if ($code !== 0) {
    fail('Spec copies are stale: run php tools/sync-spec.php, then build again.');
}

$targets = $target === 'all' ? ['standalone', 'wordpress'] : [$target];
$dist = $root . '/dist';
@mkdir($dist, 0755, true);
$minified = null; // computed once, shared by both targets
$built = [];

foreach ($targets as $t) {
    $source = $root . '/packages/' . $t;
    if (!is_dir($source)) {
        $msg = "packages/$t does not exist yet: nothing to build for \"$t\".";
        if ($target === 'all') {
            fwrite(STDERR, "Skipping $t: $msg\n");
            continue;
        }
        fail($msg);
    }
    $folder = $t === 'standalone' ? 'yuzu' : 'yuzu-ai';
    $stage = "$dist/$t";
    rrmdir($stage);
    $out = "$stage/$folder";
    mkdir($out, 0755, true);

    copyTree($source, $out, $source);
    copyCore($root, "$out/core");
    if ($t !== 'wordpress' && !is_file("$out/LICENSE")) {
        // The WordPress plugin is GPLv2+ and carries its own license.txt; the MIT core keeps core/LICENSE
        copy("$root/LICENSE", "$out/LICENSE");
    }
    if ($t === 'wordpress') {
        // WordPress uses its own wp_remote_request() transport (Yuzu_AI_Transport), passed in as the 'transport'
        // option, so the cURL transport is left out: WordPress.org discourages direct cURL calls. Yuzu only
        // instantiates CurlTransport when no transport is given (`$options['transport'] ?? new CurlTransport()`).
        // The PDO driver is left out too: the plugin uses WordPress's own $wpdb (WpdbDriver); Database only
        // creates a PdoDriver from sqlite()/mysql(), which the plugin never calls.
        foreach (["$out/core/src/Http/CurlTransport.php", "$out/core/src/Store/PdoDriver.php"] as $unused) {
            if (is_file($unused)) {
                unlink($unused);
            }
        }
        // WordPress.org: every PHP file must refuse direct access (done here, packages/php-core stays untouched)
        guardPhpFiles("$out/core");
    }
    if ($t === 'standalone') {
        // The core is never served directly in the plain-PHP folder (PHP serves widget.js and the panel)
        file_put_contents("$out/core/.htaccess", "# Yuzu AI core: never served directly\n<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Order allow,deny\n  Deny from all\n</IfModule>\n");
        file_put_contents("$out/core/index.php", "<?php\nhttp_response_code(404);\n");
    }

    // The WordPress zip keeps the readable widget and admin scripts (WordPress.org guideline 4: human-readable code)
    if ($minify && $t !== 'wordpress') {
        $minified ??= minifyAssets($root);
        foreach ($minified as $rel => $info) {
            if ($info['code'] !== null) {
                file_put_contents("$out/core/$rel", $info['code']);
            }
        }
    }

    $zip = "$dist/yuzu-ai-$t-$version.zip";
    makeZip($stage, $folder, $zip);
    $built[] = [$t, $zip, dirSize($out)];
}

echo "\n";
foreach ($minified ?? [] as $rel => $info) {
    echo sprintf("  %-28s %s\n", $rel, $info['code'] !== null
        ? sprintf('minified %s -> %s (gzip %s -> %s)', kb($info['before']), kb(strlen($info['code'])), kb($info['gz_before']), kb(strlen(gzencode($info['code'], 9))))
        : 'NOT minified: ' . $info['why']);
}
foreach ($built as [$t, $zip, $size]) {
    echo sprintf("Built %-10s %s (%s; unpacked %s)\n", $t, substr($zip, strlen($root) + 1), kb(filesize($zip)), kb($size));
}
if ($built === []) {
    fail('Nothing was built.');
}
exit(0);

// ---------------------------------------------------------------------------------------------

function fail(string $message): never
{
    fwrite(STDERR, "build: $message\n");
    exit(1);
}

function coreVersion(string $root): string
{
    $src = (string) file_get_contents($root . '/packages/php-core/src/Yuzu.php');
    if (!preg_match("/const VERSION = '([^']+)'/", $src, $m)) {
        fail('Could not read Yuzu::VERSION');
    }
    return $m[1];
}

/** Files that never go into a release. */
function excluded(string $rel, bool $isDir): bool
{
    $name = basename($rel);
    $parts = explode('/', $rel);
    if ($isDir && in_array($name, ['tests', 'test', 'node_modules', 'vendor', '.git', '.github', '.idea', '.vscode', '.phpunit.cache'], true)) {
        return true;
    }
    // WordPress.org directory assets (banner, icon, screenshots) go to SVN /assets, never into the zip
    if ($isDir && count($parts) === 1 && $name === '.wordpress-org') {
        return true;
    }
    // data/ only at the package top level (the installer creates it); config.php is the owner's own
    if ($isDir && count($parts) === 1 && $name === 'data') {
        return true;
    }
    if (!$isDir && count($parts) === 1 && $name === 'config.php') {
        return true;
    }
    return in_array($name, ['.DS_Store', 'Thumbs.db', 'desktop.ini', '.gitignore', '.gitattributes', '.editorconfig', 'phpunit.xml', 'phpunit.xml.dist', 'composer.lock', 'package-lock.json'], true)
        || str_ends_with($name, '.local.php')
        || preg_match('/\.(sqlite|sqlite-journal|sqlite-wal|sqlite-shm|log)$/', $name) === 1
        || (!$isDir && str_starts_with($name, '.env'));
}

function copyTree(string $from, string $to, string $base): void
{
    $items = scandir($from) ?: [];
    sort($items, SORT_STRING);
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $src = "$from/$item";
        $rel = ltrim(substr($src, strlen($base)), '/');
        $isDir = is_dir($src);
        if (excluded($rel, $isDir)) {
            continue;
        }
        if ($isDir) {
            @mkdir("$to/$item", 0755, true);
            copyTree($src, "$to/$item", $base);
        } else {
            copy($src, "$to/$item");
        }
    }
}

/**
 * Injects `defined( 'ABSPATH' ) || exit;` into every PHP file under $dir, after the opening tag, leading
 * comments, declare(strict_types=1); and the namespace statement (PHP requires those to come first).
 */
function guardPhpFiles(string $dir): void
{
    $guard = "defined( 'ABSPATH' ) || exit;";
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS));
    foreach ($it as $path => $info) {
        if (!$info->isFile() || strtolower($info->getExtension()) !== 'php') {
            continue;
        }
        $code = (string) file_get_contents((string) $path);
        $head = '/\A(<\?php\r?\n(?:[ \t]*(?:\/\*.*?\*\/|\/\/[^\n]*|#[^\n]*)\r?\n|[ \t]*\r?\n)*)'
            . '((?:declare\(strict_types=1\);\r?\n(?:[ \t]*\r?\n)*)?)'
            . '((?:namespace [A-Za-z0-9_\\\\]+;\r?\n)?)/s';
        if (preg_match($head, $code, $m) !== 1 || preg_match('/^\s*namespace\b[^;]*\{/m', $code) === 1) {
            fail("Cannot add the ABSPATH guard to $path (unexpected file header)");
        }
        if (str_contains(substr($code, 0, strlen($m[0]) + 200), $guard)) {
            continue;
        }
        $eol = str_contains($m[0], "\r\n") ? "\r\n" : "\n";
        $before = $m[0];
        $new = rtrim($before, "\r\n") . $eol . ($m[3] === '' && $m[2] === '' ? '' : $eol) . $guard . $eol . $eol;
        file_put_contents((string) $path, $new . ltrim(substr($code, strlen($before)), "\r\n"));
    }
}

function copyCore(string $root, string $to): void
{
    $core = "$root/packages/php-core";
    mkdir($to, 0755, true);
    foreach (['autoload.php', 'composer.json'] as $f) {
        copy("$core/$f", "$to/$f");
    }
    copy(is_file("$core/LICENSE") ? "$core/LICENSE" : "$root/LICENSE", "$to/LICENSE");
    foreach (['src', 'resources'] as $d) {
        mkdir("$to/$d", 0755, true);
        copyTree("$core/$d", "$to/$d", "$core/$d");
    }
}

/**
 * Minifies the widget and admin scripts with a pinned terser, then proves each result:
 * node --check, and the package's own node tests run against the minified file.
 *
 * @return array<string, array{code: ?string, before: int, gz_before: int, why: string}> keyed by path under core/
 */
function minifyAssets(string $root): array
{
    $jobs = [
        'resources/widget/yuzu.js' => ['src' => 'packages/widget/src/yuzu.js', 'tests' => 'packages/widget/test'],
        'resources/admin/admin.js' => ['src' => 'packages/admin/src/admin.js', 'tests' => 'packages/admin/test'],
    ];
    $out = [];
    $found = (string) shell_exec(PHP_OS_FAMILY === 'Windows' ? 'where node 2>NUL' : 'command -v node 2>/dev/null');
    $node = trim((string) strtok($found, "\r\n"));
    $tmp = sys_get_temp_dir() . '/yuzu-build-' . bin2hex(random_bytes(4));
    foreach ($jobs as $rel => $job) {
        $source = (string) file_get_contents("$root/packages/php-core/$rel");
        $info = ['code' => null, 'before' => strlen($source), 'gz_before' => strlen((string) gzencode($source, 9)), 'why' => ''];
        if ($node === '') {
            $info['why'] = 'node not found';
            $out[$rel] = $info;
            continue;
        }
        $work = "$tmp/" . basename(dirname($rel));
        @mkdir("$work/src", 0755, true);
        @mkdir("$work/test", 0755, true);
        $in = "$work/in.js";
        $min = "$work/src/" . basename($job['src']);
        file_put_contents($in, $source);
        $npx = PHP_OS_FAMILY === 'Windows' ? 'npx.cmd' : 'npx';
        // ES5-safe settings; keep the "/*! ... | MIT */" licence comment; no top-level renames (the file is an IIFE)
        $cmd = $npx . ' --yes ' . TERSER . ' ' . escapeshellarg($in)
            . ' --compress passes=2 --mangle --comments ' . escapeshellarg('/^!/') . ' --ecma 5 -o ' . escapeshellarg($min) . ' 2>&1';
        $log = [];
        exec($cmd, $log, $code);
        if ($code !== 0 || !is_file($min) || filesize($min) === 0) {
            $info['why'] = 'terser failed or unavailable: ' . trim(implode(' ', array_slice($log, -2)));
            $out[$rel] = $info;
            continue;
        }
        exec(escapeshellarg($node) . ' --check ' . escapeshellarg($min) . ' 2>&1', $log, $code);
        if ($code !== 0) {
            $info['why'] = 'minified file failed node --check';
            $out[$rel] = $info;
            continue;
        }
        // The tests require('../src/<file>.js'): run copies of them next to the minified file
        foreach (glob("$root/{$job['tests']}/*.mjs") ?: [] as $test) {
            copy($test, "$work/test/" . basename($test));
        }
        $log = [];
        exec(escapeshellarg($node) . ' --test ' . escapeshellarg("$work/test/") . ' 2>&1', $log, $code);
        if ($code !== 0) {
            $info['why'] = 'node tests failed on the minified file: ' . trim(implode(' ', array_slice($log, -6)));
            $out[$rel] = $info;
            continue;
        }
        $info['code'] = (string) file_get_contents($min);
        $out[$rel] = $info;
    }
    rrmdir($tmp);
    return $out;
}

/** Deterministic zip: sorted entries, fixed time and permissions, folder entries included. */
function makeZip(string $stage, string $folder, string $zipFile): void
{
    @unlink($zipFile);
    $files = [];
    $dirs = [];
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator("$stage/$folder", FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::SELF_FIRST);
    foreach ($it as $path => $info) {
        $rel = str_replace('\\', '/', substr((string) $path, strlen($stage) + 1));
        if ($info->isDir()) {
            $dirs[] = $rel . '/';
        } else {
            $files[] = $rel;
        }
    }
    $entries = array_merge([$folder . '/'], $dirs, $files);
    sort($entries, SORT_STRING);
    $entries = array_values(array_unique($entries));

    $mtime = (int) (getenv('SOURCE_DATE_EPOCH') ?: FIXED_MTIME);
    $zip = new ZipArchive();
    if ($zip->open($zipFile, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        fail("Cannot create $zipFile");
    }
    foreach ($entries as $name) {
        if (str_ends_with($name, '/')) {
            $zip->addEmptyDir(rtrim($name, '/'));
            $entry = $name;
            $mode = 040755;
        } else {
            $zip->addFromString($name, (string) file_get_contents("$stage/$name"));
            $entry = $name;
            $mode = 0100644;
            $zip->setCompressionName($entry, ZipArchive::CM_DEFLATE, 9);
        }
        if (method_exists($zip, 'setMtimeName')) {
            $zip->setMtimeName($entry, $mtime);
        }
        $zip->setExternalAttributesName($entry, ZipArchive::OPSYS_UNIX, $mode << 16);
    }
    if (!$zip->close()) {
        fail("Writing $zipFile failed");
    }
}

function rrmdir(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($it as $path => $info) {
        $info->isDir() ? rmdir((string) $path) : unlink((string) $path);
    }
    rmdir($dir);
}

function dirSize(string $dir): int
{
    $size = 0;
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS)) as $f) {
        $size += $f->getSize();
    }
    return $size;
}

function kb(int|float $bytes): string
{
    return number_format($bytes / 1024, 1) . ' KB';
}

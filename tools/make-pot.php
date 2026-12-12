<?php

declare(strict_types=1);

/*
 * WordPress translation template.
 *
 *   php tools/make-pot.php            writes packages/wordpress/languages/yuzu-ai.pot
 *   php tools/make-pot.php --check    exits 1 if the file is missing or out of date (ignores the date line)
 *
 * Reads every PHP file in packages/wordpress (not core/, which has no WordPress strings) and
 * collects the 'yuzu-ai' strings of __(), _e(), esc_html__(), esc_attr__(), esc_html_e(),
 * esc_attr_e(), _x(), _ex(), esc_html_x(), esc_attr_x(), _n(), _nx(), _n_noop() and _nx_noop(),
 * with "translators:" comments, plus the plugin header (name, description, URIs, author),
 * like `wp i18n make-pot`. Only literal strings are taken; a call with a variable is skipped.
 */

const DOMAIN = 'yuzu-ai';

/** function => [argument positions of: msgid, plural, context, domain] (null = not used) */
const FUNCS = [
    '__' => [0, null, null, 1],
    '_e' => [0, null, null, 1],
    'esc_html__' => [0, null, null, 1],
    'esc_attr__' => [0, null, null, 1],
    'esc_html_e' => [0, null, null, 1],
    'esc_attr_e' => [0, null, null, 1],
    '_x' => [0, null, 1, 2],
    '_ex' => [0, null, 1, 2],
    'esc_html_x' => [0, null, 1, 2],
    'esc_attr_x' => [0, null, 1, 2],
    '_n' => [0, 1, null, 3],
    '_nx' => [0, 1, 3, 4],
    '_n_noop' => [0, 1, null, 2],
    '_nx_noop' => [0, 1, 2, 3],
];

$root = dirname(__DIR__);
$plugin = $root . '/packages/wordpress';
$out = $plugin . '/languages/yuzu-ai.pot';
$check = in_array('--check', array_slice($argv, 1), true);

if (!is_file("$plugin/yuzu-ai.php")) {
    fwrite(STDERR, "make-pot: packages/wordpress/yuzu-ai.php not found\n");
    exit(1);
}

$files = [];
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($plugin, FilesystemIterator::SKIP_DOTS));
foreach ($it as $path => $info) {
    $rel = str_replace('\\', '/', substr((string) $path, strlen($plugin) + 1));
    if ($info->isFile() && str_ends_with($rel, '.php') && !preg_match('~^(core|vendor|tests?|node_modules|languages)/~', $rel)) {
        $files[] = $rel;
    }
}
sort($files, SORT_STRING);

/** @var array<string, array{ctx: ?string, id: string, plural: ?string, refs: list<string>, comments: list<string>}> $entries */
$entries = [];
$header = pluginHeader((string) file_get_contents("$plugin/yuzu-ai.php"));

// The plugin header first, as wp-cli does
foreach (['Plugin Name' => 'Name', 'Plugin URI' => 'URI', 'Description' => 'Description', 'Author' => 'Author', 'Author URI' => 'Author URI'] as $field => $label) {
    if (($header[$field] ?? '') !== '') {
        add($entries, null, $header[$field], null, null, ["$label of the plugin"]);
    }
}

$skipped = 0;
foreach ($files as $rel) {
    extract_file((string) file_get_contents("$plugin/$rel"), $rel, $entries, $skipped);
}

$version = $header['Version'] ?? '0.0.0';
$pot = render($entries, $header['Plugin Name'] ?? 'Yuzu AI', $version, gmdate('Y-m-d H:i') . '+0000');

if ($check) {
    $current = is_file($out) ? (string) file_get_contents($out) : '';
    $strip = static fn (string $s) => preg_replace('/^"POT-Creation-Date: [^"]*"\n/m', '', str_replace("\r\n", "\n", $s));
    if ($strip($current) !== $strip($pot)) {
        fwrite(STDERR, "make-pot: packages/wordpress/languages/yuzu-ai.pot is out of date: run php tools/make-pot.php\n");
        exit(1);
    }
    echo 'yuzu-ai.pot is up to date (' . count($entries) . " strings)\n";
    exit(0);
}

@mkdir(dirname($out), 0755, true);
file_put_contents($out, $pot);
echo 'Wrote packages/wordpress/languages/yuzu-ai.pot: ' . count($entries) . ' strings from ' . count($files) . ' files'
    . ($skipped > 0 ? " ($skipped calls without literal strings skipped)" : '') . "\n";
exit(0);

// ---------------------------------------------------------------------------------------------

/** @return array<string, string> */
function pluginHeader(string $php): array
{
    $out = [];
    $head = substr($php, 0, 8192);
    foreach (['Plugin Name', 'Plugin URI', 'Description', 'Version', 'Author', 'Author URI'] as $field) {
        if (preg_match('/^[ \t\/*#@]*' . preg_quote($field, '/') . ':(.*)$/mi', $head, $m)) {
            $out[$field] = trim(preg_replace('/\s*(?:\*\/|\?>).*/', '', $m[1]));
        }
    }
    return $out;
}

/**
 * @param array<string, array<string, mixed>> $entries
 * @param list<string> $comments
 */
function add(array &$entries, ?string $ctx, string $id, ?string $plural, ?string $ref, array $comments = []): void
{
    if ($id === '') {
        return;
    }
    $key = ($ctx ?? '') . "\x04" . $id . "\x00" . ($plural ?? '');
    $entries[$key] ??= ['ctx' => $ctx, 'id' => $id, 'plural' => $plural, 'refs' => [], 'comments' => []];
    if ($ref !== null && !in_array($ref, $entries[$key]['refs'], true)) {
        $entries[$key]['refs'][] = $ref;
    }
    foreach ($comments as $c) {
        if (!in_array($c, $entries[$key]['comments'], true)) {
            $entries[$key]['comments'][] = $c;
        }
    }
}

/** @param array<string, array<string, mixed>> $entries */
function extract_file(string $php, string $rel, array &$entries, int &$skipped): void
{
    $tokens = token_get_all($php);
    $n = count($tokens);
    $comment = null;      // last translators comment
    $commentLine = 0;
    for ($i = 0; $i < $n; $i++) {
        $t = $tokens[$i];
        if (is_array($t) && ($t[0] === T_COMMENT || $t[0] === T_DOC_COMMENT)) {
            if (preg_match('/translators:/i', $t[1])) {
                $comment = cleanComment($t[1]);
                $commentLine = $t[2] + substr_count($t[1], "\n");
            }
            continue;
        }
        if (!is_array($t) || $t[0] !== T_STRING || !isset(FUNCS[$t[1]])) {
            continue;
        }
        // Not a method call or a function definition
        $prev = prevToken($tokens, $i);
        if (is_array($prev) && in_array($prev[0], [T_OBJECT_OPERATOR, T_DOUBLE_COLON, T_FUNCTION, T_NULLSAFE_OBJECT_OPERATOR], true)) {
            continue;
        }
        $j = $i + 1;
        while ($j < $n && is_array($tokens[$j]) && $tokens[$j][0] === T_WHITESPACE) {
            $j++;
        }
        if (($tokens[$j] ?? null) !== '(') {
            continue;
        }
        $line = $t[2];
        $args = callArgs($tokens, $j);
        [$idPos, $pluralPos, $ctxPos, $domainPos] = FUNCS[$t[1]];
        $domain = $args[$domainPos] ?? null;
        if ($domain !== DOMAIN) {
            if (($args[$domainPos] ?? false) === null) {
                $skipped++; // domain is not a literal
            }
            continue;
        }
        $id = $args[$idPos] ?? null;
        $plural = $pluralPos !== null ? ($args[$pluralPos] ?? null) : null;
        $ctx = $ctxPos !== null ? ($args[$ctxPos] ?? null) : null;
        if (!is_string($id) || ($pluralPos !== null && !is_string($plural)) || ($ctxPos !== null && !is_string($ctx))) {
            $skipped++;
            continue;
        }
        // A translators comment applies to the next call within a few lines
        $comments = ($comment !== null && $line - $commentLine <= 3) ? [$comment] : [];
        if ($comments !== []) {
            $comment = null;
        }
        add($entries, $ctx, $id, $plural, "$rel:$line", $comments);
    }
}

/** @param list<mixed> $tokens */
function prevToken(array $tokens, int $i): mixed
{
    for ($k = $i - 1; $k >= 0; $k--) {
        $t = $tokens[$k];
        if (is_array($t) && in_array($t[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
            continue;
        }
        return $t;
    }
    return null;
}

/**
 * The call's arguments: a string for each argument made only of literal strings (joined with "."),
 * null for anything else.
 *
 * @param list<mixed> $tokens
 * @return list<?string>
 */
function callArgs(array $tokens, int $open): array
{
    $args = [];
    $depth = 0;
    $parts = [];
    $literal = true;
    $n = count($tokens);
    for ($k = $open + 1; $k < $n; $k++) {
        $t = $tokens[$k];
        if ($t === '(' || $t === '[' || $t === '{') {
            $depth++;
            $literal = false;
            continue;
        }
        if ($t === ')' || $t === ']' || $t === '}') {
            if ($depth === 0) {
                if ($parts !== [] || !$literal) {
                    $args[] = $literal && $parts !== [] ? implode('', $parts) : null;
                }
                break;
            }
            $depth--;
            continue;
        }
        if ($depth > 0) {
            continue;
        }
        if ($t === ',') {
            $args[] = $literal && $parts !== [] ? implode('', $parts) : null;
            $parts = [];
            $literal = true;
            continue;
        }
        if (is_array($t)) {
            if (in_array($t[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                continue;
            }
            if ($t[0] === T_CONSTANT_ENCAPSED_STRING) {
                $parts[] = unquote($t[1]);
                continue;
            }
            $literal = false;
            continue;
        }
        if ($t === '.') {
            continue;
        }
        $literal = false;
    }
    return $args;
}

function unquote(string $s): string
{
    $q = $s[0];
    $body = substr($s, 1, -1);
    if ($q === "'") {
        return strtr($body, ["\\\\" => "\\", "\\'" => "'"]);
    }
    return stripcslashes($body);
}

function cleanComment(string $c): string
{
    $c = preg_replace('~^\s*(/\*+|//|#)\s*|\s*\*+/\s*$~', '', $c);
    $lines = array_map(static fn ($l) => trim(preg_replace('/^\s*\*\s?/', '', $l)), explode("\n", (string) $c));
    $text = trim(implode(' ', array_filter($lines, static fn ($l) => $l !== '')));
    // Start at "translators:"
    $pos = stripos($text, 'translators:');
    return $pos !== false ? substr($text, $pos) : $text;
}

function po(string $s): string
{
    return '"' . strtr($s, ["\\" => "\\\\", '"' => '\\"', "\n" => '\\n', "\t" => '\\t', "\r" => '\\r']) . '"';
}

/** @param array<string, array<string, mixed>> $entries */
function render(array $entries, string $name, string $version, string $date): string
{
    $o = "# Copyright (C) Muhammad Ikram Zafar\n"
        . "# This file is distributed under the same license as the Yuzu AI plugin (GPLv2 or later).\n"
        . "msgid \"\"\n"
        . "msgstr \"\"\n"
        . po("Project-Id-Version: $name $version\n") . "\n"
        . po("Report-Msgid-Bugs-To: https://muhammadikram.dev\n") . "\n"
        . po("Last-Translator: FULL NAME <EMAIL@ADDRESS>\n") . "\n"
        . po("Language-Team: LANGUAGE <LL@li.org>\n") . "\n"
        . po("MIME-Version: 1.0\n") . "\n"
        . po("Content-Type: text/plain; charset=UTF-8\n") . "\n"
        . po("Content-Transfer-Encoding: 8bit\n") . "\n"
        . po("POT-Creation-Date: $date\n") . "\n"
        . po("PO-Revision-Date: YEAR-MO-DA HO:MI+ZONE\n") . "\n"
        . po("X-Generator: tools/make-pot.php\n") . "\n"
        . po("X-Domain: " . DOMAIN . "\n") . "\n";
    foreach ($entries as $e) {
        $o .= "\n";
        foreach ($e['comments'] as $c) {
            $o .= "#. $c\n";
        }
        if ($e['refs'] !== []) {
            $o .= '#: ' . implode(' ', $e['refs']) . "\n";
        }
        if (preg_match('/%(\d+\$)?[sdfu]/', $e['id'] . ($e['plural'] ?? ''))) {
            $o .= "#, php-format\n";
        }
        if ($e['ctx'] !== null) {
            $o .= 'msgctxt ' . po($e['ctx']) . "\n";
        }
        $o .= 'msgid ' . po($e['id']) . "\n";
        if ($e['plural'] !== null) {
            $o .= 'msgid_plural ' . po($e['plural']) . "\n" . "msgstr[0] \"\"\nmsgstr[1] \"\"\n";
        } else {
            $o .= "msgstr \"\"\n";
        }
    }
    return $o;
}

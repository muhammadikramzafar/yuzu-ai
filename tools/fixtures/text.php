<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/text.json from the PHP core's Support\Text (spec/v0.3.md 21.5).
 *   php tools/fixtures/text.php           write spec/fixtures/text.json
 *   php tools/fixtures/text.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Support\Text;

// \p{Arabic} follows Script_Extensions from PCRE2 10.40 on (U+0640, U+060C match); older PCRE2 differs.
if (version_compare(explode(" ", PCRE_VERSION)[0], "10.40", "<")) {
    fwrite(STDERR, "text.php needs PCRE2 10.40 or later (this PHP has " . PCRE_VERSION . ")
");
    exit(1);
}

$clean = [
    "hello", "  padded  ", "line one\nline two", "tab\there", "bell\x07 and esc\x1b[0m",
    "null\0byte", "\r\nCRLF\r\n", "nbsp\u{00A0}kept", "\u{00A0}only nbsp\u{00A0}", "zwj\u{200D}joiner",
    "zwsp\u{200B}space", "bom\u{FEFF}mark", "soft\u{00AD}hyphen", "rtl\u{200F}mark", "ls\u{2028}ps\u{2029}",
    "private\u{E000}use", "replacement \u{FFFD} char", "emoji 😀 👍🏽", "مرحبا\u{200C}بك", "\x0B\x0Cvt ff",
    "\u{0085}nel", "del\x7f", "C1\u{0080}\u{009F}", "  \t\n ", "", "noncharacter\u{FFFF}", "tag\u{E0041}char",
];
$pages = [
    null, '', '/', '/about', '/a b', '/q?x=1', '/frag#x', 'relative', '//evil.com', '/' . str_repeat('a', 250),
    '/' . str_repeat('a', 251), '/' . str_repeat('ب', 250), '/' . str_repeat('ب', 251), "/x\n", "/x\n\n", "/x\r",
    "/x\u{00A0}y", "/x\u{2003}y", "/x\u{FEFF}y", '/ar/عن-الشركة', '/%20encoded', "/tab\there", '/😀',
];
$arabic = ['مرحبا', 'hello', 'hello مرحبا', '١٢٣', '۱۲۳', 'ـ', '،', 'ﷺ', 'ݐ', 'Ӑ', '', '123', 'فارسی'];
$lang = [['مرحبا', null], ['hello', 'ar'], ['', 'ar'], ['', 'en'], ['', 'fr'], ['', null], ['hi, عندكم شقق؟', 'en'], ['123', 'ar']];
$strip = [
    'Call us [[lead]]', '[[lead]] Sure.', "Text \t[[lead]]\t more", 'No marker', '[[lead]][[lead]]', "a\n[[lead]]\nb",
    '[[LEAD]] upper', ' [[lead]] ', '[[no-info]] I do not know', 'Sorry. [[no-info]]', '[[no-info]][[lead]]',
];
$origins = [
    'https://Example.ae/path?x=1', 'http://localhost:8080', 'javascript:alert(1)', 'example.ae', 'https://x.com:443',
    'http://x.com:80', 'https://x.com:80', 'http://x.com:443/', 'HTTPS://EXAMPLE.AE', ' https://example.ae ', 'https://user:pw@example.ae:8443/x',
    'https://[2001:db8::1]:8443/', 'https://[2001:db8::1]/', 'ftp://example.ae', 'https://', 'https:///path', 'https://example.ae:99999',
    'https://example.ae:0', 'https://example.ae:', 'http://0/', 'http://0:8080', '0://host', '//example.ae/x', 'example.ae:8080',
    'https://exa mple.ae', 'https://example.ae?x', 'https://example.ae#f', 'https://a@b@c.ae', 'http://example.ae:8080:9090',
    'https://example.ae:+443', 'http://example.ae: 80', 'https:example.ae', 'https:/example.ae', "https://ex\tample.ae",
    'https://éxample.ae', 'mailto:a@b.ae', 'http://example.ae:65535', 'http://example.ae:065535', 'http://example.ae:123456',
    ':80', 'https://example.ae:443.5', 'file:///etc/passwd', 'http://[::1', 'HTTP://Example.AE:8080/',
];

$data = ['$comment' => 'Support\Text cases (spec/v0.3.md 21.5), generated from the PHP core by tools/fixtures/text.php. Do not edit by hand.'];
$data['clean'] = array_map(fn ($s) => ['input' => $s, 'clean' => Text::clean($s)], $clean);
$data['valid_page'] = array_map(fn ($p) => ['page' => $p, 'valid' => Text::validPage($p)], $pages);
$data['is_arabic'] = array_map(fn ($s) => ['input' => $s, 'arabic' => Text::isArabic($s)], $arabic);
$data['lang'] = array_map(fn ($c) => ['message' => $c[0], 'hint' => $c[1], 'lang' => Text::lang($c[0], $c[1])], $lang);
$data['strip_lead'] = array_map(fn ($s) => ['reply' => $s, 'result' => Text::stripLead($s)], $strip);
$data['strip_no_info'] = array_map(fn ($s) => ['reply' => $s, 'result' => Text::stripNoInfo($s)], $strip);
$data['origin'] = array_map(fn ($u) => ['url' => $u, 'origin' => Text::origin($u)], $origins);

$json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__, 2) . '/spec/fixtures/text.json', $json);
    echo "Wrote spec/fixtures/text.json\n";
}

<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/mentions.json from the PHP core's Store::mentionsEmail and
 * Store::mentionsPhone (spec/v0.3.md 19 row 3, 21.5): which texts the privacy tools treat as
 * mentioning a person's email address or phone number.
 *   php tools/fixtures/mentions.php           write spec/fixtures/mentions.json
 *   php tools/fixtures/mentions.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Store\Store;

const JSON_FLAGS = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR;

$email = [
    // [text, email]
    ['Write to mad@gmail.com please', 'mad@gmail.com'],
    ['Write to ahmad@gmail.com please', 'mad@gmail.com'],
    ['my mail: x.mad@gmail.com', 'mad@gmail.com'],
    ['try mad@gmail.com.evil.example', 'mad@gmail.com'],
    ['Email MAD@gmail.com, thanks', 'mad@gmail.com'],
    ['Email mad@GMAIL.COM.', 'mad@gmail.com'],
    ['Mail SARA@Example.com.', 'sara@example.com'],
    ['<sara@example.com>', 'sara@example.com'],
    ['(sara@example.com)', 'sara@example.com'],
    ['"sara@example.com"', 'sara@example.com'],
    ['mailto:sara@example.com', 'sara@example.com'],
    ['sara@example.com', ' sara@example.com '],
    ['sara@example.com', ''],
    ['sara@example.com', '   '],
    ['ahmad@gmail.com', 'mad@gmail.com'],
    ['a.mad@gmail.com', 'mad@gmail.com'],
    ['a+mad@gmail.com', 'mad@gmail.com'],
    ['a-mad@gmail.com', 'mad@gmail.com'],
    ['a_mad@gmail.com', 'mad@gmail.com'],
    ['a/mad@gmail.com', 'mad@gmail.com'],
    ['a=mad@gmail.com', 'mad@gmail.com'],
    ['a\'mad@gmail.com', 'mad@gmail.com'],
    ['a`mad@gmail.com', 'mad@gmail.com'],
    ['a~mad@gmail.com', 'mad@gmail.com'],
    ['a#mad@gmail.com', 'mad@gmail.com'],
    ['a:mad@gmail.com', 'mad@gmail.com'],
    ['a,mad@gmail.com', 'mad@gmail.com'],
    ['a;mad@gmail.com', 'mad@gmail.com'],
    ['éclair mad@gmail.com', 'mad@gmail.com'],
    ['émad@gmail.com', 'mad@gmail.com'],
    ['بريدي mad@gmail.com شكرا', 'mad@gmail.com'],
    ['بريديmad@gmail.com', 'mad@gmail.com'],
    ['mad@gmail.company.com', 'mad@gmail.com'],
    ['mad@gmail.co', 'mad@gmail.com'],
    ['mad@gmail.com_x', 'mad@gmail.com'],
    ['mad@gmail.com-x', 'mad@gmail.com'],
    ['mad@gmail.comx', 'mad@gmail.com'],
    ['mad@gmail.com. Next sentence', 'mad@gmail.com'],
    ['mad@gmail.com.', 'mad@gmail.com'],
    ['mad@gmail.com..', 'mad@gmail.com'],
    ['mad@gmail.com.x', 'mad@gmail.com'],
    ['mad@gmail.com.é', 'mad@gmail.com'],
    ['mad@gmail.comé', 'mad@gmail.com'],
    ['mad@gmail.com/path', 'mad@gmail.com'],
    ['mad@gmail.com?', 'mad@gmail.com'],
    ["first line\nmad@gmail.com\nlast", 'mad@gmail.com'],
    ['madXgmailYcom', 'mad@gmail.com'],
    ['mad@gmailXcom', 'mad@gmail.com'],
    ['o.brien+tag@mail.example.ae', 'o.brien+tag@mail.example.ae'],
    ['xo.brien+tag@mail.example.ae', 'o.brien+tag@mail.example.ae'],
    ['O.Brien+Tag@Mail.Example.AE wrote', 'o.brien+tag@mail.example.ae'],
    ['a(b)c@x.com', 'a(b)c@x.com'],
    ['first^last@x.com', 'first^last@x.com'],
    ['ÄNNE@x.com', 'änne@x.com'],
    ['twice: sara@example.com and asara@example.com', 'sara@example.com'],
    ['asara@example.com and sara@example.com', 'sara@example.com'],
];

$phone = [
    // [text, e164]
    ['call 050 123 4567 now', '+971501234567'],
    ['call me on 050 123 4567', '+971501234567'],
    ['my number 971501234567', '+971501234567'],
    ['whatsapp +971-50-123-4567 pls', '+971501234567'],
    ['رقمي ٠٥٠١٢٣٤٥٦٧', '+971501234567'],
    ['رقمي ۰۵۰۱۲۳۴۵۶۷', '+971501234567'],
    ['رقمي ٠٥٠ ١٢٣ ٤٥٦٧ شكرا', '+971501234567'],
    ['or (050) 1234567.', '+971501234567'],
    ['00971 50 123 4567', '+971501234567'],
    ['＋971 50 123 4567', '+971501234567'],
    ["050\u{00A0}123\u{00A0}4567", '+971501234567'],
    ['050.123.4567', '+971501234567'],
    ['050/123/4567', '+971501234567'],
    ['0501234567 or 042345678', '+97142345678'],
    ['0501234567 or 042345678', '+971501234567'],
    ['nums: 0501234567 0521112222', '+971521112222'],
    ['nums: 0501234567, 0521112222', '+971521112222'],
    ['50 123 4567', '+971501234567'],
    ['501234567', '+971501234567'],
    ['call 050 123 4568', '+971501234567'],
    ['1501234567', '+971501234567'],
    ['ref 15012345670', '+971501234567'],
    ['id 9715012345678', '+971501234567'],
    ['order 2024-05-01 1234567', '+971501234567'],
    ['abc0501234567xyz', '+971501234567'],
    ['x+0501234567', '+971501234567'],
    ['+0501234567', '+971501234567'],
    ['++971501234567', '+971501234567'],
    ['5+0501234567', '+971501234567'],
    ['tel:+971501234567', '+971501234567'],
    ['#0501234567', '+971501234567'],
    ['050 123 4567', '+971501234568'],
    ['04 123 4567 or 050 123 4567', '+97141234567'],
    ['call +44 7700 900123 (UK)', '+447700900123'],
    ['call 0044 7700 900123', '+447700900123'],
    ['call 447700900123', '+447700900123'],
    ['call 7700 900123', '+447700900123'],
    ['+1 (415) 555-0100', '+14155550100'],
    ['call 050 - 123 - 4567', '+971501234567'],
    ['050' . str_repeat(' ', 25) . '1234567', '+971501234567'],
    ['050' . str_repeat(' ', 31) . '1234567', '+971501234567'],
    ['0 5 0 1 2 3 4 5 6 7', '+971501234567'],
    ['1 2 3 0501234567', '+971501234567'],
    ['1 2 3 4 5 6 7 8 0501234567', '+971501234567'],
    ['one 050 123 4567 two ٠٥٢١١١٢٢٢٢', '+971521112222'],
    ['no digits here', '+971501234567'],
    ['', '+971501234567'],
    ['0501234567', ''],
];

$data = [
    '$comment' => 'Store::mentionsEmail(text, email) and Store::mentionsPhone(text, e164) (privacy find: which chats mention a person). Generated by tools/fixtures/mentions.php from the PHP core; do not edit by hand.',
    'email' => array_map(static fn (array $c) => ['text' => $c[0], 'email' => $c[1], 'match' => Store::mentionsEmail($c[0], $c[1])], $email),
    'phone' => array_map(static fn (array $c) => ['text' => $c[0], 'e164' => $c[1], 'match' => Store::mentionsPhone($c[0], $c[1])], $phone),
];

$json = json_encode($data, JSON_FLAGS) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__, 2) . '/spec/fixtures/mentions.json', $json);
    echo "Wrote spec/fixtures/mentions.json\n";
}

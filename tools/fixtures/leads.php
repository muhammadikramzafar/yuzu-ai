<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/leads.json from the PHP core's Leads\LeadForm and
 * Admin\AdminApi::csvCell (spec/v0.3.md 21.5).
 *   php tools/fixtures/leads.php           write spec/fixtures/leads.json
 *   php tools/fixtures/leads.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 *
 * Packs are read from spec/packs/<pack>.json. "settings" is the host config under "leads"
 * ({"fields": {"email": mode, "message": mode}}, "enabled"). Inputs go through
 * json_encode/json_decode first, so the expectations are computed from exactly what a runner
 * reads; an input that is not a JSON object is passed to validate() as PHP's API does
 * (is_array, else []).
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Admin\AdminApi;
use Yuzu\Config\Settings;
use Yuzu\Leads\LeadForm;
use Yuzu\Store\Database;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

const JSON_FLAGS = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR;
const SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

/** The value as a runner sees it after reading the fixture. */
function round_trip(mixed $value): mixed
{
    return json_decode(json_encode($value, JSON_THROW_ON_ERROR), true, 512, JSON_THROW_ON_ERROR);
}

/** @return array<string, mixed> */
function pack_data(string $pack): array
{
    static $packs = [];
    return $packs[$pack] ??= json_decode((string) file_get_contents(dirname(__DIR__, 2) . "/spec/packs/$pack.json"), true, 512, JSON_THROW_ON_ERROR);
}

function form(string $pack, array $leads): LeadForm
{
    $store = new Store(Database::sqlite(':memory:'));
    $settings = new Settings($store, new Crypto(SECRET), $leads === [] ? [] : ['leads' => $leads]);
    return new LeadForm($settings, pack_data($pack));
}

$base = ['name' => 'Sara', 'phone' => '050 123 4567'];
$long = static fn (int $n, string $c = 'a') => str_repeat($c, $n);

// [name, pack, leads settings, lang, input]
$validate = [
    ['minimal valid', 'general', [], 'en', $base],
    ['minimal valid (ar)', 'general', [], 'ar', $base],
    ['all built-in fields', 'general', [], 'en', $base + ['email' => 'Sara@Example.com', 'message' => 'Call after 5 please']],
    ['empty object', 'general', [], 'en', []],
    ['empty object (ar)', 'general', [], 'ar', []],
    ['not an object: string', 'general', [], 'en', 'Sara 0501234567'],
    ['not an object: number', 'general', [], 'ar', 42],
    ['not an object: null', 'general', [], 'en', null],
    ['a JSON list', 'general', [], 'en', ['Sara', '050 123 4567']],
    ['unknown keys ignored', 'general', [], 'en', $base + ['foo' => 'bar', '__proto__' => ['x' => 1], 'constructor' => 'y']],
    ['name with spaces and control characters', 'general', [], 'en', ['name' => "  Sara \t\n  Al\u{00A0}Mansoori\u{0007} ", 'phone' => '0501234567']],
    ['name only spaces', 'general', [], 'en', ['name' => " \u{00A0}\u{3000} ", 'phone' => '0501234567']],
    ['name only a zero-width joiner', 'general', [], 'ar', ['name' => "\u{200D}", 'phone' => '0501234567']],
    ['name 80 characters', 'general', [], 'en', ['name' => $long(80), 'phone' => '0501234567']],
    ['name 81 characters', 'general', [], 'en', ['name' => $long(81), 'phone' => '0501234567']],
    ['name 81 characters (ar)', 'general', [], 'ar', ['name' => $long(81, 'س'), 'phone' => '0501234567']],
    ['name 80 emoji', 'general', [], 'en', ['name' => $long(80, '😀'), 'phone' => '0501234567']],
    ['Arabic name and digits', 'general', [], 'ar', ['name' => 'سارة المنصوري', 'phone' => '٠٥٠ ١٢٣ ٤٥٦٧']],
    ['phone invalid', 'general', [], 'en', ['name' => 'Sara', 'phone' => '059 123 4567']],
    ['phone invalid (ar)', 'general', [], 'ar', ['name' => 'Sara', 'phone' => 'call me']],
    ['phone missing', 'general', [], 'en', ['name' => 'Sara']],
    ['phone as an integer', 'general', [], 'en', ['name' => 'Sara', 'phone' => 971501234567]],
    ['phone as a float', 'general', [], 'en', ['name' => 'Sara', 'phone' => 9715012345.5]],
    ['phone as true', 'general', [], 'en', ['name' => 'Sara', 'phone' => true]],
    ['phone as a list', 'general', [], 'en', ['name' => 'Sara', 'phone' => ['050', '123']]],
    ['phone as an object', 'general', [], 'en', ['name' => 'Sara', 'phone' => ['number' => '0501234567']]],
    ['name as an integer', 'general', [], 'en', ['name' => 12345, 'phone' => '0501234567']],
    ['name as null', 'general', [], 'en', ['name' => null, 'phone' => '0501234567']],
    ['name as false', 'general', [], 'ar', ['name' => false, 'phone' => '0501234567']],
    ['email invalid', 'general', [], 'en', $base + ['email' => 'nope']],
    ['email invalid (ar)', 'general', [], 'ar', $base + ['email' => 'a@b@c']],
    ['email with spaces around', 'general', [], 'en', $base + ['email' => "  sara@example.com \n"]],
    ['email 190 characters', 'general', [], 'en', $base + ['email' => $long(178) . '@example.com']],
    ['email 191 characters', 'general', [], 'en', $base + ['email' => $long(179) . '@example.com']],
    ['email too long for FILTER_VALIDATE_EMAIL local part', 'general', [], 'en', $base + ['email' => $long(65) . '@example.com']],
    ['email with Unicode', 'general', [], 'en', $base + ['email' => 'سارة@example.com']],
    ['email as an integer', 'general', [], 'en', $base + ['email' => 5]],
    ['email optional and empty', 'general', [], 'en', $base + ['email' => '']],
    ['email required and empty', 'general', ['fields' => ['email' => 'required']], 'en', $base + ['email' => '']],
    ['email required and missing (ar)', 'general', ['fields' => ['email' => 'required']], 'ar', $base],
    ['email required and valid', 'general', ['fields' => ['email' => 'required']], 'en', $base + ['email' => 'a@b.ae']],
    ['email off: ignored', 'general', ['fields' => ['email' => 'off']], 'en', $base + ['email' => 'nope']],
    ['email mode unknown counts as optional', 'general', ['fields' => ['email' => 'mandatory']], 'en', $base + ['email' => '']],
    ['message 500 characters', 'general', [], 'en', $base + ['message' => $long(500, 'm')]],
    ['message 501 characters', 'general', [], 'en', $base + ['message' => $long(501, 'm')]],
    ['message 501 characters (ar)', 'general', [], 'ar', $base + ['message' => $long(501, 'م')]],
    ['message keeps newlines and tabs', 'general', [], 'en', $base + ['message' => "  line one\n\tline two\u{0000}\u{001B}  "]],
    ['message as HTML', 'general', [], 'en', $base + ['message' => '<b>hi</b> & <script>x</script>']],
    ['message required and empty', 'general', ['fields' => ['message' => 'required']], 'en', $base + ['message' => '   ']],
    ['message required (ar)', 'general', ['fields' => ['message' => 'required']], 'ar', $base],
    ['message off: ignored', 'general', ['fields' => ['message' => 'off']], 'en', $base + ['message' => $long(600)]],
    ['email and message off', 'general', ['fields' => ['email' => 'off', 'message' => 'off']], 'en', $base + ['email' => 'x', 'message' => 'y']],
    ['real estate valid', 'real_estate', [], 'en', $base + ['interest' => 'buy', 'area' => 'JVC', 'bedrooms' => '2', 'budget' => '1,500,000', 'timeframe' => '1_3_months']],
    ['real estate valid (ar)', 'real_estate', [], 'ar', $base + ['interest' => 'off_plan', 'property_type' => 'villa', 'area' => '  نخلة   جميرا ']],
    ['real estate required choice missing', 'real_estate', [], 'en', $base],
    ['real estate required choice missing (ar)', 'real_estate', [], 'ar', $base],
    ['real estate choice not an option', 'real_estate', [], 'en', $base + ['interest' => 'steal', 'property_type' => 'castle']],
    ['real estate choice is case-sensitive', 'real_estate', [], 'en', $base + ['interest' => 'Buy']],
    ['real estate choice label is not a value', 'real_estate', [], 'en', $base + ['interest' => 'Buy off-plan']],
    ['real estate choice with spaces around', 'real_estate', [], 'en', $base + ['interest' => '  rent  ']],
    ['real estate choice as an integer', 'real_estate', [], 'en', $base + ['interest' => 'buy', 'bedrooms' => 2]],
    ['real estate choice as a float', 'real_estate', [], 'en', $base + ['interest' => 'buy', 'bedrooms' => 2.5]],
    ['real estate text field too long', 'real_estate', [], 'en', $base + ['interest' => 'buy', 'area' => $long(81)]],
    ['real estate text field at its max', 'real_estate', [], 'en', $base + ['interest' => 'buy', 'area' => $long(80), 'budget' => $long(40, '9')]],
    ['real estate budget over its own max (ar)', 'real_estate', [], 'ar', $base + ['interest' => 'buy', 'budget' => $long(41, '9')]],
    ['real estate every error at once (ar)', 'real_estate', [], 'ar', ['name' => '', 'phone' => '059 123 4567', 'email' => 'nope', 'interest' => 'steal', 'area' => $long(81)]],
    ['real estate fields order', 'real_estate', [], 'en', ['timeframe' => 'now', 'budget' => '2M', 'bedrooms' => '5+', 'area' => 'Marina', 'property_type' => 'office', 'interest' => 'invest'] + $base],
    ['ecommerce valid', 'ecommerce', [], 'en', $base + ['enquiry' => 'wholesale', 'company' => 'ACME LLC', 'products' => 'Dates, honey', 'quantity' => '200 boxes', 'emirate' => 'dubai']],
    ['ecommerce products at its max of 120', 'ecommerce', [], 'en', $base + ['enquiry' => 'other', 'products' => $long(120)]],
    ['ecommerce products over 120 (ar)', 'ecommerce', [], 'ar', $base + ['enquiry' => 'other', 'products' => $long(121)]],
    ['ecommerce missing enquiry', 'ecommerce', [], 'en', $base + ['company' => 'ACME']],
];

$data = [
    '$comment' => 'Leads\\LeadForm (validate: [clean, errors]; fields; valueLabel; packLabels) with the packs in spec/packs and the host config {"leads": settings}; Admin\\AdminApi::csvCell. Empty PHP arrays are written as []. Generated by tools/fixtures/leads.php from the PHP core; do not edit by hand.',
    'validate' => [],
    'fields' => [],
    'value_label' => [],
    'pack_labels' => [],
    'csv_cell' => [],
];

foreach ($validate as [$name, $pack, $leads, $lang, $input]) {
    $input = round_trip($input);
    [$clean, $errors] = form($pack, $leads)->validate(is_array($input) ? $input : [], $lang);
    $data['validate'][] = ['name' => $name, 'pack' => $pack, 'settings' => (object) $leads, 'lang' => $lang, 'input' => $input, 'clean' => $clean, 'errors' => $errors];
}

foreach ([
    ['general', []], ['general', ['fields' => ['email' => 'required', 'message' => 'off']]], ['general', ['fields' => ['email' => 'off', 'message' => 'required']]],
    ['real_estate', []], ['ecommerce', ['fields' => ['message' => 'off']]],
] as [$pack, $leads]) {
    $form = form($pack, $leads);
    $data['fields'][] = ['pack' => $pack, 'settings' => (object) $leads, 'enabled' => $form->enabled(), 'fields' => $form->fields()];
}
$data['fields'][] = ['pack' => 'general', 'settings' => ['enabled' => false], 'enabled' => form('general', ['enabled' => false])->enabled(), 'fields' => form('general', ['enabled' => false])->fields()];

foreach ([
    ['real_estate', 'interest', 'buy', 'en'], ['real_estate', 'interest', 'off_plan', 'en'], ['real_estate', 'interest', 'off_plan', 'ar'],
    ['real_estate', 'interest', 'steal', 'en'], ['real_estate', 'bedrooms', '1', 'ar'], ['real_estate', 'bedrooms', '5+', 'en'],
    ['real_estate', 'timeframe', '1_3_months', 'en'], ['real_estate', 'timeframe', '1_3_months', 'fr'], ['real_estate', 'area', 'JVC', 'en'],
    ['real_estate', 'missing', 'buy', 'en'], ['real_estate', 'interest', 'Buy', 'en'], ['ecommerce', 'emirate', 'ras_al_khaimah', 'ar'],
    ['ecommerce', 'enquiry', 'bulk_order', 'en'], ['general', 'interest', 'buy', 'en'],
] as [$pack, $id, $value, $lang]) {
    $data['value_label'][] = ['pack' => $pack, 'id' => $id, 'value' => $value, 'lang' => $lang, 'label' => form($pack, [])->valueLabel($id, $value, $lang)];
}

foreach (['general', 'real_estate', 'ecommerce'] as $pack) {
    $data['pack_labels'][] = ['pack' => $pack, 'labels' => form($pack, [])->packLabels()];
}

foreach ([
    '', 'Sara', '=1+2', '=HYPERLINK("http://evil.example","x")', '+971501234567', '-5', '@SUM(A1)', "\tindent", "\rcarriage", "\nnewline",
    ' =space first', "'quoted", '١٢٣', '＝fullwidth', '=', '+', '-', '@', 'a=b', 'سارة', '0501234567', null, 12, 0, -7, 1.5,
] as $cell) {
    $data['csv_cell'][] = ['input' => $cell, 'output' => AdminApi::csvCell($cell)];
}

$json = json_encode($data, JSON_FLAGS) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__, 2) . '/spec/fixtures/leads.json', $json);
    echo "Wrote spec/fixtures/leads.json\n";
}

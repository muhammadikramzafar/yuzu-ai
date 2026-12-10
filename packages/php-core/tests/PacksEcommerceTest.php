<?php

declare(strict_types=1);

use Yuzu\Admin\SettingsForm;
use Yuzu\Chat\PromptBuilder;
use Yuzu\Knowledge\Index;
use Yuzu\Knowledge\Synonyms;
use Yuzu\Packs\Packs;
use Yuzu\Support\Text;

// The e-commerce pack (spec/v0.2.md section 5): shipped as resources/packs/ecommerce.json.

T::test('ecommerce pack loads with 5 lead fields', function () {
    $packs = new Packs();
    T::true($packs->has('ecommerce'), 'pack is listed');
    $p = $packs->get('ecommerce');
    T::same('ecommerce', $p['id']);
    T::same(['en' => 'Online shop', 'ar' => 'متجر إلكتروني'], $p['label']);
    T::same(['enquiry', 'company', 'products', 'quantity', 'emirate'], array_column($p['lead_fields'], 'id'));
    T::true($p['lead_fields'][0]['required'], 'enquiry is required');
    T::same(['wholesale', 'bulk_order', 'reseller', 'partnership', 'other'], array_column($p['lead_fields'][0]['options'], 'value'));
    T::same(
        ['abu_dhabi', 'dubai', 'sharjah', 'ajman', 'umm_al_quwain', 'ras_al_khaimah', 'fujairah', 'outside_uae'],
        array_column($p['lead_fields'][4]['options'], 'value'),
        'the seven emirates and outside the UAE'
    );
    T::same([80, 120, 40], [$p['lead_fields'][1]['max'], $p['lead_fields'][2]['max'], $p['lead_fields'][3]['max']]);
    foreach ($p['lead_fields'] as $f) {
        T::false($f['required'] && $f['id'] !== 'enquiry', $f['id'] . ' is optional');
        T::true(Text::isArabic($f['label']['ar']), $f['id'] . ' has an Arabic label');
        foreach ($f['options'] ?? [] as $o) {
            T::true(Text::isArabic($o['label']['ar']), $f['id'] . '.' . $o['value'] . ' has an Arabic label');
        }
    }
    T::contains('cash on delivery', $p['topics']);

    // The raw file normalises without losing anything (Packs::normalise() needed no change)
    $raw = json_decode((string) file_get_contents(dirname(__DIR__) . '/resources/packs/ecommerce.json'), true);
    T::same(count($raw['lead_fields']), count($p['lead_fields']), 'no lead field dropped');
    T::same(count($raw['synonyms']), count($p['synonyms']), 'no synonym group dropped');
});

T::test('ecommerce: every synonym group has >= 2 terms after normalising', function () {
    $p = (new Packs())->get('ecommerce');
    T::true(count($p['synonyms']) >= 30, 'about 30 synonym groups');
    $seen = [];
    foreach ($p['synonyms'] as $group) {
        T::true(count($group) >= 2, 'group ' . implode('/', $group));
        foreach ($group as $term) {
            T::same(mb_strtolower(trim($term)), $term, 'normalised term');
        }
    }
    // And they reach the search: Arabic and abbreviated questions find the English store facts
    $index = new Index(make_yuzu()->store()->db(), new Synonyms($p['synonyms']));
    $index->put('https://shop.ae/#yuzu-store-facts', 'Store facts', 'en', [
        ['heading' => 'Payment methods', 'text' => "Payment methods at checkout: Card, Cash on delivery\nCash on delivery is available"],
        ['heading' => 'Return policy', 'text' => 'Return and refund policy: https://shop.ae/refund_returns/'],
    ], 'store');
    $index->put('https://shop.ae/about', 'About us', 'en', [['heading' => 'Team', 'text' => 'We are a small team in Dubai.']]);
    T::same('https://shop.ae/#yuzu-store-facts', $index->search('الدفع عند الاستلام')[0]->url ?? null, 'Arabic COD');
    T::same('https://shop.ae/#yuzu-store-facts', $index->search('cod')[0]->url ?? null, 'COD abbreviation');
    T::same('https://shop.ae/#yuzu-store-facts', $index->search('سياسة الإرجاع')[0]->url ?? null, 'Arabic returns');
});

T::test('ecommerce: starters EN/AR 4 each', function () {
    $p = (new Packs())->get('ecommerce');
    T::same(['Where is my order?', 'Do you deliver to all emirates?', 'Can I pay cash on delivery?', 'What is your return policy?'], $p['starters']['en']);
    T::same(4, count($p['starters']['ar']));
    foreach ($p['starters']['ar'] as $s) {
        T::true(Text::isArabic($s), 'Arabic starter: ' . $s);
    }
});

T::test('ecommerce: prompt contains the order-lookup rule', function () {
    $prompt = (new Packs())->get('ecommerce')['prompt'];
    foreach ([
        'You cannot see orders, payments, deliveries, stock systems or customer accounts',
        'never make up order numbers, tracking numbers or delivery dates',
        'My account > Orders',
        "Don't ask for order numbers, card details, passwords, OTP codes or Emirates ID",
        'Never say a visitor will be approved',
        'UAE VAT is 5%',
        'Never invent coupon codes',
        'wholesale, bulk or corporate orders',
    ] as $needle) {
        T::contains($needle, $prompt);
    }
    T::same(9, substr_count($prompt, "\n- ") + 1, 'nine rules, one per line');

    // In the system prompt when the pack is chosen
    $yuzu = make_yuzu(['config' => ['pack' => 'ecommerce']]);
    $system = (new PromptBuilder($yuzu->settings(), null, $yuzu->pack()))->build('## Fact', '/');
    T::contains('You cannot see orders', $system);
    T::contains('cash on delivery and pay-later services', $system, 'pack topics while the owner kept the default');
});

T::test('ecommerce: settings accept pack ecommerce', function () {
    $yuzu = make_yuzu();
    $form = new SettingsForm($yuzu->settings(), $yuzu->packs()->ids());
    [$clean, $errors] = $form->validate(['pack' => 'ecommerce']);
    T::same([], $errors);
    T::same(['pack' => 'ecommerce'], $clean);
    [, $bad] = $form->validate(['pack' => 'e-commerce']);
    T::true(isset($bad['pack']), 'unknown pack refused');

    $chosen = make_yuzu(['config' => ['pack' => 'ecommerce']]);
    T::same('ecommerce', $chosen->pack()['id']);
});

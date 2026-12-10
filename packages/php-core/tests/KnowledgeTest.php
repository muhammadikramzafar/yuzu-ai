<?php

declare(strict_types=1);

use Yuzu\Chat\PromptBuilder;
use Yuzu\Knowledge\CallbackSource;
use Yuzu\Knowledge\FactsSource;
use Yuzu\Knowledge\Item;
use Yuzu\Knowledge\KnowledgeBase;
use Yuzu\Knowledge\Tokens;

T::test('arabic spelling variants match after normalisation', function () {
    T::same(Tokens::of('الشقة في دبي مارينا'), Tokens::of('الشقه في دبي مارينا'));
    T::same(Tokens::of('أسعار'), Tokens::of('اسعار'));
    T::true(Tokens::overlap(Tokens::of('فلل دبي هيلز'), Tokens::of('الفلل المتوفرة في دبي هيلز')) > 0.9);
});

T::test('english plurals match by prefix', function () {
    T::true(Tokens::overlap(Tokens::of('villas'), Tokens::of('villa in Dubai Hills')) > 0.5);
});

T::test('facts: always-facts included, matching facts ranked, links only for matches', function () {
    $yuzu = make_yuzu();
    $store = $yuzu->store();
    $store->addFact('About us', 'Acme Real Estate is a Dubai brokerage.', 'en', 'https://example.ae/about', true);
    $store->addFact('Dubai Hills villas', 'We list 4 and 5 bedroom villas in Dubai Hills.', 'en', 'https://example.ae/dubai-hills');
    $store->addFact('Office hours', 'Monday to Friday 9 to 6.', 'en', 'https://example.ae/contact');

    $kb = new KnowledgeBase([new FactsSource($store)]);
    $k = $kb->retrieve('Do you have villas in Dubai Hills?', null, 'en', 7000);
    T::contains('Acme Real Estate', $k['facts']);
    T::contains('5 bedroom villas', $k['facts']);
    T::notContains('Monday to Friday', $k['facts']);
    T::same([['title' => 'Dubai Hills villas', 'url' => 'https://example.ae/dubai-hills']], $k['links']);
});

T::test('facts block respects the character limit', function () {
    $kb = new KnowledgeBase([new CallbackSource(fn () => [
        new Item('Big', str_repeat('x', 5000), null, 1.0),
        new Item('Second', str_repeat('y', 5000), null, 0.9),
    ])]);
    $k = $kb->retrieve('q', null, 'en', 6000);
    T::true(mb_strlen($k['facts']) <= 6000);
    T::contains('## Big', $k['facts']);
    T::notContains('## Second', $k['facts']);
});

T::test('a failing source does not break retrieval', function () {
    $kb = new KnowledgeBase([
        new CallbackSource(fn () => throw new RuntimeException('down')),
        new CallbackSource(fn () => [new Item('Ok', 'still here', null, 1.0)]),
    ]);
    T::contains('still here', $kb->retrieve('q', null, 'en', 1000)['facts']);
});

T::test('system prompt is filled from settings, with no leftover placeholders', function () {
    $yuzu = make_yuzu(['config' => [
        'site' => ['name' => 'Acme', 'url' => 'https://acme.ae/', 'description' => 'A Dubai brokerage.'],
        'assistant' => ['whatsapp' => 'https://wa.me/971500000000'],
    ]]);
    $prompt = (new PromptBuilder($yuzu->settings()))->build('## Fact', '/villas');
    T::contains('AI assistant on Acme (https://acme.ae)', $prompt);
    T::contains('https://acme.ae/villas', $prompt);
    T::contains('WhatsApp (https://wa.me/971500000000)', $prompt);
    T::contains("SITE FACTS\n## Fact", $prompt);
    T::notContains('{{', $prompt);
});

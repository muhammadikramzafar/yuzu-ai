<?php

declare(strict_types=1);

use Yuzu\Support\Text;

/** spec/fixtures/text.json (spec/v0.3.md 21.5): the cases the Node core's Text port is tested with. */
function text_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/text.json'), true);
}

T::test('text.json: clean', function () {
    foreach (text_fixtures()['clean'] as $c) {
        T::same($c['clean'], Text::clean($c['input']), json_encode($c['input']));
    }
});

T::test('text.json: validPage', function () {
    foreach (text_fixtures()['valid_page'] as $c) {
        T::same($c['valid'], Text::validPage($c['page']), json_encode($c['page']));
    }
});

T::test('text.json: isArabic and lang (PCRE2 10.40+: Script_Extensions)', function () {
    if (version_compare(explode(' ', PCRE_VERSION)[0], '10.40', '<')) {
        return; // older PCRE2 matches \p{Arabic} by Script only: U+0640 and U+060C differ
    }
    foreach (text_fixtures()['is_arabic'] as $c) {
        T::same($c['arabic'], Text::isArabic($c['input']), $c['input']);
    }
    foreach (text_fixtures()['lang'] as $c) {
        T::same($c['lang'], Text::lang($c['message'], $c['hint']), json_encode($c));
    }
});

T::test('text.json: stripLead and stripNoInfo', function () {
    foreach (text_fixtures()['strip_lead'] as $c) {
        T::same($c['result'], Text::stripLead($c['reply']), $c['reply']);
    }
    foreach (text_fixtures()['strip_no_info'] as $c) {
        T::same($c['result'], Text::stripNoInfo($c['reply']), $c['reply']);
    }
});

T::test('text.json: origin', function () {
    foreach (text_fixtures()['origin'] as $c) {
        T::same($c['origin'], Text::origin($c['url']), $c['url']);
    }
});

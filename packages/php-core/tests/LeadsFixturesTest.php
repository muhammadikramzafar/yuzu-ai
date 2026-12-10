<?php

declare(strict_types=1);

use Yuzu\Admin\AdminApi;
use Yuzu\Config\Settings;
use Yuzu\Leads\LeadForm;
use Yuzu\Store\Database;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

/** spec/fixtures/leads.json (spec/v0.3.md 21.5): LeadForm and csvCell cases shared with the Node core. */
function leads_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/leads.json'), true, 512, JSON_THROW_ON_ERROR);
}

/** The fixture's form: a pack from spec/packs and the host config {"leads": $leads}. */
function leads_fixture_form(string $pack, array $leads): LeadForm
{
    $data = json_decode((string) file_get_contents(dirname(__DIR__, 3) . "/spec/packs/$pack.json"), true, 512, JSON_THROW_ON_ERROR);
    $settings = new Settings(new Store(Database::sqlite(':memory:')), new Crypto(TEST_SECRET), $leads === [] ? [] : ['leads' => $leads]);
    return new LeadForm($settings, $data);
}

T::test('leads.json: LeadForm::validate', function () {
    $cases = leads_fixtures()['validate'];
    T::true(count($cases) > 50, 'leads.json has its validate cases');
    foreach ($cases as $c) {
        $input = is_array($c['input']) ? $c['input'] : [];
        T::same([$c['clean'], $c['errors']], leads_fixture_form($c['pack'], $c['settings'])->validate($input, $c['lang']), $c['name']);
    }
});

T::test('leads.json: LeadForm fields, valueLabel and packLabels', function () {
    foreach (leads_fixtures()['fields'] as $c) {
        $form = leads_fixture_form($c['pack'], $c['settings']);
        T::same($c['enabled'], $form->enabled(), $c['pack']);
        T::same($c['fields'], $form->fields(), $c['pack'] . ' ' . json_encode($c['settings']));
    }
    foreach (leads_fixtures()['value_label'] as $c) {
        T::same($c['label'], leads_fixture_form($c['pack'], [])->valueLabel($c['id'], $c['value'], $c['lang']), json_encode($c));
    }
    foreach (leads_fixtures()['pack_labels'] as $c) {
        T::same($c['labels'], leads_fixture_form($c['pack'], [])->packLabels(), $c['pack']);
    }
});

T::test('leads.json: AdminApi::csvCell', function () {
    foreach (leads_fixtures()['csv_cell'] as $c) {
        T::same($c['output'], AdminApi::csvCell($c['input']), json_encode($c['input'], JSON_UNESCAPED_UNICODE));
    }
});

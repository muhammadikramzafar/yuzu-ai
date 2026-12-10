<?php

declare(strict_types=1);

use Yuzu\Support\Hours;

/** spec/fixtures/hours.json (spec/v0.3.md 21.5): the cases the Node core's Hours port is tested with. */
function hours_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/hours.json'), true, 512, JSON_THROW_ON_ERROR);
}

T::test('hours.json: status, openNow, today, nextOpenLabel and promptLine at fixed instants', function () {
    $data = hours_fixtures();
    T::true(count($data['hours']) > 50, 'hours.json has its instants');
    foreach ($data['hours'] as $c) {
        $h = new Hours($data['configs'][$c['config']]);
        $at = new DateTimeImmutable('@' . $c['at']);
        $e = $c['expected'];
        $label = $c['config'] . ' ' . $c['at_utc'];
        T::same($e['status'], $h->status($at), "$label (status)");
        T::same($e['open_now'], $h->openNow($at), "$label (openNow)");
        T::same($e['today'], $h->today($at), "$label (today)");
        T::same($e['status']['next_open'], $h->nextOpen($at)?->format(DATE_ATOM), "$label (nextOpen)");
        T::same($e['next_open_label']['en'], $h->nextOpenLabel('en', $at), "$label (label en)");
        T::same($e['next_open_label']['ar'], $h->nextOpenLabel('ar', $at), "$label (label ar)");
        T::same($e['prompt_line'], $h->promptLine($at), "$label (promptLine)");
    }
});

T::test('hours.json: validateWeek', function () {
    foreach (hours_fixtures()['validate_week'] as $c) {
        $error = null;
        $where = null;
        $week = Hours::validateWeek($c['input'], $error, $where);
        T::same(['week' => $c['week'], 'error' => $c['error'], 'where' => $c['where']], ['week' => $week, 'error' => $error, 'where' => $where], $c['name']);
    }
});

T::test('hours.json: normaliseWeek', function () {
    foreach (hours_fixtures()['normalise_week'] as $c) {
        T::same($c['expected'], Hours::normaliseWeek($c['input']), $c['name']);
    }
});

T::test('hours.json: validDate and validZone', function () {
    foreach (hours_fixtures()['valid_date'] as $c) {
        T::same($c['valid'], Hours::validDate($c['input']), json_encode($c['input']));
    }
    foreach (hours_fixtures()['valid_zone'] as $c) {
        T::same($c['valid'], Hours::validZone($c['input']), json_encode($c['input']));
    }
});


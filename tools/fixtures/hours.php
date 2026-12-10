<?php

declare(strict_types=1);

/*
 * Generates spec/fixtures/hours.json from the PHP core's Support\Hours (spec/v0.3.md 12.3 and 21.5).
 *   php tools/fixtures/hours.php           write spec/fixtures/hours.json
 *   php tools/fixtures/hours.php --stdout  print the same bytes instead (tools/fixtures/check.php)
 *
 * Instants are Unix seconds (with the same instant as an ISO UTC string for readers). Zones are
 * Asia/Dubai (no DST), Europe/London and America/New_York, in 2026: their rules have not changed for
 * years, so every PHP build and every ICU agree on the offsets. The DST cases pin how PHP builds a
 * wall time on a transition day (a time in the spring-forward gap moves forward; an ambiguous time
 * takes the offset of the value it is set on). Every config and input goes through
 * json_encode/json_decode first, so the expectations come from exactly what a runner reads back.
 */

require dirname(__DIR__, 2) . '/packages/php-core/autoload.php';

use Yuzu\Support\Hours;

const JSON_FLAGS = JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR;

/** The value as a runner sees it after reading the fixture. */
function round_trip(mixed $value): mixed
{
    return json_decode(json_encode($value, JSON_THROW_ON_ERROR), true, 512, JSON_THROW_ON_ERROR);
}

$office = [
    'mon' => [['09:00', '13:00'], ['16:00', '20:00']], 'tue' => [['09:00', '18:00']], 'wed' => [['09:00', '18:00']],
    'thu' => [['09:00', '18:00']], 'fri' => [], 'sat' => [], 'sun' => [['09:00', '18:00']],
];
$note = ['en' => 'Closed for Eid.', 'ar' => 'مغلق للعيد.'];

$configs = [
    'dubai' => ['enabled' => true, 'timezone' => 'Asia/Dubai', 'week' => $office, 'closed_dates' => ['2026-12-27', '2026-12-28', '2020-01-01'], 'closed_note' => $note],
    'dubai_holiday' => ['enabled' => true, 'timezone' => 'Asia/Dubai', 'week' => $office, 'closed_dates' => ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-20'], 'closed_note' => ['en' => '  Back on Monday.  ', 'ar' => '']],
    'dubai_many_closed' => ['enabled' => true, 'timezone' => 'Asia/Dubai', 'week' => $office, 'closed_dates' => ['2027-03-12', '2027-01-05', '2027-01-04', '2027-01-03', '2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05', '2027-02-06', '2027-03-01', '2026-12-31', '2026-12-31', '2026-02-30', 'tomorrow', 42, null]],
    'london' => ['enabled' => true, 'timezone' => 'Europe/London', 'week' => [
        'mon' => [['09:00', '17:30']], 'tue' => [['09:00', '17:30']], 'wed' => [['09:00', '17:30']], 'thu' => [['09:00', '17:30']],
        'fri' => [['09:00', '17:30']], 'sat' => [['10:00', '14:00']], 'sun' => [],
    ], 'closed_dates' => [], 'closed_note' => ['en' => '', 'ar' => '']],
    'london_mondays' => ['enabled' => true, 'timezone' => 'Europe/London', 'week' => ['mon' => [['09:00', '17:00']]]],
    'london_sundays' => ['enabled' => true, 'timezone' => 'Europe/London', 'week' => ['sun' => [['09:00', '18:00']]]],
    'london_night' => ['enabled' => true, 'timezone' => 'Europe/London', 'week' => ['sun' => [['01:30', '02:30']]]],
    'new_york' => ['enabled' => true, 'timezone' => 'America/New_York', 'week' => [
        'mon' => [['08:00', '12:00'], ['13:00', '17:00']], 'tue' => [['08:00', '12:00'], ['13:00', '17:00']],
        'wed' => [['08:00', '12:00'], ['13:00', '17:00']], 'thu' => [['08:00', '12:00'], ['13:00', '17:00']],
        'fri' => [['08:00', '12:00'], ['13:00', '17:00']],
    ], 'closed_dates' => ['2026-12-25'], 'closed_note' => ['en' => 'Closed on public holidays.', 'ar' => 'مغلق في العطل الرسمية.']],
    'new_york_night' => ['enabled' => true, 'timezone' => 'America/New_York', 'week' => ['sun' => [['01:15', '01:45'], ['02:30', '03:30']]]],
    'never' => ['enabled' => true, 'timezone' => 'Asia/Dubai', 'week' => []],
    'disabled' => ['enabled' => false, 'timezone' => 'Europe/London', 'week' => $office, 'closed_note' => $note],
    'enabled_not_true' => ['enabled' => 1, 'week' => $office],
    'zone_link' => ['enabled' => true, 'timezone' => 'Asia/Calcutta', 'week' => $office],
    'zone_unknown' => ['enabled' => true, 'timezone' => 'Mars/Olympus_Mons', 'week' => $office],
    'zone_lower_case' => ['enabled' => true, 'timezone' => 'europe/london', 'week' => $office],
    'zone_not_string' => ['enabled' => true, 'timezone' => 4, 'week' => $office],
    'zone_kolkata' => ['enabled' => true, 'timezone' => 'Asia/Kolkata', 'week' => $office],
    'messy' => ['enabled' => true, 'timezone' => 'Asia/Dubai', 'week' => [
        'mon' => [['18:00', '09:00'], ['9:00', '12:00'], ['10:00', '11:00'], ['12:00', '13:00'], ['14:00', '15:00']],
        'tue' => 'all day', 'wed' => [['09:00']], 'thu' => [['09:00', '24:00'], ['00:00', '23:59']], 'funday' => [['09:00', '10:00']],
    ], 'closed_dates' => '2026-12-09', 'closed_note' => 'Closed.'],
];

/** [config, ISO UTC instant, what the case shows] */
$instants = [
    ['dubai', '2026-12-07T04:00:00Z', 'Monday 08:00, before opening'],
    ['dubai', '2026-12-07T06:00:00Z', 'Monday 10:00, open'],
    ['dubai', '2026-12-07T10:00:00Z', 'Monday 14:00, lunch break'],
    ['dubai', '2026-12-07T12:00:00Z', 'Monday 16:00, start is inclusive'],
    ['dubai', '2026-12-07T15:59:59Z', 'Monday 19:59:59, still open'],
    ['dubai', '2026-12-07T16:00:00Z', 'Monday 20:00, end is exclusive'],
    ['dubai', '2026-12-10T15:00:00Z', 'Thursday 19:00: Friday and Saturday closed, Sunday opens'],
    ['dubai', '2026-12-11T08:00:00Z', 'Friday, closed all day'],
    ['dubai', '2026-12-24T15:00:00Z', 'Thursday 19:00 before two closed dates'],
    ['dubai', '2026-12-27T08:00:00Z', 'on a closed date'],
    ['dubai', '2026-12-31T19:59:00Z', 'just before midnight on New Year\'s Eve'],
    ['dubai', '2026-12-31T20:30:00Z', 'just after midnight, New Year\'s Day (a Friday)'],
    ['dubai_holiday', '2026-12-10T15:00:00Z', 'a week of closed dates: the label gets the date'],
    ['dubai_holiday', '2026-12-18T10:00:00Z', 'Friday during the closure'],
    ['dubai_many_closed', '2026-12-30T10:00:00Z', 'more than 10 upcoming closed dates, unsorted, duplicates and invalid ones'],
    ['london', '2026-12-08T05:30:00Z', 'winter, Tuesday 05:30 GMT'],
    ['london', '2026-12-08T09:00:00Z', 'winter, Tuesday 09:00 GMT, open'],
    ['london', '2026-12-08T17:30:00Z', 'winter, Tuesday 17:30, end is exclusive'],
    ['london', '2026-07-15T08:30:00Z', 'summer, Wednesday 09:30 BST, open'],
    ['london', '2026-07-15T16:45:00Z', 'summer, Wednesday 17:45 BST, closed'],
    ['london', '2026-07-17T17:00:00Z', 'summer, Friday 18:00 BST: Saturday opens at 10:00'],
    ['london', '2026-07-18T14:00:00Z', 'summer, Saturday 15:00 BST: Monday next'],
    ['london', '2026-07-19T23:30:00Z', 'Monday 00:30 BST, before opening'],
    ['london_mondays', '2026-03-27T12:00:00Z', 'across the spring change (29 March): still 09:00 local'],
    ['london_mondays', '2026-10-23T12:00:00Z', 'across the autumn change (25 October): still 09:00 local'],
    ['london_sundays', '2026-12-13T18:30:00Z', 'Sunday after closing: next Sunday is 7 days ahead, so the label has the date'],
    ['london_sundays', '2026-12-13T08:59:00Z', 'Sunday before opening'],
    ['london_night', '2026-03-29T00:45:00Z', 'spring gap: 01:30 does not exist, PHP moves it to 02:30 BST (start = end)'],
    ['london_night', '2026-03-29T01:30:00Z', 'spring gap: the empty range is never open'],
    ['london_night', '2026-10-24T23:00:00Z', 'autumn: midnight BST, 01:30 is ambiguous (first, BST, occurrence)'],
    ['london_night', '2026-10-25T00:45:00Z', 'autumn: 01:45 BST, open'],
    ['london_night', '2026-10-25T01:15:00Z', 'autumn: 01:15 GMT (second occurrence): set on a GMT value, 01:30 is GMT, so closed'],
    ['london_night', '2026-10-25T01:45:00Z', 'autumn: 01:45 GMT, open'],
    ['new_york', '2026-12-08T14:00:00Z', 'winter, Tuesday 09:00 EST, open'],
    ['new_york', '2026-12-08T17:30:00Z', 'Tuesday 12:30, lunch'],
    ['new_york', '2026-12-08T22:30:00Z', 'Tuesday 17:30, closed'],
    ['new_york', '2026-12-11T23:00:00Z', 'Friday evening: Monday next'],
    ['new_york', '2026-12-24T23:00:00Z', 'Thursday evening before a closed Friday'],
    ['new_york', '2026-06-10T12:30:00Z', 'summer, Wednesday 08:30 EDT, open'],
    ['new_york', '2026-06-10T11:30:00Z', 'summer, Wednesday 07:30 EDT, closed'],
    ['new_york_night', '2026-03-08T05:00:00Z', 'spring: midnight EST, first range next'],
    ['new_york_night', '2026-03-08T06:20:00Z', 'spring: 01:20 EST, open'],
    ['new_york_night', '2026-03-08T06:50:00Z', 'spring gap: 02:30 does not exist, PHP moves it to 03:30 EDT (start = end)'],
    ['new_york_night', '2026-03-08T07:30:00Z', 'spring: 03:30 EDT, the empty range is never open'],
    ['new_york_night', '2026-11-01T04:00:00Z', 'autumn: midnight EDT'],
    ['new_york_night', '2026-11-01T05:20:00Z', 'autumn: 01:20 EDT (first occurrence), open'],
    ['new_york_night', '2026-11-01T06:10:00Z', 'autumn: 01:10 EST; the day\'s ranges (from midnight EDT) are EDT'],
    ['new_york_night', '2026-11-01T06:20:00Z', 'autumn: 01:20 EST (second occurrence): set on an EST value, the range is EST, so open'],
    ['new_york_night', '2026-11-01T06:50:00Z', 'autumn: 01:50 EST, closed; 02:30 EST next'],
    ['never', '2026-12-07T06:00:00Z', 'no hours at all: nothing within 14 days'],
    ['disabled', '2026-12-07T10:00:00Z', 'hours off: always open'],
    ['enabled_not_true', '2026-12-07T10:00:00Z', 'enabled must be true, not 1'],
    ['zone_link', '2026-12-07T06:00:00Z', 'a backward link PHP does not list falls back to Asia/Dubai'],
    ['zone_unknown', '2026-12-07T06:00:00Z', 'unknown zone falls back to Asia/Dubai'],
    ['zone_lower_case', '2026-12-07T06:00:00Z', 'zone names are case-sensitive'],
    ['zone_not_string', '2026-12-07T06:00:00Z', 'zone that is not a string'],
    ['zone_kolkata', '2026-12-07T06:00:00Z', 'Asia/Kolkata (+05:30)'],
    ['messy', '2026-12-07T06:00:00Z', 'invalid ranges are dropped, at most 2 per day; closed_dates and closed_note as strings'],
    ['messy', '2026-12-09T06:00:00Z', 'closed_dates given as one string'],
    ['messy', '2026-12-10T19:00:00Z', 'Thursday 23:00, last minute range'],
];

$hours = [];
foreach ($instants as [$name, $iso, $what]) {
    $config = round_trip($configs[$name]);
    $at = new DateTimeImmutable($iso);
    $h = new Hours($config);
    $hours[] = [
        'config' => $name,
        'at' => $at->getTimestamp(),
        'at_utc' => $iso,
        'what' => $what,
        'expected' => [
            'status' => $h->status($at),
            'open_now' => $h->openNow($at),
            'today' => $h->today($at),
            'next_open_label' => ['en' => $h->nextOpenLabel('en', $at), 'ar' => $h->nextOpenLabel('ar', $at)],
            'prompt_line' => $h->promptLine($at),
        ],
    ];
}

// --- validateWeek ------------------------------------------------------------------------------
$weeks = [
    'valid, sorted, missing days closed' => ['mon' => [['16:00', '20:00'], ['09:00', '13:00']], 'tue' => [['09:00', '18:00']]],
    'every day' => $office,
    'empty week' => [],
    'empty days' => ['mon' => [], 'sun' => []],
    'touching ranges' => ['wed' => [['09:00', '12:00'], ['12:00', '18:00']]],
    'whole day' => ['sat' => [['00:00', '23:59']]],
    'overnight' => ['fri' => [['22:00', '02:00']]],
    'zero length' => ['fri' => [['09:00', '09:00']]],
    'overlapping' => ['mon' => [['09:00', '13:00'], ['12:00', '18:00']]],
    'overlapping, given in reverse' => ['mon' => [['12:00', '18:00'], ['09:00', '13:00']]],
    'second range bad' => ['tue' => [['09:00', '12:00'], ['13:00', '25:00']]],
    'H:MM' => ['mon' => [['9:00', '13:00']]],
    '24:00' => ['mon' => [['09:00', '24:00']]],
    'minutes 60' => ['mon' => [['09:60', '10:00']]],
    'seconds' => ['mon' => [['09:00:00', '10:00:00']]],
    'numbers as times' => ['mon' => [[900, 1300]]],
    'one time only' => ['mon' => [['09:00']]],
    'three times' => ['mon' => [['09:00', '10:00', '11:00']]],
    'range as object' => ['mon' => [['from' => '09:00', 'to' => '10:00']]],
    'range as string' => ['mon' => ['09:00-10:00']],
    'three ranges' => ['mon' => [['09:00', '10:00'], ['11:00', '12:00'], ['13:00', '14:00']]],
    'ranges as object' => ['mon' => ['a' => ['09:00', '10:00']]],
    'day as string' => ['mon' => '09:00-18:00'],
    'day as null' => ['mon' => null],
    'unknown day' => ['funday' => []],
    'capitalised day' => ['Mon' => [['09:00', '10:00']]],
    'unknown day after a valid one' => ['mon' => [['09:00', '10:00']], 'monday' => []],
    'error in a later day' => ['mon' => [['09:00', '10:00']], 'thu' => [['10:00', '09:00']]],
    'list, not days' => [['09:00', '10:00']],
    'string' => '09:00-18:00',
    'null' => null,
    'a number' => 7,
    'trailing newline accepted by PCRE $' => ['mon' => [["09:00\n", '10:00']]],
];
$validate = [];
foreach ($weeks as $name => $input) {
    $input = round_trip($input);
    $error = null;
    $where = null;
    $week = Hours::validateWeek($input, $error, $where);
    $validate[] = ['name' => $name, 'input' => $input, 'week' => $week, 'error' => $error, 'where' => $where];
}

// --- normaliseWeek -----------------------------------------------------------------------------
$stored = [
    'valid' => $office,
    'missing days' => ['tue' => [['09:00', '18:00']]],
    'empty' => [],
    'not an array' => 'closed',
    'null' => null,
    'a list' => [['09:00', '10:00']],
    'invalid ranges dropped, first 2 valid kept, order kept' => ['mon' => [['18:00', '09:00'], ['14:00', '15:00'], ['9:00', '10:00'], ['08:00', '09:00'], ['10:00', '11:00']]],
    'overlap is not checked' => ['mon' => [['09:00', '13:00'], ['12:00', '18:00']]],
    'extra items in a range ignored' => ['mon' => [['09:00', '10:00', 'x']]],
    'range as object with 0 and 1' => ['mon' => [['0' => '09:00', '1' => '10:00']]],
    'range as object without 0 and 1' => ['mon' => [['from' => '09:00', 'to' => '10:00']]],
    'ranges as object' => ['mon' => ['a' => ['09:00', '10:00'], 'b' => ['11:00', '12:00']]],
    'null times' => ['mon' => [[null, '10:00'], ['09:00', null]]],
    'day as string' => ['mon' => '09:00-18:00'],
    'unknown days ignored' => ['funday' => [['09:00', '10:00']], 'sun' => [['10:00', '11:00']]],
    'trailing newline' => ['mon' => [["09:00\n", '10:00']]],
];
$normalise = [];
foreach ($stored as $name => $input) {
    $input = round_trip($input);
    $normalise[] = ['name' => $name, 'input' => $input, 'expected' => Hours::normaliseWeek($input)];
}

// --- validDate and validZone -------------------------------------------------------------------
$dates = [
    '2026-12-09', '2026-02-28', '2026-02-29', '2028-02-29', '2100-02-29', '2000-02-29', '2026-04-31', '2026-12-31',
    '2026-13-01', '2026-00-10', '2026-01-00', '0000-01-01', '0001-01-01', '9999-12-31', '2026-1-09', '26-12-09',
    '2026/12/09', '2026-12-09 ', ' 2026-12-09', "2026-12-09\n", "2026-12-09\n\n", '2026-12-09T00:00', '', 'today', '٢٠٢٦-١٢-٠٩',
];
$validDate = array_map(static fn (string $d) => ['input' => $d, 'valid' => Hours::validDate($d)], $dates);

$zones = [
    'Asia/Dubai', 'Europe/London', 'America/New_York', 'Asia/Kolkata', 'Asia/Calcutta', 'Europe/Kyiv', 'Europe/Kiev',
    'UTC', 'Etc/UTC', 'GMT', 'US/Eastern', 'asia/dubai', 'Asia/Dubai ', 'Mars/Olympus_Mons', '', '+04:00',
];
$validZone = array_map(static fn (string $z) => ['input' => $z, 'valid' => Hours::validZone($z)], $zones);

$data = [
    '$comment' => 'Generated by tools/fixtures/hours.php from the PHP core\'s Support\\Hours (spec/v0.3.md 12.3, 21.5). Do not edit by hand. '
        . '"hours": config name + instant ("at", Unix seconds; "at_utc" is the same instant) => the results of status(), openNow(), today(), nextOpenLabel() in en and ar, and promptLine(). '
        . '"validate_week": input => validateWeek() (week or null, error, where). "valid_zone" uses spec/timezones.json.',
    'configs' => round_trip($configs),
    'hours' => $hours,
    'validate_week' => $validate,
    'normalise_week' => $normalise,
    'valid_date' => $validDate,
    'valid_zone' => $validZone,
];

$json = json_encode($data, JSON_FLAGS) . "\n";
if (in_array('--stdout', $argv, true)) {
    echo $json;
} else {
    file_put_contents(dirname(__DIR__, 2) . '/spec/fixtures/hours.json', $json);
    echo "Wrote spec/fixtures/hours.json\n";
}

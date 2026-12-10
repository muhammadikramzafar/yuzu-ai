<?php

declare(strict_types=1);

namespace Yuzu\Support;

use DateTimeImmutable;
use DateTimeZone;

/**
 * Working hours: open now?, today's hours and the next opening, in the business's time zone.
 * Times are built per calendar day with DateTimeImmutable in that zone, so DST changes are
 * handled by PHP. Disabled hours mean "always open".
 */
final class Hours
{
    public const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    private const SEARCH_DAYS = 14;
    private const DAY_NAMES = [
        'en' => ['mon' => 'Mon', 'tue' => 'Tue', 'wed' => 'Wed', 'thu' => 'Thu', 'fri' => 'Fri', 'sat' => 'Sat', 'sun' => 'Sun'],
        'ar' => ['mon' => 'الاثنين', 'tue' => 'الثلاثاء', 'wed' => 'الأربعاء', 'thu' => 'الخميس', 'fri' => 'الجمعة', 'sat' => 'السبت', 'sun' => 'الأحد'],
    ];

    private bool $enabled;
    private DateTimeZone $zone;
    /** @var array<string, list<array{0: string, 1: string}>> */
    private array $week;
    /** @var array<string, true> */
    private array $closed;
    /** @var array{en: string, ar: string} */
    private array $note;

    /** @param array<string, mixed> $config the "hours" settings group */
    public function __construct(array $config)
    {
        $this->enabled = ($config['enabled'] ?? false) === true;
        $tz = is_string($config['timezone'] ?? null) ? $config['timezone'] : 'Asia/Dubai';
        $this->zone = self::validZone($tz) ? new DateTimeZone($tz) : new DateTimeZone('Asia/Dubai');
        $this->week = self::normaliseWeek($config['week'] ?? []);
        $this->closed = [];
        foreach ((array) ($config['closed_dates'] ?? []) as $d) {
            if (is_string($d) && self::validDate($d)) {
                $this->closed[$d] = true;
            }
        }
        $note = (array) ($config['closed_note'] ?? []);
        $this->note = ['en' => is_string($note['en'] ?? null) ? $note['en'] : '', 'ar' => is_string($note['ar'] ?? null) ? $note['ar'] : ''];
    }

    public function enabled(): bool
    {
        return $this->enabled;
    }

    public function timezone(): string
    {
        return $this->zone->getName();
    }

    public function openNow(?DateTimeImmutable $now = null): bool
    {
        if (!$this->enabled) {
            return true;
        }
        $now = $this->local($now);
        foreach ($this->ranges($now) as [$start, $end]) {
            if ($now >= $start && $now < $end) {
                return true;
            }
        }
        return false;
    }

    /** Today's hours as "09:00–18:00" or "09:00–13:00, 16:00–20:00"; "" when closed today (or hours are off). */
    public function today(?DateTimeImmutable $now = null): string
    {
        if (!$this->enabled) {
            return '';
        }
        $now = $this->local($now);
        if (isset($this->closed[$now->format('Y-m-d')])) {
            return '';
        }
        return self::label($this->week[self::day($now)]);
    }

    /** Start of the next opening after $now, within 14 days; null when open now, off, or never. */
    public function nextOpen(?DateTimeImmutable $now = null): ?DateTimeImmutable
    {
        if (!$this->enabled || $this->openNow($now)) {
            return null;
        }
        $now = $this->local($now);
        $day = $now->setTime(0, 0);
        for ($i = 0; $i <= self::SEARCH_DAYS; $i++) {
            foreach ($this->ranges($day) as [$start]) {
                if ($start > $now) {
                    return $start;
                }
            }
            $day = $day->modify('+1 day')->setTime(0, 0);
        }
        return null;
    }

    /**
     * For GET /config.
     *
     * @return array{enabled: bool, open_now: bool, today: string, next_open: ?string, timezone: string, closed_note: array{en: string, ar: string}}
     */
    public function status(?DateTimeImmutable $now = null): array
    {
        $next = $this->nextOpen($now);
        return [
            'enabled' => $this->enabled,
            'open_now' => $this->openNow($now),
            'today' => $this->today($now),
            'next_open' => $next?->format(DATE_ATOM),
            'timezone' => $this->zone->getName(),
            'closed_note' => $this->note,
        ];
    }

    /** "Sun 9:00" (or "Sun 20 Dec 9:00" a week or more ahead), in the visitor's language. */
    public function nextOpenLabel(string $lang, ?DateTimeImmutable $now = null): ?string
    {
        $next = $this->nextOpen($now);
        if ($next === null) {
            return null;
        }
        $lang = $lang === 'ar' ? 'ar' : 'en';
        $name = self::DAY_NAMES[$lang][self::day($next)];
        $soon = (int) $this->local($now)->setTime(0, 0)->diff($next->setTime(0, 0))->days < 7;
        $date = $soon ? '' : ' ' . $next->format('j') . ' ' . ($lang === 'ar' ? self::arabicMonth((int) $next->format('n')) : $next->format('M'));
        return $name . $date . ' ' . $next->format('G:i');
    }

    /** One line for the system prompt; "" when hours are off. */
    public function promptLine(?DateTimeImmutable $now = null): string
    {
        if (!$this->enabled) {
            return '';
        }
        $now = $this->local($now);
        $parts = [];
        $run = [];
        $flush = function () use (&$parts, &$run): void {
            if ($run === []) {
                return;
            }
            $label = self::label($this->week[$run[0]]);
            $days = count($run) > 2 ? self::DAY_NAMES['en'][$run[0]] . '–' . self::DAY_NAMES['en'][end($run)]
                : implode(', ', array_map(static fn (string $d) => self::DAY_NAMES['en'][$d], $run));
            $parts[] = $days . ' ' . ($label !== '' ? $label : 'closed');
            $run = [];
        };
        foreach (self::DAYS as $d) {
            if ($run !== [] && $this->week[$run[0]] !== $this->week[$d]) {
                $flush();
            }
            $run[] = $d;
        }
        $flush();

        $line = 'Opening hours (' . $this->zone->getName() . ' time): ' . implode('; ', $parts) . '.';
        $today = $now->format('Y-m-d');
        $upcoming = array_values(array_filter(array_keys($this->closed), static fn (string $d) => $d >= $today));
        sort($upcoming);
        if ($upcoming !== []) {
            $line .= ' Also closed on ' . implode(', ', array_slice($upcoming, 0, 10)) . '.';
        }
        if ($this->openNow($now)) {
            $line .= ' Right now: open.';
        } else {
            $next = $this->nextOpen($now);
            $line .= ' Right now: closed' . ($next !== null ? ', opens ' . self::DAY_NAMES['en'][self::day($next)] . ' ' . $next->format('j M G:i') : '') . '.';
        }
        $note = trim($this->note['en']);
        return $note !== '' ? $line . ' ' . $note : $line;
    }

    // ------------------------------------------------------------------ validation helpers

    public static function validZone(string $tz): bool
    {
        static $zones = null;
        $zones ??= array_flip(DateTimeZone::listIdentifiers());
        return isset($zones[$tz]);
    }

    public static function validDate(string $d): bool
    {
        return (bool) preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $d, $m) && checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
    }

    /**
     * Checks a week from the admin: day => up to 2 [start, end] ranges, HH:MM, start < end,
     * not overlapping. Missing days are closed. Returns null and sets $error when invalid;
     * $where is then "<day>" or "<day>.<n>" (the range at fault), or "" for the whole week.
     *
     * @return array<string, list<array{0: string, 1: string}>>|null
     */
    public static function validateWeek(mixed $week, ?string &$error = null, ?string &$where = null): ?array
    {
        $where = '';
        if (!is_array($week) || ($week !== [] && array_is_list($week))) {
            $error = 'Enter the hours for each day.';
            return null;
        }
        $out = [];
        foreach ($week as $day => $ranges) {
            $where = (string) $day;
            if (!in_array($day, self::DAYS, true)) {
                $error = 'Unknown day: use mon to sun.';
                return null;
            }
            if (!is_array($ranges) || ($ranges !== [] && !array_is_list($ranges)) || count($ranges) > 2) {
                $error = 'Each day has at most 2 time ranges.';
                return null;
            }
            $clean = [];
            foreach ($ranges as $n => $r) {
                $where = $day . '.' . $n;
                if (!is_array($r) || count($r) !== 2 || !array_is_list($r) || !self::validTime($r[0]) || !self::validTime($r[1])) {
                    $error = 'Times look like 09:00 (24-hour clock).';
                    return null;
                }
                if ($r[0] >= $r[1]) {
                    $error = 'Each range must end after it starts, on the same day.';
                    return null;
                }
                $clean[] = [$r[0], $r[1]];
            }
            usort($clean, static fn (array $a, array $b) => $a[0] <=> $b[0]);
            if (count($clean) === 2 && $clean[1][0] < $clean[0][1]) {
                $where = $day . '.1';
                $error = 'The two ranges of a day must not overlap.';
                return null;
            }
            $out[$day] = $clean;
        }
        $full = [];
        foreach (self::DAYS as $d) {
            $full[$d] = $out[$d] ?? [];
        }
        return $full;
    }

    /** A stored week made safe for use: valid ranges only, all 7 days. @return array<string, list<array{0: string, 1: string}>> */
    public static function normaliseWeek(mixed $week): array
    {
        $out = [];
        foreach (self::DAYS as $d) {
            $out[$d] = [];
            foreach (is_array($week) && is_array($week[$d] ?? null) ? $week[$d] : [] as $r) {
                if (is_array($r) && isset($r[0], $r[1]) && self::validTime($r[0]) && self::validTime($r[1]) && $r[0] < $r[1] && count($out[$d]) < 2) {
                    $out[$d][] = [$r[0], $r[1]];
                }
            }
        }
        return $out;
    }

    private static function validTime(mixed $t): bool
    {
        return is_string($t) && (bool) preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $t);
    }

    // ------------------------------------------------------------------ internals

    private function local(?DateTimeImmutable $now): DateTimeImmutable
    {
        return ($now ?? new DateTimeImmutable('now'))->setTimezone($this->zone);
    }

    /** Opening ranges of $day's calendar date as local date-times. @return list<array{0: DateTimeImmutable, 1: DateTimeImmutable}> */
    private function ranges(DateTimeImmutable $day): array
    {
        if (isset($this->closed[$day->format('Y-m-d')])) {
            return [];
        }
        $out = [];
        foreach ($this->week[self::day($day)] as [$from, $to]) {
            [$fh, $fm] = array_map('intval', explode(':', $from));
            [$th, $tm] = array_map('intval', explode(':', $to));
            $out[] = [$day->setTime($fh, $fm), $day->setTime($th, $tm)];
        }
        return $out;
    }

    private static function day(DateTimeImmutable $t): string
    {
        return self::DAYS[(int) $t->format('N') - 1];
    }

    /** @param list<array{0: string, 1: string}> $ranges */
    private static function label(array $ranges): string
    {
        return implode(', ', array_map(static fn (array $r) => $r[0] . '–' . $r[1], $ranges));
    }

    private static function arabicMonth(int $n): string
    {
        return ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'][$n - 1];
    }
}

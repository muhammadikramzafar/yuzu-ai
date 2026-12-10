<?php

declare(strict_types=1);

namespace Yuzu\Leads;

/**
 * Phone numbers as visitors type them, turned into E.164 ("+971501234567").
 * Local UAE formats (050 123 4567, 50 123 4567, 04 123 4567) get +971; "00" becomes "+".
 * UAE mobiles must be +9715[0-8] and 7 more digits; UAE landlines +971[2-9] and 7 more.
 */
final class Phone
{
    /** E.164 form, or null when it is not a usable number. */
    public static function normalise(string $input): ?string
    {
        $s = strtr(trim($input), [
            '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4', '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9',
            '۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4', '۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9',
            '＋' => '+',
        ]);
        if ($s === '' || strlen($s) > 40) {
            return null;
        }
        // Spaces (incl. no-break), dashes, dots, slashes and brackets are formatting only
        $s = (string) preg_replace('/[\s\x{00A0}\x{2000}-\x{200F}\-\x{2010}-\x{2015}.\/()\[\]]+/u', '', $s);
        if (!preg_match('/^\+?\d+$/', $s)) {
            return null;
        }

        if (str_starts_with($s, '00')) {
            $s = '+' . substr($s, 2);
        } elseif (!str_starts_with($s, '+')) {
            if (preg_match('/^0(5\d{8})$/', $s, $m) || preg_match('/^0([2-9]\d{7})$/', $s, $m) || preg_match('/^(5\d{8})$/', $s, $m)) {
                $s = '+971' . $m[1];
            } elseif (preg_match('/^[1-9]\d{9,14}$/', $s)) {
                $s = '+' . $s; // full international number typed without "+" (971501234567)
            } else {
                return null;
            }
        }

        if (!preg_match('/^\+[1-9]\d{7,14}$/', $s)) {
            return null;
        }
        if (str_starts_with($s, '+971')) {
            $national = substr($s, 4);
            if ($national !== '' && $national[0] === '5') {
                return preg_match('/^5[0-8]\d{7}$/', $national) ? $s : null;
            }
            return preg_match('/^[2-9]\d{7}$/', $national) ? $s : null;
        }
        return $s;
    }
}

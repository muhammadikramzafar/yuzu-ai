<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

/**
 * Turns text into search terms, the same way for pages and questions:
 * lower case, Arabic spelling variants unified, stop words removed, and a light
 * stemmer for English and Arabic so "villas" finds "villa" and "الفلل" finds "فلل".
 */
final class Tokens
{
    private const STOP = [
        // English
        'the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'from', 'is', 'are', 'was',
        'were', 'be', 'been', 'do', 'does', 'did', 'you', 'your', 'yours', 'i', 'me', 'my', 'we', 'our', 'us', 'they',
        'their', 'what', 'which', 'who', 'whom', 'how', 'when', 'where', 'why', 'can', 'could', 'will', 'would',
        'should', 'with', 'about', 'have', 'has', 'had', 'it', 'its', 'this', 'that', 'these', 'those', 'there',
        'here', 'as', 'if', 'so', 'not', 'no', 'any', 'some', 'all', 'please', 'tell', 'know', 'want', 'need',
        'get', 'got', 'hi', 'hello', 'thanks', 'thank', 'also', 'just', 'than', 'then', 'into', 'more', 'most',
        // Arabic (already normalised: ا for أ/إ/آ, ه for ة, ي for ى)
        'في', 'من', 'علي', 'الي', 'عن', 'ما', 'ماذا', 'هل', 'هي', 'هو', 'و', 'او', 'كيف', 'مع', 'لكم', 'عندكم',
        'انا', 'نحن', 'انت', 'انتم', 'هذا', 'هذه', 'ذلك', 'تلك', 'التي', 'الذي', 'الذين', 'كان', 'كانت', 'يكون',
        'لا', 'لم', 'لن', 'ان', 'قد', 'كل', 'بعض', 'اي', 'اين', 'متي', 'لماذا', 'كم', 'ثم', 'او', 'بين', 'عند',
        'لدي', 'لديكم', 'لديك', 'ممكن', 'اريد', 'ابي', 'ابغي', 'شو', 'وش', 'ايش', 'لو', 'يا', 'مرحبا', 'شكرا',
    ];

    /** Unique terms of a text. @return list<string> */
    public static function of(string $text): array
    {
        // array keys like "2026" become ints in PHP: turn them back into strings
        return array_map('strval', array_keys(self::terms($text)));
    }

    /** Terms with their counts (for indexing). @return array<string, int> */
    public static function terms(string $text): array
    {
        $text = mb_strtolower(self::normaliseArabic($text));
        $parts = preg_split('/[^\p{L}\p{N}]+/u', $text, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        static $stop = null;
        $stop ??= array_flip(self::STOP);
        $out = [];
        foreach ($parts as $w) {
            if (isset($stop[$w])) {
                continue;
            }
            $w = self::stem($w);
            if (mb_strlen($w) < 2 || isset($stop[$w]) || mb_strlen($w) > 64) {
                continue;
            }
            $out[$w] = ($out[$w] ?? 0) + 1;
        }
        return $out;
    }

    public static function stem(string $w): string
    {
        if (preg_match('/\p{Arabic}/u', $w)) {
            return self::stemArabic($w);
        }
        if (!preg_match('/^[a-z]+$/', $w)) {
            return $w; // numbers, mixed, other scripts: as is
        }
        $len = strlen($w);
        if ($len > 4 && str_ends_with($w, 'ies')) {
            return substr($w, 0, -3) . 'y';
        }
        if ($len > 4 && preg_match('/(ss|x|ch|sh)es$/', $w)) {
            return substr($w, 0, -2);
        }
        if ($len > 3 && str_ends_with($w, 's') && !str_ends_with($w, 'ss') && !str_ends_with($w, 'us') && !str_ends_with($w, 'is')) {
            return substr($w, 0, -1);
        }
        if ($len > 5 && str_ends_with($w, 'ing')) {
            return substr($w, 0, -3);
        }
        if ($len > 4 && str_ends_with($w, 'ed') && !str_ends_with($w, 'eed')) {
            return substr($w, 0, -2);
        }
        return $w;
    }

    /** Light Arabic stemming: common prefixes (و، ال، بال، لل...) and suffixes (ات، ون، ين، ها...). */
    private static function stemArabic(string $w): string
    {
        $len = static fn (string $s) => mb_strlen($s);
        if ($len($w) > 3 && str_starts_with($w, 'و')) {
            $w = mb_substr($w, 1);
        }
        foreach (['وال', 'بال', 'كال', 'فال', 'لل', 'ال'] as $prefix) {
            if (str_starts_with($w, $prefix) && $len($w) - $len($prefix) >= 2) {
                $w = mb_substr($w, $len($prefix));
                break;
            }
        }
        foreach (['ها', 'ان', 'ات', 'ون', 'ين', 'يه', 'كم', 'هم', 'نا', 'ه', 'ي'] as $suffix) {
            if (str_ends_with($w, $suffix) && $len($w) - $len($suffix) >= 2) {
                $w = mb_substr($w, 0, $len($w) - $len($suffix));
                break;
            }
        }
        return $w;
    }

    /**
     * Arabic spelling variants that mean the same word: alef forms, ta marbuta,
     * alef maqsura, hamza seats, tatweel and diacritics; Arabic-Indic digits to 0-9.
     */
    public static function normaliseArabic(string $text): string
    {
        $text = (string) preg_replace('/[\x{064B}-\x{065F}\x{0670}\x{0640}]/u', '', $text);
        return strtr($text, [
            'أ' => 'ا', 'إ' => 'ا', 'آ' => 'ا', 'ٱ' => 'ا', 'ة' => 'ه', 'ى' => 'ي', 'ؤ' => 'و', 'ئ' => 'ي',
            '٠' => '0', '١' => '1', '٢' => '2', '٣' => '3', '٤' => '4', '٥' => '5', '٦' => '6', '٧' => '7', '٨' => '8', '٩' => '9',
            '۰' => '0', '۱' => '1', '۲' => '2', '۳' => '3', '۴' => '4', '۵' => '5', '۶' => '6', '۷' => '7', '۸' => '8', '۹' => '9',
        ]);
    }

    /** Share of the question's terms found in the text (0..1). @param list<string> $query @param list<string> $text */
    public static function overlap(array $query, array $text): float
    {
        if ($query === [] || $text === []) {
            return 0.0;
        }
        $set = array_flip($text);
        $hits = 0;
        foreach ($query as $w) {
            if (isset($set[$w])) {
                $hits++;
            }
        }
        return $hits / count($query);
    }
}

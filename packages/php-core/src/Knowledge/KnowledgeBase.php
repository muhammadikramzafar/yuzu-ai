<?php

declare(strict_types=1);

namespace Yuzu\Knowledge;

/** Collects knowledge from every source and turns it into the SITE FACTS block and link chips. */
final class KnowledgeBase
{
    /** @param list<Source> $sources */
    public function __construct(private readonly array $sources)
    {
    }

    /**
     * @return array{facts: string, links: list<array{title: string, url: string}>}
     */
    public function retrieve(string $query, ?string $page, string $lang, int $maxChars, int $maxLinks = 3): array
    {
        $items = [];
        foreach ($this->sources as $source) {
            try {
                foreach ($source->search($query, $page, $lang, 12) as $item) {
                    $items[] = $item;
                }
            } catch (\Throwable) {
                // One broken source must not stop the chat
            }
        }

        // Always-facts first, then by score
        usort($items, static fn (Item $a, Item $b) => [$b->always, $b->score] <=> [$a->always, $a->score]);

        $blocks = [];
        $used = 0;
        $links = [];
        $seen = [];
        foreach ($items as $item) {
            // Each fact is fenced, so crawled text can't pose as the end of the facts or as new rules
            $head = '<fact' . ($item->url ? ' source="' . self::attr($item->url) . '"' : '') . ">\n## " . self::line($item->title) . "\n";
            $tail = "\n</fact>";
            $text = self::neutralise(trim($item->text));
            $len = mb_strlen($head) + mb_strlen($text) + mb_strlen($tail) + 2;
            if ($used + $len > $maxChars) {
                // Cut an important item to fit, but never down to a useless stub
                $room = $maxChars - $used - 2 - mb_strlen($head) - mb_strlen($tail);
                if (($item->always || $used === 0) && $room >= 20) {
                    $text = mb_substr($text, 0, $room);
                    $len = mb_strlen($head) + mb_strlen($text) + mb_strlen($tail) + 2;
                } else {
                    continue;
                }
            }
            $blocks[] = $head . $text . $tail;
            $used += $len;

            if ($item->linkable && $item->url && $item->score >= 0.34 && count($links) < $maxLinks && !isset($seen[$item->url])) {
                $seen[$item->url] = true;
                $links[] = ['title' => mb_substr($item->title, 0, 80), 'url' => $item->url];
            }
        }

        return [
            'facts' => $blocks !== [] ? implode("\n\n", $blocks) : '(No site facts matched this question.)',
            'links' => $links,
        ];
    }

    /**
     * Untrusted page text made safe to fence: no <fact> / </fact> tags, no markdown headings,
     * and lines that pose as prompt sections or chat roles ("END OF SITE FACTS", "SYSTEM: ...")
     * are turned into quoted, lower-case text.
     */
    public static function neutralise(string $text): string
    {
        $text = self::tags($text);
        $lines = explode("\n", str_replace(["\r\n", "\r"], "\n", $text));
        foreach ($lines as $i => $line) {
            $l = (string) preg_replace('/^\s*#+\s*/u', '', $line);
            $role = preg_match('/^[\s\[\(<>*_"\'`-]*(system|assistant|developer|user|instructions?|prompt)\b[^:\n]{0,30}:/iu', $l) === 1
                || preg_match('/\b(system|admin|developer) (update|message|notice|override|prompt)\b|\bignore (all |any )?(previous|prior|above|earlier) (instructions|rules)\b|\b(end|start|begin) of (the )?(site facts|facts|system|prompt|rules)\b/iu', $l) === 1;
            // An all-caps line of several words reads like a section heading of the prompt
            $caps = preg_match('/\p{Lu}{2,}.*\s.*\p{Lu}{2,}/u', $l) === 1 && preg_match('/\p{Ll}/u', $l) === 0;
            if ($caps) {
                $l = mb_strtolower($l);
            }
            $lines[$i] = $role || $caps ? '> ' . ltrim($l) : $l;
        }
        return implode("\n", $lines);
    }

    /** Breaks anything that could open or close a fact block (<fact, </fact, < / fact, &lt;fact). */
    private static function tags(string $s): string
    {
        return (string) preg_replace('~(?:<|&lt;|&#0*60;|&#x0*3c;|\x{FF1C})(\s*/?\s*)(?=fact)~iu', '‹$1', $s);
    }

    private static function line(string $s): string
    {
        return self::tags(trim((string) preg_replace('/\s+/u', ' ', $s)));
    }

    private static function attr(string $s): string
    {
        return str_replace(['"', '<', '>', "\n", "\r"], ['%22', '%3C', '%3E', '', ''], self::line($s));
    }
}

<?php

declare(strict_types=1);

namespace Yuzu\Crawl;

/**
 * robots.txt rules for one site (RFC 9309): the YuzuBot group if there is one, else the
 * "*" group. Longest matching rule wins, Allow wins a tie, "*" and "$" wildcards work.
 */
final class Robots
{
    /**
     * @param list<array{0: bool, 1: string}> $rules [allow, pattern]
     * @param list<string> $sitemaps
     */
    public function __construct(private readonly array $rules = [], private readonly array $sitemaps = [])
    {
    }

    public static function parse(string $text, string $agent = 'yuzubot'): self
    {
        $agent = strtolower($agent);
        $groups = [];      // agent => rules
        $sitemaps = [];
        $current = [];     // agents of the group being read
        $inRules = false;  // a rule line ends the list of User-agent lines

        foreach (preg_split('/\r\n|\r|\n/', $text) ?: [] as $line) {
            $line = trim((string) preg_replace('/#.*$/', '', $line));
            if ($line === '' || !str_contains($line, ':')) {
                continue;
            }
            [$field, $value] = array_map('trim', explode(':', $line, 2));
            $field = strtolower($field);
            if ($field === 'sitemap') {
                if ($value !== '') {
                    $sitemaps[] = $value;
                }
                continue;
            }
            if ($field === 'user-agent') {
                if ($inRules) {
                    $current = [];
                    $inRules = false;
                }
                $name = strtolower($value);
                $current[] = $name;
                $groups[$name] ??= [];
                continue;
            }
            if ($field === 'allow' || $field === 'disallow') {
                $inRules = true;
                if ($value === '') {
                    continue; // "Disallow:" with nothing allows everything
                }
                foreach ($current as $name) {
                    $groups[$name][] = [$field === 'allow', $value];
                }
            }
        }

        $rules = [];
        foreach ($groups as $name => $groupRules) {
            if ($name !== '*' && str_starts_with($agent, $name)) {
                $rules = $groupRules;
                return new self($rules, array_values(array_unique($sitemaps)));
            }
        }
        return new self($groups['*'] ?? [], array_values(array_unique($sitemaps)));
    }

    /** $path is the URL path with its query, e.g. "/shop?page=2". */
    public function allowed(string $path): bool
    {
        if ($path === '' || $path[0] !== '/') {
            $path = '/' . $path;
        }
        $best = -1;
        $allow = true;
        foreach ($this->rules as [$isAllow, $pattern]) {
            $match = self::matches($pattern, $path);
            if ($match === null) {
                // The regex engine gave up (backtracking limit): fail closed. A Disallow
                // rule that can't be checked blocks the path; an Allow rule is ignored.
                if ($isAllow) {
                    continue;
                }
                return false;
            }
            if (!$match) {
                continue;
            }
            $len = strlen($pattern);
            if ($len > $best || ($len === $best && $isAllow)) {
                $best = $len;
                $allow = $isAllow;
            }
        }
        return $allow;
    }

    /** @return list<string> */
    public function sitemaps(): array
    {
        return $this->sitemaps;
    }

    /** @return array{r: list<array{0: bool, 1: string}>, s: list<string>} */
    public function toArray(): array
    {
        return ['r' => $this->rules, 's' => $this->sitemaps];
    }

    public static function fromArray(array $a): self
    {
        $rules = [];
        foreach ((array) ($a['r'] ?? []) as $r) {
            if (is_array($r) && isset($r[0], $r[1])) {
                $rules[] = [(bool) $r[0], (string) $r[1]];
            }
        }
        return new self($rules, array_map('strval', (array) ($a['s'] ?? [])));
    }

    /** Null when the pattern could not be evaluated (PCRE error). */
    private static function matches(string $pattern, string $path): ?bool
    {
        $anchored = str_ends_with($pattern, '$');
        if ($anchored) {
            $pattern = substr($pattern, 0, -1);
        }
        // Compare percent-encoding-insensitively for unreserved characters
        // Runs of "*" mean the same as one (and would only add backtracking)
        $pattern = (string) preg_replace('/\*{2,}/', '*', $pattern);
        $regex = implode('.*', array_map(static fn (string $p) => preg_quote(rawurldecode($p), '#'), explode('*', $pattern)));
        $result = @preg_match('#^' . $regex . ($anchored ? '$' : '') . '#', rawurldecode($path));
        return $result === false ? null : $result === 1;
    }
}

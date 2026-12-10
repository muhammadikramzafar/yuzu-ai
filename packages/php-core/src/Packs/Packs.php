<?php

declare(strict_types=1);

namespace Yuzu\Packs;

/**
 * Business-type packs (copies of spec/packs/*.json): extra prompt rules, starter questions,
 * lead form fields and search synonyms. Files are read once per directory and normalised,
 * so a malformed entry is dropped instead of breaking the chat.
 */
final class Packs
{
    public const DEFAULT = 'general';
    private const MAX_LEAD_FIELDS = 6;

    /** @var array<string, array<string, array<string, mixed>>> directory => id => pack */
    private static array $cache = [];

    private string $dir;

    public function __construct(?string $dir = null)
    {
        $this->dir = rtrim($dir ?? dirname(__DIR__, 2) . '/resources/packs', '/\\');
    }

    /** @return array<string, array<string, mixed>> id => pack, sorted with "general" first */
    public function all(): array
    {
        if (isset(self::$cache[$this->dir])) {
            return self::$cache[$this->dir];
        }
        $packs = [];
        foreach (glob($this->dir . '/*.json') ?: [] as $file) {
            $raw = file_get_contents($file);
            $data = $raw !== false ? json_decode($raw, true) : null;
            if (!is_array($data)) {
                continue;
            }
            $pack = self::normalise($data);
            if ($pack !== null && $pack['id'] === basename($file, '.json')) {
                $packs[$pack['id']] = $pack;
            }
        }
        if (!isset($packs[self::DEFAULT])) {
            $packs[self::DEFAULT] = self::normalise(['id' => self::DEFAULT, 'label' => ['en' => 'General', 'ar' => 'عام']]);
        }
        uksort($packs, static fn (string $a, string $b) => [$a !== self::DEFAULT, $a] <=> [$b !== self::DEFAULT, $b]);
        return self::$cache[$this->dir] = $packs;
    }

    /** @return list<string> */
    public function ids(): array
    {
        return array_keys($this->all());
    }

    public function has(string $id): bool
    {
        return isset($this->all()[$id]);
    }

    /** The pack, or the general one when $id is unknown. @return array<string, mixed> */
    public function get(string $id): array
    {
        $all = $this->all();
        return $all[$id] ?? $all[self::DEFAULT];
    }

    /**
     * @param array<string, mixed> $d
     * @return array{id: string, label: array{en: string, ar: string}, topics: string, prompt: string,
     *   starters: array{en: list<string>, ar: list<string>}, lead_fields: list<array<string, mixed>>, synonyms: list<list<string>>}|null
     */
    public static function normalise(array $d): ?array
    {
        $id = $d['id'] ?? null;
        if (!is_string($id) || !preg_match('/^[a-z_]{1,32}$/', $id)) {
            return null;
        }
        $starters = ['en' => [], 'ar' => []];
        foreach (['en', 'ar'] as $lang) {
            foreach ((array) ($d['starters'][$lang] ?? []) as $s) {
                if (is_string($s) && trim($s) !== '' && mb_strlen($s) <= 80 && count($starters[$lang]) < 4) {
                    $starters[$lang][] = trim($s);
                }
            }
        }
        $fields = [];
        $seen = ['name' => true, 'phone' => true, 'email' => true, 'message' => true];
        foreach ((array) ($d['lead_fields'] ?? []) as $f) {
            $field = is_array($f) ? self::field($f) : null;
            if ($field !== null && !isset($seen[$field['id']]) && count($fields) < self::MAX_LEAD_FIELDS) {
                $seen[$field['id']] = true;
                $fields[] = $field;
            }
        }
        $synonyms = [];
        foreach ((array) ($d['synonyms'] ?? []) as $group) {
            if (!is_array($group)) {
                continue;
            }
            $terms = array_values(array_unique(array_filter(array_map(
                static fn ($t) => is_string($t) ? trim(mb_strtolower($t)) : '',
                $group
            ), static fn (string $t) => $t !== '' && mb_strlen($t) <= 80)));
            if (count($terms) >= 2) {
                $synonyms[] = $terms;
            }
        }
        return [
            'id' => $id,
            'label' => self::label($d['label'] ?? null, $id),
            'topics' => is_string($d['topics'] ?? null) ? trim($d['topics']) : '',
            'prompt' => is_string($d['prompt'] ?? null) ? trim($d['prompt']) : '',
            'starters' => $starters,
            'lead_fields' => $fields,
            'synonyms' => $synonyms,
        ];
    }

    /** @param array<string, mixed> $f @return array<string, mixed>|null */
    private static function field(array $f): ?array
    {
        $id = $f['id'] ?? null;
        $type = $f['type'] ?? null;
        if (!is_string($id) || !preg_match('/^[a-z_]{1,32}$/', $id) || !in_array($type, ['choice', 'text'], true)) {
            return null;
        }
        $out = ['id' => $id, 'type' => $type, 'required' => ($f['required'] ?? false) === true, 'label' => self::label($f['label'] ?? null, $id)];
        if ($type === 'text') {
            $max = $f['max'] ?? 80;
            $out['max'] = is_int($max) && $max >= 1 && $max <= 500 ? $max : 80;
            return $out;
        }
        $options = [];
        foreach ((array) ($f['options'] ?? []) as $o) {
            $value = is_array($o) ? ($o['value'] ?? null) : null;
            if (is_string($value) && $value !== '' && mb_strlen($value) <= 40) {
                $options[] = ['value' => $value, 'label' => self::label($o['label'] ?? null, $value)];
            }
        }
        if ($options === []) {
            return null;
        }
        $out['options'] = $options;
        return $out;
    }

    /** @return array{en: string, ar: string} */
    private static function label(mixed $label, string $fallback): array
    {
        $en = is_array($label) && is_string($label['en'] ?? null) && $label['en'] !== '' ? $label['en'] : $fallback;
        $ar = is_array($label) && is_string($label['ar'] ?? null) && $label['ar'] !== '' ? $label['ar'] : $en;
        return ['en' => $en, 'ar' => $ar];
    }
}

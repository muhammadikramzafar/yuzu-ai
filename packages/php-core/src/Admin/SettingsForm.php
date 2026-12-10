<?php

declare(strict_types=1);

namespace Yuzu\Admin;

use Yuzu\Config\Settings;
use Yuzu\Leads\Notifier;
use Yuzu\Support\Hours;
use Yuzu\Support\IpGuard;
use Yuzu\Support\Text;

/**
 * The settings the admin panel may edit, and their rules (spec/admin-api.md, "Settings").
 * Everything is validated before anything is saved; only changed leaves are saved.
 */
final class SettingsForm
{
    /** path => [rule, ...arguments] */
    private const RULES = [
        'enabled' => ['bool'],
        'site.name' => ['line', 1, 80],
        'site.url' => ['url', false],
        'site.description' => ['text', 0, 500],
        'assistant.name' => ['line', 1, 80],
        'assistant.topics' => ['text', 0, 500],
        'assistant.extra_scope' => ['text', 0, 500],
        'assistant.contact_url' => ['url', true],
        'assistant.whatsapp' => ['whatsapp'],
        'assistant.greeting.en' => ['text', 0, 300],
        'assistant.greeting.ar' => ['text', 0, 300],
        'assistant.starters.en' => ['starters', 4, 80],
        'assistant.starters.ar' => ['starters', 4, 80],
        'assistant.color' => ['color'],
        'assistant.position' => ['choice', ['right', 'left']],
        'assistant.theme' => ['choice', ['auto', 'light', 'dark']],
        'assistant.branding' => ['bool'],
        'allowed_origins' => ['origins', 10],
        'limits.per_ip_hour' => ['int', 1, 500],
        'limits.per_ip_day' => ['int', 1, 5000],
        'limits.per_conversation' => ['int', 2, 200],
        'limits.max_input_chars' => ['int', 100, 8000],
        'retention.chat_days' => ['int', 1, 365],
        'retention.lead_days' => ['int', 1, 1095],
        'pack' => ['pack'],
        'leads.enabled' => ['bool'],
        'leads.fields.email' => ['choice', ['optional', 'required', 'off']],
        'leads.fields.message' => ['choice', ['optional', 'required', 'off']],
        'leads.offer_on_no_info' => ['bool'],
        'leads.notify_email' => ['email'],
        'leads.webhook_url' => ['https'],
        'hours.enabled' => ['bool'],
        'hours.timezone' => ['timezone'],
        'hours.week' => ['week'],
        'hours.closed_dates' => ['dates', 60],
        'hours.closed_note.en' => ['text', 0, 400],
        'hours.closed_note.ar' => ['text', 0, 400],
        'privacy.require_consent' => ['bool'],
        'privacy.notice.en' => ['text', 0, 400],
        'privacy.notice.ar' => ['text', 0, 400],
        'privacy.policy_url' => ['url', true],
    ];

    /** Top-level groups that are never settings here: AiSettingsForm owns them (and RULES must never list them). */
    private const AI_PATHS = ['ai', 'chain', 'geo', 'allow_paid', 'keys', 'secret'];

    /** @param list<string> $packs known pack ids */
    public function __construct(private readonly Settings $settings, private readonly array $packs = ['general'])
    {
    }

    /** @return list<string> */
    public static function paths(): array
    {
        return array_keys(self::RULES);
    }

    /** The editable settings as a nested array, with their current values. @return array<string, mixed> */
    public function values(): array
    {
        $out = [];
        foreach (self::RULES as $path => $rule) {
            $value = $this->settings->get($path);
            $value = match ($rule[0]) {
                'bool' => $this->settings->bool($path, true),
                'week' => Hours::normaliseWeek($value),
                'dates' => array_values(array_filter(is_array($value) ? $value : [], 'is_string')),
                'int' => (int) $value,
                'starters', 'origins' => array_values(array_filter(is_array($value) ? $value : [], 'is_string')),
                default => is_scalar($value) ? (string) $value : '',
            };
            self::set($out, $path, $value);
        }
        return $out;
    }

    /** Paths set by the host config: shown read-only, refused on save. @return list<string> */
    public function locked(): array
    {
        return array_values(array_filter(self::paths(), fn (string $p) => $this->settings->hostSets($p)));
    }

    /**
     * Validates a (partial) settings tree.
     *
     * @param array<string, mixed> $input
     * @return array{0: array<string, mixed>, 1: array<string, string>} [path => clean value, path => error]
     */
    public function validate(array $input): array
    {
        $leaves = [];
        $errors = [];
        $this->flatten($input, '', $leaves, $errors);
        $locked = array_flip($this->locked());
        $clean = [];
        foreach ($leaves as $path => $value) {
            if (isset($locked[$path])) {
                $errors[$path] = 'Set in the site configuration; change it there.';
                continue;
            }
            $error = null;
            if (self::RULES[$path][0] === 'week') {
                $where = '';
                $week = Hours::validateWeek($value, $error, $where);
                if ($week === null) {
                    // The panel highlights the range at fault: hours.week.<day>.<n>
                    $errors[$path . ($where !== '' ? '.' . $where : '')] = (string) $error;
                } else {
                    $clean[$path] = $week;
                }
                continue;
            }
            if (self::RULES[$path][0] === 'pack') {
                if (!is_string($value) || !in_array($value, $this->packs, true)) {
                    $errors[$path] = 'Choose one of: ' . implode(', ', $this->packs) . '.';
                } else {
                    $clean[$path] = $value;
                }
                continue;
            }
            $result = self::check(self::RULES[$path], $value, $error);
            if ($error === null && $path === 'site.url' && is_string($result) && !$this->settings->strictTrue('crawl.allow_private') && self::privateHost($result)) {
                $error = 'This address is on a private network. Enter the public address of the website.';
            }
            if ($error !== null) {
                $errors[$path] = $error;
            } else {
                $clean[$path] = $result;
            }
        }
        return [$clean, $errors];
    }

    /** Saves the leaves that differ from the current values. @param array<string, mixed> $clean @return list<string> saved paths */
    public function save(array $clean): array
    {
        $saved = [];
        foreach ($clean as $path => $value) {
            $current = $this->settings->get($path);
            if (json_encode($current) === json_encode($value)) {
                continue;
            }
            $this->settings->save($path, $value);
            $saved[] = $path;
        }
        return $saved;
    }

    /**
     * @param array<string, string> $errors
     * @param array<string, mixed> $leaves
     */
    private function flatten(mixed $node, string $prefix, array &$leaves, array &$errors): void
    {
        if (!is_array($node) || ($node !== [] && array_is_list($node))) {
            $errors[$prefix === '' ? 'settings' : $prefix] = 'Unknown setting.';
            return;
        }
        foreach ($node as $key => $value) {
            $path = $prefix === '' ? (string) $key : $prefix . '.' . $key;
            if (in_array($path, self::AI_PATHS, true)) {
                // Money and routing switches change only through PUT api/ai and api/ai/chain (spec/v0.2.md 2.1, 7)
                $errors[$path] = 'Change this in AI mode, not here.';
                continue;
            }
            if (isset(self::RULES[$path])) {
                $leaves[$path] = $value;
                continue;
            }
            $isGroup = false;
            foreach (self::paths() as $p) {
                if (str_starts_with($p, $path . '.')) {
                    $isGroup = true;
                    break;
                }
            }
            if ($isGroup && is_array($value) && ($value === [] || !array_is_list($value))) {
                $this->flatten($value, $path, $leaves, $errors);
            } else {
                $errors[$path] = 'Unknown setting.';
            }
        }
    }

    /** @param list<mixed> $rule */
    private static function check(array $rule, mixed $value, ?string &$error): mixed
    {
        switch ($rule[0]) {
            case 'bool':
                if (!is_bool($value)) {
                    $error = 'Choose on or off.';
                }
                return $value;

            case 'int':
                if (is_string($value) && preg_match('/^-?\d{1,9}$/', trim($value))) {
                    $value = (int) trim($value);
                }
                if (!is_int($value) || $value < $rule[1] || $value > $rule[2]) {
                    $error = "Enter a whole number from {$rule[1]} to {$rule[2]}.";
                }
                return $value;

            case 'line':
            case 'text':
                if (!is_string($value)) {
                    $error = 'Enter text.';
                    return $value;
                }
                $value = Text::clean($value);
                if ($rule[0] === 'line') {
                    $value = trim((string) preg_replace('/\s+/u', ' ', $value));
                }
                $len = mb_strlen($value);
                if ($len < $rule[1] || $len > $rule[2]) {
                    $error = $rule[1] > 0 ? "Enter {$rule[1]} to {$rule[2]} characters." : "Use at most {$rule[2]} characters.";
                }
                return $value;

            case 'url':
                if (!is_string($value)) {
                    $error = 'Enter a full address, like https://example.com';
                    return $value;
                }
                $value = trim($value);
                if ($value === '' && $rule[1]) {
                    return '';
                }
                if (!self::url($value) || mb_strlen($value) > 300) {
                    $error = 'Enter a full address, like https://example.com';
                }
                return $value;

            case 'whatsapp':
                if (!is_string($value)) {
                    $error = 'Enter a phone number like +971 50 123 4567, or a https://wa.me/ link.';
                    return $value;
                }
                $value = trim($value);
                $normal = self::whatsapp($value);
                if ($normal === null) {
                    $error = 'Enter a phone number like +971 50 123 4567, or a https://wa.me/ link.';
                    return $value;
                }
                return $normal;

            case 'starters':
                if (!is_array($value) || ($value !== [] && !array_is_list($value))) {
                    $error = 'Enter a list of questions.';
                    return $value;
                }
                if (count($value) > $rule[1]) {
                    $error = "Use at most {$rule[1]} questions.";
                    return $value;
                }
                $out = [];
                foreach ($value as $item) {
                    $item = is_string($item) ? trim((string) preg_replace('/\s+/u', ' ', Text::clean($item))) : null;
                    if ($item === null || $item === '' || mb_strlen($item) > $rule[2]) {
                        $error = "Each question needs 1 to {$rule[2]} characters.";
                        return $value;
                    }
                    $out[] = $item;
                }
                return $out;

            case 'color':
                if (!is_string($value) || !preg_match('/^#[0-9a-fA-F]{6}$/', $value)) {
                    $error = 'Enter a colour like #f5a623.';
                    return $value;
                }
                return strtolower($value);

            case 'choice':
                if (!is_string($value) || !in_array($value, $rule[1], true)) {
                    $error = 'Choose ' . implode(' or ', $rule[1]) . '.';
                }
                return $value;

            case 'email':
                if (!is_string($value)) {
                    $error = 'Enter an email address, or leave it empty.';
                    return $value;
                }
                $value = trim($value);
                if ($value !== '' && (mb_strlen($value) > 190 || filter_var($value, FILTER_VALIDATE_EMAIL) === false || preg_match('/[
,;]/', $value))) {
                    $error = 'Enter one email address, like sales@example.com, or leave it empty.';
                }
                return $value;

            case 'https':
                if (!is_string($value)) {
                    $error = 'Enter an https:// address, or leave it empty.';
                    return $value;
                }
                $value = trim($value);
                if ($value === '') {
                    return '';
                }
                // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
                $host = strtolower(trim((string) parse_url($value, PHP_URL_HOST), '[]'));
                // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
                if (!self::url($value) || mb_strlen($value) > 300 || strtolower((string) parse_url($value, PHP_URL_SCHEME)) !== 'https') {
                    $error = 'Enter an https:// address, or leave it empty.';
                } elseif ($host === 'localhost' || str_ends_with($host, '.localhost') || (filter_var($host, FILTER_VALIDATE_IP) !== false && Notifier::privateIp($host))) {
                    $error = 'The webhook must be a public address, not a local or private one.';
                }
                return $value;

            case 'timezone':
                if (!is_string($value) || !Hours::validZone($value)) {
                    $error = 'Choose a time zone, like Asia/Dubai.';
                }
                return $value;

            case 'week':
                $week = Hours::validateWeek($value, $error);
                return $week ?? $value;

            case 'dates':
                if (!is_array($value) || ($value !== [] && !array_is_list($value))) {
                    $error = 'Enter a list of dates.';
                    return $value;
                }
                if (count($value) > $rule[1]) {
                    $error = "Use at most {$rule[1]} dates.";
                    return $value;
                }
                foreach ($value as $d) {
                    if (!is_string($d) || !Hours::validDate($d)) {
                        $error = 'Dates look like 2026-12-02.';
                        return $value;
                    }
                }
                $value = array_values(array_unique($value));
                sort($value);
                return $value;

            case 'origins':
                if (!is_array($value) || ($value !== [] && !array_is_list($value))) {
                    $error = 'Enter a list of addresses.';
                    return $value;
                }
                if (count($value) > $rule[1]) {
                    $error = "Use at most {$rule[1]} addresses.";
                    return $value;
                }
                $out = [];
                foreach ($value as $item) {
                    $origin = is_string($item) ? self::origin($item) : null;
                    if ($origin === null) {
                        $error = 'Each entry must be like https://www.example.com (no path).';
                        return $value;
                    }
                    $out[] = $origin;
                }
                return array_values(array_unique($out));
        }
        $error = 'Unknown setting.';
        return $value;
    }

    /**
     * True for localhost and private, loopback, link-local or unique-local IP literals: the
     * crawler would refuse them anyway (host names are checked when crawling, after DNS).
     */
    private static function privateHost(string $url): bool
    {
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $host = strtolower(trim((string) parse_url($url, PHP_URL_HOST), '[]'));
        if ($host === 'localhost' || str_ends_with($host, '.localhost')) {
            return true;
        }
        return filter_var($host, FILTER_VALIDATE_IP) !== false && IpGuard::isPrivate($host);
    }

    private static function url(string $value): bool
    {
        if (preg_match('/[\s<>"\'\\\\]/', $value)) {
            return false;
        }
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($value);
        return is_array($p) && in_array(strtolower($p['scheme'] ?? ''), ['http', 'https'], true)
            && !empty($p['host']) && !isset($p['user']) && !isset($p['pass'])
            && preg_match('~^https?://~i', $value) === 1;
    }

    /** "", a wa.me link, or a phone number turned into a wa.me link; null when it is neither. */
    public static function whatsapp(string $value): ?string
    {
        if ($value === '') {
            return '';
        }
        if (preg_match('~^https://wa\.me/(\d{6,15})/?$~i', $value, $m)) {
            return 'https://wa.me/' . $m[1];
        }
        if (preg_match('/^\+?[\d\s\-().]{6,30}$/', $value)) {
            $digits = (string) preg_replace('/\D+/', '', $value);
            if (str_starts_with($digits, '00')) {
                $digits = substr($digits, 2);
            }
            if (strlen($digits) >= 6 && strlen($digits) <= 15 && $digits[0] !== '0') {
                return 'https://wa.me/' . $digits;
            }
        }
        return null;
    }

    private static function origin(string $value): ?string
    {
        $value = trim($value);
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($value);
        if (!is_array($p) || isset($p['query']) || isset($p['fragment']) || isset($p['user']) || (isset($p['path']) && $p['path'] !== '' && $p['path'] !== '/')) {
            return null;
        }
        return self::url($value) ? Text::origin($value) : null;
    }

    /** @param array<string, mixed> $tree */
    private static function set(array &$tree, string $path, mixed $value): void
    {
        $node = &$tree;
        foreach (explode('.', $path) as $part) {
            if (!isset($node[$part]) || !is_array($node[$part])) {
                $node[$part] = [];
            }
            $node = &$node[$part];
        }
        $node = $value;
    }
}

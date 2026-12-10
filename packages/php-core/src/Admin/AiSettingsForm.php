<?php

declare(strict_types=1);

namespace Yuzu\Admin;

use Yuzu\Ai\Budget;
use Yuzu\Config\Settings;
use Yuzu\Providers\Catalog;
use Yuzu\Store\Store;
use Yuzu\Support\Text;

/**
 * AI mode, budget, plans, owner prices, custom endpoint, visitor country and the chain
 * (spec/v0.2.md 2.1, 3.1, 3.4, 4.2, 6). These paths are never part of PUT api/settings; this
 * form is the only panel route to them. Everything is validated before anything is saved.
 *
 * Paths in requests, errors and locked() are the API's: mode, budget.monthly_usd,
 * budget.notify_email, plans.<provider>, prices, custom.label, custom.self_hosted,
 * geo.trust_cloudflare, chain.
 */
final class AiSettingsForm
{
    public const MAX_BUDGET = 10000.0;
    public const MAX_PRICES = 50;
    public const MAX_CHAIN = 20;
    public const LOCKED = 'Set in the site configuration; change it there.';
    public const PAID_MODES = ['free_first', 'paid_first', 'paid_only'];

    /** API path => settings path */
    private const PATHS = [
        'mode' => 'ai.mode',
        'budget.monthly_usd' => 'ai.budget.monthly_usd',
        'budget.notify_email' => 'ai.budget.notify_email',
        'prices' => 'ai.prices',
        'custom.label' => 'ai.custom.label',
        'custom.self_hosted' => 'ai.custom.self_hosted',
        'geo.trust_cloudflare' => 'geo.trust_cloudflare',
    ];

    public function __construct(
        private readonly Settings $settings,
        private readonly Catalog $catalog,
        private readonly ?Budget $budget = null,
        private readonly ?Store $store = null,
    ) {
    }

    /** @return array<string, mixed> */
    public function values(): array
    {
        $plans = [];
        foreach ($this->planProviders() as $p) {
            $plans[$p] = $this->settings->get('ai.plans.' . $p) === 'paid' ? 'paid' : 'free';
        }
        $prices = [];
        foreach ((array) $this->settings->get('ai.prices', []) as $slot => $price) {
            $read = Catalog::readPrice($price);
            if ($read !== null) {
                $prices[(string) $slot] = ['input' => $read[0], 'output' => $read[1]];
            }
        }
        return [
            'mode' => $this->settings->aiMode(),
            'budget' => [
                'monthly_usd' => self::usd($this->settings->get('ai.budget.monthly_usd', 0)),
                'notify_email' => (string) $this->settings->get('ai.budget.notify_email', ''),
                'confirmed' => $this->budget?->confirmed() ?? false,
                'confirmed_budget_usd' => self::usd($this->settings->get('ai.paid_confirmed_budget', 0)),
                'host_confirmed' => $this->settings->hostSets('ai.paid_confirmed') && $this->settings->strictTrue('ai.paid_confirmed'),
            ],
            'plans' => (object) $plans,
            'prices' => (object) $prices,
            'custom' => [
                'label' => (string) $this->settings->get('ai.custom.label', 'Custom endpoint'),
                'self_hosted' => $this->settings->strictTrue('ai.custom.self_hosted'),
            ],
            'geo' => ['trust_cloudflare' => $this->settings->strictTrue('geo.trust_cloudflare')],
        ];
    }

    /** API paths set by the host config (or locked by allow_paid): read-only. @return list<string> */
    public function locked(): array
    {
        $out = [];
        if ($this->settings->paidLocked() || $this->settings->hostSets('ai.mode')) {
            $out[] = 'mode';
        }
        foreach (self::PATHS as $api => $path) {
            if ($api !== 'mode' && $this->settings->hostSets($path)) {
                $out[] = $api;
            }
        }
        foreach ($this->planProviders() as $p) {
            if ($this->settings->hostSets('ai.plans.' . $p)) {
                $out[] = 'plans.' . $p;
            }
        }
        if ($this->settings->hostSets('chain')) {
            $out[] = 'chain';
        }
        return $out;
    }

    /**
     * @param array<string, mixed> $in body of PUT api/ai
     * @return array{0: array<string, mixed>, 1: array<string, string>} [api path => clean value, path => error]
     */
    public function validate(array $in): array
    {
        $clean = [];
        $errors = [];
        $locked = array_flip($this->locked());
        $take = function (string $path, mixed $value, callable $check) use (&$clean, &$errors, $locked): void {
            if (isset($locked[$path])) {
                $errors[$path] = self::LOCKED;
                return;
            }
            $error = null;
            $v = $check($value, $error);
            if ($error !== null) {
                $errors[$path] = $error;
            } else {
                $clean[$path] = $v;
            }
        };

        foreach ($in as $key => $value) {
            $key = (string) $key;
            switch ($key) {
                case 'confirm':
                    if (!is_bool($value)) {
                        $errors['confirm'] = 'Choose true or false.';
                    }
                    break;
                case 'mode':
                    $take('mode', $value, static function (mixed $v, ?string &$e): mixed {
                        if (!is_string($v) || !in_array($v, Settings::AI_MODES, true)) {
                            $e = 'Choose ' . implode(', ', Settings::AI_MODES) . '.';
                        }
                        return $v;
                    });
                    break;
                case 'budget':
                case 'custom':
                case 'geo':
                    $allowed = ['budget' => ['monthly_usd', 'notify_email'], 'custom' => ['label', 'self_hosted'], 'geo' => ['trust_cloudflare']][$key];
                    if (!is_array($value) || ($value !== [] && array_is_list($value))) {
                        $errors[$key] = 'Unknown setting.';
                        break;
                    }
                    foreach ($value as $sub => $v) {
                        $path = $key . '.' . $sub;
                        if (!in_array((string) $sub, $allowed, true)) {
                            $errors[$path] = 'Unknown setting.';
                            continue;
                        }
                        $take($path, $v, match ($path) {
                            'budget.monthly_usd' => self::checkBudget(...),
                            'budget.notify_email' => self::checkEmail(...),
                            'custom.label' => self::checkLabel(...),
                            default => self::checkBool(...),
                        });
                    }
                    break;
                case 'plans':
                    if (!is_array($value) || ($value !== [] && array_is_list($value))) {
                        $errors['plans'] = 'Unknown setting.';
                        break;
                    }
                    foreach ($value as $provider => $plan) {
                        $path = 'plans.' . $provider;
                        if ($this->catalog->billing((string) $provider) !== 'plan') {
                            $errors[$path] = 'Only providers with a free and a paid plan on the same key have this setting.';
                            continue;
                        }
                        $take($path, $plan, static function (mixed $v, ?string &$e): mixed {
                            if ($v !== 'free' && $v !== 'paid') {
                                $e = 'Choose free or paid.';
                            }
                            return $v;
                        });
                    }
                    break;
                case 'prices':
                    if (isset($locked['prices'])) {
                        $errors['prices'] = self::LOCKED;
                        break;
                    }
                    [$prices, $priceErrors] = $this->validatePrices($value);
                    $errors += $priceErrors;
                    if ($priceErrors === []) {
                        $clean['prices'] = $prices;
                    }
                    break;
                default:
                    $errors[$key] = 'Unknown setting.';
            }
        }

        // A paid mode needs a budget above 0 (3.1)
        if (array_key_exists('mode', $clean) || array_key_exists('budget.monthly_usd', $clean)) {
            $mode = $clean['mode'] ?? $this->settings->aiMode();
            $budget = $clean['budget.monthly_usd'] ?? self::usd($this->settings->get('ai.budget.monthly_usd', 0));
            if (in_array($mode, self::PAID_MODES, true) && $budget <= 0 && !isset($errors['budget.monthly_usd'])) {
                $errors['budget.monthly_usd'] = 'Set a monthly budget above 0 to use paid AI.';
            }
        }
        return [$clean, $errors];
    }

    /**
     * True when this change needs "confirm": true (3.4): moving from free_only to a paid mode, or a
     * budget above the confirmed one while a paid mode is (or becomes) active.
     *
     * @param array<string, mixed> $clean
     */
    public function needsConfirmation(array $clean): bool
    {
        if (!array_key_exists('mode', $clean) && !array_key_exists('budget.monthly_usd', $clean)) {
            return false;
        }
        $before = $this->settings->aiMode();
        $mode = $clean['mode'] ?? $before;
        if (!in_array($mode, self::PAID_MODES, true)) {
            return false;
        }
        if ($before === 'free_only') {
            return true;
        }
        if ($this->settings->hostSets('ai.paid_confirmed') && $this->settings->strictTrue('ai.paid_confirmed')) {
            return false;
        }
        $budget = $clean['budget.monthly_usd'] ?? self::usd($this->settings->get('ai.budget.monthly_usd', 0));
        return !$this->settings->strictTrue('ai.paid_confirmed')
            || self::micros($budget) > self::micros(self::usd($this->settings->get('ai.paid_confirmed_budget', 0)));
    }

    /**
     * Writes the clean values; with $confirm (and a paid mode) stores the confirmation for the new
     * budget. Moving to free_only clears it. A budget increase reopens a stopped month.
     *
     * @param array<string, mixed> $clean
     */
    public function save(array $clean, bool $confirm): void
    {
        $oldBudget = self::usd($this->settings->get('ai.budget.monthly_usd', 0));
        foreach ($clean as $path => $value) {
            if (str_starts_with($path, 'plans.')) {
                $this->write('ai.' . $path, $value);
            } elseif ($path === 'prices') {
                $current = (array) $this->settings->get('ai.prices', []);
                if (array_diff_key($current, $value) !== []) {
                    // Settings::save() merges maps in memory: clear first so removed entries go too
                    $this->settings->save('ai.prices', []);
                }
                $this->write('ai.prices', $value);
            } else {
                $this->write(self::PATHS[$path], $value);
            }
        }

        $mode = $this->settings->aiMode();
        if (($clean['mode'] ?? null) === 'free_only') {
            $this->write('ai.paid_confirmed', false);
        } elseif ($confirm && in_array($mode, self::PAID_MODES, true)) {
            $this->write('ai.paid_confirmed', true);
            $this->write('ai.paid_confirmed_budget', self::usd($this->settings->get('ai.budget.monthly_usd', 0)));
            $this->store?->setMeta('ai_confirmed_at', gmdate('Y-m-d H:i:s'));
        }

        $newBudget = self::usd($this->settings->get('ai.budget.monthly_usd', 0));
        if ($newBudget > $oldBudget || $confirm) {
            $this->budget?->reopen();
        }
    }

    /**
     * Chain rules (2.1): a list of at most 20 {provider, model, enabled?}, known providers, valid
     * model ids, unique slots. Entries that classify as refused are kept with a warning.
     *
     * @return array{chain: list<array{provider: string, model: string, enabled: bool}>, errors: array<string, string>, warnings: list<string>}
     */
    public function validateChain(mixed $chain): array
    {
        $out = ['chain' => [], 'errors' => [], 'warnings' => []];
        if ($this->settings->hostSets('chain')) {
            $out['errors']['chain'] = self::LOCKED;
            return $out;
        }
        if (!is_array($chain) || ($chain !== [] && !array_is_list($chain))) {
            $out['errors']['chain'] = 'Send the AI order as a list.';
            return $out;
        }
        if (count($chain) > self::MAX_CHAIN) {
            $out['errors']['chain'] = 'Use at most ' . self::MAX_CHAIN . ' models.';
            return $out;
        }
        $plans = (array) $this->settings->get('ai.plans', []);
        $selfHosted = $this->settings->strictTrue('ai.custom.self_hosted');
        $seen = [];
        foreach ($chain as $i => $entry) {
            $at = 'chain.' . $i;
            if (!is_array($entry) || array_is_list($entry) && $entry !== []) {
                $out['errors'][$at] = 'Each entry needs a provider and a model.';
                continue;
            }
            foreach (array_keys($entry) as $k) {
                if (!in_array($k, ['provider', 'model', 'enabled'], true)) {
                    $out['errors'][$at . '.' . $k] = 'Unknown field.';
                }
            }
            $provider = $entry['provider'] ?? null;
            $model = $entry['model'] ?? null;
            if (!is_string($provider) || $this->catalog->provider($provider) === null) {
                $out['errors'][$at . '.provider'] = 'Unknown provider.';
                continue;
            }
            if (!is_string($model) || preg_match(Catalog::MODEL_ID, $model) !== 1) {
                $out['errors'][$at . '.model'] = 'Model ids use letters, digits and . _ : / @ - (at most 120).';
                continue;
            }
            if (array_key_exists('enabled', $entry) && !is_bool($entry['enabled'])) {
                $out['errors'][$at . '.enabled'] = 'Choose on or off.';
                continue;
            }
            $slot = $provider . ':' . $model;
            if (isset($seen[$slot])) {
                $out['errors'][$at . '.model'] = 'This model is already in the list.';
                continue;
            }
            $seen[$slot] = true;
            if ($this->catalog->classify($provider, $model, $plans, $selfHosted) === 'refused') {
                $out['warnings'][] = $slot . ': Not known to be free on the free plan: it will be skipped';
            }
            $out['chain'][] = ['provider' => $provider, 'model' => $model, 'enabled' => ($entry['enabled'] ?? true) === true];
        }
        return $out;
    }

    /** @return list<string> providers with billing "plan" */
    public function planProviders(): array
    {
        $out = [];
        foreach (array_keys($this->catalog->providers()) as $name) {
            if ($this->catalog->billing((string) $name) === 'plan') {
                $out[] = (string) $name;
            }
        }
        return $out;
    }

    /**
     * Merges changes into ai.prices: "provider:model" => {input, output} (0-1000, at most 4
     * decimals) or null to remove; at most 50 entries in all.
     *
     * @return array{0: array<string, array{input: float, output: float}>, 1: array<string, string>}
     */
    private function validatePrices(mixed $value): array
    {
        if (!is_array($value) || ($value !== [] && array_is_list($value))) {
            return [[], ['prices' => 'Send prices as "provider:model": {input, output}.']];
        }
        $prices = [];
        foreach ((array) $this->settings->get('ai.prices', []) as $slot => $p) {
            $read = Catalog::readPrice($p);
            if ($read !== null) {
                $prices[(string) $slot] = ['input' => $read[0], 'output' => $read[1]];
            }
        }
        $errors = [];
        foreach ($value as $slot => $price) {
            $slot = (string) $slot;
            $at = 'prices.' . $slot;
            $parts = explode(':', $slot, 2);
            if (count($parts) !== 2 || $this->catalog->provider($parts[0]) === null || preg_match(Catalog::MODEL_ID, $parts[1]) !== 1) {
                $errors[$at] = 'Use a known provider and a model id, like "azure:my-deployment".';
                continue;
            }
            if ($price === null) {
                unset($prices[$slot]);
                continue;
            }
            if (!is_array($price) || array_diff(array_keys($price), ['input', 'output']) !== []) {
                $errors[$at] = 'Enter an input and an output price.';
                continue;
            }
            $clean = [];
            foreach (['input', 'output'] as $k) {
                $v = $price[$k] ?? null;
                if (is_string($v) && is_numeric(trim($v))) {
                    $v = (float) trim($v);
                }
                if ((!is_int($v) && !is_float($v)) || !is_finite((float) $v) || $v < 0 || $v > Catalog::MAX_PRICE || !self::decimals((float) $v, 4)) {
                    $errors[$at . '.' . $k] = 'Enter US$ per 1M tokens, from 0 to 1000 (at most 4 decimals).';
                    continue;
                }
                $clean[$k] = round((float) $v, 4);
            }
            if (count($clean) === 2) {
                $prices[$slot] = $clean;
            }
        }
        if ($errors === [] && count($prices) > self::MAX_PRICES) {
            $errors['prices'] = 'Use at most ' . self::MAX_PRICES . ' prices.';
        }
        return [$prices, $errors];
    }

    private static function checkBudget(mixed $v, ?string &$e): mixed
    {
        // A JSON number only (spec/admin-api.md): the panel sends one; "5" is refused
        if ((!is_int($v) && !is_float($v)) || !is_finite((float) $v) || $v < 0 || $v > self::MAX_BUDGET || !self::decimals((float) $v, 2)) {
            $e = 'Enter US$ from 0 to 10000 (at most 2 decimals).';
            return $v;
        }
        return round((float) $v, 2);
    }

    private static function checkEmail(mixed $v, ?string &$e): mixed
    {
        $v = is_string($v) ? trim($v) : null;
        if ($v === null || ($v !== '' && (mb_strlen($v) > 190 || filter_var($v, FILTER_VALIDATE_EMAIL) === false || preg_match('/[\r\n,;]/', $v)))) {
            $e = 'Enter one email address, like owner@example.com, or leave it empty.';
        }
        return $v;
    }

    private static function checkLabel(mixed $v, ?string &$e): mixed
    {
        $v = is_string($v) ? trim((string) preg_replace('/\s+/u', ' ', Text::clean($v))) : '';
        if ($v === '' || mb_strlen($v) > 40) {
            $e = 'Enter 1 to 40 characters.';
        }
        return $v;
    }

    private static function checkBool(mixed $v, ?string &$e): mixed
    {
        if (!is_bool($v)) {
            $e = 'Choose on or off.';
        }
        return $v;
    }

    private function write(string $path, mixed $value): void
    {
        if (json_encode($this->settings->get($path)) !== json_encode($value)) {
            $this->settings->save($path, $value);
        }
    }

    private static function decimals(float $v, int $places): bool
    {
        $scaled = $v * (10 ** $places);
        return abs($scaled - round($scaled)) < 1e-6;
    }

    /** A stored USD amount as a float (0 when not a finite number above 0). */
    public static function usd(mixed $v): float
    {
        if (is_string($v) && is_numeric(trim($v))) {
            $v = (float) trim($v);
        }
        return (is_int($v) || is_float($v)) && is_finite((float) $v) && $v > 0 ? round((float) $v, 6) : 0.0;
    }

    private static function micros(float $usd): int
    {
        return (int) round($usd * 1_000_000);
    }
}

<?php

declare(strict_types=1);

namespace Yuzu\Ai;

use Yuzu\Config\Settings;

/**
 * The owner's budget emails (spec/v0.2.md 3.7): "80% used" and "paid AI paused". Plain text,
 * through the core `mailer` option (default PHP mail()). Failures are logged, never thrown.
 */
final class BudgetMailer
{
    public const KINDS = ['warning', 'stopped'];

    /** Fixed peg used for the AED figure next to USD. */
    public const AED_PER_USD = 3.6725;

    /** @var callable(string, string, string, array<string, string>): bool */
    private $mailer;

    /**
     * @param ?callable(string, string, string, array<string, string>): bool $mailer (to, subject, body, headers); default PHP mail()
     * @param ?string $mailFrom From address (default: the server's own)
     */
    public function __construct(
        private readonly Settings $settings,
        ?callable $mailer = null,
        private readonly ?string $mailFrom = null,
    ) {
        $this->mailer = $mailer ?? self::phpMail(...);
    }

    /** Where budget emails go: ai.budget.notify_email, else leads.notify_email; '' = panel only. */
    public function recipient(): string
    {
        foreach (['ai.budget.notify_email', 'leads.notify_email'] as $path) {
            $to = self::headerSafe((string) $this->settings->get($path, ''));
            if ($to !== '') {
                return filter_var($to, FILTER_VALIDATE_EMAIL) !== false ? $to : '';
            }
        }
        return '';
    }

    /**
     * @param 'warning'|'stopped' $kind
     * @param array<string, mixed> $status BudgetGate::status()
     * @return bool true when the mailer accepted the email
     */
    public function send(string $kind, array $status): bool
    {
        try {
            if (!in_array($kind, self::KINDS, true)) {
                return false;
            }
            $to = $this->recipient();
            if ($to === '') {
                return false;
            }
            $headers = [
                'Content-Type' => 'text/plain; charset=UTF-8',
                'Content-Transfer-Encoding' => '8bit',
                'MIME-Version' => '1.0',
                'X-Mailer' => 'Yuzu',
            ];
            $from = $this->mailFrom !== null ? self::headerSafe($this->mailFrom) : '';
            if ($from !== '' && filter_var($from, FILTER_VALIDATE_EMAIL) !== false) {
                $headers['From'] = $from;
            }
            $ok = (bool) ($this->mailer)($to, $this->subject($kind, $status), $this->body($kind, $status), $headers);
        } catch (\Throwable $e) {
            $ok = false;
        }
        if (!$ok) {
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: budget email (' . (in_array($kind, self::KINDS, true) ? $kind : 'unknown') . ') could not be sent');
        }
        return $ok;
    }

    /** @param array<string, mixed> $status */
    public function subject(string $kind, array $status): string
    {
        $site = self::headerSafe((string) $this->settings->get('site.name', ''));
        $prefix = '[' . ($site !== '' ? $site : 'Yuzu') . '] Yuzu: ';
        return self::headerSafe($kind === 'warning'
            ? $prefix . "80% of this month's AI budget used"
            : $prefix . 'paid AI paused until ' . self::date((string) ($status['resets_at'] ?? '')));
    }

    /** @param array<string, mixed> $status */
    public function body(string $kind, array $status): string
    {
        $budget = (int) ($status['budget_micros'] ?? 0);
        $spent = (int) ($status['spent_micros'] ?? 0);
        $mode = (string) $this->settings->get('ai.mode', 'free_only');
        $resets = self::date((string) ($status['resets_at'] ?? ''));
        $next = $mode === 'paid_only'
            ? 'Visitors will see the usual "busy" message, because paid_only mode uses no free models.'
            : 'Yuzu falls back to the free models in your chain; visitors keep getting answers.';

        $out = [];
        if ($kind === 'warning') {
            $out[] = "Yuzu has used 80% or more of this month's AI budget.";
            $out[] = '';
            $out[] = 'When the budget is used up, paid AI pauses until ' . $resets . '. ' . $next;
        } else {
            $out[] = "Yuzu has paused paid AI for the rest of the month: this month's AI budget is used up.";
            $out[] = '';
            $out[] = $next;
            $out[] = 'Paid AI starts again on ' . $resets . ', or as soon as you raise the budget in the Yuzu panel.';
        }
        $out[] = '';
        $out[] = 'Month (UTC): ' . (string) ($status['month'] ?? '');
        $out[] = 'Spent: ' . self::money($spent);
        $out[] = 'Budget: ' . self::money($budget);
        $out[] = 'Mode: ' . $mode;
        $out[] = '';
        $out[] = 'Amounts are Yuzu\'s own estimate, kept on the high side. Please also set a spending limit in each';
        $out[] = 'AI provider\'s dashboard, so the provider stops charging even if something goes wrong.';
        return implode("\n", $out) . "\n";
    }

    /** "USD 12.345678 (AED 45.34)". */
    public static function money(int $micros): string
    {
        $usd = $micros / 1_000_000;
        return 'USD ' . number_format($usd, 2, '.', ',') . ' (AED ' . number_format($usd * self::AED_PER_USD, 2, '.', ',') . ')';
    }

    /** "1 January 2027, 00:00 UTC" from "2027-01-01 00:00:00". */
    private static function date(string $utc): string
    {
        $t = \DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $utc, new \DateTimeZone('UTC'));
        return $t === false ? 'the start of next month' : $t->format('j F Y, H:i') . ' UTC';
    }

    private static function headerSafe(string $value): string
    {
        return trim((string) preg_replace('/[\x00-\x1f\x7f]+/', ' ', $value));
    }

    /** @param array<string, string> $headers */
    private static function phpMail(string $to, string $subject, string $body, array $headers): bool
    {
        $lines = [];
        foreach ($headers as $name => $value) {
            $lines[] = $name . ': ' . $value;
        }
        return @mail($to, $subject, $body, implode("\r\n", $lines));
    }
}

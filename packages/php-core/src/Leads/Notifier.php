<?php

declare(strict_types=1);

namespace Yuzu\Leads;

use Yuzu\Config\Settings;
use Yuzu\Http\PinnableTransport;
use Yuzu\Http\Transport;
use Yuzu\Support\Crypto;
use Yuzu\Support\IpGuard;

/**
 * Tells the owner about a new lead: a plain-text email, a signed webhook and the host's
 * on_lead callback. Failures are logged without personal data and never reach the visitor.
 *
 * Webhook signing (spec/week4.md): headers X-Yuzu-Timestamp (unix seconds), X-Yuzu-Delivery
 * (32 random hex characters) and X-Yuzu-Signature "t=<timestamp>,v1=<hex>", where hex is
 * HMAC-SHA256 of "<timestamp>.<delivery>.<raw body>" with the webhook key (WebhookKey).
 * The host is resolved and checked once, and the request is pinned to the checked addresses.
 */
final class Notifier
{
    private const TIMEOUT = 5;
    private const SUBJECT = 'New lead from your website assistant';

    /** @var callable(string, string, string, array<string, string>): bool */
    private $mailer;
    /** @var callable(array<string, mixed>): mixed|null */
    private $onLead;
    /** @var callable(string): list<string> */
    private $resolver;
    /** @var callable(): string */
    private $webhookKey;

    /**
     * @param array{mailer?: ?callable, on_lead?: ?callable, mail_from?: ?string, resolver?: ?callable, webhook_key?: ?callable} $options
     *   mailer(to, subject, body, headers): bool — default PHP mail();
     *   on_lead(lead): the host's own handler; resolver(host): list of IPs (tests);
     *   webhook_key(): the signing key (default: the key derived from the install secret)
     */
    public function __construct(
        private readonly Settings $settings,
        private readonly Crypto $crypto,
        private readonly Transport $transport,
        private readonly LeadForm $form,
        array $options = [],
        private readonly ?string $mailFrom = null,
    ) {
        $this->mailer = $options['mailer'] ?? self::phpMail(...);
        $this->onLead = $options['on_lead'] ?? null;
        $this->resolver = $options['resolver'] ?? self::resolve(...);
        $this->webhookKey = $options['webhook_key'] ?? $crypto->webhookKey(...);
    }

    /**
     * Sends every configured notification. True when at least one channel succeeded.
     *
     * @param array<string, mixed> $lead decrypted (LeadStore::get)
     */
    public function notify(array $lead): bool
    {
        $email = $this->sendEmail($lead, false);
        $webhook = $this->sendWebhook($lead, 'lead.created');
        $callback = false;
        if ($this->onLead !== null) {
            try {
                $callback = ($this->onLead)($lead) !== false;
            } catch (\Throwable $e) {
                // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
                error_log('Yuzu: on_lead callback failed: ' . get_class($e));
            }
        }
        return $email === 'sent' || $webhook === 'sent' || $callback;
    }

    /**
     * Test send with made-up data (admin). Only "sent", "off" or "failed": the reason is logged,
     * not returned, so the test can't be used to probe the network.
     *
     * @return array{email: string, webhook: string}
     */
    public function test(): array
    {
        $lead = [
            'id' => 0, 'created_at' => gmdate('Y-m-d H:i:s'), 'updated_at' => gmdate('Y-m-d H:i:s'),
            'name' => 'Test Visitor', 'phone' => '+971500000000', 'email' => 'visitor@example.com',
            'message' => 'This is a test lead from the Yuzu admin panel.', 'fields' => [], 'status' => 'new',
            'note' => null, 'page' => '/', 'lang' => 'en', 'conversation_id' => null, 'ref' => 'YZ-TEST',
            'notified' => false, 'consent_at' => gmdate('Y-m-d H:i:s'), 'consent_version' => 'v1',
        ];
        $short = static fn (string $r): string => str_starts_with($r, 'failed') ? 'failed' : $r;
        return ['email' => $short($this->sendEmail($lead, true)), 'webhook' => $short($this->sendWebhook($lead, 'lead.test'))];
    }

    /** "sent", "off" or "failed". @param array<string, mixed> $lead */
    public function sendEmail(array $lead, bool $test): string
    {
        $to = trim((string) $this->settings->get('leads.notify_email', ''));
        if ($to === '') {
            return 'off';
        }
        $to = self::headerSafe($to);
        if (filter_var($to, FILTER_VALIDATE_EMAIL) === false) {
            return 'failed';
        }
        $ref = is_string($lead['ref'] ?? null) ? $lead['ref'] : '';
        $subject = self::headerSafe(($test ? '[Test] ' : '') . self::SUBJECT . ($ref !== '' ? ' - Ref ' . $ref : ''));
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
        $headers = array_combine(array_map(self::headerSafe(...), array_keys($headers)), array_map(self::headerSafe(...), array_values($headers)));
        try {
            $ok = (bool) ($this->mailer)($to, $subject, $this->emailBody($lead, $test), $headers);
        } catch (\Throwable $e) {
            $ok = false;
        }
        if (!$ok) {
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: lead email could not be sent');
        }
        return $ok ? 'sent' : 'failed';
    }

    /** "sent", "off" or "failed: <why>" (the reason is for logs only). @param array<string, mixed> $lead */
    public function sendWebhook(array $lead, string $event): string
    {
        $url = trim((string) $this->settings->get('leads.webhook_url', ''));
        if ($url === '') {
            return 'off';
        }
        $target = $this->vet($url);
        if ($target['problem'] !== null) {
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: lead webhook refused (' . $target['problem'] . ')');
            return 'failed: ' . $target['problem'];
        }
        $body = (string) json_encode([
            'event' => $event,
            'lead' => $this->payload($lead),
            'site' => ['name' => (string) $this->settings->get('site.name', ''), 'url' => (string) $this->settings->get('site.url', '')],
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $timestamp = (string) time();
        $delivery = bin2hex(random_bytes(16));
        $headers = [
            'Content-Type' => 'application/json',
            'User-Agent' => 'Yuzu-Webhook/1',
            'X-Yuzu-Event' => $event,
            'X-Yuzu-Timestamp' => $timestamp,
            'X-Yuzu-Delivery' => $delivery,
            'X-Yuzu-Signature' => 't=' . $timestamp . ',v1=' . self::sign((string) ($this->webhookKey)(), $timestamp, $delivery, $body),
        ];
        try {
            if ($this->transport instanceof PinnableTransport) {
                // Connect only to the addresses checked above (no second DNS lookup: no rebinding)
                $options = ['check_ip' => IpGuard::isPublic(...)];
                if ($target['pin'] !== null) {
                    $options['pin'] = [$target['pin']];
                }
                $r = $this->transport->send('POST', $url, $headers, $body, self::TIMEOUT, self::TIMEOUT, $options);
            } else {
                $r = $this->transport->post($url, $headers, $body, self::TIMEOUT, self::TIMEOUT);
            }
        } catch (\Throwable) {
            $r = ['status' => 0, 'timed_out' => false];
        }
        $status = (int) ($r['status'] ?? 0);
        if ($status >= 200 && $status < 300) {
            return 'sent';
        }
        $why = $status > 0 ? (string) $status : (!empty($r['timed_out']) ? 'timeout' : 'network');
        // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
        error_log('Yuzu: lead webhook failed (' . $why . ')');
        return 'failed: ' . $why;
    }

    /**
     * The X-Yuzu-Signature "v1" value: hex HMAC-SHA256 of "<timestamp>.<delivery>.<body>".
     * Receivers recompute it with the webhook key, compare in constant time and reject
     * timestamps more than 5 minutes from their clock (and delivery ids they have seen).
     */
    public static function sign(string $key, string $timestamp, string $delivery, string $body): string
    {
        return hash_hmac('sha256', $timestamp . '.' . $delivery . '.' . $body, $key);
    }

    /**
     * Null when the webhook URL may be called: https, a public host. Every address the host
     * resolves to is checked (no loopback, private, link-local or unique-local addresses).
     */
    public function checkUrl(string $url): ?string
    {
        return $this->vet($url)['problem'];
    }

    /**
     * Resolves and checks the URL once. "pin" is the CURLOPT_RESOLVE entry that makes the
     * request use exactly the checked addresses (null for an IP-literal host).
     *
     * @return array{problem: ?string, pin: ?string}
     */
    private function vet(string $url): array
    {
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($url);
        if (!is_array($p) || strtolower($p['scheme'] ?? '') !== 'https' || empty($p['host']) || isset($p['user']) || isset($p['pass'])
            || preg_match('/[\s<>"\'\\\\]/', $url)) {
            return ['problem' => 'not https', 'pin' => null];
        }
        $host = strtolower(trim($p['host'], '[]'));
        if ($host === 'localhost' || str_ends_with($host, '.localhost')) {
            return ['problem' => 'blocked', 'pin' => null];
        }
        $literal = filter_var($host, FILTER_VALIDATE_IP) !== false;
        $ips = $literal ? [$host] : (array) ($this->resolver)($host);
        if ($ips === []) {
            return ['problem' => 'unresolved', 'pin' => null];
        }
        $addresses = [];
        foreach ($ips as $ip) {
            if (!is_string($ip) || IpGuard::isPrivate($ip)) {
                return ['problem' => 'blocked', 'pin' => null];
            }
            $addresses[] = str_contains($ip, ':') ? '[' . $ip . ']' : $ip;
        }
        $port = (int) ($p['port'] ?? 443);
        return ['problem' => null, 'pin' => $literal ? null : $host . ':' . $port . ':' . implode(',', array_unique($addresses))];
    }

    /** True for addresses a webhook must never reach (also for anything unparseable). See IpGuard. */
    public static function privateIp(string $ip): bool
    {
        return IpGuard::isPrivate($ip);
    }

    /** @return list<string> */
    private static function resolve(string $host): array
    {
        $ips = @gethostbynamel($host) ?: [];
        $v6 = @dns_get_record($host, DNS_AAAA) ?: [];
        foreach ($v6 as $r) {
            if (isset($r['ipv6'])) {
                $ips[] = (string) $r['ipv6'];
            }
        }
        return array_values(array_unique($ips));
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

    /** No CR, LF or other control characters in anything that goes into a mail header. */
    public static function headerSafe(string $value): string
    {
        return trim((string) preg_replace('/[\x00-\x1f\x7f]+/', ' ', $value));
    }

    /** @param array<string, mixed> $lead @return array<string, mixed> */
    private function payload(array $lead): array
    {
        $siteUrl = rtrim((string) $this->settings->get('site.url', ''), '/');
        $page = is_string($lead['page'] ?? null) ? $lead['page'] : null;
        return [
            'id' => (int) ($lead['id'] ?? 0),
            'created_at' => (string) ($lead['created_at'] ?? ''),
            'ref' => $lead['ref'] ?? null,
            'name' => $lead['name'] ?? null,
            'phone' => $lead['phone'] ?? null,
            'email' => $lead['email'] ?? null,
            'message' => $lead['message'] ?? null,
            'fields' => (object) ($lead['fields'] ?? []),
            'page' => $page,
            'page_url' => $page !== null && $siteUrl !== '' ? $siteUrl . $page : null,
            'lang' => $lead['lang'] ?? null,
            'consent_at' => $lead['consent_at'] ?? null,
        ];
    }

    /** Plain text only: visitor values are written as text, never as HTML. @param array<string, mixed> $lead */
    private function emailBody(array $lead, bool $test): string
    {
        $line = static fn (mixed $v): string => trim((string) preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/', ' ', (string) $v));
        $siteName = (string) $this->settings->get('site.name', '');
        $siteUrl = rtrim((string) $this->settings->get('site.url', ''), '/');
        $out = [];
        $out[] = $test ? 'This is a test notification from Yuzu. The details below are made up.' : 'A visitor asked to be contacted through the assistant on ' . ($siteName !== '' ? $siteName : 'your website') . '.';
        $out[] = '';
        $out[] = 'Name: ' . $line($lead['name'] ?? '');
        $out[] = 'Phone: ' . $line($lead['phone'] ?? '');
        if (!empty($lead['email'])) {
            $out[] = 'Email: ' . $line($lead['email']);
        }
        $labels = $this->form->packLabels();
        foreach ((array) ($lead['fields'] ?? []) as $id => $value) {
            $out[] = ($labels[$id] ?? (string) $id) . ': ' . $line($this->form->valueLabel((string) $id, (string) $value));
        }
        if (!empty($lead['message'])) {
            $out[] = '';
            $out[] = 'Message:';
            $out[] = trim((string) preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/', ' ', (string) $lead['message']));
        }
        $out[] = '';
        if (!empty($lead['page'])) {
            $out[] = 'Page: ' . $line(($siteUrl !== '' ? $siteUrl : '') . $lead['page']);
        }
        $out[] = 'Language: ' . $line($lead['lang'] ?? '');
        if (!empty($lead['ref'])) {
            $out[] = 'Chat reference: ' . $line($lead['ref']) . ' (search it under Conversations in the Yuzu admin)';
        }
        $out[] = 'Received: ' . $line($lead['created_at'] ?? '') . ' UTC';
        $out[] = '';
        $out[] = 'The visitor agreed to be contacted about this request. Please handle their details with care.';
        return implode("\n", $out) . "\n";
    }
}

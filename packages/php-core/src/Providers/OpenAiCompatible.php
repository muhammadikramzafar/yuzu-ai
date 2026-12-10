<?php

declare(strict_types=1);

namespace Yuzu\Providers;

use Yuzu\Http\PinnableTransport;
use Yuzu\Http\Transport;
use Yuzu\Support\Scrub;

/**
 * Any provider that speaks the OpenAI chat/completions format: Groq, OpenRouter, Cloudflare
 * Workers AI, Gemini's OpenAI endpoint, OpenAI, Mistral, DeepSeek, xAI, Azure OpenAI (v1),
 * the other OpenAI-compatible presets in providers.json, and custom endpoints.
 */
final class OpenAiCompatible implements Provider
{
    public const AUTH_MODES = ['bearer', 'api-key', 'x-api-key'];

    /**
     * @param array<string, mixed>  $extra       extra request fields (e.g. reasoning_effort)
     * @param array<string, string> $headers     extra request headers
     * @param 'bearer'|'api-key'|'x-api-key' $auth how the key is sent; no key = no auth header
     * @param list<string>          $omit        request fields the model rejects (only "temperature" today)
     * @param 'free'|'paid'         $billing     class of the chain entry; decides how quota errors are read
     * @param array<string, mixed>|null $sendOptions PinnableTransport::send() options (custom endpoint).
     *        When set, the request is only ever made through a PinnableTransport, never unpinned.
     * @param list<string>          $secrets     every credential value, scrubbed from error text (the key is always included)
     */
    public function __construct(
        private readonly string $provider,
        private readonly string $baseUrl,
        private readonly string $key,
        private readonly string $model,
        private readonly Transport $transport,
        private readonly array $extra = [],
        private readonly string $maxTokensParam = 'max_tokens',
        private readonly array $headers = [],
        private readonly string $auth = 'bearer',
        private readonly array $omit = [],
        private readonly string $billing = 'free',
        private readonly ?array $sendOptions = null,
        private readonly array $secrets = [],
    ) {
        if (!in_array($auth, self::AUTH_MODES, true)) {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- exception messages are never echoed to visitors (the API returns generic errors)
            throw new \InvalidArgumentException('Yuzu: unknown auth mode ' . $auth);
        }
        if ($billing !== 'free' && $billing !== 'paid') {
            throw new \InvalidArgumentException('Yuzu: billing must be free or paid');
        }
    }

    public function slot(): string
    {
        return $this->provider . ':' . $this->model;
    }

    public function provider(): string
    {
        return $this->provider;
    }

    public function model(): string
    {
        return $this->model;
    }

    /**
     * Request headers for this provider's auth mode (also used by the model lister).
     *
     * @return array<string, string>
     */
    public static function authHeaders(string $auth, string $key): array
    {
        if ($key === '') {
            return [];
        }
        return match ($auth) {
            'api-key' => ['api-key' => $key],
            'x-api-key' => ['x-api-key' => $key],
            default => ['Authorization' => 'Bearer ' . $key],
        };
    }

    public function generate(array $messages, array $options = []): Result
    {
        $r = new Result();
        $r->provider = $this->provider;
        $r->model = $this->model;
        $r->billing = $this->billing;

        $body = array_merge($this->extra, [
            'model' => $this->model,
            'messages' => $messages,
            $this->maxTokensParam => (int) ($options['max_tokens'] ?? 800),
            'temperature' => (float) ($options['temperature'] ?? 0.4),
        ]);
        foreach ($this->omit as $field) {
            unset($body[$field]);
        }

        // Fixed headers last, so nothing from the catalog can replace the auth or content type
        $headers = array_merge($this->headers, [
            'Content-Type' => 'application/json',
            'Accept' => 'application/json',
        ], self::authHeaders($this->auth, $this->key));
        if ($this->key === '') {
            unset($headers['Authorization'], $headers['api-key'], $headers['x-api-key']);
        }

        $url = rtrim($this->baseUrl, '/') . '/chat/completions';
        $payload = (string) json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $connect = (int) ($options['connect_timeout'] ?? 5);
        $timeout = (int) ($options['timeout'] ?? 25);

        $start = microtime(true);
        if ($this->sendOptions !== null) {
            if (!$this->transport instanceof PinnableTransport) {
                // Never call a pinned endpoint unpinned
                $r->status = 'network';
                $r->error = 'Transport cannot pin this endpoint';
                return $r;
            }
            $response = $this->transport->send('POST', $url, $headers, $payload, $connect, $timeout, $this->sendOptions);
        } else {
            $response = $this->transport->post($url, $headers, $payload, $connect, $timeout);
        }
        $r->latencyMs = (int) round((microtime(true) - $start) * 1000);

        if ($response['status'] === 0) {
            $r->status = $response['timed_out'] ? 'timeout' : 'network';
            $r->error = $this->scrub((string) ($response['error'] ?? 'No response'));
            return $r;
        }

        $r->httpStatus = $response['status'];
        $retry = $response['headers']['retry-after'] ?? null;
        if ($retry !== null && ctype_digit($retry)) {
            $r->retryAfter = (int) $retry;
        }

        $json = json_decode($response['body'], true);
        $json = is_array($json) ? $json : [];

        if ($response['status'] !== 200) {
            $code = $response['status'];
            $r->status = match (true) {
                $code === 429 => 'rate_limited',
                $code === 401, $code === 403 => 'auth',
                $code === 404 => 'not_found',
                $code >= 500 => 'server_error',
                default => 'bad_request',
            };
            $error = is_array($json['error'] ?? null) ? $json['error'] : (is_array($json[0]['error'] ?? null) ? $json[0]['error'] : []);
            $message = is_string($error['message'] ?? null) ? $error['message'] : '';
            $errorCode = strtolower((is_string($error['code'] ?? null) ? $error['code'] : '') . ' ' . (is_string($error['type'] ?? null) ? $error['type'] : ''));
            if ($this->billing === 'paid' && ($code === 402 || str_contains($errorCode, 'insufficient_quota'))) {
                // The owner's account can't pay: rest this entry, don't retry it
                $r->status = 'billing';
            } elseif ($r->status === 'bad_request' && preg_match('/quota|rate.?limit|exhausted|credits|neurons/i', $message . ' ' . $errorCode)) {
                // Free tiers report an exhausted quota as 400/402 with a quota message
                $r->status = 'rate_limited';
            }
            $r->error = $this->scrub('HTTP ' . $code . ($message !== '' ? ': ' . $message : ''));
            return $r;
        }

        $choice = $json['choices'][0] ?? [];
        $text = $choice['message']['content'] ?? null;
        if (is_array($text)) { // content parts
            $text = implode('', array_map(static fn ($p) => is_array($p) ? (string) ($p['text'] ?? '') : '', $text));
        }
        $finish = (string) ($choice['finish_reason'] ?? '');

        if (isset($json['usage']) && is_array($json['usage'])) {
            $u = $json['usage'];
            $r->inputTokens = isset($u['prompt_tokens']) && is_numeric($u['prompt_tokens']) ? max(0, (int) $u['prompt_tokens']) : null;
            $r->outputTokens = isset($u['completion_tokens']) && is_numeric($u['completion_tokens']) ? max(0, (int) $u['completion_tokens']) : null;
            $r->totalTokens = isset($u['total_tokens']) && is_numeric($u['total_tokens']) ? max(0, (int) $u['total_tokens']) : null;
        }

        if (!is_string($text) || trim($text) === '') {
            $r->status = $finish === 'content_filter' ? 'refused' : 'malformed';
            $r->error = 'Empty reply' . ($finish !== '' ? ' (finish_reason ' . $this->scrub($finish) . ')' : '');
            return $r;
        }

        $r->ok = true;
        $r->status = 'ok';
        $r->text = trim($text);
        return $r;
    }

    /** Never let a key echoed back in an error message reach the logs. */
    private function scrub(string $message): string
    {
        return Scrub::secrets($message, array_merge([$this->key], $this->secrets));
    }
}

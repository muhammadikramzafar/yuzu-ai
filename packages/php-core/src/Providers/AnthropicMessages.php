<?php

declare(strict_types=1);

namespace Yuzu\Providers;

use Yuzu\Http\Transport;
use Yuzu\Support\Scrub;

/**
 * Anthropic's Messages API (spec v0.2, 1.5): POST {base}messages with the key in x-api-key.
 * Always a paid provider: there is no free tier.
 */
final class AnthropicMessages implements Provider
{
    /**
     * @param array<string, mixed>  $extra   model options merged into the body (from the catalog)
     * @param array<string, string> $headers catalog headers (anthropic-version)
     * @param list<string>          $omit    request fields the model rejects (only "temperature" today)
     * @param list<string>          $secrets every credential value, scrubbed from error text (the key is always included)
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
        private readonly array $omit = [],
        private readonly array $secrets = [],
    ) {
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
     * OpenAI-style messages to Anthropic's shape: system messages joined into "system",
     * leading assistant messages dropped, same-role neighbours joined with a blank line.
     *
     * @param list<array{role: string, content: string}> $messages
     * @return array{system: string, messages: list<array{role: string, content: string}>}
     */
    public static function convert(array $messages): array
    {
        $system = [];
        $out = [];
        foreach ($messages as $m) {
            $role = (string) ($m['role'] ?? '');
            $content = (string) ($m['content'] ?? '');
            if ($role === 'system') {
                if (trim($content) !== '') {
                    $system[] = $content;
                }
                continue;
            }
            if ($role !== 'user' && $role !== 'assistant') {
                continue;
            }
            if ($out === [] && $role === 'assistant') {
                continue; // the API wants the first message from the user
            }
            $last = count($out) - 1;
            if ($last >= 0 && $out[$last]['role'] === $role) {
                $out[$last]['content'] .= "\n\n" . $content;
                continue;
            }
            $out[] = ['role' => $role, 'content' => $content];
        }
        return ['system' => implode("\n\n", $system), 'messages' => $out];
    }

    public function generate(array $messages, array $options = []): Result
    {
        $r = new Result();
        $r->provider = $this->provider;
        $r->model = $this->model;
        $r->billing = 'paid';

        $converted = self::convert($messages);
        $body = array_merge($this->extra, [
            'model' => $this->model,
            $this->maxTokensParam => (int) ($options['max_tokens'] ?? 800),
            'temperature' => (float) ($options['temperature'] ?? 0.4),
            'messages' => $converted['messages'],
        ]);
        if ($converted['system'] !== '') {
            $body['system'] = $converted['system'];
        }
        foreach ($this->omit as $field) {
            unset($body[$field]);
        }

        $headers = array_merge($this->headers, [
            'x-api-key' => $this->key,
            'content-type' => 'application/json',
            'accept' => 'application/json',
        ]);
        $headers['anthropic-version'] ??= '2023-06-01';

        $start = microtime(true);
        $response = $this->transport->post(
            rtrim($this->baseUrl, '/') . '/messages',
            $headers,
            (string) json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            (int) ($options['connect_timeout'] ?? 5),
            (int) ($options['timeout'] ?? 25),
        );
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
            $error = is_array($json['error'] ?? null) ? $json['error'] : [];
            $type = is_string($error['type'] ?? null) ? $error['type'] : '';
            $message = is_string($error['message'] ?? null) ? $error['message'] : '';
            $r->status = match (true) {
                $code === 429 || $type === 'rate_limit_error' => 'rate_limited',
                $code === 529 || $type === 'overloaded_error' || $type === 'api_error' || $code >= 500 => 'server_error',
                $code === 401 || $code === 403 || $type === 'authentication_error' || $type === 'permission_error' => 'auth',
                $code === 402 || ($code === 400 && preg_match('/credit balance|billing/i', $message) === 1) => 'billing',
                $code === 404 || $type === 'not_found_error' => 'not_found',
                default => 'bad_request',
            };
            $r->error = $this->scrub('HTTP ' . $code . ($message !== '' ? ': ' . $message : ''));
            return $r;
        }

        $text = '';
        foreach ((array) ($json['content'] ?? []) as $block) {
            if (is_array($block) && ($block['type'] ?? null) === 'text' && is_string($block['text'] ?? null)) {
                $text .= $block['text'];
            }
        }

        $u = is_array($json['usage'] ?? null) ? $json['usage'] : null;
        if ($u !== null) {
            $part = static fn (string $k): int => isset($u[$k]) && is_numeric($u[$k]) ? max(0, (int) $u[$k]) : 0;
            if (isset($u['input_tokens']) && is_numeric($u['input_tokens'])) {
                $r->inputTokens = $part('input_tokens') + $part('cache_creation_input_tokens') + $part('cache_read_input_tokens');
            }
            if (isset($u['output_tokens']) && is_numeric($u['output_tokens'])) {
                $r->outputTokens = $part('output_tokens');
            }
            if ($r->inputTokens !== null && $r->outputTokens !== null) {
                $r->totalTokens = $r->inputTokens + $r->outputTokens;
            }
        }

        $stop = is_string($json['stop_reason'] ?? null) ? $json['stop_reason'] : '';
        if ($stop === 'refusal') {
            $r->status = 'refused';
            $r->error = 'Refused (stop_reason refusal)';
            return $r;
        }
        if (trim($text) === '') {
            $r->status = 'malformed';
            $r->error = 'Empty reply' . ($stop !== '' ? ' (stop_reason ' . $this->scrub($stop) . ')' : '');
            return $r;
        }

        $r->ok = true;
        $r->status = 'ok';
        $r->text = trim($text);
        return $r;
    }

    private function scrub(string $message): string
    {
        return Scrub::secrets($message, array_merge([$this->key], $this->secrets));
    }
}

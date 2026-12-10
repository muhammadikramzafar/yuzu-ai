<?php

declare(strict_types=1);

namespace Yuzu\Http;

final class Response
{
    /** @param array<string, string> $headers */
    public function __construct(
        public readonly int $status,
        public readonly array $headers = [],
        public readonly string $body = '',
    ) {
    }

    /** @param array<string, mixed> $data */
    public static function json(int $status, array $data): self
    {
        return new self($status, ['Content-Type' => 'application/json; charset=utf-8'], (string) json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    }

    public static function noContent(): self
    {
        return new self(204);
    }

    public function withHeader(string $name, string $value): self
    {
        return new self($this->status, array_merge($this->headers, [$name => $value]), $this->body);
    }

    /** @param array<string, string> $headers */
    public function withHeaders(array $headers): self
    {
        return new self($this->status, array_merge($this->headers, $headers), $this->body);
    }

    /** @return array<string, mixed>|null */
    public function data(): ?array
    {
        $d = json_decode($this->body, true);
        return is_array($d) ? $d : null;
    }

    /** Sends the response with plain PHP (used by the standalone and dev servers). */
    public function send(): void
    {
        http_response_code($this->status);
        foreach ($this->headers as $name => $value) {
            header($name . ': ' . $value);
        }
        // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- body is already-encoded JSON/HTML built by the core, sent only by the standalone and dev servers
        echo $this->body;
    }
}

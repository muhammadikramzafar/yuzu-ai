<?php

declare(strict_types=1);

namespace Yuzu\Providers;

/** One AI model on one provider. Server-side only: keys never reach the browser. */
interface Provider
{
    /**
     * @param list<array{role: string, content: string}> $messages OpenAI-style, system first
     * @param array{max_tokens?: int, temperature?: float, connect_timeout?: int, timeout?: int} $options
     */
    public function generate(array $messages, array $options = []): Result;

    /** Unique slot name, e.g. "groq:openai/gpt-oss-20b"; used for cooldowns and usage logs. */
    public function slot(): string;

    public function provider(): string;

    public function model(): string;
}

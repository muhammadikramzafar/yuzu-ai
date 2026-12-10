<?php

declare(strict_types=1);

namespace Yuzu\Providers;

/**
 * Development and tests only: answers without any AI service.
 * A message containing "#429", "#timeout" or "#500" makes this mock fail that way,
 * so the fallback to the next provider can be tried by hand. "#lead" and "#noinfo" end the
 * reply with the [[lead]] or [[no-info]] marker, to try the lead form.
 */
final class MockProvider implements Provider
{
    public function __construct(private readonly string $name = 'mock')
    {
    }

    public function slot(): string
    {
        return $this->name . ':mock';
    }

    public function provider(): string
    {
        return $this->name;
    }

    public function model(): string
    {
        return 'mock';
    }

    public function generate(array $messages, array $options = []): Result
    {
        $r = new Result();
        $r->provider = $this->name;
        $r->model = 'mock';
        $r->latencyMs = 1;

        $last = '';
        $system = '';
        foreach ($messages as $m) {
            if ($m['role'] === 'user') {
                $last = $m['content'];
            } elseif ($m['role'] === 'system') {
                $system = $m['content'];
            }
        }

        // Only the first mock in the chain fails on demand, so the next one can answer
        if ($this->name === 'mock') {
            foreach (['#429' => ['rate_limited', 429], '#timeout' => ['timeout', null], '#500' => ['server_error', 500]] as $tag => [$status, $http]) {
                if (str_contains($last, $tag)) {
                    $r->status = $status;
                    $r->httpStatus = $http;
                    $r->error = 'Simulated ' . $status;
                    return $r;
                }
            }
        }

        $facts = '';
        $pos = strpos($system, "\nSITE FACTS\n");
        if ($pos !== false) {
            $facts = trim(mb_substr(substr($system, $pos + 12), 0, 600));
        }

        $r->ok = true;
        $r->status = 'ok';
        $r->text = "**Test mode** — no AI key is set, so this is a sample reply from the `{$this->name}` provider.\n\n"
            . 'You asked: "' . mb_substr($last, 0, 200) . '"'
            . ($facts !== '' ? "\n\nThe AI would see these site facts:\n\n" . $facts : '');
        if (str_contains($last, '#lead')) {
            $r->text .= "

I can pass your details to the team.
[[lead]]";
        }
        if (str_contains($last, '#noinfo')) {
            $r->text .= "
[[no-info]]";
        }
        $r->inputTokens = (int) ceil(mb_strlen($system . $last) / 4);
        $r->outputTokens = (int) ceil(mb_strlen($r->text) / 4);
        $r->totalTokens = $r->inputTokens + $r->outputTokens;
        return $r;
    }
}

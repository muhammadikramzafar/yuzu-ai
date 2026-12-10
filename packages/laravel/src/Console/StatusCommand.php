<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Console;

use Illuminate\Console\Command;
use Yuzu\Laravel\Http\YuzuController;
use Yuzu\Laravel\YuzuFactory;
use Yuzu\Yuzu;

final class StatusCommand extends Command
{
    protected $signature = 'yuzu:status';

    protected $description = 'Show whether Yuzu is ready: storage, AI providers, search index and crawl';

    public function handle(Yuzu $yuzu): int
    {
        $storage = YuzuFactory::$storage;
        $providers = array_map(static fn ($p) => $p->slot(), $yuzu->providers());
        $skipped = $yuzu->skippedProviders();
        $stats = $yuzu->index()->stats();
        $site = (string) $yuzu->settings()->get('site.url', '');
        $crawl = $site !== '' ? $yuzu->crawler()->status() : null;

        $rows = [
            ['Version', Yuzu::VERSION],
            ['Storage', $storage['driver'] . ' (' . $storage['where'] . ', tables ' . $storage['prefix'] . '*)'],
            ['Site', $site !== '' ? $site : '(not set)'],
            ['Dev mode', $yuzu->dev() ? 'on (mock answers without keys)' : 'off'],
            ['Assistant', $yuzu->settings()->bool('enabled', true) ? 'enabled' : 'switched off in the panel'],
            ['Providers', $providers !== [] ? implode(' -> ', $providers) : 'none: add a key in the panel'],
            ['Not used', $skipped !== [] ? implode('; ', $skipped) : '-'],
            ['Index', $stats['documents'] . ' pages, ' . $stats['chunks'] . ' chunks' . ($stats['last_fetched'] ? ', last ' . $stats['last_fetched'] . ' UTC' : '')],
            ['Crawl', $crawl !== null ? $crawl['state'] . ' (' . $crawl['done'] . ' done, ' . $crawl['queued'] . ' queued, ' . $crawl['error'] . ' errors)' : '-'],
            ['Admin', url((string) config('yuzu.admin.prefix', 'yuzu-admin')) . '/ (' . (YuzuController::gateMode() ? 'Gate "' . config('yuzu.admin.gate', 'viewYuzu') . '"' : 'password') . ')'],
            ['Widget', url((string) config('yuzu.api.prefix', 'yuzu')) . '/widget.js'],
        ];
        $this->newLine();
        foreach ($rows as [$label, $value]) {
            $this->components->twoColumnDetail($label, $value);
        }
        $this->newLine();
        return $providers !== [] ? self::SUCCESS : self::FAILURE;
    }
}

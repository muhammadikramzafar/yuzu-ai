<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Console;

use Illuminate\Console\Command;
use Yuzu\Yuzu;

final class CleanupCommand extends Command
{
    protected $signature = 'yuzu:cleanup';

    protected $description = 'Delete chats, usage rows and leads older than the retention settings';

    public function handle(Yuzu $yuzu): int
    {
        // Store::cleanup() answers [conversations, usage rows, expired state rows, leads]
        $deleted = array_values($yuzu->cleanup());
        $labels = ['conversations', 'usage rows', 'expired limit rows', 'leads'];
        $parts = [];
        foreach ($labels as $i => $label) {
            $parts[] = (int) ($deleted[$i] ?? 0) . ' ' . $label;
        }
        $this->info('Cleanup done: ' . implode(', ', $parts) . ' deleted.');
        return self::SUCCESS;
    }
}

<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Console;

use Illuminate\Console\Command;
use Yuzu\Yuzu;

final class CrawlCommand extends Command
{
    protected $signature = 'yuzu:crawl {--max=200 : Most pages to read} {--url= : Site address (default: the site.url setting)}';

    protected $description = 'Read the site (sitemaps, robots.txt) into the assistant\'s search index';

    public function handle(Yuzu $yuzu): int
    {
        $max = max(1, min(5000, (int) $this->option('max')));
        $options = array_merge((array) config('yuzu.crawler', []), ['max_pages' => $max]);
        if (is_string($this->option('url')) && $this->option('url') !== '') {
            $options['site_url'] = $this->option('url');
        }
        try {
            $crawler = $yuzu->crawler($options);
        } catch (\InvalidArgumentException $e) {
            $this->error($e->getMessage());
            return self::FAILURE;
        }

        $start = $crawler->start();
        $this->info('Crawl started: ' . $start['queued'] . ' pages queued, ' . $start['sitemaps'] . ' sitemaps read.');
        $totals = ['processed' => 0, 'indexed' => 0, 'errors' => 0, 'skipped' => 0];
        do {
            $step = $crawler->step(10.0);
            foreach ($totals as $k => $v) {
                $totals[$k] = $v + (int) ($step[$k] ?? 0);
            }
            $this->line(sprintf(
                '  %d read, %d indexed, %d skipped, %d errors, %d queued',
                $totals['processed'],
                $totals['indexed'],
                $totals['skipped'],
                $totals['errors'],
                (int) $step['queued'],
            ));
        } while (!$step['done']);

        $stats = $yuzu->index()->stats();
        $this->info('Done. The index has ' . $stats['documents'] . ' pages (' . $stats['chunks'] . ' chunks).');
        return self::SUCCESS;
    }
}

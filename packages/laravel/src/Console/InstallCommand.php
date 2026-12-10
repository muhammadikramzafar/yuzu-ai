<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Console;

use Illuminate\Console\Command;
use Yuzu\Laravel\View\Widget;
use Yuzu\Support\Crypto;
use Yuzu\Yuzu;

final class InstallCommand extends Command
{
    protected $signature = 'yuzu:install';

    protected $description = 'Set up Yuzu AI: create YUZU_SECRET, create or upgrade its tables, show how to open the panel and add the widget';

    public function handle(): int
    {
        if ((string) config('yuzu.secret') === '') {
            if (!$this->writeSecret()) {
                return self::FAILURE;
            }
        } else {
            $this->line('YUZU_SECRET is set.');
        }

        $this->laravel->forgetInstance(Yuzu::class);
        /** @var Yuzu $yuzu */
        $yuzu = $this->laravel->make(Yuzu::class);
        $version = $yuzu->install();
        $this->info('Database ready (schema version ' . $version . ').');

        $admin = url((string) config('yuzu.admin.prefix', 'yuzu-admin')) . '/';
        $this->newLine();
        if (config('yuzu.admin.auth', 'gate') === 'password') {
            $this->line('Admin panel: ' . $admin);
            $this->line('Setup code (the first visit asks for it): <options=bold>' . $yuzu->crypto()->setupCode() . '</>');
        } else {
            $this->line('Admin panel: ' . $admin . ' (for users allowed by the "' . config('yuzu.admin.gate', 'viewYuzu') . '" Gate)');
            $this->line('Define the Gate in a service provider, e.g. AppServiceProvider::boot():');
            $this->line("  Gate::define('" . config('yuzu.admin.gate', 'viewYuzu') . "', fn (\$user) => in_array(\$user->email, ['you@example.com'], true));");
        }

        $this->newLine();
        $this->line('Add the widget to your layout, before </body>:');
        $this->line('  @yuzu        (or <x-yuzu />)');
        $this->line('  which outputs: ' . Widget::tag());
        $this->newLine();
        $this->line('Then paste a free AI key in the panel (or set YUZU_GROQ_KEY) and crawl your site: php artisan yuzu:crawl');
        return self::SUCCESS;
    }

    private function writeSecret(): bool
    {
        $secret = Crypto::generateSecret();
        if ($this->laravel->configurationIsCached()) {
            $this->error('The configuration is cached: add YUZU_SECRET to your environment, then run `php artisan config:cache` again.');
            return false;
        }
        $file = $this->laravel->environmentFilePath();
        if (!is_file($file) || !is_writable($file)) {
            $this->error('No writable .env file. Add this line to your environment, keep it secret and never change it:');
            $this->line('YUZU_SECRET=' . $secret);
            return false;
        }
        $env = (string) file_get_contents($file);
        if (preg_match('/^YUZU_SECRET=(.*)$/m', $env, $m) && trim($m[1], " \t\"'") !== '') {
            // In .env but not loaded (e.g. a stale environment): don't overwrite a secret in use
            $this->error('YUZU_SECRET is in .env but not loaded; check your environment.');
            return false;
        }
        $line = 'YUZU_SECRET=' . $secret;
        $env = preg_match('/^YUZU_SECRET=.*$/m', $env)
            ? (string) preg_replace('/^YUZU_SECRET=.*$/m', $line, $env)
            : rtrim($env, "\r\n") . PHP_EOL . PHP_EOL . $line . PHP_EOL;
        file_put_contents($file, $env, LOCK_EX);
        config(['yuzu.secret' => $secret]);
        $this->info('YUZU_SECRET written to .env. Back it up with your other secrets: it encrypts saved keys and leads.');
        return true;
    }
}

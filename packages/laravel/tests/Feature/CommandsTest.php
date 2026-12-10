<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Feature;

use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\Facades\DB;
use Yuzu\Http\Transport;
use Yuzu\Laravel\Tests\TestCase;
use Yuzu\Laravel\YuzuFactory;
use Yuzu\Yuzu;

final class CommandsTest extends TestCase
{
    public function test_install_writes_the_secret_into_env_once(): void
    {
        $dir = sys_get_temp_dir() . '/yuzu-laravel-' . bin2hex(random_bytes(4));
        mkdir($dir);
        file_put_contents($dir . '/.env', "APP_NAME=Shop\nYUZU_SECRET=\n");
        $this->app->useEnvironmentPath($dir);
        config(['yuzu.secret' => '']);
        $this->app->forgetInstance(Yuzu::class);

        $this->artisan('yuzu:install')
            ->expectsOutputToContain('YUZU_SECRET written to .env')
            ->expectsOutputToContain('Database ready')
            ->expectsOutputToContain('data-api="http://localhost/yuzu/"')
            ->assertSuccessful();
        $env = (string) file_get_contents($dir . '/.env');
        $this->assertMatchesRegularExpression('/^YUZU_SECRET=[a-f0-9]{64}$/m', $env);
        $this->assertSame(1, substr_count($env, 'YUZU_SECRET='));
        $this->assertStringContainsString('APP_NAME=Shop', $env);

        // Second run: the secret is loaded, nothing changes
        $this->artisan('yuzu:install')->expectsOutputToContain('YUZU_SECRET is set.')->assertSuccessful();
        $this->assertSame($env, (string) file_get_contents($dir . '/.env'));
        @unlink($dir . '/.env');
        @rmdir($dir);
    }

    public function test_install_in_password_mode_prints_the_setup_code(): void
    {
        config(['yuzu.admin.auth' => 'password']);
        $this->artisan('yuzu:install')
            ->expectsOutputToContain($this->yuzu()->crypto()->setupCode())
            ->assertSuccessful();
    }

    public function test_status_cleanup(): void
    {
        $this->artisan('yuzu:status')->expectsOutputToContain('mock:mock')->assertSuccessful();

        $this->yuzu()->store(); // tables exist
        DB::table('yuzu_conversations')->insert([
            'token' => str_repeat('c', 32), 'message_count' => 0,
            'created_at' => '2020-01-01 00:00:00', 'last_message_at' => '2020-01-01 00:00:00',
        ]);
        $this->artisan('yuzu:cleanup')->expectsOutputToContain('1 conversations')->assertSuccessful();
        $this->assertSame(0, DB::table('yuzu_conversations')->count());
    }

    public function test_crawl_loops_until_done(): void
    {
        YuzuFactory::extend(static fn (array $o) => $o + ['transport' => new FakeSite()]);
        $this->app->forgetInstance(Yuzu::class);

        $this->artisan('yuzu:crawl', ['--max' => 10])
            ->expectsOutputToContain('Crawl started')
            ->expectsOutputToContain('Done. The index has 2 pages')
            ->assertSuccessful();
        $this->assertNotSame([], $this->yuzu()->index()->search('opening hours villa'));
    }

    public function test_scheduler_registers_cleanup_and_crawl(): void
    {
        $events = collect($this->app->make(Schedule::class)->events())->map(fn ($e) => [$e->command, $e->expression]);
        $commands = $events->map(fn ($e) => $e[0])->implode("\n");
        $this->assertStringContainsString('yuzu:cleanup', $commands);
        $this->assertStringContainsString('yuzu:crawl', $commands);
        $this->assertStringContainsString('--max=200', $commands);
        $this->assertSame('0 0 * * *', $events->first(fn ($e) => str_contains((string) $e[0], 'yuzu:cleanup'))[1]);
    }
}

/** Two linked pages, no robots.txt or sitemap. */
final class FakeSite implements Transport
{
    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        return ['status' => 0, 'headers' => [], 'body' => '', 'error' => 'offline', 'timed_out' => false];
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        $pages = [
            'https://shop.example/' => '<html lang="en"><head><title>Palm Homes</title></head><body><main><h1>Palm Homes</h1><p>We sell villas and apartments in Dubai. Our office opening hours are 9 to 6, Sunday to Thursday.</p><a href="/villas">Villas</a></main></body></html>',
            'https://shop.example/villas' => '<html lang="en"><head><title>Villas</title></head><body><main><h1>Villas</h1><p>Four bedroom villa in Dubai Hills with a private garden and pool, ready to move in.</p></main></body></html>',
        ];
        if (isset($pages[$url])) {
            return ['status' => 200, 'headers' => ['content-type' => 'text/html; charset=utf-8'], 'body' => $pages[$url], 'error' => null, 'timed_out' => false];
        }
        return ['status' => 404, 'headers' => ['content-type' => 'text/plain'], 'body' => '', 'error' => null, 'timed_out' => false];
    }
}

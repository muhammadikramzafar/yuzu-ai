<?php

declare(strict_types=1);

namespace Yuzu\Laravel;

use Illuminate\Console\Scheduling\Event;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\ServiceProvider;
use Illuminate\View\Compilers\BladeCompiler;
use Yuzu\Laravel\Console\CleanupCommand;
use Yuzu\Laravel\Console\CrawlCommand;
use Yuzu\Laravel\Console\InstallCommand;
use Yuzu\Laravel\Console\StatusCommand;
use Yuzu\Laravel\Http\Middleware\AuthorizeYuzuAdmin;
use Yuzu\Laravel\Http\YuzuController;
use Yuzu\Laravel\View\Widget;
use Yuzu\Yuzu;

final class YuzuServiceProvider extends ServiceProvider
{
    /** Laravel's CSRF middleware; excluding the base class also excludes the app's subclasses. */
    private const CSRF_MIDDLEWARE = 'Illuminate\Foundation\Http\Middleware\VerifyCsrfToken';

    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__ . '/../config/yuzu.php', 'yuzu');

        // Built on first use only: requests that never touch Yuzu don't open anything
        $this->app->singleton(Yuzu::class, static fn ($app) => (new YuzuFactory($app))->make());
        $this->app->alias(Yuzu::class, 'yuzu');
    }

    public function boot(): void
    {
        $this->publishes([__DIR__ . '/../config/yuzu.php' => $this->app->configPath('yuzu.php')], 'yuzu-config');

        if (!$this->app->routesAreCached()) {
            $this->registerRoutes();
        }

        $this->callAfterResolving('blade.compiler', static function (BladeCompiler $blade): void {
            $blade->directive('yuzu', static fn (string $expression): string => '<?php echo \\' . Widget::class . '::tag(' . ($expression !== '' ? $expression : '[]') . '); ?>');
            $blade->component('yuzu', Widget::class);
        });

        if ($this->app->runningInConsole()) {
            $this->commands([InstallCommand::class, CrawlCommand::class, CleanupCommand::class, StatusCommand::class]);
            $this->callAfterResolving(Schedule::class, fn (Schedule $schedule) => $this->schedule($schedule));
        }
    }

    private function registerRoutes(): void
    {
        $config = $this->app['config'];

        Route::group([
            'prefix' => trim((string) $config->get('yuzu.api.prefix', 'yuzu'), '/'),
            'domain' => $config->get('yuzu.api.domain'),
            'middleware' => (array) $config->get('yuzu.api.middleware', []),
        ], static function (): void {
            Route::any('{path?}', [YuzuController::class, 'api'])->where('path', '.*')->name('yuzu.api');
        });

        if (!$config->get('yuzu.admin.enabled', true)) {
            return;
        }
        Route::group([
            'prefix' => trim((string) $config->get('yuzu.admin.prefix', 'yuzu-admin'), '/'),
            'domain' => $config->get('yuzu.admin.domain'),
            'middleware' => array_merge((array) $config->get('yuzu.admin.middleware', ['web']), [AuthorizeYuzuAdmin::class]),
        ], static function (): void {
            // The panel sends its CSRF token as X-Yuzu-CSRF and the core checks it (CallbackAuth in
            // gate mode: the session token; PasswordAuth otherwise), together with Origin and
            // Sec-Fetch-Site, so Laravel's own check (which only knows _token/X-CSRF-TOKEN) is skipped here.
            Route::any('{path?}', [YuzuController::class, 'admin'])
                ->where('path', '.*')
                ->name('yuzu.admin')
                ->withoutMiddleware([self::CSRF_MIDDLEWARE]);
        });
    }

    private function schedule(Schedule $schedule): void
    {
        $config = $this->app['config'];
        if ((string) $config->get('yuzu.secret') === '') {
            return;
        }
        $cleanup = $config->get('yuzu.schedule.cleanup', 'daily');
        if ($cleanup) {
            self::frequency($schedule->command('yuzu:cleanup'), (string) $cleanup)->withoutOverlapping();
        }
        $crawl = $config->get('yuzu.schedule.crawl', 'weekly');
        if ($crawl) {
            $max = max(1, (int) $config->get('yuzu.schedule.crawl_max', 200));
            self::frequency($schedule->command('yuzu:crawl', ['--max' => $max]), (string) $crawl)->withoutOverlapping(120);
        }
    }

    /** 'daily', 'dailyAt:03:30', 'weeklyOn:1,4:00' or a cron expression. */
    public static function frequency(Event $event, string $spec): Event
    {
        $spec = trim($spec);
        if (preg_match('/^\S+(\s+\S+){4}$/', $spec)) {
            return $event->cron($spec);
        }
        [$method, $args] = array_pad(explode(':', $spec, 2), 2, null);
        $allowed = ['everyMinute', 'everyFiveMinutes', 'everyTenMinutes', 'everyFifteenMinutes', 'everyThirtyMinutes', 'hourly', 'hourlyAt',
            'daily', 'dailyAt', 'twiceDaily', 'weekly', 'weeklyOn', 'monthly', 'monthlyOn', 'quarterly', 'yearly', 'weekdays', 'weekends'];
        if (!in_array($method, $allowed, true)) {
            throw new \InvalidArgumentException('Yuzu: unknown schedule "' . $spec . '"');
        }
        $params = $args !== null && $args !== '' ? array_map(static fn ($a) => is_numeric($a) ? (int) $a : $a, explode(',', $args)) : [];
        return $event->{$method}(...$params);
    }
}

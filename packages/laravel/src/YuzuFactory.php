<?php

declare(strict_types=1);

namespace Yuzu\Laravel;

use Illuminate\Contracts\Container\Container;
use Illuminate\Contracts\Events\Dispatcher;
use Illuminate\Contracts\Mail\Mailer;
use Illuminate\Database\ConnectionResolverInterface;
use Illuminate\Http\Request as LaravelRequest;
use Illuminate\Mail\Message;
use RuntimeException;
use Yuzu\Laravel\Events\LeadCreated;
use Yuzu\Laravel\Http\Bridge;
use Yuzu\Store\Database;
use Yuzu\Yuzu;

/** Builds the Yuzu core from config/yuzu.php and the app's database, mailer and events. */
final class YuzuFactory
{
    /** How the last instance stores its data, for yuzu:status. @var array{driver: string, where: string, prefix: string} */
    public static array $storage = ['driver' => '', 'where' => '', 'prefix' => ''];

    /** @var list<callable(array<string, mixed>, Container): array<string, mixed>> */
    private static array $extensions = [];

    public function __construct(private readonly Container $app)
    {
    }

    /**
     * Changes the core options before Yuzu is built: your own knowledge sources, providers,
     * a transport, etc. Call it from a service provider's register() or boot():
     *
     *   YuzuFactory::extend(fn (array $options) => $options + ['sources' => [new CallbackSource(...)]]);
     *
     * @param callable(array<string, mixed>, Container): array<string, mixed> $callback
     */
    public static function extend(callable $callback): void
    {
        self::$extensions[] = $callback;
    }

    /** Forgets the extend() callbacks (tests). */
    public static function flush(): void
    {
        self::$extensions = [];
    }

    public function make(): Yuzu
    {
        /** @var array<string, mixed> $cfg */
        $cfg = (array) $this->app['config']->get('yuzu', []);
        $secret = (string) ($cfg['secret'] ?? '');
        if ($secret === '') {
            throw new RuntimeException('Yuzu: YUZU_SECRET is not set. Run `php artisan yuzu:install`.');
        }

        $options = [
            'secret' => $secret,
            'database' => $this->database((array) ($cfg['database'] ?? [])),
            'config' => self::withoutNulls((array) ($cfg['config'] ?? [])),
            'keys' => self::withoutNulls((array) ($cfg['keys'] ?? [])),
            'dev' => self::devAllowed($this->app, (bool) ($cfg['dev'] ?? false)),
            'on_lead' => function (array $lead): bool {
                $this->app->make(Dispatcher::class)->dispatch(new LeadCreated($lead));
                return true;
            },
        ];
        // The visitor's country (Gemini free-tier routing), when a host source is configured. Bridge
        // also puts it on each Request; this option is the core's fallback and makes a configured
        // source authoritative (its null means unknown, the Cloudflare header is then not consulted).
        $geo = (array) ($cfg['geo'] ?? []);
        if (Bridge::geoConfigured($geo)) {
            $options['country'] = function (mixed $request = null) use ($geo): ?string {
                $current = $this->app->bound('request') ? $this->app->make('request') : null;
                return $current instanceof LaravelRequest ? Bridge::country($current, $geo) : null;
            };
        }
        if (($cfg['mail']['enabled'] ?? true) && $this->app->bound('mail.manager')) {
            $options['mailer'] = $this->mailer();
            if (!empty($cfg['mail']['from'])) {
                $options['mail_from'] = (string) $cfg['mail']['from'];
            }
        }
        foreach (self::$extensions as $extension) {
            $options = $extension($options, $this->app);
        }
        return new Yuzu($options);
    }

    /** Dev mode only on a local machine with debugging on, whatever the config says. */
    public static function devAllowed(Container $app, bool $wanted): bool
    {
        return $wanted
            && method_exists($app, 'environment') && $app->environment('local')
            && (bool) $app['config']->get('app.debug');
    }

    /** @param array<string, mixed> $c */
    private function database(array $c): Database
    {
        $prefix = (string) ($c['prefix'] ?? 'yuzu_');
        $sqlite = (string) ($c['sqlite'] ?? '');
        if ($sqlite === '') {
            $connection = $this->app->make(ConnectionResolverInterface::class)->connection($c['connection'] ?? null);
            $pdo = $connection->getPdo();
            $driver = (string) $pdo->getAttribute(\PDO::ATTR_DRIVER_NAME);
            if (in_array($driver, ['mysql', 'sqlite'], true)) {
                self::$storage = ['driver' => $driver, 'where' => 'connection "' . $connection->getName() . '"', 'prefix' => $prefix];
                return new Database($pdo, $prefix);
            }
            $sqlite = (string) ($c['sqlite_fallback'] ?? '');
            if ($sqlite === '') {
                throw new RuntimeException('Yuzu: the "' . $driver . '" database is not supported; set YUZU_SQLITE to a file path');
            }
        }
        self::$storage = ['driver' => 'sqlite', 'where' => $sqlite, 'prefix' => $prefix];
        return Database::sqlite($sqlite, $prefix);
    }

    /** The core's mailer(to, subject, body, headers): bool, sent with Laravel's mailer as plain text. */
    private function mailer(): \Closure
    {
        return function (string $to, string $subject, string $body, array $headers): bool {
            $this->app->make(Mailer::class)->raw($body, static function (Message $m) use ($to, $subject, $headers): void {
                $m->to($to)->subject($subject);
                if (!empty($headers['From'])) {
                    $m->from($headers['From']);
                }
                $m->getSymfonyMessage()->getHeaders()->addTextHeader('X-Mailer', 'Yuzu');
            });
            return true;
        };
    }

    /**
     * Drops null and empty-string leaves, so unset env values don't lock settings or hide panel keys.
     *
     * @param array<string, mixed> $a
     * @return array<string, mixed>
     */
    public static function withoutNulls(array $a): array
    {
        $out = [];
        foreach ($a as $k => $v) {
            if (is_array($v)) {
                $v = self::withoutNulls($v);
                if ($v === []) {
                    continue;
                }
            } elseif ($v === null || $v === '') {
                continue;
            }
            $out[$k] = $v;
        }
        return $out;
    }
}

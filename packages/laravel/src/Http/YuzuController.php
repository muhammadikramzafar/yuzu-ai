<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Http;

use Illuminate\Contracts\Auth\Access\Gate;
use Illuminate\Contracts\Auth\Factory as AuthFactory;
use Illuminate\Http\Request as LaravelRequest;
use Symfony\Component\HttpFoundation\Response;
use Yuzu\Admin\Auth;
use Yuzu\Admin\CallbackAuth;
use Yuzu\Yuzu;

/** Hands the public API and the admin panel to the core. */
final class YuzuController
{
    public function api(LaravelRequest $request, Yuzu $yuzu, ?string $path = null): Response
    {
        return Bridge::response($yuzu->api()->handle(Bridge::request($request, (string) $path)));
    }

    public function admin(LaravelRequest $request, Yuzu $yuzu, ?string $path = null): Response
    {
        $admin = $yuzu->admin([
            'auth' => self::gateMode() ? self::gateAuth($request) : null,
            'path' => self::mountPath($request, (string) config('yuzu.admin.prefix', 'yuzu-admin')),
            'public_api' => self::mountPath($request, (string) config('yuzu.api.prefix', 'yuzu')),
            'crawler' => (array) config('yuzu.crawler', []),
        ]);
        return Bridge::response($admin->handle(Bridge::request($request, (string) $path)));
    }

    public static function gateMode(): bool
    {
        return config('yuzu.admin.auth', 'gate') !== 'password';
    }

    /** "/yuzu-admin/", with the app's base folder when it runs in a subfolder. */
    public static function mountPath(LaravelRequest $request, string $prefix): string
    {
        $path = rtrim($request->getBaseUrl(), '/') . '/' . trim($prefix, '/') . '/';
        return str_replace('//', '/', $path);
    }

    /** The logged-in user when the Gate allows them, else null. */
    public static function allowedUser(LaravelRequest $request): mixed
    {
        $guard = config('yuzu.admin.guard');
        $user = app(AuthFactory::class)->guard($guard)->user();
        if ($user === null) {
            return null;
        }
        return app(Gate::class)->forUser($user)->allows((string) config('yuzu.admin.gate', 'viewYuzu')) ? $user : null;
    }

    /**
     * Gate mode: the app's login decides who is an admin, and the CSRF token is the Laravel
     * session token, sent by the panel as X-Yuzu-CSRF on every write (compared in constant time).
     */
    public static function gateAuth(LaravelRequest $request): Auth
    {
        $token = static fn (): ?string => $request->hasSession() ? $request->session()->token() : null;
        return new CallbackAuth(
            user: static function () use ($request): ?string {
                $user = self::allowedUser($request);
                if ($user === null) {
                    return null;
                }
                $attr = (string) config('yuzu.admin.user_name', 'name');
                $name = $user->{$attr} ?? null;
                return is_scalar($name) && (string) $name !== '' ? (string) $name : 'admin';
            },
            csrfToken: static fn (): ?string => $token(),
            csrfValid: static function ($yuzuRequest) use ($token): bool {
                $expected = $token();
                $sent = $yuzuRequest->header('x-yuzu-csrf');
                return is_string($expected) && $expected !== '' && is_string($sent) && hash_equals($expected, $sent);
            },
        );
    }
}

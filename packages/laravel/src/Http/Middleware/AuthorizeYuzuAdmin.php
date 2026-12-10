<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Symfony\Component\HttpFoundation\Response;
use Yuzu\Laravel\Http\YuzuController;

/**
 * Gate mode: only users allowed by the "viewYuzu" Gate get the panel page and its files.
 * Guests are sent to the login route (when the app has one); other users get 403.
 * The panel's JSON API (api/*) is checked by the core itself through CallbackAuth, so it
 * answers 401/403 in the shape the panel understands.
 */
final class AuthorizeYuzuAdmin
{
    public function handle(Request $request, Closure $next): Response
    {
        if (!YuzuController::gateMode() || str_starts_with(ltrim((string) $request->route('path'), '/'), 'api/')) {
            return $next($request);
        }
        if (YuzuController::allowedUser($request) !== null) {
            return $next($request);
        }
        $guest = auth()->guard(config('yuzu.admin.guard'))->guest();
        $login = (string) config('yuzu.admin.login_route', 'login');
        if ($guest && $login !== '' && Route::has($login) && $request->isMethod('GET') && !$request->expectsJson()) {
            return redirect()->guest(route($login));
        }
        abort(403);
    }
}

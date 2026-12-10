<?php

declare(strict_types=1);

namespace Yuzu\Admin;

use Closure;
use Yuzu\Http\Request;

/**
 * Authentication supplied by the host (WordPress, Laravel): the host decides who is an
 * admin and issues/checks the CSRF token, e.g. with a WordPress nonce.
 *
 *   new CallbackAuth(
 *       user: fn (Request $r) => current_user_can('manage_options') ? wp_get_current_user()->display_name : null,
 *       csrfToken: fn (Request $r) => wp_create_nonce('yuzu-admin'),
 *       csrfValid: fn (Request $r) => (bool) wp_verify_nonce($r->header('x-yuzu-csrf') ?? '', 'yuzu-admin'),
 *   );
 */
final class CallbackAuth implements Auth
{
    /**
     * @param Closure(Request): ?string $user
     * @param Closure(Request): ?string $csrfToken
     * @param Closure(Request): bool $csrfValid
     */
    public function __construct(
        private readonly Closure $user,
        private readonly Closure $csrfToken,
        private readonly Closure $csrfValid,
    ) {
    }

    public function mode(): string
    {
        return 'host';
    }

    public function user(Request $request): ?string
    {
        $user = ($this->user)($request);
        return is_string($user) && $user !== '' ? $user : null;
    }

    public function csrfToken(Request $request): ?string
    {
        if ($this->user($request) === null) {
            return null;
        }
        $token = ($this->csrfToken)($request);
        return is_string($token) && $token !== '' ? $token : null;
    }

    public function csrfValid(Request $request): bool
    {
        return $this->user($request) !== null && ($this->csrfValid)($request) === true;
    }
}

<?php

declare(strict_types=1);

namespace Yuzu\Admin;

use Yuzu\Http\Request;

/**
 * Who may use the admin panel. Built in: PasswordAuth (plain PHP, dev server).
 * Hosts with their own login (WordPress, Laravel) use CallbackAuth.
 */
interface Auth
{
    /** 'password' (built-in login) or 'host' (the host's own login). */
    public function mode(): string;

    /** The logged-in admin's display name, or null when not logged in. */
    public function user(Request $request): ?string;

    /** The token the panel must send as X-Yuzu-CSRF on writes, or null when not logged in. */
    public function csrfToken(Request $request): ?string;

    /** True when the request carries a valid CSRF token for this session. */
    public function csrfValid(Request $request): bool;
}

<?php

declare(strict_types=1);

namespace Yuzu\Admin;

use Yuzu\Http\Request;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

/**
 * The built-in admin login (spec/admin-api.md): a setup code derived from the install
 * secret claims the panel once, then a password (password_hash) opens a 12-hour session.
 *
 * The session cookie is "v1.<expiry>.<nonce>.<mac>", signed with the secret and with a
 * fingerprint of the stored password hash, so changing the password ends every session.
 * The CSRF token is a keyed hash of the session nonce. Failed logins are limited per IP hash
 * (5 per 15 minutes) and, against guessing from many addresses, globally: after 50 failures
 * from anyone in 15 minutes every attempt must wait a progressive delay (1 s, doubling every
 * 10 further failures, at most 30 s) after the last failure. That slows a distributed attack
 * to about two guesses a minute but never locks the owner out: they only wait a few seconds.
 */
final class PasswordAuth implements Auth
{
    public const COOKIE = 'yuzu_admin';
    public const SESSION_SECONDS = 43200;
    public const MIN_PASSWORD = 10;
    public const MAX_PASSWORD = 200;
    public const MAX_FAILURES = 5;
    public const FAILURE_WINDOW = 900;
    public const GLOBAL_FAILURES = 50;
    public const GLOBAL_MAX_DELAY = 30;
    private const GLOBAL_KEY = 'admin_login:all';
    private const GLOBAL_LAST = 'admin_login:all_last';
    private const SETTING = 'secret.admin_password';
    private const USER = 'admin';

    public function __construct(
        private readonly Store $store,
        private readonly Crypto $crypto,
        private readonly string $cookiePath = '/',
    ) {
    }

    public function mode(): string
    {
        return 'password';
    }

    public function setupNeeded(): bool
    {
        return $this->hash() === null;
    }

    public function user(Request $request): ?string
    {
        return $this->session($request) !== null ? self::USER : null;
    }

    public function csrfToken(Request $request): ?string
    {
        $session = $this->session($request);
        return $session === null ? null : $this->crypto->hmac('admin-csrf', $session['nonce']);
    }

    public function csrfValid(Request $request): bool
    {
        $expected = $this->csrfToken($request);
        $sent = $request->header('x-yuzu-csrf');
        return $expected !== null && is_string($sent) && $sent !== '' && hash_equals($expected, $sent);
    }

    /** Seconds this visitor must wait before trying again (0 = may try). */
    public function retryAfter(Request $request): int
    {
        $name = $this->failureKey($request);
        $count = (int) ($this->store->state($name) ?? 0);
        $own = $count < self::MAX_FAILURES ? 0 : max(1, (int) $this->store->stateExpiry($name) - time());
        return max($own, $this->globalRetryAfter());
    }

    /** Seconds anyone must wait because of failures from all addresses (0 = may try). */
    public function globalRetryAfter(): int
    {
        $count = (int) ($this->store->state(self::GLOBAL_KEY) ?? 0);
        if ($count < self::GLOBAL_FAILURES) {
            return 0;
        }
        $delay = min(self::GLOBAL_MAX_DELAY, 2 ** min(5, intdiv($count - self::GLOBAL_FAILURES, 10)));
        $last = (int) ($this->store->state(self::GLOBAL_LAST) ?? 0);
        return max(0, $last + $delay - time());
    }

    /**
     * Claims the panel with the setup code and sets the first password.
     *
     * @return array{error: ?string, cookie: ?string, value: ?string}
     */
    public function setup(Request $request, string $code, string $password): array
    {
        if (!$this->setupNeeded()) {
            return self::fail('setup_done');
        }
        if ($this->retryAfter($request) > 0) {
            return self::fail('rate_limited');
        }
        if (!$this->crypto->setupCodeMatches($code)) {
            $this->recordFailure($request);
            return self::fail('wrong_code');
        }
        if (!self::passwordOk($password)) {
            return self::fail('invalid');
        }
        $this->savePassword($password);
        $this->clearFailures($request);
        return $this->issue($request, bin2hex(random_bytes(16)), time() + self::SESSION_SECONDS);
    }

    /** @return array{error: ?string, cookie: ?string, value: ?string} */
    public function login(Request $request, string $password): array
    {
        if ($this->retryAfter($request) > 0) {
            return self::fail('rate_limited');
        }
        $hash = $this->hash();
        if ($hash === null || $password === '' || strlen($password) > 4096 || !password_verify($password, $hash)) {
            $this->recordFailure($request);
            return self::fail('wrong_password');
        }
        if (password_needs_rehash($hash, PASSWORD_DEFAULT)) {
            $this->savePassword($password);
        }
        $this->clearFailures($request);
        return $this->issue($request, bin2hex(random_bytes(16)), time() + self::SESSION_SECONDS);
    }

    /**
     * Changes the password. Every session ends (the cookie fingerprint changes); this one
     * gets a fresh cookie with the same nonce, so its CSRF token stays valid.
     *
     * @return array{error: ?string, cookie: ?string, value: ?string}
     */
    public function changePassword(Request $request, string $current, string $password): array
    {
        $session = $this->session($request);
        if ($session === null) {
            return self::fail('unauthorized');
        }
        if ($this->retryAfter($request) > 0) {
            return self::fail('rate_limited');
        }
        $hash = $this->hash();
        if ($hash === null || strlen($current) > 4096 || !password_verify($current, $hash)) {
            $this->recordFailure($request);
            return self::fail('wrong_password');
        }
        if (!self::passwordOk($password)) {
            return self::fail('invalid');
        }
        $this->savePassword($password);
        return $this->issue($request, $session['nonce'], $session['expires']);
    }

    /** Ends this session (also server-side, so a copied cookie stops working) and clears the cookie. */
    public function logout(Request $request): string
    {
        $session = $this->session($request);
        if ($session !== null) {
            $this->store->setState('admin_logout:' . $session['nonce'], '1', max(1, $session['expires'] - time()));
        }
        return $this->cookieHeader('', 0, $request->https);
    }

    public static function passwordOk(string $password): bool
    {
        $len = mb_strlen($password);
        return $len >= self::MIN_PASSWORD && $len <= self::MAX_PASSWORD;
    }

    // ------------------------------------------------------------------ internals

    /** @return array{expires: int, nonce: string}|null */
    private function session(Request $request): ?array
    {
        $value = self::readCookie($request->header('cookie') ?? '', self::COOKIE);
        if ($value === null || !preg_match('/^v1\.(\d{1,12})\.([a-f0-9]{32})\.([a-f0-9]{64})$/', $value, $m)) {
            return null;
        }
        $hash = $this->hash();
        if ($hash === null) {
            return null;
        }
        $expires = (int) $m[1];
        if (!hash_equals($this->mac($expires, $m[2], $hash), $m[3]) || $expires <= time()) {
            return null;
        }
        if ($this->store->state('admin_logout:' . $m[2]) !== null) {
            return null;
        }
        return ['expires' => $expires, 'nonce' => $m[2]];
    }

    /** @return array{error: ?string, cookie: ?string, value: ?string} */
    private function issue(Request $request, string $nonce, int $expires): array
    {
        $value = 'v1.' . $expires . '.' . $nonce . '.' . $this->mac($expires, $nonce, (string) $this->hash());
        return ['error' => null, 'cookie' => $this->cookieHeader($value, max(1, $expires - time()), $request->https), 'value' => $value];
    }

    private function mac(int $expires, string $nonce, string $hash): string
    {
        return $this->crypto->hmac('admin-session', $expires . '.' . $nonce . '.' . hash('sha256', $hash));
    }

    private function cookieHeader(string $value, int $maxAge, bool $secure): string
    {
        $path = rtrim($this->cookiePath, '/');
        $path = $path === '' ? '/' : $path;
        return self::COOKIE . '=' . $value . '; Path=' . $path . '; Max-Age=' . $maxAge
            . '; HttpOnly; SameSite=Strict' . ($secure ? '; Secure' : '');
    }

    private static function readCookie(string $header, string $name): ?string
    {
        foreach (explode(';', $header) as $pair) {
            $parts = explode('=', trim($pair), 2);
            if (count($parts) === 2 && $parts[0] === $name) {
                return $parts[1];
            }
        }
        return null;
    }

    private function hash(): ?string
    {
        $hash = $this->store->setting(self::SETTING);
        return $hash !== null && $hash !== '' ? $hash : null;
    }

    private function savePassword(string $password): void
    {
        $this->store->saveSetting(self::SETTING, password_hash($password, PASSWORD_DEFAULT));
    }

    private function failureKey(Request $request): string
    {
        return 'admin_login:' . $this->crypto->hashIp($request->ip);
    }

    private function recordFailure(Request $request): void
    {
        $name = $this->failureKey($request);
        $count = (int) ($this->store->state($name) ?? 0);
        $expiry = $this->store->stateExpiry($name);
        $ttl = $expiry !== null ? max(1, $expiry - time()) : self::FAILURE_WINDOW;
        $this->store->setState($name, (string) ($count + 1), $ttl);
        // Global window: counts failures from every address; the delay runs from the last one
        $this->store->hit(self::GLOBAL_KEY, self::FAILURE_WINDOW);
        $this->store->setState(self::GLOBAL_LAST, (string) time(), self::FAILURE_WINDOW);
    }

    private function clearFailures(Request $request): void
    {
        $this->store->clearState($this->failureKey($request));
    }

    /** @return array{error: string, cookie: null, value: null} */
    private static function fail(string $error): array
    {
        return ['error' => $error, 'cookie' => null, 'value' => null];
    }
}

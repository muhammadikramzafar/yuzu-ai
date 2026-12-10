<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Feature;

use Yuzu\Laravel\Tests\TestCase;

final class AdminPasswordTest extends TestCase
{
    protected function defineEnvironment($app): void
    {
        parent::defineEnvironment($app);
        $app['config']->set('yuzu.admin.auth', 'password');
        $app['config']->set('session.driver', 'array');
    }

    public function test_setup_login_and_csrf_with_the_built_in_password(): void
    {
        $this->get('/yuzu-admin/')->assertOk(); // no Gate in password mode
        $this->getJson('/yuzu-admin/api/session')->assertJson(['auth' => 'password', 'setup_needed' => true]);

        $this->postJson('/yuzu-admin/api/setup', ['code' => 'WRONG-CODE-0000', 'password' => 'long enough pw'])->assertStatus(401);
        $setup = $this->postJson('/yuzu-admin/api/setup', ['code' => $this->yuzu()->crypto()->setupCode(), 'password' => 'long enough pw']);
        $setup->assertOk()->assertJson(['authenticated' => true]);
        $cookie = $setup->getCookie('yuzu_admin');
        $this->assertNotNull($cookie);
        $this->assertTrue($cookie->isHttpOnly());
        $csrf = (string) $setup->json('csrf');

        $this->withCredentials(); // JSON test requests only carry cookies with this
        // The cookie goes through Laravel's EncryptCookies and still works
        $session = $this->withCookie('yuzu_admin', (string) $cookie->getValue())->getJson('/yuzu-admin/api/session');
        $session->assertJson(['authenticated' => true, 'csrf' => $csrf]);
        $this->withCookie('yuzu_admin', (string) $cookie->getValue())
            ->putJson('/yuzu-admin/api/settings', ['assistant' => ['name' => 'Palm Bot']], ['X-Yuzu-CSRF' => $csrf])
            ->assertOk();
        $this->withCookie('yuzu_admin', (string) $cookie->getValue())
            ->putJson('/yuzu-admin/api/settings', ['assistant' => ['name' => 'Palm Bot']])
            ->assertStatus(403);
    }
}

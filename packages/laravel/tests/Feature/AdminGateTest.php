<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Feature;

use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Route;
use Yuzu\Laravel\Tests\TestCase;

final class AdminGateTest extends TestCase
{
    protected function defineEnvironment($app): void
    {
        parent::defineEnvironment($app);
        $app['config']->set('session.driver', 'array');
    }

    protected function setUp(): void
    {
        parent::setUp();
        Gate::define('viewYuzu', static fn ($user) => $user->email === 'sara@shop.example');
    }

    public function test_guest_and_other_users_are_refused(): void
    {
        $this->get('/yuzu-admin/')->assertStatus(403);
        $this->getJson('/yuzu-admin/api/session')->assertOk()->assertJson(['auth' => 'host', 'authenticated' => false, 'csrf' => null]);
        $this->getJson('/yuzu-admin/api/settings')->assertStatus(401)->assertJson(['error' => 'unauthorized']);

        $this->actingAs($this->otherUser())->get('/yuzu-admin/')->assertStatus(403);
        $this->actingAs($this->otherUser())->getJson('/yuzu-admin/api/settings')->assertStatus(401);
        $this->actingAs($this->otherUser())->get('/yuzu-admin/admin.js')->assertStatus(403);
    }

    public function test_guest_is_sent_to_the_login_route_when_there_is_one(): void
    {
        Route::get('/login', static fn () => 'login')->name('login');
        Route::getRoutes()->refreshNameLookups();
        $this->get('/yuzu-admin')->assertRedirect('/login');
    }

    public function test_allowed_user_gets_the_panel(): void
    {
        $r = $this->actingAs($this->admin())->get('/yuzu-admin/');
        $r->assertOk();
        $this->assertStringContainsString('id="yuzu-admin"', (string) $r->getContent());
        $this->assertStringContainsString('"auth":"host"', (string) $r->getContent());
        $this->assertStringContainsString('/yuzu-admin/admin.js', (string) $r->getContent());
        $this->assertStringContainsString("frame-ancestors 'none'", (string) $r->headers->get('Content-Security-Policy'));

        $this->actingAs($this->admin())->get('/yuzu-admin/admin.js')->assertOk();
        $this->actingAs($this->admin())->getJson('/yuzu-admin/api/session')
            ->assertOk()->assertJson(['authenticated' => true, 'user' => 'Sara Admin', 'public_api' => '/yuzu/']);
    }

    public function test_csrf_token_is_the_session_token_and_writes_need_it(): void
    {
        $session = $this->actingAs($this->admin())->withSession(['_token' => 'tok-123'])->getJson('/yuzu-admin/api/session');
        $this->assertSame('tok-123', $session->json('csrf'));

        $body = ['assistant' => ['name' => 'Palm Bot']];
        $this->putJson('/yuzu-admin/api/settings', $body)->assertStatus(403)->assertJson(['error' => 'forbidden']);
        $this->putJson('/yuzu-admin/api/settings', $body, ['X-Yuzu-CSRF' => 'wrong'])->assertStatus(403);
        $this->putJson('/yuzu-admin/api/settings', $body, ['X-Yuzu-CSRF' => 'tok-123'])
            ->assertOk()->assertJsonPath('settings.assistant.name', 'Palm Bot');
        $this->assertSame('Palm Bot', $this->yuzu()->settings()->get('assistant.name'));
    }

    public function test_cross_site_writes_are_refused_even_with_the_token(): void
    {
        $this->actingAs($this->admin())->withSession(['_token' => 'tok-123']);
        $body = ['assistant' => ['name' => 'Evil']];
        $this->putJson('/yuzu-admin/api/settings', $body, ['X-Yuzu-CSRF' => 'tok-123', 'Origin' => 'https://evil.example'])->assertStatus(403);
        $this->putJson('/yuzu-admin/api/settings', $body, ['X-Yuzu-CSRF' => 'tok-123', 'Sec-Fetch-Site' => 'cross-site'])->assertStatus(403);
        // Same origin as the Host header is fine
        $this->putJson('/yuzu-admin/api/settings', $body, ['X-Yuzu-CSRF' => 'tok-123', 'Origin' => 'http://localhost'])->assertOk();
    }

    public function test_password_routes_do_not_exist_in_gate_mode(): void
    {
        $this->postJson('/yuzu-admin/api/login', ['password' => 'x'])->assertStatus(404);
    }

    public function test_laravel_csrf_middleware_is_excluded_only_for_the_admin_route(): void
    {
        $route = Route::getRoutes()->getByName('yuzu.admin');
        $this->assertContains('Illuminate\Foundation\Http\Middleware\VerifyCsrfToken', $route->excludedMiddleware());
        $this->assertContains('web', $route->gatherMiddleware());
        $api = Route::getRoutes()->getByName('yuzu.api');
        $this->assertNotContains('web', $api->gatherMiddleware());
    }
}

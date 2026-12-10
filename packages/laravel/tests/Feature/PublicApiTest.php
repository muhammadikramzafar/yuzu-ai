<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Feature;

use Illuminate\Http\Middleware\TrustProxies;
use Illuminate\Support\Facades\DB;
use Yuzu\Laravel\Tests\TestCase;
use Yuzu\Yuzu;

final class PublicApiTest extends TestCase
{
    protected function tearDown(): void
    {
        if (method_exists(TrustProxies::class, 'flushState')) {
            TrustProxies::flushState();
        }
        parent::tearDown();
    }

    public function test_widget_js_is_served_with_etag_and_304(): void
    {
        $r = $this->get('/yuzu/widget.js');
        $r->assertOk();
        $this->assertStringStartsWith('application/javascript', (string) $r->headers->get('Content-Type'));
        $this->assertSame('*', $r->headers->get('Access-Control-Allow-Origin'));
        $this->assertStringContainsString('max-age=300', (string) $r->headers->get('Cache-Control'));
        $etag = (string) $r->headers->get('ETag');
        $this->assertMatchesRegularExpression('/^"[a-f0-9]{32}"$/', $etag);
        $this->assertGreaterThan(1000, strlen((string) $r->getContent()));

        $again = $this->get('/yuzu/widget.js', ['If-None-Match' => $etag]);
        $again->assertStatus(304);
        $this->assertSame('', (string) $again->getContent());
    }

    public function test_chat_answers_from_the_site_origin_without_session_or_csrf(): void
    {
        $r = $this->postJson('/yuzu/chat', ['message' => 'Hello, what do you sell?'], ['Origin' => self::SITE]);
        $r->assertOk()->assertJson(['ok' => true]);
        $this->assertMatchesRegularExpression('/^[a-f0-9]{32}$/', (string) $r->json('conversation'));
        $this->assertNotSame('', (string) $r->json('reply'));
        $this->assertSame(self::SITE, $r->headers->get('Access-Control-Allow-Origin'));
        $this->assertStringContainsString('no-store', (string) $r->headers->get('Cache-Control'));
        // No Laravel session or cookies on the public API
        $this->assertSame([], $r->headers->getCookies());
    }

    public function test_foreign_origin_is_rejected(): void
    {
        $r = $this->postJson('/yuzu/chat', ['message' => 'hi'], ['Origin' => 'https://evil.example']);
        $r->assertStatus(403)->assertJson(['ok' => false, 'error' => 'forbidden_origin']);
    }

    public function test_preflight_and_unknown_routes(): void
    {
        $this->call('OPTIONS', '/yuzu/chat', [], [], [], ['HTTP_ORIGIN' => self::SITE, 'HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'POST'])
            ->assertStatus(204);
        $this->getJson('/yuzu/nope')->assertStatus(404)->assertJson(['error' => 'not_found']);
        $this->getJson('/yuzu/chat', ['Origin' => self::SITE])->assertStatus(405);
    }

    public function test_query_and_client_ip_reach_the_core_through_trusted_proxies(): void
    {
        if (!method_exists(TrustProxies::class, 'at')) {
            $this->markTestSkipped('TrustProxies::at() needs Laravel 11+');
        }
        TrustProxies::at('*');
        $r = $this->postJson('/yuzu/lead?utm=x', [
            'fields' => ['name' => 'Sara', 'phone' => '050 123 4567'],
            'consent' => true,
            'website' => '',
            'lang' => 'en',
        ], ['Origin' => self::SITE, 'X-Forwarded-For' => '203.0.113.9']);
        $r->assertOk()->assertJson(['ok' => true]);
        $row = DB::table('yuzu_leads')->first();
        $this->assertSame($this->yuzu()->crypto()->hashIp('203.0.113.9'), $row->ip_hash);
    }

    public function test_dev_mode_only_in_local_debug(): void
    {
        $this->assertTrue($this->yuzu()->dev());
        $this->getJson('/yuzu/health')->assertJson(['ready' => true]);

        $this->app['env'] = 'production';
        $this->app->forgetInstance(Yuzu::class);
        $this->assertFalse($this->yuzu()->dev());
        $this->getJson('/yuzu/health')->assertJson(['ready' => false, 'providers' => 0]);
        // Without dev mode, a request without Origin is refused
        $this->postJson('/yuzu/chat', ['message' => 'hi'])->assertStatus(403);
    }
}

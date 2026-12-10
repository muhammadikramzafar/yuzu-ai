<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Feature;

use Illuminate\Http\Request;
use Yuzu\Http\Response;
use Yuzu\Laravel\Http\Bridge;
use Yuzu\Laravel\Tests\Fixtures\CountryResolver;
use Yuzu\Laravel\Tests\TestCase;
use Yuzu\Laravel\YuzuFactory;

final class BridgeTest extends TestCase
{
    protected function tearDown(): void
    {
        Request::setTrustedProxies([], Request::HEADER_X_FORWARDED_FOR);
        parent::tearDown();
    }

    private static function make(array $server, string $uri = '/yuzu/chat?page=2&q=villa', string $method = 'POST', string $body = '{"message":"hi"}'): Request
    {
        return Request::create($uri, $method, [], ['yuzu_admin' => 'v1.cookie'], [], $server + [
            'REMOTE_ADDR' => '10.0.0.5',
            'HTTP_ORIGIN' => 'https://shop.example',
            'CONTENT_TYPE' => 'application/json',
            'HTTP_X_YUZU_CSRF' => 'tok',
        ], $body);
    }

    public function test_maps_method_path_headers_body_query(): void
    {
        $r = Bridge::request(self::make([]), 'chat');
        $this->assertSame('POST', $r->method);
        $this->assertSame('/chat', $r->path);
        $this->assertSame('{"message":"hi"}', $r->body);
        $this->assertSame(['page' => '2', 'q' => 'villa'], $r->query);
        $this->assertSame('https://shop.example', $r->header('Origin'));
        $this->assertSame('tok', $r->header('x-yuzu-csrf'));
        $this->assertSame('application/json', $r->header('content-type'));
        $this->assertSame('localhost', $r->header('host'));
        $this->assertSame('yuzu_admin=v1.cookie', $r->header('cookie'));
        $this->assertSame('10.0.0.5', $r->ip);
        $this->assertFalse($r->https);
    }

    public function test_untrusted_proxy_headers_are_ignored(): void
    {
        $r = Bridge::request(self::make(['HTTP_X_FORWARDED_FOR' => '203.0.113.9', 'HTTP_X_FORWARDED_PROTO' => 'https', 'HTTP_X_FORWARDED_HOST' => 'evil.example']), 'chat');
        $this->assertSame('10.0.0.5', $r->ip);
        $this->assertFalse($r->https);
        $this->assertSame('localhost', $r->header('host'));
    }

    public function test_trusted_proxy_gives_client_ip_https_and_host(): void
    {
        Request::setTrustedProxies(['10.0.0.0/8'], Request::HEADER_X_FORWARDED_FOR | Request::HEADER_X_FORWARDED_PROTO | Request::HEADER_X_FORWARDED_HOST | Request::HEADER_X_FORWARDED_PORT);
        $r = Bridge::request(self::make(['HTTP_X_FORWARDED_FOR' => '203.0.113.9', 'HTTP_X_FORWARDED_PROTO' => 'https', 'HTTP_X_FORWARDED_HOST' => 'shop.example']), 'chat');
        $this->assertSame('203.0.113.9', $r->ip);
        $this->assertTrue($r->https);
        $this->assertSame('shop.example', $r->header('host'));
    }

    public function test_real_method_and_body_limit(): void
    {
        // A form's _method override must not turn a POST into something else for the core
        $req = Request::create('/yuzu/x', 'POST', ['_method' => 'DELETE']);
        Request::enableHttpMethodParameterOverride();
        $this->assertSame('POST', Bridge::request($req, 'x')->method);

        $big = Bridge::request(self::make([], '/yuzu/chat', 'POST', str_repeat('a', 70000)), 'chat');
        $this->assertSame(Bridge::MAX_BODY, strlen($big->body));
    }

    // ------------------------------------------------------------------ visitor country (spec/v0.2.md 4.2)

    public function test_country_header_config(): void
    {
        $req = self::make(['HTTP_CF_IPCOUNTRY' => 'ae']);
        $this->assertNull(Bridge::country($req), 'nothing configured: unknown');
        $this->assertFalse(Bridge::geoConfigured());

        $this->app['config']->set('yuzu.geo.header', 'CF-IPCountry');
        $this->assertTrue(Bridge::geoConfigured());
        $this->assertSame('AE', Bridge::country($req));
        $this->assertSame('AE', Bridge::country($req, ['header' => 'HTTP_CF_IPCOUNTRY']), '$_SERVER-style name');
        $this->assertNull(Bridge::country(self::make([])), 'header missing: unknown');
        $this->assertNull(Bridge::country($req, ['header' => 'X-Country']), 'another header is not read');
    }

    public function test_country_resolver_class(): void
    {
        CountryResolver::$calls = 0;
        $this->app['config']->set('yuzu.geo', ['header' => 'CF-IPCountry', 'resolver' => CountryResolver::class]);
        $req = self::make(['HTTP_CF_IPCOUNTRY' => 'DE', 'HTTP_X_TEST_COUNTRY' => 'sa']);
        $this->assertSame('SA', Bridge::country($req), 'the resolver wins over the header');
        $this->assertSame(1, CountryResolver::$calls);

        // A resolver that can't be built is unknown (restricted), not a broken chat
        $this->assertNull(Bridge::country($req, ['resolver' => 'App\\Missing\\Resolver']));
    }

    public function test_country_invalid_value_is_null(): void
    {
        foreach (['', 'GBR', 'T1', '1A', 'A', 'a e'] as $bad) {
            $req = self::make(['HTTP_CF_IPCOUNTRY' => $bad]);
            $this->assertNull(Bridge::country($req, ['header' => 'CF-IPCountry']), var_export($bad, true));
        }
        $this->assertSame('XX', Bridge::normaliseCountry(' xx '), 'two letters pass; the core treats XX as unknown');
        $this->assertNull(Bridge::normaliseCountry(['AE']));
        $this->assertNull(Bridge::normaliseCountry(971));
        CountryResolver::$return = 42;
        $this->assertNull(Bridge::country(self::make([]), ['resolver' => CountryResolver::class]), 'non-string from the resolver');
        CountryResolver::$return = null;
    }

    public function test_factory_passes_country_option_only_when_configured(): void
    {
        $captured = [];
        YuzuFactory::extend(function (array $options) use (&$captured) {
            $captured[] = $options;
            return $options;
        });
        (new YuzuFactory($this->app))->make();
        $this->assertArrayNotHasKey('country', $captured[0], 'no host source: Cloudflare (if trusted) stays possible');

        $this->app['config']->set('yuzu.geo.header', 'CF-IPCountry');
        $this->app->instance('request', self::make(['HTTP_CF_IPCOUNTRY' => 'ae']));
        (new YuzuFactory($this->app))->make();
        $this->assertIsCallable($captured[1]['country']);
        $this->assertSame('AE', ($captured[1]['country'])(Bridge::request(self::make([]), 'chat')), 'reads the current request');
    }

    public function test_request_carries_country_when_core_supports_it(): void
    {
        if (!Bridge::takesCountry()) {
            $this->markTestSkipped('Needs P1: Yuzu\Http\Request has no "country" constructor argument yet.');
        }
        $this->app['config']->set('yuzu.geo.header', 'CF-IPCountry');
        $this->assertSame('AE', Bridge::request(self::make(['HTTP_CF_IPCOUNTRY' => 'ae']), 'chat')->country);
        $this->assertNull(Bridge::request(self::make(['HTTP_CF_IPCOUNTRY' => 'Germany']), 'chat')->country);
    }

    public function test_response_keeps_status_headers_body(): void
    {
        $out = Bridge::response(new Response(429, ['Retry-After' => '3600', 'Content-Type' => 'application/json'], '{"ok":false}'));
        $this->assertSame(429, $out->getStatusCode());
        $this->assertSame('3600', $out->headers->get('Retry-After'));
        $this->assertSame('{"ok":false}', $out->getContent());
    }
}

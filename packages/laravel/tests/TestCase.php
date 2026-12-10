<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests;

use Illuminate\Auth\GenericUser;
use Orchestra\Testbench\TestCase as Orchestra;
use Yuzu\Laravel\YuzuFactory;
use Yuzu\Laravel\YuzuServiceProvider;
use Yuzu\Yuzu;

abstract class TestCase extends Orchestra
{
    protected const SECRET = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    protected const SITE = 'https://shop.example';

    protected function getPackageProviders($app): array
    {
        return [YuzuServiceProvider::class];
    }

    protected function defineEnvironment($app): void
    {
        // Local + debug + YUZU_DEV: mock AI answers, no network
        $app['env'] = 'local';
        $app['config']->set('app.debug', true);
        $app['config']->set('app.url', self::SITE);
        $app['config']->set('app.key', 'base64:' . base64_encode(str_repeat('k', 32)));
        $app['config']->set('database.default', 'testing');
        $app['config']->set('mail.default', 'array');
        $app['config']->set('yuzu.secret', self::SECRET);
        $app['config']->set('yuzu.dev', true);
        $app['config']->set('yuzu.config.site.url', self::SITE);
    }

    protected function setUp(): void
    {
        parent::setUp();
        $this->yuzu()->install();
    }

    protected function tearDown(): void
    {
        YuzuFactory::flush();
        parent::tearDown();
    }

    protected function yuzu(): Yuzu
    {
        return $this->app->make(Yuzu::class);
    }

    protected function admin(): GenericUser
    {
        return new GenericUser(['id' => 1, 'name' => 'Sara Admin', 'email' => 'sara@shop.example', 'remember_token' => null]);
    }

    protected function otherUser(): GenericUser
    {
        return new GenericUser(['id' => 2, 'name' => 'Omar', 'email' => 'omar@shop.example', 'remember_token' => null]);
    }
}

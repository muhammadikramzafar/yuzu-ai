<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Facades;

use Illuminate\Support\Facades\Facade;

/**
 * @method static \Yuzu\Knowledge\Index index()
 * @method static \Yuzu\Crawl\Crawler crawler(array $options = [])
 * @method static \Yuzu\Http\Api api()
 * @method static \Yuzu\Admin\AdminApi admin(array $options = [])
 * @method static int install()
 * @method static array cleanup()
 * @method static array providers()
 * @method static \Yuzu\Leads\LeadStore leads()
 * @method static \Yuzu\Config\Settings settings()
 * @method static void addSource(\Yuzu\Knowledge\Source $source)
 *
 * @see \Yuzu\Yuzu
 */
final class Yuzu extends Facade
{
    protected static function getFacadeAccessor(): string
    {
        return \Yuzu\Yuzu::class;
    }
}

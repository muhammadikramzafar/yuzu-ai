<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Fixtures;

use Illuminate\Http\Request;

/** A geo resolver as an app would write one (config yuzu.geo.resolver). */
final class CountryResolver
{
    public static int $calls = 0;

    /** When not null, returned instead of the X-Test-Country header (to test bad values). */
    public static mixed $return = null;

    public function __invoke(Request $request): mixed
    {
        self::$calls++;
        return self::$return ?? $request->headers->get('X-Test-Country');
    }
}

<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Feature;

use Illuminate\Support\Facades\Blade;
use Yuzu\Laravel\Tests\TestCase;

final class BladeTest extends TestCase
{
    public function test_directive_and_component_print_the_widget_tag(): void
    {
        $tag = '<script src="http://localhost/yuzu/widget.js" data-api="http://localhost/yuzu/" defer></script>';
        $this->assertSame($tag, trim(Blade::render('@yuzu')));
        $this->assertSame($tag, trim(Blade::render('<x-yuzu />')));
        $this->assertSame(
            '<script src="http://localhost/yuzu/widget.js" data-api="http://localhost/yuzu/" data-lang="ar" data-inline="#chat" defer></script>',
            trim(Blade::render('<x-yuzu lang="ar" inline="#chat" />'))
        );
        $this->assertStringContainsString('data-position="left"', Blade::render("@yuzu(['position' => 'left'])"));
        $this->assertStringContainsString('data-lang="&quot;&gt;"', Blade::render('<x-yuzu :lang="$l" />', ['l' => '">']));
    }
}

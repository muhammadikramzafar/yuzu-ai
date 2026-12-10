<?php

declare(strict_types=1);

namespace Yuzu\Laravel\View;

use Illuminate\Support\HtmlString;
use Illuminate\View\Component;

/**
 * <x-yuzu />, <x-yuzu lang="ar" position="left" />, <x-yuzu inline="#chat" />
 * Same output as the @yuzu directive.
 */
final class Widget extends Component
{
    public function __construct(
        public ?string $lang = null,
        public ?string $position = null,
        public ?string $inline = null,
    ) {
    }

    /** HtmlString, not a string: a plain string would be compiled as a Blade template. */
    public function render(): HtmlString
    {
        return new HtmlString(self::tag(['lang' => $this->lang, 'position' => $this->position, 'inline' => $this->inline]));
    }

    /**
     * The widget's script tag, pointing at this app's public API.
     *
     * @param array<string, ?string> $attributes lang, position, inline (data-* attributes of the widget)
     */
    public static function tag(array $attributes = []): string
    {
        $base = rtrim(url((string) config('yuzu.api.prefix', 'yuzu')), '/') . '/';
        $e = static fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $html = '<script src="' . $e($base . 'widget.js') . '" data-api="' . $e($base) . '"';
        foreach (['lang', 'position', 'inline'] as $name) {
            $value = $attributes[$name] ?? null;
            if (is_string($value) && $value !== '') {
                $html .= ' data-' . $name . '="' . $e($value) . '"';
            }
        }
        return $html . ' defer></script>';
    }
}

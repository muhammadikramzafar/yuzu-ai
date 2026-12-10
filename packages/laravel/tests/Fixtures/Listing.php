<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Fixtures;

use Illuminate\Database\Eloquent\Model;
use Yuzu\Laravel\IndexesInYuzu;

final class Listing extends Model
{
    use IndexesInYuzu;

    protected $table = 'listings';
    protected $guarded = [];
    protected $attributes = ['published' => true];
    protected $casts = ['published' => 'boolean'];

    public function toYuzuDocument(): ?array
    {
        if (!$this->published) {
            return null;
        }
        return [
            'url' => 'https://shop.example/listings/' . $this->slug,
            'title' => $this->title,
            'text' => $this->body,
            'lang' => 'en',
        ];
    }
}

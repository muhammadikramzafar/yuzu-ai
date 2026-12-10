<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Fixtures;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\SoftDeletes;
use Yuzu\Laravel\IndexesInYuzu;

final class SoftListing extends Model
{
    use IndexesInYuzu;
    use SoftDeletes;

    protected $table = 'soft_listings';
    protected $guarded = [];

    public function toYuzuDocument(): ?array
    {
        return [
            'url' => 'https://shop.example/soft/' . $this->slug,
            'title' => $this->title,
            'text' => $this->body,
            'lang' => 'en',
        ];
    }
}

<?php

declare(strict_types=1);

namespace Yuzu\Laravel\Tests\Feature;

use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Yuzu\Laravel\Tests\Fixtures\Listing;
use Yuzu\Laravel\Tests\Fixtures\SoftListing;
use Yuzu\Laravel\Tests\TestCase;

final class IndexesInYuzuTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Schema::create('listings', static function (Blueprint $t): void {
            $t->id();
            $t->string('slug');
            $t->string('title');
            $t->text('body');
            $t->boolean('published')->default(true);
            $t->timestamps();
        });
        Schema::create('soft_listings', static function (Blueprint $t): void {
            $t->id();
            $t->string('slug');
            $t->string('title');
            $t->text('body');
            $t->timestamps();
            $t->softDeletes();
        });
    }

    private function urls(): array
    {
        return DB::table('yuzu_documents')->orderBy('url')->pluck('url')->all();
    }

    public function test_save_update_unpublish_and_delete_keep_the_index_in_sync(): void
    {
        $l = Listing::create(['slug' => 'jvc-villa', 'title' => 'JVC villa', 'body' => "Three bedroom villa in JVC.\n\nPrivate pool and garden."]);
        $this->assertSame(['https://shop.example/listings/jvc-villa'], $this->urls());
        $this->assertSame('model:listing', DB::table('yuzu_documents')->value('source'));
        $hits = $this->yuzu()->index()->search('villa pool');
        $this->assertNotSame([], $hits);

        // A new slug replaces the old document
        $l->update(['slug' => 'jvc-villa-2']);
        $this->assertSame(['https://shop.example/listings/jvc-villa-2'], $this->urls());

        $l->update(['published' => false]);
        $this->assertSame([], $this->urls());

        $l->update(['published' => true]);
        $this->assertCount(1, $this->urls());
        $l->delete();
        $this->assertSame([], $this->urls());
    }

    public function test_indexing_waits_for_the_transaction_and_reindex_cleans_up(): void
    {
        DB::transaction(function (): void {
            Listing::create(['slug' => 'a', 'title' => 'A', 'body' => 'Apartment in Marina']);
            $this->assertSame([], $this->urls()); // not yet: the core opens its own transaction
        });
        $this->assertSame(['https://shop.example/listings/a'], $this->urls());

        Listing::withoutEvents(static fn () => Listing::create(['slug' => 'b', 'title' => 'B', 'body' => 'Townhouse in Arabian Ranches']));
        $this->yuzu()->index()->put('https://shop.example/listings/gone', 'Gone', 'en', [['text' => 'old']], 'model:listing');
        $this->yuzu()->index()->put('https://shop.example/about', 'About', 'en', [['text' => 'crawled page']], 'crawl');

        $this->assertSame(2, Listing::yuzuReindex());
        $this->assertSame(['https://shop.example/about', 'https://shop.example/listings/a', 'https://shop.example/listings/b'], $this->urls());
    }

    public function test_soft_deleted_records_leave_the_index_until_restored(): void
    {
        $l = SoftListing::create(['slug' => 'palm', 'title' => 'Palm villa', 'body' => 'Beach villa on the Palm.']);
        $this->assertSame(['https://shop.example/soft/palm'], $this->urls());

        $l->delete();
        $this->assertTrue($l->trashed());
        $this->assertSame([], $this->urls());

        // Saving or syncing a trashed record does not bring it back
        $l->title = 'Palm villa (sold)';
        $l->save();
        $this->assertSame([], $this->urls());
        $l->syncToYuzu();
        $this->assertSame([], $this->urls());

        // Nor does a reindex
        SoftListing::create(['slug' => 'marina', 'title' => 'Marina flat', 'body' => 'Flat in Marina.']);
        $this->assertSame(1, SoftListing::yuzuReindex());
        $this->assertSame(['https://shop.example/soft/marina'], $this->urls());

        // A slug change while trashed removes the old document too
        $this->yuzu()->index()->put('https://shop.example/soft/palm', 'Stale', 'en', [['text' => 'stale']], 'model:soft_listing');
        $l->slug = 'palm-2';
        $l->save();
        $this->assertSame(['https://shop.example/soft/marina'], $this->urls());

        $l->restore();
        $this->assertSame(['https://shop.example/soft/marina', 'https://shop.example/soft/palm-2'], $this->urls());

        $l->forceDelete();
        $this->assertSame(['https://shop.example/soft/marina'], $this->urls());
    }

    public function test_long_text_is_split_into_chunks(): void
    {
        $text = implode("\n\n", array_fill(0, 6, str_repeat('word ', 100)));
        $chunks = Listing::yuzuChunks($text);
        $this->assertGreaterThan(1, count($chunks));
        foreach ($chunks as $c) {
            $this->assertLessThanOrEqual(1200, mb_strlen($c['text']));
        }
    }
}

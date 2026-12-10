<?php

declare(strict_types=1);

namespace Yuzu\Laravel;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Str;
use Yuzu\Yuzu;

/**
 * Lets the assistant answer from your own records (products, listings, FAQs), kept in sync on
 * save and delete:
 *
 *   class Listing extends Model
 *   {
 *       use IndexesInYuzu;
 *
 *       public function toYuzuDocument(): ?array
 *       {
 *           if (!$this->published) {
 *               return null;                         // not in the assistant's knowledge
 *           }
 *           return [
 *               'url' => route('listings.show', $this),  // the link the assistant offers
 *               'title' => $this->title,
 *               'text' => $this->description,            // or 'chunks' => [['heading' => ..., 'text' => ...]]
 *               'lang' => 'en',                          // optional: en, ar
 *           ];
 *       }
 *   }
 *
 * Existing rows: `Listing::yuzuReindex()` (e.g. from tinker or a command).
 * With SoftDeletes, a trashed record is out of the index (also when it is saved while trashed);
 * restoring it indexes it again.
 * Indexing errors are reported (report()) and never break the save.
 *
 * @mixin Model
 */
trait IndexesInYuzu
{
    /**
     * The searchable document for this record, or null to keep it out of the index.
     *
     * @return array{url: string, title: string, text?: string, chunks?: list<array{heading?: string, text: string}>, lang?: ?string, description?: ?string}|null
     */
    abstract public function toYuzuDocument(): ?array;

    public static function bootIndexesInYuzu(): void
    {
        static::saved(static function (Model $model): void {
            /** @var Model&IndexesInYuzu $model */
            $old = $model->yuzuOriginalUrl();
            $model->yuzuAfterCommit(static fn () => $model->syncToYuzu($old));
        });
        static::deleted(static function (Model $model): void {
            /** @var Model&IndexesInYuzu $model */
            $model->yuzuAfterCommit(static fn () => $model->removeFromYuzu());
        });
        if (method_exists(static::class, 'restored')) {
            static::restored(static function (Model $model): void {
                /** @var Model&IndexesInYuzu $model */
                $model->yuzuAfterCommit(static fn () => $model->syncToYuzu());
            });
        }
    }

    /** The index "source" for this model (max 20 chars), so a reindex only touches its own documents. */
    public function yuzuSource(): string
    {
        return 'model:' . substr(Str::snake(class_basename(static::class)), 0, 14);
    }

    /** Adds or updates this record in the index (removes it when toYuzuDocument() is null or it is trashed). */
    public function syncToYuzu(?string $previousUrl = null): void
    {
        try {
            $doc = $this->toYuzuDocument();
            $index = app(Yuzu::class)->index();
            $trashed = $this->yuzuTrashed();
            if ($previousUrl !== null && ($doc === null || $trashed || $previousUrl !== (string) $doc['url'])) {
                $index->remove($previousUrl);
            }
            if ($doc === null) {
                return;
            }
            if ($trashed) {
                $index->remove((string) $doc['url']);
                return;
            }
            $index->put(
                (string) $doc['url'],
                (string) ($doc['title'] ?? ''),
                isset($doc['lang']) ? (string) $doc['lang'] : null,
                $doc['chunks'] ?? self::yuzuChunks((string) ($doc['text'] ?? '')),
                $this->yuzuSource(),
                isset($doc['description']) ? (string) $doc['description'] : null,
            );
        } catch (\Throwable $e) {
            report($e);
        }
    }

    public function removeFromYuzu(): void
    {
        try {
            $doc = $this->toYuzuDocument();
            $url = $doc['url'] ?? $this->yuzuOriginalUrl();
            if ($url !== null && $url !== '') {
                app(Yuzu::class)->index()->remove((string) $url);
            }
        } catch (\Throwable $e) {
            report($e);
        }
    }

    /**
     * Indexes every record again and removes this model's documents that no longer exist.
     * Returns the number of records indexed.
     */
    public static function yuzuReindex(int $chunk = 200): int
    {
        $model = new static();
        $index = app(Yuzu::class)->index();
        $keep = [];
        $count = 0;
        static::query()->chunkById($chunk, static function ($rows) use (&$keep, &$count): void {
            foreach ($rows as $row) {
                $doc = $row->yuzuTrashed() ? null : $row->toYuzuDocument();
                if ($doc !== null) {
                    $row->syncToYuzu();
                    $keep[] = (string) $doc['url'];
                    $count++;
                }
            }
        });
        $index->removeExcept($keep, $model->yuzuSource());
        return $count;
    }

    /**
     * Splits plain text into chunks of about 1,200 characters on paragraph breaks.
     *
     * @return list<array{heading: string, text: string}>
     */
    public static function yuzuChunks(string $text, int $size = 1200): array
    {
        $text = trim(strip_tags($text));
        if ($text === '') {
            return [];
        }
        $chunks = [];
        $current = '';
        foreach (preg_split('/\n\s*\n/u', $text) ?: [] as $para) {
            $para = trim((string) preg_replace('/\s+/u', ' ', $para));
            if ($para === '') {
                continue;
            }
            if ($current !== '' && mb_strlen($current) + mb_strlen($para) + 1 > $size) {
                $chunks[] = ['heading' => '', 'text' => $current];
                $current = '';
            }
            $current = $current === '' ? $para : $current . "\n" . $para;
        }
        if ($current !== '') {
            $chunks[] = ['heading' => '', 'text' => $current];
        }
        return $chunks;
    }

    /** True for a soft-deleted record (models with SoftDeletes). */
    public function yuzuTrashed(): bool
    {
        return method_exists($this, 'trashed') && $this->trashed();
    }

    /** The document URL this record had before the current save (null when it had none). */
    protected function yuzuOriginalUrl(): ?string
    {
        $original = $this->getRawOriginal();
        if ($original === []) {
            return null; // a new record
        }
        try {
            $before = (clone $this)->setRawAttributes($original, true);
            $doc = $before->toYuzuDocument();
            return $doc !== null ? (string) $doc['url'] : null;
        } catch (\Throwable) {
            return null;
        }
    }

    /**
     * Runs after the surrounding transaction commits (right away when there is none): the core
     * opens its own transactions, which can't nest inside the app's on the same connection.
     */
    protected function yuzuAfterCommit(\Closure $callback): void
    {
        $connection = $this->getConnection();
        if (method_exists($connection, 'afterCommit')) {
            $connection->afterCommit($callback);
            return;
        }
        $callback();
    }
}

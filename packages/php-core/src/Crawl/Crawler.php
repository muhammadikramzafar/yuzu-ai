<?php

declare(strict_types=1);

namespace Yuzu\Crawl;

use DOMDocument;
use InvalidArgumentException;
use Yuzu\Http\PinnableTransport;
use Yuzu\Http\Transport;
use Yuzu\Knowledge\Index;
use Yuzu\Store\Database;
use Yuzu\Support\IpGuard;

/**
 * Crawls one website into the Index, in short steps (shared hosting kills long
 * requests, so the admin panel calls step() until it reports done).
 *
 * start() seeds {crawl_queue} from the sitemaps and the home page; step() fetches
 * queued pages in order of depth, honouring robots.txt, and indexes them. Only the
 * site's own origin is ever fetched: its host (and the www / non-www twin), its scheme
 * (an http site may move to https) and its port. Hosts that resolve to private, loopback,
 * link-local or unique-local addresses are refused unless allow_private is set.
 */
final class Crawler
{
    public const USER_AGENT = 'YuzuBot/0.3 (+https://github.com/muhammadikramzafar/yuzu-ai)';

    public const DEFAULT_EXCLUDE = [
        '#/wp-(?:admin|login|json)#i',
        '#/(?:cart|checkout|my-account|account|login|register|logout)(?:[/?.]|$)#i',
        '#add-to-cart#i',
        '#/feed(?:[/?]|$)#i',
        '#/tag/#i',
        '#/author/#i',
        '#/search(?:[/?]|$)#i',
        '#[?&]s=#',
        '#/page/\d+#i',
        '#/cdn-cgi/#i',
        '#\.(?:pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?|css|js|xml|json|txt)(?:\?|$)#i',
    ];

    private const MAX_REDIRECTS = 3;
    private const MAX_CHILD_SITEMAPS = 20;
    private const MAX_ATTEMPTS = 2;

    private string $siteUrl;
    private string $host;
    private string $scheme;
    /** Explicit non-default port of the site, or null */
    private ?int $port;
    private bool $allowPrivate;
    /** @var callable(string): list<string> host => IP addresses */
    private $resolver;
    /** @var array<string, ?string> host => why it may not be fetched (null: allowed) */
    private array $hostChecks = [];
    /** @var array<string, list<string>> host => the checked addresses the transport is pinned to */
    private array $hostIps = [];
    /** @var array<string, true> */
    private array $hosts;
    private int $maxPages;
    private int $maxDepth;
    private string $userAgent;
    private int $delayMs;
    private int $connectTimeout;
    private int $timeout;
    private int $maxBytes;
    /** @var list<string> */
    private array $exclude;
    private bool $keepQuery;
    private ?Robots $robots = null;
    private bool $fetchedOnce = false;

    /** @param array<string, mixed> $options see the class constants and README for defaults */
    public function __construct(private readonly Database $db, private readonly Index $index, private readonly Transport $transport, array $options)
    {
        $site = Url::normalize((string) ($options['site_url'] ?? ''), false);
        if ($site === null) {
            throw new InvalidArgumentException('Yuzu crawler: site_url must be an http(s) URL');
        }
        $this->siteUrl = $site;
        $this->host = Url::host($site);
        $this->hosts = [$this->host => true, Url::twin($this->host) => true];
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $this->scheme = (string) parse_url($site, PHP_URL_SCHEME);
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $port = parse_url($site, PHP_URL_PORT);
        $this->port = is_int($port) ? $port : null;
        $this->allowPrivate = ($options['allow_private'] ?? false) === true;
        $this->resolver = is_callable($options['resolver'] ?? null) ? $options['resolver'] : self::resolve(...);
        $this->maxPages = max(1, (int) ($options['max_pages'] ?? 200));
        $this->maxDepth = max(0, (int) ($options['max_depth'] ?? 4));
        $this->userAgent = (string) ($options['user_agent'] ?? self::USER_AGENT);
        $this->delayMs = max(0, (int) ($options['delay_ms'] ?? 300));
        $this->connectTimeout = max(1, (int) ($options['connect_timeout'] ?? 5));
        $this->timeout = max(1, (int) ($options['timeout'] ?? 15));
        $this->maxBytes = max(10_000, (int) ($options['max_bytes'] ?? 2_000_000));
        $this->exclude = array_values(array_map('strval', (array) ($options['exclude'] ?? self::DEFAULT_EXCLUDE)));
        $this->keepQuery = (bool) ($options['keep_query'] ?? false);
    }

    /**
     * Starts a new crawl: empties the queue, reads robots.txt and the sitemaps, and
     * queues the home page plus the sitemap URLs (at most max_pages in all).
     *
     * @return array{queued: int, sitemaps: int, started_at: string}
     */
    public function start(): array
    {
        $this->db->run('DELETE FROM {crawl_queue}');
        $startedAt = Database::now();
        $this->setMeta('crawl_started_at', $startedAt);
        $this->setMeta('crawl_finished_at', '');
        $this->setMeta('crawl_state', 'running');

        $robots = $this->loadRobots(true);
        $this->enqueue($this->siteUrl, 0, 'seed');

        $sitemapsRead = 0;
        $roots = [];
        foreach ($robots->sitemaps() as $s) {
            $roots[] = $s;
        }
        $found = $roots !== [] ? $this->readSitemaps($roots, $sitemapsRead) : 0;
        if ($found === 0) {
            foreach (['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml'] as $path) {
                if ($this->readSitemaps([$this->origin() . $path], $sitemapsRead) > 0) {
                    break;
                }
            }
        }

        return ['queued' => $this->count('queued'), 'sitemaps' => $sitemapsRead, 'started_at' => $startedAt];
    }

    /**
     * Processes queued URLs until the time budget is used (always at least one).
     *
     * @return array{done: bool, processed: int, indexed: int, queued: int, errors: int, skipped: int}
     */
    public function step(float $budgetSeconds = 20.0): array
    {
        $began = microtime(true);
        $counts = ['processed' => 0, 'indexed' => 0, 'errors' => 0, 'skipped' => 0];
        $tried = []; // URLs that failed in this step wait for the next one

        if ($this->getMeta('crawl_state') !== 'running') {
            return ['done' => true] + $counts + ['queued' => $this->count('queued')];
        }

        while (true) {
            if ($counts['processed'] > 0 && microtime(true) - $began >= $budgetSeconds) {
                break;
            }
            $row = null;
            foreach ($this->db->all("SELECT url, depth, attempts FROM {crawl_queue} WHERE status = 'queued' ORDER BY depth, updated_at, url LIMIT 50") as $r) {
                if (!isset($tried[$r['url']])) {
                    $row = $r;
                    break;
                }
            }
            if ($row === null) {
                break;
            }
            $counts['processed']++;
            $url = (string) $row['url'];
            $attempts = (int) $row['attempts'];
            if ($attempts >= self::MAX_ATTEMPTS) {
                // Still queued after its last attempt: an earlier request died while processing it
                $this->mark($url, 'error', 'failed while processing');
                $counts['errors']++;
                continue;
            }
            // Count the attempt first, so a page that kills the request (memory, time limit) is given up on
            $this->db->run('UPDATE {crawl_queue} SET attempts = ?, updated_at = ? WHERE url = ?', [$attempts + 1, Database::now(), $url]);
            try {
                $result = $this->process($url, (int) $row['depth'], $attempts);
            } catch (\Throwable $e) {
                $result = $this->mark($url, 'error', 'internal error: ' . $e::class);
            }
            if ($result === 'retry') {
                $tried[(string) $row['url']] = true;
            } elseif (isset($counts[$result])) {
                $counts[$result]++;
            }
        }

        $queued = $this->count('queued');
        $done = $queued === 0;
        if ($done) {
            $this->finish();
        }
        return ['done' => $done] + $counts + ['queued' => $queued];
    }

    /** @return array{state: string, started_at: ?string, finished_at: ?string, total: int, queued: int, done: int, error: int, skipped: int} */
    public function status(): array
    {
        $by = ['queued' => 0, 'done' => 0, 'error' => 0, 'skipped' => 0];
        foreach ($this->db->all('SELECT status, COUNT(*) AS n FROM {crawl_queue} GROUP BY status') as $r) {
            $by[(string) $r['status']] = (int) $r['n'];
        }
        $started = $this->getMeta('crawl_started_at');
        $finished = $this->getMeta('crawl_finished_at');
        return [
            'state' => $this->getMeta('crawl_state') ?? 'idle',
            'started_at' => $started !== '' ? $started : null,
            'finished_at' => $finished !== '' ? $finished : null,
            'total' => array_sum($by),
        ] + $by;
    }

    // ---------------------------------------------------------------- one page

    /** @return string 'indexed' | 'skipped' | 'errors' | 'retry' */
    private function process(string $url, int $depth, int $attempts): string
    {
        if ($this->excluded($url)) {
            return $this->mark($url, 'skipped', 'excluded');
        }
        // A page the host indexes itself (its own source) stays the host's: crawling it would take it over
        $owner = $this->db->value('SELECT source FROM {documents} WHERE url = ?', [$url]);
        if ($owner !== null && $owner !== false && $owner !== 'crawl') {
            return $this->mark($url, 'skipped', 'indexed by host');
        }
        if (!$this->robots()->allowed(Url::pathAndQuery($url))) {
            return $this->mark($url, 'skipped', 'robots.txt');
        }

        $fetch = $this->fetch($url);
        if ($fetch['skip'] !== null) {
            return $this->mark($url, 'skipped', $fetch['skip']);
        }
        $res = $fetch['response'];
        $final = $fetch['url'];
        $status = $res['status'];

        if ($status === 404 || $status === 410) {
            $this->index->remove($url);
            $this->index->remove($final);
            return $this->mark($url, 'error', 'HTTP ' . $status);
        }
        if ($status !== 200) {
            $error = $status === 0 ? ($res['timed_out'] ? 'timeout' : 'network error: ' . mb_substr((string) $res['error'], 0, 150)) : 'HTTP ' . $status;
            if ($attempts + 1 < self::MAX_ATTEMPTS) {
                $this->db->run('UPDATE {crawl_queue} SET attempts = ?, error = ?, updated_at = ? WHERE url = ?', [$attempts + 1, $error, Database::now(), $url]);
                return 'retry';
            }
            $this->db->run('UPDATE {crawl_queue} SET attempts = ? WHERE url = ?', [$attempts + 1, $url]);
            return $this->mark($url, 'error', $error);
        }

        $type = strtolower($res['headers']['content-type'] ?? '');
        $body = $res['body'];
        if ($type !== '' ? !preg_match('#text/html|application/xhtml\+xml#', $type) : !preg_match('/^\s*</', $body)) {
            return $this->mark($url, 'skipped', 'not html');
        }
        if (preg_match('/charset\s*=\s*["\']?([\w\-]+)/', $type, $m) && !in_array($m[1], ['utf-8', 'utf8'], true) && !mb_check_encoding($body, 'UTF-8')) {
            try {
                $converted = @mb_convert_encoding($body, 'UTF-8', $m[1]);
                $body = is_string($converted) ? $converted : $body;
            } catch (\Throwable) {
                // unknown charset: the extractor guesses
            }
        }

        // A redirect inside the site: the page is indexed under where it ended up
        if ($final !== $url) {
            $existing = $this->db->value('SELECT status FROM {crawl_queue} WHERE url = ?', [$final]);
            $this->index->remove($url);
            if ($existing !== null && $existing !== 'queued') {
                return $this->mark($url, 'skipped', 'redirect');
            }
            $this->mark($url, 'skipped', 'redirect');
            if ($existing === null) {
                $this->insertRow($final, $depth, 'link', 'queued');
            }
            $url = $final;
        }

        $page = Extractor::extract($body, $url);

        // The X-Robots-Tag header counts the same as <meta name="robots"> (or "yuzubot")
        if ($page['noindex'] || self::headerNoindex((string) ($res['headers']['x-robots-tag'] ?? ''))) {
            $this->index->remove($url);
            return $this->mark($url, 'skipped', 'noindex');
        }

        if ($page['canonical'] !== null) {
            $canonical = $this->sameSite(Url::normalize($page['canonical'], $this->keepQuery));
            if ($canonical !== null && $canonical !== $url) {
                $this->index->remove($url);
                // Replaces this page, so it may go over max_pages by one
                $this->enqueue($canonical, $depth, 'link', true);
                return $this->mark($url, 'skipped', 'canonical');
            }
        }

        if ($page['chunks'] === []) {
            $this->index->remove($url);
            return $this->mark($url, 'skipped', 'no text');
        }

        $this->index->put($url, $page['title'], $page['lang'], $page['chunks'], 'crawl', $page['description']);
        $this->mark($url, 'done', null);

        if (!$page['nofollow'] && $depth + 1 <= $this->maxDepth) {
            foreach ($page['links'] as $link) {
                if ($this->count() >= $this->maxPages) {
                    break;
                }
                if (!$this->excluded($link)) {
                    $this->enqueue($link, $depth + 1, 'link');
                }
            }
        }
        return 'indexed';
    }

    /**
     * GET with redirects followed by hand: at most 3 hops, each one only to the
     * site's own hosts, not excluded and allowed by robots.txt.
     *
     * @return array{response: array{status: int, headers: array<string, string>, body: string, error: ?string, timed_out: bool}, url: string, skip: ?string}
     */
    private function fetch(string $url): array
    {
        $current = $url;
        for ($hop = 0; ; $hop++) {
            $blocked = $this->hostCheck(Url::host($current));
            if ($blocked !== null && $blocked !== 'unresolved') {
                return ['response' => self::noResponse($blocked), 'url' => $current, 'skip' => $blocked];
            }
            $res = $this->get($current);
            if ($res['status'] < 300 || $res['status'] >= 400 || !isset($res['headers']['location'])) {
                return ['response' => $res, 'url' => $current, 'skip' => null];
            }
            if ($hop >= self::MAX_REDIRECTS) {
                return ['response' => $res, 'url' => $current, 'skip' => 'too many redirects'];
            }
            $target = Url::resolve($current, $res['headers']['location']);
            $target = $target !== null ? $this->sameSite(Url::normalize($target, $this->keepQuery)) : null;
            if ($target === null) {
                return ['response' => $res, 'url' => $current, 'skip' => 'redirect to another site'];
            }
            if ($target === $current) {
                return ['response' => $res, 'url' => $current, 'skip' => 'redirect loop'];
            }
            if ($hop === 0 && $target !== $url && $this->db->value('SELECT 1 FROM {crawl_queue} WHERE url = ?', [$target]) !== null) {
                // Already queued or crawled under its own URL: no need to fetch it twice
                return ['response' => $res, 'url' => $current, 'skip' => 'redirect to a known page'];
            }
            if ($this->excluded($target) || !$this->robots()->allowed(Url::pathAndQuery($target))) {
                return ['response' => $res, 'url' => $current, 'skip' => 'redirect to an excluded page'];
            }
            $current = $target;
        }
    }

    /** @return array{status: int, headers: array<string, string>, body: string, error: ?string, timed_out: bool} */
    private function get(string $url): array
    {
        if ($this->fetchedOnce && $this->delayMs > 0) {
            usleep($this->delayMs * 1000);
        }
        if ($this->sameSite(Url::normalize($url, true)) !== $url) {
            // Never reached: every caller checks first. Kept as the last line of defence.
            return self::noResponse('host not allowed');
        }
        $blocked = $this->hostCheck(Url::host($url));
        if ($blocked !== null) {
            return self::noResponse($blocked === 'unresolved' ? 'could not resolve host' : $blocked);
        }
        $this->fetchedOnce = true;
        $headers = [
            'User-Agent' => $this->userAgent,
            'Accept' => 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5',
            'Accept-Language' => '*',
        ];
        $host = Url::host($url);
        if ($this->transport instanceof PinnableTransport && isset($this->hostIps[$host])) {
            // Connect to exactly the addresses checked above (no second lookup: DNS rebinding)
            // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
            $port = parse_url($url, PHP_URL_PORT) ?: (str_starts_with($url, 'https:') ? 443 : 80);
            $ips = array_map(static fn (string $ip) => str_contains($ip, ':') ? '[' . $ip . ']' : $ip, $this->hostIps[$host]);
            $res = $this->transport->send('GET', $url, $headers, null, $this->connectTimeout, $this->timeout, [
                'pin' => [trim($host, '[]') . ':' . $port . ':' . implode(',', $ips)],
                'check_ip' => IpGuard::isPublic(...),
                'max_bytes' => $this->maxBytes,
            ]);
        } else {
            // A plain Transport resolves the name again: the check above still stops a host
            // whose DNS points at a private address, but not one that changes in between.
            $res = $this->transport->get($url, $headers, $this->connectTimeout, $this->timeout, $this->maxBytes);
        }
        $res['headers'] = array_change_key_case($res['headers'] ?? [], CASE_LOWER);
        return $res;
    }

    /** @return array{status: int, headers: array<string, string>, body: string, error: ?string, timed_out: bool} */
    private static function noResponse(string $error): array
    {
        return ['status' => 0, 'headers' => [], 'body' => '', 'error' => $error, 'timed_out' => false];
    }

    /**
     * True when an X-Robots-Tag value says noindex (or none) for every bot or for yuzubot:
     * "noindex", "noindex, nofollow", "none", "yuzubot: noindex", "googlebot: noindex" (not for us).
     * A bot name applies to the directives after it, up to the next bot name; each line
     * (one header, when the transport keeps repeated headers apart) starts for every bot again.
     */
    public static function headerNoindex(string $value): bool
    {
        // Directives that carry a value after a colon, so they are not read as bot names
        static $valued = ['unavailable_after', 'max-snippet', 'max-image-preview', 'max-video-preview'];
        foreach (preg_split('/\r\n|\r|\n/', strtolower($value)) ?: [] as $line) {
            $bot = null;
            foreach (explode(',', $line) as $part) {
                $part = trim($part);
                if (preg_match('/^([a-z0-9._-]+)\s*:\s*(.*)$/', $part, $m) && !in_array($m[1], $valued, true)) {
                    $bot = $m[1];
                    $part = trim($m[2]);
                }
                if (($bot === null || $bot === 'yuzubot') && ($part === 'noindex' || $part === 'none')) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Null when the host may be fetched; else 'unresolved' or why not. Every address the
     * host resolves to must be public, unless allow_private is on. Cached per host.
     */
    private function hostCheck(string $host): ?string
    {
        if (array_key_exists($host, $this->hostChecks)) {
            return $this->hostChecks[$host];
        }
        $bare = trim($host, '[]');
        $reason = null;
        if ($this->allowPrivate) {
            $reason = null;
        } elseif ($bare === 'localhost' || str_ends_with($bare, '.localhost')) {
            $reason = 'private address (allow_private is off)';
        } else {
            $ips = filter_var($bare, FILTER_VALIDATE_IP) !== false ? [$bare] : (array) ($this->resolver)($bare);
            if ($ips === []) {
                $reason = 'unresolved';
            }
            foreach ($ips as $ip) {
                if (!is_string($ip) || IpGuard::isPrivate($ip)) {
                    $reason = 'private address (allow_private is off)';
                    break;
                }
            }
            if ($reason === null) {
                $this->hostIps[$host] = array_values(array_map(static fn (string $ip) => trim($ip, '[]'), $ips));
            }
        }
        // A failed lookup is retried on the next request, not cached
        if ($reason !== 'unresolved') {
            $this->hostChecks[$host] = $reason;
        }
        return $reason;
    }

    /** @return list<string> */
    private static function resolve(string $host): array
    {
        $ips = @gethostbynamel($host) ?: [];
        $v6 = function_exists('dns_get_record') ? (@dns_get_record($host, DNS_AAAA) ?: []) : [];
        foreach ($v6 as $r) {
            if (isset($r['ipv6'])) {
                $ips[] = (string) $r['ipv6'];
            }
        }
        return array_values(array_unique($ips));
    }

    // ---------------------------------------------------------------- queue

    /** Adds a URL if it is on this site, new, and the queue has room. */
    private function enqueue(string $url, int $depth, string $source, bool $ignoreCap = false): bool
    {
        $norm = $this->sameSite(Url::normalize($url, $this->keepQuery));
        if ($norm === null || strlen($norm) > 500 || $this->excluded($norm)) {
            return false;
        }
        if (!$ignoreCap && $this->count() >= $this->maxPages) {
            return false;
        }
        if ($this->db->value('SELECT 1 FROM {crawl_queue} WHERE url = ?', [$norm]) !== null) {
            return false;
        }
        $this->insertRow($norm, $depth, $source, 'queued');
        return true;
    }

    private function insertRow(string $url, int $depth, string $source, string $status): void
    {
        $this->db->insert('crawl_queue', [
            'url' => $url,
            'depth' => $depth,
            'source' => $source,
            'status' => $status,
            'attempts' => 0,
            'error' => null,
            'updated_at' => Database::now(),
        ]);
    }

    private function mark(string $url, string $status, ?string $error): string
    {
        $this->db->run('UPDATE {crawl_queue} SET status = ?, error = ?, updated_at = ? WHERE url = ?', [$status, $error !== null ? mb_substr($error, 0, 255) : null, Database::now(), $url]);
        return match ($status) {
            'done' => 'indexed',
            'error' => 'errors',
            default => 'skipped',
        };
    }

    private function count(?string $status = null): int
    {
        return $status === null
            ? (int) $this->db->value('SELECT COUNT(*) FROM {crawl_queue}')
            : (int) $this->db->value('SELECT COUNT(*) FROM {crawl_queue} WHERE status = ?', [$status]);
    }

    /** Removes pages not seen in this run, then records the finish. */
    private function finish(): void
    {
        $done = array_map(static fn (array $r) => (string) $r['url'], $this->db->all("SELECT url FROM {crawl_queue} WHERE status = 'done'"));
        // A run that indexed nothing (site down, everything blocked) keeps the old index
        if ($done !== []) {
            $this->index->removeExcept($done, 'crawl');
        }
        $this->setMeta('crawl_finished_at', Database::now());
        $this->setMeta('crawl_state', 'finished');
    }

    // ---------------------------------------------------------------- rules

    /**
     * The URL on this site's origin, or null. The twin host is folded into the site host;
     * on an https site an http URL is folded into https; an http site may also reach https
     * (the usual upgrade). Any other scheme or port is another service: refused.
     * $url must be normalised (Url::normalize drops default ports).
     */
    private function sameSite(?string $url): ?string
    {
        if ($url === null) {
            return null;
        }
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($url);
        if (!is_array($p) || !isset($p['scheme'], $p['host'])) {
            return null;
        }
        $host = strtolower($p['host']);
        if (!isset($this->hosts[$host])) {
            return null;
        }
        $scheme = strtolower($p['scheme']);
        $port = $p['port'] ?? null;
        if ($port !== $this->port) {
            return null;
        }
        if ($port !== null) {
            if ($scheme !== $this->scheme) {
                return null;
            }
        } elseif ($scheme !== $this->scheme) {
            if ($this->scheme === 'https') {
                $scheme = 'https';
            } elseif ($scheme !== 'https') {
                return null;
            }
        }
        $prefix = strlen($p['scheme']) + 3 + strlen($p['host']) + ($port !== null ? strlen(':' . $port) : 0);
        return $scheme . '://' . $this->host . ($port !== null ? ':' . $port : '') . substr($url, $prefix);
    }

    private function excluded(string $url): bool
    {
        $target = Url::pathAndQuery($url);
        foreach ($this->exclude as $pattern) {
            if (@preg_match($pattern, $target) === 1) {
                return true;
            }
        }
        return false;
    }

    private function origin(): string
    {
        // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- framework-free core, also runs outside WordPress where wp_parse_url() does not exist
        $p = parse_url($this->siteUrl);
        return $p['scheme'] . '://' . $p['host'] . (isset($p['port']) ? ':' . $p['port'] : '');
    }

    private function robots(): Robots
    {
        return $this->robots ??= $this->loadRobots(false);
    }

    /** Parsed robots.txt, from the {meta} cache unless $fresh. */
    private function loadRobots(bool $fresh): Robots
    {
        if (!$fresh) {
            $data = json_decode((string) ($this->getMeta('crawl_robots') ?? ''), true);
            if (is_array($data)) {
                return $this->robots = Robots::fromArray($data);
            }
        }

        $fetch = $this->fetch($this->origin() . '/robots.txt');
        $res = $fetch['response'];
        $robots = $fetch['skip'] === null && $res['status'] === 200 ? Robots::parse($res['body']) : new Robots();

        $this->setMeta('crawl_robots', (string) json_encode($robots->toArray(), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
        return $this->robots = $robots;
    }

    // ---------------------------------------------------------------- sitemaps

    /**
     * Reads sitemaps (and the child sitemaps of an index) into the queue.
     *
     * @param list<string> $urls
     * @return int page URLs found (queued or already there)
     */
    private function readSitemaps(array $urls, int &$read): int
    {
        $found = 0;
        $pending = $urls;
        $seen = [];
        $children = 0;
        while ($pending !== [] && $this->count() < $this->maxPages) {
            $sitemap = array_shift($pending);
            $resolved = Url::resolve($this->origin() . '/', $sitemap);
            $norm = $resolved !== null ? $this->sameSite(Url::normalize($resolved, true)) : null;
            if ($norm === null || isset($seen[$norm]) || preg_match('#\.gz(?:\?|$)#i', $norm)) {
                continue;
            }
            $seen[$norm] = true;
            $fetch = $this->fetch($norm);
            $res = $fetch['response'];
            if ($fetch['skip'] !== null || $res['status'] !== 200 || str_starts_with($res['body'], "\x1f\x8b")) {
                continue;
            }
            $read++;
            [$kind, $locs] = self::parseSitemap($res['body']);
            if ($kind === 'sitemapindex') {
                foreach ($locs as $loc) {
                    if ($children >= self::MAX_CHILD_SITEMAPS) {
                        break;
                    }
                    $children++;
                    $pending[] = $loc;
                }
            } elseif ($kind === 'urlset') {
                foreach ($locs as $loc) {
                    if ($this->count() >= $this->maxPages) {
                        break;
                    }
                    $page = $this->sameSite(Url::normalize($loc, $this->keepQuery));
                    if ($page === null) {
                        continue;
                    }
                    $found++;
                    $this->enqueue($page, 1, 'sitemap');
                }
            }
        }
        return $found;
    }

    /** @return array{0: string, 1: list<string>} root element name and its <loc> values */
    private static function parseSitemap(string $xml): array
    {
        if (trim($xml) === '') {
            return ['', []];
        }
        // No sitemap needs a DTD: refusing them stops entity expansion ("billion laughs")
        if (stripos($xml, '<!DOCTYPE') !== false || stripos($xml, '<!ENTITY') !== false) {
            return ['', []];
        }
        $doc = new DOMDocument();
        $prev = libxml_use_internal_errors(true);
        // No LIBXML_NOENT: external entities stay unresolved (no XXE); DTDs are refused above
        $ok = $doc->loadXML($xml, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING | LIBXML_COMPACT);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);
        if (!$ok || $doc->documentElement === null) {
            return ['', []];
        }
        $kind = strtolower((string) $doc->documentElement->localName);
        $locs = [];
        foreach ($doc->getElementsByTagNameNS('*', 'loc') as $loc) {
            $parent = strtolower((string) $loc->parentNode?->localName);
            if (($kind === 'urlset' && $parent === 'url') || ($kind === 'sitemapindex' && $parent === 'sitemap')) {
                $v = trim($loc->textContent);
                if ($v !== '') {
                    $locs[] = $v;
                }
            }
        }
        return [$kind, $locs];
    }

    // ---------------------------------------------------------------- meta

    private function getMeta(string $name): ?string
    {
        $v = $this->db->value('SELECT value FROM {meta} WHERE name = ?', [$name]);
        return $v !== null ? (string) $v : null;
    }

    private function setMeta(string $name, string $value): void
    {
        $this->db->replace('meta', ['name' => $name, 'value' => $value]);
    }
}

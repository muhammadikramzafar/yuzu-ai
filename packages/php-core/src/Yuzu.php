<?php

declare(strict_types=1);

namespace Yuzu;

use InvalidArgumentException;
use Yuzu\Admin\AdminApi;
use Yuzu\Admin\Auth;
use Yuzu\Admin\PasswordAuth;
use Yuzu\Ai\Budget;
use Yuzu\Ai\BudgetMailer;
use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\ChainPlanner;
use Yuzu\Ai\Geo;
use Yuzu\Ai\Router;
use Yuzu\Chat\ChatService;
use Yuzu\Chat\PromptBuilder;
use Yuzu\Config\Settings;
use Yuzu\Crawl\Crawler;
use Yuzu\Http\Api;
use Yuzu\Http\CurlTransport;
use Yuzu\Http\Request;
use Yuzu\Http\Transport;
use Yuzu\Knowledge\FactsSource;
use Yuzu\Knowledge\Index;
use Yuzu\Knowledge\IndexSource;
use Yuzu\Knowledge\KnowledgeBase;
use Yuzu\Knowledge\QueryTranslator;
use Yuzu\Knowledge\Source;
use Yuzu\Knowledge\Synonyms;
use Yuzu\Leads\LeadForm;
use Yuzu\Leads\LeadService;
use Yuzu\Leads\LeadStore;
use Yuzu\Leads\Notifier;
use Yuzu\Leads\WebhookKey;
use Yuzu\Packs\Packs;
use Yuzu\Providers\Catalog;
use Yuzu\Providers\EndpointGuard;
use Yuzu\Providers\MockProvider;
use Yuzu\Providers\ModelLister;
use Yuzu\Providers\Provider;
use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;
use Yuzu\Support\Hours;

/**
 * Entry point. Every platform package (WordPress, Laravel, plain PHP) builds one of these.
 *
 *   $yuzu = new Yuzu([
 *       'secret'   => '64 random hex chars, kept outside the web root',
 *       'database' => ['sqlite' => '/path/outside/webroot/yuzu.sqlite'],
 *       'config'   => ['site' => ['name' => 'Acme', 'url' => 'https://acme.ae']],
 *   ]);
 *   $yuzu->install();                                   // once, and after upgrades
 *   $yuzu->api()->handle(Request::fromGlobals('/yuzu'))->send();
 *   $yuzu->admin(['path' => '/yuzu-admin/'])->handle(Request::fromGlobals('/yuzu-admin'))->send();
 */
final class Yuzu
{
    public const VERSION = '0.3.0';

    private Database $db;
    private Store $store;
    private Crypto $crypto;
    private Settings $settings;
    private Catalog $catalog;
    private Transport $transport;
    private bool $dev;
    /** @var list<Source> */
    private array $sources;
    /** @var list<string> */
    private array $skipped = [];
    private ?Router $router = null;
    private ?Budget $budget = null;
    private ?EndpointGuard $endpointGuard = null;
    private ?ModelLister $modelLister = null;
    private Index $index;
    private Packs $packs;

    /**
     * @param array{
     *   secret: string,
     *   database: Database|array{sqlite?: string, mysql?: array<string, mixed>, prefix?: string},
     *   config?: array<string, mixed>,
     *   keys?: array<string, array<string, string>>,
     *   dev?: bool,
     *   sources?: list<Source>,
     *   transport?: Transport,
     *   providers?: list<Provider|ChainEntry>,
     *   catalog_file?: string,
     *   prompt_file?: string,
     *   packs_dir?: string,
     *   mailer?: callable(string, string, string, array<string, string>): bool,
     *   mail_from?: string,
     *   on_lead?: callable(array<string, mixed>): mixed,
     *   webhook_resolver?: callable(string): list<string>,
     *   crawl_resolver?: callable(string): list<string>,
     *   country?: callable(Request): ?string,
     * } $options
     *   mailer: sends lead emails (to, subject, plain-text body, headers); default PHP mail().
     *   mail_from: From address for lead emails (default: the server's own).
     *   on_lead: called with each new lead (decrypted array) after it is saved; errors are logged only.
     *   webhook_resolver: host => IPs, used by the webhook's private-address check (tests).
     *   crawl_resolver: host => IPs, used by the crawler's private-address check (tests).
     *   providers: a fixed chain instead of the catalog (tests); a bare Provider is a free entry.
     *   country: the visitor's country (ISO 3166-1 alpha-2) from a trusted host source, or null for
     *   unknown. Used only to decide whether a region-restricted free tier (Gemini) may answer.
     *   When set it is authoritative: its null means unknown and Cloudflare's header is not read.
     */
    public function __construct(private readonly array $options)
    {
        if (empty($options['secret']) || !is_string($options['secret'])) {
            throw new InvalidArgumentException('Yuzu: "secret" is required');
        }
        $this->crypto = new Crypto($options['secret']);
        $this->db = self::connect($options['database'] ?? null);
        $this->store = new Store($this->db);
        $this->dev = (bool) ($options['dev'] ?? false);
        $this->catalog = new Catalog($options['catalog_file'] ?? null);
        $this->transport = $options['transport'] ?? new CurlTransport();
        $this->settings = new Settings($this->store, $this->crypto, $options['config'] ?? [], $options['keys'] ?? []);
        $this->sources = $options['sources'] ?? [];
        $this->packs = new Packs($options['packs_dir'] ?? null);
        $synonyms = $this->pack()['synonyms'];
        $this->index = new Index($this->db, $synonyms !== [] ? new Synonyms($synonyms) : null);
    }

    /** The searchable site knowledge (crawled pages and pages a platform adds itself). */
    public function index(): Index
    {
        return $this->index;
    }

    /**
     * The site crawler. Call start() once, then step() until it reports done (the admin panel
     * does this in short requests, so it works on shared hosting with request time limits).
     *
     * @param array<string, mixed> $options see Crawler; site_url defaults to the site.url setting
     */
    public function crawler(array $options = []): Crawler
    {
        $siteUrl = (string) ($options['site_url'] ?? $this->settings->get('site.url', ''));
        if ($siteUrl === '') {
            throw new InvalidArgumentException('Yuzu: set site.url before crawling');
        }
        // Private / loopback hosts only in dev mode or with crawl.allow_private in the host config
        $allowPrivate = $this->dev || $this->settings->strictTrue('crawl.allow_private');
        return new Crawler($this->db, $this->index, $this->transport, array_merge(['allow_private' => $allowPrivate, 'resolver' => $this->options['crawl_resolver'] ?? null], $options, ['site_url' => $siteUrl]));
    }

    /** Built-in sources (facts, site index with cross-language search) plus the host's own. @return list<Source> */
    public function sources(): array
    {
        return array_merge(
            [new FactsSource($this->store), new IndexSource($this->index, new QueryTranslator($this->router(), $this->store))],
            $this->sources,
        );
    }

    /** Creates or upgrades the tables. Call on install and after each update. */
    public function install(): int
    {
        return (new Schema($this->db))->migrate();
    }

    public function api(): Api
    {
        $chat = $this->chat();
        return new Api(
            $this->settings,
            $chat,
            $this->router(),
            $this->dev,
            null,
            $this->leadService($chat),
            $this->leadForm(),
            $this->pack(),
            fn (Request $request): ?string => $this->country($request)['country'],
        );
    }

    /**
     * The admin panel and its JSON API (spec/admin-api.md).
     *
     * @param array{auth?: ?Auth, public_api?: string, path?: string, crawler?: array<string, mixed>, assets_dir?: string} $options
     *   auth: who may use it (default: the built-in password login);
     *   public_api: the public API base the panel previews the widget from (default "/yuzu/");
     *   path: the URL path the admin is mounted at, for links and the cookie (default "/yuzu-admin/");
     *   crawler: extra Crawler options for crawls started from the panel;
     *   assets_dir: the folder the panel's files (admin.js, admin.css, fonts) are served from
     *   (default: the core's resources/admin)
     */
    public function admin(array $options = []): AdminApi
    {
        $path = '/' . trim((string) ($options['path'] ?? '/yuzu-admin/'), '/') . '/';
        $path = $path === '//' ? '/' : $path;
        $auth = $options['auth'] ?? new PasswordAuth($this->store, $this->crypto, $path);
        return new AdminApi(
            $this,
            $auth,
            (string) ($options['public_api'] ?? '/yuzu/'),
            $path,
            (array) ($options['crawler'] ?? []),
            isset($options['assets_dir']) ? (string) $options['assets_dir'] : null,
        );
    }

    /** The chain as configured (settings "chain", else the catalog default), before keys and the free-only guard. @return list<array<string, mixed>> */
    public function chain(): array
    {
        $chain = (array) $this->settings->get('chain', []);
        return $chain !== [] ? array_values($chain) : $this->catalog->defaultChain();
    }

    public function transport(): Transport
    {
        return $this->transport;
    }

    public function dev(): bool
    {
        return $this->dev;
    }

    public function chat(): ChatService
    {
        return new ChatService(
            $this->settings,
            $this->store,
            $this->router(),
            new KnowledgeBase($this->sources()),
            new PromptBuilder($this->settings, $this->options['prompt_file'] ?? null, $this->pack()),
            $this->crypto,
            $this->leads(),
        );
    }

    /** The AI router: chain entries in this mode's order, the budget gate and the free-only guard. */
    public function router(): Router
    {
        if ($this->router === null) {
            $limits = (array) $this->settings->get('limits', []);
            $this->legacyAllowPaidNotice();
            $this->router = new Router($this->chainEntries(), $this->store, $limits, $this->budget(), $this->aiMode());
        }
        return $this->router;
    }

    /**
     * Every usable chain entry (free and paid), in chain order, before the mode is applied
     * (spec/v0.2.md 1.4). Paid entries are listed in free_only too (for the panel); the Router never
     * calls them there. Not cached: reflects the settings at the time of the call.
     *
     * @return list<ChainEntry>
     */
    public function chainEntries(): array
    {
        $this->skipped = [];
        if (isset($this->options['providers'])) {
            $entries = [];
            foreach ((array) $this->options['providers'] as $p) {
                $entries[] = $p instanceof ChainEntry ? $p : new ChainEntry($p);
            }
            return $entries;
        }
        $chain = $this->chain();
        $credentials = $this->settings->credentials($this->catalog->providerFields());
        $entries = $this->catalog->entries($chain, $credentials, $this->transport, [
            'plans' => (array) $this->settings->get('ai.plans', []),
            'prices' => (array) $this->settings->get('ai.prices', []),
            'custom_self_hosted' => $this->settings->strictTrue('ai.custom.self_hosted'),
            'custom_label' => (string) $this->settings->get('ai.custom.label', ''),
            'endpoint_guard' => $this->endpointGuard(),
            'live_prices' => $this->livePrices($chain, $credentials),
        ], $this->skipped);

        // Development without any usable key: two mocks, so the widget and fallback can be tried
        if ($this->dev && !$this->anyUsable($entries)) {
            $entries[] = new ChainEntry(new MockProvider('mock'));
            $entries[] = new ChainEntry(new MockProvider('mock-fallback'));
        }
        return $entries;
    }

    /**
     * The providers a chat would try, in the order the AI mode gives (free and paid; paid only in a
     * paid mode). For v0.1 callers; new code uses chainEntries() or router()->plan().
     *
     * @return list<Provider>
     */
    public function providers(): array
    {
        return array_map(
            static fn (ChainEntry $e): Provider => $e->provider,
            ChainPlanner::order($this->chainEntries(), $this->aiMode(), 'chat'),
        );
    }

    /** Chain entries not used and why (for the admin panel). @return list<string> */
    public function skippedProviders(): array
    {
        $this->chainEntries();
        return $this->skipped;
    }

    /**
     * The effective AI mode: ai.mode when known, else free_only; always free_only when the host
     * config sets allow_paid to false. Paid calls also need BudgetGate::paidAllowed().
     */
    public function aiMode(): string
    {
        return $this->settings->aiMode();
    }

    /** The monthly budget (spec/v0.2.md 3.6): the Router's gate for paid calls, and its status for the panel. */
    public function budget(): Budget
    {
        if ($this->budget === null) {
            $mailer = new BudgetMailer(
                $this->settings,
                $this->options['mailer'] ?? null,
                isset($this->options['mail_from']) ? (string) $this->options['mail_from'] : null,
            );
            $this->budget = new Budget($this->db, $this->settings, $mailer);
        }
        return $this->budget;
    }

    /** Model lists from the providers (cached), with prices where they publish them. */
    public function modelLister(): ModelLister
    {
        return $this->modelLister ??= new ModelLister($this->catalog, $this->transport, $this->store, $this->endpointGuard());
    }

    /** The custom endpoint's address check (https, no private addresses unless allowed in code or dev mode). */
    public function endpointGuard(): EndpointGuard
    {
        return $this->endpointGuard ??= new EndpointGuard($this->settings->strictTrue('ai.custom.allow_private'), $this->dev);
    }

    /**
     * The visitor's country for this request and where it came from (spec/v0.2.md 4.2): the
     * request (host), the `country` option (host), then CF-IPCountry when geo.trust_cloudflare is on.
     * Used once for routing and dropped: never store it or send it on.
     *
     * @return array{country: ?string, source: 'host'|'cloudflare'|'none'}
     */
    public function country(Request $request): array
    {
        return Geo::resolve($request, $this->settings, $this->countryOption());
    }

    /**
     * Where the country can come from without looking at a request: host (the `country` option),
     * cloudflare or none. A host that only sets Request::$country is not visible here, so hosts
     * with a configured source also pass the option (WordPress: when the filter has a callback).
     *
     * @return 'host'|'cloudflare'|'none'
     */
    public function geoSource(): string
    {
        return Geo::source($this->settings, $this->countryOption());
    }

    /**
     * Provider names that can be tried in the current mode, for the privacy text. Region-restricted
     * free tiers are included (they may answer some visitors).
     *
     * @return list<string>
     */
    public function enabledProviderLabels(): array
    {
        $labels = [];
        foreach (ChainPlanner::order($this->chainEntries(), $this->aiMode(), 'chat') as $entry) {
            $name = $entry->provider->provider();
            $label = (string) ($this->catalog->provider($name)['label'] ?? $name);
            if ($name === 'custom') {
                $custom = trim((string) $this->settings->get('ai.custom.label', ''));
                $label = $custom !== '' ? $custom : $label;
            }
            if ($label !== '' && !in_array($label, $labels, true)) {
                $labels[] = $label;
            }
        }
        return $labels;
    }

    public function addSource(Source $source): void
    {
        $this->sources[] = $source;
    }

    /** Deletes chats, usage rows and leads older than the retention settings. Run daily (cron or scheduler). */
    public function cleanup(): array
    {
        try {
            // Stale budget holds are settled as spent in full (and the 80% check runs)
            $this->budget()->sweep();
        } catch (\Throwable $e) {
            // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
            error_log('Yuzu: budget sweep failed (' . get_class($e) . ')');
        }
        return $this->store->cleanup(
            $this->settings->int('retention.chat_days', 30),
            $this->settings->int('retention.usage_days', 180),
            $this->settings->int('retention.lead_days', 365),
            max(1, $this->settings->int('limits.total_timeout', 40)) + Budget::STALE_GRACE,
        );
    }

    /** The business-type packs (spec/packs/). */
    public function packs(): Packs
    {
        return $this->packs;
    }

    /** The pack chosen in the settings ("pack"), or the general one. @return array<string, mixed> */
    public function pack(): array
    {
        return $this->packs->get((string) $this->settings->get('pack', Packs::DEFAULT));
    }

    /** Leads (encrypted at rest). */
    public function leads(): LeadStore
    {
        return new LeadStore($this->db, $this->crypto);
    }

    public function leadForm(): LeadForm
    {
        return new LeadForm($this->settings, $this->pack());
    }

    /** Working hours from the "hours" settings. */
    public function hours(): Hours
    {
        return new Hours((array) $this->settings->get('hours', []));
    }

    /** Lead notifications: email, webhook and the host's on_lead callback. */
    public function notifier(): Notifier
    {
        return new Notifier($this->settings, $this->crypto, $this->transport, $this->leadForm(), [
            'mailer' => $this->options['mailer'] ?? null,
            'on_lead' => $this->options['on_lead'] ?? null,
            'resolver' => $this->options['webhook_resolver'] ?? null,
            'webhook_key' => fn (): string => $this->webhookKey()->get(),
        ], isset($this->options['mail_from']) ? (string) $this->options['mail_from'] : null);
    }

    /** The webhook signing key: a stored random key once regenerated, else the one derived from the secret. */
    public function webhookKey(): WebhookKey
    {
        return new WebhookKey($this->store, $this->crypto);
    }

    /** POST /lead, /handoff, /forget and /consent. */
    public function leadService(?ChatService $chat = null): LeadService
    {
        return new LeadService($this->settings, $this->store, $this->leads(), $this->leadForm(), $this->notifier(), $this->router(), $this->crypto, $this->hours(), $chat ?? $this->chat());
    }

    public function settings(): Settings
    {
        return $this->settings;
    }

    public function store(): Store
    {
        return $this->store;
    }

    public function catalog(): Catalog
    {
        return $this->catalog;
    }

    public function crypto(): Crypto
    {
        return $this->crypto;
    }

    /** The host's `country` option, when it is a closure or an invokable object (never a function name). */
    private function countryOption(): ?callable
    {
        $option = $this->options['country'] ?? null;
        return $option instanceof \Closure || (is_object($option) && is_callable($option)) ? $option : null;
    }

    /**
     * Cached live prices (OpenRouter, Hugging Face) for the chain's providers with credentials;
     * read from the model-list cache only, never the network.
     *
     * @param list<array<string, mixed>> $chain
     * @param array<string, array<string, string>> $credentials
     * @return array<string, array{input: float, output: float}>
     */
    private function livePrices(array $chain, array $credentials): array
    {
        $live = [];
        $seen = [];
        foreach ($chain as $entry) {
            $name = is_array($entry) ? (string) ($entry['provider'] ?? '') : '';
            if ($name === '' || isset($seen[$name]) || !isset($credentials[$name])) {
                continue;
            }
            $seen[$name] = true;
            try {
                $live += $this->modelLister()->livePrices($name, $credentials[$name]);
            } catch (\Throwable) {
                // No live price: the catalog or owner price is used, or the entry is skipped
            }
        }
        return $live;
    }

    /** @param list<ChainEntry> $entries */
    private function anyUsable(array $entries): bool
    {
        $mode = $this->aiMode();
        foreach ($entries as $entry) {
            if ($entry->billing === 'free' ? $entry->restrictedRegions === [] : $mode !== 'free_only') {
                return true;
            }
        }
        return false;
    }

    /** allow_paid: true is replaced by ai.mode and does nothing on its own: say so once (a month). */
    private function legacyAllowPaidNotice(): void
    {
        if ($this->settings->get('allow_paid') !== true) {
            return;
        }
        try {
            if ($this->store->state('notice:allow_paid') === null) {
                // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- operational log line without visitor data; the framework-free core has no other logger
                error_log('Yuzu: allow_paid is replaced by ai.mode; see docs/configuration.md');
                $this->store->setState('notice:allow_paid', '1', 30 * 86400);
            }
        } catch (\Throwable) {
            // A notice must never break a chat
        }
    }

    private static function connect(mixed $db): Database
    {
        if ($db instanceof Database) {
            return $db;
        }
        if (!is_array($db)) {
            throw new InvalidArgumentException('Yuzu: "database" is required: a Database, ["sqlite" => file] or ["mysql" => [...]]');
        }
        $prefix = (string) ($db['prefix'] ?? 'yuzu_');
        if (isset($db['sqlite'])) {
            return Database::sqlite((string) $db['sqlite'], $prefix);
        }
        if (isset($db['mysql']) && is_array($db['mysql'])) {
            return Database::mysql($db['mysql'], $prefix);
        }
        throw new InvalidArgumentException('Yuzu: unknown "database" option');
    }
}

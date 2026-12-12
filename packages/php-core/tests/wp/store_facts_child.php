<?php

declare(strict_types=1);

/*
 * WordPress plugin pieces that don't need a real WordPress: Yuzu_AI_Store_Facts and the
 * country filter in Yuzu_AI_Http, against small stubs of the WordPress and WooCommerce
 * functions they call. Run in its own process by WordPressStoreFactsTest.php, so the stubs
 * never meet the core tests:
 *   php tests/wp/store_facts_child.php
 */

error_reporting(E_ALL);
ini_set('display_errors', '1');
set_error_handler(static function (int $no, string $msg, string $file, int $line): bool {
    throw new ErrorException($msg, 0, $no, $file, $line);
});

$core = dirname(__DIR__, 2);
require $core . '/autoload.php';
require $core . '/tests/support.php';

define('ABSPATH', __DIR__ . '/');
define('HOUR_IN_SECONDS', 3600);

// ------------------------------------------------------------------ WordPress stubs

/** Test state: options, filters, scheduled events, pages, WooCommerce setup. */
final class WpState
{
    public static array $options = [];
    public static array $filters = [];
    public static array $actions = [];
    public static array $events = [];
    public static array $transients = [];
    public static array $posts = [];
    public static array $log = [];
    public static array $queries = [];
    public static bool $taxes = true;
    public static bool $pricesIncludeTax = true;
    public static array $rates = [];
    public static array $zones = [];
    public static array $gateways = [];
    public static ?\Yuzu\Yuzu $yuzu = null;

    public static function reset(): void
    {
        self::$options = [
            'woocommerce_store_address' => 'Shop 4, Al Wasl Road',
            'woocommerce_store_address_2' => '',
            'woocommerce_store_city' => 'Jumeirah',
            'woocommerce_store_postcode' => '',
            'woocommerce_default_country' => 'AE:DU',
            'woocommerce_tax_display_shop' => 'incl',
        ];
        self::$filters = [];
        self::$events = [];
        self::$transients = [];
        self::$log = [];
        self::$queries = [];
        self::$taxes = true;
        self::$pricesIncludeTax = true;
        self::$rates = [7 => ['rate' => '5.0000', 'label' => 'VAT', 'shipping' => 'yes', 'compound' => 'no']];
        self::$posts = [
            10 => new WP_Post(['ID' => 10, 'post_status' => 'publish', 'post_password' => '', 'post_name' => 'refund_returns', 'post_content' => '']),
            11 => new WP_Post(['ID' => 11, 'post_status' => 'publish', 'post_password' => '', 'post_name' => 'my-account', 'post_content' => '[woocommerce_my_account]']),
            12 => new WP_Post(['ID' => 12, 'post_status' => 'publish', 'post_password' => '', 'post_name' => 'terms', 'post_content' => '']),
            13 => new WP_Post(['ID' => 13, 'post_status' => 'publish', 'post_password' => '', 'post_name' => 'track-order', 'post_content' => '[woocommerce_order_tracking]']),
            14 => new WP_Post(['ID' => 14, 'post_status' => 'draft', 'post_password' => '', 'post_name' => 'old-terms', 'post_content' => '']),
            15 => new WP_Post(['ID' => 15, 'post_status' => 'publish', 'post_password' => '', 'post_name' => 'shop', 'post_content' => '']),
            16 => new WP_Post(['ID' => 16, 'post_status' => 'publish', 'post_password' => '', 'post_name' => 'checkout', 'post_content' => '[woocommerce_checkout]']),
        ];
        self::$zones = [
            1 => ['name' => 'UAE', 'location' => 'United Arab Emirates', 'methods' => [
                new WC_Shipping_Method_Stub('flat_rate', 3, 'Standard delivery', ['cost' => '15']),
                new WC_Shipping_Method_Stub('free_shipping', 4, 'Free delivery', ['requires' => 'min_amount', 'min_amount' => '200']),
                new WC_Shipping_Method_Stub('local_pickup', 5, 'Pick up from our Jumeirah shop', []),
                new WC_Shipping_Method_Stub('flat_rate', 6, 'Express (2 hours)', ['cost' => '10 * [qty]']),
            ]],
            2 => ['name' => 'GCC', 'location' => 'Saudi Arabia, Oman', 'methods' => [
                new WC_Shipping_Method_Stub('flat_rate', 8, 'GCC shipping', ['cost' => '60'], false), // disabled
            ]],
            0 => ['name' => 'Locations not covered by your other zones', 'location' => 'Everywhere', 'methods' => []],
        ];
        self::$gateways = [
            new WC_Gateway_Stub('bacs', 'Direct bank transfer', 'no'),
            new WC_Gateway_Stub('cod', 'Cash on delivery', 'yes', ['enable_for_methods' => ['flat_rate:3', 'local_pickup']]),
            new WC_Gateway_Stub('stripe', 'Credit or debit card <img src="x">', 'yes', ['secret_key' => 'sk_live_SECRET']),
            new WC_Gateway_Stub('tabby_installments', 'Pay in 4 with Tabby', 'yes'),
            new WC_Gateway_Stub('tamara-gateway', 'Tamara', 'no'),
        ];
        Yuzu_AI_Store_Facts::reset();
    }
}

final class WP_Post
{
    public int $ID = 0;
    public string $post_status = 'publish';
    public string $post_password = '';
    public string $post_name = '';
    public string $post_content = '';

    public function __construct(array $f)
    {
        foreach ($f as $k => $v) {
            $this->$k = $v;
        }
    }
}

final class WP_Query
{
    public array $posts = [];

    public function __construct(array $args)
    {
        WpState::$queries[] = $args;
        if (($args['post_type'] ?? '') !== 'page') {
            throw new RuntimeException('only pages may be queried, got ' . json_encode($args['post_type'] ?? null));
        }
        $needle = (string) ($args['s'] ?? '');
        foreach (WpState::$posts as $p) {
            if ($p->post_status === 'publish' && $needle !== '' && str_contains($p->post_content, $needle)) {
                $this->posts[] = $p->ID;
                break;
            }
        }
    }
}

function add_action(string $hook, $cb, int $prio = 10, int $args = 1): void
{
    WpState::$actions[$hook][] = $cb;
}
function add_filter(string $hook, $cb, int $prio = 10, int $args = 1): void
{
    WpState::$filters[$hook][] = $cb;
}
function apply_filters(string $hook, $value, ...$args)
{
    foreach (WpState::$filters[$hook] ?? [] as $cb) {
        $value = $cb($value, ...$args);
    }
    return $value;
}
function has_filter(string $hook, $cb = false)
{
    return !empty(WpState::$filters[$hook]);
}
function do_action(string $hook, ...$args): void
{
    foreach (WpState::$actions[$hook] ?? [] as $cb) {
        $cb(...$args);
    }
}
function get_option(string $name, $default = false)
{
    return WpState::$options[$name] ?? $default;
}
function wp_next_scheduled(string $hook)
{
    foreach (WpState::$events as $e) {
        if ($e['hook'] === $hook) {
            return $e['time'];
        }
    }
    return false;
}
function wp_schedule_single_event(int $time, string $hook, array $args = []): bool
{
    WpState::$events[] = ['time' => $time, 'hook' => $hook, 'args' => $args];
    return true;
}
function wp_clear_scheduled_hook(string $hook): void
{
    WpState::$events = array_values(array_filter(WpState::$events, static fn ($e) => $e['hook'] !== $hook));
}
function home_url(string $path = ''): string
{
    return 'https://shop.ae' . $path;
}
function get_locale(): string
{
    return 'en_US';
}
function get_post(int $id): ?WP_Post
{
    return WpState::$posts[$id] ?? null;
}
const OBJECT = 'OBJECT';
function get_page_by_path(string $path, $output = OBJECT, $type = 'page')
{
    foreach (WpState::$posts as $post) {
        if ($post->post_name === $path) {
            return $post;
        }
    }
    return null;
}
function get_permalink($id): string
{
    $id = $id instanceof WP_Post ? $id->ID : (int) $id;
    return isset(WpState::$posts[$id]) ? 'https://shop.ae/' . WpState::$posts[$id]->post_name . '/' : '';
}
function esc_url_raw(string $url): string
{
    return $url;
}
function get_transient(string $k)
{
    return WpState::$transients[$k] ?? false;
}
function set_transient(string $k, $v, int $ttl = 0): bool
{
    WpState::$transients[$k] = $v;
    return true;
}
function strip_shortcodes(string $s): string
{
    return (string) preg_replace('/\[[^\]]*\]/', '', $s);
}
function wp_strip_all_tags(string $s): string
{
    // As WordPress: script and style elements go with their contents
    $s = (string) preg_replace('@<(script|style)[^>]*?>.*?</\\1>@si', '', $s);
    return trim(strip_tags($s));
}
function sanitize_text_field(string $s): string
{
    // Close enough to WordPress's for the tests: valid UTF-8, no tags, no line breaks or octets
    $s = wp_strip_all_tags(wp_check_invalid_utf8($s));
    $s = (string) preg_replace('/[\r\n\t ]+/', ' ', $s);
    return trim((string) preg_replace('/%[a-f0-9]{2}/i', '', $s));
}
function sanitize_key(string $s): string
{
    return (string) preg_replace('/[^a-z0-9_\-]/', '', strtolower($s));
}
function wp_check_invalid_utf8(string $s): string
{
    return mb_check_encoding($s, 'UTF-8') ? $s : '';
}
function wp_json_encode($v, int $flags = 0)
{
    return json_encode($v, $flags);
}
function wp_unslash($v)
{
    return is_array($v) ? array_map('wp_unslash', $v) : (is_string($v) ? stripslashes($v) : $v);
}
function is_ssl(): bool
{
    return true;
}

// Things the store facts must never touch: orders, customers, the database directly
function wc_get_orders(...$a)
{
    throw new LogicException('wc_get_orders() called: store facts must not read orders');
}
function wc_get_order(...$a)
{
    throw new LogicException('wc_get_order() called: store facts must not read orders');
}
function wc_get_customer_order_count(...$a)
{
    throw new LogicException('customer data read');
}
final class WC_Order
{
    public function __construct(...$a)
    {
        throw new LogicException('WC_Order created: store facts must not read orders');
    }
}
final class WC_Customer
{
    public function __construct(...$a)
    {
        throw new LogicException('WC_Customer created: store facts must not read customers');
    }
}
final class NoDb
{
    public function __call(string $name, array $args)
    {
        throw new LogicException('$wpdb->' . $name . '() called: store facts read settings through the WooCommerce API only');
    }

    public function __get(string $name)
    {
        throw new LogicException('$wpdb->' . $name . ' read');
    }
}
$GLOBALS['wpdb'] = new NoDb();

// ------------------------------------------------------------------ WooCommerce stubs

final class WooCommerce
{
    public object $countries;

    public function __construct()
    {
        $this->countries = new class () {
            public function get_countries(): array
            {
                return ['AE' => 'United Arab Emirates', 'SA' => 'Saudi Arabia'];
            }

            public function get_states(string $c): array
            {
                return $c === 'AE' ? ['AZ' => 'Abu Dhabi', 'DU' => 'Dubai', 'SH' => 'Sharjah'] : [];
            }
        };
    }

    public function payment_gateways(): object
    {
        return new class () {
            public function payment_gateways(): array
            {
                return WpState::$gateways;
            }
        };
    }

    public function shipping(): object
    {
        return new class () {
            public function get_shipping_methods(): array
            {
                return [
                    'flat_rate' => new WC_Shipping_Method_Stub('flat_rate', 0, 'Flat rate', []),
                    'local_pickup' => new WC_Shipping_Method_Stub('local_pickup', 0, 'Local pickup', []),
                ];
            }
        };
    }
}
function WC(): WooCommerce
{
    static $wc = null;
    return $wc ??= new WooCommerce();
}
function wc_get_product($id)
{
    return null;
}
function get_woocommerce_currency(): string
{
    return 'AED';
}
function get_woocommerce_currency_symbol(string $c = ''): string
{
    return '&#x62f;.&#x625;';
}
function wc_tax_enabled(): bool
{
    return WpState::$taxes;
}
function wc_prices_include_tax(): bool
{
    return WpState::$pricesIncludeTax;
}
function wc_get_price_decimals(): int
{
    return 2;
}
function wc_get_page_id(string $page): int
{
    return ['refund_returns' => 10, 'myaccount' => 11, 'shop' => 15, 'checkout' => 16][$page] ?? -1;
}
function wc_terms_and_conditions_page_id(): int
{
    return 12;
}
function wc_get_endpoint_url(string $endpoint, string $value = '', string $permalink = ''): string
{
    return rtrim($permalink, '/') . '/' . $endpoint . '/';
}

final class WC_Tax
{
    public static function find_rates(array $args): array
    {
        return ($args['country'] ?? '') === 'AE' ? WpState::$rates : [];
    }
}

final class WC_Shipping_Method_Stub
{
    public function __construct(public string $id, public int $instance_id, private string $title, private array $opts, public bool $on = true)
    {
    }

    public function get_title(): string
    {
        return $this->title;
    }

    public function get_method_title(): string
    {
        return $this->title;
    }

    public function get_option(string $k, $d = '')
    {
        return $this->opts[$k] ?? $d;
    }
}

final class WC_Gateway_Stub
{
    public function __construct(public string $id, private string $title, public string $enabled, private array $settings = [])
    {
    }

    public function get_title(): string
    {
        return $this->title;
    }

    public function get_option(string $k, $d = '')
    {
        if ($k !== 'enable_for_methods') {
            throw new LogicException('gateway setting "' . $k . '" read: only titles and enable_for_methods may be');
        }
        return $this->settings[$k] ?? $d;
    }
}

final class WC_Shipping_Zone
{
    public function __construct(private int $id)
    {
    }

    public function get_id(): int
    {
        return $this->id;
    }

    public function get_zone_name(): string
    {
        return WpState::$zones[$this->id]['name'];
    }

    public function get_formatted_location(int $max = 10): string
    {
        return WpState::$zones[$this->id]['location'];
    }

    public function get_shipping_methods(bool $enabledOnly = false): array
    {
        return array_values(array_filter(WpState::$zones[$this->id]['methods'], static fn ($m) => !$enabledOnly || $m->on));
    }
}

final class WC_Shipping_Zones
{
    public static function get_zones(): array
    {
        $out = [];
        foreach (WpState::$zones as $id => $z) {
            if ($id > 0) {
                $out[$id] = ['zone_id' => $id, 'zone_name' => $z['name']];
            }
        }
        return $out;
    }

    public static function get_shipping_method(int $instance)
    {
        foreach (WpState::$zones as $z) {
            foreach ($z['methods'] as $m) {
                if ($m->instance_id === $instance) {
                    return $m;
                }
            }
        }
        return false;
    }
}

// ------------------------------------------------------------------ plugin stub (engine on SQLite)

final class Yuzu_AI_Plugin
{
    public static function try_yuzu(): ?\Yuzu\Yuzu
    {
        return WpState::$yuzu;
    }

    public static function yuzu(): \Yuzu\Yuzu
    {
        return WpState::$yuzu;
    }

    public static function log(\Throwable $e): void
    {
        WpState::$log[] = get_class($e) . ': ' . $e->getMessage();
    }

    public static function clip(string $s, int $max): string
    {
        return mb_substr($s, 0, $max);
    }
}

$plugin = dirname($core) . '/wordpress/includes';
require $plugin . '/class-yuzu-ai-woocommerce.php'; // loads class-yuzu-ai-store-facts.php
require $plugin . '/class-yuzu-ai-http.php';

/** All store facts documents (one per linked page, one without a link), merged; null when there are none. */
function facts_doc(): ?array
{
    $db = WpState::$yuzu->store()->db();
    $rows = $db->all('SELECT id, url, title, source FROM {documents} WHERE source = ? ORDER BY id', ['store']);
    if ($rows === []) {
        return null;
    }
    $doc = ['source' => 'store', 'docs' => [], 'chunks' => []];
    foreach ($rows as $row) {
        $chunks = $db->all('SELECT heading, text FROM {chunks} WHERE document_id = ? ORDER BY id', [$row['id']]);
        $doc['docs'][$row['url']] = ['title' => $row['title'], 'headings' => array_column($chunks, 'heading')];
        $doc['chunks'] = array_merge($doc['chunks'], $chunks);
    }
    $doc['text'] = implode("\n", array_map(static fn ($c) => $c['heading'] . "\n" . $c['text'], $doc['chunks']));
    return $doc;
}

// ------------------------------------------------------------------ tests

T::test('wp store facts: facts built from options', function () {
    WpState::reset();
    WpState::$yuzu = make_yuzu();
    T::true(Yuzu_AI_Store_Facts::rebuild(), 'indexed');
    T::same([], WpState::$log, 'no errors');
    $doc = facts_doc();
    T::same('store', $doc['source']);
    $text = $doc['text'];
    T::contains('Store address: Shop 4, Al Wasl Road, Jumeirah, Dubai, United Arab Emirates', $text);
    T::contains('Prices are shown in AED and include 5% VAT.', $text);
    T::contains('Currency symbol: د.إ.', $text);
    T::contains('Zone "UAE" (United Arab Emirates): Standard delivery: 15 AED; Free delivery: free on orders of 200 AED or more; Pick up from our Jumeirah shop: pickup; Express (2 hours): cost shown at checkout.', $text);
    T::notContains('GCC', $text, 'a zone without enabled methods is left out');
    T::notContains('Rest of the world', $text, 'rest of the world without methods is left out');
    T::contains('Return and refund policy: https://shop.ae/refund_returns/', $text);
    T::contains('My account (sign in): https://shop.ae/my-account/', $text);
    T::contains('My account > Orders (order history and status after signing in): https://shop.ae/my-account/orders/', $text);
    T::contains('Order tracking page: https://shop.ae/track-order/', $text);
    T::contains('Terms and conditions: https://shop.ae/terms/', $text);
    T::same(7, count($doc['chunks']), 'one passage per section');

    // The visitor's words find it through the index (same path as products)
    $hits = WpState::$yuzu->index()->search('free delivery 200');
    T::same('', $hits[0]->url ?? null, 'delivery has no page, so no link');

    // Taxes shown without VAT, then taxes off: nothing said about VAT
    WpState::$options['woocommerce_tax_display_shop'] = 'excl';
    T::same(['Prices are shown in AED excluding 5% VAT; it is added at checkout.', 'Currency symbol: د.إ.'], Yuzu_AI_Store_Facts::currency());
    WpState::$taxes = false;
    T::same(['Prices are in AED (د.إ).'], Yuzu_AI_Store_Facts::currency());

    // Unpublished or password-protected pages are not offered
    WpState::$posts[12]->post_password = 'secret';
    T::same([], Yuzu_AI_Store_Facts::terms());
    WpState::$posts[10]->post_status = 'private';
    T::same([], Yuzu_AI_Store_Facts::returns());
    T::same([], Yuzu_AI_Store_Facts::crawl_seeds(), 'only published public pages are crawl seeds');

    // The tracking page lookup is one page query, cached
    T::same(1, count(WpState::$queries));
    Yuzu_AI_Store_Facts::account();
    T::same(1, count(WpState::$queries), 'cached');
    T::same('[woocommerce_order_tracking', WpState::$queries[0]['s']);
    T::same(1, WpState::$queries[0]['posts_per_page']);
});

T::test('wp store facts: each section links to its own page, or has no link', function () {
    WpState::reset();
    WpState::$yuzu = make_yuzu();
    T::true(Yuzu_AI_Store_Facts::rebuild());
    $doc = facts_doc();
    $urls = array_keys($doc['docs']);
    sort($urls);
    T::same(
        ['', 'https://shop.ae/checkout/#yuzu-store-facts', 'https://shop.ae/refund_returns/#yuzu-store-facts', 'https://shop.ae/shop/#yuzu-store-facts', 'https://shop.ae/terms/#yuzu-store-facts', 'https://shop.ae/track-order/#yuzu-store-facts'],
        $urls,
        'one document per page, plus one without an address'
    );
    T::same(['Store address', 'Delivery and shipping zones'], $doc['docs']['']['headings'], 'sections without a page share the unlinked document');
    T::same('Return and refund policy', $doc['docs']['https://shop.ae/refund_returns/#yuzu-store-facts']['title']);
    T::same(7, count($doc['chunks']), 'every section is still indexed');

    $kb = new \Yuzu\Knowledge\KnowledgeBase([new \Yuzu\Knowledge\IndexSource(WpState::$yuzu->index())]);
    $links = static fn (string $q): array => $kb->retrieve($q, null, 'en', 7000)['links'];

    // Answers that cite a page link to it (not to the home page)
    $ret = $links('what is your return and refund policy');
    T::same('https://shop.ae/refund_returns/#yuzu-store-facts', $ret[0]['url'] ?? null);
    $pay = $links('which payment methods can I pay with at checkout');
    T::same('https://shop.ae/checkout/#yuzu-store-facts', $pay[0]['url'] ?? null);
    foreach ([$ret, $pay] as $set) {
        foreach ($set as $l) {
            T::notContains('https://shop.ae/#', $l['url'], 'never the bare home page');
        }
    }

    // No delivery page: the delivery answer is still found, but no link chip is offered for it
    $found = $kb->retrieve('do you deliver free delivery 200', null, 'en', 7000);
    T::contains('Free delivery', $found['facts']);
    T::same([], $found['links'], 'no chip for a section without a page');

    // A shipping policy page makes the chip appear
    WpState::$posts[17] = new WP_Post(['ID' => 17, 'post_status' => 'publish', 'post_password' => '', 'post_name' => 'shipping-policy', 'post_content' => '']);
    T::true(Yuzu_AI_Store_Facts::rebuild());
    T::same('https://shop.ae/shipping-policy/#yuzu-store-facts', ($links('do you deliver free delivery 200')[0]['url'] ?? null));
    T::same(['Store address'], facts_doc()['docs']['']['headings']);

    // A draft page is not offered, and the filter can set or clear a link
    WpState::$posts[17]->post_status = 'draft';
    add_filter('yuzu_ai_store_fact_pages', static function (array $p) {
        $p['Return and refund policy'] = '';
        $p['Store address'] = 'https://shop.ae/contact/';
        $p['Terms and conditions'] = 'javascript:alert(1)';
        return $p;
    });
    T::true(Yuzu_AI_Store_Facts::rebuild());
    $urls = array_keys(facts_doc()['docs']);
    T::false(in_array('https://shop.ae/shipping-policy/#yuzu-store-facts', $urls, true), 'draft page');
    T::false(in_array('https://shop.ae/refund_returns/#yuzu-store-facts', $urls, true), 'cleared by the filter');
    T::true(in_array('https://shop.ae/contact/#yuzu-store-facts', $urls, true), 'set by the filter');
    T::false(in_array('https://shop.ae/terms/#yuzu-store-facts', $urls, true) || in_array('javascript:alert(1)#yuzu-store-facts', $urls, true), 'only http(s) addresses');
    T::same([], $links('what is your return and refund policy') === [] ? [] : array_filter($links('what is your return and refund policy'), static fn ($l) => str_contains($l['url'], 'refund_returns')), 'the old page document is gone');
});

T::test('wp store facts: COD and Tabby flags', function () {
    WpState::reset();
    $lines = Yuzu_AI_Store_Facts::payments();
    T::same('Payment methods at checkout: Cash on delivery, Credit or debit card, Pay in 4 with Tabby.', $lines[0]);
    T::true(in_array('Cash on delivery is available (only with: Standard delivery, Local pickup).', $lines, true), json_encode($lines));
    T::true(in_array('Tabby pay-later is offered at checkout.', $lines, true));
    T::false(in_array('Tamara pay-later is offered at checkout.', $lines, true), 'Tamara is disabled');
    T::notContains('Direct bank transfer', implode("\n", $lines), 'disabled gateway left out');
    T::notContains('sk_live', implode("\n", $lines), 'no gateway credentials');

    WpState::$gateways[1] = new WC_Gateway_Stub('cod', 'Pay cash on delivery', 'yes');
    WpState::$gateways[4] = new WC_Gateway_Stub('tamara-gateway', 'Tamara', 'yes');
    $lines = Yuzu_AI_Store_Facts::payments();
    T::true(in_array('Cash on delivery is available.', $lines, true), 'unrestricted COD');
    T::true(in_array('Tamara pay-later is offered at checkout.', $lines, true));

    WpState::$gateways = [];
    T::same([], Yuzu_AI_Store_Facts::payments(), 'no enabled gateway, no section');
});

T::test('wp store facts: no order or customer data read', function () {
    WpState::reset();
    WpState::$yuzu = make_yuzu();
    // wc_get_orders, wc_get_order, WC_Order, WC_Customer and $wpdb throw when touched; a gateway
    // throws when any setting other than enable_for_methods is read. rebuild() logs what it catches.
    T::true(Yuzu_AI_Store_Facts::rebuild());
    T::same([], WpState::$log);
    foreach (WpState::$queries as $q) {
        T::same('page', $q['post_type']);
    }
    $src = (string) file_get_contents(dirname(__DIR__, 3) . '/wordpress/includes/class-yuzu-ai-store-facts.php');
    foreach (['wc_get_order', 'WC_Order', 'WC_Customer', 'shop_order', '$wpdb', 'get_users', 'billing_', 'get_customer', 'customer_id'] as $needle) {
        T::notContains($needle, $src, 'source mentions ' . $needle);
    }
});

T::test('wp store facts: filter empties facts', function () {
    WpState::reset();
    WpState::$yuzu = make_yuzu();
    T::true(Yuzu_AI_Store_Facts::rebuild());
    T::true(facts_doc() !== null);

    add_filter('yuzu_ai_store_facts', static function (array $s) {
        $s['Opening hours'] = ['Sat-Thu 10:00-22:00', '', ['not a line']];
        unset($s['Terms and conditions']);
        return $s;
    });
    T::true(Yuzu_AI_Store_Facts::rebuild());
    T::contains('Sat-Thu 10:00-22:00', facts_doc()['text'], 'section added');
    T::notContains('Terms and conditions', facts_doc()['text'], 'section removed');

    WpState::$filters['yuzu_ai_store_facts'] = [static fn () => []];
    T::false(Yuzu_AI_Store_Facts::rebuild());
    T::same(null, facts_doc(), 'document removed');

    // WooCommerce off: removed as well
    WpState::$filters = [];
    T::true(Yuzu_AI_Store_Facts::rebuild());
    WpState::$options = []; // empty settings: still facts from zones and gateways
    T::true(Yuzu_AI_Store_Facts::rebuild());
});

T::test('wp store facts: rebuild debounced', function () {
    WpState::reset();
    Yuzu_AI_Store_Facts::boot();
    foreach (['update_option_woocommerce_store_city', 'woocommerce_shipping_zone_method_added', 'woocommerce_shipping_zone_method_deleted', 'woocommerce_shipping_zone_method_status_toggled', 'woocommerce_update_options_payment_gateways', 'woocommerce_update_options_shipping'] as $hook) {
        T::true(isset(WpState::$actions[$hook]), $hook . ' hooked');
        do_action($hook);
    }
    do_action('updated_option', 'woocommerce_cod_settings');
    T::same(1, count(WpState::$events), 'one rebuild per request');
    T::same(Yuzu_AI_Store_Facts::HOOK, WpState::$events[0]['hook']);
    T::true(abs(WpState::$events[0]['time'] - (time() + 60)) <= 2, 'a minute later');

    // Next request, while the event is still pending: no second event
    Yuzu_AI_Store_Facts::reset();
    Yuzu_AI_Store_Facts::queue();
    T::same(1, count(WpState::$events));

    // Unrelated options don't queue anything
    WpState::$events = [];
    Yuzu_AI_Store_Facts::reset();
    do_action('updated_option', 'blogname');
    do_action('updated_option', '_transient_woocommerce_x');
    T::same(0, count(WpState::$events));
    do_action('updated_option', 'woocommerce_flat_rate_3_settings');
    T::same(1, count(WpState::$events), 'shipping method instance settings');

    Yuzu_AI_Store_Facts::unschedule();
    T::same(0, count(WpState::$events));
});

T::test('wp http: filter sets request country', function () {
    WpState::reset();
    $_SERVER = ['REQUEST_METHOD' => 'POST', 'REMOTE_ADDR' => '203.0.113.5', 'HTTP_CF_IPCOUNTRY' => 'ae', 'HTTP_ORIGIN' => 'https://shop.ae'];
    $seen = null;
    add_filter('yuzu_ai_visitor_country', static function ($country, array $server) use (&$seen) {
        $seen = $country;
        return $server['HTTP_CF_IPCOUNTRY'] ?? null;
    });
    T::same('AE', Yuzu_AI_Http::country(wp_unslash($_SERVER)));
    T::same(null, $seen, 'the filter starts from null');
    foreach ([[' de ', 'DE'], ['XX', 'XX'], ['T1', null], ['', null], ['GBR', null], [42, null], [null, null]] as [$in, $out]) {
        T::same($out, Yuzu_AI_Http::normalise_country($in), var_export($in, true));
    }
    $r = Yuzu_AI_Http::request('/chat');
    T::same('/chat', $r->path);
    if (Yuzu_AI_Http::takes_country()) {
        T::same('AE', $r->country, 'Request::$country from the filter');
        WpState::$filters = [];
        T::same(null, Yuzu_AI_Http::request('/chat')->country, 'no filter: unknown');
    } else {
        echo "\n  SKIP wp http: Request::\$country needs P1 (core Request without a country argument)\n";
    }
});

T::test('wp http: a hooked country filter is the host source (geo.source host)', function () {
    WpState::reset();
    $_SERVER = ['REQUEST_METHOD' => 'POST', 'REMOTE_ADDR' => '203.0.113.5', 'HTTP_CF_IPCOUNTRY' => 'ae'];
    $config = ['config' => ['site' => ['name' => 'Test Site', 'url' => 'https://example.ae'], 'geo' => ['trust_cloudflare' => true]]];

    // No callback: no option, so the core reports and uses Cloudflare (trusted) as before
    T::same(null, Yuzu_AI_Http::country_option());
    $yuzu = make_yuzu($config);
    T::same('cloudflare', $yuzu->geoSource());
    T::same(['country' => 'AE', 'source' => 'cloudflare'], $yuzu->country(Yuzu_AI_Http::request('/chat')));

    // A callback: the option is passed and the panel sees "host"
    $answer = 'qa';
    add_filter('yuzu_ai_visitor_country', static function ($country, array $server) use (&$answer) {
        return $answer;
    }, 10, 2);
    $option = Yuzu_AI_Http::country_option();
    T::true($option instanceof Closure);
    $yuzu = make_yuzu($config + ['country' => $option]);
    T::same('host', $yuzu->geoSource());
    T::same(['country' => 'QA', 'source' => 'host'], $yuzu->country(Yuzu_AI_Http::request('/chat')));
    // The filter's null means unknown: Cloudflare is not read even when trusted
    $answer = null;
    T::same(['country' => null, 'source' => 'host'], $yuzu->country(Yuzu_AI_Http::request('/chat')));
    T::same(['country' => null, 'source' => 'host'], $yuzu->country(new \Yuzu\Http\Request('POST', '/chat', ['cf-ipcountry' => 'AE'], '', '203.0.113.5', [], true)));
});

T::test('wp http: the JSON body and $_SERVER are sanitized before the core sees them', function () {
    $body = Yuzu_AI_Http::sanitize_json_body((string) json_encode([
        'message' => "Hi <b>there</b><script>x()</script>\nline two\x07",
        'page' => '/%D8%A7%D9%84',
        'n' => 3, 'f' => 1.5, 'ok' => true, 'none' => null,
        'list' => ['<i>a</i>', ['deep' => '<p>b</p>']],
    ]));
    T::same([
        'message' => "Hi there\nline two",
        'page' => '/%D8%A7%D9%84',
        'n' => 3, 'f' => 1.5, 'ok' => true, 'none' => null,
        'list' => ['a', ['deep' => 'b']],
    ], json_decode($body, true));
    // A "<" that is only text is kept; markup goes, also when nested to rebuild a tag
    foreach ([
        'under <50 AED' => 'under <50 AED',
        'I <3 it' => 'I <3 it',
        'price < 50 AED > 20' => 'price < 50 AED > 20',
        'Sara <sara@x.ae>' => 'Sara <sara@x.ae>',
        '1<2 and 3>2' => '1<2 and 3>2',
        'x <b y' => 'x <b y',
        'Fish & chips' => 'Fish & chips',
        "Family \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}" => "Family \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}",
        "می\u{200C}خواهم \u{200F}ok" => "می\u{200C}خواهم \u{200F}ok",
        "a\x07b\u{E000}c" => 'abc',
        '<img src=x onerror=alert(1)>pic' => 'pic',
        '<!-- c -->ok' => 'ok',
    ] as $in => $out) {
        T::same($out, Yuzu_AI_Http::sanitize_string($in), $in);
    }
    foreach (['<<b>script>alert(1)<</b>/script>', '<<<<b>b>b>b>b>x', '<<i>img src=x onerror=alert(1)>'] as $in) {
        T::false(str_contains(Yuzu_AI_Http::sanitize_string($in), '<script') || preg_match('/<[a-z]/i', Yuzu_AI_Http::sanitize_string($in)) === 1, "no markup left: $in");
    }
    T::same('', Yuzu_AI_Http::sanitize_json_body('not json'));
    T::same('', Yuzu_AI_Http::sanitize_json_body('"a string"'));
    T::same('', Yuzu_AI_Http::sanitize_json_body(''));

    $_SERVER = ['REQUEST_METHOD' => 'BREW', 'REMOTE_ADDR' => 'not-an-ip', 'HTTP_X_YUZU_CSRF' => "<b>abc</b>\n", 'HTTP_ORIGIN' => 'https://shop.ae'];
    $r = Yuzu_AI_Http::request('/chat');
    T::same('GET', $r->method, 'unknown method');
    T::same('0.0.0.0', $r->ip);
    T::same('abc', $r->header('x-yuzu-csrf'));
    T::same('https://shop.ae', $r->header('origin'));
});

exit(T::report());

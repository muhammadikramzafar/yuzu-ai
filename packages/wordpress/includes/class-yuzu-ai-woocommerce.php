<?php
/**
 * WooCommerce: keeps the shop's products in Yuzu's search index (source "woocommerce"),
 * so the assistant can answer "do you have X under 200 AED?" from exact prices and stock.
 *
 * Products are read from the database rather than crawled: the crawler skips product pages.
 * A full sync runs in batches (Action Scheduler when WooCommerce provides it, else WP-Cron),
 * and single products are re-indexed when they are saved, change stock or are removed.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

use Yuzu\Store\Database;

require_once __DIR__ . '/class-yuzu-ai-store-facts.php';

/**
 * Product indexing.
 */
final class Yuzu_AI_WooCommerce {

	const SOURCE        = 'woocommerce';
	const START_HOOK    = 'yuzu_ai_wc_sync_start';
	const BATCH_HOOK    = 'yuzu_ai_wc_sync_batch';
	const REINDEX_HOOK  = 'yuzu_ai_wc_reindex';
	const STATUS_OPTION = 'yuzu_ai_wc_sync';
	const META_URL      = '_yuzu_ai_indexed_url';
	const GROUP         = 'yuzu-ai';
	const BATCH_SIZE    = 50;

	/** Characters per description passage. */
	const PASSAGE_CHARS = 1500;

	/** @var array<int, true> products changed in this request */
	private static $pending = array();

	/**
	 * Hooks (they only fire when WooCommerce is active).
	 */
	public static function boot(): void {
		add_action( self::START_HOOK, array( __CLASS__, 'start_full_sync' ) );
		add_action( self::BATCH_HOOK, array( __CLASS__, 'run_batch' ), 10, 2 );
		add_action( self::REINDEX_HOOK, array( __CLASS__, 'reindex' ), 10, 1 );

		add_action( 'woocommerce_new_product', array( __CLASS__, 'queue' ) );
		add_action( 'woocommerce_update_product', array( __CLASS__, 'queue' ) );
		add_action( 'woocommerce_new_product_variation', array( __CLASS__, 'queue_parent' ) );
		add_action( 'woocommerce_update_product_variation', array( __CLASS__, 'queue_parent' ) );
		add_action( 'woocommerce_product_set_stock_status', array( __CLASS__, 'queue' ) );
		add_action( 'woocommerce_variation_set_stock_status', array( __CLASS__, 'queue_parent' ) );
		add_action(
			'woocommerce_product_set_stock',
			static function ( $product ) {
				if ( is_object( $product ) && method_exists( $product, 'get_id' ) ) {
					self::queue( $product->get_id() );
				}
			}
		);
		add_action(
			'woocommerce_variation_set_stock',
			static function ( $product ) {
				if ( is_object( $product ) && method_exists( $product, 'get_parent_id' ) ) {
					self::queue( $product->get_parent_id() );
				}
			}
		);
		add_action( 'transition_post_status', array( __CLASS__, 'on_transition' ), 10, 3 );
		add_action( 'before_delete_post', array( __CLASS__, 'on_delete' ), 10, 1 );
		add_action( 'shutdown', array( __CLASS__, 'flush' ) );

		Yuzu_AI_Store_Facts::boot();
	}

	/** True when WooCommerce is loaded. */
	public static function active(): bool {
		return class_exists( 'WooCommerce' ) && function_exists( 'wc_get_product' );
	}

	// ------------------------------------------------------------------ change tracking

	/**
	 * Marks a product for re-indexing at the end of the request.
	 *
	 * @param int|mixed $product_id Product ID.
	 */
	public static function queue( $product_id ): void {
		$id = (int) ( is_object( $product_id ) && method_exists( $product_id, 'get_id' ) ? $product_id->get_id() : $product_id );
		if ( $id > 0 ) {
			self::$pending[ $id ] = true;
		}
	}

	/**
	 * A variation changed: re-index its parent.
	 *
	 * @param int $variation_id Variation ID.
	 */
	public static function queue_parent( $variation_id ): void {
		$parent = (int) wp_get_post_parent_id( (int) $variation_id );
		if ( $parent > 0 ) {
			self::$pending[ $parent ] = true;
		}
	}

	/**
	 * Publish, unpublish, trash, make private.
	 *
	 * @param string  $new_status New status.
	 * @param string  $old_status Old status.
	 * @param WP_Post $post       Post.
	 */
	public static function on_transition( $new_status, $old_status, $post ): void {
		if ( $post instanceof WP_Post && 'product' === $post->post_type && $new_status !== $old_status ) {
			self::$pending[ (int) $post->ID ] = true;
		}
	}

	/**
	 * A product is deleted for good: remove it now (it can't be loaded later).
	 *
	 * @param int $post_id Post ID.
	 */
	public static function on_delete( $post_id ): void {
		if ( 'product' !== get_post_type( (int) $post_id ) ) {
			return;
		}
		$url = (string) get_post_meta( (int) $post_id, self::META_URL, true );
		unset( self::$pending[ (int) $post_id ] );
		if ( '' === $url ) {
			return;
		}
		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		if ( null !== $yuzu ) {
			try {
				$yuzu->index()->remove( $url );
			} catch ( \Throwable $e ) {
				Yuzu_AI_Plugin::log( $e );
			}
		}
	}

	/**
	 * End of request: re-index what changed. In wp-admin, cron and WP-CLI right away; during a
	 * shop visitor's request (e.g. stock going down at checkout) a moment later in the background.
	 */
	public static function flush(): void {
		if ( array() === self::$pending || ! self::active() ) {
			return;
		}
		$ids           = array_map( 'intval', array_keys( self::$pending ) );
		self::$pending = array();
		if ( is_admin() || wp_doing_cron() || ( defined( 'WP_CLI' ) && WP_CLI ) || ( defined( 'REST_REQUEST' ) && REST_REQUEST ) ) {
			self::reindex( $ids );
			return;
		}
		self::enqueue( self::REINDEX_HOOK, array( $ids ), 30 );
	}

	/**
	 * Re-indexes (or removes) the given products.
	 *
	 * @param array<int> $ids Product IDs.
	 */
	public static function reindex( $ids ): void {
		if ( ! self::active() || ! is_array( $ids ) ) {
			return;
		}
		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		if ( null === $yuzu ) {
			return;
		}
		foreach ( $ids as $id ) {
			try {
				self::index_product( (int) $id );
			} catch ( \Throwable $e ) {
				Yuzu_AI_Plugin::log( $e );
			}
		}
	}

	// ------------------------------------------------------------------ indexing one product

	/**
	 * Puts a product into the index, or takes it out when it shouldn't be shown.
	 *
	 * @param int $id Product ID.
	 * @return bool true when indexed, false when removed / skipped
	 */
	public static function index_product( int $id ): bool {
		$index   = Yuzu_AI_Plugin::yuzu()->index();
		$product = wc_get_product( $id );
		$old_url = (string) get_post_meta( $id, self::META_URL, true );

		if ( ! $product || ! self::eligible( $product ) ) {
			if ( '' !== $old_url ) {
				$index->remove( $old_url );
				delete_post_meta( $id, self::META_URL );
			}
			return false;
		}

		$doc = self::document( $product );
		$index->put( $doc['url'], $doc['title'], $doc['lang'], $doc['chunks'], self::SOURCE, $doc['description'] );
		if ( $old_url !== $doc['url'] ) {
			if ( '' !== $old_url ) {
				$index->remove( $old_url ); // the slug changed
			}
			update_post_meta( $id, self::META_URL, $doc['url'] );
		}
		return true;
	}

	/**
	 * Whether a product may be offered to visitors: published, not password-protected, not
	 * hidden from the catalog, and not out of stock when the shop hides out-of-stock items.
	 *
	 * @param WC_Product $product Product.
	 */
	public static function eligible( $product ): bool {
		$ok = $product instanceof WC_Product
			&& ! $product->is_type( 'variation' )
			&& 'publish' === $product->get_status()
			&& '' === (string) $product->get_post_password()
			&& 'hidden' !== $product->get_catalog_visibility()
			&& ! ( 'yes' === get_option( 'woocommerce_hide_out_of_stock_items' ) && ! $product->is_in_stock() );
		/**
		 * Whether to put this product in the assistant's search index.
		 *
		 * @param bool       $ok
		 * @param WC_Product $product
		 */
		return (bool) apply_filters( 'yuzu_ai_index_product', $ok, $product );
	}

	/**
	 * The index document for a product: one passage with the key facts (name, price with
	 * currency, sale, stock, SKU, categories, tags, attributes) and the short description,
	 * then the long description in passages that repeat the name and price.
	 *
	 * @param WC_Product $product Product.
	 * @return array{url: string, title: string, lang: ?string, description: ?string, chunks: list<array{heading: string, text: string}>}
	 */
	public static function document( $product ): array {
		$id    = $product->get_id();
		$name  = self::clean( $product->get_name() );
		$price = self::price_text( $product );

		$lines   = array();
		$lines[] = 'Product: ' . $name;
		$lines[] = $price;
		$stock   = $product->get_stock_status();
		$lines[] = 'Availability: ' . ( 'instock' === $stock ? 'In stock' : ( 'onbackorder' === $stock ? 'Available on backorder' : 'Out of stock' ) );
		if ( '' !== (string) $product->get_sku() ) {
			$lines[] = 'SKU: ' . self::clean( (string) $product->get_sku() );
		}
		$cats = self::term_names( $id, 'product_cat' );
		if ( array() !== $cats ) {
			$lines[] = 'Category: ' . implode( ', ', $cats );
		}
		$tags = self::term_names( $id, 'product_tag' );
		if ( array() !== $tags ) {
			$lines[] = 'Tags: ' . implode( ', ', $tags );
		}
		foreach ( self::attributes( $product ) as $label => $values ) {
			$lines[] = $label . ': ' . $values;
		}
		if ( $product->has_weight() ) {
			$lines[] = 'Weight: ' . $product->get_weight() . ' ' . get_option( 'woocommerce_weight_unit' );
		}
		if ( $product->has_dimensions() ) {
			$lines[] = 'Dimensions: ' . self::clean( wc_format_dimensions( $product->get_dimensions( false ) ) );
		}
		if ( $product->get_review_count() > 0 ) {
			$lines[] = sprintf( 'Rating: %s out of 5 from %d reviews', $product->get_average_rating(), $product->get_review_count() );
		}
		if ( $product->is_type( 'external' ) && method_exists( $product, 'get_product_url' ) && '' !== (string) $product->get_product_url() ) {
			$lines[] = 'Sold on a partner site: ' . esc_url_raw( (string) $product->get_product_url() );
		}

		$short = self::clean( (string) $product->get_short_description(), true );
		$long  = self::clean( (string) $product->get_description(), true );
		$first = implode( "\n", $lines ) . ( '' !== $short ? "\n\n" . $short : '' );

		$chunks = array(
			array(
				'heading' => '',
				'text'    => $first,
			),
		);
		if ( '' !== $long && $long !== $short ) {
			$intro = $name . ' (' . lcfirst( $price ) . ")\n";
			foreach ( self::passages( $long, self::PASSAGE_CHARS ) as $part ) {
				$chunks[] = array(
					'heading' => 'Description',
					'text'    => $intro . $part,
				);
			}
		}

		$locale = strtolower( substr( (string) get_locale(), 0, 2 ) );
		/**
		 * The index document for a product (add facts, change passages).
		 *
		 * @param array      $doc
		 * @param WC_Product $product
		 */
		return (array) apply_filters(
			'yuzu_ai_product_document',
			array(
				'url'         => (string) get_permalink( $id ),
				'title'       => $name,
				'lang'        => preg_match( '/^[a-z]{2}$/', $locale ) ? $locale : null,
				'description' => '' !== $short ? Yuzu_AI_Plugin::clip( $short, 500 ) : null,
				'chunks'      => $chunks,
			),
			$product
		);
	}

	/**
	 * "Price: 120 AED (on sale, regular price 150 AED)" in the shop's currency, as the shop
	 * displays it (with or without tax).
	 *
	 * @param WC_Product $product Product.
	 */
	public static function price_text( $product ): string {
		$cur = get_woocommerce_currency();
		$fmt = static function ( $v ) use ( $cur ): string {
			$d = (int) wc_get_price_decimals();
			$s = number_format( (float) $v, $d, '.', '' );
			if ( $d > 0 ) {
				$s = rtrim( rtrim( $s, '0' ), '.' );
			}
			return $s . ' ' . $cur;
		};

		if ( $product->is_type( 'variable' ) && method_exists( $product, 'get_variation_price' ) ) {
			$min = $product->get_variation_price( 'min', true );
			$max = $product->get_variation_price( 'max', true );
			if ( '' === (string) $min ) {
				return 'Price: not listed, ask us';
			}
			$text = (float) $min === (float) $max ? 'Price: ' . $fmt( $min ) : 'Price: from ' . $fmt( $min ) . ' to ' . $fmt( $max );
			if ( $product->is_on_sale() ) {
				$reg_min = $product->get_variation_regular_price( 'min', true );
				$text   .= ' (on sale, regular price from ' . $fmt( $reg_min ) . ')';
			}
			return $text;
		}

		$current = $product->get_price();
		if ( '' === (string) $current ) {
			return 'Price: not listed, ask us';
		}
		$text = 'Price: ' . $fmt( wc_get_price_to_display( $product ) );
		if ( $product->is_on_sale() && '' !== (string) $product->get_regular_price() ) {
			$regular = wc_get_price_to_display( $product, array( 'price' => $product->get_regular_price() ) );
			$text   .= ' (on sale, regular price ' . $fmt( $regular ) . ')';
			$until   = $product->get_date_on_sale_to();
			if ( $until ) {
				$text .= ', sale ends ' . $until->date_i18n( 'Y-m-d' );
			}
		}
		return $text;
	}

	/**
	 * Visible attributes and those used for variations: label => "value, value".
	 *
	 * @param WC_Product $product Product.
	 * @return array<string, string>
	 */
	private static function attributes( $product ): array {
		$out = array();
		foreach ( $product->get_attributes() as $key => $attr ) {
			if ( ! $attr instanceof WC_Product_Attribute ) {
				// Variations store plain strings; products always have objects.
				continue;
			}
			if ( ! $attr->get_visible() && ! $attr->get_variation() ) {
				continue;
			}
			$values = $attr->is_taxonomy()
				? wc_get_product_terms( $product->get_id(), $attr->get_name(), array( 'fields' => 'names' ) )
				: $attr->get_options();
			$values = array_filter( array_map( array( __CLASS__, 'clean' ), array_map( 'strval', (array) $values ) ) );
			if ( array() !== $values ) {
				$out[ self::clean( wc_attribute_label( $attr->get_name(), $product ) ) ] = implode( ', ', $values );
			}
		}
		return $out;
	}

	/**
	 * Term names of a product.
	 *
	 * @param int    $id       Product ID.
	 * @param string $taxonomy Taxonomy.
	 * @return list<string>
	 */
	private static function term_names( int $id, string $taxonomy ): array {
		$terms = get_the_terms( $id, $taxonomy );
		if ( ! is_array( $terms ) ) {
			return array();
		}
		$names = array();
		foreach ( $terms as $t ) {
			if ( 'uncategorized' !== $t->slug ) {
				$names[] = self::clean( $t->name );
			}
		}
		return $names;
	}

	/**
	 * Plain text from HTML: no shortcodes, tags or entities; paragraphs kept when $multiline.
	 *
	 * @param string $html      HTML.
	 * @param bool   $multiline Keep paragraph breaks.
	 */
	public static function clean( string $html, bool $multiline = false ): string {
		$text = strip_shortcodes( $html );
		$text = (string) preg_replace( '~<(?:br|/p|/div|/li|/h[1-6]|/tr)\b[^>]*>~i', "\n", $text );
		$text = wp_strip_all_tags( $text );
		$text = html_entity_decode( $text, ENT_QUOTES | ENT_HTML5, 'UTF-8' );
		if ( ! $multiline ) {
			return trim( (string) preg_replace( '/\s+/u', ' ', $text ) );
		}
		$text = (string) preg_replace( '/[ \t\x{00A0}]+/u', ' ', $text );
		$text = (string) preg_replace( '/ *\n */', "\n", $text );
		return trim( (string) preg_replace( '/\n{3,}/', "\n\n", $text ) );
	}

	/**
	 * Splits text at paragraph or sentence ends into pieces of at most $max characters.
	 *
	 * @param string $text Text.
	 * @param int    $max  Characters.
	 * @return list<string>
	 */
	private static function passages( string $text, int $max ): array {
		$out = array();
		$buf = '';
		foreach ( preg_split( '/\n+|(?<=[.!?؟])\s+/u', $text ) as $piece ) {
			$piece = trim( (string) $piece );
			if ( '' === $piece ) {
				continue;
			}
			while ( mb_strlen( $piece ) > $max ) {
				if ( '' !== $buf ) {
					$out[] = $buf;
					$buf   = '';
				}
				$out[] = mb_substr( $piece, 0, $max );
				$piece = mb_substr( $piece, $max );
			}
			if ( '' !== $buf && mb_strlen( $buf ) + 1 + mb_strlen( $piece ) > $max ) {
				$out[] = $buf;
				$buf   = '';
			}
			$buf = '' === $buf ? $piece : $buf . "\n" . $piece;
		}
		if ( '' !== $buf ) {
			$out[] = $buf;
		}
		return array_slice( $out, 0, 20 );
	}

	// ------------------------------------------------------------------ full sync in batches

	/**
	 * Starts (or restarts) a full sync of all products.
	 */
	public static function start_full_sync(): void {
		if ( ! self::active() ) {
			return;
		}
		self::unschedule_all();
		$run = wp_generate_password( 12, false );
		update_option(
			self::STATUS_OPTION,
			array(
				'state'    => 'running',
				'run'      => $run,
				'started'  => time(),
				'since'    => Database::now(),
				'indexed'  => 0,
				'finished' => (int) ( self::status()['finished'] ?? 0 ),
			),
			false
		);
		self::enqueue( self::BATCH_HOOK, array( 1, $run ), 0 );
	}

	/**
	 * Indexes one page of products, then queues the next page or finishes.
	 *
	 * @param int    $page Page number from 1.
	 * @param string $run  The sync this batch belongs to (older runs stop).
	 */
	public static function run_batch( $page, $run ): void {
		$status = self::status();
		if ( ! self::active() || 'running' !== $status['state'] || $status['run'] !== $run ) {
			return;
		}
		$page = max( 1, (int) $page );
		$ids  = wc_get_products(
			array(
				'status'  => 'publish',
				'limit'   => self::BATCH_SIZE,
				'page'    => $page,
				'orderby' => 'ID',
				'order'   => 'ASC',
				'return'  => 'ids',
			)
		);
		$indexed = 0;
		foreach ( (array) $ids as $id ) {
			try {
				$indexed += self::index_product( (int) $id ) ? 1 : 0;
			} catch ( \Throwable $e ) {
				Yuzu_AI_Plugin::log( $e );
			}
		}
		$status['indexed'] = (int) $status['indexed'] + $indexed;

		if ( count( (array) $ids ) >= self::BATCH_SIZE ) {
			update_option( self::STATUS_OPTION, $status, false );
			self::enqueue( self::BATCH_HOOK, array( $page + 1, $run ), 0 );
			return;
		}

		// Done: drop products that weren't seen in this run (deleted, unpublished, hidden).
		try {
			Yuzu_AI_Plugin::database()->run(
				'DELETE FROM {documents} WHERE source = ? AND (fetched_at IS NULL OR fetched_at < ?)',
				array( self::SOURCE, (string) $status['since'] )
			);
		} catch ( \Throwable $e ) {
			Yuzu_AI_Plugin::log( $e );
		}
		$status['state']    = 'done';
		$status['finished'] = time();
		update_option( self::STATUS_OPTION, $status, false );
	}

	/**
	 * Runs a whole sync now (WP-CLI).
	 *
	 * @return array{indexed: int}
	 */
	public static function sync_now(): array {
		self::start_full_sync();
		self::unschedule_all();
		$page = 1;
		do {
			$status = self::status();
			self::run_batch( $page, (string) $status['run'] );
			self::unschedule_all();
			++$page;
			$status = self::status();
		} while ( 'running' === $status['state'] );
		return array( 'indexed' => (int) $status['indexed'] );
	}

	/**
	 * Sync progress.
	 *
	 * @return array{state: string, run: string, started: int, since: string, indexed: int, finished: int}
	 */
	public static function status(): array {
		$s = get_option( self::STATUS_OPTION );
		return array_merge(
			array(
				'state'    => 'idle',
				'run'      => '',
				'started'  => 0,
				'since'    => '',
				'indexed'  => 0,
				'finished' => 0,
			),
			is_array( $s ) ? $s : array()
		);
	}

	/**
	 * Crawler exclusions for product pages (they come from the database instead).
	 *
	 * @return list<string> regular expressions
	 */
	public static function crawl_exclude(): array {
		if ( ! self::active() ) {
			return array();
		}
		$patterns  = array( '#[?&](?:product=|post_type=product)#i' );
		$structure = function_exists( 'wc_get_permalink_structure' ) ? wc_get_permalink_structure() : array();
		$base      = trim( (string) ( $structure['product_rewrite_slug'] ?? 'product' ), '/' );
		$static    = trim( (string) strtok( $base, '%' ), '/' );
		if ( '' !== $static ) {
			$patterns[] = '#/' . preg_quote( $static, '#' ) . '/[^?\#]+#i';
		}
		return $patterns;
	}

	/**
	 * Queues a background job: Action Scheduler (bundled with WooCommerce) if present, else WP-Cron.
	 *
	 * @param string $hook  Hook.
	 * @param array  $args  Arguments.
	 * @param int    $delay Seconds from now.
	 */
	private static function enqueue( string $hook, array $args, int $delay ): void {
		if ( function_exists( 'as_schedule_single_action' ) && did_action( 'action_scheduler_init' ) ) {
			as_schedule_single_action( time() + $delay, $hook, $args, self::GROUP );
			return;
		}
		wp_schedule_single_event( time() + $delay, $hook, $args );
	}

	/**
	 * Removes queued sync jobs (deactivation, restart).
	 */
	public static function unschedule_all(): void {
		if ( function_exists( 'as_unschedule_all_actions' ) && did_action( 'action_scheduler_init' ) ) {
			as_unschedule_all_actions( self::BATCH_HOOK );
			as_unschedule_all_actions( self::REINDEX_HOOK );
		}
		wp_unschedule_hook( self::BATCH_HOOK );
		wp_unschedule_hook( self::REINDEX_HOOK );
		wp_unschedule_hook( self::START_HOOK );
	}
}

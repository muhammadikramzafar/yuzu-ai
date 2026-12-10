<?php
/**
 * WooCommerce store facts: the shop's own settings (address, currency and VAT display,
 * delivery zones, payment methods, policy and account pages) as one synthetic document in
 * Yuzu's search index (source "store"), so the assistant can answer "do you deliver to
 * Sharjah?" or "can I pay cash on delivery?" from what the shop has actually set up.
 *
 * Only shop settings are read: never orders, customers or payment credentials.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

/**
 * Builds and indexes the store facts document.
 */
final class Yuzu_AI_Store_Facts {

	const SOURCE = 'store';

	/** Single event that rebuilds the document (debounced). */
	const HOOK = 'yuzu_ai_store_facts_rebuild';

	/** Seconds between a settings change and the rebuild. */
	const DELAY = 60;

	/** Transient caching the order tracking page lookup (0 = none found). */
	const TRACKING_CACHE = 'yuzu_ai_order_tracking_page';

	/** Options whose change triggers a rebuild (update_option_<name> / add_option_<name>). */
	const OPTIONS = array(
		'woocommerce_store_address',
		'woocommerce_store_address_2',
		'woocommerce_store_city',
		'woocommerce_store_postcode',
		'woocommerce_default_country',
		'woocommerce_currency',
		'woocommerce_calc_taxes',
		'woocommerce_prices_include_tax',
		'woocommerce_tax_display_shop',
		'woocommerce_refund_returns_page_id',
		'woocommerce_myaccount_page_id',
		'woocommerce_terms_page_id',
		'woocommerce_myaccount_orders_endpoint',
	);

	/** @var bool a rebuild was already queued in this request */
	private static $queued = false;

	/**
	 * Hooks.
	 */
	public static function boot(): void {
		add_action( self::HOOK, array( __CLASS__, 'rebuild' ) );
		foreach ( self::OPTIONS as $option ) {
			add_action( 'update_option_' . $option, array( __CLASS__, 'queue' ), 10, 0 );
			add_action( 'add_option_' . $option, array( __CLASS__, 'queue' ), 10, 0 );
		}
		// Gateway and shipping-method settings live in woocommerce_<id>_settings and woocommerce_<id>_<instance>_settings
		add_action( 'updated_option', array( __CLASS__, 'on_option' ), 10, 1 );
		add_action( 'added_option', array( __CLASS__, 'on_option' ), 10, 1 );
		foreach ( array(
			'woocommerce_shipping_zone_method_added',
			'woocommerce_shipping_zone_method_deleted',
			'woocommerce_shipping_zone_method_status_toggled',
			'woocommerce_after_shipping_zone_object_save',
			'woocommerce_delete_shipping_zone',
			'woocommerce_update_options_payment_gateways',
			'woocommerce_update_options_shipping',
			'woocommerce_tax_rate_added',
			'woocommerce_tax_rate_updated',
			'woocommerce_tax_rate_deleted',
		) as $hook ) {
			add_action( $hook, array( __CLASS__, 'queue' ), 10, 0 );
		}
	}

	/**
	 * Any option changed: rebuild when it is a gateway's or a shipping method's settings.
	 *
	 * @param string $option Option name.
	 */
	public static function on_option( $option ): void {
		if ( is_string( $option ) && 0 === strncmp( $option, 'woocommerce_', 12 ) && preg_match( '/^woocommerce_[a-z0-9_\-]+_settings$/', $option ) ) {
			self::queue();
		}
	}

	/**
	 * Queues one rebuild a minute from now; several changes in a request (or in that minute)
	 * give one rebuild.
	 */
	public static function queue(): void {
		if ( self::$queued ) {
			return;
		}
		self::$queued = true;
		if ( ! wp_next_scheduled( self::HOOK ) ) {
			wp_schedule_single_event( time() + self::DELAY, self::HOOK );
		}
	}

	/** Forgets that a rebuild was queued in this request (tests). */
	public static function reset(): void {
		self::$queued = false;
	}

	/**
	 * Address of a store facts document. A section with a real page gets "<page URL>#yuzu-store-facts"
	 * (a fragment the crawler never produces, so it never collides with the crawled page itself) and the
	 * chat offers that page as the link under the answer. Sections without a page share one document
	 * with an empty address: the core offers no link for it.
	 *
	 * @param string $page Permalink of the section's page, or '' when it has none.
	 */
	public static function url( string $page = '' ): string {
		if ( '' === $page ) {
			return '';
		}
		$pos = strpos( $page, '#' );
		return ( false === $pos ? $page : substr( $page, 0, $pos ) ) . '#yuzu-store-facts';
	}

	/**
	 * Builds the facts and puts them in the index, one document per page the sections link to plus one
	 * without a link for the rest; removes the documents when WooCommerce is off or the facts are empty
	 * (filter returned array()).
	 *
	 * @return bool true when the facts are in the index
	 */
	public static function rebuild(): bool {
		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		if ( null === $yuzu ) {
			return false;
		}
		try {
			$index    = $yuzu->index();
			$sections = Yuzu_AI_WooCommerce::active() ? self::sections() : array();
			$docs     = array();
			foreach ( self::documents( $sections ) as $doc ) {
				$index->put( $doc['url'], $doc['title'], $doc['lang'], $doc['chunks'], self::SOURCE, $doc['description'] );
				$docs[] = $doc['url'];
			}
			// Also drops the single "<home>/#yuzu-store-facts" document of earlier versions.
			$index->removeExcept( $docs, self::SOURCE );
			return array() !== $docs;
		} catch ( \Throwable $e ) {
			Yuzu_AI_Plugin::log( $e );
			return false;
		}
	}

	/**
	 * Cancels a queued rebuild (deactivation). The document stays until the next rebuild or
	 * uninstall, like the products.
	 */
	public static function unschedule(): void {
		wp_clear_scheduled_hook( self::HOOK );
	}

	/**
	 * The index documents for the sections: sections that share a page share a document, the sections
	 * without a page go in one document with an empty address (no link under the answer).
	 *
	 * @param array<string, list<string>> $sections heading => lines.
	 * @return list<array{url: string, title: string, lang: ?string, description: string, chunks: list<array{heading: string, text: string}>}>
	 */
	public static function documents( array $sections ): array {
		$pages  = self::pages( array_keys( $sections ) );
		$groups = array();
		foreach ( $sections as $heading => $lines ) {
			$groups[ self::url( $pages[ $heading ] ?? '' ) ][ $heading ] = $lines;
		}
		$docs = array();
		foreach ( $groups as $url => $group ) {
			$docs[] = self::document( $group, (string) $url );
		}
		return $docs;
	}

	/**
	 * One index document: one passage per section, the heading repeated as the passage heading.
	 *
	 * @param array<string, list<string>> $sections heading => lines.
	 * @param string                      $url      Address from self::url().
	 * @return array{url: string, title: string, lang: ?string, description: string, chunks: list<array{heading: string, text: string}>}
	 */
	public static function document( array $sections, string $url = '' ): array {
		$chunks = array();
		foreach ( $sections as $heading => $lines ) {
			$chunks[] = array(
				'heading' => (string) $heading,
				'text'    => implode( "\n", $lines ),
			);
		}
		$locale = strtolower( substr( (string) get_locale(), 0, 2 ) );
		return array(
			'url'         => $url,
			// A page's own document is named after its one section, so the link reads "Return and refund policy".
			'title'       => '' !== $url && 1 === count( $sections ) ? (string) array_key_first( $sections ) : 'Store facts',
			'lang'        => preg_match( '/^[a-z]{2}$/', $locale ) ? $locale : null,
			'description' => 'The shop\'s address, prices and VAT, delivery, payment methods, returns and order pages.',
			'chunks'      => $chunks,
		);
	}

	/**
	 * The page each section is about, where the shop has one (heading => permalink). A section
	 * without a page is left out and gets no link in the chat. The shop settings give the shop,
	 * checkout, returns, account and terms pages; WooCommerce has no delivery policy page, so that
	 * one is looked up by its usual address.
	 *
	 * @param list<string> $headings Section headings.
	 * @return array<string, string>
	 */
	public static function pages( array $headings ): array {
		$tracking = self::page_url( self::tracking_page_id() );
		$pages    = array(
			'Prices, currency and VAT'    => self::page_url( (int) wc_get_page_id( 'shop' ) ),
			'Delivery and shipping zones' => self::delivery_page_url(),
			'Payment methods'             => self::page_url( (int) wc_get_page_id( 'checkout' ) ),
			'Return and refund policy'    => self::page_url( (int) wc_get_page_id( 'refund_returns' ) ),
			'Order tracking and account'  => '' !== $tracking ? $tracking : self::page_url( (int) wc_get_page_id( 'myaccount' ) ),
			'Terms and conditions'        => self::page_url( (int) wc_terms_and_conditions_page_id() ),
		);
		/**
		 * The page a store facts section links to under the chat answer (heading => URL). Return ''
		 * or leave a heading out for no link. Sections you add with yuzu_ai_store_facts can get one here.
		 *
		 * @param array<string, string> $pages
		 */
		$pages = apply_filters( 'yuzu_ai_store_fact_pages', $pages );
		$out   = array();
		foreach ( is_array( $pages ) ? $pages : array() as $heading => $page ) {
			$page = is_string( $page ) ? esc_url_raw( trim( $page ) ) : '';
			if ( '' !== $page && in_array( (string) $heading, $headings, true ) && preg_match( '#^https?://#i', $page ) ) {
				$out[ (string) $heading ] = $page;
			}
		}
		return $out;
	}

	/**
	 * A published shipping or delivery policy page, found by its usual slug ('' when there is none).
	 */
	private static function delivery_page_url(): string {
		foreach ( array( 'shipping-policy', 'delivery-policy', 'shipping-and-delivery', 'delivery-and-shipping', 'shipping-delivery', 'delivery-information', 'shipping', 'delivery' ) as $slug ) {
			$page = get_page_by_path( $slug, OBJECT, 'page' );
			$url  = $page instanceof WP_Post ? self::page_url( (int) $page->ID ) : '';
			if ( '' !== $url ) {
				return $url;
			}
		}
		return '';
	}

	/**
	 * The facts, filtered and cleaned: heading => non-empty lines; sections without lines are dropped.
	 *
	 * @return array<string, list<string>>
	 */
	public static function sections(): array {
		$sections = array(
			'Store address'                => self::address(),
			'Prices, currency and VAT'     => self::currency(),
			'Delivery and shipping zones'  => self::shipping(),
			'Payment methods'              => self::payments(),
			'Return and refund policy'     => self::returns(),
			'Order tracking and account'   => self::account(),
			'Terms and conditions'         => self::terms(),
		);
		/**
		 * The store facts indexed for the assistant (heading => lines). Change, add or remove
		 * sections; return array() to remove the document.
		 *
		 * @param array<string, list<string>> $sections
		 */
		$sections = apply_filters( 'yuzu_ai_store_facts', $sections );
		$out      = array();
		foreach ( is_array( $sections ) ? $sections : array() as $heading => $lines ) {
			$heading = Yuzu_AI_WooCommerce::clean( (string) $heading );
			$clean   = array();
			foreach ( (array) $lines as $line ) {
				$line = is_scalar( $line ) ? Yuzu_AI_WooCommerce::clean( (string) $line ) : '';
				if ( '' !== $line ) {
					$clean[] = Yuzu_AI_Plugin::clip( $line, 500 );
				}
			}
			if ( '' !== $heading && array() !== $clean ) {
				$out[ Yuzu_AI_Plugin::clip( $heading, 200 ) ] = array_slice( $clean, 0, 60 );
			}
		}
		return $out;
	}

	// ------------------------------------------------------------------ sections

	/**
	 * Store address from the General settings.
	 *
	 * @return list<string>
	 */
	public static function address(): array {
		$parts = array();
		foreach ( array( 'woocommerce_store_address', 'woocommerce_store_address_2', 'woocommerce_store_city', 'woocommerce_store_postcode' ) as $option ) {
			$v = trim( (string) get_option( $option, '' ) );
			if ( '' !== $v ) {
				$parts[] = $v;
			}
		}
		$where = self::country_name( (string) get_option( 'woocommerce_default_country', '' ) );
		if ( '' !== $where ) {
			$parts[] = $where;
		}
		return array() === $parts ? array() : array( 'Store address: ' . implode( ', ', $parts ) );
	}

	/**
	 * "AE:DU" → "Dubai, United Arab Emirates" with WooCommerce's own country and state names.
	 *
	 * @param string $code Country or country:state.
	 */
	public static function country_name( string $code ): string {
		if ( '' === $code ) {
			return '';
		}
		$pieces  = explode( ':', $code, 2 );
		$country = strtoupper( $pieces[0] );
		$state   = isset( $pieces[1] ) ? strtoupper( $pieces[1] ) : '';
		$names   = array();
		$wc      = function_exists( 'WC' ) ? WC() : null;
		$list    = $wc && isset( $wc->countries ) ? $wc->countries : null;
		if ( $list ) {
			$states = '' !== $state ? (array) $list->get_states( $country ) : array();
			if ( isset( $states[ $state ] ) ) {
				$names[] = html_entity_decode( (string) $states[ $state ], ENT_QUOTES, 'UTF-8' );
			}
			$countries = (array) $list->get_countries();
			$names[]   = isset( $countries[ $country ] ) ? html_entity_decode( (string) $countries[ $country ], ENT_QUOTES, 'UTF-8' ) : $country;
		} else {
			$names[] = $country;
		}
		return implode( ', ', array_filter( $names ) );
	}

	/**
	 * Currency and how VAT shows in the shop.
	 *
	 * @return list<string>
	 */
	public static function currency(): array {
		$code   = (string) get_woocommerce_currency();
		$symbol = trim( html_entity_decode( (string) get_woocommerce_currency_symbol( $code ), ENT_QUOTES, 'UTF-8' ) );
		$lines  = array( 'Prices are in ' . $code . ( '' !== $symbol && $symbol !== $code ? ' (' . $symbol . ')' : '' ) . '.' );
		if ( ! wc_tax_enabled() ) {
			// Taxes are off in WooCommerce: nothing can be said about VAT (prices may still include it).
			return $lines;
		}
		$rate = self::standard_rate();
		$tax  = null !== $rate ? $rate['percent'] . '% ' . $rate['label'] : 'tax';
		// How the shop shows prices; unset means "as entered" (WooCommerce's own fallback)
		$display = (string) get_option( 'woocommerce_tax_display_shop', '' );
		$shown   = '' === $display ? wc_prices_include_tax() : 'incl' === $display;
		$lines   = array(
			$shown
				? 'Prices are shown in ' . $code . ' and include ' . $tax . '.'
				: 'Prices are shown in ' . $code . ' excluding ' . $tax . '; it is added at checkout.',
		);
		if ( '' !== $symbol && $symbol !== $code ) {
			$lines[] = 'Currency symbol: ' . $symbol . '.';
		}
		return $lines;
	}

	/**
	 * The standard (non-compound) rate for the store's country, e.g. 5% VAT for the UAE.
	 *
	 * @return array{percent: string, label: string}|null
	 */
	public static function standard_rate(): ?array {
		if ( ! class_exists( 'WC_Tax' ) ) {
			return null;
		}
		$country = strtoupper( (string) strtok( (string) get_option( 'woocommerce_default_country', '' ), ':' ) );
		if ( ! preg_match( '/^[A-Z]{2}$/', $country ) ) {
			$country = 'AE';
		}
		foreach ( (array) WC_Tax::find_rates( array( 'country' => $country ) ) as $rate ) {
			if ( ! is_array( $rate ) || ! isset( $rate['rate'] ) || ( isset( $rate['compound'] ) && 'yes' === $rate['compound'] ) ) {
				continue;
			}
			$percent = rtrim( rtrim( number_format( (float) $rate['rate'], 4, '.', '' ), '0' ), '.' );
			$label   = trim( (string) ( $rate['label'] ?? '' ) );
			return array(
				'percent' => $percent,
				'label'   => '' !== $label ? Yuzu_AI_WooCommerce::clean( $label ) : 'tax',
			);
		}
		return null;
	}

	/**
	 * Shipping zones and their enabled methods, then the "rest of the world" zone.
	 *
	 * @return list<string>
	 */
	public static function shipping(): array {
		if ( ! class_exists( 'WC_Shipping_Zones' ) || ! class_exists( 'WC_Shipping_Zone' ) ) {
			return array();
		}
		$zones = array();
		foreach ( (array) WC_Shipping_Zones::get_zones() as $z ) {
			$id = is_array( $z ) ? (int) ( $z['zone_id'] ?? ( $z['id'] ?? 0 ) ) : 0;
			if ( $id > 0 ) {
				$zones[] = new WC_Shipping_Zone( $id );
			}
		}
		$zones[] = new WC_Shipping_Zone( 0 );

		$lines = array();
		foreach ( $zones as $zone ) {
			$methods = array();
			foreach ( (array) $zone->get_shipping_methods( true ) as $method ) {
				$text = self::method_text( $method );
				if ( '' !== $text ) {
					$methods[] = $text;
				}
			}
			if ( array() === $methods ) {
				continue; // a zone without enabled methods says nothing about delivery
			}
			$name  = Yuzu_AI_WooCommerce::clean( (string) $zone->get_zone_name() );
			$where = 0 === (int) $zone->get_id()
				? 'Locations not covered by the other zones'
				: Yuzu_AI_WooCommerce::clean( (string) $zone->get_formatted_location( 50 ) );
			$label = 0 === (int) $zone->get_id() ? 'Rest of the world' : $name;
			$lines[] = 'Zone "' . $label . '"' . ( '' !== $where && $where !== $label ? ' (' . $where . ')' : '' ) . ': ' . implode( '; ', $methods ) . '.';
		}
		return $lines;
	}

	/**
	 * One enabled shipping method as text: title plus cost, free-shipping rule or pickup.
	 *
	 * @param WC_Shipping_Method $method Method instance.
	 */
	public static function method_text( $method ): string {
		if ( ! is_object( $method ) ) {
			return '';
		}
		$id    = (string) ( $method->id ?? '' );
		$title = Yuzu_AI_WooCommerce::clean( (string) $method->get_title() );
		if ( '' === $title ) {
			$title = $id;
		}
		if ( 'flat_rate' === $id ) {
			$cost = trim( (string) $method->get_option( 'cost', '' ) );
			if ( is_numeric( $cost ) ) {
				return $title . ': ' . ( (float) $cost > 0 ? self::money( $cost ) : 'free' );
			}
			return $title . ': cost shown at checkout';
		}
		if ( 'free_shipping' === $id ) {
			$requires = (string) $method->get_option( 'requires', '' );
			$min      = trim( (string) $method->get_option( 'min_amount', '' ) );
			$min_text = is_numeric( $min ) && (float) $min > 0 ? 'on orders of ' . self::money( $min ) . ' or more' : '';
			switch ( $requires ) {
				case 'min_amount':
					return $title . ': free' . ( '' !== $min_text ? ' ' . $min_text : '' );
				case 'coupon':
					return $title . ': free with a valid free-shipping coupon';
				case 'either':
					return $title . ': free' . ( '' !== $min_text ? ' ' . $min_text . ', or' : '' ) . ' with a valid free-shipping coupon';
				case 'both':
					return $title . ': free' . ( '' !== $min_text ? ' ' . $min_text : '' ) . ' with a valid free-shipping coupon';
				default:
					return $title . ': free';
			}
		}
		if ( 'local_pickup' === $id || 'pickup_location' === $id ) {
			return $title . ': pickup';
		}
		return $title;
	}

	/**
	 * Enabled payment gateways (titles only) and the COD / pay-later flags.
	 *
	 * @return list<string>
	 */
	public static function payments(): array {
		$wc = function_exists( 'WC' ) ? WC() : null;
		if ( ! $wc || ! method_exists( $wc, 'payment_gateways' ) ) {
			return array();
		}
		$titles = array();
		$flags  = array();
		foreach ( (array) $wc->payment_gateways()->payment_gateways() as $gateway ) {
			if ( ! is_object( $gateway ) || 'yes' !== ( $gateway->enabled ?? 'no' ) ) {
				continue;
			}
			$id    = strtolower( (string) ( $gateway->id ?? '' ) );
			$title = Yuzu_AI_WooCommerce::clean( (string) $gateway->get_title() );
			if ( '' !== $title ) {
				$titles[] = $title;
			}
			if ( 'cod' === $id ) {
				$only    = self::cod_methods( $gateway );
				$flags[] = 'Cash on delivery is available' . ( array() !== $only ? ' (only with: ' . implode( ', ', $only ) . ')' : '' ) . '.';
			} elseif ( 0 === strncmp( $id, 'tabby', 5 ) ) {
				$flags['tabby'] = 'Tabby pay-later is offered at checkout.';
			} elseif ( 0 === strncmp( $id, 'tamara', 6 ) ) {
				$flags['tamara'] = 'Tamara pay-later is offered at checkout.';
			}
		}
		if ( array() === $titles ) {
			return array();
		}
		return array_merge( array( 'Payment methods at checkout: ' . implode( ', ', array_unique( $titles ) ) . '.' ), array_values( $flags ) );
	}

	/**
	 * Titles of the shipping methods cash on delivery is limited to (empty: any method).
	 *
	 * @param WC_Payment_Gateway $gateway The COD gateway.
	 * @return list<string>
	 */
	private static function cod_methods( $gateway ): array {
		$ids = method_exists( $gateway, 'get_option' ) ? $gateway->get_option( 'enable_for_methods', array() ) : array();
		if ( ! is_array( $ids ) || array() === $ids ) {
			return array();
		}
		$wc      = WC();
		$types   = $wc && method_exists( $wc, 'shipping' ) ? (array) $wc->shipping()->get_shipping_methods() : array();
		$titles  = array();
		foreach ( $ids as $ref ) {
			$ref   = (string) $ref;
			$title = '';
			if ( preg_match( '/^[a-z0-9_\-]+:(\d+)$/i', $ref, $m ) && class_exists( 'WC_Shipping_Zones' ) ) {
				$instance = WC_Shipping_Zones::get_shipping_method( (int) $m[1] );
				$title    = $instance ? (string) $instance->get_title() : '';
			} elseif ( isset( $types[ $ref ] ) && is_object( $types[ $ref ] ) ) {
				$title = (string) $types[ $ref ]->get_method_title();
			}
			$title = Yuzu_AI_WooCommerce::clean( $title );
			if ( '' !== $title ) {
				$titles[] = $title;
			}
		}
		return array_values( array_unique( $titles ) );
	}

	/**
	 * The returns page (WooCommerce 5.6+ creates one).
	 *
	 * @return list<string>
	 */
	public static function returns(): array {
		$url = self::page_url( (int) wc_get_page_id( 'refund_returns' ) );
		return '' !== $url ? array( 'Return and refund policy: ' . $url ) : array();
	}

	/**
	 * My account, its orders list and the order tracking page.
	 *
	 * @return list<string>
	 */
	public static function account(): array {
		$lines   = array();
		$account = self::page_url( (int) wc_get_page_id( 'myaccount' ) );
		if ( '' !== $account ) {
			$lines[] = 'My account (sign in): ' . $account;
			$orders  = (string) wc_get_endpoint_url( 'orders', '', $account );
			if ( '' !== $orders ) {
				$lines[] = 'My account > Orders (order history and status after signing in): ' . esc_url_raw( $orders );
			}
		}
		$tracking = self::page_url( self::tracking_page_id() );
		if ( '' !== $tracking ) {
			$lines[] = 'Order tracking page: ' . $tracking;
		}
		return $lines;
	}

	/**
	 * Terms and conditions page.
	 *
	 * @return list<string>
	 */
	public static function terms(): array {
		$url = self::page_url( (int) wc_terms_and_conditions_page_id() );
		return '' !== $url ? array( 'Terms and conditions: ' . $url ) : array();
	}

	/**
	 * Published, public pages the crawler should visit even when the sitemap misses them.
	 *
	 * @return list<string>
	 */
	public static function crawl_seeds(): array {
		if ( ! Yuzu_AI_WooCommerce::active() ) {
			return array();
		}
		$urls = array(
			self::page_url( (int) wc_get_page_id( 'refund_returns' ) ),
			self::page_url( (int) wc_terms_and_conditions_page_id() ),
		);
		return array_values( array_filter( $urls ) );
	}

	/**
	 * The first published page with the [woocommerce_order_tracking] shortcode (one query,
	 * cached for six hours; 0 = none).
	 */
	public static function tracking_page_id(): int {
		$cached = get_transient( self::TRACKING_CACHE );
		if ( false !== $cached ) {
			return (int) $cached;
		}
		$query = new WP_Query(
			array(
				's'                      => '[woocommerce_order_tracking',
				'sentence'               => true,
				'post_type'              => 'page',
				'post_status'            => 'publish',
				'has_password'           => false,
				'posts_per_page'         => 1,
				'orderby'                => 'ID',
				'order'                  => 'ASC',
				'fields'                 => 'ids',
				'no_found_rows'          => true,
				'ignore_sticky_posts'    => true,
				'update_post_meta_cache' => false,
				'update_post_term_cache' => false,
			)
		);
		$id = isset( $query->posts[0] ) ? (int) $query->posts[0] : 0;
		set_transient( self::TRACKING_CACHE, $id, 6 * HOUR_IN_SECONDS );
		return $id;
	}

	// ------------------------------------------------------------------ helpers

	/**
	 * Permalink of a published page without a password, else ''.
	 *
	 * @param int $id Page ID.
	 */
	private static function page_url( int $id ): string {
		$post = $id > 0 ? get_post( $id ) : null;
		if ( ! $post instanceof WP_Post || 'publish' !== $post->post_status || '' !== (string) $post->post_password ) {
			return '';
		}
		$url = (string) get_permalink( $id );
		return '' !== $url ? esc_url_raw( $url ) : '';
	}

	/**
	 * "25 AED" in the shop's currency, as the product facts write prices.
	 *
	 * @param string $amount Number.
	 */
	private static function money( string $amount ): string {
		$d = (int) wc_get_price_decimals();
		$s = number_format( (float) $amount, $d, '.', '' );
		if ( $d > 0 ) {
			$s = rtrim( rtrim( $s, '0' ), '.' );
		}
		return $s . ' ' . get_woocommerce_currency();
	}
}

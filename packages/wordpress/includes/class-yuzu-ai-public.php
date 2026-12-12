<?php
/**
 * The public chat API (spec/api.md) and the widget on the front end.
 *
 * The API lives under the REST namespace yuzu/v1, so it has the same address on every host
 * and permalink setting (/wp-json/yuzu/v1/… or /?rest_route=/yuzu/v1/…) and needs no rewrite
 * rules. It is answered directly on parse_request, before the REST server runs: the Yuzu core
 * sends its own CORS, Origin checks, ETag / 304 and Content-Type (widget.js is JavaScript, not
 * JSON), and the REST server's cookie / CORS handling would only get in the way.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

/**
 * Public API and widget.
 */
final class Yuzu_AI_Public {

	const NAMESPACE_PATH = 'yuzu/v1';
	const HANDLE         = 'yuzu-ai-widget';

	/**
	 * Hooks.
	 */
	public static function boot(): void {
		// Before rest_api_loaded (priority 10), so the REST server never sees these requests.
		add_action( 'parse_request', array( __CLASS__, 'maybe_serve' ), 0 );
		add_action( 'wp_enqueue_scripts', array( __CLASS__, 'enqueue' ) );
		add_filter( 'script_loader_tag', array( __CLASS__, 'script_tag' ), 10, 2 );

		// Keep page optimisers from combining or delaying the widget (it reads its own <script> tag).
		$exclude = static function ( $list ) {
			$list   = is_array( $list ) ? $list : array_filter( array_map( 'trim', explode( ',', (string) $list ) ) );
			$list[] = 'yuzu.js';
			$list[] = 'yuzu/v1/widget.js';
			return $list;
		};
		add_filter( 'rocket_exclude_js', $exclude );
		add_filter( 'rocket_delay_js_exclusions', $exclude );
		add_filter( 'rocket_exclude_defer_js', $exclude );
		add_filter( 'litespeed_optimize_js_excludes', $exclude );
		add_filter( 'litespeed_optm_js_defer_exc', $exclude );
		add_filter(
			'autoptimize_filter_js_exclude',
			static function ( $list ) {
				return trim( (string) $list . ', yuzu.js', ', ' );
			}
		);
	}

	/** The public API base URL, e.g. https://example.ae/wp-json/yuzu/v1/ */
	public static function api_base(): string {
		return trailingslashit( rest_url( self::NAMESPACE_PATH ) );
	}

	/**
	 * Answers /yuzu/v1/* requests.
	 *
	 * @param WP $wp The request.
	 */
	public static function maybe_serve( $wp ): void {
		$route = isset( $wp->query_vars['rest_route'] ) && is_string( $wp->query_vars['rest_route'] ) ? $wp->query_vars['rest_route'] : '';
		if ( ! preg_match( '#^/' . preg_quote( self::NAMESPACE_PATH, '#' ) . '(/.*)?$#', $route, $m ) ) {
			return;
		}
		$path = isset( $m[1] ) && '' !== $m[1] ? $m[1] : '/';
		// With ?rest_route= a client may append its own "?x=y" to the route (the panel's preview does).
		$pos = strpos( $path, '?' );
		if ( false !== $pos ) {
			$path = substr( $path, 0, $pos );
		}

		$is_widget = '/widget.js' === '/' . trim( $path, '/' );
		if ( ! $is_widget ) {
			Yuzu_AI_Http::no_page_cache();
		}

		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		if ( null === $yuzu ) {
			$body = array(
				'ok'      => false,
				'error'   => 'server_error',
				'message' => __( 'Something went wrong. Please try again later.', 'yuzu-ai' ),
				'links'   => array(),
			);
			Yuzu_AI_Http::send( \Yuzu\Http\Response::json( 500, $body )->withHeader( 'Cache-Control', 'no-store' ) );
		}
		Yuzu_AI_Http::send( $yuzu->api()->handle( Yuzu_AI_Http::request( $path, array() ) ) );
	}

	/**
	 * The widget is loaded on every front-end page while the assistant is switched on.
	 * When no AI key is set yet, the widget asks /config and stays hidden by itself.
	 */
	public static function enqueue(): void {
		if ( ! self::assistant_enabled() ) {
			return;
		}
		/**
		 * Whether to load the chat widget on this page.
		 *
		 * @param bool $show true
		 */
		if ( ! apply_filters( 'yuzu_ai_show_widget', true ) ) {
			return;
		}
		$src = self::widget_src();
		wp_enqueue_script(
			self::HANDLE,
			$src['url'],
			array(),
			$src['ver'],
			array(
				'in_footer' => true,
				'strategy'  => 'defer',
			)
		);
	}

	/**
	 * The widget file. In the release zip it is a static file of the plugin (served by the web
	 * server, cache-friendly, and safe from nginx rules that send *.js URLs to the disk only);
	 * in a development checkout it comes from the API.
	 *
	 * @return array{url: string, ver: ?string}
	 */
	public static function widget_src(): array {
		$file = YUZU_AI_DIR . 'core/resources/widget/yuzu.js';
		if ( is_file( $file ) ) {
			return array(
				'url' => plugins_url( 'core/resources/widget/yuzu.js', YUZU_AI_FILE ),
				'ver' => substr( md5( YUZU_AI_VERSION . '|' . filemtime( $file ) . '|' . filesize( $file ) ), 0, 10 ),
			);
		}
		return array(
			'url' => self::api_base() . 'widget.js',
			'ver' => null,
		);
	}

	/**
	 * Adds data-api (the API base) to the widget's tag, and opts it out of Cloudflare Rocket Loader.
	 *
	 * @param string $tag    The <script> tag.
	 * @param string $handle Script handle.
	 */
	public static function script_tag( $tag, $handle ) {
		if ( self::HANDLE !== $handle || false !== strpos( (string) $tag, 'data-api=' ) ) {
			return $tag;
		}
		$attrs = ' data-api="' . esc_url( self::api_base() ) . '" data-cfasync="false"';
		return (string) preg_replace( '/<script\b/', '<script' . $attrs, (string) $tag, 1 );
	}

	/**
	 * Whether the owner left the assistant switched on in the panel ("enabled" setting).
	 * Read straight from the settings table with $wpdb, so normal page views don't open a
	 * second database connection.
	 */
	public static function assistant_enabled(): bool {
		global $wpdb;
		$cached = wp_cache_get( 'enabled', 'yuzu_ai' );
		if ( false !== $cached ) {
			return '1' === $cached;
		}
		$table = Yuzu_AI_Plugin::table_prefix() . 'settings';
		$wpdb->suppress_errors( true );
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching -- the settings table is the plugin's own; the result is cached above.
		$value = $wpdb->get_var( $wpdb->prepare( 'SELECT value FROM %i WHERE name = %s', $table, 'enabled' ) );
		$wpdb->suppress_errors( false );
		$enabled = true;
		if ( null !== $value ) {
			$decoded = json_decode( (string) $value, true );
			$enabled = ! ( false === $decoded || 0 === $decoded || 'false' === $decoded );
		}
		$filtered = (array) apply_filters( 'yuzu_ai_config', array() );
		if ( array_key_exists( 'enabled', $filtered ) ) {
			$enabled = (bool) $filtered['enabled'];
		}
		wp_cache_set( 'enabled', $enabled ? '1' : '0', 'yuzu_ai', 60 );
		return $enabled;
	}
}

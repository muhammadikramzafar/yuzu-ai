<?php
/**
 * Turns WordPress requests into Yuzu requests and Yuzu responses into output.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

use Yuzu\Http\Request;
use Yuzu\Http\Response;

/**
 * Request / response helpers.
 */
final class Yuzu_AI_Http {

	/** @var bool|null whether the core's Request takes a country (Yuzu v0.2) */
	private static $takes_country = null;

	/**
	 * Builds a Yuzu request for $path from the current PHP request. WordPress adds slashes to
	 * $_SERVER and $_GET (wp_magic_quotes), so they are unslashed here; the raw body is not slashed.
	 *
	 * @param string             $path  Path inside the Yuzu API, e.g. "/chat" or "/api/settings?page=2".
	 * @param array<string,mixed> $query Query parameters to pass on.
	 */
	public static function request( string $path, array $query = array() ): Request {
		$server  = wp_unslash( $_SERVER ); // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- headers are passed to the Yuzu core, which validates every value it uses.
		$headers = array();
		foreach ( $server as $key => $value ) {
			if ( is_string( $key ) && 0 === strncmp( $key, 'HTTP_', 5 ) && is_scalar( $value ) ) {
				$headers[ strtolower( str_replace( '_', '-', substr( $key, 5 ) ) ) ] = (string) $value;
			}
		}
		if ( isset( $server['CONTENT_TYPE'] ) && is_scalar( $server['CONTENT_TYPE'] ) ) {
			$headers['content-type'] = (string) $server['CONTENT_TYPE'];
		}
		$method = isset( $server['REQUEST_METHOD'] ) && is_string( $server['REQUEST_METHOD'] ) ? strtoupper( $server['REQUEST_METHOD'] ) : 'GET';
		$body   = in_array( $method, array( 'GET', 'HEAD', 'OPTIONS' ), true ) ? '' : (string) file_get_contents( 'php://input', false, null, 0, 65536 );

		$ip = isset( $server['REMOTE_ADDR'] ) && is_string( $server['REMOTE_ADDR'] ) ? $server['REMOTE_ADDR'] : '0.0.0.0';
		/**
		 * The visitor's IP address, used (as a keyed hash only) for rate limits. Behind a proxy or
		 * CDN, return the real client address here (e.g. from CF-Connecting-IP) — only if your
		 * server can't be reached around that proxy, as the header could otherwise be forged.
		 *
		 * @param string $ip REMOTE_ADDR
		 */
		$ip = (string) apply_filters( 'yuzu_ai_client_ip', $ip );
		if ( false === filter_var( $ip, FILTER_VALIDATE_IP ) ) {
			$ip = '0.0.0.0';
		}

		$args = array( $method, $path, $headers, $body, $ip, $query, is_ssl() );
		if ( self::takes_country() ) {
			$args['country'] = self::country( $server );
		}
		return new Request( ...$args );
	}

	/**
	 * The visitor's country for this one request (ISO 3166-1 alpha-2, e.g. "AE"), or null when
	 * unknown. The plugin ships no resolver: a site that knows the country says so through the
	 * filter. Used only to decide whether Gemini's free tier may answer; never stored, never
	 * sent to an AI provider.
	 *
	 * @param array<string, mixed> $server The unslashed $_SERVER.
	 */
	public static function country( array $server ): ?string {
		/**
		 * The visitor's two-letter country code, from a source you trust. Behind Cloudflare (with
		 * the origin reachable only through Cloudflare) return $server['HTTP_CF_IPCOUNTRY']; with
		 * WooCommerce's MaxMind database, WC_Geolocation::geolocate_ip( '', false, false )['country']
		 * (local database only, no API fallback). Return null when unknown.
		 *
		 * @param string|null $country null
		 * @param array       $server  $_SERVER (unslashed)
		 */
		$country = apply_filters( 'yuzu_ai_visitor_country', null, $server );
		return self::normalise_country( $country );
	}

	/**
	 * The core's "country" option, only when a callback is hooked on yuzu_ai_visitor_country (as
	 * the Laravel and plain-PHP hosts pass it only when a source is configured). The filter is then
	 * the site's country source: the panel shows "host", and its null means "unknown", so the
	 * Cloudflare header is not consulted. Without a callback the core falls back to Cloudflare
	 * (when trusted) as before.
	 */
	public static function country_option(): ?Closure {
		if ( ! has_filter( 'yuzu_ai_visitor_country' ) ) {
			return null;
		}
		return static function ( $request = null ): ?string {
			return self::country( wp_unslash( $_SERVER ) ); // phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- passed to the filter as in request(); the result is normalised.
		};
	}

	/**
	 * "ae" → "AE"; anything that is not two letters → null. The core decides which codes mean
	 * "unknown" (XX, T1, ...) or restricted.
	 *
	 * @param mixed $country Filter result.
	 */
	public static function normalise_country( $country ): ?string {
		if ( ! is_string( $country ) ) {
			return null;
		}
		$country = strtoupper( trim( $country ) );
		return 1 === preg_match( '/^[A-Z]{2}$/', $country ) ? $country : null;
	}

	/**
	 * Whether Yuzu\Http\Request has the v0.2 "country" constructor argument (checked once).
	 * TODO(P1): always true once the core with Request::$country ships; then drop this check.
	 */
	public static function takes_country(): bool {
		if ( null === self::$takes_country ) {
			self::$takes_country = false;
			$constructor          = ( new ReflectionClass( Request::class ) )->getConstructor();
			foreach ( $constructor ? $constructor->getParameters() : array() as $param ) {
				if ( 'country' === $param->getName() ) {
					self::$takes_country = true;
				}
			}
		}
		return self::$takes_country;
	}

	/**
	 * Sends a Yuzu response and ends the request.
	 *
	 * @param Response $response The response.
	 */
	public static function send( Response $response ): void {
		if ( ! headers_sent() ) {
			// Headers other code may have set already (e.g. a session plugin's cookies are left alone).
			header_remove( 'X-Pingback' );
			http_response_code( $response->status );
			foreach ( $response->headers as $name => $value ) {
				if ( ! preg_match( '/[\r\n]/', $name . $value ) ) {
					header( $name . ': ' . $value );
				}
			}
		}
		if ( '' !== $response->body ) {
			echo $response->body; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- JSON, JavaScript or CSS built by the Yuzu core, not HTML from user input.
		}
		exit;
	}

	/**
	 * Tells full-page caches (WP Super Cache, W3TC, WP Rocket, LiteSpeed, ...) not to store this response.
	 */
	public static function no_page_cache(): void {
		if ( ! defined( 'DONOTCACHEPAGE' ) ) {
			// phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedConstantFound -- constant read by full-page cache plugins; its name is fixed by them, so it cannot carry the yuzu_ai_ prefix.
			define( 'DONOTCACHEPAGE', true );
		}
		if ( ! defined( 'DONOTCACHEDB' ) ) {
			// phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedConstantFound -- constant read by full-page cache plugins; its name is fixed by them, so it cannot carry the yuzu_ai_ prefix.
			define( 'DONOTCACHEDB', true );
		}
		if ( ! defined( 'DONOTMINIFY' ) ) {
			// phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedConstantFound -- constant read by full-page cache plugins; its name is fixed by them, so it cannot carry the yuzu_ai_ prefix.
			define( 'DONOTMINIFY', true );
		}
		// phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals.NonPrefixedHooknameFound -- LiteSpeed Cache's own documented API hook; its name is fixed by that plugin.
		do_action( 'litespeed_control_set_nocache', 'Yuzu AI API' );
		if ( ! headers_sent() ) {
			nocache_headers();
			header( 'X-LiteSpeed-Cache-Control: no-cache' );
		}
	}
}

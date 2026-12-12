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
	 * Builds a Yuzu request for $path from the current PHP request. Every input is unslashed and
	 * sanitized here, before the core sees it: header values with sanitize_text_field(), the
	 * method against a fixed list, the IP address with FILTER_VALIDATE_IP, and the JSON body
	 * field by field (see sanitize_json_body()).
	 *
	 * @param string             $path  Path inside the Yuzu API, e.g. "/chat" or "/api/settings?page=2".
	 * @param array<string,mixed> $query Query parameters to pass on (already sanitized by the caller).
	 */
	public static function request( string $path, array $query = array() ): Request {
		$server  = self::server();
		$headers = array();
		foreach ( $server as $key => $value ) {
			if ( 0 === strncmp( $key, 'HTTP_', 5 ) ) {
				$headers[ strtolower( str_replace( '_', '-', substr( $key, 5 ) ) ) ] = $value;
			}
		}
		if ( isset( $server['CONTENT_TYPE'] ) ) {
			$headers['content-type'] = $server['CONTENT_TYPE'];
		}
		$method = isset( $server['REQUEST_METHOD'] ) ? strtoupper( $server['REQUEST_METHOD'] ) : 'GET';
		if ( ! in_array( $method, array( 'GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS' ), true ) ) {
			$method = 'GET';
		}
		$body = in_array( $method, array( 'GET', 'HEAD', 'OPTIONS' ), true ) ? '' : self::sanitize_json_body( (string) file_get_contents( 'php://input', false, null, 0, 65536 ) );

		$ip = isset( $server['REMOTE_ADDR'] ) ? $server['REMOTE_ADDR'] : '0.0.0.0';
		if ( false === filter_var( $ip, FILTER_VALIDATE_IP ) ) {
			$ip = '0.0.0.0';
		}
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
	 * $_SERVER, unslashed and sanitized: string keys with scalar values only, each value passed
	 * through sanitize_text_field(). This is what request() and the country filter get.
	 *
	 * @return array<string, string>
	 */
	public static function server(): array {
		$server = array();
		foreach ( array_keys( $_SERVER ) as $key ) {
			if ( is_string( $key ) && isset( $_SERVER[ $key ] ) && is_scalar( $_SERVER[ $key ] ) ) {
				$server[ $key ] = sanitize_text_field( wp_unslash( (string) $_SERVER[ $key ] ) );
			}
		}
		return $server;
	}

	/**
	 * The request body is JSON (the widget and the panel send nothing else). It is decoded, every
	 * string in it is sanitized, and it is encoded again; anything that is not a JSON object or
	 * array becomes an empty body. Strings keep their line breaks (chat messages, the owner's
	 * texts) but lose HTML tags and invalid UTF-8; the core then validates each field for its use
	 * (lengths, URLs, numbers, fixed lists).
	 *
	 * @param string $raw The raw body (at most 64 KB).
	 */
	public static function sanitize_json_body( string $raw ): string {
		if ( '' === trim( $raw ) ) {
			return '';
		}
		$data = json_decode( $raw, true );
		if ( ! is_array( $data ) ) {
			return '';
		}
		return (string) wp_json_encode( self::sanitize_value( $data ) );
	}

	/**
	 * Sanitizes a decoded JSON value: strings with sanitize_string(), arrays recursively (keys
	 * too), numbers, booleans and null as they are.
	 *
	 * @param mixed $value Decoded JSON.
	 * @return mixed
	 */
	private static function sanitize_value( $value ) {
		if ( is_string( $value ) ) {
			return self::sanitize_string( $value );
		}
		if ( is_array( $value ) ) {
			$clean = array();
			foreach ( $value as $key => $item ) {
				$clean[ is_string( $key ) ? sanitize_text_field( $key ) : $key ] = self::sanitize_value( $item );
			}
			return $clean;
		}
		return is_int( $value ) || is_float( $value ) || is_bool( $value ) ? $value : null;
	}

	/**
	 * One text value: valid UTF-8, no HTML tags, no control characters other than line breaks and
	 * tabs (format characters such as the zero-width joiner are kept). Unlike sanitize_textarea_field() it keeps percent-encoded characters, which appear in
	 * URLs of pages with Arabic addresses.
	 *
	 * A "<" that does not start HTML markup is kept as text, so "under <50 AED", "I <3 it" and
	 * "Sara <sara@example.com>" survive (as with sanitize_text_field(), which escapes such a "<"
	 * before it strips tags). Markup is "<" followed by a tag name and then a space, "/" or ">",
	 * or by "/", "!" or "?" and a name, with a ">" somewhere after it; that is removed by
	 * wp_strip_all_tags(), which also drops the contents of script and style elements.
	 *
	 * @param string $value Text from the body.
	 */
	public static function sanitize_string( string $value ): string {
		$value = wp_check_invalid_utf8( $value );
		// Repeated until nothing changes, so stripping can't leave new markup behind ("<<b>i>").
		for ( $i = 0; $i < 5; $i++ ) {
			$before = $value;
			// Control, surrogate and private-use characters go first (U+E000 then marks a "<" that is
			// only text). Format characters stay: Arabic and Persian text and emoji sequences use
			// them (zero-width joiner and non-joiner, direction marks).
			$value = (string) preg_replace( '/[^\P{Cc}\n\t]+|[\p{Cs}\p{Co}]+/u', '', $value );
			$value = (string) preg_replace( '~<(?!(?:/?[A-Za-z][A-Za-z0-9-]*[\s/>]|[!?/][A-Za-z-])[^>]*>)~', "\u{E000}", $value );
			$value = str_replace( "\u{E000}", '<', wp_strip_all_tags( $value ) );
			if ( $value === $before ) {
				return $value;
			}
		}
		// Still changing after five rounds: deliberately nested markup. Keep the text without any "<".
		return str_replace( '<', '', wp_strip_all_tags( $value ) );
	}

	/**
	 * The visitor's country for this one request (ISO 3166-1 alpha-2, e.g. "AE"), or null when
	 * unknown. The plugin ships no resolver: a site that knows the country says so through the
	 * filter. Used only to decide whether Gemini's free tier may answer; never stored, never
	 * sent to an AI provider.
	 *
	 * @param array<string, string> $server $_SERVER, unslashed and sanitized (see server()).
	 */
	public static function country( array $server ): ?string {
		/**
		 * The visitor's two-letter country code, from a source you trust. Behind Cloudflare (with
		 * the origin reachable only through Cloudflare) return $server['HTTP_CF_IPCOUNTRY']; with
		 * WooCommerce's MaxMind database, WC_Geolocation::geolocate_ip( '', false, false )['country']
		 * (local database only, no API fallback). Return null when unknown.
		 *
		 * @param string|null $country null
		 * @param array       $server  $_SERVER (unslashed, values sanitized with sanitize_text_field())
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
			return self::country( self::server() );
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

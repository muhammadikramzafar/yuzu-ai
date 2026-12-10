<?php
/**
 * Outgoing HTTP for the Yuzu core, through the WordPress HTTP API.
 *
 * Replaces the core's cURL transport inside WordPress: AI providers, the site crawler and
 * the lead webhook all call wp_remote_request() / wp_safe_remote_request(), so proxies,
 * WP_HTTP_BLOCK_EXTERNAL and the usual HTTP filters apply.
 *
 * It keeps the safety properties of Yuzu\Http\CurlTransport:
 *  - http and https only, TLS verified, no redirects (the caller decides about a Location);
 *  - connect and total timeouts, a cap on the response size;
 *  - repeated X-Robots-Tag headers are kept apart;
 *  - the "pin" option (connect to an address the caller already checked, like
 *    CURLOPT_RESOLVE) and the "check_ip" option, enforced through the http_api_curl action
 *    for that one request only. Without the cURL transport a pinned request is refused,
 *    never sent unpinned.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

use Yuzu\Http\PinnableTransport;

/**
 * Yuzu transport built on wp_remote_request().
 */
class Yuzu_AI_Transport implements PinnableTransport {

	/** Largest response body kept for a POST (a GET uses its own max_bytes). */
	const POST_MAX_BYTES = 4000000;

	/**
	 * POST.
	 *
	 * @param string               $url             URL.
	 * @param array<string,string> $headers         Request headers.
	 * @param string               $body            Body.
	 * @param int                  $connect_timeout Connect timeout in seconds.
	 * @param int                  $timeout         Total timeout in seconds.
	 */
	public function post( string $url, array $headers, string $body, int $connect_timeout, int $timeout ): array {
		return $this->send( 'POST', $url, $headers, $body, $connect_timeout, $timeout );
	}

	/**
	 * GET without redirects; the body is cut off at $max_bytes.
	 *
	 * @param string               $url             URL.
	 * @param array<string,string> $headers         Request headers.
	 * @param int                  $connect_timeout Connect timeout in seconds.
	 * @param int                  $timeout         Total timeout in seconds.
	 * @param int                  $max_bytes       Body limit.
	 */
	public function get( string $url, array $headers, int $connect_timeout, int $timeout, int $max_bytes = 2000000 ): array {
		return $this->send( 'GET', $url, $headers, null, $connect_timeout, $timeout, array( 'max_bytes' => $max_bytes ) );
	}

	/**
	 * One request with the per-request options of PinnableTransport (pin, check_ip, max_bytes).
	 *
	 * @param string               $method          GET or POST.
	 * @param string               $url             URL.
	 * @param array<string,string> $headers         Request headers.
	 * @param string|null          $body            Body (POST).
	 * @param int                  $connect_timeout Connect timeout in seconds.
	 * @param int                  $timeout         Total timeout in seconds.
	 * @param array                $options         pin, check_ip, max_bytes.
	 */
	public function send( string $method, string $url, array $headers, ?string $body, int $connect_timeout, int $timeout, array $options = array() ): array {
		$is_get    = 'GET' === strtoupper( $method );
		$max_bytes = $is_get ? max( 0, (int) ( $options['max_bytes'] ?? 2000000 ) ) : self::POST_MAX_BYTES;
		$scheme    = strtolower( (string) wp_parse_url( $url, PHP_URL_SCHEME ) );
		if ( 'http' !== $scheme && 'https' !== $scheme ) {
			return self::failure( 'url not allowed' );
		}

		$pin       = array_values( array_map( 'strval', (array) ( $options['pin'] ?? array() ) ) );
		$check     = isset( $options['check_ip'] ) && is_callable( $options['check_ip'] ) ? $options['check_ip'] : null;
		$guarded   = array() !== $pin || null !== $check;
		$allowed   = null; // Callable(string): bool, set when guarded.
		$host      = (string) wp_parse_url( $url, PHP_URL_HOST );

		if ( $guarded ) {
			$allowed = self::address_guard( $pin, $check );
			// Fail closed before anything is sent.
			if ( ! $this->curl_available() ) {
				return self::failure( 'address not allowed' );
			}
			if ( array() !== $pin ) {
				foreach ( self::pinned_addresses( $pin ) as $address ) {
					if ( ! $allowed( $address ) ) {
						return self::failure( 'address not allowed' );
					}
				}
				if ( array() === self::pinned_addresses( $pin ) ) {
					return self::failure( 'address not allowed' ); // A pin that can't be read allows nothing.
				}
			} elseif ( false !== filter_var( trim( $host, '[]' ), FILTER_VALIDATE_IP ) ) {
				if ( ! $allowed( trim( $host, '[]' ) ) ) {
					return self::failure( 'address not allowed' );
				}
			} else {
				// A host name, no pin: the address can't be known before connecting.
				return self::failure( 'address not allowed' );
			}
		}

		$user_agent = '';
		$sent       = array();
		foreach ( $headers as $name => $value ) {
			if ( 'user-agent' === strtolower( (string) $name ) ) {
				$user_agent = (string) $value;
			} else {
				$sent[ (string) $name ] = (string) $value;
			}
		}

		$args = array(
			'method'              => $is_get ? 'GET' : 'POST',
			'timeout'             => max( 1, $timeout ),
			'redirection'         => 0,
			'sslverify'           => true,
			'headers'             => $sent,
			'body'                => $is_get ? null : (string) $body,
			'limit_response_size' => $max_bytes,
			'decompress'          => true,
			'blocking'            => true,
		);
		if ( '' !== $user_agent ) {
			$args['user-agent'] = $user_agent;
		}

		// Per-request cURL settings: connect timeout, no redirects, http(s) only, and the pin.
		$state         = (object) array(
			'url'       => $url,
			'connect'   => max( 1, $connect_timeout ),
			'pin'       => $pin,
			'guarded'   => $guarded,
			'allowed'   => $allowed,
			'handle'    => null,
			'refused'   => false,
			'hook_ran'  => false,
		);
		$callback      = function ( $handle, $parsed_args = null, $request_url = null ) use ( $state ) {
			$this->on_curl_handle( $state, $handle, $request_url );
		};
		add_action( 'http_api_curl', $callback, 10, 3 );

		try {
			if ( $guarded ) {
				$response = wp_remote_request( $url, $args ); // The caller checked the address; the pin enforces it.
			} else {
				/**
				 * Whether requests that are not pinned refuse private and loopback addresses and
				 * unusual ports (wp_safe_remote_request). On by default; development mode turns it off.
				 *
				 * @param bool   $reject_unsafe True to use wp_safe_remote_request().
				 * @param string $url           The URL.
				 */
				$safe     = (bool) apply_filters( 'yuzu_ai_http_reject_unsafe_urls', ! Yuzu_AI_Plugin::dev(), $url );
				$response = $safe ? wp_safe_remote_request( $url, $args ) : wp_remote_request( $url, $args );
			}
		} finally {
			remove_action( 'http_api_curl', $callback, 10 );
		}

		if ( $guarded ) {
			if ( ! $state->hook_ran || $state->refused ) {
				// WordPress used another transport (or a filter answered): nothing was pinned.
				return self::failure( 'address not allowed' );
			}
			$primary = $this->primary_ip( $state->handle );
			if ( '' !== $primary && ! $allowed( $primary ) ) {
				return self::failure( 'address not allowed' );
			}
			// An empty $primary means cURL can't tell us the address. The pin still covers it: the
			// pinned addresses were all checked above, the name is not looked up again, there is no
			// proxy and no redirect, so the connection can only have gone to one of them.
		}

		if ( is_wp_error( $response ) ) {
			$message = (string) $response->get_error_message();
			$errno   = preg_match( '/cURL error (\d+)/i', $message, $m ) ? (int) $m[1] : 0;
			return array(
				'status'    => 0,
				'headers'   => array(),
				'body'      => '',
				'error'     => $errno > 0 ? 'cURL error ' . $errno : 'request failed',
				'timed_out' => 28 === $errno || false !== stripos( $message, 'timed out' ),
			);
		}

		$body_out = wp_remote_retrieve_body( $response );
		return array(
			'status'    => (int) wp_remote_retrieve_response_code( $response ),
			'headers'   => self::response_headers( $response ),
			'body'      => is_string( $body_out ) ? $body_out : '',
			'error'     => null,
			'timed_out' => false,
		);
	}

	/**
	 * http_api_curl: runs for the one request in flight (matched by URL).
	 *
	 * @param object      $state       Request state.
	 * @param mixed       $handle      The cURL handle.
	 * @param string|null $request_url The request's URL.
	 */
	private function on_curl_handle( $state, $handle, $request_url ): void {
		if ( null !== $request_url && $request_url !== $state->url ) {
			return;
		}
		$state->hook_ran = true;
		$state->handle   = $handle;
		$set             = array(
			CURLOPT_CONNECTTIMEOUT => $state->connect,
			CURLOPT_FOLLOWLOCATION => false,
			CURLOPT_SSL_VERIFYPEER => true,
			CURLOPT_SSL_VERIFYHOST => 2,
		);
		if ( defined( 'CURLPROTO_HTTP' ) && defined( 'CURLPROTO_HTTPS' ) ) {
			$set[ CURLOPT_PROTOCOLS ] = CURLPROTO_HTTP | CURLPROTO_HTTPS;
		}
		if ( $state->guarded ) {
			if ( array() !== $state->pin ) {
				$set[ CURLOPT_RESOLVE ]           = $state->pin;
				$set[ CURLOPT_DNS_CACHE_TIMEOUT ] = 0;
			}
			$set[ CURLOPT_PROXY ]         = ''; // A proxy would resolve the name itself: connect directly.
			$set[ CURLOPT_FRESH_CONNECT ] = true;
			if ( defined( 'CURLOPT_PREREQFUNCTION' ) ) {
				$allowed = $state->allowed;
				// PHP 8.4+: refuse before anything is sent.
				$set[ constant( 'CURLOPT_PREREQFUNCTION' ) ] = static function ( $ch, string $primary_ip ) use ( $allowed, $state ): int {
					if ( ! $allowed( $primary_ip ) ) {
						$state->refused = true;
						return (int) constant( 'CURL_PREREQFUNC_ABORT' );
					}
					return (int) constant( 'CURL_PREREQFUNC_OK' );
				};
			}
		}
		$this->set_curl_options( $handle, $set );
	}

	/**
	 * Whether WordPress can use its cURL transport (needed to pin an address).
	 */
	protected function curl_available(): bool {
		if ( ! function_exists( 'curl_init' ) ) {
			return false;
		}
		foreach ( array( 'WpOrg\Requests\Transport\Curl', 'Requests_Transport_cURL' ) as $class ) {
			if ( class_exists( $class ) ) {
				return (bool) call_user_func( array( $class, 'test' ) );
			}
		}
		return false;
	}

	/**
	 * Sets cURL options on the handle WordPress gives to http_api_curl.
	 *
	 * @param mixed $handle  cURL handle.
	 * @param array $options CURLOPT_* => value.
	 */
	protected function set_curl_options( $handle, array $options ): void {
		foreach ( $options as $option => $value ) {
			curl_setopt( $handle, $option, $value ); // phpcs:ignore WordPress.WP.AlternativeFunctions.curl_curl_setopt -- inside WordPress's own http_api_curl hook, for this one request.
		}
	}

	/**
	 * The address a finished request connected to, or '' when cURL does not say.
	 *
	 * @param mixed $handle cURL handle.
	 */
	protected function primary_ip( $handle ): string {
		if ( null === $handle ) {
			return '';
		}
		try {
			return (string) curl_getinfo( $handle, CURLINFO_PRIMARY_IP ); // phpcs:ignore WordPress.WP.AlternativeFunctions.curl_curl_getinfo -- read from WordPress's own cURL handle.
		} catch ( \Throwable $e ) {
			return ''; // The handle was already closed.
		}
	}

	/**
	 * The addresses in "host:port:address[,address]" pin entries (IPv6 without brackets).
	 *
	 * @param list<string> $pin Pin entries.
	 * @return list<string>
	 */
	private static function pinned_addresses( array $pin ): array {
		$out = array();
		foreach ( $pin as $entry ) {
			$parts = explode( ':', $entry, 3 );
			foreach ( explode( ',', $parts[2] ?? '' ) as $address ) {
				$address = trim( $address, ' []' );
				if ( false !== @inet_pton( $address ) ) {
					$out[] = $address;
				}
			}
		}
		return $out;
	}

	/**
	 * The check for a connected address: it must be one of the pinned ones and pass check_ip.
	 *
	 * @param list<string>  $pin   Pin entries.
	 * @param callable|null $check The caller's check.
	 * @return callable(string): bool
	 */
	private static function address_guard( array $pin, $check ): callable {
		$packed = array();
		foreach ( self::pinned_addresses( $pin ) as $address ) {
			$packed[] = inet_pton( $address );
		}
		$has_pin = array() !== $pin;
		return static function ( string $ip ) use ( $packed, $check, $has_pin ): bool {
			$bin = @inet_pton( trim( $ip, ' []' ) );
			if ( false === $bin ) {
				return false;
			}
			if ( $has_pin && ! in_array( $bin, $packed, true ) ) {
				return false;
			}
			return null === $check || (bool) $check( (string) inet_ntop( $bin ) );
		};
	}

	/**
	 * Response headers, names in lower case; repeated X-Robots-Tag headers one per line.
	 *
	 * @param array $response wp_remote_request() result.
	 * @return array<string,string>
	 */
	private static function response_headers( $response ): array {
		$raw = wp_remote_retrieve_headers( $response );
		if ( is_object( $raw ) && method_exists( $raw, 'getAll' ) ) {
			$raw = $raw->getAll();
		} elseif ( is_object( $raw ) && method_exists( $raw, 'getIterator' ) ) {
			$raw = iterator_to_array( $raw->getIterator() );
		}
		$out = array();
		foreach ( (array) $raw as $name => $value ) {
			$name = strtolower( (string) $name );
			if ( is_array( $value ) ) {
				$value = 'x-robots-tag' === $name ? implode( "\n", array_map( 'trim', array_map( 'strval', $value ) ) ) : trim( (string) end( $value ) );
			}
			$out[ $name ] = trim( (string) $value );
		}
		// WordPress joins repeated headers with commas, which hides where one X-Robots-Tag ends: ask for the originals.
		$object = is_array( $response ) && isset( $response['http_response'] ) && is_object( $response['http_response'] ) && method_exists( $response['http_response'], 'get_response_object' )
			? $response['http_response']->get_response_object()
			: null;
		if ( is_object( $object ) && isset( $object->headers ) && is_object( $object->headers ) && method_exists( $object->headers, 'getValues' ) ) {
			$values = $object->headers->getValues( 'x-robots-tag' );
			if ( is_array( $values ) && count( $values ) > 1 ) {
				$out['x-robots-tag'] = implode( "\n", array_map( 'trim', array_map( 'strval', $values ) ) );
			}
		}
		return $out;
	}

	/**
	 * A "no response" result.
	 *
	 * @param string $error Error text.
	 */
	private static function failure( string $error ): array {
		return array(
			'status'    => 0,
			'headers'   => array(),
			'body'      => '',
			'error'     => $error,
			'timed_out' => false,
		);
	}
}

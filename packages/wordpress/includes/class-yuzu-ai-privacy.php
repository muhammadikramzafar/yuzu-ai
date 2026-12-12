<?php
/**
 * WordPress privacy tools: the suggested privacy-policy text, and Yuzu's data in
 * Tools → Export / Erase Personal Data (found by e-mail address).
 *
 * The lookups reuse the Yuzu admin API's privacy routes (find / export / erase by email),
 * called in-process, so WordPress and the Yuzu panel always find exactly the same data.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

use Yuzu\Admin\CallbackAuth;
use Yuzu\Http\Request;

/**
 * Privacy integration.
 */
final class Yuzu_AI_Privacy {

	const POLICY_TRANSIENT = 'yuzu_ai_policy_text';

	/**
	 * Hooks.
	 */
	public static function boot(): void {
		add_action( 'admin_init', array( __CLASS__, 'policy_content' ) );
		add_filter( 'wp_privacy_personal_data_exporters', array( __CLASS__, 'register_exporter' ) );
		add_filter( 'wp_privacy_personal_data_erasers', array( __CLASS__, 'register_eraser' ) );
	}

	/**
	 * Calls one of the admin API's privacy routes in-process.
	 *
	 * @param string $method HTTP method.
	 * @param string $route  e.g. "privacy/export".
	 * @param array  $body   JSON body.
	 * @return array|null decoded JSON, or null on failure
	 */
	private static function call( string $method, string $route, array $body = array() ): ?array {
		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		if ( null === $yuzu ) {
			return null;
		}
		try {
			// Only reached from WordPress's own privacy screens / policy guide, which check capabilities.
			$auth     = new CallbackAuth(
				static fn ( Request $r ): ?string => 'WordPress',
				static fn ( Request $r ): ?string => 'internal',
				static fn ( Request $r ): bool => true
			);
			$api      = $yuzu->admin(
				array(
					'auth'       => $auth,
					'public_api' => Yuzu_AI_Public::api_base(),
					'path'       => '/',
				)
			);
			$request  = new Request( $method, '/api/' . $route, array( 'content-type' => 'application/json' ), 'GET' === $method ? '' : (string) wp_json_encode( $body ) );
			$response = $api->handle( $request );
			if ( $response->status >= 400 ) {
				return null;
			}
			$data = json_decode( $response->body, true );
			return is_array( $data ) ? $data : null;
		} catch ( \Throwable $e ) {
			Yuzu_AI_Plugin::log( $e );
			return null;
		}
	}

	// ------------------------------------------------------------------ privacy policy text

	/**
	 * Suggested text for the site's privacy policy (Settings → Privacy → Policy guide), from
	 * the core's ready paragraph (English and Arabic), cached for a day.
	 */
	public static function policy_content(): void {
		// Only for a person who can edit the privacy policy, on a normal admin page: admin_init
		// also runs for admin-ajax.php and admin-post.php requests, logged out ones included.
		if ( ! function_exists( 'wp_add_privacy_policy_content' ) || wp_doing_ajax() || wp_doing_cron() || ! current_user_can( 'manage_privacy_options' ) ) {
			return;
		}
		$text = get_transient( self::POLICY_TRANSIENT );
		if ( ! is_array( $text ) ) {
			$data = self::call( 'GET', 'privacy/policy-text' );
			$text = null;
			if ( is_array( $data ) && isset( $data['en'], $data['ar'] ) ) {
				$text = array(
					'en' => (string) $data['en'],
					'ar' => (string) $data['ar'],
				);
			}
			if ( null === $text ) {
				return;
			}
			set_transient( self::POLICY_TRANSIENT, $text, DAY_IN_SECONDS );
		}
		$html  = '<p class="privacy-policy-tutorial">' . esc_html__( 'Yuzu AI adds a chat assistant to this site. This text is generated from your Yuzu settings (retention days, AI services in use); the Yuzu panel’s Privacy page always has the current version.', 'yuzu-ai' ) . '</p>';
		$html .= '<strong class="privacy-policy-tutorial">' . esc_html__( 'Suggested text:', 'yuzu-ai' ) . ' </strong>';
		$html .= '<p>' . esc_html( $text['en'] ) . '</p>';
		$html .= '<p dir="rtl" lang="ar">' . esc_html( $text['ar'] ) . '</p>';
		wp_add_privacy_policy_content( __( 'Yuzu AI chat assistant', 'yuzu-ai' ), wp_kses_post( $html ) );
	}

	// ------------------------------------------------------------------ export and erase

	/**
	 * Registers the exporter.
	 *
	 * @param array $exporters Exporters.
	 */
	public static function register_exporter( $exporters ) {
		$exporters['yuzu-ai'] = array(
			'exporter_friendly_name' => __( 'Yuzu AI chats and leads', 'yuzu-ai' ),
			'callback'               => array( __CLASS__, 'export' ),
		);
		return $exporters;
	}

	/**
	 * Registers the eraser.
	 *
	 * @param array $erasers Erasers.
	 */
	public static function register_eraser( $erasers ) {
		$erasers['yuzu-ai'] = array(
			'eraser_friendly_name' => __( 'Yuzu AI chats and leads', 'yuzu-ai' ),
			'callback'             => array( __CLASS__, 'erase' ),
		);
		return $erasers;
	}

	/**
	 * Leads with this e-mail address and their chats. Chats that only mention the address are
	 * left out: they may be someone else's (the core lists them apart, as "mentions").
	 *
	 * @param string $email E-mail address.
	 * @param int    $page  Page (all data comes on page 1).
	 */
	public static function export( $email, $page = 1 ): array {
		$done = array(
			'data' => array(),
			'done' => true,
		);
		if ( (int) $page > 1 || ! is_email( $email ) ) {
			return $done;
		}
		$data = self::call( 'POST', 'privacy/export', array( 'email' => (string) $email ) );
		if ( null === $data ) {
			return $done;
		}
		$items = array();
		foreach ( (array) ( $data['leads'] ?? array() ) as $lead ) {
			$fields = array(
				array(
					'name'  => __( 'Reference', 'yuzu-ai' ),
					'value' => (string) ( $lead['ref'] ?? '' ),
				),
				array(
					'name'  => __( 'Date', 'yuzu-ai' ),
					'value' => (string) ( $lead['created_at'] ?? '' ) . ' UTC',
				),
				array(
					'name'  => __( 'Name', 'yuzu-ai' ),
					'value' => (string) ( $lead['name'] ?? '' ),
				),
				array(
					'name'  => __( 'Phone', 'yuzu-ai' ),
					'value' => (string) ( $lead['phone'] ?? '' ),
				),
				array(
					'name'  => __( 'Email', 'yuzu-ai' ),
					'value' => (string) ( $lead['email'] ?? '' ),
				),
				array(
					'name'  => __( 'Message', 'yuzu-ai' ),
					'value' => (string) ( $lead['message'] ?? '' ),
				),
				array(
					'name'  => __( 'Page', 'yuzu-ai' ),
					'value' => (string) ( $lead['page'] ?? '' ),
				),
				array(
					'name'  => __( 'Consent given', 'yuzu-ai' ),
					'value' => null !== ( $lead['consent_at'] ?? null ) ? (string) $lead['consent_at'] . ' UTC' : '',
				),
			);
			foreach ( (array) ( $lead['fields'] ?? array() ) as $key => $value ) {
				$fields[] = array(
					'name'  => (string) $key,
					'value' => is_scalar( $value ) ? (string) $value : (string) wp_json_encode( $value ),
				);
			}
			$items[] = array(
				'group_id'          => 'yuzu-ai-leads',
				'group_label'       => __( 'Yuzu AI leads', 'yuzu-ai' ),
				'group_description' => __( 'Contact requests left in the chat assistant.', 'yuzu-ai' ),
				'item_id'           => 'yuzu-lead-' . (int) ( $lead['id'] ?? 0 ),
				'data'              => array_values( array_filter( $fields, static fn ( $f ) => '' !== $f['value'] ) ),
			);
		}
		foreach ( (array) ( $data['conversations'] ?? array() ) as $conv ) {
			$lines = array();
			foreach ( (array) ( $conv['messages'] ?? array() ) as $m ) {
				$who     = 'user' === ( $m['role'] ?? '' ) ? __( 'Visitor', 'yuzu-ai' ) : __( 'Assistant', 'yuzu-ai' );
				$lines[] = '[' . (string) ( $m['created_at'] ?? '' ) . ' UTC] ' . $who . ': ' . (string) ( $m['content'] ?? '' );
			}
			$items[] = array(
				'group_id'          => 'yuzu-ai-chats',
				'group_label'       => __( 'Yuzu AI chats', 'yuzu-ai' ),
				'group_description' => __( 'Conversations with the chat assistant.', 'yuzu-ai' ),
				'item_id'           => 'yuzu-chat-' . (int) ( $conv['id'] ?? 0 ),
				'data'              => array(
					array(
						'name'  => __( 'Reference', 'yuzu-ai' ),
						'value' => (string) ( $conv['ref'] ?? '' ),
					),
					array(
						'name'  => __( 'Started', 'yuzu-ai' ),
						'value' => (string) ( $conv['started_at'] ?? '' ) . ' UTC',
					),
					array(
						'name'  => __( 'Messages', 'yuzu-ai' ),
						'value' => implode( "\n", $lines ),
					),
				),
			);
		}
		$done['data'] = $items;
		return $done;
	}

	/**
	 * Deletes the leads with this e-mail address and the related chats.
	 *
	 * @param string $email E-mail address.
	 * @param int    $page  Page (everything goes on page 1).
	 */
	public static function erase( $email, $page = 1 ): array {
		$result = array(
			'items_removed'  => 0,
			'items_retained' => 0,
			'messages'       => array(),
			'done'           => true,
		);
		if ( (int) $page > 1 || ! is_email( $email ) ) {
			return $result;
		}
		$data = self::call(
			'POST',
			'privacy/erase',
			array(
				'email'   => (string) $email,
				'confirm' => true,
			)
		);
		if ( null === $data ) {
			$result['items_retained'] = 1;
			$result['messages'][]     = __( 'Yuzu AI data could not be erased (database error). Try again, or use the Privacy page in the Yuzu panel.', 'yuzu-ai' );
			return $result;
		}
		$result['items_removed'] = (int) ( $data['leads'] ?? 0 ) + (int) ( $data['conversations'] ?? 0 );
		// Chats that only mention the address may be someone else's: kept for the admin to review.
		$mentions = count( (array) ( $data['mentions'] ?? array() ) );
		if ( $mentions > 0 ) {
			$result['items_retained'] = $mentions;
			$result['messages'][]     = sprintf(
				/* translators: %d: number of chats */
				_n(
					'%d other Yuzu AI chat mentions this e-mail address but is not linked to this person, so it was kept. Review it on the Privacy page in the Yuzu panel and delete it there if it is theirs.',
					'%d other Yuzu AI chats mention this e-mail address but are not linked to this person, so they were kept. Review them on the Privacy page in the Yuzu panel and delete them there if they are theirs.',
					$mentions,
					'yuzu-ai'
				),
				$mentions
			);
		}
		return $result;
	}
}

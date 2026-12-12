<?php
/**
 * The owner's side in wp-admin.
 *
 * The Yuzu panel is a self-contained single-page app (packages/admin) with its own styles,
 * fonts and a strict Content-Security-Policy. To keep wp-admin's CSS/JS and the panel's apart,
 * the "Yuzu AI" menu page shows the panel in a full-size same-origin <iframe>:
 *
 *   wp-admin/admin.php?page=yuzu-ai            WordPress page with the menu, holding the iframe
 *   wp-admin/admin-ajax.php?action=yuzu_ai_admin&yuzu_path=/        the panel's HTML shell
 *   wp-admin/admin-ajax.php?action=yuzu_ai_admin&yuzu_path=/api/…   the panel's JSON API
 *   wp-content/plugins/yuzu-ai/core/resources/admin/admin.{js,css}, fonts/   static files
 *
 * admin-ajax.php gets WordPress's normal login cookie (it is under /wp-admin), sends no
 * REST-style CORS headers, and doesn't need X-WP-Nonce on GET requests (the REST API would).
 * Login is WordPress's own (Yuzu\Admin\CallbackAuth: a user with manage_options); writes need
 * the header X-Yuzu-CSRF with a WordPress nonce, which the panel gets from GET api/session.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

use Yuzu\Admin\AdminApi;
use Yuzu\Admin\CallbackAuth;
use Yuzu\Http\Request;
use Yuzu\Http\Response;
use Yuzu\Yuzu;

/**
 * Admin menu, panel, plugin options page, dashboard widget.
 */
final class Yuzu_AI_Admin {

	const SLUG         = 'yuzu-ai';
	const OPTIONS_SLUG = 'yuzu-ai-options';
	const AJAX_ACTION  = 'yuzu_ai_admin';
	const NONCE        = 'yuzu_ai_admin';

	/** @var string|null The panel page's hook suffix, set in menu(). */
	private static $panel_hook = null;

	/**
	 * Hooks.
	 */
	public static function boot(): void {
		add_action( 'admin_menu', array( __CLASS__, 'menu' ) );
		add_action( 'admin_enqueue_scripts', array( __CLASS__, 'enqueue' ) );
		add_action( 'wp_ajax_' . self::AJAX_ACTION, array( __CLASS__, 'ajax' ) );
		add_action( 'wp_ajax_nopriv_' . self::AJAX_ACTION, array( __CLASS__, 'ajax' ) );
		add_action( 'admin_init', array( __CLASS__, 'register_settings' ) );
		add_action( 'admin_post_yuzu_ai_sync_products', array( __CLASS__, 'post_sync_products' ) );
		add_action( 'admin_notices', array( __CLASS__, 'notices' ) );
		add_action( 'wp_dashboard_setup', array( __CLASS__, 'dashboard_setup' ) );
		add_filter( 'plugin_action_links_' . plugin_basename( YUZU_AI_FILE ), array( __CLASS__, 'action_links' ) );
		add_filter( 'plugin_row_meta', array( __CLASS__, 'row_meta' ), 10, 2 );
		add_action( 'update_option_' . Yuzu_AI_Plugin::WEEKLY_CRAWL_OPTION, array( 'Yuzu_AI_Cron', 'schedule' ) );
	}

	/** Who may use the panel. */
	public static function capability(): string {
		/**
		 * The capability needed for the Yuzu panel.
		 *
		 * @param string $cap manage_options
		 */
		return (string) apply_filters( 'yuzu_ai_capability', 'manage_options' );
	}

	/** True when the current user may use the panel. */
	public static function can(): bool {
		return is_user_logged_in() && current_user_can( self::capability() );
	}

	// ------------------------------------------------------------------ menu and pages

	/**
	 * The "Yuzu AI" menu: the panel, and a small page for the plugin's own options.
	 */
	public static function menu(): void {
		$icon = 'data:image/svg+xml;base64,' . base64_encode( '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path fill="black" d="M10 2a8 8 0 0 0-6.9 12.05L2 18l4.05-1.07A8 8 0 1 0 10 2Zm-3 7.25a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5Zm6 0a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5Z"/></svg>' ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode -- menu icon.
		$hook = add_menu_page(
			__( 'Yuzu AI', 'yuzu-ai' ),
			__( 'Yuzu AI', 'yuzu-ai' ),
			self::capability(),
			self::SLUG,
			array( __CLASS__, 'render_panel_page' ),
			$icon,
			58
		);
		add_submenu_page( self::SLUG, __( 'Yuzu AI', 'yuzu-ai' ), __( 'Assistant', 'yuzu-ai' ), self::capability(), self::SLUG, array( __CLASS__, 'render_panel_page' ) );
		add_submenu_page( self::SLUG, __( 'Yuzu AI plugin settings', 'yuzu-ai' ), __( 'Plugin settings', 'yuzu-ai' ), self::capability(), self::OPTIONS_SLUG, array( __CLASS__, 'render_options_page' ) );
		if ( $hook ) {
			self::$panel_hook = $hook;
		}
	}

	/**
	 * The panel page's own small stylesheet and script (assets/frame.css, assets/frame.js), only on
	 * that screen: the iframe fills the area beside the admin menu and follows a #/route.
	 *
	 * @param string $hook_suffix The current admin screen.
	 */
	public static function enqueue( $hook_suffix ): void {
		if ( null === self::$panel_hook || self::$panel_hook !== $hook_suffix ) {
			return;
		}
		wp_enqueue_style( 'yuzu-ai-frame', plugins_url( 'assets/frame.css', YUZU_AI_FILE ), array(), YUZU_AI_VERSION );
		wp_enqueue_script(
			'yuzu-ai-frame',
			plugins_url( 'assets/frame.js', YUZU_AI_FILE ),
			array(),
			YUZU_AI_VERSION,
			array( 'in_footer' => true )
		);
	}

	/** The panel's address (shell; the panel adds #/route itself). */
	public static function panel_url( string $path = '/' ): string {
		return add_query_arg(
			array(
				'action'    => self::AJAX_ACTION,
				'yuzu_path' => $path,
			),
			admin_url( 'admin-ajax.php' )
		);
	}

	/**
	 * The menu page: the panel in an iframe.
	 */
	public static function render_panel_page(): void {
		if ( ! self::can() ) {
			wp_die( esc_html__( 'Sorry, you are not allowed to access this page.', 'yuzu-ai' ), 403 );
		}
		$src = self::panel_url( '/' );
		echo '<div class="wrap yuzu-ai-wrap"><h1 class="screen-reader-text">' . esc_html__( 'Yuzu AI', 'yuzu-ai' ) . '</h1>';
		echo '<iframe id="yuzu-ai-frame" src="' . esc_url( $src ) . '" title="' . esc_attr__( 'Yuzu AI panel', 'yuzu-ai' ) . '"></iframe>';
		echo '</div>';
	}

	// ------------------------------------------------------------------ the panel (admin-ajax.php)

	/**
	 * Serves the panel shell and its JSON API.
	 */
	public static function ajax(): void {
		// phpcs:disable WordPress.Security.NonceVerification.Recommended -- reads only: the Yuzu admin API checks the login (manage_options) on every request and the X-Yuzu-CSRF nonce on every write.
		$path  = isset( $_GET['yuzu_path'] ) && is_string( $_GET['yuzu_path'] ) ? sanitize_text_field( wp_unslash( $_GET['yuzu_path'] ) ) : '/';
		$query = array();
		foreach ( array_keys( $_GET ) as $key ) {
			if ( ! is_string( $key ) || in_array( $key, array( 'action', 'yuzu_path' ), true ) || ! isset( $_GET[ $key ] ) || ! is_string( $_GET[ $key ] ) ) {
				continue;
			}
			// "url" (the page lookup) is a URL and keeps its percent-encoded characters; the rest are plain text.
			$query[ sanitize_key( $key ) ] = 'url' === $key ? esc_url_raw( wp_unslash( $_GET[ $key ] ) ) : sanitize_text_field( wp_unslash( $_GET[ $key ] ) );
		}
		// phpcs:enable
		$path = '/' . ltrim( $path, '/' );
		Yuzu_AI_Http::no_page_cache();

		$bare = (string) strtok( $path, '?' );
		if ( '/' === $bare || '/index.html' === $bare ) {
			self::serve_shell();
		}

		try {
			$response = self::admin_api()->handle( Yuzu_AI_Http::request( $path, $query ) );
		} catch ( \Throwable $e ) {
			Yuzu_AI_Plugin::log( $e );
			$response = Response::json(
				500,
				array(
					'ok'      => false,
					'error'   => 'server_error',
					'message' => __( 'Something went wrong on the server. Try again.', 'yuzu-ai' ),
				)
			)->withHeader( 'Cache-Control', 'no-store' );
		}
		Yuzu_AI_Http::send( $response );
	}

	/**
	 * The admin API with WordPress login.
	 */
	public static function admin_api(): AdminApi {
		$auth = new CallbackAuth(
			static function ( Request $r ): ?string {
				if ( ! self::can() ) {
					return null;
				}
				$user = wp_get_current_user();
				return '' !== (string) $user->display_name ? (string) $user->display_name : (string) $user->user_login;
			},
			static function ( Request $r ): ?string {
				return wp_create_nonce( self::NONCE );
			},
			static function ( Request $r ): bool {
				$token = $r->header( 'x-yuzu-csrf' );
				return is_string( $token ) && '' !== $token && false !== wp_verify_nonce( $token, self::NONCE );
			}
		);
		return Yuzu_AI_Plugin::yuzu()->admin(
			array(
				'auth'       => $auth,
				'public_api' => Yuzu_AI_Public::api_base(),
				'path'       => '/',
				'crawler'    => Yuzu_AI_Cron::crawler_options(),
				'assets_dir' => yuzu_ai_core_dir() . '/resources/admin',
			)
		);
	}

	/**
	 * The panel's HTML shell. Built here rather than by the core so that it can be framed by
	 * wp-admin (frame-ancestors 'self') and load admin.js / admin.css / fonts as static files of
	 * the plugin (the stylesheet finds fonts/ next to itself).
	 */
	private static function serve_shell(): void {
		if ( ! is_user_logged_in() ) {
			wp_safe_redirect( wp_login_url( admin_url( 'admin.php?page=' . self::SLUG ) ) );
			exit;
		}
		if ( ! self::can() ) {
			wp_die( esc_html__( 'Sorry, you are not allowed to access this page.', 'yuzu-ai' ), 403 );
		}
		$method = isset( $_SERVER['REQUEST_METHOD'] ) ? strtoupper( sanitize_text_field( wp_unslash( $_SERVER['REQUEST_METHOD'] ) ) ) : 'GET';

		$dir    = yuzu_ai_core_dir() . '/resources/admin/';
		$static = 0 === strpos( wp_normalize_path( $dir ), wp_normalize_path( YUZU_AI_DIR ) );
		$ver    = static function ( string $file ) use ( $dir ): string {
			$full = $dir . $file;
			return is_file( $full ) ? substr( md5( YUZU_AI_VERSION . '|' . filemtime( $full ) . '|' . filesize( $full ) ), 0, 12 ) : '0';
		};
		if ( $static ) {
			$base = plugins_url( 'core/resources/admin/', YUZU_AI_FILE );
			$css  = $base . 'admin.css?v=' . $ver( 'admin.css' );
			$js   = $base . 'admin.js?v=' . $ver( 'admin.js' );
		} else {
			// Development checkout (core outside the plugin folder): the core serves the files.
			$css = self::panel_url( '/admin.css' ) . '&v=' . $ver( 'admin.css' );
			$js  = self::panel_url( '/admin.js' ) . '&v=' . $ver( 'admin.js' );
		}

		$config = array(
			'api'        => self::panel_url( '/api/' ),
			'public_api' => Yuzu_AI_Public::api_base(),
			'auth'       => 'host',
			'version'    => Yuzu::VERSION,
		);
		$json   = (string) wp_json_encode( $config, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT );
		$lang   = substr( (string) get_user_locale(), 0, 2 ) === 'ar' ? 'ar' : 'en';

		// The panel's stylesheet and script go through WordPress's script and style registry and are
		// printed with it; only these two handles, nothing else WordPress has queued. The config is
		// a data attribute, so the document has no inline script (its CSP allows none).
		wp_register_style( 'yuzu-ai-panel', $css, array(), null ); // phpcs:ignore WordPress.WP.EnqueuedResourceParameters.MissingVersion -- the URL carries its own ?v= (hash of the file).
		wp_register_script( 'yuzu-ai-panel', $js, array(), null, array( 'strategy' => 'defer' ) ); // phpcs:ignore WordPress.WP.EnqueuedResourceParameters.MissingVersion -- the URL carries its own ?v= (hash of the file).

		ob_start();
		echo '<!DOCTYPE html>' . "\n"
			. '<html lang="' . esc_attr( $lang ) . '"><head><meta charset="utf-8">'
			. '<meta name="viewport" content="width=device-width, initial-scale=1">'
			. '<meta name="robots" content="noindex, nofollow">'
			. '<title>' . esc_html__( 'Yuzu AI', 'yuzu-ai' ) . '</title>';
		wp_styles()->do_items( array( 'yuzu-ai-panel' ) );
		echo '</head><body>'
			. '<div id="yuzu-admin" data-config="' . esc_attr( $json ) . '"></div>';
		wp_scripts()->do_items( array( 'yuzu-ai-panel' ) );
		echo '</body></html>';
		$html = (string) ob_get_clean();

		$origins = array();
		foreach ( array( plugins_url( '/', YUZU_AI_FILE ), Yuzu_AI_Public::api_base() ) as $url ) {
			$o = self::origin( $url );
			if ( null !== $o && self::origin( admin_url() ) !== $o ) {
				$origins[ $o ] = true;
			}
		}
		$extra = '' !== implode( ' ', array_keys( $origins ) ) ? ' ' . implode( ' ', array_keys( $origins ) ) : '';
		$csp   = "default-src 'none'; script-src 'self'$extra; style-src 'self' 'unsafe-inline'$extra; connect-src 'self'$extra; "
			. "img-src 'self' data:; font-src 'self'$extra; frame-ancestors 'self'; base-uri 'none'; form-action 'self'";

		Yuzu_AI_Http::send(
			new Response(
				200,
				array(
					'Content-Type'            => 'text/html; charset=utf-8',
					'Content-Security-Policy' => $csp,
					'X-Frame-Options'         => 'SAMEORIGIN',
					'Referrer-Policy'         => 'same-origin',
					'Cache-Control'           => 'no-store',
					'X-Content-Type-Options'  => 'nosniff',
					'X-Robots-Tag'            => 'noindex',
				),
				'HEAD' === $method ? '' : $html
			)
		);
	}

	/**
	 * Scheme://host[:port] of a URL, or null.
	 *
	 * @param string $url URL.
	 */
	private static function origin( string $url ): ?string {
		$p = wp_parse_url( $url );
		if ( empty( $p['scheme'] ) || empty( $p['host'] ) ) {
			return null;
		}
		return strtolower( $p['scheme'] . '://' . $p['host'] ) . ( isset( $p['port'] ) ? ':' . (int) $p['port'] : '' );
	}

	// ------------------------------------------------------------------ plugin settings page

	/**
	 * The plugin's own options (the assistant's settings are in the panel).
	 */
	public static function register_settings(): void {
		$bool = static function ( $v ) {
			return ! empty( $v ) && '0' !== $v ? '1' : '0';
		};
		register_setting(
			'yuzu_ai_options',
			Yuzu_AI_Plugin::DELETE_DATA_OPTION,
			array(
				'type'              => 'string',
				'sanitize_callback' => $bool,
				'default'           => '0',
			)
		);
		register_setting(
			'yuzu_ai_options',
			Yuzu_AI_Plugin::WEEKLY_CRAWL_OPTION,
			array(
				'type'              => 'string',
				'sanitize_callback' => $bool,
				'default'           => '1',
			)
		);
	}

	/**
	 * Plugin settings: delete data on uninstall, weekly crawl, product sync, where data lives.
	 */
	public static function render_options_page(): void {
		if ( ! self::can() ) {
			wp_die( esc_html__( 'Sorry, you are not allowed to access this page.', 'yuzu-ai' ), 403 );
		}
		$yuzu  = Yuzu_AI_Plugin::try_yuzu();
		$stats = null;
		if ( null !== $yuzu ) {
			try {
				$stats = $yuzu->index()->stats();
			} catch ( \Throwable $e ) {
				Yuzu_AI_Plugin::log( $e );
			}
		}
		$sync = Yuzu_AI_WooCommerce::status();
		?>
		<div class="wrap">
			<h1><?php esc_html_e( 'Yuzu AI plugin settings', 'yuzu-ai' ); ?></h1>
			<p>
				<?php esc_html_e( 'The assistant itself (AI keys, texts, knowledge, leads) is set up in the panel.', 'yuzu-ai' ); ?>
				<a class="button button-primary" href="<?php echo esc_url( admin_url( 'admin.php?page=' . self::SLUG ) ); ?>"><?php esc_html_e( 'Open the Yuzu panel', 'yuzu-ai' ); ?></a>
			</p>

			<form method="post" action="options.php">
				<?php settings_fields( 'yuzu_ai_options' ); ?>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row"><?php esc_html_e( 'Site crawl', 'yuzu-ai' ); ?></th>
						<td>
							<label><input type="checkbox" name="<?php echo esc_attr( Yuzu_AI_Plugin::WEEKLY_CRAWL_OPTION ); ?>" value="1" <?php checked( '1', get_option( Yuzu_AI_Plugin::WEEKLY_CRAWL_OPTION, '1' ) ); ?>>
							<?php esc_html_e( 'Read the site again every week, so answers follow new and changed pages', 'yuzu-ai' ); ?></label>
							<p class="description"><?php esc_html_e( 'Runs with WP-Cron in short steps. You can also start a crawl any time in the panel (Knowledge → Pages).', 'yuzu-ai' ); ?></p>
						</td>
					</tr>
					<tr>
						<th scope="row"><?php esc_html_e( 'When the plugin is deleted', 'yuzu-ai' ); ?></th>
						<td>
							<label><input type="checkbox" name="<?php echo esc_attr( Yuzu_AI_Plugin::DELETE_DATA_OPTION ); ?>" value="1" <?php checked( '1', get_option( Yuzu_AI_Plugin::DELETE_DATA_OPTION, '0' ) ); ?>>
							<?php esc_html_e( 'Also delete all Yuzu data: settings, saved AI keys, chats, leads and the search index', 'yuzu-ai' ); ?></label>
							<p class="description"><?php esc_html_e( 'Off: deleting the plugin keeps the data, so you can install it again without losing anything.', 'yuzu-ai' ); ?></p>
						</td>
					</tr>
				</table>
				<?php submit_button(); ?>
			</form>

			<?php if ( Yuzu_AI_WooCommerce::active() ) : ?>
				<h2><?php esc_html_e( 'WooCommerce products', 'yuzu-ai' ); ?></h2>
				<p>
					<?php
					if ( 'running' === $sync['state'] ) {
						/* translators: %d: number of products indexed so far. */
						echo esc_html( sprintf( __( 'Updating the product index… %d products so far.', 'yuzu-ai' ), (int) $sync['indexed'] ) );
					} elseif ( ! empty( $sync['finished'] ) ) {
						/* translators: 1: number of products, 2: date and time. */
						echo esc_html( sprintf( __( '%1$d products indexed, last full update %2$s.', 'yuzu-ai' ), (int) $sync['indexed'], wp_date( get_option( 'date_format' ) . ' ' . get_option( 'time_format' ), (int) $sync['finished'] ) ) );
					} else {
						esc_html_e( 'Products have not been indexed yet.', 'yuzu-ai' );
					}
					?>
				</p>
				<p class="description"><?php esc_html_e( 'Published products the shop shows (not hidden, private or password-protected) are kept in the assistant’s search index: price, sale price, stock, categories, attributes and descriptions. Changes are picked up when a product is saved.', 'yuzu-ai' ); ?></p>
				<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
					<input type="hidden" name="action" value="yuzu_ai_sync_products">
					<?php wp_nonce_field( 'yuzu_ai_sync_products' ); ?>
					<?php submit_button( __( 'Sync products now', 'yuzu-ai' ), 'secondary', 'submit', false ); ?>
				</form>
			<?php endif; ?>

			<h2><?php esc_html_e( 'Where Yuzu keeps its data', 'yuzu-ai' ); ?></h2>
			<table class="widefat striped" style="max-width:900px">
				<tbody>
					<tr><th><?php esc_html_e( 'Database tables', 'yuzu-ai' ); ?></th><td><code><?php echo esc_html( Yuzu_AI_Plugin::table_prefix() ); ?>*</code> <?php esc_html_e( 'in this site’s WordPress database', 'yuzu-ai' ); ?></td></tr>
					<tr><th><?php esc_html_e( 'Encryption secret', 'yuzu-ai' ); ?></th><td>
						<?php
						if ( 'constant' === Yuzu_AI_Plugin::secret_source() ) {
							esc_html_e( 'YUZU_SECRET in wp-config.php', 'yuzu-ai' );
						} else {
							esc_html_e( 'Stored in the WordPress options table (yuzu_ai_secret). For extra safety, copy it into wp-config.php as YUZU_SECRET — see the installation guide.', 'yuzu-ai' );
						}
						?>
					</td></tr>
					<tr><th><?php esc_html_e( 'Chat API', 'yuzu-ai' ); ?></th><td><code><?php echo esc_html( Yuzu_AI_Public::api_base() ); ?></code></td></tr>
					<?php if ( is_array( $stats ) ) : ?>
						<tr><th><?php esc_html_e( 'Search index', 'yuzu-ai' ); ?></th><td>
							<?php
							/* translators: 1: number of pages, 2: number of passages. */
							echo esc_html( sprintf( __( '%1$d pages and products, %2$d passages', 'yuzu-ai' ), (int) $stats['documents'], (int) $stats['chunks'] ) );
							?>
						</td></tr>
					<?php endif; ?>
					<tr><th><?php esc_html_e( 'Scheduled jobs', 'yuzu-ai' ); ?></th><td>
						<?php
						foreach ( Yuzu_AI_Cron::next_runs() as $label => $time ) {
							echo esc_html( $label ) . ': ' . esc_html( $time ? wp_date( get_option( 'date_format' ) . ' ' . get_option( 'time_format' ), $time ) : __( 'not scheduled', 'yuzu-ai' ) ) . '<br>';
						}
						?>
					</td></tr>
				</tbody>
			</table>
		</div>
		<?php
	}

	/**
	 * "Sync products now".
	 */
	public static function post_sync_products(): void {
		if ( ! self::can() ) {
			wp_die( esc_html__( 'Sorry, you are not allowed to do that.', 'yuzu-ai' ), 403 );
		}
		check_admin_referer( 'yuzu_ai_sync_products' );
		Yuzu_AI_WooCommerce::start_full_sync();
		wp_safe_redirect( add_query_arg( 'yuzu_ai_notice', 'sync', admin_url( 'admin.php?page=' . self::OPTIONS_SLUG ) ) );
		exit;
	}

	/**
	 * Notices: after activation, after "Sync products now", and a secret mismatch warning.
	 */
	public static function notices(): void {
		if ( ! self::can() ) {
			return;
		}
		$screen = function_exists( 'get_current_screen' ) ? get_current_screen() : null;
		if ( get_transient( 'yuzu_ai_activated' ) && $screen && 'plugins' === $screen->id ) {
			delete_transient( 'yuzu_ai_activated' );
			echo '<div class="notice notice-success is-dismissible"><p>'
				. esc_html__( 'Yuzu AI is installed. Open the panel to paste a free AI key and switch the assistant on.', 'yuzu-ai' )
				. ' <a class="button button-primary" href="' . esc_url( admin_url( 'admin.php?page=' . self::SLUG ) ) . '">' . esc_html__( 'Open Yuzu AI', 'yuzu-ai' ) . '</a></p></div>';
		}
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended -- only selects a message, on the plugin's own settings page.
		if ( $screen && 'yuzu-ai_page_' . self::OPTIONS_SLUG === $screen->id && isset( $_GET['yuzu_ai_notice'] ) && 'sync' === sanitize_key( wp_unslash( $_GET['yuzu_ai_notice'] ) ) ) {
			echo '<div class="notice notice-success is-dismissible"><p>' . esc_html__( 'Product sync started. It runs in the background in small batches.', 'yuzu-ai' ) . '</p></div>';
		}
		if ( $screen && in_array( $screen->id, array( 'yuzu-ai_page_' . self::OPTIONS_SLUG, 'plugins' ), true ) && 'constant' === Yuzu_AI_Plugin::secret_source() ) {
			$stored = get_option( Yuzu_AI_Plugin::SECRET_OPTION );
			if ( is_string( $stored ) && '' !== $stored && ! hash_equals( $stored, (string) YUZU_SECRET ) ) {
				echo '<div class="notice notice-warning"><p>' . esc_html__( 'Yuzu AI: YUZU_SECRET in wp-config.php differs from the secret the plugin created before. Saved AI keys and leads encrypted with the old secret can no longer be read. Use the old value (option yuzu_ai_secret) as YUZU_SECRET, or paste the keys again.', 'yuzu-ai' ) . '</p></div>';
			}
		}
	}

	// ------------------------------------------------------------------ dashboard and plugin list

	/**
	 * Dashboard widget with new leads.
	 */
	public static function dashboard_setup(): void {
		if ( self::can() ) {
			wp_add_dashboard_widget( 'yuzu_ai_leads', __( 'Yuzu AI', 'yuzu-ai' ), array( __CLASS__, 'dashboard_widget' ) );
		}
	}

	/**
	 * New leads count and links.
	 */
	public static function dashboard_widget(): void {
		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		$new  = null;
		$chats = null;
		if ( null !== $yuzu ) {
			try {
				$new   = (int) $yuzu->leads()->list( 0, 1, '', 'new' )['total'];
				$chats = (int) $yuzu->store()->conversationsSince( gmdate( 'Y-m-d H:i:s', time() - 7 * DAY_IN_SECONDS ) );
			} catch ( \Throwable $e ) {
				Yuzu_AI_Plugin::log( $e );
			}
		}
		if ( null === $new ) {
			echo '<p>' . esc_html__( 'Yuzu AI could not read its data. Check the PHP error log.', 'yuzu-ai' ) . '</p>';
			return;
		}
		echo '<p>';
		/* translators: %d: number of new leads. */
		echo esc_html( sprintf( _n( '%d new lead', '%d new leads', $new, 'yuzu-ai' ), $new ) );
		echo ' · ';
		/* translators: %d: number of chats. */
		echo esc_html( sprintf( _n( '%d chat in the last 7 days', '%d chats in the last 7 days', (int) $chats, 'yuzu-ai' ), (int) $chats ) );
		echo '</p><p><a class="button" href="' . esc_url( admin_url( 'admin.php?page=' . self::SLUG ) . '#/leads' ) . '">' . esc_html__( 'Open leads', 'yuzu-ai' ) . '</a></p>';
	}

	/**
	 * "Open panel" and "Settings" on the Plugins screen.
	 *
	 * @param array $links Links.
	 */
	public static function action_links( $links ) {
		array_unshift(
			$links,
			'<a href="' . esc_url( admin_url( 'admin.php?page=' . self::SLUG ) ) . '">' . esc_html__( 'Open panel', 'yuzu-ai' ) . '</a>',
			'<a href="' . esc_url( admin_url( 'admin.php?page=' . self::OPTIONS_SLUG ) ) . '">' . esc_html__( 'Settings', 'yuzu-ai' ) . '</a>'
		);
		return $links;
	}

	/**
	 * Docs and support links in the plugin row.
	 *
	 * @param array  $meta Row meta.
	 * @param string $file Plugin file.
	 */
	public static function row_meta( $meta, $file ) {
		if ( plugin_basename( YUZU_AI_FILE ) !== $file ) {
			return $meta;
		}
		$meta[] = '<a href="https://muhammadikram.dev/ai" target="_blank" rel="noopener">' . esc_html__( 'Documentation', 'yuzu-ai' ) . '</a>';
		$meta[] = '<a href="https://wordpress.org/support/plugin/yuzu-ai/" target="_blank" rel="noopener">' . esc_html__( 'Support', 'yuzu-ai' ) . '</a>';
		return $meta;
	}
}

<?php
/**
 * The plugin's core: builds the Yuzu engine on top of the WordPress database,
 * keeps its tables up to date and wires up the other parts.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Store\WpdbDriver;
use Yuzu\Support\Crypto;
use Yuzu\Yuzu;

/**
 * Plugin bootstrap and the shared Yuzu instance.
 */
final class Yuzu_AI_Plugin {

	/** Option: "<plugin version>/<schema version>" the tables were last migrated for. */
	const DB_VERSION_OPTION = 'yuzu_ai_db_version';

	/** Option: the install secret (when YUZU_SECRET is not defined in wp-config.php). */
	const SECRET_OPTION = 'yuzu_ai_secret';

	/** Option: WordPress defaults were copied into the Yuzu settings once. */
	const SEEDED_OPTION = 'yuzu_ai_seeded';

	/** Option: delete tables and options when the plugin is deleted. */
	const DELETE_DATA_OPTION = 'yuzu_ai_delete_data';

	/** Option: re-crawl the site every week. */
	const WEEKLY_CRAWL_OPTION = 'yuzu_ai_weekly_crawl';

	/** The Yuzu tables (Schema), children first: used by uninstall. */
	const TABLES = array( 'feedback', 'terms', 'chunks', 'documents', 'crawl_queue', 'leads', 'messages', 'conversations', 'ai_holds', 'ai_costs', 'ai_budget', 'ai_usage', 'state', 'facts', 'settings', 'meta' );

	/** @var Yuzu|null */
	private static $yuzu = null;

	/** @var Database|null */
	private static $db = null;

	/**
	 * Registers all hooks. Called once from the main plugin file.
	 */
	public static function boot(): void {
		add_action( 'init', array( __CLASS__, 'maybe_upgrade' ), 5 );
		add_action( 'activated_plugin', array( __CLASS__, 'on_plugin_activated' ) );
		add_action( 'deactivated_plugin', array( __CLASS__, 'on_plugin_deactivated' ) );
		add_action(
			'before_woocommerce_init',
			static function () {
				if ( class_exists( '\Automattic\WooCommerce\Utilities\FeaturesUtil' ) ) {
					\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', YUZU_AI_FILE, true );
				}
			}
		);
		// Keep the saved site name / address / description in step when the owner changes them in WordPress.
		add_action( 'update_option_blogname', array( __CLASS__, 'sync_site_option' ), 10, 3 );
		add_action( 'update_option_blogdescription', array( __CLASS__, 'sync_site_option' ), 10, 3 );
		add_action( 'update_option_home', array( __CLASS__, 'sync_site_option' ), 10, 3 );

		Yuzu_AI_Public::boot();
		Yuzu_AI_Admin::boot();
		Yuzu_AI_WooCommerce::boot();
		Yuzu_AI_Privacy::boot();
		Yuzu_AI_Cron::boot();
	}

	// ------------------------------------------------------------------ the engine

	/**
	 * The Yuzu engine for this site (built once per request).
	 *
	 * @throws \Throwable When the database can't be reached; callers catch and log.
	 */
	public static function yuzu(): Yuzu {
		if ( null === self::$yuzu ) {
			/**
			 * Host configuration passed to Yuzu in code. Paths set here show as read-only
			 * ("Set in your site's config") in the panel. Empty by default: the owner edits
			 * everything in the panel.
			 *
			 * @param array $config e.g. array( 'allowed_origins' => array( 'https://shop.example.ae' ) )
			 */
			$config = (array) apply_filters( 'yuzu_ai_config', array() );

			/**
			 * API keys passed in code, e.g. array( 'groq' => array( 'key' => GROQ_KEY ) ).
			 * Environment variables (YUZU_GROQ_KEY, ...) work without this filter.
			 *
			 * @param array $keys provider => fields
			 */
			$keys = (array) apply_filters( 'yuzu_ai_keys', array() );

			// On a network, a site admin must not point the crawler at another address
			// (an internal IP, say): site.url is locked to this site's home URL.
			$lock_url = self::lock_site_url();
			if ( $lock_url ) {
				$site = isset( $config['site'] ) && is_array( $config['site'] ) ? $config['site'] : array();
				if ( ! isset( $site['url'] ) ) {
					$site['url'] = untrailingslashit( home_url() );
				}
				$config['site'] = $site;
			}

			$options = array(
				'secret'   => self::secret(),
				'database' => self::database(),
				'config'   => $config,
				'keys'     => $keys,
				'dev'      => self::dev(),
				'mailer'   => array( __CLASS__, 'send_mail' ),
				// AI providers, the crawler and webhooks go through the WordPress HTTP API.
				'transport' => new Yuzu_AI_Transport(),
				'on_lead'  => static function ( array $lead ) {
					/**
					 * A visitor left their details in the chat. $lead is decrypted: handle it with care.
					 *
					 * @param array $lead id, name, phone, email, message, fields, page, lang, ref, ...
					 */
					do_action( 'yuzu_ai_new_lead', $lead );
				},
			);
			// The visitor's country (Gemini free-tier routing) from the yuzu_ai_visitor_country filter,
			// when a callback is hooked on it. Yuzu_AI_Http::request() also puts it on each Request.
			$country = Yuzu_AI_Http::country_option();
			if ( null !== $country ) {
				$options['country'] = $country;
			}
			self::$yuzu = new Yuzu( $options );

			// A value saved in the panel would win over the host config: drop it once.
			if ( $lock_url ) {
				try {
					$saved = self::$yuzu->store()->setting( 'site.url' );
				} catch ( \Throwable $e ) {
					$saved = null; // Tables not installed yet.
				}
				if ( null !== $saved ) {
					self::$yuzu->store()->deleteSetting( 'site.url' );
					self::$yuzu = new Yuzu( $options );
				}
			}
		}
		return self::$yuzu;
	}

	/**
	 * True when site.url is locked to home_url(): on multisite by default, where site admins
	 * (manage_options) are not trusted with the whole server. Change it in code only.
	 */
	public static function lock_site_url(): bool {
		/**
		 * Whether site.url follows home_url() and can't be changed in the Yuzu panel.
		 *
		 * @param bool $lock true on multisite
		 */
		return (bool) apply_filters( 'yuzu_ai_lock_site_url', is_multisite() );
	}

	/**
	 * The Yuzu engine, or null (logged) when it can't start, for front-end paths that must not break the page.
	 */
	public static function try_yuzu(): ?Yuzu {
		try {
			return self::yuzu();
		} catch ( \Throwable $e ) {
			self::log( $e );
			return null;
		}
	}

	/**
	 * Development mode (test replies without AI keys, requests without Origin): only with
	 * define( 'YUZU_DEV', true ) and WP_DEBUG on. Never on a live site.
	 */
	public static function dev(): bool {
		return defined( 'YUZU_DEV' ) && YUZU_DEV && defined( 'WP_DEBUG' ) && WP_DEBUG;
	}

	/**
	 * The install secret: the YUZU_SECRET constant (wp-config.php) if set, else a random value
	 * created once and kept in wp_options (not autoloaded). It encrypts API keys and leads, so
	 * it must never change once data exists.
	 */
	public static function secret(): string {
		if ( defined( 'YUZU_SECRET' ) && is_string( YUZU_SECRET ) && strlen( YUZU_SECRET ) >= 32 ) {
			return YUZU_SECRET;
		}
		$secret = get_option( self::SECRET_OPTION );
		if ( is_string( $secret ) && strlen( $secret ) >= 32 ) {
			return $secret;
		}
		$secret = Crypto::generateSecret();
		if ( ! add_option( self::SECRET_OPTION, $secret, '', false ) ) {
			// Another request created it a moment ago: use that one.
			wp_cache_delete( self::SECRET_OPTION, 'options' );
			$existing = get_option( self::SECRET_OPTION );
			if ( is_string( $existing ) && strlen( $existing ) >= 32 ) {
				return $existing;
			}
			update_option( self::SECRET_OPTION, $secret, false );
		}
		return $secret;
	}

	/** Where the secret comes from: 'constant' or 'option'. */
	public static function secret_source(): string {
		return defined( 'YUZU_SECRET' ) && is_string( YUZU_SECRET ) && strlen( YUZU_SECRET ) >= 32 ? 'constant' : 'option';
	}

	/** The table prefix for Yuzu's tables, e.g. "wp_yuzu_" (per site on multisite). */
	public static function table_prefix(): string {
		global $wpdb;
		return $wpdb->prefix . 'yuzu_';
	}

	/**
	 * Yuzu's database access: WordPress's own $wpdb connection (no connection of its own), with the
	 * same table names as before ($wpdb->prefix . 'yuzu_').
	 */
	public static function database(): Database {
		global $wpdb;
		if ( null === self::$db ) {
			self::$db = new Database( new WpdbDriver( $wpdb ), self::table_prefix() );
		}
		return self::$db;
	}

	// ------------------------------------------------------------------ install and upgrade

	/**
	 * Activation: tables, defaults, schedules. On multisite network activation each site
	 * installs itself on its first request (maybe_upgrade).
	 */
	public static function activate(): void {
		try {
			self::install();
		} catch ( \Throwable $e ) {
			self::log( $e );
			// A readable message instead of "Plugin could not be activated because it triggered a fatal error".
			wp_die(
				esc_html__( 'Yuzu AI could not create its database tables. Check that the database user may CREATE and ALTER tables, then try again.', 'yuzu-ai' ) . '<br><br><code>' . esc_html( $e->getMessage() ) . '</code>',
				esc_html__( 'Yuzu AI', 'yuzu-ai' ),
				array( 'back_link' => true )
			);
		}
		if ( Yuzu_AI_WooCommerce::active() ) {
			Yuzu_AI_Store_Facts::rebuild(); // logs its own errors
		}
		set_transient( 'yuzu_ai_activated', 1, 300 );
	}

	/**
	 * Deactivation: stop scheduled jobs. Data stays until the plugin is deleted.
	 */
	public static function deactivate(): void {
		Yuzu_AI_Cron::unschedule_all();
		Yuzu_AI_WooCommerce::unschedule_all();
		Yuzu_AI_Store_Facts::unschedule();
	}

	/**
	 * Creates or upgrades the tables, saves the first defaults and schedules the jobs.
	 */
	public static function install(): void {
		$yuzu = self::yuzu();
		$yuzu->install();
		self::seed_defaults();
		self::branding_opt_in();
		update_option( self::DB_VERSION_OPTION, self::db_version(), true );
		if ( false === get_option( self::WEEKLY_CRAWL_OPTION ) ) {
			add_option( self::WEEKLY_CRAWL_OPTION, '1', '', true );
		}
		if ( false === get_option( self::DELETE_DATA_OPTION ) ) {
			add_option( self::DELETE_DATA_OPTION, '0', '', false );
		}
		Yuzu_AI_Cron::schedule();
		if ( Yuzu_AI_WooCommerce::active() ) {
			Yuzu_AI_WooCommerce::start_full_sync();
			Yuzu_AI_Store_Facts::queue();
		}
	}

	/** The version the tables should be at. */
	public static function db_version(): string {
		return YUZU_AI_VERSION . '/' . Schema::VERSION;
	}

	/**
	 * Runs the migrations after an update (the activation hook doesn't fire on updates),
	 * and on each site of a network the first time. One cheap autoloaded option read per request.
	 */
	public static function maybe_upgrade(): void {
		if ( get_option( self::DB_VERSION_OPTION ) === self::db_version() ) {
			return;
		}
		if ( get_transient( 'yuzu_ai_upgrading' ) ) {
			return;
		}
		set_transient( 'yuzu_ai_upgrading', 1, 60 );
		try {
			self::install();
		} catch ( \Throwable $e ) {
			self::log( $e );
		}
		delete_transient( 'yuzu_ai_upgrading' );
	}

	/**
	 * When WooCommerce is activated after Yuzu, index its products and store facts.
	 *
	 * @param string $plugin Plugin basename.
	 */
	public static function on_plugin_activated( $plugin ): void {
		if ( 'woocommerce/woocommerce.php' === $plugin && get_option( self::DB_VERSION_OPTION ) ) {
			wp_schedule_single_event( time() + 10, Yuzu_AI_WooCommerce::START_HOOK );
			Yuzu_AI_Store_Facts::queue();
		}
	}

	/**
	 * When WooCommerce is deactivated, the next rebuild removes the store facts (it finds WooCommerce off).
	 *
	 * @param string $plugin Plugin basename.
	 */
	public static function on_plugin_deactivated( $plugin ): void {
		if ( 'woocommerce/woocommerce.php' === $plugin && get_option( self::DB_VERSION_OPTION ) ) {
			Yuzu_AI_Store_Facts::queue();
		}
	}

	/**
	 * The WordPress values Yuzu starts from. They are saved once, as ordinary panel settings,
	 * so the owner can change them in the Yuzu panel (values passed as host config would be
	 * locked there).
	 *
	 * @return array<string, mixed> dotted setting path => value
	 */
	public static function wordpress_defaults(): array {
		$values = array(
			'site.name' => self::clip( wp_specialchars_decode( (string) get_bloginfo( 'name' ), ENT_QUOTES ), 80 ),
			'site.url'  => untrailingslashit( home_url() ),
			// WordPress.org guideline 10: "Powered by Yuzu AI" is shown only when the owner turns it on.
			'assistant.branding' => false,
		);
		$description = trim( wp_specialchars_decode( (string) get_bloginfo( 'description' ), ENT_QUOTES ) );
		if ( '' !== $description && 'Just another WordPress site' !== $description ) {
			$values['site.description'] = self::clip( $description, 500 );
		}
		foreach ( array( 'contact', 'contact-us', 'contact_us' ) as $slug ) {
			$page = get_page_by_path( $slug );
			if ( $page instanceof WP_Post && 'publish' === $page->post_status && '' === (string) $page->post_password ) {
				$values['assistant.contact_url'] = (string) get_permalink( $page );
				break;
			}
		}
		$email = (string) get_option( 'admin_email' );
		if ( is_email( $email ) ) {
			$values['leads.notify_email'] = $email;
		}
		$policy = function_exists( 'get_privacy_policy_url' ) ? (string) get_privacy_policy_url() : '';
		if ( '' !== $policy ) {
			$values['privacy.policy_url'] = $policy;
		}
		if ( Yuzu_AI_WooCommerce::active() ) {
			if ( self::pack_unchosen() ) {
				// The e-commerce pack brings its own topics, rules, starters and lead form.
				$values['pack'] = 'ecommerce';
			} else {
				$values['assistant.topics'] = 'its products, prices, stock, delivery and how to order';
			}
		}
		/**
		 * The values saved into the Yuzu settings on first activation (the owner can edit them later).
		 *
		 * @param array $values dotted path => value
		 */
		return (array) apply_filters( 'yuzu_ai_initial_settings', $values );
	}

	/**
	 * True when no business-type pack was chosen yet: none saved in the panel, none set in the
	 * host config (yuzu_ai_config), and the engine's pack is still the default one.
	 */
	public static function pack_unchosen(): bool {
		$yuzu = self::try_yuzu();
		if ( null === $yuzu ) {
			return false;
		}
		try {
			return null === $yuzu->store()->setting( 'pack' )
				&& ! $yuzu->settings()->hostSets( 'pack' )
				&& 'general' === (string) $yuzu->settings()->get( 'pack', 'general' )
				&& $yuzu->packs()->has( 'ecommerce' );
		} catch ( \Throwable $e ) {
			return false; // tables not installed yet
		}
	}

	/**
	 * Saves the WordPress defaults once; never overwrites what the owner saved.
	 */
	public static function seed_defaults(): void {
		if ( get_option( self::SEEDED_OPTION ) ) {
			return;
		}
		$yuzu  = self::yuzu();
		$store = $yuzu->store();
		foreach ( self::wordpress_defaults() as $path => $value ) {
			if ( null === $store->setting( $path ) && ! $yuzu->settings()->hostSets( $path ) ) {
				$yuzu->settings()->save( $path, $value );
			}
		}
		update_option( self::SEEDED_OPTION, gmdate( 'c' ), false );
	}

	/**
	 * WordPress.org guideline 10: the "Powered by Yuzu AI" line shows only when the owner turns it
	 * on. The core's own default is on (other hosts), so on WordPress an explicit "off" is saved
	 * whenever the owner has not chosen yet. Runs on every install and upgrade, so sites set up
	 * by an earlier version, before this setting was seeded, get it too. A value the owner saved
	 * in the panel, or one set in code through yuzu_ai_config, is left alone.
	 */
	public static function branding_opt_in(): void {
		$yuzu = self::yuzu();
		if ( null === $yuzu->store()->setting( 'assistant.branding' ) && ! $yuzu->settings()->hostSets( 'assistant.branding' ) ) {
			$yuzu->settings()->save( 'assistant.branding', false );
		}
	}

	/**
	 * The owner changed the site title, tagline or address in WordPress: follow it, unless the
	 * Yuzu setting was changed in the panel in the meantime.
	 *
	 * @param mixed  $old    Old value.
	 * @param mixed  $value  New value.
	 * @param string $option Option name.
	 */
	public static function sync_site_option( $old, $value, $option ): void {
		$map  = array(
			'blogname'        => 'site.name',
			'blogdescription' => 'site.description',
			'home'            => 'site.url',
		);
		$path = $map[ $option ] ?? null;
		if ( null === $path || ! get_option( self::SEEDED_OPTION ) ) {
			return;
		}
		$yuzu = self::try_yuzu();
		if ( null === $yuzu || $yuzu->settings()->hostSets( $path ) ) {
			return;
		}
		$norm    = static function ( $v ) use ( $path ) {
			$v = trim( wp_specialchars_decode( (string) $v, ENT_QUOTES ) );
			return 'site.url' === $path ? untrailingslashit( $v ) : $v;
		};
		$current = (string) $yuzu->settings()->get( $path, '' );
		if ( $current === $norm( $old ) || '' === $current ) {
			try {
				$yuzu->settings()->save( $path, self::clip( $norm( $value ), 'site.name' === $path ? 80 : 500 ) );
			} catch ( \Throwable $e ) {
				self::log( $e );
			}
		}
	}

	// ------------------------------------------------------------------ helpers

	/**
	 * Lead e-mails through wp_mail(), so SMTP plugins work.
	 *
	 * @param string               $to      Recipient.
	 * @param string               $subject Subject.
	 * @param string               $body    Plain-text body.
	 * @param array<string,string> $headers Header name => value.
	 */
	public static function send_mail( string $to, string $subject, string $body, array $headers ): bool {
		$lines = array();
		foreach ( $headers as $name => $value ) {
			if ( '' !== (string) $value && ! preg_match( '/[\r\n]/', $name . $value ) ) {
				$lines[] = $name . ': ' . $value;
			}
		}
		return (bool) wp_mail( $to, $subject, $body, $lines );
	}

	/**
	 * Logs an error without personal data or keys (the core never puts them in messages).
	 *
	 * @param \Throwable $e The error.
	 */
	public static function log( \Throwable $e ): void {
		// phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log
		error_log( 'Yuzu AI: ' . get_class( $e ) . ': ' . $e->getMessage() . ' in ' . basename( $e->getFile() ) . ':' . $e->getLine() );
	}

	/**
	 * Cuts a string to $max characters.
	 *
	 * @param string $s   Text.
	 * @param int    $max Length.
	 */
	public static function clip( string $s, int $max ): string {
		return function_exists( 'mb_substr' ) ? mb_substr( $s, 0, $max ) : substr( $s, 0, $max );
	}
}

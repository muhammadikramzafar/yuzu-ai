<?php
/**
 * Scheduled jobs (WP-Cron): daily cleanup (and WooCommerce store facts rebuild) and the weekly site crawl.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

use Yuzu\Crawl\Crawler;
use Yuzu\Crawl\Url;
use Yuzu\Store\Database;
use Yuzu\Yuzu;

/**
 * WP-Cron jobs.
 */
final class Yuzu_AI_Cron {

	const CLEANUP_HOOK    = 'yuzu_ai_daily_cleanup';
	const CRAWL_HOOK      = 'yuzu_ai_weekly_crawl';
	const CRAWL_STEP_HOOK = 'yuzu_ai_crawl_step';

	/** Seconds one crawl step may use (WP-Cron runs inside a normal request). */
	const STEP_SECONDS = 20.0;

	/** Pages per crawl when the owner hasn't chosen in the panel. */
	const DEFAULT_MAX_PAGES = 200;

	/**
	 * Hooks.
	 */
	public static function boot(): void {
		add_action( self::CLEANUP_HOOK, array( __CLASS__, 'cleanup' ) );
		add_action( self::CRAWL_HOOK, array( __CLASS__, 'start_crawl' ) );
		add_action( self::CRAWL_STEP_HOOK, array( __CLASS__, 'crawl_step' ) );
	}

	/**
	 * (Re)schedules the recurring jobs; safe to call often.
	 */
	public static function schedule(): void {
		if ( ! wp_next_scheduled( self::CLEANUP_HOOK ) ) {
			wp_schedule_event( time() + HOUR_IN_SECONDS, 'daily', self::CLEANUP_HOOK );
		}
		$weekly = '1' === (string) get_option( Yuzu_AI_Plugin::WEEKLY_CRAWL_OPTION, '1' );
		$next   = wp_next_scheduled( self::CRAWL_HOOK );
		if ( $weekly && ! $next ) {
			// The first crawl shortly after activation, so answers can use the site's pages right away.
			wp_schedule_event( time() + 5 * MINUTE_IN_SECONDS, 'weekly', self::CRAWL_HOOK );
		} elseif ( ! $weekly && $next ) {
			wp_clear_scheduled_hook( self::CRAWL_HOOK );
		}
	}

	/**
	 * Removes every scheduled Yuzu job (deactivation).
	 */
	public static function unschedule_all(): void {
		foreach ( array( self::CLEANUP_HOOK, self::CRAWL_HOOK, self::CRAWL_STEP_HOOK ) as $hook ) {
			wp_clear_scheduled_hook( $hook );
		}
	}

	/**
	 * When each job runs next, for the plugin settings page.
	 *
	 * @return array<string, int|false>
	 */
	public static function next_runs(): array {
		$runs = array(
			__( 'Clean-up of old chats', 'yuzu-ai' ) => wp_next_scheduled( self::CLEANUP_HOOK ),
			__( 'Site crawl', 'yuzu-ai' )            => wp_next_scheduled( self::CRAWL_HOOK ),
		);
		return $runs;
	}

	/**
	 * Daily: deletes chats, usage rows and leads past their retention, then rebuilds the
	 * WooCommerce store facts (or removes them when WooCommerce is off).
	 */
	public static function cleanup(): void {
		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		if ( null === $yuzu ) {
			return;
		}
		try {
			$yuzu->cleanup();
		} catch ( \Throwable $e ) {
			Yuzu_AI_Plugin::log( $e );
		}
		Yuzu_AI_Store_Facts::rebuild(); // logs its own errors
	}

	/**
	 * Crawler options for this site: the core's exclusions plus WooCommerce product pages,
	 * which are indexed from the database instead (exact prices and stock).
	 *
	 * @return array<string, mixed>
	 */
	public static function crawler_options(): array {
		$exclude = Crawler::DEFAULT_EXCLUDE;
		foreach ( Yuzu_AI_WooCommerce::crawl_exclude() as $pattern ) {
			$exclude[] = $pattern;
		}
		/**
		 * Options for the site crawler (exclude patterns, max_pages, delay_ms, ...).
		 *
		 * @param array $options
		 */
		// phpcs:ignore WordPressVIPMinimum.Performance.WPQueryParams.PostNotIn_exclude -- not a WP_Query: 'exclude' is the site crawler's URL-pattern list.
		return (array) apply_filters( 'yuzu_ai_crawler_options', array( 'exclude' => $exclude ) );
	}

	/**
	 * Weekly: refreshes the product index, starts a crawl (unless one from the panel is running) and steps through it.
	 */
	public static function start_crawl(): void {
		if ( Yuzu_AI_WooCommerce::active() ) {
			Yuzu_AI_WooCommerce::start_full_sync();
		}
		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		if ( null === $yuzu || '' === trim( (string) $yuzu->settings()->get( 'site.url', '' ) ) ) {
			return;
		}
		try {
			$store = $yuzu->store();
			if ( 'running' === $store->meta( 'crawl_state' ) ) {
				$last = $store->lastCrawlActivity();
				if ( null !== $last && strtotime( $last . ' UTC' ) >= time() - 10 * MINUTE_IN_SECONDS ) {
					return; // a crawl from the panel is still going
				}
			}
			$max = (int) ( $store->meta( 'admin_crawl_max_pages' ) ?? 0 );
			$crawler = $yuzu->crawler( self::crawler_options() + array( 'max_pages' => $max > 0 ? $max : self::DEFAULT_MAX_PAGES ) );
			$crawler->start();
			self::add_seeds( $yuzu, Yuzu_AI_Store_Facts::crawl_seeds() );
			update_option( 'yuzu_ai_cron_crawl', '1', false );
		} catch ( \Throwable $e ) {
			Yuzu_AI_Plugin::log( $e );
			return;
		}
		self::crawl_step();
	}

	/**
	 * Queues pages the crawl must visit even when the sitemap misses them (the shop's returns
	 * and terms pages): only this site's own, not excluded, not queued yet.
	 *
	 * @param Yuzu         $yuzu Engine.
	 * @param list<string> $urls Page addresses.
	 */
	public static function add_seeds( Yuzu $yuzu, array $urls ): void {
		$site = Url::normalize( (string) $yuzu->settings()->get( 'site.url', '' ) );
		if ( null === $site ) {
			return;
		}
		$hosts   = array( Url::host( $site ), Url::twin( Url::host( $site ) ) );
		$exclude = (array) ( self::crawler_options()['exclude'] ?? array() );
		$db      = $yuzu->store()->db();
		foreach ( $urls as $url ) {
			$norm = Url::normalize( (string) $url );
			if ( null === $norm || strlen( $norm ) > 500 || ! in_array( Url::host( $norm ), $hosts, true ) ) {
				continue;
			}
			foreach ( $exclude as $pattern ) {
				if ( @preg_match( (string) $pattern, $norm ) ) { // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged -- a bad pattern from a filter must not stop the crawl.
					continue 2;
				}
			}
			if ( null !== $db->value( 'SELECT 1 FROM {crawl_queue} WHERE url = ?', array( $norm ) ) ) {
				continue;
			}
			$db->insert(
				'crawl_queue',
				array(
					'url'        => $norm,
					'depth'      => 1,
					'source'     => 'seed',
					'status'     => 'queued',
					'attempts'   => 0,
					'error'      => null,
					'updated_at' => Database::now(),
				)
			);
		}
	}

	/**
	 * One step of a crawl started by cron; schedules the next step until done.
	 */
	public static function crawl_step(): void {
		if ( '1' !== get_option( 'yuzu_ai_cron_crawl' ) ) {
			return;
		}
		$yuzu = Yuzu_AI_Plugin::try_yuzu();
		if ( null === $yuzu ) {
			return;
		}
		try {
			$max     = (int) ( $yuzu->store()->meta( 'admin_crawl_max_pages' ) ?? 0 );
			$crawler = $yuzu->crawler( self::crawler_options() + array( 'max_pages' => $max > 0 ? $max : self::DEFAULT_MAX_PAGES ) );
			$step    = $crawler->step( self::STEP_SECONDS );
		} catch ( \Throwable $e ) {
			Yuzu_AI_Plugin::log( $e );
			delete_option( 'yuzu_ai_cron_crawl' ); // stop; the next weekly run starts afresh
			return;
		}
		if ( ! empty( $step['done'] ) ) {
			delete_option( 'yuzu_ai_cron_crawl' );
			return;
		}
		if ( ! wp_next_scheduled( self::CRAWL_STEP_HOOK ) ) {
			wp_schedule_single_event( time() + 30, self::CRAWL_STEP_HOOK );
		}
	}
}

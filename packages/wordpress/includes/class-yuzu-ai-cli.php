<?php
/**
 * WP-CLI: `wp yuzu status|install|sync-products|crawl|cleanup`.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

/**
 * Manage the Yuzu AI assistant.
 */
final class Yuzu_AI_CLI {

	/**
	 * Shows the database, index and product sync state.
	 *
	 * @when after_wp_load
	 */
	public function status(): void {
		$yuzu  = Yuzu_AI_Plugin::yuzu();
		$stats = $yuzu->index()->stats();
		WP_CLI::line( 'Version:       ' . YUZU_AI_VERSION . ' (tables ' . (string) get_option( Yuzu_AI_Plugin::DB_VERSION_OPTION ) . ')' );
		WP_CLI::line( 'Tables:        ' . Yuzu_AI_Plugin::table_prefix() . '*' );
		WP_CLI::line( 'Secret from:   ' . Yuzu_AI_Plugin::secret_source() );
		WP_CLI::line( 'API:           ' . Yuzu_AI_Public::api_base() );
		WP_CLI::line( 'Providers:     ' . count( $yuzu->providers() ) . ( Yuzu_AI_Plugin::dev() ? ' (dev mode)' : '' ) );
		WP_CLI::line( 'Index:         ' . $stats['documents'] . ' documents, ' . $stats['chunks'] . ' passages' );
		if ( Yuzu_AI_WooCommerce::active() ) {
			$s = Yuzu_AI_WooCommerce::status();
			WP_CLI::line( 'Product sync:  ' . $s['state'] . ', ' . $s['indexed'] . ' indexed' );
		}
	}

	/**
	 * Creates or upgrades the tables.
	 *
	 * @when after_wp_load
	 */
	public function install(): void {
		Yuzu_AI_Plugin::install();
		WP_CLI::success( 'Tables are at ' . Yuzu_AI_Plugin::db_version() );
	}

	/**
	 * Indexes all WooCommerce products now (without background jobs).
	 *
	 * @subcommand sync-products
	 * @when after_wp_load
	 */
	public function sync_products(): void {
		if ( ! Yuzu_AI_WooCommerce::active() ) {
			WP_CLI::error( 'WooCommerce is not active.' );
		}
		$r = Yuzu_AI_WooCommerce::sync_now();
		WP_CLI::success( $r['indexed'] . ' products indexed.' );
	}

	/**
	 * Crawls the site into the search index now.
	 *
	 * ## OPTIONS
	 *
	 * [--max-pages=<n>]
	 * : Most pages to read.
	 * ---
	 * default: 200
	 * ---
	 *
	 * @when after_wp_load
	 *
	 * @param array $args       Positional arguments.
	 * @param array $assoc_args Options.
	 */
	public function crawl( $args, $assoc_args ): void {
		$crawler = Yuzu_AI_Plugin::yuzu()->crawler( Yuzu_AI_Cron::crawler_options() + array( 'max_pages' => max( 1, (int) ( $assoc_args['max-pages'] ?? 200 ) ) ) );
		$start   = $crawler->start();
		WP_CLI::line( 'Queued ' . $start['queued'] . ' pages from ' . $start['sitemaps'] . ' sitemaps.' );
		do {
			$step = $crawler->step( 20.0 );
			WP_CLI::line( sprintf( 'indexed %d, errors %d, skipped %d, queued %d', $step['indexed'], $step['errors'], $step['skipped'], $step['queued'] ) );
		} while ( ! $step['done'] );
		WP_CLI::success( 'Crawl finished.' );
	}

	/**
	 * Deletes chats, usage and leads past their retention.
	 *
	 * @when after_wp_load
	 */
	public function cleanup(): void {
		$r = Yuzu_AI_Plugin::yuzu()->cleanup();
		WP_CLI::success( 'Cleanup: ' . wp_json_encode( $r ) );
	}
}

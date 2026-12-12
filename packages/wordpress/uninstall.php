<?php
/**
 * Runs when the plugin is deleted in wp-admin.
 *
 * Data is removed only when the owner ticked "Also delete all Yuzu data" on
 * Yuzu AI → Plugin settings. Otherwise tables and options (including the encryption
 * secret, without which saved keys and leads can't be read) stay for a later reinstall.
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;
defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

/**
 * Removes one site's Yuzu data, if its owner asked for that.
 */
function yuzu_ai_uninstall_site(): void {
	global $wpdb;

	foreach ( array( 'yuzu_ai_daily_cleanup', 'yuzu_ai_weekly_crawl', 'yuzu_ai_crawl_step', 'yuzu_ai_wc_sync_start', 'yuzu_ai_wc_sync_batch', 'yuzu_ai_wc_reindex', 'yuzu_ai_store_facts_rebuild' ) as $hook ) {
		wp_unschedule_hook( $hook );
	}
	if ( function_exists( 'as_unschedule_all_actions' ) ) {
		as_unschedule_all_actions( '', array(), 'yuzu-ai' );
	}

	if ( '1' !== (string) get_option( 'yuzu_ai_delete_data', '0' ) ) {
		return;
	}

	// Children first (foreign keys).
	$tables = array( 'feedback', 'terms', 'chunks', 'documents', 'crawl_queue', 'leads', 'messages', 'conversations', 'ai_holds', 'ai_costs', 'ai_budget', 'ai_usage', 'state', 'facts', 'settings', 'meta' );
	foreach ( $tables as $table ) {
		$name = $wpdb->prefix . 'yuzu_' . $table;
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching,WordPress.DB.DirectDatabaseQuery.SchemaChange,WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- fixed table names.
		$wpdb->query( "DROP TABLE IF EXISTS `{$name}`" );
	}

	foreach ( array( 'yuzu_ai_db_version', 'yuzu_ai_secret', 'yuzu_ai_seeded', 'yuzu_ai_delete_data', 'yuzu_ai_weekly_crawl', 'yuzu_ai_wc_sync', 'yuzu_ai_cron_crawl' ) as $option ) {
		delete_option( $option );
	}
	foreach ( array( 'yuzu_ai_policy_text', 'yuzu_ai_activated', 'yuzu_ai_upgrading', 'yuzu_ai_order_tracking_page' ) as $transient ) {
		delete_transient( $transient );
	}
	delete_post_meta_by_key( '_yuzu_ai_indexed_url' );
}

if ( is_multisite() ) {
	foreach ( get_sites(
		array(
			'fields' => 'ids',
			'number' => 0,
		)
	) as $yuzu_ai_site_id ) {
		switch_to_blog( (int) $yuzu_ai_site_id );
		yuzu_ai_uninstall_site();
		restore_current_blog();
	}
} else {
	yuzu_ai_uninstall_site();
}

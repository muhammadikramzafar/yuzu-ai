<?php
/**
 * Plugin Name:       Yuzu AI
 * Plugin URI:        https://muhammadikram.dev/ai
 * Description:       Free, open-source AI chat assistant for your site, in English and Arabic. Answers from your own pages and WooCommerce products, captures leads and hands them over to WhatsApp. Runs on free AI tiers.
 * Version:           0.3.0
 * Requires at least: 6.5
 * Requires PHP:      8.1
 * Author:            Muhammad Ikram Zafar
 * Author URI:        https://muhammadikram.dev
 * License:           GPLv2 or later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       yuzu-ai
 * Domain Path:       /languages
 * WC requires at least: 7.0
 * WC tested up to:   10.0
 *
 * @package YuzuAI
 */

defined( 'ABSPATH' ) || exit;

define( 'YUZU_AI_VERSION', '0.3.0' );
define( 'YUZU_AI_FILE', __FILE__ );
define( 'YUZU_AI_DIR', plugin_dir_path( __FILE__ ) );

/*
 * This file must still parse on old PHP versions, so that WordPress can show a clear
 * message instead of a fatal error. Everything that needs PHP 8.1 lives in includes/.
 */
if ( version_compare( PHP_VERSION, '8.1', '<' ) || ! extension_loaded( 'mbstring' ) || ! extension_loaded( 'openssl' ) ) {
	add_action(
		'admin_notices',
		static function () {
			if ( ! current_user_can( 'activate_plugins' ) ) {
				return;
			}
			$message = version_compare( PHP_VERSION, '8.1', '<' )
				/* translators: %s: the PHP version the server runs. */
				? sprintf( __( 'Yuzu AI needs PHP 8.1 or newer. This server runs PHP %s. Ask your host to upgrade PHP.', 'yuzu-ai' ), PHP_VERSION )
				: __( 'Yuzu AI needs the PHP extensions mbstring and openssl. Ask your host to enable them.', 'yuzu-ai' );
			echo '<div class="notice notice-error"><p>' . esc_html( $message ) . '</p></div>';
		}
	);
	return;
}

/**
 * Where the Yuzu PHP core is: core/ inside the plugin (release zip), else the repository's
 * packages/php-core next to this folder (development).
 */
function yuzu_ai_core_dir(): ?string {
	foreach ( array( __DIR__ . '/core', dirname( __DIR__ ) . '/php-core' ) as $dir ) {
		if ( is_file( $dir . '/autoload.php' ) ) {
			return $dir;
		}
	}
	return null;
}

if ( null === yuzu_ai_core_dir() ) {
	add_action(
		'admin_notices',
		static function () {
			if ( current_user_can( 'activate_plugins' ) ) {
				echo '<div class="notice notice-error"><p>' . esc_html__( 'Yuzu AI is incomplete: its core/ folder is missing. Download the plugin again from the release page.', 'yuzu-ai' ) . '</p></div>';
			}
		}
	);
	return;
}

require_once yuzu_ai_core_dir() . '/autoload.php';
require_once __DIR__ . '/includes/class-yuzu-ai-plugin.php';
require_once __DIR__ . '/includes/class-yuzu-ai-http.php';
require_once __DIR__ . '/includes/class-yuzu-ai-transport.php';
require_once __DIR__ . '/includes/class-yuzu-ai-public.php';
require_once __DIR__ . '/includes/class-yuzu-ai-admin.php';
require_once __DIR__ . '/includes/class-yuzu-ai-woocommerce.php';
require_once __DIR__ . '/includes/class-yuzu-ai-privacy.php';
require_once __DIR__ . '/includes/class-yuzu-ai-cron.php';

register_activation_hook( __FILE__, array( 'Yuzu_AI_Plugin', 'activate' ) );
register_deactivation_hook( __FILE__, array( 'Yuzu_AI_Plugin', 'deactivate' ) );

Yuzu_AI_Plugin::boot();

if ( defined( 'WP_CLI' ) && WP_CLI ) {
	require_once __DIR__ . '/includes/class-yuzu-ai-cli.php';
	WP_CLI::add_command( 'yuzu', 'Yuzu_AI_CLI' );
}

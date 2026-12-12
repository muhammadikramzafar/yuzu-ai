/**
 * Yuzu AI: the panel page (wp-admin/admin.php?page=yuzu-ai). Loaded only on that screen.
 * Passes a #/route of this page (e.g. #/leads from the dashboard widget) on to the panel's iframe.
 */
( function () {
	var frame = document.getElementById( 'yuzu-ai-frame' );
	if ( frame && /^#\/[\w\/-]*$/.test( window.location.hash ) ) {
		frame.src = frame.src.split( '#' )[ 0 ] + window.location.hash;
	}
} )();

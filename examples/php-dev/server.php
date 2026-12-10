<?php

declare(strict_types=1);

/*
 * Local development server for the core API (no widget yet; that's week 2).
 *
 *   php -S localhost:8787 examples/php-dev/server.php
 *
 * Then open http://localhost:8787/ for a bare test page, http://localhost:8787/yuzu-admin/ for the
 * admin panel (the setup code is on the test page), or call the API:
 *   curl -X POST http://localhost:8787/yuzu/chat -H "Content-Type: application/json" -d "{\"message\":\"hi\"}"
 *
 * Keys: copy config.example.php to config.local.php (git-ignored) or set YUZU_GROQ_KEY etc.
 * Without any key, dev mode answers with two mock providers.
 */

use Yuzu\Http\Request;

require __DIR__ . '/bootstrap.php';

$yuzu = dev_yuzu();

$path = (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);

if (str_starts_with($path, '/yuzu/')) {
    $yuzu->api()->handle(Request::fromGlobals('/yuzu'))->send();
    return true;
}

if ($path === '/yuzu-admin' || str_starts_with($path, '/yuzu-admin/')) {
    if ($path === '/yuzu-admin') {
        header('Location: /yuzu-admin/', true, 301);
        return true;
    }
    $yuzu->admin(['public_api' => '/yuzu/', 'path' => '/yuzu-admin/'])->handle(Request::fromGlobals('/yuzu-admin'))->send();
    return true;
}

if ($path === '/') {
    header('Content-Type: text/html; charset=utf-8');
    $providers = array_map(static fn ($p) => $p->slot(), $yuzu->providers());
    ?>
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Yuzu dev</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; }
  #log div { margin: .5rem 0; padding: .6rem .8rem; border-radius: 8px; white-space: pre-wrap; }
  .u { background: #eef; } .a { background: #f6f6f6; } .e { background: #fee; }
  form { display: flex; gap: .5rem; } input { flex: 1; padding: .6rem; font: inherit; }
</style>
<h1>Yuzu dev</h1>
<p>Admin panel: <a href="/yuzu-admin/">/yuzu-admin/</a>
<?php if ($yuzu->dev()) : ?> &middot; setup code (dev only): <code><?= htmlspecialchars($yuzu->crypto()->setupCode()) ?></code><?php endif; ?></p>
<p>Providers in order: <code><?= htmlspecialchars(implode(' → ', $providers) ?: 'none') ?></code></p>
<div id="log"></div>
<form id="f"><input id="m" placeholder="Ask something (English or عربي)" autocomplete="off"><button>Send</button></form>
<p>The floating Yuzu widget (bottom corner) is loaded with one tag: <code>&lt;script src="/yuzu/widget.js" defer&gt;&lt;/script&gt;</code></p>
<script src="/yuzu/widget.js" defer></script>
<script>
let conversation = null;
const log = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; document.getElementById('log').append(d); };
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('m'); const message = input.value.trim(); if (!message) return;
  input.value = ''; log('u', message);
  const res = await fetch('/yuzu/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, conversation, page: location.pathname }) });
  const data = await res.json();
  if (data.ok) { conversation = data.conversation; log('a', data.reply + (data.links.length ? '\n\n' + data.links.map(l => '→ ' + l.title + ': ' + l.url).join('\n') : '')); }
  else log('e', data.error + ': ' + data.message);
});
</script>
    <?php
    return true;
}

http_response_code(404);
echo 'Not found';
return true;

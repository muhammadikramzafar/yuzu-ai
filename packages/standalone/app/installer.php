<?php

declare(strict_types=1);

/*
 * The first-run installer behind yuzu/install.php. It works only while yuzu/config.php does not
 * exist, and it never overwrites a settings file. Steps: check the server, choose where data is
 * kept (SQLite outside the web root when possible, or MySQL), write the settings, create the
 * tables, then show the admin setup code once.
 */

namespace YuzuStandalone;

use PDO;
use Yuzu\Http\Response;
use Yuzu\Store\Schema;
use Yuzu\Support\Crypto;
use Yuzu\Yuzu;

if (!defined('YUZU_STANDALONE')) {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/App.php';

ini_set('display_errors', '0');

final class Installer
{
    private const CSRF_COOKIE = 'yuzu_install';
    private const OUTSIDE_NAME = 'yuzu-data';

    private string $nonce;
    private ?string $token = null;

    public function __construct()
    {
        $this->nonce = base64_encode(random_bytes(12));
    }

    public function run(): Response
    {
        if (App::installed()) {
            return $this->alreadyInstalled();
        }
        $this->token = $token = self::token();
        $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
        if ($method === 'POST') {
            // Proof of file access comes first: without it nothing is checked, probed or written
            if ($token === null || self::unlockFiles($token) === []) {
                return $this->form(['form' => 'Yuzu could not find the unlock file yet. Create it as shown in step 1, then press "Check again".'], [], 403);
            }
            return $this->locked(fn () => $this->post($token));
        }
        return $this->form([], []);
    }

    // ------------------------------------------------------------------ proof of file access

    /*
     * Whoever opens install.php first must not own the install. Before the form works, the owner
     * proves they can change files on this server: they create an empty file named
     * install-<token>.txt in the yuzu folder (FTP or the hosting file manager). The token is random,
     * kept in yuzu/data/ as a PHP file (it prints nothing even where .htaccess is ignored) and
     * deleted, with the unlock file, after a successful install.
     */

    private static function dataDir(): string
    {
        return App::dir() . DIRECTORY_SEPARATOR . 'data';
    }

    private static function tokenFile(): string
    {
        return self::dataDir() . DIRECTORY_SEPARATOR . 'install-token.php';
    }

    /** The install token, made on first use; null when the yuzu folder cannot be written. */
    private static function token(): ?string
    {
        $file = self::tokenFile();
        $token = self::readToken($file);
        if ($token !== null) {
            return $token;
        }
        $dir = self::dataDir();
        if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) {
            return null;
        }
        self::protect($dir);
        if (is_file($file)) {
            if (time() - (int) @filemtime($file) < 10) {
                usleep(200000); // a parallel first visit is still writing it
                return self::readToken($file);
            }
            @unlink($file); // damaged: start over with a new token
        }
        $h = @fopen($file, 'x');
        if ($h === false) {
            return self::readToken($file); // a parallel request made it first
        }
        fwrite($h, "<?php\n// Yuzu AI: one-time install token. It is deleted after a successful install.\nreturn '" . bin2hex(random_bytes(6)) . "';\n");
        fclose($h);
        @chmod($file, 0640);
        return self::readToken($file);
    }

    private static function readToken(string $file): ?string
    {
        if (!is_file($file)) {
            return null;
        }
        return preg_match("/return '([a-f0-9]{12})';/", (string) @file_get_contents($file), $m) === 1 ? $m[1] : null;
    }

    /** The name the owner gives the unlock file. */
    private static function unlockName(string $token): string
    {
        return 'install-' . $token . '.txt';
    }

    /**
     * Unlock files present in the yuzu folder. Forgiving about what file managers do to names:
     * "install-<token>", "install-<token>.txt", "install-<token>.txt.txt", any letter case.
     *
     * @return list<string> full paths
     */
    private static function unlockFiles(string $token): array
    {
        $found = [];
        foreach (@scandir(App::dir()) ?: [] as $name) {
            $lower = strtolower($name);
            if (($lower === 'install-' . $token || str_starts_with($lower, 'install-' . $token . '.')) && is_file(App::dir() . DIRECTORY_SEPARATOR . $name)) {
                $found[] = App::dir() . DIRECTORY_SEPARATOR . $name;
            }
        }
        return $found;
    }

    /**
     * Runs the install under an exclusive lock, so two submits at once can never undo each
     * other's files (rollback) or both write settings.
     *
     * @param callable(): Response $install
     */
    private function locked(callable $install): Response
    {
        $lockFile = self::dataDir() . DIRECTORY_SEPARATOR . 'install.lock';
        $lock = @fopen($lockFile, 'c');
        if ($lock === false || !flock($lock, LOCK_EX)) {
            if ($lock !== false) {
                fclose($lock);
            }
            return $this->form(['form' => 'Could not lock the installer. Check that the yuzu folder can be written (permission 755), then try again.'], [], 500);
        }
        try {
            if (App::installed()) {
                return $this->alreadyInstalled(); // the other submit won
            }
            return $install();
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
            if (App::installed()) {
                @unlink($lockFile);
            }
        }
    }

    // ------------------------------------------------------------------ checks

    /** @return list<array{label: string, ok: bool, need: bool, note: string}> */
    public static function checks(): array
    {
        $ext = static fn (string $e) => extension_loaded($e);
        $rows = [
            ['PHP ' . PHP_VERSION . ' (8.1 or newer)', version_compare(PHP_VERSION, App::MIN_PHP, '>='), true, 'Choose PHP 8.1+ in your hosting panel (cPanel: "Select PHP Version" or "MultiPHP Manager").'],
            ['curl (talks to the AI services)', $ext('curl'), true, 'Turn on the "curl" extension in your hosting panel.'],
            ['mbstring (Arabic text)', $ext('mbstring'), true, 'Turn on the "mbstring" extension.'],
            ['openssl (encrypts keys and lead details)', $ext('openssl'), true, 'Turn on the "openssl" extension.'],
            ['json', $ext('json'), true, ''],
            ['dom (reads your site pages)', $ext('dom'), true, 'Turn on the "dom" (or "xml") extension.'],
            ['pdo_sqlite or pdo_mysql (storage)', $ext('pdo_sqlite') || $ext('pdo_mysql'), true, 'Turn on "pdo_sqlite" (simplest) or "pdo_mysql".'],
            ['intl (better Arabic matching, optional)', $ext('intl'), false, 'Optional. Turn on "intl" if your host offers it.'],
            ['The yuzu folder can be written (for config.php)', is_writable(App::dir()), true, 'Set the yuzu folder permission to 755 (or 775) in your file manager, then reload.'],
        ];
        return array_map(static fn ($r) => ['label' => $r[0], 'ok' => $r[1], 'need' => $r[2], 'note' => $r[3]], $rows);
    }

    /** A folder next to the web root (not reachable from the web) if PHP may write there; one per Yuzu folder. */
    public static function outsideDir(): ?string
    {
        $docroot = (string) ($_SERVER['DOCUMENT_ROOT'] ?? '');
        $real = $docroot !== '' ? @realpath($docroot) : false;
        if ($real === false) {
            return null;
        }
        $parent = dirname($real);
        if ($parent === $real || $parent === '' || $parent === '.') {
            return null;
        }
        $root = $parent . DIRECTORY_SEPARATOR . self::OUTSIDE_NAME;
        $ok = @is_dir($root) ? @is_writable($root) : @is_writable($parent);
        if (!$ok) {
            return null;
        }
        $here = (string) (realpath(App::dir()) ?: App::dir());
        return $root . DIRECTORY_SEPARATOR . 'site-' . substr(hash('sha256', $here), 0, 12);
    }

    // ------------------------------------------------------------------ install

    private function post(string $token): Response
    {
        $in = static fn (string $k, int $max = 200) => mb_substr(trim((string) ($_POST[$k] ?? '')), 0, $max);
        $cookie = (string) ($_COOKIE[self::CSRF_COOKIE] ?? '');
        $sent = (string) ($_POST['csrf'] ?? '');
        if ($cookie === '' || $sent === '' || !hash_equals($cookie, $sent) || !$this->sameOrigin()) {
            return $this->form(['form' => 'The form expired or came from another site. Please try again.'], $_POST, 403);
        }
        foreach (self::checks() as $c) {
            if ($c['need'] && !$c['ok']) {
                return $this->form(['form' => 'Fix the red items in "Server check" first.'], $_POST, 422);
            }
        }

        $values = [
            'site_name' => $in('site_name', 120),
            'site_url' => $in('site_url', 300),
            'storage' => $in('storage', 10),
            'location' => $in('location', 10),
            'url_mode' => $in('url_mode', 10),
            'mysql_host' => $in('mysql_host', 120),
            'mysql_port' => $in('mysql_port', 6),
            'mysql_db' => $in('mysql_db', 64),
            'mysql_user' => $in('mysql_user', 80),
            'mysql_password' => (string) ($_POST['mysql_password'] ?? ''),
            'mysql_prefix' => $in('mysql_prefix', 32),
        ];
        $errors = [];
        if ($values['site_name'] === '') {
            $errors['site_name'] = 'Enter your business or site name.';
        }
        $url = $values['site_url'];
        if (!preg_match('~^https?://[^\s/?#]+~i', $url) || filter_var($url, FILTER_VALIDATE_URL) === false) {
            $errors['site_url'] = 'Enter the full address of your site, like https://example.com';
        }
        if (!in_array($values['url_mode'], App::MODES, true)) {
            $values['url_mode'] = 'pathinfo';
        }
        $outside = self::outsideDir();
        if ($values['location'] !== 'inside' && $outside === null) {
            $values['location'] = 'inside';
        }
        if (!in_array($values['storage'], ['sqlite', 'mysql'], true)) {
            $errors['storage'] = 'Choose where to keep the data.';
        } elseif ($values['storage'] === 'sqlite' && !extension_loaded('pdo_sqlite')) {
            $errors['storage'] = 'SQLite is not available on this server: choose MySQL.';
        } elseif ($values['storage'] === 'mysql') {
            if (!extension_loaded('pdo_mysql')) {
                $errors['storage'] = 'MySQL (pdo_mysql) is not available on this server: choose SQLite.';
            }
            if (!preg_match('/^[A-Za-z0-9.\-]{1,120}$|^\[[0-9a-fA-F:.]+\]$/', $values['mysql_host'])) {
                $errors['mysql_host'] = 'Enter the database server, usually "localhost".';
            }
            $port = $values['mysql_port'] === '' ? 3306 : (int) $values['mysql_port'];
            if ($port < 1 || $port > 65535 || ($values['mysql_port'] !== '' && !ctype_digit($values['mysql_port']))) {
                $errors['mysql_port'] = 'Enter a port number (usually 3306).';
            }
            if (!preg_match('/^[A-Za-z0-9_\-$]{1,64}$/', $values['mysql_db'])) {
                $errors['mysql_db'] = 'Enter the database name (letters, digits, _ and -).';
            }
            if ($values['mysql_user'] === '') {
                $errors['mysql_user'] = 'Enter the database user.';
            }
            if (strlen($values['mysql_password']) > 200) {
                $errors['mysql_password'] = 'That password is too long.';
            }
            if ($values['mysql_prefix'] === '') {
                $values['mysql_prefix'] = 'yuzu_';
            }
            if (!preg_match('/^[A-Za-z0-9_]{1,32}$/', $values['mysql_prefix'])) {
                $errors['mysql_prefix'] = 'Use letters, digits and _ only (e.g. yuzu_).';
            }
        }
        if ($errors !== []) {
            return $this->form($errors, $values, 422);
        }

        // Where the settings (and the SQLite file) go
        $created = [];
        try {
            $stateDir = $values['location'] === 'outside' ? (string) $outside : $this->insideDataDir($created);
            if ($values['location'] === 'outside') {
                if (is_file($stateDir . '/config.php')) {
                    return $this->form(['form' => 'Settings from an earlier install already exist in ' . $stateDir . '. Yuzu never overwrites them. To reuse them, copy that config.php into the yuzu folder; to start fresh, delete that folder first.'], $values, 409);
                }
                $this->makeDir($stateDir, $created);
                self::protect($stateDir);
            }
        } catch (\RuntimeException $e) {
            $this->rollback($created, null);
            return $this->form(['form' => $e->getMessage()], $values, 500);
        }

        $database = ['prefix' => 'yuzu_'];
        $sqliteFile = null;
        if ($values['storage'] === 'sqlite') {
            $sqliteFile = $stateDir . DIRECTORY_SEPARATOR . 'yuzu.sqlite';
            if (is_file($sqliteFile)) {
                $this->rollback($created, null);
                return $this->form(['form' => 'A Yuzu database already exists at ' . $sqliteFile . '. Yuzu never overwrites data: move or delete it first.'], $values, 409);
            }
            $database['sqlite'] = $sqliteFile;
        } else {
            $mysql = [
                'host' => $values['mysql_host'],
                'port' => $values['mysql_port'] === '' ? 3306 : (int) $values['mysql_port'],
                'database' => $values['mysql_db'],
                'username' => $values['mysql_user'],
                'password' => $values['mysql_password'],
            ];
            $problem = self::mysqlProblem($mysql, $values['mysql_prefix']);
            if ($problem !== null) {
                $this->rollback($created, null);
                return $this->form([$problem[0] => $problem[1]], $values, 422);
            }
            $database = ['mysql' => $mysql, 'prefix' => $values['mysql_prefix']];
        }

        $siteUrl = rtrim($url, '/');
        $config = [
            'secret' => Crypto::generateSecret(),
            'database' => $database,
            'state_dir' => $stateDir,
            'cron_token' => bin2hex(random_bytes(16)),
            'url_mode' => $values['url_mode'],
            // Settings the owner may change in the panel live in the database, not here (code config is read-only there)
            'config' => [],
            'dev' => false,
            'installed_at' => gmdate('Y-m-d H:i:s') . ' UTC',
            'installed_version' => Yuzu::VERSION,
        ];

        try {
            $yuzu = new Yuzu(['secret' => $config['secret'], 'database' => $database]);
            $yuzu->install();
            $yuzu->settings()->save('site.name', $values['site_name']);
            $yuzu->settings()->save('site.url', $siteUrl);
            @file_put_contents($stateDir . '/schema-version.txt', (string) Schema::VERSION, LOCK_EX);
        } catch (\Throwable $e) {
            error_log('Yuzu installer: ' . get_class($e) . ': ' . $e->getMessage());
            $this->rollback($created, $sqliteFile);
            return $this->form(['form' => 'Creating the tables failed: ' . self::clean($e->getMessage())], $values, 500);
        }

        // Write the settings: never over an existing file (mode "x" fails if it exists)
        $target = App::configFile();
        try {
            if ($values['location'] === 'outside') {
                $real = $stateDir . DIRECTORY_SEPARATOR . 'config.php';
                self::writeNew($real, self::configSource($config));
                try {
                    self::writeNew($target, "<?php\n\n// Yuzu AI: the settings are kept outside the web root, in the file below.\nreturn require " . var_export($real, true) . ";\n");
                } catch (\RuntimeException $e) {
                    @unlink($real);
                    throw $e;
                }
            } else {
                self::writeNew($target, self::configSource($config));
            }
        } catch (\RuntimeException $e) {
            $this->rollback($created, $sqliteFile);
            return $this->form(['form' => $e->getMessage()], $values, 500);
        }

        self::expireCookie();
        // The proof has done its job: remove the token and the unlock file(s)
        @unlink(self::tokenFile());
        $left = [];
        foreach (self::unlockFiles($token) as $file) {
            if (!@unlink($file) && is_file($file)) {
                $left[] = basename($file);
            }
        }
        return $this->done($config, $yuzu->crypto()->setupCode(), $values['storage'], $values['location'], $left);
    }

    /**
     * Checks the MySQL details: connection (5 s timeout) and that no Yuzu tables with this prefix exist yet.
     *
     * @param array{host: string, port: int, database: string, username: string, password: string} $c
     * @return array{0: string, 1: string}|null [field, message]
     */
    private static function mysqlProblem(array $c, string $prefix): ?array
    {
        // ATTR_TIMEOUT only limits the connect; a server that accepts the connection but never
        // answers (any non-MySQL port) would otherwise hang the handshake read for minutes
        $readTimeout = ini_get('mysqlnd.net_read_timeout');
        if ($readTimeout !== false) {
            ini_set('mysqlnd.net_read_timeout', '5');
        }
        try {
            $pdo = new PDO(
                sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $c['host'], $c['port'], $c['database']),
                $c['username'],
                $c['password'],
                [PDO::ATTR_TIMEOUT => 5, PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
            );
            $stmt = $pdo->prepare('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?');
            $stmt->execute([$prefix . 'meta']);
            if ((int) $stmt->fetchColumn() > 0) {
                return ['mysql_prefix', 'Yuzu tables with the prefix "' . $prefix . '" already exist in this database. Yuzu never overwrites data: choose another prefix (e.g. yuzu2_) or remove the old tables.'];
            }
            return null;
        } catch (\PDOException $e) {
            $msg = $e->getMessage();
            if (str_contains($msg, '1045') || stripos($msg, 'Access denied') !== false) {
                return ['mysql_password', 'The database refused this user name or password. Check them in your hosting panel (MySQL Databases) and that the user is added to the database.'];
            }
            if (str_contains($msg, '1049') || stripos($msg, 'Unknown database') !== false) {
                return ['mysql_db', 'There is no database with this name. Create it first in your hosting panel (MySQL Databases); on cPanel the name starts with your account name, e.g. account_yuzu.'];
            }
            // The raw driver error stays in the server log: echoing it would make this form a port scanner
            error_log('Yuzu installer: MySQL connection failed: ' . self::clean($msg));
            return ['mysql_host', 'Could not connect to the database server. Check the server name and port in your hosting panel (usually "localhost" and 3306), then try again.'];
        } finally {
            if ($readTimeout !== false) {
                ini_set('mysqlnd.net_read_timeout', $readTimeout);
            }
        }
    }

    /** yuzu/data/ protected three ways (.htaccess deny, index.php, hard-to-guess folder name). @param list<string> $created */
    private function insideDataDir(array &$created): string
    {
        $data = App::dir() . DIRECTORY_SEPARATOR . 'data';
        $this->makeDir($data, $created);
        self::protect($data);
        foreach (glob($data . DIRECTORY_SEPARATOR . 'd-*', GLOB_ONLYDIR) ?: [] as $existing) {
            if (is_file($existing . '/yuzu.sqlite') || is_file($existing . '/config.php')) {
                throw new \RuntimeException('Data from an earlier install exists in ' . $existing . '. Yuzu never overwrites data: move or delete that folder first.');
            }
        }
        $dir = $data . DIRECTORY_SEPARATOR . 'd-' . bin2hex(random_bytes(12));
        $this->makeDir($dir, $created);
        self::protect($dir);
        return $dir;
    }

    /** @param list<string> $created */
    private function makeDir(string $dir, array &$created): void
    {
        if (is_dir($dir)) {
            if (!is_writable($dir)) {
                throw new \RuntimeException('The folder ' . $dir . ' exists but cannot be written. Set its permission to 755 (or 775).');
            }
            return;
        }
        if (!@mkdir($dir, 0750, true) && !is_dir($dir)) {
            throw new \RuntimeException('Could not create the folder ' . $dir . '. Create it in your file manager (permission 755) or choose the other location.');
        }
        $created[] = $dir;
    }

    /** Deny-all .htaccess (Apache 2.2 and 2.4, LiteSpeed) and an empty index.php in a data folder. */
    private static function protect(string $dir): void
    {
        $deny = "# Yuzu AI: nothing in this folder may be served\n"
            . "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n"
            . "<IfModule !mod_authz_core.c>\n  Order allow,deny\n  Deny from all\n</IfModule>\n";
        if (!is_file($dir . '/.htaccess')) {
            @file_put_contents($dir . '/.htaccess', $deny);
        }
        if (!is_file($dir . '/index.php')) {
            @file_put_contents($dir . '/index.php', "<?php\nhttp_response_code(404);\n");
        }
    }

    /** Undoes a failed install: only what this run created. @param list<string> $created */
    private function rollback(array $created, ?string $sqliteFile): void
    {
        if ($sqliteFile !== null) {
            foreach (['', '-wal', '-shm', '-journal'] as $suffix) {
                if (is_file($sqliteFile . $suffix)) {
                    @unlink($sqliteFile . $suffix);
                }
            }
        }
        foreach (array_reverse($created) as $dir) {
            foreach (['.htaccess', 'index.php', 'schema-version.txt'] as $f) {
                if (is_file($dir . '/' . $f)) {
                    @unlink($dir . '/' . $f);
                }
            }
            @rmdir($dir);
        }
    }

    private static function writeNew(string $file, string $content): void
    {
        $h = @fopen($file, 'x');
        if ($h === false) {
            throw new \RuntimeException(is_file($file)
                ? 'The file ' . $file . ' already exists. Yuzu never overwrites settings.'
                : 'Could not write ' . $file . '. Check that the folder can be written (permission 755), then try again.');
        }
        fwrite($h, $content);
        fclose($h);
        @chmod($file, 0640);
    }

    /** @param array<string, mixed> $config */
    private static function configSource(array $config): string
    {
        return "<?php\n\n"
            . "/*\n"
            . " * Yuzu AI settings, written by the installer on " . $config['installed_at'] . ".\n"
            . " * KEEP THIS FILE PRIVATE: it holds the install secret. Do not share it or put it in a public place.\n"
            . " * If the secret is lost or changed, saved API keys and lead details can no longer be read.\n"
            . " *\n"
            . " * Optional entries you may add:\n"
            . " *   'keys' => ['groq' => ['key' => '...']],      API keys here instead of the admin panel\n"
            . " *   'mail_from' => 'yuzu@your-site.com',          sender address of lead emails\n"
            . " *   'ip_header' => 'HTTP_CF_CONNECTING_IP',      behind Cloudflare: the header with the visitor IP\n"
            . " *   'cron' => ['recrawl_days' => 7],             how often cron.php refreshes the site pages (0 = never)\n"
            . " *   'dev' => true,                               DEVELOPMENT ONLY: mock AI answers, no Origin checks.\n"
            . " *                                                Never on a live site.\n"
            . " */\n\n"
            . 'return ' . var_export($config, true) . ";\n";
    }

    private static function clean(string $message): string
    {
        // PDO messages can carry the DSN; keep the first line, without the password
        $line = strtok($message, "\n");
        return mb_substr((string) $line, 0, 240);
    }

    private function sameOrigin(): bool
    {
        $origin = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
        if ($origin === '' || $origin === 'null') {
            return strtolower((string) ($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin')) !== 'cross-site';
        }
        return strtolower(rtrim($origin, '/')) === App::origin()
            || strtolower(rtrim($origin, '/')) === preg_replace('~:(80|443)$~', '', App::origin());
    }

    private static function expireCookie(): void
    {
        setcookie(self::CSRF_COOKIE, '', ['expires' => 1, 'path' => App::base() . '/', 'httponly' => true, 'samesite' => 'Strict', 'secure' => App::https()]);
    }

    // ------------------------------------------------------------------ pages

    private function page(string $title, string $body, int $status = 200): Response
    {
        return App::page($title, $body, $this->nonce, $status);
    }

    private function alreadyInstalled(): Response
    {
        $body = '<span class="brand">Yuzu AI</span><h1>Yuzu is already installed</h1>'
            . '<p>The installer turns itself off once Yuzu is set up, so nobody can run it again. Open the admin panel instead:</p>'
            . '<p><a href="' . App::e(App::base() . '/admin/') . '">' . App::e(App::base() . '/admin/') . '</a> &nbsp;·&nbsp; '
            . '<a href="' . App::e(App::base() . '/index.php/admin/') . '">' . App::e(App::base() . '/index.php/admin/') . '</a> (if the first gives "Not Found")</p>'
            . '<p class="ar">تم تثبيت Yuzu بالفعل. افتح لوحة التحكم من الرابط أعلاه.</p>'
            . '<p class="hint">To install again from scratch, delete <code>yuzu/config.php</code> (and the data folder it points to) with your file manager. That erases the settings and chats.</p>';
        return $this->page('Yuzu is already installed', $body, 403);
    }

    /**
     * @param array<string, string> $errors field => message ("form" for the whole form)
     * @param array<string, mixed> $values
     */
    private function form(array $errors, array $values, int $status = 200): Response
    {
        $csrf = (string) ($_COOKIE[self::CSRF_COOKIE] ?? '');
        if (!preg_match('/^[a-f0-9]{32}$/', $csrf)) {
            $csrf = bin2hex(random_bytes(16));
        }
        setcookie(self::CSRF_COOKIE, $csrf, ['expires' => time() + 7200, 'path' => App::base() . '/', 'httponly' => true, 'samesite' => 'Strict', 'secure' => App::https()]);

        $v = static fn (string $k, string $d = '') => App::e(is_string($values[$k] ?? null) ? (string) $values[$k] : $d);
        $err = static fn (string $k) => isset($errors[$k]) ? '<p class="bad">' . App::e($errors[$k]) . '</p>' : '';
        $checked = static fn (string $k, string $val, bool $default) => (($values[$k] ?? null) === $val || (!isset($values[$k]) && $default)) ? ' checked' : '';

        $checks = self::checks();
        $blocking = false;
        $rows = '';
        foreach ($checks as $c) {
            $blocking = $blocking || ($c['need'] && !$c['ok']);
            $state = $c['ok'] ? '<span class="ok">OK</span>' : ($c['need'] ? '<span class="bad">Missing</span>' : '<span class="warn">Not available</span>');
            $rows .= '<tr><td>' . App::e($c['label']) . ($c['ok'] || $c['note'] === '' ? '' : '<br><span class="hint">' . App::e($c['note']) . '</span>') . '</td><td>' . $state . '</td></tr>';
        }

        $sqlite = extension_loaded('pdo_sqlite');
        $mysql = extension_loaded('pdo_mysql');
        $outside = self::outsideDir();
        $defaultUrl = App::origin();

        $b = '<span class="brand">Yuzu AI</span><h1>Install Yuzu</h1>'
            . '<p>This page sets up the AI assistant for your website in one step. It takes about a minute. You don\'t need to know any code.</p>'
            . '<p class="ar">هذه الصفحة تثبّت مساعد الذكاء الاصطناعي على موقعك بخطوة واحدة. لا تحتاج إلى أي خبرة برمجية.</p>';
        if (isset($errors['form'])) {
            $b .= '<div class="error">' . App::e($errors['form']) . '</div>';
        } elseif ($errors !== []) {
            $b .= '<div class="error">Please check the fields marked in red below.</div>';
        }
        // Step 1: proof that the visitor can change files on this server (see token())
        $token = $this->token;
        $unlocked = $token !== null && self::unlockFiles($token) !== [];
        $here = App::base() . '/install.php';
        if ($token === null) {
            $b .= '<div class="card"><h2>1. Show that this is your site</h2>'
                . '<p class="bad">Yuzu could not create its <code>data</code> folder inside the yuzu folder.</p>'
                . '<p>Set the yuzu folder permission to 755 (or 775) in your file manager, then reload this page.</p></div>';
        } elseif (!$unlocked) {
            $name = self::unlockName($token);
            $b .= '<div class="card"><h2>1. Show that this is your site</h2>'
                . '<p>Before the installer opens, Yuzu checks that you can change files on this server. This stops a stranger who finds this page from installing Yuzu on your site before you do.</p>'
                . '<ol><li>Open your hosting <strong>File Manager</strong> (or your FTP program) and go to the yuzu folder, the one that holds <code>install.php</code>.</li>'
                . '<li>Create a new, empty file with exactly this name:</li></ol>'
                . '<div class="code" id="unlock-name" style="font-size:20px;letter-spacing:0">' . App::e($name) . '</div>'
                . '<ol start="3"><li>Come back here and press <strong>Check again</strong>.</li></ol>'
                . '<p class="hint">The name is different on every server. Yuzu deletes the file when the install is finished.</p>'
                . '<p class="ar">للتأكد من أنك صاحب الموقع: افتح مدير الملفات، وادخل مجلد yuzu، وأنشئ ملفًا فارغًا بالاسم أعلاه، ثم اضغط «Check again».</p>'
                . '<form method="get" action="' . App::e($here) . '"><button type="submit">Check again</button></form></div>';
        } else {
            $b .= '<div class="card"><h2>1. Show that this is your site</h2><p class="ok">Done: Yuzu found the file <code>' . App::e(self::unlockName($token)) . '</code>.</p></div>';
        }

        $b .= '<div class="card"><h2>2. Server check</h2><table>' . $rows . '</table>'
            . ($blocking ? '<p class="bad">Fix the items marked "Missing" in your hosting panel, then reload this page.</p><p class="ar">أصلح العناصر المعلّمة باللون الأحمر من لوحة الاستضافة ثم أعد تحميل الصفحة.</p>' : '<p class="ok">Your server is ready.</p>')
            . '</div>';

        if (!$unlocked) {
            return $this->page('Install Yuzu AI', $b, $status);
        }

        $b .= '<form method="post" action="' . App::e($here) . '" autocomplete="off">'
            . '<input type="hidden" name="csrf" value="' . $csrf . '">'
            . '<input type="hidden" name="url_mode" id="url_mode" value="' . $v('url_mode', 'pathinfo') . '">'
            . '<div class="card"><h2>3. Your site</h2>'
            . '<label for="site_name">Business or site name</label><input type="text" id="site_name" name="site_name" maxlength="120" required value="' . $v('site_name') . '" placeholder="Palm Homes">' . $err('site_name')
            . '<label for="site_url">Site address</label><input type="url" id="site_url" name="site_url" maxlength="300" required value="' . $v('site_url', $defaultUrl) . '">' . $err('site_url')
            . '<p class="hint">The address visitors use, with https:// if your site has it. The chat only answers on this site.</p>'
            . '<p class="ar">اسم نشاطك التجاري وعنوان موقعك كما يكتبه الزوار.</p></div>';

        $b .= '<div class="card"><h2>4. Where to keep the data</h2>' . $err('storage')
            . '<label class="choice"><input type="radio" name="storage" value="sqlite"' . ($sqlite ? '' : ' disabled') . $checked('storage', 'sqlite', $sqlite) . '>'
            . '<span><strong>A single file (SQLite)</strong>, recommended. Nothing to set up.' . ($sqlite ? '' : ' <span class="bad">Not available on this server.</span>') . '</span></label>'
            . '<label class="choice"><input type="radio" name="storage" value="mysql"' . ($mysql ? '' : ' disabled') . $checked('storage', 'mysql', !$sqlite && $mysql) . '>'
            . '<span><strong>A MySQL database</strong>. Create an empty database and a user for it in your hosting panel first (cPanel: "MySQL Databases").' . ($mysql ? '' : ' <span class="bad">Not available on this server.</span>') . '</span></label>'
            . '<p class="ar">ننصح بخيار الملف الواحد (SQLite) لأنه لا يحتاج إلى أي إعداد.</p>'
            . '<div id="mysql-fields">'
            . '<label for="mysql_host">Database server</label><input type="text" id="mysql_host" name="mysql_host" value="' . $v('mysql_host', 'localhost') . '">' . $err('mysql_host')
            . '<label for="mysql_port">Port</label><input type="number" id="mysql_port" name="mysql_port" min="1" max="65535" value="' . $v('mysql_port', '3306') . '">' . $err('mysql_port')
            . '<label for="mysql_db">Database name</label><input type="text" id="mysql_db" name="mysql_db" value="' . $v('mysql_db') . '" placeholder="account_yuzu">' . $err('mysql_db')
            . '<label for="mysql_user">Database user</label><input type="text" id="mysql_user" name="mysql_user" value="' . $v('mysql_user') . '">' . $err('mysql_user')
            . '<label for="mysql_password">Database password</label><input type="password" id="mysql_password" name="mysql_password" value="">' . $err('mysql_password')
            . '<label for="mysql_prefix">Table prefix</label><input type="text" id="mysql_prefix" name="mysql_prefix" value="' . $v('mysql_prefix', 'yuzu_') . '">' . $err('mysql_prefix')
            . '</div>'
            . '<h2>Settings and data folder</h2>'
            . '<label class="choice"><input type="radio" name="location" value="outside"' . ($outside === null ? ' disabled' : '') . $checked('location', 'outside', $outside !== null) . '>'
            . '<span><strong>Outside your public website folder</strong> (safest)' . ($outside !== null ? ': <code>' . App::e($outside) . '</code>' : ' <span class="warn">Not possible on this server.</span>') . '</span></label>'
            . '<label class="choice"><input type="radio" name="location" value="inside"' . $checked('location', 'inside', $outside === null) . '>'
            . '<span><strong>Inside the yuzu folder</strong>, in a protected <code>data</code> folder with a random name.</span></label>'
            . '<p class="hint">The settings file holds a secret key, and the data holds your chats. Outside the public folder, no web address can reach them.</p>'
            . '</div>';

        $b .= '<button type="submit"' . ($blocking ? ' disabled' : '') . '>Install Yuzu</button> <span class="ar">ثبّت Yuzu</span></form>';

        // Show the MySQL fields only when MySQL is chosen (all fields stay visible without JavaScript)
        $b .= '<script nonce="' . $this->nonce . '">(function(){var box=document.getElementById("mysql-fields");'
            . 'function sync(){var m=document.querySelector("input[name=storage]:checked");box.hidden=!(m&&m.value==="mysql");}'
            . 'document.querySelectorAll("input[name=storage]").forEach(function(r){r.addEventListener("change",sync);});sync();})();</script>'
            . App::probeScript($this->nonce);

        return $this->page('Install Yuzu AI', $b, $status);
    }

    /**
     * @param array<string, mixed> $config
     * @param list<string> $leftUnlock unlock files PHP could not delete
     */
    private function done(array $config, string $setupCode, string $storage, string $location, array $leftUnlock = []): Response
    {
        $mode = (string) $config['url_mode'];
        $origin = App::origin();
        $admin = $origin . App::url($mode, '/admin/');
        $snippet = App::snippets()[$mode];
        $cronUrl = $origin . App::base() . '/cron.php?token=' . $config['cron_token'];
        $cronFile = (string) (realpath(App::dir() . '/cron.php') ?: App::dir() . '/cron.php');
        $phpBin = PHP_BINARY !== '' && PHP_SAPI === 'cli' ? PHP_BINARY : 'php';

        $b = '<span class="brand">Yuzu AI</span><h1>Yuzu is installed</h1>'
            . '<p class="ar">تم تثبيت Yuzu بنجاح.</p>';
        if ($leftUnlock !== []) {
            $b .= '<div class="error">Yuzu could not delete the unlock file <code>' . App::e(implode(', ', $leftUnlock)) . '</code>. Delete it from the yuzu folder in your file manager.</div>';
        }
        $b .= '<div class="card"><h2>1. Your setup code (shown only once)</h2>'
            . '<div class="code" id="setup-code">' . App::e($setupCode) . '</div>'
            . '<p>Write it down or copy it now: the admin panel asks for it once, when you choose your password. This page cannot be opened again.</p>'
            . '<p class="ar">انسخ رمز الإعداد الآن واحفظه: ستحتاجه مرة واحدة عند اختيار كلمة المرور في لوحة التحكم. لن تظهر هذه الصفحة مرة أخرى.</p></div>'
            . '<div class="card"><h2>2. Open the admin panel</h2>'
            . '<p><a id="admin-link" href="' . App::e($admin) . '">' . App::e($admin) . '</a></p>'
            . '<p>Enter the setup code, choose a password, then paste a free AI key (the panel shows where to get one; Groq takes two minutes).</p>'
            . '<p class="ar">افتح لوحة التحكم، أدخل رمز الإعداد واختر كلمة مرور، ثم الصق مفتاح ذكاء اصطناعي مجاني.</p></div>'
            . '<div class="card"><h2>3. Add the chat to your site</h2>'
            . '<p>Paste this line just before <code>&lt;/body&gt;</code> in your site\'s footer:</p><pre id="snippet">' . App::e($snippet) . '</pre>'
            . '<p class="ar">ألصق هذا السطر قبل &lt;/body&gt; في تذييل موقعك.</p>'
            . '<p class="hint">You can see this line again any time at <a href="' . App::e(App::url($mode, '/')) . '">' . App::e(App::url($mode, '/')) . '</a>.</p></div>'
            . '<div class="card"><h2>4. Daily clean-up and page refresh (cron)</h2>'
            . '<p>In cPanel open <strong>Cron Jobs</strong>, choose "Once Per Hour", and paste one of these commands:</p>'
            . '<pre>' . App::e($phpBin . ' -q ' . $cronFile) . '</pre>'
            . '<p>or, if your host only allows web addresses:</p>'
            . '<pre id="cron-url">' . App::e('wget -q -O /dev/null "' . $cronUrl . '"') . '</pre>'
            . '<p class="hint">Keep the address above private: it contains a token. It is also stored in config.php as "cron_token".</p></div>'
            . '<div class="card"><h2>Where things are</h2><table>'
            . '<tr><td>Storage</td><td>' . ($storage === 'sqlite' ? 'SQLite file' : 'MySQL database') . '</td></tr>'
            . '<tr><td>Settings and data folder</td><td><code>' . App::e((string) $config['state_dir']) . '</code>' . ($location === 'outside' ? ' (outside the web root)' : ' (protected folder)') . '</td></tr>'
            . '</table><p class="hint">Back up config.php and the data folder together. Without the secret in config.php, saved keys and lead details cannot be read.</p></div>';
        return $this->page('Yuzu is installed', $b);
    }
}

if (!App::loadCore()) {
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    echo "Yuzu: the core/ folder is missing. Upload the whole yuzu folder from the download again, then reload this page.\n";
    return;
}
(new Installer())->run()->send();

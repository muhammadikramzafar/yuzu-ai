<?php

declare(strict_types=1);

/*
 * The PHP half of the cross-core database tests (package N2: test/db-interop.test.js,
 * test/schema.test.js, test/budget.test.js). Not a test itself.
 *
 *   php db-tool.php <command> <base64 JSON spec>
 *
 * spec: { driver: "sqlite"|"mysql", file?: string, mysql?: {host, port, database, username, password},
 *         prefix?: string, to?: int, ids?: object, usd?: float, start?: float, attempts?: int }
 *
 * Commands (each prints one JSON object):
 *   migrate   Schema::migrate($to)                          → {version}
 *   v4rows    rows of an older v4 database (schema_v5.php)  → {conversation}
 *   dump      the schema as the database describes it       → {tables: …}
 *   write     settings, an encrypted key, a lead, a conversation, usage, a budget hold and
 *             settlement, a rate-limit counter, written by the PHP core → {ids…}
 *   read      what the PHP core reads back from rows written by the Node core (spec.ids)
 *   race      Budget::reserve() in a loop from spec.start, `attempts` times → {holds, mails}
 */

error_reporting(E_ALL);
set_error_handler(static function (int $no, string $msg, string $file, int $line): bool {
    throw new ErrorException($msg, 0, $no, $file, $line);
});

require dirname(__DIR__, 3) . '/php-core/autoload.php';

use Yuzu\Ai\Budget;
use Yuzu\Ai\BudgetMailer;
use Yuzu\Ai\CallContext;
use Yuzu\Ai\ChainEntry;
use Yuzu\Ai\Price;
use Yuzu\Config\Settings;
use Yuzu\Leads\LeadStore;
use Yuzu\Providers\MockProvider;
use Yuzu\Providers\Result;
use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

const SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

$command = $argv[1] ?? '';
$spec = json_decode((string) base64_decode($argv[2] ?? ''), true);
if (!is_array($spec)) {
    fwrite(STDERR, "usage: php db-tool.php <command> <base64 json>\n");
    exit(2);
}

$prefix = (string) ($spec['prefix'] ?? 'yuzu_');
$db = ($spec['driver'] ?? 'sqlite') === 'mysql'
    ? Database::mysql($spec['mysql'], $prefix)
    : Database::sqlite((string) $spec['file'], $prefix);

/** Host config with a paid budget and a host-set confirmation. */
function paid_config(float $usd): array
{
    return ['site' => ['name' => 'Interop'], 'ai' => ['mode' => 'paid_only', 'paid_confirmed' => true, 'budget' => ['monthly_usd' => $usd, 'notify_email' => 'owner@example.ae']]];
}

/** @return array{0: Budget, 1: ArrayObject, 2: Settings, 3: Store} */
function budget_for(Database $db, float $usd): array
{
    $store = new Store($db);
    $settings = new Settings($store, new Crypto(SECRET), paid_config($usd));
    $mails = new ArrayObject();
    $mailer = new BudgetMailer($settings, static function (string $to, string $subject) use ($mails): bool {
        $mails[] = $subject;
        return true;
    });
    return [new Budget($db, $settings, $mailer), $mails, $settings, $store];
}

function out(array $data): void
{
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";
}

switch ($command) {
    case 'migrate':
        $to = isset($spec['to']) ? (int) $spec['to'] : null;
        out(['version' => (new Schema($db))->migrate($to)]);
        break;

    case 'v4rows':
        // tests/schema_v5.php schema_v4_rows(), without its assertion helpers
        $now = Database::now();
        $conv = $db->insert('conversations', ['token' => str_repeat('a', 32), 'message_count' => 1, 'created_at' => $now, 'last_message_at' => $now]);
        $db->insert('messages', ['conversation_id' => $conv, 'role' => 'user', 'content' => 'Do you deliver?', 'created_at' => $now]);
        foreach ([['groq', 'llama', 'ok', 120], ['gemini', 'flash', 'rate_limited', null]] as [$p, $m, $status, $tokens]) {
            $db->insert('ai_usage', ['provider' => $p, 'model' => $m, 'purpose' => 'chat', 'status' => $status, 'total_tokens' => $tokens, 'latency_ms' => 300, 'created_at' => $now]);
        }
        out(['conversation' => $conv]);
        break;

    case 'dump':
        $tables = [];
        if ($db->driver() === 'sqlite') {
            foreach ($db->all("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name LIKE ? ESCAPE '!' ORDER BY type, name", [str_replace('_', '!_', $prefix) . '%']) as $r) {
                $tables[] = $r;
            }
        } else {
            foreach ($db->all(
                "SELECT table_name AS t, column_name AS c, column_type AS type, is_nullable AS n, column_default AS d, collation_name AS coll, extra AS x
                 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name LIKE ? ORDER BY table_name, ordinal_position",
                [str_replace('_', '\\_', $prefix) . '%']
            ) as $r) {
                $tables[] = ['column', $r['t'], $r['c'], $r['type'], $r['n'], $r['d'], $r['coll'], $r['x']];
            }
            foreach ($db->all(
                "SELECT table_name AS t, index_name AS i, seq_in_index AS s, column_name AS c, non_unique AS u
                 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name LIKE ? ORDER BY table_name, index_name, seq_in_index",
                [str_replace('_', '\\_', $prefix) . '%']
            ) as $r) {
                $tables[] = ['index', $r['t'], $r['i'], (int) $r['s'], $r['c'], (int) $r['u']];
            }
        }
        out(['tables' => $tables]);
        break;

    case 'write':
        $crypto = new Crypto(SECRET);
        [$budget, , $settings, $store] = budget_for($db, 1.0);
        $settings->save('site.name', 'متجر PHP');
        $settings->save('limits.per_ip_hour', 33);
        $settings->saveKey('groq', 'key', 'gsk_php_written_key_0001');
        $conv = $store->createConversation('hash-php', '/ar/', 'ar');
        $store->addMessage((int) $conv['id'], 'user', 'كم سعر التوصيل؟', ['page' => '/ar/', 'ip_hash' => 'hash-php']);
        $reply = $store->addMessage((int) $conv['id'], 'assistant', 'Free over 100 AED.', ['provider' => 'groq', 'model' => 'llama']);
        $store->feedback((int) $conv['id'], $reply, 1);
        $ref = $store->conversationRef((int) $conv['id']);
        $lead = (new LeadStore($db, $crypto))->create([
            'conversation_id' => (int) $conv['id'], 'name' => 'سارة PHP', 'phone' => '+971501234567', 'email' => 'Sara@Example.ae',
            'message' => 'Call me after 5', 'fields' => ['city' => 'دبي'], 'page' => '/ar/', 'lang' => 'ar', 'ip_hash' => 'hash-php',
            'consent_at' => Database::now(),
        ]);
        $hold = $budget->reserve(new ChainEntry(new MockProvider('php'), 'paid', new Price(1.0, 2.0, 'owner')), 100, 200);
        $r = new Result();
        $r->ok = true;
        $r->status = 'ok';
        $r->httpStatus = 200;
        $r->provider = 'php';
        $r->model = 'mock';
        $r->inputTokens = 100;
        $r->outputTokens = 50;
        $r->totalTokens = 150;
        $r->latencyMs = 420;
        $r->billing = 'paid';
        $r->costMicros = 200;
        $budget->settle($hold, $r, 200);
        $budget->reserve(new ChainEntry(new MockProvider('php'), 'paid', new Price(1.0, 2.0, 'owner')), 10, 10); // left open
        $store->logUsage($r, 'chat', false, new CallContext((int) $conv['id'], 'AE', 'chat'));
        $store->hit('rl:interop', 3600);
        $store->hit('rl:interop', 3600);
        out(['conversation' => (int) $conv['id'], 'token' => $conv['token'], 'ref' => $ref, 'lead' => $lead, 'reply' => $reply]);
        break;

    case 'read':
        $crypto = new Crypto(SECRET);
        [$budget, , , $store] = budget_for($db, 1.0);
        $settings = new Settings($store, $crypto, ['site' => ['url' => 'https://example.ae']]);
        $ids = $spec['ids'];
        $leads = new LeadStore($db, $crypto);
        $conv = $store->conversation((string) $ids['token']);
        out([
            'site_name' => $settings->get('site.name'),
            'per_ip_hour' => $settings->get('limits.per_ip_hour'),
            'key' => $settings->credential('openai', 'key'),
            'settings_order' => array_keys($store->settings()),
            'lead' => $leads->get((int) $ids['lead']),
            'lead_by_phone' => array_map(static fn (array $l) => $l['id'], $leads->findByPhone('+971509876543')),
            'lead_by_email' => array_map(static fn (array $l) => $l['id'], $leads->findByEmail('node@example.AE')),
            'conversation' => $conv === null ? null : ['id' => (int) $conv['id'], 'message_count' => (int) $conv['message_count'], 'lang' => $conv['lang']],
            'by_ref' => ($c = $store->conversationByRef((string) $ids['ref'])) === null ? null : (int) $c['id'],
            'history' => $store->history((int) $ids['conversation'], 10),
            'messages' => array_map(static fn (array $m) => [$m['role'], $m['content'], $m['feedback'] === null ? null : (int) $m['feedback']], $store->conversationMessages((int) $ids['conversation'])),
            'usage' => $store->usageByProvider(Database::now(-3600)),
            'month_costs' => $store->monthCosts(gmdate('Y-m')),
            'status' => $budget->status(),
            'hits' => $store->hits('rl:node'),
            'facts' => $store->countFacts(),
        ]);
        break;

    case 'race':
        [$budget, $mails] = budget_for($db, (float) $spec['usd']);
        $entry = new ChainEntry(new MockProvider('race'), 'paid', new Price(1.0, 2.0, 'owner'));
        while (microtime(true) < (float) $spec['start']) {
            usleep(1000);
        }
        $holds = 0;
        for ($i = 0; $i < (int) $spec['attempts']; $i++) {
            if ($budget->reserve($entry, 100, 200) !== null) {
                $holds++;
            }
        }
        out(['holds' => $holds, 'mails' => count($mails)]);
        break;

    default:
        fwrite(STDERR, "unknown command $command\n");
        exit(2);
}

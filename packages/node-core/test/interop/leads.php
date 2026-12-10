<?php

declare(strict_types=1);

/*
 * The PHP side of the leads interop tests (spec/v0.3.md 8.3 item 3, leads part;
 * test/interop/leads-interop.test.js). Reads one JSON command from stdin and prints a JSON list of
 * results, one per op:
 *
 *   { "secret": "…", "db": { "sqlite": "/path/file.sqlite" } | { "mysql": { host, port, database, username, password } },
 *     "prefix": "yuzu_", "ops": [ { "op": "install" }, … ] }
 *
 * Ops:
 *   install                          Schema::migrate()                              → {version}
 *   create {leads: [lead…]}          LeadStore::create() for each lead (PHP's own code); a lead with
 *                                    "conversation": true gets a new conversation and its ref; "status"
 *                                    and "note" are applied with update()             → {ids, refs}
 *   read {ids, queries, statuses}    get(id) for each id, list(0, 50, q) for each query,
 *                                    list(0, 50, '', status) per status, export(), export('contacted'),
 *                                    findByPhone / findByEmail of the queries' own values
 *   notify {config, pack, lead, urls, resolve}  Notifier with a capturing mailer and transport:
 *                                    the email (to, subject, headers, body), the webhook body and
 *                                    header names, and checkUrl() for each URL with the given DNS map
 */

require dirname(__DIR__, 4) . '/packages/php-core/autoload.php';

use Yuzu\Config\Settings;
use Yuzu\Http\Transport;
use Yuzu\Leads\LeadForm;
use Yuzu\Leads\LeadStore;
use Yuzu\Leads\Notifier;
use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Store\Store;
use Yuzu\Support\Crypto;

$in = json_decode((string) stream_get_contents(STDIN), true, 512, JSON_THROW_ON_ERROR);
$crypto = new Crypto($in['secret']);
$prefix = $in['prefix'] ?? 'yuzu_';
$db = null;
if (isset($in['db'])) {
    $db = isset($in['db']['mysql']) ? Database::mysql($in['db']['mysql'], $prefix) : Database::sqlite($in['db']['sqlite'], $prefix);
}

/** Records the webhook posts (a plain, non-pinnable Transport). */
final class InteropTransport implements Transport
{
    /** @var list<array{url: string, headers: array<string, string>, body: string}> */
    public array $posts = [];

    public function post(string $url, array $headers, string $body, int $connectTimeout, int $timeout): array
    {
        $this->posts[] = ['url' => $url, 'headers' => $headers, 'body' => $body];
        return ['status' => 200, 'headers' => [], 'body' => '', 'error' => null, 'timed_out' => false];
    }

    public function get(string $url, array $headers, int $connectTimeout, int $timeout, int $maxBytes = 2_000_000): array
    {
        return ['status' => 404, 'headers' => [], 'body' => '', 'error' => null, 'timed_out' => false];
    }
}

/** @param array<string, mixed> $op @return array<string, mixed> */
function create_leads(Database $db, Crypto $crypto, array $op): array
{
    $store = new Store($db);
    $leads = new LeadStore($db, $crypto);
    $ids = [];
    $refs = [];
    foreach ($op['leads'] as $lead) {
        $conversation = null;
        if (!empty($lead['conversation'])) {
            $conversation = (int) $store->createConversation('interop', '/', $lead['lang'])['id'];
            $refs[] = $store->conversationRef($conversation);
        } else {
            $refs[] = null;
        }
        $id = $leads->create([
            'conversation_id' => $conversation,
            'name' => $lead['name'],
            'phone' => $lead['phone'],
            'email' => $lead['email'],
            'message' => $lead['message'],
            'fields' => $lead['fields'],
            'page' => $lead['page'],
            'lang' => $lead['lang'],
            'ip_hash' => $lead['ip_hash'],
            'consent_at' => $lead['consent_at'],
        ]);
        $changes = array_intersect_key($lead, ['status' => 1, 'note' => 1]);
        if ($changes !== []) {
            $leads->update($id, $changes);
        }
        $ids[] = $id;
    }
    return ['ids' => $ids, 'refs' => $refs];
}

/** @param array<string, mixed> $op @return array<string, mixed> */
function read_leads(Database $db, Crypto $crypto, array $op): array
{
    $leads = new LeadStore($db, $crypto);
    $out = ['get' => [], 'list' => [], 'status' => [], 'export' => $leads->export(), 'export_contacted' => $leads->export('contacted'),
        'export_max' => $leads->export('all', 2), 'phone' => [], 'email' => []];
    foreach ($op['ids'] as $id) {
        $out['get'][] = $leads->get((int) $id);
    }
    foreach ($op['queries'] as $q) {
        $out['list'][] = $leads->list(0, 50, $q);
    }
    foreach ($op['statuses'] as $s) {
        $out['status'][] = $leads->list(0, 50, '', $s);
    }
    foreach ($op['phones'] as $p) {
        $out['phone'][] = $leads->findByPhone($p);
    }
    foreach ($op['emails'] as $e) {
        $out['email'][] = $leads->findByEmail($e);
    }
    return $out;
}

/** @param array<string, mixed> $op @return array<string, mixed> */
function notify(Crypto $crypto, array $op): array
{
    $settings = new Settings(new Store(Database::sqlite(':memory:')), $crypto, $op['config']);
    $pack = json_decode((string) file_get_contents(dirname(__DIR__, 4) . '/spec/packs/' . $op['pack'] . '.json'), true, 512, JSON_THROW_ON_ERROR);
    $form = new LeadForm($settings, $pack);
    $mails = [];
    $transport = new InteropTransport();
    $resolve = $op['resolve'];
    $notifier = new Notifier($settings, $crypto, $transport, $form, [
        'mailer' => static function (string $to, string $subject, string $body, array $headers) use (&$mails): bool {
            $mails[] = ['to' => $to, 'subject' => $subject, 'headers' => $headers, 'body' => $body];
            return true;
        },
        'resolver' => static fn (string $host): array => $resolve[$host] ?? [],
    ], $op['mail_from'] ?? null);
    $email = $notifier->sendEmail($op['lead'], false);
    $webhook = $notifier->sendWebhook($op['lead'], 'lead.created');
    $checks = [];
    foreach ($op['urls'] as $url) {
        $checks[] = $notifier->checkUrl($url);
    }
    $post = $transport->posts[0] ?? null;
    return [
        'email' => $email,
        'webhook' => $webhook,
        'mail' => $mails[0] ?? null,
        'webhook_body' => $post['body'] ?? null,
        'webhook_headers' => $post !== null ? array_keys($post['headers']) : null,
        'check_url' => $checks,
    ];
}

$out = [];
foreach ($in['ops'] as $op) {
    $out[] = match ($op['op']) {
        'install' => ['version' => (new Schema($db))->migrate()],
        'create' => create_leads($db, $crypto, $op),
        'read' => read_leads($db, $crypto, $op),
        'notify' => notify($crypto, $op),
    };
}
echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), "\n";

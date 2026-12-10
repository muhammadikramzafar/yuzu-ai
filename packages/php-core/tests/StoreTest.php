<?php

declare(strict_types=1);

use Yuzu\Store\Database;
use Yuzu\Store\Schema;

T::test('schema migrates and is safe to run twice', function () {
    $db = Database::sqlite(':memory:');
    $schema = new Schema($db);
    T::same(0, $schema->version());
    T::same(Schema::VERSION, $schema->migrate());
    T::same(Schema::VERSION, $schema->migrate());
    T::same(Schema::VERSION, $schema->version());
});

T::test('table prefix is applied and validated', function () {
    $db = Database::sqlite(':memory:', 'acme_');
    (new Schema($db))->migrate();
    T::same('1', (string) $db->pdo()->query("SELECT COUNT(*) FROM sqlite_master WHERE name = 'acme_conversations'")->fetchColumn());
    T::throws(fn () => Database::sqlite(':memory:', 'bad-prefix;'), InvalidArgumentException::class);
});

T::test('conversation, history order and message count', function () {
    $store = make_yuzu()->store();
    $c = $store->createConversation('h', '/', 'en');
    T::true((bool) preg_match('/^[a-f0-9]{32}$/', $c['token']));
    $store->addMessage((int) $c['id'], 'user', 'one', ['ip_hash' => 'h']);
    $store->addMessage((int) $c['id'], 'assistant', 'two');
    $store->addMessage((int) $c['id'], 'user', 'three', ['ip_hash' => 'h']);
    T::same(['one', 'two', 'three'], array_column($store->history((int) $c['id'], 10), 'content'));
    T::same(['two', 'three'], array_column($store->history((int) $c['id'], 2), 'content'));
    T::same(2, (int) $store->conversation($c['token'])['message_count']);
    T::same(null, $store->conversation('not-a-token'));
});

T::test('feedback only on an assistant message of the same conversation', function () {
    $store = make_yuzu()->store();
    $a = $store->createConversation(null, null, null);
    $b = $store->createConversation(null, null, null);
    $user = $store->addMessage((int) $a['id'], 'user', 'q');
    $reply = $store->addMessage((int) $a['id'], 'assistant', 'r');
    T::true($store->feedback((int) $a['id'], $reply, 1));
    T::false($store->feedback((int) $b['id'], $reply, 1), 'other conversation');
    T::false($store->feedback((int) $a['id'], $user, 1), 'user message');
});

T::test('state expires', function () {
    $store = make_yuzu()->store();
    $store->setState('cooldown:x', '1', 60);
    T::same('1', $store->state('cooldown:x'));
    $store->db()->run('UPDATE {state} SET expires_at = ? WHERE name = ?', [time() - 1, 'cooldown:x']);
    T::same(null, $store->state('cooldown:x'));
});

T::test('cleanup deletes old chats with their messages, keeps new ones', function () {
    $store = make_yuzu()->store();
    $old = $store->createConversation(null, null, null);
    $store->addMessage((int) $old['id'], 'user', 'old');
    $new = $store->createConversation(null, null, null);
    $store->addMessage((int) $new['id'], 'user', 'new');
    $store->db()->run('UPDATE {conversations} SET last_message_at = ? WHERE id = ?', [Database::now(-40 * 86400), $old['id']]);

    [$chats] = $store->cleanup(30, 180);
    T::same(1, $chats);
    T::same(null, $store->conversation($old['token']));
    T::same(1, (int) $store->db()->value('SELECT COUNT(*) FROM {messages}'), 'messages of the old chat are deleted too');
});

T::test('cleanup (v5) settles stale budget holds as spent and keeps the four-part answer', function () {
    $store = make_yuzu()->store();
    $db = $store->db();
    $month = gmdate('Y-m');
    $db->insert('ai_budget', ['month' => $month, 'spent_micros' => 100, 'reserved_micros' => 800, 'updated_at' => Database::now()]);
    $db->insert('ai_holds', ['month' => $month, 'slot' => 'openai:gpt-x', 'micros' => 500, 'created_at' => time() - 3600]);
    $db->insert('ai_holds', ['month' => $month, 'slot' => 'openai:gpt-x', 'micros' => 300, 'created_at' => time()]);
    $result = $store->cleanup(30, 180);
    T::same(4, count($result));
    T::same(1, (int) $db->value('SELECT COUNT(*) FROM {ai_holds}'), 'the fresh hold stays');
    T::same(600, (int) $db->value('SELECT spent_micros FROM {ai_budget}'));
    T::same(300, (int) $db->value('SELECT reserved_micros FROM {ai_budget}'));
    T::same(1, (int) $db->value('SELECT estimated_calls FROM {ai_costs} WHERE provider = ? AND model = ?', ['openai', 'gpt-x']));
});

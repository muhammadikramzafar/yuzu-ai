<?php

declare(strict_types=1);

/* Shared by SchemaV5Test and MysqlTest (not a test file itself): a v4 database with rows, and the v5 checks. */

use Yuzu\Store\Database;
use Yuzu\Store\Schema;

/** Fills a v4 database with a conversation, a message and two usage rows (old columns only). @return int conversation id */
function schema_v4_rows(Database $db): int
{
    $now = Database::now();
    $conv = $db->insert('conversations', ['token' => str_repeat('a', 32), 'message_count' => 1, 'created_at' => $now, 'last_message_at' => $now]);
    $db->insert('messages', ['conversation_id' => $conv, 'role' => 'user', 'content' => 'Do you deliver?', 'created_at' => $now]);
    foreach ([['groq', 'llama', 'ok', 120], ['gemini', 'flash', 'rate_limited', null]] as [$p, $m, $status, $tokens]) {
        $db->insert('ai_usage', ['provider' => $p, 'model' => $m, 'purpose' => 'chat', 'status' => $status, 'total_tokens' => $tokens, 'latency_ms' => 300, 'created_at' => $now]);
    }
    return $conv;
}

/** Asserts a database migrated from v4 kept its rows and gained the v5 columns and tables. */
function schema_v5_check(Database $db, int $conv): void
{
    T::same(Schema::VERSION, (new Schema($db))->version());
    T::same(5, Schema::VERSION);
    $rows = $db->all('SELECT * FROM {ai_usage} ORDER BY id');
    T::same(2, count($rows));
    T::same(['groq', 'gemini'], array_column($rows, 'provider'));
    T::same(120, (int) $rows[0]['total_tokens']);
    foreach ($rows as $row) {
        T::same('free', $row['billing']);
        T::same(0, (int) $row['cost_micros']);
        T::same(0, (int) $row['tokens_estimated']);
        T::same(null, $row['conversation_id']);
    }
    T::same('Do you deliver?', $db->value('SELECT content FROM {messages} WHERE conversation_id = ?', [$conv]));
    foreach (['ai_budget', 'ai_holds', 'ai_costs'] as $table) {
        T::same(0, (int) $db->value('SELECT COUNT(*) FROM {' . $table . '}'), $table);
    }
    // The new tables work: composite key on ai_costs, insertIgnore true once
    T::true($db->insertIgnore('ai_costs', ['month' => '2026-12', 'provider' => 'openai', 'model' => 'gpt-x']));
    T::false($db->insertIgnore('ai_costs', ['month' => '2026-12', 'provider' => 'openai', 'model' => 'gpt-x']));
    T::true($db->insertIgnore('ai_costs', ['month' => '2026-12', 'provider' => 'openai', 'model' => 'gpt-y']));
    $id = $db->insert('ai_holds', ['month' => '2026-12', 'slot' => 'openai:gpt-x', 'micros' => 5000, 'created_at' => 4_102_444_800]); // 2100
    T::same(4_102_444_800, (int) $db->value('SELECT created_at FROM {ai_holds} WHERE id = ?', [$id]));
    $db->insert('ai_budget', ['month' => '2026-12', 'spent_micros' => 9_000_000_000, 'updated_at' => Database::now()]);
    T::same(9_000_000_000, (int) $db->value('SELECT spent_micros FROM {ai_budget}'), 'BIGINT money');
}

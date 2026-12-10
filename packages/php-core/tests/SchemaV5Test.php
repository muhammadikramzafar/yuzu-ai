<?php

declare(strict_types=1);

use Yuzu\Store\Database;
use Yuzu\Store\Schema;

// spec/v0.2.md 3.5: migration 5 on an existing v4 database. The same checks run on MySQL in MysqlTest.

require_once __DIR__ . '/schema_v5.php';

T::test('schema v5: migrates 4 → 5 on SQLite without losing data', function () {
    $db = Database::sqlite(':memory:');
    $schema = new Schema($db);
    T::same(4, $schema->migrate(4));
    T::same(4, $schema->version());
    $conv = schema_v4_rows($db);
    T::same(5, $schema->migrate());
    schema_v5_check($db, $conv);
});

T::test('schema v5: migration repeatable (also after an interrupted run)', function () {
    $db = Database::sqlite(':memory:');
    $schema = new Schema($db);
    $schema->migrate(4);
    $conv = schema_v4_rows($db);
    $schema->migrate();
    $schema->migrate();
    // An install interrupted after some statements of migration 5 runs it again from the start.
    $db->replace('meta', ['name' => 'schema_version', 'value' => '4']);
    T::same(5, $schema->migrate());
    schema_v5_check($db, $conv);
});

T::test('schema v5: existing usage rows get billing free and cost 0; new rows default the same', function () {
    $db = Database::sqlite(':memory:');
    (new Schema($db))->migrate();
    $db->insert('ai_usage', ['provider' => 'groq', 'model' => 'x', 'purpose' => 'chat', 'status' => 'ok', 'created_at' => Database::now()]);
    $row = $db->one('SELECT billing, cost_micros, tokens_estimated, conversation_id FROM {ai_usage}');
    T::same(['free', 0, 0, null], [$row['billing'], (int) $row['cost_micros'], (int) $row['tokens_estimated'], $row['conversation_id']]);
    T::same('1', (string) $db->pdo()->query("SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'yuzu_ai_usage_conv'")->fetchColumn());
    T::same('1', (string) $db->pdo()->query("SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'yuzu_ai_holds_created'")->fetchColumn());
});

T::test('database: insertIgnore adds once and reports it', function () {
    $db = Database::sqlite(':memory:');
    (new Schema($db))->migrate();
    T::true($db->insertIgnore('ai_budget', ['month' => '2026-12', 'updated_at' => Database::now()]));
    T::false($db->insertIgnore('ai_budget', ['month' => '2026-12', 'updated_at' => Database::now()]));
    T::same(1, (int) $db->value('SELECT COUNT(*) FROM {ai_budget}'));
    T::throws(fn () => $db->insertIgnore('ai_budget; DROP', ['month' => 'x']), InvalidArgumentException::class);
});

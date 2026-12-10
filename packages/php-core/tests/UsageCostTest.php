<?php

declare(strict_types=1);

use Yuzu\Ai\CallContext;
use Yuzu\Providers\Result;
use Yuzu\Store\Database;
use Yuzu\Store\Schema;
use Yuzu\Store\Store;

// spec/v0.2.md 3.8

function usage_store(): Store
{
    $db = Database::sqlite(':memory:');
    (new Schema($db))->migrate();
    return new Store($db);
}

function usage_result(string $provider, string $model, int $cost, string $billing = 'paid', bool $estimated = false, string $status = 'ok'): Result
{
    $r = new Result();
    $r->ok = $status === 'ok';
    $r->status = $status;
    $r->provider = $provider;
    $r->model = $model;
    $r->totalTokens = 100;
    $r->costMicros = $cost;
    $r->billing = $billing;
    $r->tokensEstimated = $estimated;
    return $r;
}

T::test('usage cost: logUsage writes conversation id, billing, cost and the estimate flag', function () {
    $store = usage_store();
    $conv = (int) $store->createConversation(null, null, 'en')['id'];
    $store->logUsage(usage_result('openai', 'gpt-x', 1234, 'paid', true), 'chat', false, new CallContext($conv, 'AE', 'chat'));
    $store->logUsage(usage_result('groq', 'llama', 0, 'free'), 'chat', true);
    $rows = $store->db()->all('SELECT conversation_id, billing, cost_micros, tokens_estimated, fallback_used FROM {ai_usage} ORDER BY id');
    T::same([$conv, 'paid', 1234, 1, 0], [(int) $rows[0]['conversation_id'], $rows[0]['billing'], (int) $rows[0]['cost_micros'], (int) $rows[0]['tokens_estimated'], (int) $rows[0]['fallback_used']]);
    T::same([null, 'free', 0, 0, 1], [$rows[1]['conversation_id'], $rows[1]['billing'], (int) $rows[1]['cost_micros'], (int) $rows[1]['tokens_estimated'], (int) $rows[1]['fallback_used']]);
    // The country is never stored.
    T::notContains('AE', (string) json_encode($store->db()->all('SELECT * FROM {ai_usage}')));
});

T::test('usage cost: cost by day', function () {
    $store = usage_store();
    $store->logUsage(usage_result('openai', 'gpt-x', 100), 'chat', false);
    $store->logUsage(usage_result('openai', 'gpt-x', 250), 'chat', false);
    $store->logUsage(usage_result('groq', 'llama', 0, 'free'), 'chat', false);
    $store->db()->run('UPDATE {ai_usage} SET created_at = ? WHERE id = 1', [Database::now(-86400)]);
    $days = $store->costByDay(Database::now(-7 * 86400));
    T::same([
        ['date' => substr(Database::now(-86400), 0, 10), 'cost_micros' => 100],
        ['date' => substr(Database::now(), 0, 10), 'cost_micros' => 250],
    ], $days);
    $usage = $store->usageByDay(Database::now(-7 * 86400));
    T::same(250, $usage[1]['cost_micros']);
    T::same(2, $usage[1]['calls']);
    T::same([], $store->costByDay(Database::now(3600)));
});

T::test('usage cost: by provider', function () {
    $store = usage_store();
    $store->logUsage(usage_result('openai', 'gpt-x', 100), 'chat', false);
    $store->logUsage(usage_result('openai', 'gpt-x', 300, 'paid', true), 'chat', false);
    $store->logUsage(usage_result('openai', 'gpt-x', 0, 'paid', false, 'server_error'), 'chat', false);
    $store->logUsage(usage_result('anthropic', 'claude-x', 900), 'chat', false);
    $store->logUsage(usage_result('groq', 'llama', 0, 'free'), 'chat', false);
    // A plan provider switched from free to paid in the period: one row per billing class
    $store->logUsage(usage_result('gemini', 'flash', 0, 'free'), 'chat', false);
    $store->logUsage(usage_result('gemini', 'flash', 50, 'paid'), 'chat', false);
    $since = Database::now(-3600);
    T::same([
        ['provider' => 'anthropic', 'model' => 'claude-x', 'billing' => 'paid', 'cost_micros' => 900, 'estimated' => 0],
        ['provider' => 'openai', 'model' => 'gpt-x', 'billing' => 'paid', 'cost_micros' => 400, 'estimated' => 1],
        ['provider' => 'gemini', 'model' => 'flash', 'billing' => 'paid', 'cost_micros' => 50, 'estimated' => 0],
        ['provider' => 'gemini', 'model' => 'flash', 'billing' => 'free', 'cost_micros' => 0, 'estimated' => 0],
        ['provider' => 'groq', 'model' => 'llama', 'billing' => 'free', 'cost_micros' => 0, 'estimated' => 0],
    ], $store->costByProvider($since));
    $byProvider = [];
    foreach ($store->usageByProvider($since) as $row) {
        $byProvider[$row['provider']] = $row;
    }
    T::same(3, $byProvider['openai']['calls']);
    T::same(2, $byProvider['openai']['ok']);
    T::same(400, $byProvider['openai']['cost_micros']);
    T::same('paid', $byProvider['openai']['billing']);
    T::same(1, $byProvider['openai']['estimated']);
    T::same('paid', $byProvider['gemini']['billing'], 'any paid call makes the row paid');
    T::same('free', $byProvider['groq']['billing']);
    T::same(0, $byProvider['groq']['cost_micros']);
});

T::test('usage cost: per conversation incl. translate', function () {
    $store = usage_store();
    $a = (int) $store->createConversation(null, '/', 'ar')['id'];
    $store->addMessage($a, 'user', 'هل توصلون؟');
    $b = (int) $store->createConversation(null, '/', 'en')['id'];
    $store->addMessage($b, 'user', 'Opening hours?');
    $store->addMessage($b, 'user', 'And on Friday?');
    $store->logUsage(usage_result('openai', 'gpt-x', 300), 'translate', false, new CallContext($a, null, 'chat'));
    $store->logUsage(usage_result('openai', 'gpt-x', 700), 'chat', false, new CallContext($a, null, 'chat'));
    $store->logUsage(usage_result('openai', 'gpt-x', 200), 'chat', false, new CallContext($b, null, 'chat'));
    $store->logUsage(usage_result('groq', 'llama', 0, 'free'), 'chat', false, new CallContext($b, null, 'chat'));
    $store->logUsage(usage_result('openai', 'gpt-x', 50), 'summary', false, new CallContext($b, null, 'summary'));
    $store->logUsage(usage_result('openai', 'gpt-x', 999), 'test', false); // no conversation: not counted
    $c = $store->conversationCosts(Database::now(-3600));
    T::same(2, $c['conversations']);
    T::same(1250, $c['cost_micros']);
    T::same(2, count($c['top']));
    T::same(['id' => $a, 'first_question' => 'هل توصلون؟', 'calls' => 2, 'cost_micros' => 1000], array_intersect_key($c['top'][0], array_flip(['id', 'calls', 'cost_micros', 'first_question'])));
    T::same(['id' => $b, 'first_question' => 'Opening hours?', 'calls' => 3, 'cost_micros' => 250], array_intersect_key($c['top'][1], array_flip(['id', 'calls', 'cost_micros', 'first_question'])));
    T::true(is_string($c['top'][0]['started_at']));
    T::same(1, count($store->conversationCosts(Database::now(-3600), 1)['top']));
    T::same(['conversations' => 0, 'cost_micros' => 0, 'top' => []], $store->conversationCosts(Database::now(3600)));
});

T::test('usage cost: deleted conversation still counted but without first_question', function () {
    $store = usage_store();
    $a = (int) $store->createConversation(null, '/', 'en')['id'];
    $store->addMessage($a, 'user', 'private question');
    $store->logUsage(usage_result('openai', 'gpt-x', 400), 'chat', false, new CallContext($a, null, 'chat'));
    T::true($store->deleteConversation($a));
    $c = $store->conversationCosts(Database::now(-3600));
    T::same(1, $c['conversations']);
    T::same(400, $c['cost_micros']);
    T::same(['id' => $a, 'started_at' => null, 'first_question' => null, 'calls' => 1, 'cost_micros' => 400], $c['top'][0]);
});

T::test('usage cost: month costs and 24-month clean-up', function () {
    $store = usage_store();
    $db = $store->db();
    $old = gmdate('Y-m', gmmktime(0, 0, 0, (int) gmdate('n') - 25, 1, (int) gmdate('Y')));
    $kept = gmdate('Y-m', gmmktime(0, 0, 0, (int) gmdate('n') - 23, 1, (int) gmdate('Y')));
    foreach ([$old, $kept, gmdate('Y-m')] as $i => $month) {
        $db->insert('ai_costs', ['month' => $month, 'provider' => 'openai', 'model' => 'gpt-x', 'calls' => 2, 'input_tokens' => 10, 'output_tokens' => 20, 'cost_micros' => 100 + $i, 'estimated_calls' => 1]);
        $db->insert('ai_costs', ['month' => $month, 'provider' => 'anthropic', 'model' => 'claude-x', 'calls' => 1, 'cost_micros' => 500]);
        $db->insert('ai_budget', ['month' => $month, 'spent_micros' => 600, 'updated_at' => Database::now()]);
    }
    $rows = $store->monthCosts(gmdate('Y-m'));
    T::same(['anthropic', 'openai'], array_column($rows, 'provider'));
    T::same(['month' => gmdate('Y-m'), 'provider' => 'openai', 'model' => 'gpt-x', 'calls' => 2, 'input_tokens' => 10, 'output_tokens' => 20, 'cost_micros' => 102, 'estimated_calls' => 1], $rows[1]);
    T::same([], $store->monthCosts('2026-13'));
    T::same([], $store->monthCosts("2026-12' OR 1=1"));

    // Old usage rows go with retention.usage_days; monthly totals stay 24 months.
    $store->logUsage(usage_result('openai', 'gpt-x', 5), 'chat', false);
    $db->run('UPDATE {ai_usage} SET created_at = ?', [Database::now(-200 * 86400)]);
    $result = $store->cleanup(30, 180);
    T::same(4, count($result), 'cleanup still answers [conversations, usage rows, state rows, leads]');
    T::same(1, $result[1]);
    T::same([], $store->monthCosts($old));
    T::same(2, count($store->monthCosts($kept)));
    T::same(2, (int) $db->value('SELECT COUNT(*) FROM {ai_budget}'));
    T::same(null, $db->value('SELECT month FROM {ai_budget} WHERE month = ?', [$old]));
});
